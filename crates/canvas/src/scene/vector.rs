//! Cubic editing in normalized coordinates. Geometric tolerances are evaluated
//! after placing the controls in design pixels.
mod edit;
mod topology;
pub use topology::NetworkEdit;

use super::Point;
use super::SceneError;
use super::flatten_cubic;
use super::project_segment;
use super::winding;

type Curve = [Point; 4];

pub fn at([a, b, c, d]: Curve, t: f64) -> Point {
    let u = 1. - t;
    [0, 1].map(|i| {
        u * u * u * a[i] + 3. * u * u * t * b[i] + 3. * u * t * t * c[i] + t * t * t * d[i]
    })
}

pub(super) fn distance(a: Point, b: Point) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Return the nearest segment and its original cubic parameter.
pub fn nearest(
    segments: &[[f64; 8]],
    size: Point,
    point: Point,
    mut tolerance: f64,
) -> Option<[f64; 3]> {
    let mut best = None;
    for (index, &[a, b, c, d, e, f, g, h]) in segments.iter().enumerate() {
        let curve = [[a, b], [c, d], [e, f], [g, h]];
        // The hull provides a conservative rejection before refinement.
        if (0..2).any(|i| {
            curve.iter().all(|p| p[i] * size[i] < point[i] - tolerance)
                || curve.iter().all(|p| p[i] * size[i] > point[i] + tolerance)
        }) {
            continue;
        }
        let gap = |t| {
            let [x, y] = at(curve, t);
            distance([x * size[0], y * size[1]], point)
        };
        for step in 0..32 {
            let mut low = f64::from(step) / 32.;
            let mut high = f64::from(step + 1) / 32.;
            for _ in 0..12 {
                let a = low + (high - low) / 3.;
                let b = high - (high - low) / 3.;
                if gap(a) < gap(b) {
                    high = b;
                } else {
                    low = a;
                }
            }
            let t = (low + high) / 2.;
            let current = gap(t);
            if current < tolerance {
                tolerance = current;
                best = Some([index as f64, t, current]);
            }
        }
    }
    best
}

pub fn mirror(origin: Point, target: Point, opposite: Point, size: Point, equal: bool) -> Point {
    let pixels = |p: Point| [0, 1].map(|i| (p[i] - origin[i]) * size[i]);
    let d = pixels(target);
    let length = d[0].hypot(d[1]);
    let ratio = if equal {
        1.
    } else if length == 0. {
        0.
    } else {
        let other = pixels(opposite);
        other[0].hypot(other[1]) / length
    };
    [0, 1].map(|i| origin[i] - d[i] * ratio / size[i])
}

#[derive(Clone, Copy)]
struct Edge {
    start: usize,
    end: usize,
    curve: Curve,
}

impl Edge {
    fn reverse(self) -> Self {
        let mut curve = self.curve;
        curve.reverse();
        Self {
            start: self.end,
            end: self.start,
            curve,
        }
    }
}

const FACE_STEPS: i32 = 24;

fn samples(curve: Curve) -> impl Iterator<Item = Point> {
    (0..FACE_STEPS).map(move |step| at(curve, f64::from(step) / f64::from(FACE_STEPS)))
}

pub fn polygon(rows: &[[f64; 8]]) -> Vec<Point> {
    rows.iter()
        .flat_map(|&[a, b, c, d, e, f, g, h]| samples([[a, b], [c, d], [e, f], [g, h]]))
        .collect()
}

/// Keep the polygons produced by face discovery for subsequent paint hits.
/// The host only needs the edge order to project its vertices and color keys.
pub struct Regions {
    pub rows: Vec<f64>,
    polygons: Vec<(f64, Vec<Point>)>,
    children: Vec<Vec<usize>>,
}

impl Regions {
    pub fn pick(&self, point: Point) -> Option<usize> {
        let mut best = None;
        let mut area = f64::INFINITY;
        for (i, (size, polygon)) in self.polygons.iter().enumerate() {
            if *size < area && winding(polygon, point) % 2 != 0 {
                best = Some(i);
                area = *size;
            }
        }
        best
    }

    /// An empty face still cuts a hole in its enclosing filled region.
    pub fn fills(&self, enabled: &[u8]) -> Result<Vec<i32>, SceneError> {
        if enabled.len() != self.children.len() {
            return Err(SceneError::InvalidScene);
        }
        let mut rows = Vec::new();
        for (i, holes) in self.children.iter().enumerate() {
            if enabled[i] != 0 {
                rows.push(i as i32);
                rows.extend(holes.iter().map(|&h| !(h as i32)));
            }
        }
        Ok(rows)
    }

