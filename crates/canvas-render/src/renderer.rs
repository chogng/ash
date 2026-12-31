use std::collections::HashMap;

use anyhow::Context;
use anyhow::Result;
use resvg::tiny_skia::BlendMode;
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
            && self.blend == BlendMode::SourceOver
            && !self.children.is_empty()
        {
            let nested = self
                .transform(parent, self.pose)
                .pre_scale(self.scale.0, self.scale.1);
            let children = std::mem::take(&mut self.children);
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
            a.root()
                .abs_layer_bounding_box()
                .to_rect()
                .transform(transform)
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
    ) -> Result<()> {
        let Some(bounds) = pixels(self.sampled.bounds, viewport) else {
            return Ok(());
        };
        let opacity = self.sampled.opacity;
        if opacity == 1. && self.blend == BlendMode::SourceOver && !self.clip {
            return self.paint(target, viewport, frame, scratch);
        }
        // Clip and fade the combined children once. Bounds stay in world
        // coordinates until the final blit, including across nested groups.
        let mut layer = scratch.take(bounds.size())?;
        self.paint(&mut layer, bounds, frame, scratch)?;
        if self.clip {
            let mut mask = scratch.mask(bounds.size())?;
            mask.fill_path(
                &PathBuilder::from_rect(self.clip_rect()?),
                FillRule::Winding,
                true,
                self.local(bounds),
            );
            layer.apply_mask(&mask);
            scratch.recycle_mask(mask);
        }
        let x = bounds.x() - viewport.x();
        let y = bounds.y() - viewport.y();
        if self.blend == BlendMode::SourceOver {
            composite(target, &layer, x as usize, y as usize, opacity);
        } else {
            let paint = PixmapPaint {
                opacity,
                blend_mode: self.blend,
                ..Default::default()
            };
            target.draw_pixmap(x, y, layer.as_ref(), &paint, Transform::identity(), None);
        }
        scratch.recycle(layer);
        Ok(())
    }

    fn local(&self, viewport: IntRect) -> Transform {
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
            resvg::render(art, transform, &mut target.as_mut());
        }
        for child in &self.children {
            child.draw(target, viewport, frame, scratch)?;
        }
        Ok(())
    }
}

/// Source-over for already aligned premultiplied pixels. Skip the transparent
/// runs between marks instead of sampling a texture across the whole layer.
fn composite(target: &mut Pixmap, layer: &Pixmap, x: usize, y: usize, opacity: f32) {
    let stride = target.width() as usize * 4;
    let width = layer.width() as usize * 4;
    let coverage = (opacity * 255.).round() as u32;
    for (row, source) in layer.data().chunks_exact(width).enumerate() {
        let start = (y + row) * stride + x * 4;
        let dest = &mut target.data_mut()[start..start + width];
        for (src, dst) in source.chunks_exact(4).zip(dest.chunks_exact_mut(4)) {
            if src[3] == 0 {
                continue;
            }
            let inverse = 255 - (u32::from(src[3]) * coverage + 127) / 255;
            for i in 0..4 {
                dst[i] = ((u32::from(src[i]) * coverage + u32::from(dst[i]) * inverse + 127) / 255)
                    as u8;
            }
        }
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
        let first_dynamic = layers
            .iter()
            .position(|(_, layer)| layer.dynamic())
            .unwrap_or(layers.len());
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
            for (parent, layer) in fixed {
                layer.sample(*parent, frame.time)?;
                layer.draw(&mut self.target, self.viewport, frame, &mut self.scratch)?;
            }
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
        for (_, layer) in live {
            layer.draw(&mut self.target, self.viewport, frame, &mut self.scratch)?;
        }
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
