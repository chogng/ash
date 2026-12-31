use kurbo::BezPath;
use kurbo::Cap;
use kurbo::Join;
use kurbo::ParamCurve;
use kurbo::PathSeg;
use kurbo::Stroke;
use kurbo::StrokeOpts;
use linesweeper::BinaryOp;
use linesweeper::FillRule;

use crate::Error;
use crate::Input;
use crate::PRECISION;
use crate::combine;
use crate::encode;

// A butt-capped outline contains both signed offsets. Split it at the end
// cap so open paths use the same cubic fitting and joins as closed paths.
fn open_side(path: &BezPath, style: &Stroke, reverse: bool) -> Result<BezPath, Error> {
    let input = if reverse {
        path.reverse_subpaths()
    } else {
        path.clone()
    };
    let Some(end) = input.segments().last().map(|s| s.end()) else {
        return Ok(BezPath::new());
    };
    let stroke = kurbo::stroke(input.iter(), style, &StrokeOpts::default(), PRECISION);
    let mut side = BezPath::new();
    for segment in stroke.segments() {
        if let PathSeg::Line(line) = segment
            && line.p0.midpoint(line.p1).distance(end) < 1e-7
            && (line.p0.distance(line.p1) - style.width).abs() < 1e-7
        {
            return Ok(if reverse {
                side.reverse_subpaths()
            } else {
                side
            });
        }
        if side.is_empty() {
            side.move_to(segment.start());
        }
        side.push(segment.as_path_el());
    }
    if side.is_empty() {
        Ok(side)
    } else {
        Err(Error::Geometry)
    }
}

/// Offset one paint group. Resolve winding before stroking so holes shrink
/// on expansion and an eroded island disappears when its sides meet.
pub fn offset(
    rows: &[f64],
    w: f64,
    h: f64,
    amount: f64,
    round: bool,
    even_odd: bool,
) -> Result<Vec<f64>, Error> {
    if !amount.is_finite() || !w.is_finite() || !h.is_finite() || w <= 0. || h <= 0. {
        return Err(Error::Geometry);
    }
    let mut input = Input(rows);
    let path = input.path(w, h)?;
    if !input.0.is_empty() || !path.is_finite() {
        return Err(Error::Geometry);
    }
    if amount == 0. {
        return encode(&path, w, h);
    }
    let style = Stroke::new(2. * amount.abs())
        .with_miter_limit(4.)
        .with_join(if round { Join::Round } else { Join::Miter })
        .with_caps(Cap::Butt);
    let mut closed = BezPath::new();
    let mut result = BezPath::new();
    for part in path.subpaths() {
        if matches!(part.last(), Some(kurbo::PathEl::ClosePath)) {
            closed.extend(part.iter().copied());
        } else {
            result.extend(open_side(
                &BezPath::from_vec(part.to_vec()),
                &style,
                amount < 0.,
            )?);
        }
    }
    if !closed.is_empty() {
        let rule = if even_odd {
            FillRule::EvenOdd
        } else {
            FillRule::NonZero
        };
        let fill = combine(&closed, &BezPath::new(), rule, BinaryOp::Union)?;
        let stroke = kurbo::stroke(fill.iter(), &style, &StrokeOpts::default(), PRECISION);
        result.extend(combine(
            &fill,
            &stroke,
            FillRule::NonZero,
            if amount > 0. {
                BinaryOp::Union
            } else {
                BinaryOp::Difference
            },
        )?);
    }
    encode(&result, w, h)
}
