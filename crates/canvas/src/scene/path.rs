use std::fmt;
use std::sync::Arc;
use std::sync::OnceLock;

use serde::Deserialize;
use serde::Deserializer;
use serde::de::MapAccess;
use serde::de::SeqAccess;
use serde::de::Visitor;
use serde::de::value::MapAccessDeserializer;
use serde::de::value::SeqAccessDeserializer;

use super::SceneError;
use crate::store::Geometry;

pub(super) type Point = [f64; 2];

/// Native scenes accept sampled points. The browser sends ranges into a shared
/// buffer of cubic control polygons, with one anchor followed by triples of
/// outgoing control, incoming control and end anchor.
#[derive(Debug)]
enum Points {
    Range { start: usize, end: usize },
    Sampled(Vec<Point>),
    Curve(Arc<Curve>),
}

// Dispatch on the JSON token. An untagged enum buffers every range as a
// generic value and retries the alternatives before binding its controls.
impl<'de> Deserialize<'de> for Points {
    fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        struct ContourVisitor;

        impl<'de> Visitor<'de> for ContourVisitor {
            type Value = Points;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a control range or sampled points")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Points, M::Error> {
                #[derive(Deserialize)]
                struct Range {
                    start: usize,
                    end: usize,
                }
                let Range { start, end } = Range::deserialize(MapAccessDeserializer::new(map))?;
                Ok(Points::Range { start, end })
            }

            fn visit_seq<S: SeqAccess<'de>>(self, seq: S) -> Result<Points, S::Error> {
                Vec::deserialize(SeqAccessDeserializer::new(seq)).map(Points::Sampled)
            }
        }
        input.deserialize_any(ContourVisitor)
    }
}

#[derive(Debug)]
struct Curve {
    controls: Vec<Point>,
    samples: OnceLock<Vec<Point>>,
}

#[derive(Default)]
pub(super) struct Curves<'a> {
    data: &'a [f64],
    shared: Vec<(usize, Arc<Curve>)>,
    next: usize,
}

impl<'a> Curves<'a> {
    pub(super) fn new(data: &'a [f64]) -> Self {
        Self {
            data,
            ..Self::default()
        }
    }

    pub(super) fn finish(self) -> Result<(), SceneError> {
        if self.next == self.data.len() {
            Ok(())
        } else {
            Err(SceneError::InvalidScene)
        }
    }

    fn bind(&mut self, points: &mut Points) -> Result<(), SceneError> {
        let Points::Range { start, end } = *points else {
            return Ok(());
        };
        // New ranges are contiguous. Reuse only a complete previous range.
        if start < self.next {
            let i = self
                .shared
                .binary_search_by_key(&start, |item| item.0)
                .map_err(|_| SceneError::InvalidScene)?;
            let curve = &self.shared[i].1;
            if end != start + curve.controls.len() * 2 {
                return Err(SceneError::InvalidScene);
            }
            *points = Points::Curve(Arc::clone(curve));
            return Ok(());
        }
        let data = self.data.get(start..end).ok_or(SceneError::InvalidScene)?;
        if start != self.next
            || data.len() < 2
            || !(data.len() - 2).is_multiple_of(6)
            || !data.iter().all(|v| v.is_finite())
        {
            return Err(SceneError::InvalidScene);
        }
        let curve = Arc::new(Curve {
            controls: data.as_chunks::<2>().0.to_vec(),
            samples: OnceLock::new(),
        });
        self.next = end;
        self.shared.push((start, Arc::clone(&curve)));
        *points = Points::Curve(curve);
        Ok(())
    }
}

impl Points {
    // The convex hull of the controls encloses every point on the curve.
    fn bounds(&self) -> &[Point] {
        match self {
            Self::Sampled(points) => points,
            Self::Curve(curve) => &curve.controls,
            Self::Range { .. } => unreachable!("unbound contour"),
        }
    }

    fn samples(&self) -> &[Point] {
        let Self::Curve(curve) = self else {
            return self.bounds();
        };
        curve.samples.get_or_init(|| sample(&curve.controls))
    }
}

