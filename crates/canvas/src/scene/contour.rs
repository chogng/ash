//! Cubic path geometry for editing and drawing. A contour node stores an
//! anchor, incoming and outgoing handles in normalized coordinates, and a
//! radius in design pixels. Generated nodes are never written to the file.

use std::f64::consts::PI;

use super::Frame;
use super::Point;
use super::rotate;
use super::vector::at;
use super::vector::distance;

type Node = [f64; 7];

fn offset(p: Point, v: Point, amount: f64) -> Point {
    [0, 1].map(|i| p[i] + v[i] * amount)
}

fn curve([a, b, c, d, e, f, g, h]: [f64; 8]) -> [Point; 4] {
    [[a, b], [c, d], [e, f], [g, h]]
}

pub fn point_bounds(points: &[Point], minimum: f64) -> [f64; 4] {
    let Some(&first) = points.first() else {
        return [0., 0., 1., 1.];
    };
    let (mut low, mut high) = (first, first);
    for &p in points {
        for axis in 0..2 {
            low[axis] = low[axis].min(p[axis]);
            high[axis] = high[axis].max(p[axis]);
        }
    }
    [
        low[0],
        low[1],
        minimum.max(high[0] - low[0]),
        minimum.max(high[1] - low[1]),
    ]
}

pub fn normalize(points: &mut [Point]) -> [f64; 4] {
    let bounds @ [x, y, w, h] = point_bounds(points, 1.);
    for point in points {
        *point = [(point[0] - x) / w, (point[1] - y) / h];
    }
    bounds
}

/// The four cubic arcs use the same unit square as path nodes.
pub fn primitive(ellipse: bool) -> [[Point; 3]; 4] {
    if !ellipse {
        return [[0., 0.], [1., 0.], [1., 1.], [0., 1.]].map(|p| [p; 3]);
    }
    let k = 0.5522847498307936 / 2.;
    [
        [[0.5, 0.], [0.5 - k, 0.], [0.5 + k, 0.]],
        [[1., 0.5], [1., 0.5 - k], [1., 0.5 + k]],
        [[0.5, 1.], [0.5 + k, 1.], [0.5 - k, 1.]],
        [[0., 0.5], [0., 0.5 + k], [0., 0.5 - k]],
    ]
}

/// Prefer the existing traversal when two endpoint distances tie. The
/// threshold for fusing coincident anchors is measured in design pixels.
pub fn join([a, b, c, d]: [Point; 4], [w, h]: Point) -> [bool; 3] {
    let mut best = f64::INFINITY;
    let mut plan = [false; 3];
    for (left, p) in [b, a].into_iter().enumerate() {
        for (right, q) in [c, d].into_iter().enumerate() {
            let gap = ((p[0] - q[0]) * w).hypot((p[1] - q[1]) * h);
            if gap < best {
                best = gap;
                plan = [left == 1, right == 1, gap < 1e-8];
            }
        }
    }
    plan
}

