//! Cubic geometry shared by native callers and the on-demand editor module.
//! Coordinates are local design pixels until the final contour projection.
mod crossings;
mod offset;
#[cfg(test)]
mod tests;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

use kurbo::Affine;
use kurbo::BezPath;
use kurbo::Cap;
use kurbo::Join;
use kurbo::PathEl;
use kurbo::PathSeg;
use kurbo::Point;
use kurbo::Rect;
use kurbo::Shape;
use kurbo::Stroke;
use kurbo::StrokeOpts;
use linesweeper::BinaryOp;
use linesweeper::FillRule;

pub use crossings::intersections;
pub use offset::offset;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalidGeometry")]
    Geometry,
    #[error("vectorComplexDash")]
    Dashes,
    #[error("networkComplexity")]
    Complexity,
}

const PRECISION: f64 = 0.005;

fn combine(a: &BezPath, b: &BezPath, rule: FillRule, op: BinaryOp) -> Result<BezPath, Error> {
    if !a.is_finite() || !b.is_finite() {
        return Err(Error::Geometry);
    }
    let contours = linesweeper::binary_op(a, b, rule, op).map_err(|_| Error::Geometry)?;
    let mut output = BezPath::new();
    for contour in contours.into_contours() {
        output.extend(contour.path);
        if !matches!(output.elements().last(), Some(PathEl::ClosePath)) {
            output.close_path();
        }
    }
    Ok(output)
}

fn union(a: BezPath, b: BezPath) -> Result<BezPath, Error> {
    if a.is_empty() {
        return Ok(b);
    }
    if b.is_empty() {
        return Ok(a);
    }
    combine(&a, &b, FillRule::NonZero, BinaryOp::Union)
}

struct Input<'a>(&'a [f64]);

impl<'a> Input<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [f64], Error> {
        let (head, tail) = self.0.split_at_checked(n).ok_or(Error::Geometry)?;
        self.0 = tail;
        if !head.iter().all(|v| v.is_finite()) {
            return Err(Error::Geometry);
        }
        Ok(head)
    }
    fn row<const N: usize>(&mut self) -> Result<[f64; N], Error> {
        self.take(N)?.try_into().map_err(|_| Error::Geometry)
    }
    fn count(&mut self) -> Result<usize, Error> {
        let [n] = self.row()?;
        if n < 0. || n.fract() != 0. || n > self.0.len() as f64 {
            return Err(Error::Geometry);
        }
        Ok(n as usize)
    }
    /// Each contour supplies its closure bit followed by anchor, incoming
    /// and outgoing coordinates. Straight segments retain exact endpoints.
    fn path(&mut self, w: f64, h: f64) -> Result<BezPath, Error> {
        let mut path = BezPath::new();
        for _ in 0..self.count()? {
            let [closed] = self.row()?;
            let n = self.count()?;
            let (nodes, _) = self.take(6 * n)?.as_chunks::<6>();
            if n < 2 {
                continue;
            }
            let point = |x, y| Point::new(x * w, y * h);
            path.move_to(point(nodes[0][0], nodes[0][1]));
            for i in 0..if closed != 0. { n } else { n - 1 } {
                let [x, y, _, _, u, v] = nodes[i];
                let [a, b, c, d, _, _] = nodes[(i + 1) % n];
                if u == x && v == y && a == c && b == d {
                    if x != a || y != b {
                        path.line_to(point(a, b));
                    }
                } else {
                    path.curve_to(point(u, v), point(c, d), point(a, b));
                }
            }
            if closed != 0. {
                path.close_path();
            }
        }
        Ok(path)
    }

    fn shape(&mut self, depth: usize, stroke_only: bool) -> Result<BezPath, Error> {
        if depth > 256 {
            return Err(Error::Complexity);
        }
        let [x, y, w, h, rotation, op] = self.row()?;
        if w <= 0. || h <= 0. {
            return Err(Error::Geometry);
        }
        let mut path = if op < 0. {
            BezPath::new()
        } else if op == 0. {
            self.leaf(w, h, stroke_only)?
        } else {
            let op = match op {
                1. => BinaryOp::Union,
                2. => BinaryOp::Difference,
                3. => BinaryOp::Intersection,
                4. => BinaryOp::Xor,
                _ => return Err(Error::Geometry),
            };
            let [cw, ch] = self.row()?;
            if cw <= 0. || ch <= 0. {
                return Err(Error::Geometry);
            }
            let mut group = BezPath::new();
            for i in 0..self.count()? {
                let child = self.shape(depth + 1, false)?;
                group = if i == 0 {
                    child
                } else {
                    combine(&group, &child, FillRule::NonZero, op)?
                };
            }
            group.apply_affine(Affine::scale_non_uniform(w / cw, h / ch));
            group
        };
        if depth > 0 {
            path.apply_affine(
                Affine::translate((x, y))
                    * Affine::rotate_about(rotation.to_radians(), (w / 2., h / 2.)),
            );
        }
        Ok(path)
    }

    fn leaf(&mut self, w: f64, h: f64, stroke_only: bool) -> Result<BezPath, Error> {
        let [even_odd, join, cap] = self.row()?;
        let dash_count = self.count()?;
        let dash = self.take(dash_count)?;
        if dash.iter().any(|&v| v < 0.01) {
            return Err(Error::Dashes);
        }
        let fill = self.path(w, h)?;
        let mut result = if stroke_only {
            BezPath::new()
        } else if even_odd != 0. && !fill.is_empty() {
            combine(&fill, &BezPath::new(), FillRule::EvenOdd, BinaryOp::Union)?
        } else {
            fill
        };
        for _ in 0..self.count()? {
            let [width, align] = self.row()?;
            let boundary = self.path(w, h)?;
            if width <= 0. || boundary.is_empty() {
                continue;
            }
            let mut style = Stroke::new(width)
                .with_miter_limit(4.)
                .with_join(match join {
                    1. => Join::Round,
                    2. => Join::Bevel,
                    _ => Join::Miter,
                })
                .with_caps(Cap::Butt);
            if !dash.is_empty() {
                let cycle = dash.iter().sum::<f64>();
                for path in boundary.subpaths() {
                    let length = kurbo::segments(path.iter().copied())
                        .map(|s| kurbo::ParamCurveArclen::arclen(&s, PRECISION))
                        .sum::<f64>();
                    if length
                        > cycle * (10000 / dash.len()) as f64
                            + dash.iter().take(10000 % dash.len()).sum::<f64>()
                            + 1e-8
                    {
                        return Err(Error::Dashes);
                    }
                }
                style = style
                    .with_dashes(0., dash.iter().copied())
                    .with_caps(match cap {
                        1. => Cap::Round,
                        2. => Cap::Square,
                        _ => Cap::Butt,
                    });
            }
            let outline = kurbo::stroke(boundary.iter(), &style, &StrokeOpts::default(), PRECISION);
            let stroke = if align == 0. {
                combine(
                    &outline,
                    &BezPath::new(),
                    FillRule::NonZero,
                    BinaryOp::Union,
                )?
            } else {
                let clip = if even_odd != 0. {
                    combine(
                        &boundary,
                        &BezPath::new(),
                        FillRule::EvenOdd,
                        BinaryOp::Union,
                    )?
                } else {
                    boundary
                };
                combine(
                    &outline,
                    &clip,
                    FillRule::NonZero,
                    if align > 0. {
                        BinaryOp::Intersection
                    } else {
                        BinaryOp::Difference
                    },
                )?
            };
            result = union(result, stroke)?;
        }
        for _ in 0..self.count()? {
            let ends = self.path(w, h)?;
            result = union(
                result,
                combine(&ends, &BezPath::new(), FillRule::NonZero, BinaryOp::Union)?,
            )?;
        }
        Ok(result)
    }
}

