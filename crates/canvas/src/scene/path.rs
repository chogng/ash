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
        curve.samples.get_or_init(|| {
            let mut points = vec![curve.controls[0]];
            for segment in curve.controls.windows(4).step_by(3) {
                flatten(segment.try_into().unwrap(), 0.05, 0, &mut points);
            }
            points.dedup_by(|a, b| distance(*a, *b) <= 1e-9);
            points
        })
    }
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
        || (distance(a, b) + distance(b, c) + distance(c, d) - distance(a, d) <= tolerance * 0.4
            && project_segment(b, a, d)[1] <= tolerance
            && project_segment(c, a, d)[1] <= tolerance)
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Region {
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

impl Region {
    /// The writer has both handles for each anchor, in normalized coordinates.
    /// Centered strokes can share the same curves as the closed fill contours.
    pub(crate) fn centered(
        even_odd: bool,
        width: f64,
        contours: impl Iterator<Item = (bool, Vec<Point>)>,
    ) -> Self {
        let mut fill = Vec::new();
        let contours = contours
            .map(|(closed, controls)| {
                let curve = Arc::new(Curve {
                    controls,
                    samples: OnceLock::new(),
                });
                if closed {
                    fill.push(Points::Curve(Arc::clone(&curve)));
                }
                Contour {
                    closed,
                    points: Points::Curve(curve),
                }
            })
            .collect();
        Self {
            even_odd,
            fill,
            strokes: vec![Stroke {
                alignment: Alignment::Center,
                tolerance: width / 2.0 + 3.0,
                contours,
            }],
        }
    }

    pub(super) fn bind(&mut self, curves: &mut Curves<'_>) -> Result<(), SceneError> {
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

    pub(super) fn hit(&self, point: Point) -> bool {
        let inside = |sum: i32| {
            if self.even_odd {
                sum % 2 != 0
            } else {
                sum != 0
            }
        };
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

    pub(super) fn bounds(&self, mut include: impl FnMut(Point, f64)) {
        for &point in self.fill.iter().flat_map(Points::bounds) {
            include(point, 0.0);
        }
        for layer in &self.strokes {
            for contour in &layer.contours {
                for &point in contour.points.bounds() {
                    // Hit tolerance includes three design pixels. A miter
                    // can project further than the centerline hit band.
                    include(point, layer.tolerance.max(4.0 * (layer.tolerance - 3.0)));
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
