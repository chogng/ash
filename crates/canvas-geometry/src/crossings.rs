//! Intersections are returned in the original cubic parameters. The editor
//! can split a curve exactly even when its handles describe a straight line.
use kurbo::CubicBez;
use kurbo::Line;
use kurbo::ParamCurve;
use kurbo::ParamCurveDeriv;
use kurbo::ParamCurveExtrema;
use kurbo::ParamCurveNearest;
use kurbo::PathSeg;
use kurbo::Point;
use rstar::AABB;
use rstar::RTree;
use rstar::primitives::GeomWithData;
use rstar::primitives::Rectangle;

use crate::Error;

const EPS: f64 = 1e-8;

fn endpoint(row: &[f64; 10], t: f64) -> Option<f64> {
    if t < EPS {
        Some(row[0])
    } else if t > 1. - EPS {
        Some(row[1])
    } else {
        None
    }
}

fn self_cross(c: CubicBez) -> Option<[f64; 2]> {
    // For t != u, (C(t)-C(u))/(t-u) = a(s²-p)+b*s+c, s=t+u, p=t*u.
    let v = c.p1 - c.p0;
    let a = (c.p3 - c.p2) - 2. * (c.p2 - c.p1) + v;
    let b = 3. * ((c.p2 - c.p1) - v);
    let d = 3. * v;
    let sum = -a.cross(d) / a.cross(b);
    let product = sum * sum + a.dot(sum * b + d) / a.hypot2();
    let root = (sum * sum - 4. * product).sqrt();
    let (t, u) = ((sum - root) / 2., (sum + root) / 2.);
    (t >= 0. && u <= 1. && u - t > EPS && c.eval(t).distance(c.eval(u)) < 1e-6).then_some([t, u])
}

// With a collapsed handle, a small coordinate error can span many
// parameter epsilons. Canonicalize contacts before comparing vertex IDs.
fn snap(curve: CubicBez, t: f64) -> f64 {
    let p = curve.eval(t);
    if t < 1e-4 && p.distance(curve.p0) < 1e-7 {
        0.
    } else if t > 1. - 1e-4 && p.distance(curve.p3) < 1e-7 {
        1.
    } else {
        t
    }
}

