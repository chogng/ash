//! Arc-length sampling and variable-width stroke construction share the
//! hit tester's flattening tolerance. Distances and radii are design pixels.
use std::f64::consts::PI;

use super::Point;
use super::path;
use super::project_segment;

type Sample = [f64; 3];
type Stop = [f64; 3];

pub fn samples(controls: &[Point]) -> Vec<Sample> {
    if controls.len() < 4 {
        return Vec::new();
    }
    let mut result = Vec::new();
    let mut length = 0.;
    let mut previous = controls[0];
    for p in path::sample(controls) {
        let gap = (p[0] - previous[0]).hypot(p[1] - previous[1]);
        if result.is_empty() || gap > 1e-9 {
            length += gap;
            result.push([p[0], p[1], length]);
            previous = p;
        }
    }
    result
}

pub fn locate(points: &[Sample], position: f64) -> Option<[f64; 5]> {
    if points.len() < 2 {
        return None;
    }
    let length = points.last()?[2];
    let distance = position.clamp(0., 1.) * length;
    let index = points
        .partition_point(|s| s[2] < distance)
        .clamp(1, points.len() - 1);
    let [x, y, start] = points[index - 1];
    let [right, bottom, end] = points[index];
    let span = end - start;
    let t = (distance - start) / span;
    Some([
        x + (right - x) * t,
        y + (bottom - y) * t,
        -(bottom - y) / span,
        (right - x) / span,
        length,
    ])
}

pub fn nearest(points: &[Sample], point: Point, mut tolerance: f64) -> Option<Point> {
    let length = points.last()?[2];
    let mut best = None;
    for pair in points.windows(2) {
        let [x, y, start] = pair[0];
        let [right, bottom, end] = pair[1];
        let [t, gap] = project_segment(point, [x, y], [right, bottom]);
        if gap < tolerance {
            tolerance = gap;
            best = Some([(start + t * (end - start)) / length, gap]);
        }
    }
    best
}

pub fn stops(points: &[Stop], closed: bool) -> Vec<Stop> {
    let mut rows = points.to_vec();
    if closed {
        for row in &mut rows {
            if row[0] == 1. {
                row[0] = 0.;
            }
        }
    }
    rows.reverse();
    rows.sort_by(|a, b| a[0].total_cmp(&b[0]));
    rows.dedup_by(|a, b| a[0] == b[0]);
    if rows.is_empty() {
        return vec![[0., 1., 0.], [1., 1., 0.]];
    }
    let mut first = rows[0];
    let mut last = rows[rows.len() - 1];
    if closed {
        first[0] += 1.;
        last[0] -= 1.;
        rows.insert(0, last);
        rows.push(first);
    } else {
        if first[0] != 0. {
            rows.insert(0, [0., 1., 0.]);
        }
        if last[0] != 1. {
            rows.push([1., 1., 0.]);
        }
    }
    rows
}

/// Hermite interpolation returns the derivative too. A new stop on the
/// existing curve must not alter either neighboring span.
pub fn width(stops: &[Stop], position: f64) -> Point {
    if stops.is_empty() {
        return [1., 0.];
    }
    let index = stops
        .partition_point(|s| s[0] < position)
        .min(stops.len() - 1);
    let [a, x, dx] = stops[index.saturating_sub(1)];
    let [b, y, dy] = stops[index];
    let span = b - a;
    if span == 0. {
        return [x.max(0.), dx];
    }
    let t = ((position - a) / span).clamp(0., 1.);
    let left = dx * span;
    let right = dy * span;
    let t2 = t * t;
    let t3 = t2 * t;
    let w = (2. * t3 - 3. * t2 + 1.) * x
        + (t3 - 2. * t2 + t) * left
        + (-2. * t3 + 3. * t2) * y
        + (t3 - t2) * right;
    let slope = ((6. * t2 - 6. * t) * x
        + (3. * t2 - 4. * t + 1.) * left
        + (-6. * t2 + 6. * t) * y
        + (3. * t2 - 2. * t) * right)
        / span;
    [w.max(0.), slope]
}

fn unit(a: Point, b: Point) -> Point {
    let x = b[0] - a[0];
    let y = b[1] - a[1];
    let length = x.hypot(y);
    if length == 0. {
        [0.; 2]
    } else {
        [x / length, y / length]
    }
}

