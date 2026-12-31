use super::Frame;
use super::Point;
use super::SceneError;
use super::SceneError::InvalidScene;
use super::rotate;

struct Endpoint<'a> {
    frame: Frame,
    outline: &'a [f64],
}

impl<'a> Endpoint<'a> {
    fn read(input: &'a [f64]) -> Result<Self, SceneError> {
        let Some((&frame, outline)) = input.split_first_chunk::<5>() else {
            return Err(InvalidScene);
        };
        Ok(Self {
            frame: Frame::from(frame),
            outline,
        })
    }

    fn port(&self, direction: Point, sign: f64) -> Result<Point, SceneError> {
        let frame = self.frame;
        let local = rotate(direction, -frame.rotation);
        let axis = usize::from(local[0].abs() < local[1].abs());
        let side = sign * local[axis].signum();
        let mut offset = [0.; 2];
        offset[axis] = side * self.edge(axis, side)? * [frame.width, frame.height][axis];
        let [dx, dy] = rotate(offset, frame.rotation);
        Ok([
            frame.x + frame.width / 2. + dx,
            frame.y + frame.height / 2. + dy,
        ])
    }

    // Intersect the center line with closed cubic contours in path space.
    // A labeled symbol can reserve space below its outline for the label.
    fn edge(&self, axis: usize, side: f64) -> Result<f64, SceneError> {
        if self.outline.is_empty() {
            return Ok(0.5);
        }
        let Some((&[width, height, x, y, w, h], mut input)) = self.outline.split_first_chunk::<6>()
        else {
            return Err(InvalidScene);
        };
        if axis == 1 && side > 0. && h < height {
            return Ok(0.5);
        }
        let center = [(width / 2. - x) / w, (height / 2. - y) / h];
        let factor = side * [w / width, h / height][axis];
        let cross = 1 - axis;
        let line = center[cross];
        let mut extent: f64 = 0.;
        let mut remaining = 64;
        while let Some((&count, values)) = input.split_first() {
            let count = count as usize;
            if count == 0 || count > remaining || values.len() < count * 6 {
                return Err(InvalidScene);
            }
            remaining -= count;
            let (data, rest) = values.split_at(count * 6);
            input = rest;
            let (nodes, _) = data.as_chunks::<6>();
            for (i, a) in nodes.iter().enumerate() {
                let b = nodes[(i + 1) % count];
                let controls = [a[cross], a[cross + 4], b[cross + 2], b[cross]];
                if controls.iter().all(|&v| v > line) || controls.iter().all(|&v| v < line) {
                    continue;
                }
                let mut prev = [a[0], a[1]];
                for step in 1..=16 {
                    let t = f64::from(step) / 16.;
                    let u = 1. - t;
                    let next = [0, 1].map(|k| {
                        u * u * u * a[k]
                            + 3. * u * u * t * a[4 + k]
                            + 3. * u * t * t * b[2 + k]
                            + t * t * t * b[k]
                    });
                    if (prev[cross] <= line) != (next[cross] <= line) {
                        let t = (line - prev[cross]) / (next[cross] - prev[cross]);
                        extent = extent.max(
                            factor * (prev[axis] + t * (next[axis] - prev[axis]) - center[axis]),
                        );
                    }
                    prev = next;
                }
            }
        }
        Ok(if extent > 0. { extent } else { 0.5 })
    }
}

/// Route in world space, then transform all vertices to the connector's owner.
pub fn connector_route(from: &[f64], to: &[f64], parent: &[f64]) -> Result<Vec<f64>, SceneError> {
    let start = Endpoint::read(from)?;
    let end = Endpoint::read(to)?;
    let (a, b) = (start.frame, end.frame);
    let dx = b.x + b.width / 2. - a.x - a.width / 2.;
    let dy = b.y + b.height / 2. - a.y - a.height / 2.;
    let horizontal = dx.abs() - (a.width + b.width) / 2. >= dy.abs() - (a.height + b.height) / 2.;
    let (axis, delta) = if horizontal {
        ([1., 0.], dx)
    } else {
        ([0., 1.], dy)
    };
    let sign = if delta < 0. { -1. } else { 1. };
    let a = start.port(axis, sign)?;
    let b = end.port(axis, -sign)?;
    let mut points = Vec::with_capacity(8);
    points.extend(a);
    if (a[0] - b[0]).abs() >= 1. && (a[1] - b[1]).abs() >= 1. {
        let k = usize::from(!horizontal);
        let middle = (a[k] + b[k]) / 2.;
        for mut point in [a, b] {
            point[k] = middle;
            points.extend(point);
        }
    }
    points.extend(b);
    if !parent.is_empty() {
        let &[x, y, w, h, r, scale] = parent else {
            return Err(InvalidScene);
        };
        if scale <= 0. {
            return Err(InvalidScene);
        }
        let frame = Frame::from([x, y, w, h, r]);
        for point in points.as_chunks_mut::<2>().0 {
            *point = frame.local(*point).map(|v| v / scale);
        }
    }
    Ok(points)
}