/// Convert cubic segments back to editable anchors, retaining the closing
/// handle on the first anchor and independent handles on open endpoints.
fn encode(path: &BezPath, w: f64, h: f64) -> Result<Vec<f64>, Error> {
    if !path.is_finite() || w <= 0. || h <= 0. {
        return Err(Error::Geometry);
    }
    let mut output = Vec::new();
    for part in path.subpaths() {
        let closed = matches!(part.last(), Some(PathEl::ClosePath));
        let base = output.len();
        output.push(0.);
        let mut last = None;
        for segment in kurbo::segments(part.iter().copied()) {
            let (a, b, c, d) = match segment {
                PathSeg::Line(line) => (line.p0, line.p0, line.p1, line.p1),
                curve => {
                    let c = curve.to_cubic();
                    (c.p0, c.p1, c.p2, c.p3)
                }
            };
            let incoming = last.map_or(a, |(_, p)| p);
            output.extend([
                a.x / w,
                a.y / h,
                incoming.x / w,
                incoming.y / h,
                b.x / w,
                b.y / h,
            ]);
            last = Some((d, c));
        }
        if let Some((d, c)) = last {
            if closed {
                output[base + 3] = c.x / w;
                output[base + 4] = c.y / h;
            } else {
                output.extend([d.x / w, d.y / h, c.x / w, c.y / h, d.x / w, d.y / h]);
            }
        }
        let count = (output.len() - base - 1) / 6;
        if count < 2 {
            output.truncate(base);
        } else {
            output[base] = if closed {
                count as f64
            } else {
                -(count as f64)
            };
        }
    }
    Ok(output)
}

/// Evaluate a tree of editable operands in its root's unrotated local box.
pub fn contours(rows: &[f64], stroke_only: bool, clip: &[f64]) -> Result<Vec<f64>, Error> {
    let mut input = Input(rows);
    let mut path = input.shape(0, stroke_only)?;
    if !input.0.is_empty() {
        return Err(Error::Geometry);
    }
    if let &[x, y, w, h] = clip {
        let bounds = Rect::new(x, y, x + w, y + h).to_path(PRECISION);
        path = combine(&path, &bounds, FillRule::NonZero, BinaryOp::Intersection)?;
    } else if !clip.is_empty() {
        return Err(Error::Geometry);
    }
    encode(&path, rows[2], rows[3])
}