    /// Negative means transparent. Zero inherits the path color. Positive
    /// values are one-based source paint indices.
    pub fn paint(
        &self,
        contours: &[[f64; 8]],
        lengths: &[u32],
        even_odd: bool,
    ) -> Result<Vec<i32>, SceneError> {
        let mut remaining = contours;
        let mut polygons = Vec::with_capacity(lengths.len());
        for &length in lengths {
            let (rows, tail) = remaining
                .split_at_checked(length as usize)
                .ok_or(SceneError::InvalidScene)?;
            polygons.push(polygon(rows));
            remaining = tail;
        }
        if !remaining.is_empty() {
            return Err(SceneError::InvalidScene);
        }
        Ok(self
            .polygons
            .iter()
            .map(|(_, boundary)| {
                let point = interior(boundary);
                let (mut total, mut color) = (0, 0);
                for (index, outline) in polygons.iter().enumerate() {
                    let delta = winding(outline, point);
                    total += delta;
                    if delta % 2 != 0 {
                        color = index as i32 + 1;
                    }
                }
                if total == 0 || (even_odd && total % 2 == 0) {
                    -1
                } else {
                    color
                }
            })
            .collect())
    }
}

struct Face {
    first: usize,
    area: f64,
    boundary: Vec<usize>,
    polygon: Vec<Point>,
}

fn interior(polygon: &[Point]) -> Point {
    let [a, b] = [polygon[0], polygon[1]];
    let length = distance(a, b);
    let length = if length == 0. { 1. } else { length };
    [
        (a[0] + b[0]) / 2. - (b[1] - a[1]) / length * 1e-7,
        (a[1] + b[1]) / 2. + (b[0] - a[0]) / length * 1e-7,
    ]
}

pub struct Network {
    vertices: usize,
    edges: Vec<Edge>,
}

impl Network {
    pub fn new(vertices: usize, rows: &[[f64; 10]]) -> Result<Self, SceneError> {
        if vertices > 10000 || rows.len() > 10000 {
            return Err(SceneError::InvalidScene);
        }
        let mut edges = Vec::with_capacity(rows.len());
        for &[s, t, ax, ay, bx, by, cx, cy, dx, dy] in rows {
            let start = s as usize;
            let end = t as usize;
            if start >= vertices || end >= vertices || s != start as f64 || t != end as f64 {
                return Err(SceneError::InvalidScene);
            }
            edges.push(Edge {
                start,
                end,
                curve: [[ax, ay], [bx, by], [cx, cy], [dx, dy]],
            });
        }
        Ok(Self { vertices, edges })
    }

    /// The header gives area, edge count, enclosing face and an interior
    /// probe. Bridges are traversed but excluded from the stable paint key.
    pub fn regions(&self) -> Regions {
        let half = |i: usize| {
            if i % 2 == 0 {
                self.edges[i / 2]
            } else {
                self.edges[i / 2].reverse()
            }
        };
        let count = self.edges.len() * 2;
        let mut outgoing = vec![Vec::new(); self.vertices];
        for i in 0..count {
            let edge = half(i);
            let [a, b, _, d] = edge.curve;
            let p = if a == b { d } else { b };
            outgoing[edge.start].push(((p[1] - a[1]).atan2(p[0] - a[0]), i));
        }
        let mut next = vec![0; count];
        for list in &mut outgoing {
            list.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
            for (i, &(_, side)) in list.iter().enumerate() {
                next[side ^ 1] = list[(i + list.len() - 1) % list.len()].1;
            }
        }
        let mut owner = vec![usize::MAX; count];
        let mut faces = Vec::new();
        let mut boundary = Vec::new();
        let mut polygon = Vec::new();
        for first in 0..count {
            if owner[first] != usize::MAX {
                continue;
            }
            let mut side = first;
            let mut area = 0.;
            let start = half(first).curve[0];
            let mut last = start;
            boundary.clear();
            polygon.clear();
            while owner[side] == usize::MAX {
                owner[side] = first;
                boundary.push(side);
                let curve = half(side).curve;
                for p in samples(curve) {
                    polygon.push(p);
                    area = area + last[0] * p[1] - p[0] * last[1];
                    last = p;
                }
                side = next[side];
            }
            area = area + last[0] * start[1] - start[0] * last[1];
            if area <= 1e-12 {
                continue;
            }
            faces.push(Face {
                first,
                area,
                boundary: std::mem::take(&mut boundary),
                polygon: std::mem::take(&mut polygon),
            });
        }
        let mut result = Vec::new();
        let mut children = vec![Vec::new(); faces.len()];
        for (index, face) in faces.iter().enumerate() {
            // Adjacent faces share one or more half-edges. Only a disconnected
            // enclosing loop can contribute a hole to the fill contour.
            let mut parent = -1.;
            let mut area = f64::INFINITY;
            for (i, candidate) in faces.iter().enumerate() {
                if candidate.area > face.area
                    && candidate.area < area
                    && !face
                        .boundary
                        .iter()
                        .any(|&side| owner[side ^ 1] == candidate.first)
                    && winding(&candidate.polygon, face.polygon[0]) % 2 != 0
                {
                    parent = i as f64;
                    area = candidate.area;
                }
            }
            result.extend([face.area, face.boundary.len() as f64, parent]);
            if parent >= 0. {
                children[parent as usize].push(index);
            }
            result.extend(interior(&face.polygon));
            for &i in &face.boundary {
                result.push(if owner[i ^ 1] == face.first {
                    -(i as f64) - 1.
                } else {
                    i as f64
                });
            }
        }
        Regions {
            rows: result,
            children,
            polygons: faces.into_iter().map(|f| (f.area, f.polygon)).collect(),
        }
    }

