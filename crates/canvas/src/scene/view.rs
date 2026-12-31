//! Camera transforms and input constraints, in CSS pixels.
use std::collections::HashSet;

use super::Frame;
use super::Point;
use super::sin_cos;

pub struct Camera {
    pub scale: f64,
    pub pan: Point,
}

impl Default for Camera {
    fn default() -> Self {
        Self {
            scale: 1.,
            pan: [0.; 2],
        }
    }
}

impl Camera {
    pub fn world(&self, [x, y]: Point) -> Point {
        [
            (x - self.pan[0]) / self.scale,
            (y - self.pan[1]) / self.scale,
        ]
    }

    pub fn pan_by(&mut self, [dx, dy]: Point, step: bool) {
        let distance = if step { -60. } else { 1. };
        self.pan[0] += dx * distance;
        self.pan[1] += dy * distance;
    }

    pub fn zoom(&mut self, point: Point, factor: f64, limits: Point) {
        let world = self.world(point);
        self.scale = Self::constrain(self.scale * factor, limits);
        self.pan = [
            point[0] - world[0] * self.scale,
            point[1] - world[1] * self.scale,
        ];
    }

    pub fn constrain(scale: f64, [min, max]: Point) -> f64 {
        scale.max(min).min(max)
    }

    pub fn fit_scale([w, h]: Point, [width, height]: Point, [px, py]: Point) -> f64 {
        ((width - 2. * px) / w).min((height - 2. * py) / h)
    }

    pub fn fit(&mut self, [x, y, w, h]: [f64; 4], area: Point, padding: Point, limits: Point) {
        self.scale = Self::constrain(Self::fit_scale([w, h], area, padding), limits);
        self.pan = [
            area[0] / 2. - (x + w / 2.) * self.scale,
            area[1] / 2. - (y + h / 2.) * self.scale,
        ];
    }
}

pub fn snap_angle(origin: Point, target: Point, [w, h]: Point, step: f64) -> Point {
    let dx = (target[0] - origin[0]) * w;
    let dy = (target[1] - origin[1]) * h;
    let turns = dy.atan2(dx) / step;
    // At an exact negative half step the editor snaps toward positive infinity.
    let angle = if turns - turns.floor() == 0.5 {
        turns.ceil()
    } else {
        turns.round()
    } * step;
    let length = dx.hypot(dy);
    [
        origin[0] + angle.cos() * length / w,
        origin[1] + angle.sin() * length / h,
    ]
}

pub fn split_cubic([a, b, c, d]: [Point; 4], t: f64) -> [Point; 7] {
    let lerp = |a: Point, b: Point| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    let (ab, bc, cd) = (lerp(a, b), lerp(b, c), lerp(c, d));
    let (p, q) = (lerp(ab, bc), lerp(bc, cd));
    [a, ab, p, lerp(p, q), q, cd, d]
}

/// One pane's ordered selection. Node and width handles never enter history.
pub struct Selection {
    ids: Vec<String>,
    pub contour: u32,
    pub node: u32,
    nodes: Vec<u32>,
    widths: Vec<String>,
}

impl Default for Selection {
    fn default() -> Self {
        Self {
            ids: Vec::new(),
            contour: 0,
            node: 0,
            nodes: vec![0],
            widths: Vec::new(),
        }
    }
}

fn toggle<T: PartialEq>(list: &mut Vec<T>, value: T, additive: bool) {
    if !additive {
        list.clear();
    } else if let Some(i) = list.iter().position(|item| item == &value) {
        list.remove(i);
        return;
    }
    list.push(value);
}

impl Selection {
    pub fn ids(&self) -> &[String] {
        &self.ids
    }
    pub fn nodes(&self) -> &[u32] {
        &self.nodes
    }
    pub fn widths(&self) -> &[String] {
        &self.widths
    }

    pub fn set(&mut self, mut ids: Vec<String>) {
        if ids.len() > 1 {
            let mut seen = HashSet::with_capacity(ids.len());
            ids.retain(|id| seen.insert(id.clone()));
        }
        *self = Self {
            ids,
            ..Self::default()
        };
    }
    pub fn add(&mut self, id: String) {
        if !self.ids.contains(&id) {
            self.ids.push(id);
        }
    }
    pub fn toggle(&mut self, id: String) {
        toggle(&mut self.ids, id, true);
    }
    pub fn retain(&mut self, contains: impl Fn(&str) -> bool) -> bool {
        let before = self.ids.len();
        self.ids.retain(|id| contains(id));
        self.ids.len() != before
    }
    pub fn select_node(&mut self, contour: u32, node: u32, additive: bool) {
        toggle(&mut self.nodes, node, additive && self.contour == contour);
        self.contour = contour;
        self.node = node;
    }

    pub fn select_all_nodes(&mut self, count: u32) {
        self.nodes = (0..count).collect();
    }

    pub fn select_width(&mut self, id: String, additive: bool) {
        toggle(&mut self.widths, id, additive);
    }
    pub fn clear_widths(&mut self) {
        self.widths.clear();
    }

    pub fn marquee(&mut self, frame: Frame, points: &[Point], [x, y, width, height]: [f64; 4]) {
        let (sin, cos) = sin_cos(frame.rotation);
        let cx = frame.x + frame.width / 2.;
        let cy = frame.y + frame.height / 2.;
        self.nodes.clear();
        for (i, &[px, py]) in points.iter().enumerate() {
            let dx = (px - 0.5) * frame.width;
            let dy = (py - 0.5) * frame.height;
            let x1 = cx + (dx * cos - dy * sin);
            let y1 = cy + (dx * sin + dy * cos);
            if x1 >= x && x1 <= x + width && y1 >= y && y1 <= y + height {
                self.nodes.push(i as u32);
            }
        }
    }
}
