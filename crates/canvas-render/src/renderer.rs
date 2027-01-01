pub mod editor;

use std::collections::HashMap;

use anyhow::Context;
use anyhow::Result;
use resvg::tiny_skia::Color;
use resvg::tiny_skia::FillRule;
use resvg::tiny_skia::FilterQuality;
use resvg::tiny_skia::PathBuilder;
use resvg::tiny_skia::PixmapPaint;
use resvg::tiny_skia::Rect;
use resvg::tiny_skia::Transform;
use resvg::usvg;

use crate::IntRect;
use crate::Pixmap;
use crate::Scene;
use crate::cache;
use crate::cache::Scratch;
use crate::paint;
use crate::scene::Layer;

/// Images are keyed by asset version. A decoded video replaces only its own layer.
pub struct Frame<'a> {
    pub time: f64,
    pub images: &'a HashMap<String, Pixmap>,
    pub videos: &'a HashMap<String, Pixmap>,
}

fn union(a: Option<Rect>, b: Option<Rect>) -> Option<Rect> {
    match (a, b) {
        (Some(a), Some(b)) => a.join(&b),
        _ => a.or(b),
    }
}

fn pixels(bounds: Option<Rect>, viewport: IntRect) -> Option<IntRect> {
    bounds?
        .outset(1., 1.)?
        .intersect(&viewport.to_rect())?
        .round_out()
}

#[derive(Clone, Copy)]
enum Backdrop<'a> {
    Current,
    Unfiltered(&'a Pixmap),
    Skip,
}

impl<'a> Backdrop<'a> {
    fn source(self, target: &'a Pixmap) -> Option<&'a Pixmap> {
        match self {
            Self::Current => Some(target),
            Self::Unfiltered(surface) => Some(surface),
            Self::Skip => None,
        }
    }
}

/// Later background blurs sample the artwork without any earlier background
/// blurs. Only overlapping scopes that need another sample retain a second copy.
fn draw_layers<'a>(
    layers: impl Iterator<Item = &'a Layer> + Clone,
    target: &mut Pixmap,
    viewport: IntRect,
    frame: &Frame<'_>,
    scratch: &mut Scratch,
    backdrop: Backdrop<'_>,
) -> Result<()> {
    if matches!(backdrop, Backdrop::Skip) {
        for layer in layers {
            layer.draw(target, viewport, frame, scratch, Backdrop::Skip)?;
        }
        return Ok(());
    }
    let mut remaining = layers.clone().filter(|layer| layer.reads_backdrop).count();
    let mut clean = None;
    if let Backdrop::Unfiltered(source) = backdrop
        && remaining > 0
    {
        let mut copy = source.clone();
        paint::NORMAL.draw(&mut copy, target, 0, 0, 1.);
        clean = Some(copy);
    }
    for layer in layers {
        if layer.reads_backdrop {
            remaining -= 1;
            if remaining > 0 && clean.is_none() {
                clean = Some(target.clone());
            }
        }
        layer.draw(
            target,
            viewport,
            frame,
            scratch,
            clean
                .as_ref()
                .map_or(Backdrop::Current, Backdrop::Unfiltered),
        )?;
        if remaining > 0
            && let Some(surface) = &mut clean
        {
            layer.draw(surface, viewport, frame, scratch, Backdrop::Skip)?;
        }
    }
    if let Some(clean) = clean {
        scratch.recycle(clean);
    }
    Ok(())
}

impl Layer {
    fn transform(&self, parent: Transform, [x, y, angle, _]: [f32; 4]) -> Transform {
        parent
            .pre_translate(x, y)
            .pre_rotate_at(angle, self.width / 2., self.height / 2.)
    }

    // Flatten only fixed, pass-through containers. This exposes the static
    // prefix even when an animated marker lives deep inside a layout group.
    fn append(mut self, parent: Transform, list: &mut Vec<(Transform, Layer)>) {
        if self.track.is_none()
            && self.pose[3] == 1.
            && !self.clip
            && !self.isolated
            && self.effects.is_none()
            && !self.children.is_empty()
        {
            let nested = self
                .transform(parent, self.pose)
                .pre_scale(self.scale.0, self.scale.1);
            let children = std::mem::take(&mut self.children);
            self.reads_backdrop = false;
            if self.art.is_some() {
                list.push((parent, self));
            }
            for child in children {
                child.append(nested, list);
            }
        } else {
            list.push((parent, self));
        }
    }