/// Source ranges for each open piece. A loop wraps across the first anchor.
/// The host can slice the existing records without copying opaque attributes.
pub fn cut(count: usize, closed: bool, index: usize) -> Vec<usize> {
    if index >= count || count < 2 {
        return Vec::new();
    }
    if closed {
        return vec![index, count, 0, index + 1];
    }
    let mut pieces = Vec::new();
    if index > 0 {
        pieces.extend([0, index + 1, 0, 0]);
    }
    if index + 1 < count {
        pieces.extend([index, count, 0, 0]);
    }
    pieces
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Handles {
    Corner,
    Free,
    Angle,
    Equal,
}

/// Return changed handles in selection order. An endpoint uses a one-sided
/// tangent. Interior and cyclic tangents span both neighboring anchors.
pub fn handles(
    nodes: &[Node],
    selected: &[u32],
    closed: bool,
    size: Point,
    mode: Handles,
) -> Vec<f64> {
    let mut edits = Vec::new();
    for &slot in selected {
        let i = slot as usize;
        let Some(&[x, y, ix, iy, ox, oy, _]) = nodes.get(i) else {
            continue;
        };
        let p = [x, y];
        let incoming = [ix, iy];
        let outgoing = [ox, oy];
        let [a, b] = match mode {
            Handles::Corner => [p, p],
            Handles::Free => [incoming, outgoing],
            Handles::Angle | Handles::Equal => {
                let prev = if i > 0 {
                    i - 1
                } else if closed {
                    nodes.len() - 1
                } else {
                    i
                };
                let next = if i + 1 < nodes.len() {
                    i + 1
                } else if closed {
                    0
                } else {
                    i
                };
                let divisor = if prev == i || next == i { 3. } else { 6. };
                let delta = [0, 1].map(|j| {
                    if outgoing == p {
                        (nodes[next][j] - nodes[prev][j]) * size[j] / divisor
                    } else {
                        (outgoing[j] - p[j]) * size[j]
                    }
                });
                let length = delta[0].hypot(delta[1]);
                let scale = if length == 0. {
                    0.
                } else if mode == Handles::Equal || incoming == p {
                    1.
                } else {
                    ((ix - x) * size[0]).hypot((iy - y) * size[1]) / length
                };
                [
                    [0, 1].map(|j| p[j] - delta[j] * scale / size[j]),
                    [0, 1].map(|j| p[j] + delta[j] / size[j]),
                ]
            }
        };
        edits.extend([f64::from(slot), a[0], a[1], b[0], b[1]]);
    }
    edits
}

pub fn move_node(
    mut node: [Point; 3],
    point: usize,
    target: Point,
    size: Point,
    mode: &str,
) -> [Point; 3] {
    if point == 0 {
        let [x, y] = node[0];
        for handle in &mut node[1..] {
            handle[0] += target[0] - x;
            handle[1] += target[1] - y;
        }
    } else if mode != "none" {
        node[3 - point] = super::vector::mirror(
            node[0],
            target,
            node[3 - point],
            size,
            mode == "angle-length",
        );
    }
    node[point] = target;
    node
}

/// Tight bounds use the two derivative roots on each axis. Return both the
/// new rotated layer frame and the local origin used to normalize handles.
pub fn fit(frame: Frame, segments: &[[f64; 8]]) -> [f64; 6] {
    let mut points = Vec::new();
    for row in segments {
        let controls = curve(*row);
        points.extend([controls[0], controls[3]]);
        for axis in 0..2 {
            let [p, q, r, s] = controls.map(|p| p[axis]);
            let a = -p + 3. * q - 3. * r + s;
            let b = 2. * (p - 2. * q + r);
            let c = q - p;
            let mut include = |t| {
                if t > 0. && t < 1. {
                    points.push(at(controls, t));
                }
            };
            if a.abs() < 1e-12 {
                if b.abs() >= 1e-12 {
                    include(-c / b);
                }
            } else {
                let d = b * b - 4. * a * c;
                if d >= 0. {
                    include((-b + d.sqrt()) / (2. * a));
                    include((-b - d.sqrt()) / (2. * a));
                }
            }
        }
    }
    let [x, y, w, h] = point_bounds(&points, 0.);
    let left = x * frame.width;
    let top = y * frame.height;
    let width = (w * frame.width).max(1e-6);
    let height = (h * frame.height).max(1e-6);
    let [dx, dy] = rotate(
        [
            left + width / 2. - frame.width / 2.,
            top + height / 2. - frame.height / 2.,
        ],
        frame.rotation,
    );
    [
        frame.x + frame.width / 2. + dx - width / 2.,
        frame.y + frame.height / 2. + dy - height / 2.,
        width,
        height,
        left,
        top,
    ]
}

/// Locate a trim distance along an open path. Split the original cubic at
/// this parameter, retaining the exact unsampled body of the stroke.
pub fn trim(segments: &[[f64; 8]], size: Point, mut remaining: f64) -> Option<Point> {
    let gap = |p: Point, q: Point| ((p[0] - q[0]) * size[0]).hypot((p[1] - q[1]) * size[1]);
    for (i, row) in segments.iter().enumerate() {
        let controls = curve(*row);
        let mut prev = controls[0];
        for step in 1..=64 {
            let mut high = f64::from(step) / 64.;
            let current = at(controls, high);
            let length = gap(prev, current);
            if length > remaining {
                let mut low = f64::from(step - 1) / 64.;
                for _ in 0..24 {
                    let middle = (low + high) / 2.;
                    if gap(prev, at(controls, middle)) < remaining {
                        low = middle;
                    } else {
                        high = middle;
                    }
                }
                return Some([i as f64, (low + high) / 2.]);
            }
            remaining -= length;
            prev = current;
        }
    }
    None
}

struct Corner {
    p: Point,
    u: Point,
    v: Point,
    angle: f64,
    trim: f64,
}

impl Corner {
    fn from_nodes(before: Node, node: Node, after: Node, [w, h]: Point) -> Option<Self> {
        let pixel = |a: Node| [a[0] * w, a[1] * h];
        let straight = |a: Node, b: Node| {
            let p = pixel(a);
            let q = pixel(b);
            let length = distance(p, q);
            [[a[4] * w, a[5] * h], [b[2] * w, b[3] * h]]
                .iter()
                .all(|r| {
                    let area = (r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0]);
                    area.abs() < 1e-7 * length.max(1.)
                        && distance(p, *r) + distance(*r, q) < length + 1e-7
                })
        };
        if node[6] <= 0. || !straight(before, node) || !straight(node, after) {
            return None;
        }
        let (a, p, b) = (pixel(before), pixel(node), pixel(after));
        let (left, right) = (distance(a, p), distance(b, p));
        if left.min(right) < 1e-8 {
            return None;
        }
        let u = [0, 1].map(|i| (a[i] - p[i]) / left);
        let v = [0, 1].map(|i| (b[i] - p[i]) / right);
        let angle = (u[0] * v[0] + u[1] * v[1]).clamp(-1., 1.).acos();
        if angle < 1e-5 || PI - angle < 1e-5 {
            return None;
        }
        Some(Self {
            p,
            u,
            v,
            angle,
            trim: (node[6] / (angle / 2.).tan()).min(left).min(right),
        })
    }

    fn emit(&self, factor: f64, smooth: f64, mut push: impl FnMut(Point, Point, Point)) {
        let Self {
            p,
            u,
            v,
            angle,
            trim,
        } = *self;
        let trim = trim * factor;
        let radius = trim * (angle / 2.).tan();
        let turn = PI - angle;
        let a = offset(p, u, trim);
        let b = offset(p, v, trim);
        if smooth <= 1e-6 {
            let handle = 4. / 3. * (turn / 4.).tan() * radius;
            push(a, a, offset(a, u, -handle));
            push(b, offset(b, v, -handle), b);
            return;
        }
        // A cubic at each end joins the straight edge at zero curvature.
        // The central arc covers the remainder of the turn.
        let alpha = smooth * turn / 2.;
        let extent = trim * (1. + smooth);
        let sign = (u[1] * v[0] - u[0] * v[1]).signum();
        let center = offset(a, [sign * u[1], -sign * u[0]], radius);
        let spin = |[x, y]: Point, angle: f64| {
            let (sin, cos) = angle.sin_cos();
            [
                center[0] + (x - center[0]) * cos - (y - center[1]) * sin,
                center[1] + (x - center[0]) * sin + (y - center[1]) * cos,
            ]
        };
        let tangent = |[x, y]: Point| {
            [
                -sign * (y - center[1]) / radius,
                sign * (x - center[0]) / radius,
            ]
        };
        let (start, end) = (offset(p, u, extent), offset(p, v, extent));
        let (left, right) = (spin(a, sign * alpha), spin(b, -sign * alpha));
        let (t1, t2) = (tangent(left), tangent(right));
        let transition = radius * (alpha / 2.).tan();
        let arc = 4. / 3. * ((turn - 2. * alpha) / 4.).tan() * radius;
        let c1 = offset(left, t1, -transition);
        let c2 = offset(right, t2, transition);
        let two_thirds = |a: Point, b: Point| [0, 1].map(|i| a[i] + (b[i] - a[i]) * 2. / 3.);
        push(start, start, two_thirds(start, c1));
        push(left, c1, offset(left, t1, arc));
        push(right, offset(right, t2, -arc), c2);
        push(end, two_thirds(end, c2), end);
    }
}