pub(super) fn sample(controls: &[Point]) -> Vec<Point> {
    let mut points = vec![controls[0]];
    for segment in controls.windows(4).step_by(3) {
        flatten(segment.try_into().unwrap(), 0.05, 0, &mut points);
    }
    points.dedup_by(|a, b| distance(*a, *b) <= 1e-9);
    points
}

fn inside(even_odd: bool, sum: i32) -> bool {
    if even_odd { sum % 2 != 0 } else { sum != 0 }
}

fn distance(a: Point, b: Point) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

pub fn flatten_cubic(controls: [Point; 4], tolerance: f64) -> Vec<Point> {
    let mut points = vec![controls[0]];
    flatten(controls, tolerance, 0, &mut points);
    points
}

/// Subdivide in design pixels. The length test catches backtracking along the chord.
fn flatten([a, b, c, d]: [Point; 4], tolerance: f64, depth: u8, output: &mut Vec<Point>) {
    if depth >= 12
        // Reject a distant handle before paying for all four chord lengths.
        || (project_segment(b, a, d)[1] <= tolerance
            && project_segment(c, a, d)[1] <= tolerance
            && distance(a, b) + distance(b, c) + distance(c, d) - distance(a, d) <= tolerance * 0.4)
    {
        output.push(d);
        return;
    }
    fn mid(a: Point, b: Point) -> Point {
        std::array::from_fn(|i| a[i] + (b[i] - a[i]) * 0.5)
    }
    let ab = mid(a, b);
    let bc = mid(b, c);
    let cd = mid(c, d);
    let left = mid(ab, bc);
    let right = mid(bc, cd);
    let center = mid(left, right);
    flatten([a, ab, left, center], tolerance, depth + 1, output);
    flatten([center, right, cd, d], tolerance, depth + 1, output);
}

// Native contours borrow the writer's normalized anchors. Most paths are
// never hit, so do not allocate a second set of cubic controls at open.
#[derive(Deserialize)]
#[serde(from = "Outline")]
pub(crate) enum Region {
    Outline(Outline),
    Packed {
        geometry: Arc<Geometry>,
        size: Point,
        closed: bool,
        even_odd: bool,
        stroke: f64,
        samples: OnceLock<Vec<(bool, Vec<Point>)>>,
    },
}