fn arc_step(radius: f64) -> f64 {
    (2. * (1. - 0.05 / radius.max(0.05)).max(-1.).acos()).max(0.001)
}

fn append_cap(out: &mut Vec<Point>, cap: &str, p: Point, tangent: Point, radius: f64) {
    let across = [-tangent[1], tangent[0]];
    match cap {
        "round" => {
            let steps = ((PI / arc_step(radius)).ceil() as usize).max(20);
            for i in 0..=steps {
                let (sin, cos) = (PI * i as f64 / steps as f64).sin_cos();
                out.push([0, 1].map(|j| p[j] + radius * (across[j] * cos + tangent[j] * sin)));
            }
        }
        "square" => {
            for sign in [1., -1.] {
                out.push([0, 1].map(|j| p[j] + radius * (tangent[j] + across[j] * sign)));
            }
        }
        _ => {}
    }
}

pub fn outline(
    source: &[Sample],
    stops: &[Stop],
    width_px: f64,
    closed: bool,
    join: &str,
    cap: &str,
) -> Vec<Vec<Point>> {
    if source.len() < 2 {
        return Vec::new();
    }
    let length = source[source.len() - 1][2];
    let mut positions: Vec<_> = source.iter().map(|s| s[2] / length).collect();
    positions.extend(
        stops
            .iter()
            .map(|s| s[0])
            .filter(|p| (0.0..=1.0).contains(p)),
    );
    positions.sort_by(f64::total_cmp);
    positions.dedup();
    let mut centers = Vec::new();
    let radius = |t| width(stops, t)[0] * width_px / 2.;
    for pair in positions.windows(2) {
        let gap = pair[1] - pair[0];
        let count = (gap * length / 2.).ceil().clamp(1., 128.) as usize;
        for i in 0..count {
            let t = pair[0] + gap * i as f64 / count as f64;
            if let Some([x, y, _, _, _]) = locate(source, t) {
                centers.push(([x, y], radius(t)));
            }
        }
    }
    if !closed && let Some(&[x, y, _]) = source.last() {
        centers.push(([x, y], radius(1.)));
    }
    let n = centers.len();
    if n < 2 {
        return Vec::new();
    }
    let mut sides = [Vec::new(), Vec::new()];
    for (i, &(p, r)) in centers.iter().enumerate() {
        let before = if i == 0 && !closed {
            unit(p, centers[1].0)
        } else {
            unit(centers[(i + n - 1) % n].0, p)
        };
        let after = if i == n - 1 && !closed {
            before
        } else {
            unit(p, centers[(i + 1) % n].0)
        };
        let dot = (before[0] * after[0] + before[1] * after[1]).clamp(-1., 1.);
        let cross = before[0] * after[1] - before[1] * after[0];
        for (side, sign) in sides.iter_mut().zip([1., -1.]) {
            let a = [-before[1] * sign, before[0] * sign];
            let b = [-after[1] * sign, after[0] * sign];
            let mut append = |normal: Point| side.push([0, 1].map(|j| p[j] + normal[j] * r));
            if join == "round" && cross * sign < -1e-6 {
                let start = a[1].atan2(a[0]);
                let angle = cross.atan2(dot);
                let steps = (angle.abs() / arc_step(r).min(0.15)).ceil().max(1.) as usize;
                for k in 0..=steps {
                    let (sin, cos) = (start + angle * k as f64 / steps as f64).sin_cos();
                    append([cos, sin]);
                }
            } else if dot < -0.875 || (join == "bevel" && cross * sign < -1e-6) {
                append(a);
                append(b);
            } else {
                append([0, 1].map(|j| (a[j] + b[j]) / (1. + dot)));
            }
        }
    }
    let [mut left, mut right] = sides;
    right.reverse();
    if closed {
        return vec![left, right];
    }
    for (end, adjacent) in [(n - 1, n - 2), (0, 1)] {
        let (p, r) = centers[end];
        append_cap(&mut left, cap, p, unit(centers[adjacent].0, p), r);
        if end != 0 {
            left.append(&mut right);
        }
    }
    vec![left]
}

