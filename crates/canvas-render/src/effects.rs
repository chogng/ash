//! Effects operate on the clipped, combined layer. Shadows use its unpainted
//! silhouette, so changing a fill's alpha does not change the shadow cutout.
use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use image::RgbaImage;
use resvg::tiny_skia::Color;
use resvg::tiny_skia::FillRule;
use resvg::tiny_skia::FilterQuality;
use resvg::tiny_skia::Mask;
use resvg::tiny_skia::MaskType;
use resvg::tiny_skia::PathBuilder;
use resvg::tiny_skia::PixmapPaint;
use resvg::tiny_skia::Rect;
use resvg::tiny_skia::Transform;
use serde::Deserialize;
use serde_json::Value;

use crate::IntRect;
use crate::Pixmap;
use crate::Shape;
use crate::blur;
use crate::blur::Blur;
use crate::cache::Scratch;
use crate::paint;
use crate::paint::Blend;
use crate::scene::Kind;
use crate::scene::Layer;

#[derive(Clone, Copy)]
enum Spread {
    Rectangle,
    Ellipse,
}

struct Shadow {
    offset: (f32, f32),
    blur: f32,
    spread: f32,
    color: Color,
    blend: Blend,
    behind: bool,
}

#[derive(Default)]
pub(super) struct Effects {
    outer: Vec<Shadow>,
    inner: Vec<Shadow>,
    pub(super) background: Option<Blur>,
    pub(super) layer: Option<Blur>,
    spread: Option<Spread>,
}

impl Effects {
    pub(super) fn compile(shape: &Shape) -> Result<Option<Box<Self>>> {
        let Some(stack) = shape.style.get("effects").and_then(Value::as_array) else {
            return Ok(None);
        };
        if !stack.iter().any(|v| v["visible"] != false) {
            return Ok(None);
        }
        let spread = match shape.kind {
            Kind::Rectangle | Kind::Frame { clip: true, .. } => Some(Spread::Rectangle),
            Kind::Ellipse => Some(Spread::Ellipse),
            _ => None,
        };
        let mut fx = Self {
            spread,
            ..Self::default()
        };
        for e in stack.iter().rev().filter(|v| v["visible"] != false) {
            match e["type"].as_str() {
                Some("background-blur") => fx.background = Some(Blur::deserialize(e)?),
                Some("layer-blur") => fx.layer = Some(Blur::deserialize(e)?),
                Some(kind @ ("drop-shadow" | "inner-shadow")) => {
                    let number = |key: &str| e[key].as_f64().unwrap_or_default() as f32;
                    let shadow = Shadow {
                        offset: (number("x"), number("y")),
                        blur: number("blur"),
                        spread: if fx.spread.is_some() {
                            number("spread")
                        } else {
                            0.
                        },
                        color: paint::color(e)?,
                        blend: paint::blend(e["blendMode"].as_str()),
                        behind: e["showBehind"] == true,
                    };
                    ensure!(
                        shadow.blur.is_finite() && shadow.blur >= 0.,
                        "Invalid shadow blur"
                    );
                    if kind == "drop-shadow" {
                        fx.outer.push(shadow);
                    } else {
                        fx.inner.push(shadow);
                    }
                }
                _ => anyhow::bail!("Invalid canvas effect"),
            }
        }
        Ok(Some(Box::new(fx)))
    }

    pub(super) fn uses_mask(&self) -> bool {
        self.background.is_some() || !self.outer.is_empty() || !self.inner.is_empty()
    }

    pub(super) fn padding(&self, transform: Transform) -> f32 {
        let (sx, sy) = transform.get_scale();
        let extra = self
            .outer
            .iter()
            .chain(&self.inner)
            .map(|s| s.offset.0.hypot(s.offset.1) + 2. * s.blur + s.spread.abs())
            .fold(0_f32, f32::max);
        (extra.max(self.background.as_ref().map_or(0., Blur::padding))
            + self.layer.as_ref().map_or(0., Blur::padding))
            * sx.max(sy)
    }