impl From<Outline> for Region {
    fn from(value: Outline) -> Self {
        Self::Outline(value)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Outline {
    #[serde(default)]
    even_odd: bool,
    fill: Vec<Points>,
    strokes: Vec<Stroke>,
}

#[derive(Debug, Deserialize)]
struct Stroke {
    alignment: Alignment,
    tolerance: f64,
    contours: Vec<Contour>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Alignment {
    Inside,
    Outside,
    Center,
}

#[derive(Debug, Deserialize)]
struct Contour {
    closed: bool,
    points: Points,
}

pub fn winding(points: &[Point], [x, y]: Point) -> i32 {
    let mut count = 0;
    for (a, b) in points.iter().zip(points.iter().cycle().skip(1)) {
        if (a[1] > y) != (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0] {
            count += if b[1] > a[1] { 1 } else { -1 };
        }
    }
    count
}

fn near(points: &[Point], [x, y]: Point, tolerance: f64) -> bool {
    if let [p] = points {
        return (p[0] - x).hypot(p[1] - y) <= tolerance;
    }
    points
        .windows(2)
        .any(|pair| project_segment([x, y], pair[0], pair[1])[1] <= tolerance)
}

fn stroke_padding(tolerance: f64) -> f64 {
    // Hit tolerance includes three design pixels. A miter can project
    // further than the centerline hit band.
    tolerance.max(4.0 * (tolerance - 3.0))
}

impl Region {
    pub(crate) fn packed(
        geometry: Arc<Geometry>,
        size: Point,
        closed: bool,
        even_odd: bool,
        stroke: f64,
    ) -> Self {
        Self::Packed {
            geometry,
            size,
            closed,
            even_odd,
            stroke,
            samples: OnceLock::new(),
        }
    }

    pub(super) fn bind(&mut self, curves: &mut Curves<'_>) -> Result<(), SceneError> {
        let Self::Outline(outline) = self else {
            return Err(SceneError::InvalidScene);
        };
        outline.bind(curves)
    }

    pub(super) fn hit(&self, point: Point) -> bool {
        match self {
            Self::Outline(outline) => outline.hit(point),
            Self::Packed {
                geometry,
                size,
                closed,
                even_odd,
                stroke,
                samples,
            } => {
                // Cache only the sampled contours. Fill and stroke share them.
                let contours = samples.get_or_init(|| {
                    geometry
                        .contours(*closed, *size)
                        .map(|(closed, controls)| (closed, sample(&controls.collect::<Vec<_>>())))
                        .collect()
                });
                let sum = contours
                    .iter()
                    .filter(|c| c.0)
                    .map(|c| winding(&c.1, point))
                    .sum();
                inside(*even_odd, sum)
                    || contours
                        .iter()
                        .any(|c| near(&c.1, point, *stroke / 2.0 + 3.0))
            }
        }
    }

    /// Half extents about the local frame center, plus the hit/stroke margin.
    pub(super) fn deferred_bounds(&self, frame: Point) -> Option<(Point, f64)> {
        if let Self::Packed {
            geometry,
            size,
            stroke,
            ..
        } = self
            && geometry.deferred()
            && *size == frame
        {
            let [rx, ry] = geometry.radius;
            return Some((
                [rx * size[0], ry * size[1]],
                stroke_padding(*stroke / 2.0 + 3.0),
            ));
        }
        None
    }

    pub(super) fn bounds(&self, mut include: impl FnMut(Point, f64)) {
        match self {
            Self::Outline(outline) => outline.bounds(include),
            Self::Packed {
                geometry,
                size,
                closed,
                stroke,
                ..
            } => {
                let pad = stroke_padding(*stroke / 2.0 + 3.0);
                // Placement already includes the rotated frame. If the complete
                // padded hull fits inside it, no control can extend the bounds.
                let [rx, ry] = geometry.radius;
                if (0.5 - rx) * size[0] >= pad && (0.5 - ry) * size[1] >= pad {
                    return;
                }
                for (_, controls) in geometry.contours(*closed, *size) {
                    for point in controls {
                        include(point, pad);
                    }
                }
            }
        }
    }
}

impl Outline {
    fn bind(&mut self, curves: &mut Curves<'_>) -> Result<(), SceneError> {
        for points in &mut self.fill {
            curves.bind(points)?;
        }
        for stroke in &mut self.strokes {
            for contour in &mut stroke.contours {
                curves.bind(&mut contour.points)?;
            }
        }
        Ok(())
    }

    fn hit(&self, point: Point) -> bool {
        let inside = |sum| inside(self.even_odd, sum);
        if inside(self.fill.iter().map(|p| winding(p.samples(), point)).sum()) {
            return true;
        }
        self.strokes.iter().any(|stroke| {
            let filled = || {
                inside(
                    stroke
                        .contours
                        .iter()
                        .filter(|c| c.closed)
                        .map(|c| winding(c.points.samples(), point))
                        .sum(),
                )
            };
            let eligible = match stroke.alignment {
                Alignment::Inside => filled(),
                Alignment::Outside => !filled(),
                Alignment::Center => true,
            };
            eligible
                && stroke
                    .contours
                    .iter()
                    .any(|c| near(c.points.samples(), point, stroke.tolerance))
        })
    }

    fn bounds(&self, mut include: impl FnMut(Point, f64)) {
        for &point in self.fill.iter().flat_map(Points::bounds) {
            include(point, 0.0);
        }
        for layer in &self.strokes {
            for contour in &layer.contours {
                for &point in contour.points.bounds() {
                    include(point, stroke_padding(layer.tolerance));
                }
            }
        }
    }
}

pub fn project_segment([x, y]: Point, start: Point, end: Point) -> [f64; 2] {
    let [dx, dy] = [end[0] - start[0], end[1] - start[1]];
    let (x, y) = (x - start[0], y - start[1]);
    let length = dx * dx + dy * dy;
    let t = if length == 0.0 {
        0.0
    } else {
        ((x * dx + y * dy) / length).clamp(0.0, 1.0)
    };
    [t, (x - t * dx).hypot(y - t * dy)]
}