    fn dynamic(&self) -> bool {
        self.track.is_some() || self.image.is_some() || self.children.iter().any(Self::dynamic)
    }

    /// Resolve world transforms once. A group's design box may contain lots
    /// of empty space, or children outside it. Only a real clip constrains ink.
    fn sample(&mut self, parent: Transform, time: f64) -> Result<bool> {
        let pose = if let Some(track) = &self.track {
            let [_, x, y, r, a] =
                ash_canvas::motion::sample(&track.keys, time, track.duration, track.repeat)?;
            [x as f32, y as f32, r as f32, a as f32]
        } else {
            self.pose
        };
        let transform = self.transform(parent, pose);
        let opacity = pose[3].clamp(0., 1.);
        let mut changed = self.sampled.transform != transform
            || self.sampled.opacity != opacity
            || self.image.is_some();
        self.sampled.transform = transform;
        self.sampled.opacity = opacity;
        if opacity == 0. {
            self.sampled.bounds = None;
            return Ok(changed);
        }
        let mut bounds = self.art.as_ref().and_then(|a| {
            let bound = |tree: &usvg::Tree| {
                tree.root()
                    .abs_layer_bounding_box()
                    .to_rect()
                    .transform(transform)
            };
            union(
                union(bound(&a.base), a.strokes.as_ref().and_then(bound)),
                a.silhouette().and_then(bound),
            )
        });
        let nested = transform.pre_scale(self.scale.0, self.scale.1);
        for child in &mut self.children {
            changed |= child.sample(nested, time)?;
            bounds = union(bounds, child.sampled.bounds);
        }
        if self.clip {
            let clip = self.clip_rect()?.transform(transform);
            bounds = if self.image.is_some() {
                clip
            } else {
                clip.and_then(|c| bounds?.intersect(&c))
            };
        }
        if let (Some(area), Some(effects)) = (bounds, &self.effects) {
            let padding = effects.padding(transform);
            bounds = Some(
                area.outset(padding, padding)
                    .context("Invalid effect bounds")?,
            );
        }
        self.sampled.bounds = bounds;
        Ok(changed)
    }

    fn clip_rect(&self) -> Result<Rect> {
        Rect::from_xywh(0., 0., self.width, self.height).context("Invalid clip")
    }