    /// Oriented runs stop at junctions, with closed degree-two cycles last.
    /// The sign of a run's length indicates closure.
    pub fn strokes(&self) -> Vec<i32> {
        let mut incident = vec![Vec::new(); self.vertices];
        for (i, edge) in self.edges.iter().enumerate() {
            incident[edge.start].push(i);
            incident[edge.end].push(i);
        }
        let mut seen = vec![false; self.edges.len()];
        let mut result = Vec::new();
        let mut walk = |mut edge: usize, start: usize| {
            if seen[edge] {
                return;
            }
            let index = result.len();
            result.push(0);
            let mut vertex = start;
            while !seen[edge] {
                seen[edge] = true;
                let current = self.edges[edge];
                let reversed = current.start != vertex;
                result.push((edge * 2 + usize::from(reversed)) as i32);
                vertex = if reversed { current.start } else { current.end };
                if vertex == start || incident[vertex].len() != 2 {
                    break;
                }
                let adjacent = &incident[vertex];
                edge = adjacent[usize::from(adjacent[0] == edge)];
            }
            let count = (result.len() - index - 1) as i32;
            result[index] = if vertex == start { -count } else { count };
        };
        for (vertex, edges) in incident.iter().enumerate() {
            if edges.len() != 2 {
                for &i in edges {
                    walk(i, vertex);
                }
            }
        }
        for (i, e) in self.edges.iter().enumerate() {
            walk(i, e.start);
        }
        result
    }

    /// Retain original samples across successive merges so the error bound
    /// applies to the authored curve rather than the previous approximation.
    pub fn simplify(mut self, size: Point, tolerance: f64, heal: Option<&[u32]>) -> Vec<f64> {
        let mut incident = vec![Vec::new(); self.vertices];
        let precision = (tolerance / 8.).clamp(0.001, 0.05);
        let mut samples = Vec::with_capacity(self.edges.len());
        for (i, edge) in self.edges.iter_mut().enumerate() {
            incident[edge.start].push(i);
            if edge.start != edge.end {
                incident[edge.end].push(i);
            }
            edge.curve = edge.curve.map(|p| [p[0] * size[0], p[1] * size[1]]);
            samples.push(flatten_cubic(edge.curve, precision));
        }
        let mut eligible = vec![heal.is_none(); self.vertices];
        for &i in heal.unwrap_or_default() {
            if let Some(v) = eligible.get_mut(i as usize) {
                *v = true;
            }
        }
        let mut output = Vec::new();
        for _ in 0..3 {
            let before = output.len();
            for vertex in 0..self.vertices {
                let &[first, second] = incident[vertex].as_slice() else {
                    continue;
                };
                if !eligible[vertex] || samples[first].len() + samples[second].len() > 4097 {
                    continue;
                }
                let mut left = self.edges[first];
                let mut right = self.edges[second];
                let reverse_left = left.end != vertex;
                let reverse_right = right.start != vertex;
                if reverse_left {
                    left = left.reverse();
                }
                if reverse_right {
                    right = right.reverse();
                }
                if left.start == right.end {
                    continue;
                }
                let mut points = samples[first].clone();
                if reverse_left {
                    points.reverse();
                }
                if reverse_right {
                    points.extend(samples[second].iter().rev().skip(1));
                } else {
                    points.extend(samples[second].iter().skip(1));
                }
                if points.len() < 2 {
                    continue;
                }
                let mut dense = vec![points[0]];
                for pair in points.windows(2) {
                    dense.push([0, 1].map(|i| (pair[0][i] + pair[1][i]) / 2.));
                    dense.push(pair[1]);
                }
                let curve = reunite(left.curve, right.curve)
                    .unwrap_or_else(|| fit(&dense, left.curve[1], right.curve[2]));
                if heal.is_none() {
                    let approx = flatten_cubic(curve, precision);
                    let within = |from: &[Point], to: &[Point]| {
                        from.iter().all(|&p| {
                            to.windows(2).any(|s| {
                                project_segment(p, s[0], s[1])[1]
                                    <= (tolerance - precision * 2.).max(0.)
                            })
                        })
                    };
                    if !within(&dense, &approx) || !within(&approx, &dense) {
                        continue;
                    }
                }
                let start = left.start;
                let end = right.end;
                self.edges[first] = Edge { start, end, curve };
                samples[first] = points;
                for i in [start, end] {
                    incident[i].retain(|&item| item != first && item != second);
                    incident[i].push(first);
                }
                incident[vertex].clear();
                output.extend([
                    vertex as f64,
                    first as f64,
                    second as f64,
                    start as f64,
                    end as f64,
                    curve[1][0] / size[0],
                    curve[1][1] / size[1],
                    curve[2][0] / size[0],
                    curve[2][1] / size[1],
                ]);
            }
            if before == output.len() {
                break;
            }
        }
        output
    }
}

