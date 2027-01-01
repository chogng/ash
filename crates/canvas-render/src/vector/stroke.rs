//! Keep the original cubic when an arrowhead shortens a stroke. Variable
//! strokes use the same arc-length samples as selection and hit testing.
use anyhow::Result;
use ash_canvas::scene::{contour, split_cubic, stroke};
use serde_json::Value;

use super::{Contour, Drawing, Size};

impl Contour<'_> {
    fn trim_start(&mut self, size: Size, weight: f64) -> bool {
        let inset = stroke::inset(self.tips[0].unwrap_or("butt"), weight);
        if inset == 0. {
            return true;
        }
        let segments = self.segments().collect::<Vec<_>>();
        let Some([index, time]) = contour::trim(&segments, size, inset) else {
            return false;
        };
        let i = index as usize;
        let [ax, ay, bx, by, cx, cy, dx, dy] = segments[i];
        let [_, _, left, p, right, second, _] =
            split_cubic([[ax, ay], [bx, by], [cx, cy], [dx, dy]], time);
        self.nodes.drain(..i);
        self.nodes[0] = [p[0], p[1], left[0], left[1], right[0], right[1], 0.];
        self.nodes[1][2..4].copy_from_slice(&second);
        true
    }

    fn trim(&mut self, size: Size, weight: f64) -> bool {
        if self.closed {
            return true;
        }
        if !self.trim_start(size, weight) {
            return false;
        }
        if self.tips[1].is_none() {
            return true;
        }
        self.reverse();
        let result = self.trim_start(size, weight);
        self.reverse();
        result
    }

    fn variable(&self, points: &[[f64; 3]], input: &Value, size: Size, weight: f64) -> Vec<Self> {
        let [w, h] = size;
        let mut controls = vec![[self.nodes[0][0] * w, self.nodes[0][1] * h]];
        for [_, _, ax, ay, bx, by, x, y] in self.segments() {
            controls.extend([[ax * w, ay * h], [bx * w, by * h], [x * w, y * h]]);
        }
        let samples = stroke::samples(&controls);
        let stops = stroke::stops(points, self.closed);
        let join = input["strokeJoin"].as_str().unwrap_or("miter");
        let cap = input["strokeCap"].as_str().unwrap_or("butt");
        stroke::outline(&samples, &stops, weight, self.closed, join, cap)
            .into_iter()
            .map(|line| {
                let nodes = line
                    .into_iter()
                    .map(|[x, y]| {
                        let (x, y) = (x / w, y / h);
                        [x, y, x, y, x, y, 0.]
                    })
                    .collect();
                Self::new(nodes, true)
            })
            .collect()
    }

    fn tips(&self, input: &Value, size: Size, width: f64, out: &mut Vec<Self>) {
        if self.closed || self.nodes.len() < 2 {
            return;
        }
        for side in 0..2 {
            if self.tips[side].is_none()
                && input["dashArray"].as_array().is_some_and(|a| !a.is_empty())
            {
                continue;
            }
            let style = self.tips[side]
                .or_else(|| input["strokeCap"].as_str())
                .unwrap_or("butt");
            if style == "butt" {
                continue;
            }
            let i = if side == 0 { 0 } else { self.nodes.len() - 1 };
            let j = if side == 0 { 1 } else { i - 1 };
            let (a, b) = (self.nodes[i], self.nodes[j]);
            let origin = [a[0], a[1]];
            let (p, q) = if side == 0 {
                ([a[4], a[5]], [b[2], b[3]])
            } else {
                ([a[2], a[3]], [b[4], b[5]])
            };
            let direction = stroke::direction(&[origin, p, q, [b[0], b[1]]], size);
            let nodes = stroke::endpoint(style, origin, direction, size, width)
                .into_iter()
                .map(|[x, y, a, b, c, d]| [x, y, a, b, c, d, 0.])
                .collect();
            out.push(Self::new(nodes, true));
        }
    }
}

impl<'a> Drawing<'a> {
    pub(super) fn stroke(
        &mut self,
        input: &'a Value,
        mut paths: Vec<Contour<'a>>,
        width: f64,
        smooth: f64,
        variable: bool,
    ) -> Result<()> {
        let points = input["widthPoints"].as_array().filter(|a| !a.is_empty());
        let alignment = input["strokeAlignment"].as_str().unwrap_or("center");
        self.grouped |= alignment != "center"
            || points.is_some()
            || paths.iter().any(|p| {
                p.fill.is_some()
                    || p.closed != paths[0].closed
                    || p.tips.iter().any(Option::is_some)
            });
        if points.is_none() {
            for path in &paths {
                path.tips(input, self.size, width, &mut self.outlines);
            }
        }
        for p in &mut paths {
            p.round(self.size, smooth);
        }
        if variable && let Some(points) = points {
            let mut widths = vec![vec![]; paths.len()];
            for point in points {
                widths[point["contour"].as_f64().unwrap() as usize].push([
                    point["position"].as_f64().unwrap(),
                    point["width"].as_f64().unwrap(),
                    point["slope"].as_f64().unwrap_or(0.),
                ]);
            }
            for (path, points) in paths.iter().zip(widths) {
                self.outlines
                    .extend(path.variable(&points, input, self.size, width));
            }
            if !self.outlines.is_empty() {
                return Ok(());
            }
        }
        if points.is_none() {
            paths.retain_mut(|path| path.trim(self.size, width));
        }
        if let Some(weight) = stroke::aligned_width(width, alignment != "center", points.is_some())
        {
            let (closed, open): (Vec<_>, Vec<_>) = paths.into_iter().partition(|p| p.closed);
            if !closed.is_empty() {
                self.strokes.push((weight, alignment, closed));
            }
            paths = open;
        }
        if !paths.is_empty() {
            self.strokes.push((width, "center", paths));
        }
        Ok(())
    }
}
