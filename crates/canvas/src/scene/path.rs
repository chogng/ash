use serde::Deserialize;

pub(super) type Point = [f64; 2];

/// Sampled contours come from the editor's shared vector and boolean geometry.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Region {
    #[serde(default)]
    even_odd: bool,
    fill: Vec<Vec<Point>>,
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
    points: Vec<Point>,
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
    pub(super) fn hit(&self, point: Point) -> bool {
        let inside = |sum: i32| {
            if self.even_odd {
                sum % 2 != 0
            } else {
                sum != 0
            }
        };
        if inside(self.fill.iter().map(|p| winding(p, point)).sum()) {
            return true;
        }
        self.strokes.iter().any(|stroke| {
            let filled = || {
                inside(
                    stroke
                        .contours
                        .iter()
                        .filter(|c| c.closed)
                        .map(|c| winding(&c.points, point))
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
                    .any(|c| near(&c.points, point, stroke.tolerance))
        })
    }

    pub(super) fn bounds(&self, mut include: impl FnMut(Point, f64)) {
        for &point in self.fill.iter().flatten() {
            include(point, 0.0);
        }
        for layer in &self.strokes {
            for contour in &layer.contours {
                for &point in &contour.points {
                    include(point, layer.tolerance);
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