pub fn rounded(nodes: &[Node], closed: bool, size: Point, smoothing: f64) -> Vec<Node> {
    let n = nodes.len();
    if n == 0 {
        return vec![];
    }
    let corners: Vec<_> = (0..n)
        .map(|i| {
            if !closed && (i == 0 || i + 1 == n) {
                return None;
            }
            Corner::from_nodes(nodes[(i + n - 1) % n], nodes[i], nodes[(i + 1) % n], size)
        })
        .collect();
    // Adjacent radii share the edge. Reduce smoothing before shrinking radii.
    let trim = |i: usize| corners[i].as_ref().map_or(0., |c| c.trim);
    let mut factors = vec![1_f64; n];
    let mut smooth = vec![smoothing; n];
    let pixel = |i: usize| [nodes[i][0] * size[0], nodes[i][1] * size[1]];
    let edges = || (0..n - usize::from(!closed)).map(|i| (i, (i + 1) % n));
    for (i, j) in edges() {
        let sum = trim(i) + trim(j);
        let length = distance(pixel(i), pixel(j));
        if sum > length {
            factors[i] = factors[i].min(length / sum);
            factors[j] = factors[j].min(length / sum);
        }
    }
    for (i, j) in edges() {
        let base = trim(i) * factors[i] + trim(j) * factors[j];
        if base > 0. {
            let available = (distance(pixel(i), pixel(j)) / base - 1.).max(0.);
            smooth[i] = smooth[i].min(available);
            smooth[j] = smooth[j].min(available);
        }
    }
    let mut result = Vec::with_capacity(n);
    for (i, node) in nodes.iter().enumerate() {
        if let Some(corner) = &corners[i] {
            corner.emit(factors[i], smooth[i], |p, a, b| {
                let [w, h] = size;
                result.push([
                    p[0] / w,
                    p[1] / h,
                    a[0] / w,
                    a[1] / h,
                    b[0] / w,
                    b[1] / h,
                    -1.,
                ]);
            });
        } else {
            let mut row = *node;
            if corners[(i + n - 1) % n].is_some() {
                row[2..4].copy_from_slice(&node[..2]);
            }
            if corners[(i + 1) % n].is_some() {
                row[4..6].copy_from_slice(&node[..2]);
            }
            row[6] = i as f64;
            result.push(row);
        }
    }
    result
}