    fn draw(
        &self,
        target: &mut Pixmap,
        viewport: IntRect,
        frame: &Frame<'_>,
        scratch: &mut Scratch,
        backdrop: Backdrop<'_>,
    ) -> Result<()> {
        let Some(mut bounds) = pixels(self.sampled.bounds, viewport) else {
            return Ok(());
        };
        let opacity = self.sampled.opacity;
        if opacity == 1.
            && !self.isolated
            && self.effects.is_none()
            && !self.clip
            && !(self.reads_backdrop && matches!(backdrop, Backdrop::Unfiltered(_)))
        {
            // Pass-through paints blend with the preceding siblings. A
            // transparent intermediate would isolate even the bottom fill.
            self.paint(target, viewport, frame, scratch, backdrop)?;
            if let Some(strokes) = self.art.as_ref().and_then(|a| a.strokes.as_ref()) {
                resvg::render(strokes, self.local(viewport), &mut target.as_mut());
            }
            return Ok(());
        }
        // Clip and fade the combined children once. Bounds stay in world
        // coordinates until the final blit, including across nested groups.
        if let Some(fx) = &self.effects {
            // The source of a visible halo can lie outside the viewport.
            // Bound the input margin even for extremely large authoring units.
            let padding = fx.padding(self.sampled.transform).ceil();
            let margin_x = padding.min(viewport.width() as f32);
            let margin_y = padding.min(viewport.height() as f32);
            let expanded = viewport
                .to_rect()
                .outset(margin_x, margin_y)
                .and_then(|r| r.round_out())
                .context("Invalid effect viewport")?;
            bounds = pixels(self.sampled.bounds, expanded).context("Invalid effect region")?;
        }
        let mut layer = scratch.take(bounds.size())?;
        let source = backdrop.source(target);
        let mut inherited = None;
        if opacity == 1.
            && !self.isolated
            && self.effects.as_ref().is_none_or(|fx| fx.layer.is_none())
            && self.children.iter().any(|child| child.reads_backdrop)
            && let Some(source) = source
        {
            let mut copy = scratch.take(bounds.size())?;
            copy.draw_pixmap(
                viewport.x() - bounds.x(),
                viewport.y() - bounds.y(),
                source.as_ref(),
                &PixmapPaint::default(),
                Transform::identity(),
                None,
            );
            inherited = Some(copy);
        }
        let children = if source.is_none() {
            Backdrop::Skip
        } else {
            inherited
                .as_ref()
                .map_or(Backdrop::Current, Backdrop::Unfiltered)
        };
        self.paint(&mut layer, bounds, frame, scratch, children)?;
        if let Some(copy) = inherited {
            scratch.recycle(copy);
        }
        if self.clip {
            self.apply_clip(&mut layer, bounds, scratch)?;
        }
        if let Some(effects) = &self.effects {
            effects.apply(self, &mut layer, source, bounds, viewport, scratch)?;
        } else if let Some(strokes) = self.art.as_ref().and_then(|a| a.strokes.as_ref()) {
            resvg::render(strokes, self.local(bounds), &mut layer.as_mut());
        }
        self.blend.draw(
            target,
            &layer,
            bounds.x() - viewport.x(),
            bounds.y() - viewport.y(),
            opacity,
        );
        scratch.recycle(layer);
        Ok(())
    }

    pub(super) fn apply_clip(
        &self,
        layer: &mut Pixmap,
        bounds: IntRect,
        scratch: &mut Scratch,
    ) -> Result<()> {
        let mut mask = scratch.mask(bounds.size())?;
        mask.fill_path(
            &PathBuilder::from_rect(self.clip_rect()?),
            FillRule::Winding,
            true,
            self.local(bounds),
        );
        layer.apply_mask(&mask);
        scratch.recycle_mask(mask);
        Ok(())
    }

    pub(super) fn local(&self, viewport: IntRect) -> Transform {
        self.sampled
            .transform
            .post_translate(-viewport.x() as f32, -viewport.y() as f32)
    }

    fn paint(
        &self,
        target: &mut Pixmap,
        viewport: IntRect,
        frame: &Frame<'_>,
        scratch: &mut Scratch,
        backdrop: Backdrop<'_>,
    ) -> Result<()> {
        let transform = self.local(viewport);
        if let Some((id, version, crop)) = &self.image {
            let image = frame
                .videos
                .get(id)
                .or_else(|| frame.images.get(version))
                .context("Missing canvas media")?;
            let (w, h) = (image.width() as f32, image.height() as f32);
            let zoom = (self.width / (crop.width * w)).max(self.height / (crop.height * h));
            let left = self.width / 2. - (crop.x + crop.width / 2.) * w * zoom;
            let top = self.height / 2. - (crop.y + crop.height / 2.) * h * zoom;
            let paint = PixmapPaint {
                quality: FilterQuality::Bilinear,
                ..Default::default()
            };
            target.draw_pixmap(
                0,
                0,
                image.as_ref(),
                &paint,
                transform.pre_translate(left, top).pre_scale(zoom, zoom),
                None,
            );
        } else if let Some(art) = &self.art {
            let area = pixels(self.sampled.bounds, viewport)
                .and_then(|region| region.translate(-viewport.x(), -viewport.y()))
                .context("Invalid paint region")?;
            art.paint(target, transform, area, scratch)?;
        }
        if self.children.is_empty() {
            return Ok(());
        }
        draw_layers(
            self.children.iter(),
            target,
            viewport,
            frame,
            scratch,
            backdrop,
        )
    }
}

