use super::Frame;
use super::Placement;
use super::Point;
use super::Scene;
use super::SceneError;
use super::rotate;

pub(super) struct Drag {
    version: String,
    targets: Vec<(Frame, Placement)>,
}

pub fn parent_delta(rotation: f64, scale: f64, delta: Point) -> Point {
    rotate(delta.map(|v| v / scale), rotation)
}

impl Scene {
    pub fn begin_drag(&mut self, version: &str, slots: &[u32]) -> Result<(), SceneError> {
        self.drag = None;
        if slots.is_empty() {
            return Err(SceneError::InvalidScene);
        }
        let targets = slots
            .iter()
            .map(|&slot| {
                let slot = slot as usize;
                let node = self.nodes.get(slot).ok_or(SceneError::InvalidScene)?;
                if node.hidden || node.locked {
                    return Err(SceneError::InvalidScene);
                }
                Ok((node.frame, self.placements[slot]))
            })
            .collect::<Result<_, _>>()?;
        self.drag = Some(Drag {
            version: version.into(),
            targets,
        });
        Ok(())
    }

    fn drag_at(&self, version: &str) -> Result<&Drag, SceneError> {
        self.drag
            .as_ref()
            .filter(|d| d.version == version)
            .ok_or(SceneError::StalePreview)
    }

    /// Every sample is measured from press, even after a preview has updated the index.
    pub fn preview(&self, version: &str, delta: Point) -> Result<Vec<f64>, SceneError> {
        let drag = self.drag_at(version)?;
        let mut output = Vec::with_capacity(drag.targets.len() * 2);
        for (frame, placement) in &drag.targets {
            let [dx, dy] = parent_delta(
                frame.rotation - placement.world.rotation,
                placement.scale,
                delta,
            );
            output.extend([frame.x + dx, frame.y + dy]);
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
    ) -> Result<[f64; 4], SceneError> {
        let targets = &self.drag_at(version)?.targets;
        let (frame, local) = if let [(frame, placement)] = targets.as_slice() {
            (
                *frame,
                parent_delta(
                    frame.rotation - placement.world.rotation,
                    placement.scale,
                    delta,
                ),
            )
        } else {
            (Frame::union(targets.iter().map(|(_, p)| p.world)), delta)
        };
        frame.resize(local, corner, proportional || targets.len() > 1)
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
