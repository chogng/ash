//! Prototype transitions operate on a pair of immutable scene projections.
//! The clock, layer payloads and drawing surface belong to the host.
use std::collections::HashMap;
use std::collections::VecDeque;

use crate::Error;

pub fn progress(time: f64, easing: &str) -> f64 {
    let t = time.clamp(0., 1.);
    if easing == "linear" || t == 0. || t == 1. {
        return t;
    }
    let x1 = if easing == "easeOut" { 0. } else { 0.42 };
    let x2 = if easing == "easeIn" { 1. } else { 0.58 };
    let curve = |u: f64, a: f64, b: f64| {
        let v = 1. - u;
        3. * v * v * u * a + 3. * v * u * u * b + u * u * u
    };
    let (mut low, mut high) = (0., 1.);
    for _ in 0..24 {
        let mid = (low + high) / 2.;
        if curve(mid, x1, x2) < t {
            low = mid;
        } else {
            high = mid;
        }
    }
    curve((low + high) / 2., 0., 1.)
}

pub struct Spring {
    pub mass: f64,
    pub stiffness: f64,
    pub damping: f64,
    pub velocity: f64,
}

impl Spring {
    /// Solve the unit step response. The envelope bounds the remaining
    /// displacement for the purpose of finding the settling time.
    fn response(&self, time: f64, envelope: bool) -> f64 {
        let a = self.damping / (2. * self.mass);
        let w2 = self.stiffness / self.mass;
        let d = a * a - w2;
        let v = a - self.velocity;
        let decay = (-a * time).exp();
        if d.abs() < 1e-8 * w2 {
            if envelope {
                return decay * (1. + v.abs() * time);
            }
            return 1. - decay * (1. + v * time);
        }
        if d < 0. {
            let w = (-d).sqrt();
            if envelope {
                return decay * 1_f64.hypot(v / w);
            }
            let (sin, cos) = (w * time).sin_cos();
            return 1. - decay * (cos + v / w * sin);
        }
        let r1 = -w2 / (a + d.sqrt());
        let r2 = -a - d.sqrt();
        let c = (self.velocity + r2) / (r1 - r2);
        let first = c * (r1 * time).exp();
        let second = (-1. - c) * (r2 * time).exp();
        if envelope {
            first.abs() + second.abs()
        } else {
            1. + first + second
        }
    }

    pub fn sample(&self, seconds: f64) -> f64 {
        if seconds <= 0. {
            0.
        } else {
            self.response(seconds, false)
        }
    }

    pub fn duration_ms(&self) -> f64 {
        let (mut low, mut high) = (0., 60.);
        for _ in 0..32 {
            let mid = (low + high) / 2.;
            if self.response(mid, true) > 0.001 {
                low = mid;
            } else {
                high = mid;
            }
        }
        (high * 1000.).ceil().clamp(1., 60000.)
    }
}

/// Each layer row is the scene index, x and y displacement and opacity.
pub fn layers(kind: &str, direction: &str, t: f64, size: [f64; 2]) -> [[f64; 4]; 2] {
    let [dx, dy] = match direction {
        "left" => [-size[0], 0.],
        "right" => [size[0], 0.],
        "top" => [0., -size[1]],
        "bottom" => [0., size[1]],
        _ => [0.; 2],
    };
    let alpha = t.clamp(0., 1.);
    match kind {
        "dissolve" => [[0., 0., 0., 1. - alpha], [1., 0., 0., alpha]],
        "moveOut" | "slideOut" => {
            let slide = kind == "slideOut";
            let distance = if slide { 0.25 } else { 0. };
            [
                [1., -dx * (1. - t) * distance, -dy * (1. - t) * distance, 1.],
                [0., dx * t, dy * t, if slide { 1. - alpha } else { 1. }],
            ]
        }
        _ => {
            let distance = match kind {
                "push" => 1.,
                "slideIn" => 0.25,
                _ => 0.,
            };
            [
                [
                    0.,
                    -dx * t * distance,
                    -dy * t * distance,
                    if kind == "slideIn" { 1. - alpha } else { 1. },
                ],
                [1., dx * (1. - t), dy * (1. - t), 1.],
            ]
        }
    }
}

