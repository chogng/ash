//! Canvas colors, blending, and ordered fill stacks.

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use resvg::tiny_skia::BlendMode;
use resvg::tiny_skia::Color;
use resvg::tiny_skia::Mask;
use resvg::tiny_skia::PixmapPaint;
use resvg::tiny_skia::Point;
use resvg::tiny_skia::Transform;
use serde::Deserialize;
use serde_json::Value;

use crate::Pixmap;
use crate::cache::Scratch;

pub(super) fn background(input: Option<&str>) -> Result<Color> {
    let Some(input) = input else {
        return Ok(Color::TRANSPARENT);
    };
    let hex = input.strip_prefix('#').context("Invalid background")?;
    ensure!(
        matches!(hex.len(), 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid background"
    );
    let n = u32::from_str_radix(hex, 16)?;
    let [r, g, b, a] = if hex.len() == 6 {
        (n << 8 | 255).to_be_bytes()
    } else {
        n.to_be_bytes()
    };
    Ok(Color::from_rgba8(r, g, b, a))
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Blend {
    Skia(BlendMode),
    PlusDarker,
}

pub(super) const NORMAL: Blend = Blend::Skia(BlendMode::SourceOver);

pub(super) fn blend(mode: Option<&str>) -> Blend {
    Blend::Skia(match mode {
        Some("plus-darker") => return Blend::PlusDarker,
        Some("multiply") => BlendMode::Multiply,
        Some("darken") => BlendMode::Darken,
        Some("lighten") => BlendMode::Lighten,
        Some("overlay") => BlendMode::Overlay,
        Some("screen") => BlendMode::Screen,
        Some("color-burn") => BlendMode::ColorBurn,
        Some("color-dodge") => BlendMode::ColorDodge,
        Some("plus-lighter") => BlendMode::Plus,
        Some("hard-light") => BlendMode::HardLight,
        Some("soft-light") => BlendMode::SoftLight,
        Some("difference") => BlendMode::Difference,
        Some("exclusion") => BlendMode::Exclusion,
        Some("hue") => BlendMode::Hue,
        Some("saturation") => BlendMode::Saturation,
        Some("color") => BlendMode::Color,
        Some("luminosity") => BlendMode::Luminosity,
        _ => BlendMode::SourceOver,
    })
}

impl Blend {
    pub(super) fn draw(self, target: &mut Pixmap, layer: &Pixmap, x: i32, y: i32, opacity: f32) {
        match self {
            NORMAL => Self::composite::<false>(target, layer, x, y, opacity),
            Self::PlusDarker => Self::composite::<true>(target, layer, x, y, opacity),
            Self::Skia(mode) => {
                let paint = PixmapPaint {
                    opacity,
                    blend_mode: mode,
                    ..Default::default()
                };
                target.draw_pixmap(x, y, layer.as_ref(), &paint, Transform::identity(), None);
            }
        }
    }

    fn composite<const DARKER: bool>(
        target: &mut Pixmap,
        layer: &Pixmap,
        x: i32,
        y: i32,
        opacity: f32,
    ) {
        // Aligned premultiplied pixels. Skip transparent runs between marks.
        let stride = target.width() as usize * 4;
        let width = layer.width() as usize * 4;
        let coverage = (opacity * 255.).round() as u32;
        let left = (-x).max(0) as usize * 4;
        let right = width.min((target.width() as i32 - x).max(0) as usize * 4);
        if left >= right {
            return;
        }
        for (row, source) in layer.data().chunks_exact(width).enumerate() {
            let top = y + row as i32;
            if top < 0 || top >= target.height() as i32 {
                continue;
            }
            let source = &source[left..right];
            let start = top as usize * stride + x.max(0) as usize * 4;
            let dest = &mut target.data_mut()[start..start + source.len()];
            for (src, dst) in source
                .as_chunks::<4>()
                .0
                .iter()
                .zip(dest.as_chunks_mut::<4>().0)
            {
                if src[3] == 0 {
                    continue;
                }
                let alpha = u32::from(src[3]);
                let inverse = 255 - (alpha * coverage + 127) / 255;
                for i in 0..4 {
                    let mut channel = u32::from(src[i]);
                    if DARKER && i < 3 {
                        // max(Cs + Cb - 1, 0) on the overlap only.
                        let lost = (channel * u32::from(dst[3]))
                            .min(alpha * u32::from(dst[3].saturating_sub(dst[i])));
                        channel -= (lost + 127) / 255;
                    }
                    dst[i] = ((channel * coverage + u32::from(dst[i]) * inverse + 127) / 255)
                        .min(255) as u8;
                }
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Gradient {
    Linear,
    Radial,
    Angular,
    Diamond,
}

enum Source {
    Solid(Color),
    Gradient {
        kind: Gradient,
        axes: Transform,
        stops: Vec<(f32, [f32; 4])>,
    },
}

pub(super) struct Fill {
    source: Source,
    opacity: f32,
    blend: Blend,
}

pub(super) fn color(value: &Value) -> Result<Color> {
    background(Some(
        value["color"].as_str().context("Missing canvas color")?,
    ))
}

impl Fill {
    pub(super) fn compile(fill: &Value) -> Result<Self> {
        let source = if fill["color"].is_string() {
            Source::Solid(color(fill)?)
        } else {
            let axes = &fill["handles"];
            let coord =
                |i: usize, key: &str| axes[i][key].as_f64().context("Missing gradient handle");
            let [x, y, u, v, a, b] = [
                coord(0, "x")?,
                coord(0, "y")?,
                coord(1, "x")?,
                coord(1, "y")?,
                coord(2, "x")?,
                coord(2, "y")?,
            ];
            ensure!(
                ash_canvas::store::valid_gradient_handles([x, y, u, v, a, b]),
                "Invalid gradient handles"
            );
            let axes = Transform::from_row(
                (u - x) as f32,
                (v - y) as f32,
                (a - x) as f32,
                (b - y) as f32,
                x as f32,
                y as f32,
            );
            let mut stops = Vec::new();
            let input = fill["stops"].as_array().context("Missing gradient stops")?;
            ensure!(
                (2..=256).contains(&input.len()),
                "Invalid gradient stop count"
            );
            let mut last = 0.;
            for stop in input {
                let position = stop["position"]
                    .as_f64()
                    .context("Missing gradient position")? as f32;
                ensure!((last..=1.).contains(&position), "Invalid gradient stops");
                let c = color(stop)?.premultiply();
                stops.push((position, [c.red(), c.green(), c.blue(), c.alpha()]));
                last = position;
            }
            Source::Gradient {
                kind: Gradient::deserialize(&fill["type"])?,
                axes,
                stops,
            }
        };
        let opacity = fill["opacity"].as_f64().unwrap_or(1.) as f32;
        ensure!((0.0..=1.).contains(&opacity), "Invalid fill opacity");
        Ok(Self {
            source,
            opacity,
            blend: blend(fill["blendMode"].as_str()),
        })
    }

    pub(super) fn draw(
        &self,
        target: &mut Pixmap,
        mask: &Mask,
        unit: Transform,
        area: crate::IntRect,
        scratch: &mut Scratch,
    ) -> Result<()> {
        let mut layer = scratch.take(area.size())?;
        match &self.source {
            Source::Solid(color) => layer.fill(*color),
            Source::Gradient { kind, axes, stops } => {
                let inverse = unit
                    .pre_concat(*axes)
                    .invert()
                    .context("Invalid gradient transform")?;
                let stride = layer.width() as usize * 4;
                for (y, row) in layer.data_mut().chunks_exact_mut(stride).enumerate() {
                    for (x, pixel) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                        let mut point = Point::from_xy(x as f32 + 0.5, y as f32 + 0.5);
                        inverse.map_point(&mut point);
                        let t = match kind {
                            Gradient::Linear => point.x,
                            Gradient::Radial => point.x.hypot(point.y),
                            Gradient::Angular => {
                                (point.y.atan2(point.x) / std::f32::consts::TAU).rem_euclid(1.)
                            }
                            Gradient::Diamond => point.x.abs() + point.y.abs(),
                        };
                        // Equal offsets form a hard edge. Interpolate premultiplied
                        // stops so transparent colors cannot introduce a fringe.
                        let end = stops.partition_point(|&(at, _)| at <= t);
                        let (left, a) = stops[end.saturating_sub(1)];
                        let (right, b) = stops[end.min(stops.len() - 1)];
                        let f = if left == right {
                            0.
                        } else {
                            (t - left) / (right - left)
                        };
                        for i in 0..4 {
                            pixel[i] = ((a[i] + (b[i] - a[i]) * f) * 255.).round() as u8;
                        }
                    }
                }
            }
        }
        layer.apply_mask(mask);
        self.blend
            .draw(target, &layer, area.x(), area.y(), self.opacity);
        scratch.recycle(layer);
        Ok(())
    }
}