/// Endpoint vectors use the first distinct control in design pixels.
pub fn direction(points: &[Point; 4], size: Point) -> Point {
    for &p in &points[1..] {
        let [dx, dy] = [0, 1].map(|i| (points[0][i] - p[i]) * size[i]);
        let length = dx.hypot(dy);
        if length > 1e-8 {
            return [dx / length, dy / length];
        }
    }
    [1., 0.]
}

/// Each row contains an anchor followed by the incoming and outgoing handles.
pub fn endpoint(
    style: &str,
    origin: Point,
    [ux, uy]: Point,
    size: Point,
    width: f64,
) -> Vec<[f64; 6]> {
    let place = |[x, y]: Point| {
        [
            origin[0] + (ux * x - uy * y) / size[0],
            origin[1] + (uy * x + ux * y) / size[1],
        ]
    };
    let row = |p, a, b| {
        let [x, y] = place(p);
        let [ix, iy] = place(a);
        let [ox, oy] = place(b);
        [x, y, ix, iy, ox, oy]
    };
    let polygon = |points: &[Point]| points.iter().map(|&p| row(p, p, p)).collect();
    let half = width / 2.;
    let len = width * 3.;
    let side = len / 3_f64.sqrt();
    match style {
        "square" => polygon(&[[0., -half], [half, -half], [half, half], [0., half]]),
        "triangle-arrow" => polygon(&[[0., 0.], [-len, side], [-len, -side]]),
        "reverse-triangle" => polygon(&[[-len, 0.], [0., -side], [0., side]]),
        "diamond-arrow" => polygon(&[
            [0., 0.],
            [-len / 2., len / 2.],
            [-len, 0.],
            [-len / 2., -len / 2.],
        ]),
        "line-arrow" => {
            let d = half / std::f64::consts::SQRT_2;
            let tip = std::f64::consts::SQRT_2 * half;
            polygon(&[
                [-len - d, -len + d],
                [-len + d, -len - d],
                [tip, 0.],
                [-len + d, len + d],
                [-len - d, len - d],
                [-tip, 0.],
            ])
        }
        "round" | "circle-arrow" => {
            let (r, cx) = if style == "round" {
                (half, 0.)
            } else {
                (width * 1.5, -width * 1.5)
            };
            let k = r * 0.5522847498307936;
            vec![
                row([cx + r, 0.], [cx + r, -k], [cx + r, k]),
                row([cx, r], [cx + k, r], [cx - k, r]),
                row([cx - r, 0.], [cx - r, k], [cx - r, -k]),
                row([cx, -r], [cx - k, -r], [cx + k, -r]),
            ]
        }
        _ => Vec::new(),
    }
}

/// Cache the targets of a width gesture separately from pointer samples.
/// An anchor shared by multiple contours belongs to the first nearest one.
pub fn snap_targets(
    paths: &[&[Sample]],
    contour: usize,
    anchors: &[Point],
    widths: &[f64],
) -> Vec<f64> {
    let mut targets = vec![0., 1.];
    targets.extend_from_slice(widths);
    for &point in anchors {
        let mut distance = f64::INFINITY;
        let mut best = None;
        for (i, path) in paths.iter().enumerate() {
            if let Some([position, gap]) = nearest(path, point, distance) {
                best = (i == contour).then_some(position);
                distance = gap;
                if gap == 0. {
                    break;
                }
            }
        }
        targets.extend(best);
    }
    targets.sort_by(f64::total_cmp);
    targets.dedup();
    let n = targets.len();
    for i in 1..n {
        targets.push((targets[i] + targets[i - 1]) / 2.);
    }
    targets
}

pub fn snap(targets: &[f64], position: f64, length: f64, tolerance: f64) -> f64 {
    let mut best = position;
    let mut distance = f64::INFINITY;
    for &candidate in targets {
        let delta = (candidate - position).abs();
        if delta < distance && delta * length <= tolerance {
            best = candidate;
            distance = delta;
        }
    }
    best
}

/// Open strokes stay centered. Closed inside/outside alignment clips half
/// the outline. Variable-width strokes already own their final contours.
pub fn aligned_width(width: f64, aligned: bool, variable: bool) -> Option<f64> {
    (aligned && !variable).then_some(2. * width)
}

pub fn inset(style: &str, weight: f64) -> f64 {
    match style {
        "triangle-arrow" | "diamond-arrow" => weight,
        "circle-arrow" => weight / 2.,
        _ => 0.,
    }
}
