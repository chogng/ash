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

fn parent_delta(frame: Frame, placement: Placement, delta: Point) -> Point {
    rotate(
        delta.map(|v| v / placement.scale),
        frame.rotation - placement.world.rotation,
    )
}

fn selection_frame(targets: &[(Frame, Placement)]) -> Frame {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for (_, placement) in targets {
        let (center, half) = placement.world.bounds();
        for axis in 0..2 {
            min[axis] = min[axis].min(center[axis] - half[axis]);
            max[axis] = max[axis].max(center[axis] + half[axis]);
        }
    }
    Frame {
        x: min[0],
        y: min[1],
        width: max[0] - min[0],
        height: max[1] - min[1],
        rotation: 0.0,
    }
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
            let [dx, dy] = parent_delta(*frame, *placement, delta);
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
            (*frame, parent_delta(*frame, *placement, delta))
        } else {
            (selection_frame(targets), delta)
        };
        let [x, y] = rotate(local, -frame.rotation);
        let (dw, dh) = (x * corner[0], y * corner[1]);
        let mut width = (frame.width + dw).max(1.0);
        let mut height = (frame.height + dh).max(1.0);
        if proportional || targets.len() > 1 {
            let factor = if (dw / frame.width).abs() > (dh / frame.height).abs() {
                width / frame.width
            } else {
                height / frame.height
            };
            let scale = factor.max(1.0 / frame.width).max(1.0 / frame.height);
            width = frame.width * scale;
            height = frame.height * scale;
        }
        let [dx, dy] = rotate(
            [
                corner[0] * (width - frame.width) / 2.0,
                corner[1] * (height - frame.height) / 2.0,
            ],
            frame.rotation,
        );
        let output = [
            frame.x + (frame.width - width) / 2.0 + dx,
            frame.y + (frame.height - height) / 2.0 + dy,
            width,
            height,
        ];
        if !output.into_iter().all(f64::is_finite) {
            return Err(SceneError::InvalidScene);
        }
        Ok(output)
    }

    pub fn end_drag(&mut self, version: &str) -> bool {
        self.drag.take().is_some_and(|drag| drag.version == version)
    }

    pub fn cancel_drag(&mut self) {
        self.drag = None;
    }
}