fn reunite(left: Curve, right: Curve) -> Option<Curve> {
    let before = distance(left[2], left[3]);
    let t = before / (before + distance(right[0], right[1]));
    if !(t > 1e-8 && t < 1. - 1e-8) {
        return None;
    }
    let control = |a: Point, b: Point, s: f64| [0, 1].map(|i| a[i] + (b[i] - a[i]) / s);
    let curve = [
        left[0],
        control(left[0], left[1], t),
        control(right[3], right[2], 1. - t),
        right[3],
    ];
    for i in 0..=8 {
        let u = f64::from(i) / 8.;
        if distance(at(curve, u * t), at(left, u)) > 1e-7
            || distance(at(curve, t + u * (1. - t)), at(right, u)) > 1e-7
        {
            return None;
        }
    }
    Some(curve)
}

fn fit(points: &[Point], incoming: Point, outgoing: Point) -> Curve {
    let a = points[0];
    let b = points[points.len() - 1];
    let direction = |p: Point, h: Point, fallback: Point| {
        let h = if distance(h, p) > 1e-10 { h } else { fallback };
        let length = distance(h, p);
        if length == 0. {
            [0.; 2]
        } else {
            [0, 1].map(|i| (h[i] - p[i]) / length)
        }
    };
    let start = direction(a, incoming, points[1]);
    let end = direction(b, outgoing, points[points.len() - 2]);
    let dot = |x: Point, y: Point| x[0] * y[0] + x[1] * y[1];
    let total = points.windows(2).map(|s| distance(s[0], s[1])).sum::<f64>();
    let total = if total == 0. { 1. } else { total };
    let [mut aa, mut ab, mut bb, mut ax, mut bx, mut length] = [0.; 6];
    let mut last = a;
    for &p in points {
        length += distance(last, p);
        last = p;
        let t = length / total;
        let u = 1. - t;
        let left = 3. * u * u * t;
        let right = 3. * u * t * t;
        let delta = [0, 1].map(|i| p[i] - a[i] * (u * u * u + left) - b[i] * (right + t * t * t));
        aa += left * left;
        ab += left * right * dot(start, end);
        bb += right * right;
        ax += left * dot(start, delta);
        bx += right * dot(end, delta);
    }
    let det = aa * bb - ab * ab;
    let control = |p: Point, dir: Point, n: f64| {
        let v = if det > 1e-12 {
            n / det
        } else {
            distance(a, b) / 3.
        };
        [0, 1].map(|i| p[i] + dir[i] * v.clamp(0., total))
    };
    [
        a,
        control(a, start, ax * bb - bx * ab),
        control(b, end, bx * aa - ax * ab),
        b,
    ]
}

/// The original normalized coordinates remain stable throughout a gesture.
/// Compare in world pixels so non-square paths have a circular hit tolerance.
pub fn nearest_anchor(
    points: &[Point],
    skip: usize,
    target: Point,
    size: Point,
    radius: f64,
) -> Option<usize> {
    let mut best = None;
    let mut limit = radius * radius;
    for (index, p) in points.iter().enumerate() {
        if index == skip {
            continue;
        }
        let [dx, dy] = [0, 1].map(|i| (p[i] - target[i]) * size[i]);
        let d = dx * dx + dy * dy;
        if d < limit || best.is_none() && d == limit {
            limit = d;
            best = Some(index);
        }
    }
    best
}