fn crossings(a: CubicBez, b: CubicBez, hits: &mut Vec<[f64; 2]>) -> Result<(), Error> {
    let record = |hits: &mut Vec<[f64; 2]>, t: f64, u: f64| {
        let (t, u) = (snap(a, t), snap(b, u));
        if !hits
            .iter()
            .any(|&[s, v]| (s - t).abs() < EPS && (v - u).abs() < EPS)
        {
            hits.push([t, u]);
        }
    };
    for t in [0., 1.] {
        let p = a.eval(t);
        let q = b.eval(t);
        let n = b.nearest(p, 1e-10);
        if n.distance_sq < 1e-14 {
            record(hits, t, n.t);
        }
        let n = a.nearest(q, 1e-10);
        if n.distance_sq < 1e-14 {
            record(hits, n.t, t);
        }
    }
    // Collinear and coincident pieces meet along an interval. Only its
    // endpoints are cuts, even if the two parameter speeds differ.
    if let [[t, u], [s, v], ..] = hits.as_slice()
        && (t - s).abs() > EPS
        && (u - v).abs() > EPS
        && [0.25, 0.5, 0.75]
            .into_iter()
            .all(|r| b.nearest(a.eval(t + (s - t) * r), 1e-10).distance_sq < 1e-14)
    {
        return Ok(());
    }
    // A straight network edge has both handles collapsed. At a tangential
    // shared endpoint the two-curve Jacobian is singular, so iterative solves
    // can report a cluster of nearby cuts. Solve the line polynomial instead.
    let straight = |c: CubicBez| c.p0 == c.p1 && c.p2 == c.p3 && c.p0 != c.p3;
    // Recover the original cubic parameter from line_t = u²(3 - 2u).
    let time = |v: f64| 0.5 - ((1. - 2. * v).asin() / 3.).sin();
    for (line, curve, reverse) in [(b, a, false), (a, b, true)] {
        if !straight(line) {
            continue;
        }
        let path = if straight(curve) {
            PathSeg::Line(Line::new(curve.p0, curve.p3))
        } else {
            PathSeg::Cubic(curve)
        };
        for hit in path.intersect_line(Line::new(line.p0, line.p3)) {
            let t = hit.segment_t.clamp(0., 1.);
            let t = if straight(curve) { time(t) } else { t };
            let u = time(hit.line_t.clamp(0., 1.));
            if reverse {
                record(hits, u, t);
            } else {
                record(hits, t, u);
            }
        }
        return Ok(());
    }
    let mut work = vec![(0., 1., 0., 1.)];
    let mut fuel = 32_768;
    let da = a.deriv();
    let db = b.deriv();
    while let Some((t0, t1, u0, u1)) = work.pop() {
        if fuel == 0 {
            return Err(Error::Complexity);
        }
        fuel -= 1;
        let left = a.subsegment(t0..t1).bounding_box();
        let right = b.subsegment(u0..u1).bounding_box();
        if left.x1 + 1e-12 < right.x0
            || left.y1 + 1e-12 < right.y0
            || right.x1 + 1e-12 < left.x0
            || right.y1 + 1e-12 < left.y0
        {
            continue;
        }
        let (mut t, mut u) = ((t0 + t1) / 2., (u0 + u1) / 2.);
        if t1 - t0 > 1e-6 || u1 - u0 > 1e-6 {
            if t1 - t0 >= u1 - u0 {
                work.extend([(t, t1, u0, u1), (t0, t, u0, u1)]);
            } else {
                work.extend([(t0, t1, u, u1), (t0, t1, u0, u)]);
            }
            continue;
        }
        for _ in 0..24 {
            let diff = a.eval(t) - b.eval(u);
            let (p, q) = (da.eval(t).to_vec2(), db.eval(u).to_vec2());
            let det = p.cross(q);
            if det.abs() < 1e-24 {
                break;
            }
            t = (t - diff.cross(q) / det).clamp(0., 1.);
            u = (u - diff.cross(p) / det).clamp(0., 1.);
        }
        if a.eval(t).distance(b.eval(u)) < 1e-7 {
            record(hits, t, u);
        }
    }
    Ok(())
}

/// Broad-phase indexing keeps disjoint edges out of the cubic solver.
pub fn intersections(rows: &[[f64; 10]], w: f64, h: f64) -> Result<Vec<[f64; 4]>, Error> {
    if rows.len() > 10000 {
        return Err(Error::Complexity);
    }
    let p = |x, y| Point::new(x * w, y * h);
    let mut curves = Vec::with_capacity(rows.len());
    let mut tree = RTree::<GeomWithData<Rectangle<[f64; 2]>, usize>>::new();
    let mut result = Vec::new();
    let mut hits = Vec::new();
    for (i, &[_, _, ax, ay, bx, by, cx, cy, dx, dy]) in rows.iter().enumerate() {
        let curve = CubicBez::new(p(ax, ay), p(bx, by), p(cx, cy), p(dx, dy));
        if !curve.is_finite() {
            return Err(Error::Geometry);
        }
        let bounds = curve.bounding_box();
        let rect = AABB::from_corners([bounds.x0, bounds.y0], [bounds.x1, bounds.y1]);
        if let Some([t, u]) = self_cross(curve) {
            result.push([i as f64, t, i as f64, u]);
        }
        for candidate in tree.locate_in_envelope_intersecting(rect) {
            let j = candidate.data;
            hits.clear();
            crossings(curves[j], curve, &mut hits)?;
            for &[t, u] in &hits {
                if let Some(a) = endpoint(&rows[j], t)
                    && endpoint(&rows[i], u) == Some(a)
                {
                    continue;
                }
                result.push([j as f64, t, i as f64, u]);
                if result.len() > 10000 {
                    return Err(Error::Complexity);
                }
            }
        }
        curves.push(curve);
        tree.insert(GeomWithData::new(Rectangle::from_aabb(rect), i));
    }
    result.sort_by(|a, b| {
        a[0].total_cmp(&b[0])
            .then(a[1].total_cmp(&b[1]))
            .then(a[2].total_cmp(&b[2]))
    });
    Ok(result)
}
