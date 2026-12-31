//! Blur premultiplied layer pixels. A progressive blur interpolates adjacent
//! Gaussian samples along the authored axis in untransformed layer space.
use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use image::RgbaImage;
use image::imageops;
use resvg::tiny_skia::Point;
use resvg::tiny_skia::Transform;
use serde::Deserialize;

use crate::Pixmap;

#[derive(Deserialize)]
struct Position {
    x: f32,
    y: f32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ramp {
    start: Position,
    end: Position,
    start_blur: f32,
}

#[derive(Deserialize)]
pub(super) struct Blur {
    blur: f32,
    progressive: Option<Ramp>,
}

pub(super) fn filter(input: &RgbaImage, sigma: f32) -> RgbaImage {
    if sigma < 0.3 {
        return input.clone();
    }
    if sigma <= 4. && input.len() <= 4 * 1024 * 1024 {
        return imageops::blur(input, sigma);
    }
    // SVG approximates a Gaussian with three box filters. Preserve the
    // exact device-pixel widths: fast_blur rounds even radii up to odd
    // ones, which visibly broadens the same edge at some display scales.
    let d = (sigma * 0.75 * std::f32::consts::TAU.sqrt())
        .round()
        .min(16_777_214.) as usize;
    if d < 2 {
        return input.clone();
    }
    let (width, height) = input.dimensions();
    let mut buffer = RgbaImage::new(height, width);
    let mut result = RgbaImage::new(width, height);
    let r = d / 2;
    let l = (d - 1) / 2;
    // Even widths alternate the half-pixel offset and finish centered.
    for (i, (left, right)) in [(l, r), (r, l), (r, r)].into_iter().enumerate() {
        let source = if i == 0 { input } else { &result };
        box_rows(source, &mut buffer, left, right);
        box_rows(&buffer, &mut result, left, right);
    }
    result
}

// Transpose each pass so both axes read contiguous scanlines. The transparent
// padding outside a layer contributes zero, even for a box wider than a row.
fn box_rows(source: &RgbaImage, dest: &mut RgbaImage, left: usize, right: usize) {
    let (width, height) = source.dimensions();
    let count = (left + right + 1) as u32;
    let output = dest.as_mut().as_chunks_mut::<4>().0;
    for (y, row) in source
        .as_raw()
        .as_chunks::<4>()
        .0
        .chunks_exact(width as usize)
        .enumerate()
    {
        let mut sum = [count / 2; 4];
        for pixel in row.iter().take(right) {
            for i in 0..4 {
                sum[i] += u32::from(pixel[i]);
            }
        }
        for x in 0..row.len() {
            if let Some(pixel) = row.get(x + right) {
                for i in 0..4 {
                    sum[i] += u32::from(pixel[i]);
                }
            }
            output[x * height as usize + y] = sum.map(|value| (value / count) as u8);
            if x >= left {
                for i in 0..4 {
                    sum[i] -= u32::from(row[x - left][i]);
                }
            }
        }
    }
}

impl Blur {
    pub(super) fn padding(&self) -> f32 {
        self.blur
            .max(self.progressive.as_ref().map_or(0., |p| p.start_blur))
            * 2.
    }

    pub(super) fn apply(
        &self,
        surface: &mut Pixmap,
        transform: Transform,
        width: f32,
        height: f32,
    ) -> Result<()> {
        let (sx, sy) = transform.get_scale();
        let scale = (sx + sy) * 0.25;
        let sigma = self.blur * scale;
        ensure!(sigma.is_finite() && sigma >= 0., "Invalid layer blur");
        let input = RgbaImage::from_raw(surface.width(), surface.height(), surface.data().to_vec())
            .context("Invalid blur input")?;
        let ramp = self
            .progressive
            .as_ref()
            .filter(|p| p.start_blur != self.blur);
        if let Some(ramp) = ramp {
            let start = Point::from_xy(ramp.start.x * width, ramp.start.y * height);
            let dx = (ramp.end.x - ramp.start.x) * width;
            let dy = (ramp.end.y - ramp.start.y) * height;
            let length = dx * dx + dy * dy;
            if length >= 1e-12 {
                let inverse = transform.invert().context("Invalid blur transform")?;
                let steps =
                    (((self.blur - ramp.start_blur).abs() / 2.).ceil() as usize).clamp(8, 32);
                let first = ramp.start_blur * scale;
                ensure!(first.is_finite() && first >= 0., "Invalid progressive blur");
                let mut previous = filter(&input, first);
                // Retain two adjacent samples, independent of the number of stops.
                for step in 1..=steps {
                    let next = filter(
                        &input,
                        first + (sigma - first) * (step as f32 / steps as f32),
                    );
                    let stride = surface.width() as usize;
                    for (i, out) in surface
                        .data_mut()
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .enumerate()
                    {
                        let mut p =
                            Point::from_xy((i % stride) as f32 + 0.5, (i / stride) as f32 + 0.5);
                        inverse.map_point(&mut p);
                        let t = (((p.x - start.x) * dx + (p.y - start.y) * dy) / length)
                            .clamp(0., 1.)
                            * steps as f32;
                        if (t.floor() as usize).min(steps - 1) != step - 1 {
                            continue;
                        }
                        let f = t - (step - 1) as f32;
                        for (c, channel) in out.iter_mut().enumerate() {
                            let a = f32::from(previous.as_raw()[4 * i + c]);
                            let b = f32::from(next.as_raw()[4 * i + c]);
                            *channel = (a + (b - a) * f).round() as u8;
                        }
                    }
                    previous = next;
                }
                return Ok(());
            }
        }
        surface.data_mut().copy_from_slice(&filter(&input, sigma));
        Ok(())
    }
}
