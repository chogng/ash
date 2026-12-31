use super::Frame;
use super::Placement;
use super::Point;
use super::Scene;
use super::SceneError;
use super::rotate;
use super::sin_cos;

pub(super) struct Drag {
    version: String,
    targets: Vec<Target>,
    siblings: Option<(Frame, Option<Frame>)>,
}

struct Target {
    frame: Frame,
    placement: Placement,
    sin: f64,
    cos: f64,
}

/// A scalar result crosses the browser boundary without allocating or
/// borrowing the scene again between pointer samples.
pub fn drag_coordinate(origin: f64, delta: Point, scale: f64, [a, b]: Point) -> f64 {
    origin + (delta[0] / scale * a + delta[1] / scale * b)
}

impl Target {
    fn axes(&self) -> [Point; 2] {
        [[self.cos, -self.sin], [self.sin, self.cos]]
    }

    fn local_delta(&self, delta: Point) -> Point {
        self.axes()
            .map(|axis| drag_coordinate(0., delta, self.placement.scale, axis))
    }
}

pub fn parent_delta(rotation: f64, scale: f64, delta: Point) -> Point {
    rotate(delta.map(|v| v / scale), rotation)
}

impl Scene {
    pub fn begin_drag(&mut self, version: &str, slots: &[u32]) -> Result<bool, SceneError> {
        self.drag = None;
        let mut targets = Vec::with_capacity(slots.len());
        for &slot in slots {
            let slot = slot as usize;
            let node = self
                .spatial
                .nodes
                .get(slot)
                .ok_or(SceneError::InvalidScene)?;
            let mut current = Some(node);
            while let Some(ancestor) = current {
                if ancestor.hidden || ancestor.locked {
                    return Ok(false);
                }
                current = ancestor.parent.map(|i| &self.spatial.nodes[i]);
            }
            let placement = self.placement(slot);
            let angle = node.frame.rotation - placement.world.rotation;
            let (sin, cos) = sin_cos(angle);
            targets.push(Target {
                frame: self.local_frame(slot),
                placement,
                sin,
                cos,
            });
        }
        let Some(&first) = slots.first() else {
            return Ok(false);
        };
        let parent = self.spatial.nodes[first as usize].parent;
        let siblings = (slots.len() > 1
            && slots
                .iter()
                .all(|&i| self.spatial.nodes[i as usize].parent == parent))
        .then(|| {
            (
                Frame::union(targets.iter().map(|t| t.placement.world)),
                parent.map(|i| self.spatial.placements[i].world),
            )
        });
        self.drag = Some(Drag {
            version: version.into(),
            targets,
            siblings,
        });
        Ok(true)
    }

    fn drag_at(&self, version: &str) -> Result<&Drag, SceneError> {
        self.drag
            .as_ref()
            .filter(|d| d.version == version)
            .ok_or(SceneError::StalePreview)
    }

    /// Give the host the fixed inverse transforms once per gesture. Keep
    /// division before rotation so subpixel coordinates match native previews.
    pub fn drag_transforms(&self, version: &str) -> Result<Vec<f64>, SceneError> {
        let drag = self.drag_at(version)?;
        let mut output = Vec::with_capacity(drag.targets.len() * 7);
        for t in &drag.targets {
            output.extend([t.frame.x, t.frame.y, t.placement.scale]);
            output.extend(t.axes().into_iter().flatten());
        }
        Ok(output)
    }

    /// Every sample is measured from press, even after a preview has updated the index.
    pub fn preview(&self, version: &str, delta: Point) -> Result<Vec<f64>, SceneError> {
        let drag = self.drag_at(version)?;
        let mut output = Vec::with_capacity(drag.targets.len() * 2);
        for target in &drag.targets {
            let [dx, dy] = target.local_delta(delta);
            output.extend([target.frame.x + dx, target.frame.y + dy]);
        }
        if !output.iter().all(|v| v.is_finite()) {
            return Err(SceneError::InvalidScene);
        }
        Ok(output)
    }

    /// Single objects resize in their parent's space. Siblings scale about the opposite world corner.
    pub fn resize(
        &self,
        version: &str,
        delta: Point,
        corner: Point,
        proportional: bool,
    ) -> Result<Vec<f64>, SceneError> {
        let drag = self.drag_at(version)?;
        if let [target] = drag.targets.as_slice() {
            return Ok(target
                .frame
                .resize(target.local_delta(delta), corner, proportional)?
                .to_vec());
        }
        // A mixed selection can translate, but cannot share a single local resize pivot.
        let Some((frame, parent)) = drag.siblings else {
            return Ok(Vec::new());
        };
        let anchor = [
            frame.x + if corner[0] < 0. { frame.width } else { 0. },
            frame.y + if corner[1] < 0. { frame.height } else { 0. },
        ];
        let pivot = parent
            .map_or(anchor, |parent| parent.local(anchor))
            .map(|v| v / drag.targets[0].placement.scale);
        let bounds = frame.resize(delta, corner, true)?;
        let mut output = bounds.to_vec();
        output.extend([bounds[2] / frame.width, pivot[0], pivot[1]]);
        Ok(output)
    }

    pub fn end_drag(&mut self, version: &str) -> bool {
        self.drag.take().is_some_and(|drag| drag.version == version)
    }

    pub fn cancel_drag(&mut self) {
        self.drag = None;
    }
}

impl Frame {
    pub fn resize(
        self,
        local: Point,
        corner: Point,
        proportional: bool,
    ) -> Result<[f64; 4], SceneError> {
        let [x, y] = rotate(local, -self.rotation);
        let (dw, dh) = (x * corner[0], y * corner[1]);
        let mut width = (self.width + dw).max(1.0);
        let mut height = (self.height + dh).max(1.0);
        if proportional {
            let factor = if (dw / self.width).abs() > (dh / self.height).abs() {
                width / self.width
            } else {
                height / self.height
            };
            let scale = factor.max(1.0 / self.width).max(1.0 / self.height);
            width = self.width * scale;
            height = self.height * scale;
        }
        let [dx, dy] = rotate(
            [
                corner[0] * (width - self.width) / 2.0,
                corner[1] * (height - self.height) / 2.0,
            ],
            self.rotation,
        );
        let output = [
            self.x + (self.width - width) / 2.0 + dx,
            self.y + (self.height - height) / 2.0 + dy,
            width,
            height,
        ];
        if !output.into_iter().all(f64::is_finite) {
            return Err(SceneError::InvalidScene);
        }
        Ok(output)
    }
}