/// Retained surface for one scene and one output resolution.
pub struct Renderer {
    target: Pixmap,
    viewport: IntRect,
    output: Transform,
    layers: Vec<(Transform, Layer)>,
    first_dynamic: usize,
    caption: Option<usvg::Tree>,
    letterbox: Option<String>,
    background: Option<Color>,
    backdrop: Option<Pixmap>,
    previous: Option<IntRect>,
    scratch: Scratch,
}

impl Renderer {
    pub fn new(scene: Scene, width: u32, height: u32) -> Result<Self> {
        let viewport = IntRect::from_xywh(0, 0, width, height).context("Invalid viewport")?;
        let target = Pixmap::new(width, height).context("Invalid canvas size")?;
        let output =
            Transform::from_scale(width as f32 / scene.width, height as f32 / scene.height);
        let fit = (scene.width / scene.root.width).min(scene.height / scene.root.height);
        let left = (scene.width - fit * scene.root.width) / 2.;
        let top = (scene.height - fit * scene.root.height) / 2.;
        let mut layers = Vec::new();
        scene.root.append(
            output.pre_translate(left, top).pre_scale(fit, fit),
            &mut layers,
        );
        let mut first_dynamic = layers
            .iter()
            .position(|(_, layer)| layer.dynamic())
            .unwrap_or(layers.len());
        if layers[first_dynamic..]
            .iter()
            .any(|(_, layer)| layer.reads_backdrop)
            && let Some(index) = layers[..first_dynamic]
                .iter()
                .position(|(_, layer)| layer.reads_backdrop)
        {
            first_dynamic = index;
        }
        Ok(Self {
            target,
            viewport,
            output,
            layers,
            first_dynamic,
            caption: scene.caption,
            letterbox: scene.letterbox,
            background: None,
            backdrop: None,
            previous: None,
            scratch: Scratch::default(),
        })
    }

    pub fn target(&self) -> &Pixmap {
        &self.target
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn into_target(self) -> Pixmap {
        self.target
    }

    /// Return the device pixels to present, including any vacated by a seek.
    pub fn render(
        &mut self,
        frame: &Frame<'_>,
        background: Option<&str>,
    ) -> Result<Option<IntRect>> {
        let color = paint::background(self.letterbox.as_deref().or(background))?;
        let rebuild = self.background != Some(color);
        let (fixed, live) = self.layers.split_at_mut(self.first_dynamic);
        if rebuild {
            self.target.fill(color);
            for (parent, layer) in fixed.iter_mut() {
                layer.sample(*parent, frame.time)?;
            }
            draw_layers(
                fixed.iter().map(|(_, layer)| layer),
                &mut self.target,
                self.viewport,
                frame,
                &mut self.scratch,
                Backdrop::Current,
            )?;
            if !live.is_empty() {
                self.backdrop = Some(self.target.clone());
            }
        }
        let mut changed = rebuild;
        let mut bounds = None;
        for (parent, layer) in live.iter_mut() {
            changed |= layer.sample(*parent, frame.time)?;
            bounds = union(bounds, layer.sampled.bounds);
        }
        if !changed {
            return Ok(None);
        }
        // A failed media read must force a clean redraw on the next call.
        self.background = None;
        if !rebuild && let (Some(source), Some(previous)) = (&self.backdrop, self.previous) {
            cache::restore(source, &mut self.target, previous);
        }
        draw_layers(
            live.iter().map(|(_, layer)| layer),
            &mut self.target,
            self.viewport,
            frame,
            &mut self.scratch,
            Backdrop::Current,
        )?;
        if let Some(caption) = &self.caption {
            resvg::render(caption, self.output, &mut self.target.as_mut());
            bounds = union(
                bounds,
                caption
                    .root()
                    .abs_layer_bounding_box()
                    .to_rect()
                    .transform(self.output),
            );
        }
        let dirty = if rebuild {
            Some(self.viewport)
        } else {
            pixels(
                union(bounds, self.previous.map(|r| r.to_rect())),
                self.viewport,
            )
        };
        self.previous = pixels(bounds, self.viewport);
        self.background = Some(color);
        Ok(dirty)
    }
}
