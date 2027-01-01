//! Retained editing tree. Each patch describes the new sibling order. An
//! unchanged subtree costs one index, even for a frame full of shaped text.
use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use resvg::tiny_skia::Rect;
use resvg::tiny_skia::Transform;
use resvg::usvg;
use serde::Deserialize;

use super::Backdrop;
use super::Frame;
use super::draw_layers;
use super::pixels;
use super::union;
use crate::IntRect;
use crate::Pixmap;
use crate::Shape;
use crate::artwork;
use crate::cache::Scratch;
use crate::scene::Layer;

#[derive(Deserialize, PartialEq)]
struct View {
    x: f32,
    y: f32,
    pixels: f32,
    background: Option<String>,
    #[serde(default)]
    grid: bool,
    width: u32,
    height: u32,
}

impl View {
    fn viewport(&self) -> Result<IntRect> {
        IntRect::from_xywh(0, 0, self.width, self.height).context("Invalid canvas viewport")
    }

    fn transform(&self) -> Transform {
        Transform::from_scale(self.pixels, self.pixels).pre_translate(-self.x, -self.y)
    }
}

#[derive(Deserialize)]
struct Edit {
    from: Option<usize>,
    count: Option<usize>,
    shape: Option<Box<Shape>>,
    placement: Option<[f32; 3]>,
    children: Option<Vec<Edit>>,
}

#[derive(Deserialize)]
pub struct Update {
    view: View,
    edits: Vec<Edit>,
}

/// The browser retains the last presented bitmap. Rust retains the compiled
/// artwork and only needs a temporary surface for the damaged rectangle.
#[derive(Default)]
pub struct Editor {
    view: Option<View>,
    layers: Vec<Layer>,
    scratch: Scratch,
    tile: Option<Pixmap>,
}

impl Editor {
    /// Apply a patch against the last successful update. Discard this editor
    /// after an invalid patch or a render error.
    pub fn update(
        &mut self,
        update: Update,
        frame: &Frame<'_>,
    ) -> Result<Option<(IntRect, &Pixmap)>> {
        let Update { view, edits } = update;
        ensure!(
            view.x.is_finite() && view.y.is_finite() && view.pixels.is_finite() && view.pixels > 0.,
            "Invalid canvas transform"
        );
        let viewport = view.viewport()?;
        let transform = view.transform();
        let moved = self.view.as_ref() != Some(&view);
        let mut damage = None;
        reconcile(
            &mut self.layers,
            edits,
            transform,
            &artwork::options(),
            &mut damage,
        )?;
        if moved {
            for layer in &mut self.layers {
                layer.sample(transform, 0.)?;
            }
        }
        self.view = Some(view);
        if moved {
            self.paint(viewport, frame)
        } else {
            self.repaint(damage, viewport, frame)
        }
    }

    /// Move one retained layer in the current view. Slots are relative to each
    /// parent in the last painted tree, never indices into the document.
    pub fn place(
        &mut self,
        slots: &[u32],
        placement: [f32; 3],
        frame: &Frame<'_>,
    ) -> Result<Option<(IntRect, &Pixmap)>> {
        let view = self.view.as_ref().context("Missing canvas view")?;
        ensure!(placement.iter().all(|v| v.is_finite()), "Invalid placement");
        let damage = place_layer(&mut self.layers, slots, placement, view.transform())?;
        self.repaint(damage, view.viewport()?, frame)
    }

    fn repaint(
        &mut self,
        damage: Option<Rect>,
        viewport: IntRect,
        frame: &Frame<'_>,
    ) -> Result<Option<(IntRect, &Pixmap)>> {
        let Some(area) = pixels(damage, viewport) else {
            return Ok(None);
        };
        self.paint(backdrop_damage(&self.layers, area, viewport), frame)
    }

    fn paint(&mut self, area: IntRect, frame: &Frame<'_>) -> Result<Option<(IntRect, &Pixmap)>> {
        let view = self.view.as_ref().context("Missing canvas view")?;
        let background = crate::paint::background(view.background.as_deref())?;
        let grid = view.grid && background.is_opaque();
        if let Some(old) = self.tile.take() {
            self.scratch.recycle(old);
        }
        let mut tile = self.scratch.take(area.size())?;
        if grid {
            // The opaque CSS page already supplies the color under the grid.
            // Only place a backdrop under the layer footprints, including all
            // effect halos. Scratch surfaces start cleared, so vacated areas
            // reveal the grid again without invalidating the entire viewport.
            let color = background.premultiply().to_color_u8();
            let stride = area.width() as usize;
            footprints(&self.layers, area, &mut |bounds| {
                let left = (bounds.left() - area.left()) as usize;
                for y in bounds.top()..bounds.bottom() {
                    let start = (y - area.top()) as usize * stride + left;
                    tile.pixels_mut()[start..start + bounds.width() as usize].fill(color);
                }
            })?;
        } else {
            tile.fill(background);
        }
        draw_layers(
            self.layers.iter(),
            &mut tile,
            area,
            frame,
            &mut self.scratch,
            Backdrop::Current,
        )?;
        Ok(Some((area, self.tile.insert(tile))))
    }
}