    pub(super) fn apply(
        &self,
        node: &Layer,
        surface: &mut Pixmap,
        backdrop: Option<&Pixmap>,
        bounds: IntRect,
        viewport: IntRect,
        scratch: &mut Scratch,
    ) -> Result<()> {
        let transform = node.local(bounds);
        let art = node.art.as_ref();
        let strokes = art.and_then(|a| a.strokes.as_ref());
        if self.uses_mask() {
            let mut combined = scratch.take(bounds.size())?;
            // Group and image geometry follows actual source alpha. Filled
            // frame backgrounds and vector silhouettes are opaque masks.
            let mask = if art.is_some() {
                if !node.children.is_empty() {
                    combined.data_mut().copy_from_slice(surface.data());
                }
                if let Some(geometry) = art.and_then(|a| a.silhouette()) {
                    resvg::render(geometry, transform, &mut combined.as_mut());
                }
                if let Some(strokes) = strokes {
                    resvg::render(strokes, transform, &mut combined.as_mut());
                }
                if node.clip {
                    node.apply_clip(&mut combined, bounds, scratch)?;
                }
                let mask = Mask::from_pixmap(combined.as_ref(), MaskType::Alpha);
                combined.fill(Color::TRANSPARENT);
                mask
            } else {
                Mask::from_pixmap(surface.as_ref(), MaskType::Alpha)
            };
            if let (Some(blur), Some(target)) = (&self.background, backdrop) {
                let x = viewport.x() - bounds.x();
                let y = viewport.y() - bounds.y();
                combined.draw_pixmap(
                    x,
                    y,
                    target.as_ref(),
                    &PixmapPaint::default(),
                    Transform::identity(),
                    None,
                );
                blur.apply(&mut combined, transform, node.width, node.height)?;
                combined.apply_mask(&mask);
            }
            let geometry = Geometry {
                node,
                transform,
                mask,
                spread: self.spread,
                bounds,
            };
            for shadow in &self.outer {
                geometry.shadow(shadow, Side::Outer, &mut combined, scratch)?;
            }
            paint::NORMAL.draw(&mut combined, surface, 0, 0, 1.);
            for shadow in &self.inner {
                geometry.shadow(shadow, Side::Inner, &mut combined, scratch)?;
            }
            scratch.recycle_mask(geometry.mask);
            scratch.recycle(std::mem::replace(surface, combined));
        }
        if let Some(strokes) = strokes {
            resvg::render(strokes, transform, &mut surface.as_mut());
        }
        if let Some(blur) = &self.layer {
            blur.apply(surface, transform, node.width, node.height)?;
        }
        Ok(())
    }
}

#[derive(PartialEq)]
enum Side {
    Inner,
    Outer,
}

struct Geometry<'a> {
    node: &'a Layer,
    transform: Transform,
    mask: Mask,
    spread: Option<Spread>,
    bounds: IntRect,
}

impl Geometry<'_> {
    fn shadow(
        &self,
        shadow: &Shadow,
        side: Side,
        target: &mut Pixmap,
        scratch: &mut Scratch,
    ) -> Result<()> {
        let t = self.transform;
        let mut source = scratch.take(self.bounds.size())?;
        source.fill(Color::WHITE);
        if let Some(spread) = self.spread
            && shadow.spread != 0.
        {
            let mut mask = scratch.mask(self.bounds.size())?;
            let amount = if side == Side::Inner {
                -shadow.spread
            } else {
                shadow.spread
            };
            let w = self.node.width + amount * 2.;
            let h = self.node.height + amount * 2.;
            if w > 0. && h > 0. {
                let rect = Rect::from_xywh(-amount, -amount, w, h).context("Invalid spread")?;
                let path = match spread {
                    Spread::Rectangle => PathBuilder::from_rect(rect),
                    Spread::Ellipse => {
                        PathBuilder::from_oval(rect).context("Invalid shadow ellipse")?
                    }
                };
                mask.fill_path(&path, FillRule::Winding, true, t);
            }
            source.apply_mask(&mask);
            scratch.recycle_mask(mask);
        } else {
            source.apply_mask(&self.mask);
        }
        if shadow.blur > 0. {
            let (sx, sy) = t.get_scale();
            let sigma = shadow.blur * (sx + sy) * 0.25;
            let image = RgbaImage::from_raw(source.width(), source.height(), source.take())
                .context("Invalid shadow surface")?;
            source = Pixmap::from_vec(blur::filter(&image, sigma).into_raw(), self.bounds.size())
                .context("Invalid blurred shadow")?;
        }
        let (x, y) = shadow.offset;
        let mut shifted = scratch.take(self.bounds.size())?;
        let offset = Transform::from_translate(t.sx * x + t.kx * y, t.ky * x + t.sy * y);
        let paint = PixmapPaint {
            quality: FilterQuality::Bilinear,
            ..Default::default()
        };
        shifted.draw_pixmap(0, 0, source.as_ref(), &paint, offset, None);
        let mut coverage = Mask::from_pixmap(shifted.as_ref(), MaskType::Alpha);
        scratch.recycle(shifted);
        if side == Side::Inner {
            coverage.invert();
        }
        if side == Side::Inner || !shadow.behind {
            for (a, &b) in coverage.data_mut().iter_mut().zip(self.mask.data()) {
                let cutout = if side == Side::Inner { b } else { 255 - b };
                *a = ((u16::from(*a) * u16::from(cutout) + 127) / 255) as u8;
            }
        }
        source.fill(shadow.color);
        source.apply_mask(&coverage);
        scratch.recycle_mask(coverage);
        shadow.blend.draw(target, &source, 0, 0, 1.);
        scratch.recycle(source);
        Ok(())
    }
}