/// Preorder input records contain a parent, a kind/name identity, a content
/// identity and the pose (frame, RGBA, opacity and visibility).
pub type Layer = [f64; 11];
/// A matched pair records its projected parent, both slots and both poses.
/// A missing slot denotes a dissolving subtree whose descendants stay intact.
pub type Pair = [f64; 19];

fn children(input: &[Layer]) -> Result<Vec<Vec<usize>>, Error> {
    let mut lists = vec![Vec::new(); input.len()];
    for (i, row) in input.iter().enumerate().skip(1) {
        let parent = row[0] as usize;
        if parent >= i || row[0] != parent as f64 {
            return Err(Error::InvalidBatch);
        }
        lists[parent].push(i);
    }
    Ok(lists)
}

pub fn pairs(from: &[Layer], to: &[Layer]) -> Result<Vec<Pair>, Error> {
    if from.is_empty() || to.is_empty() {
        return Err(Error::InvalidBatch);
    }
    let source = children(from)?;
    let target = children(to)?;
    let pair = |parent: f64, first: Option<usize>, second: Option<usize>| {
        let mut row = [0.; 19];
        row[0] = parent;
        row[1] = first.map_or(-1., |i| i as f64);
        row[2] = second.map_or(-1., |i| i as f64);
        if let Some(i) = first {
            row[3..11].copy_from_slice(&from[i][3..]);
        }
        if let Some(i) = second {
            row[11..].copy_from_slice(&to[i][3..]);
        }
        row
    };
    let mut result = vec![pair(-1., Some(0), Some(0))];
    let mut used = vec![false; from.len()];
    let mut index = 0;
    while index < result.len() {
        let parent = index as f64;
        let row = result[index];
        index += 1;
        if row[1] < 0. || row[2] < 0. {
            continue;
        }
        let old = &source[row[1] as usize];
        let new = &target[row[2] as usize];
        if old.is_empty() && new.is_empty() {
            continue;
        }
        let mut names = HashMap::<u32, VecDeque<usize>>::new();
        for &i in old {
            names.entry(from[i][1] as u32).or_default().push_back(i);
        }
        for &j in new {
            let mut first = names
                .get_mut(&(to[j][1] as u32))
                .and_then(VecDeque::pop_front);
            if let Some(i) = first {
                used[i] = true;
                if from[i][2] != to[j][2] {
                    result.push(pair(parent, Some(i), None));
                    first = None;
                }
            }
            result.push(pair(parent, first, Some(j)));
        }
        for &i in old {
            if !used[i] {
                result.push(pair(parent, Some(i), None));
            }
        }
    }
    Ok(result)
}

pub fn sample(pair: &Pair, t: f64) -> [f64; 7] {
    let (a, b) = (&pair[3..11], &pair[11..]);
    let mut pose = [0.; 7];
    if pair[1] < 0. || pair[2] < 0. {
        pose[6] = if pair[1] < 0. {
            b[6] * t.clamp(0., 1.)
        } else {
            a[6] * (1. - t).clamp(0., 1.)
        };
        return pose;
    }
    let lerp = |a: f64, b: f64| a + (b - a) * t;
    for i in 0..5 {
        pose[i] = lerp(a[i], b[i]);
    }
    pose[2] = pose[2].max(0.001);
    pose[3] = pose[3].max(0.001);
    let first = (a[5] as u32).to_be_bytes();
    let second = (b[5] as u32).to_be_bytes();
    let color = [0, 1, 2, 3].map(|i| lerp(f64::from(first[i]), f64::from(second[i])).round() as u8);
    pose[5] = f64::from(u32::from_be_bytes(color));
    pose[6] = lerp(a[6] * a[7], b[6] * b[7]).clamp(0., 1.);
    pose
}