// A pose change preserves artwork, sibling order and backdrop dependencies.
// Ancestor filters expand damage just as they do in a structural update.
fn place_layer(
    layers: &mut [Layer],
    slots: &[u32],
    placement: [f32; 3],
    parent: Transform,
) -> Result<Option<Rect>> {
    let (&slot, tail) = slots.split_first().context("Missing canvas layer path")?;
    let layer = layers
        .get_mut(slot as usize)
        .context("Invalid canvas layer index")?;
    let before = layer.sampled.bounds;
    let damage = if tail.is_empty() {
        layer.pose[..3].copy_from_slice(&placement);
        None
    } else {
        let transform = layer
            .transform(parent, layer.pose)
            .pre_scale(layer.scale.0, layer.scale.1);
        place_layer(&mut layer.children, tail, placement, transform)?
    };
    layer.sample(parent, 0.)?;
    if tail.is_empty() || layer.effects.is_some() {
        Ok(union(damage, union(before, layer.sampled.bounds)))
    } else {
        Ok(damage)
    }
}

// Empty space between group children must not hide the grid. Each child's
// footprint changes with its own damage, even if its parent spans the page.
fn footprints(layers: &[Layer], clip: IntRect, fill: &mut impl FnMut(IntRect)) -> Result<()> {
    for layer in layers {
        let Some(bounds) = pixels(layer.sampled.bounds, clip) else {
            continue;
        };
        if layer.children.is_empty() || layer.effects.is_some() || layer.clip {
            fill(bounds);
            continue;
        }
        if layer.art.is_some()
            && let Some(page) = pixels(
                layer.clip_rect()?.transform(layer.sampled.transform),
                bounds,
            )
        {
            fill(page);
            if page == bounds {
                continue;
            }
        }
        footprints(&layer.children, bounds, fill)?;
    }
    Ok(())
}

// Repainting part of a blur needs its complete input halo. Follow intersecting
// readers until the tile is closed over their dependencies. Distant filters
// stay out of the update, including those nested inside a full-page frame.
fn backdrop_damage(layers: &[Layer], mut area: IntRect, viewport: IntRect) -> IntRect {
    fn expand(layers: &[Layer], area: &mut IntRect, viewport: IntRect) {
        for layer in layers.iter().filter(|layer| layer.reads_backdrop) {
            let Some(bounds) = pixels(layer.sampled.bounds, viewport) else {
                continue;
            };
            if bounds.intersect(area).is_none() {
                continue;
            }
            if layer.effects.is_some() {
                // Include ancestor filters that can spread the sampled pixels.
                *area = IntRect::from_ltrb(
                    area.left().min(bounds.left()),
                    area.top().min(bounds.top()),
                    area.right().max(bounds.right()),
                    area.bottom().max(bounds.bottom()),
                )
                .unwrap_or(viewport);
            } else {
                expand(&layer.children, area, viewport);
            }
        }
    }
    // Bound work on long chains of overlapping filters.
    for _ in 0..8 {
        let previous = area;
        expand(layers, &mut area, viewport);
        if area == previous || area == viewport {
            return area;
        }
    }
    viewport
}

fn reconcile(
    layers: &mut Vec<Layer>,
    edits: Vec<Edit>,
    parent: Transform,
    options: &usvg::Options<'_>,
    damage: &mut Option<Rect>,
) -> Result<()> {
    if let [edit] = edits.as_slice()
        && edit.from == Some(0)
        && layers.len() > 1
        && edit.count == Some(layers.len())
        && edit.shape.is_none()
        && edit.placement.is_none()
        && edit.children.is_none()
    {
        return Ok(());
    }
    let mut old: Vec<_> = layers.drain(..).map(Some).collect();
    for edit in edits {
        if let Some(count) = edit.count {
            let start = layers.len();
            ensure!(
                count > 1
                    && edit.from == Some(start)
                    && edit.shape.is_none()
                    && edit.placement.is_none()
                    && edit.children.is_none(),
                "Invalid retained canvas layer range"
            );
            let retained = old
                .get_mut(start..)
                .and_then(|tail| tail.get_mut(..count))
                .context("Invalid canvas layer range")?;
            for slot in retained {
                layers.push(slot.take().context("Duplicate canvas layer")?);
            }
            continue;
        }
        let previous = edit
            .from
            .map(|index| {
                old.get_mut(index)
                    .and_then(Option::take)
                    .context("Invalid canvas layer index")
            })
            .transpose()?;
        let before = previous.as_ref().and_then(|layer| layer.sampled.bounds);
        let changed = edit.shape.is_some() || edit.placement.is_some();
        let mut layer = if let Some(shape) = edit.shape {
            let mut layer = Layer::compile(*shape, options)?;
            if let Some(previous) = previous {
                layer.children = previous.children;
            }
            layer
        } else {
            previous.context("Missing canvas layer")?
        };
        if let Some(placement) = edit.placement {
            layer.pose[..3].copy_from_slice(&placement);
        }
        let nested = edit.children.is_some();
        if let Some(children) = edit.children {
            let transform = layer
                .transform(parent, layer.pose)
                .pre_scale(layer.scale.0, layer.scale.1);
            reconcile(&mut layer.children, children, transform, options, damage)?;
        }
        if changed || nested {
            layer.update_backdrop();
            layer.sample(parent, 0.)?;
        }
        // A changed child only invalidates its own ink, unless a parent
        // effect expands the region. A reorder also changes intersections.
        if changed || edit.from != Some(layers.len()) || nested && layer.effects.is_some() {
            *damage = union(*damage, union(before, layer.sampled.bounds));
        }
        layers.push(layer);
    }
    for removed in old.into_iter().flatten() {
        *damage = union(*damage, removed.sampled.bounds);
    }
    Ok(())
}
