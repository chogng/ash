//! Plan the film once. Keep only the current scene's decoders and a single
//! output surface live. All timestamps are in milliseconds.
use std::collections::HashMap;
use std::collections::HashSet;
use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicU32;
use std::sync::atomic::Ordering;

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use ash_canvas::motion::cuts;
use ash_canvas::motion::position;
use ash_canvas_render::Frame;
use ash_canvas_render::Pixmap;
use ash_canvas_render::Scene;
use ash_canvas_render::Shape;
use serde::Deserialize;
use tempfile::TempDir;

use crate::ffmpeg::Decoder;
use crate::ffmpeg::Encoder;
use crate::motion;
use crate::motion::Format;
use crate::native::digest;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Film {
    settings: motion::Request,
    scenes: Vec<Shot>,
    images: Vec<Image>,
    source_time: Option<f64>,
    background: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Shot {
    frame: Option<Shape>,
    timing: Timing,
    videos: Vec<Video>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Timing {
    duration: f64,
    source_start: Option<f64>,
    source_duration: Option<f64>,
    caption: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Video {
    shape_id: String,
    pub(super) sha256: String,
    pub(super) media_type: String,
    width: u32,
    height: u32,
}

impl Video {
    pub(super) fn file(&self, root: &Path) -> Result<PathBuf> {
        ensure!(digest(&self.sha256), "Invalid video reference");
        Ok(root.join(&self.sha256))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Image {
    id: String,
    sha256: String,
}

pub(super) struct Clip<'a> {
    pub(super) video: &'a Video,
    pub(super) start: f64,
    pub(super) source: f64,
    pub(super) length: f64,
    pub(super) speed: f64,
}

/// tiny-skia composites premultiplied pixels. FFmpeg and image supply straight alpha.
pub(super) fn premultiply(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = u16::from(pixel[3]);
        if alpha != 255 {
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
    }
}

fn surface(width: u32, height: u32) -> Result<Pixmap> {
    ensure!(
        width > 0
            && height > 0
            && width
                .checked_mul(height)
                .and_then(|v| v.checked_mul(4))
                .is_some(),
        "Invalid raster size"
    );
    Pixmap::new(width, height).context("Invalid raster dimensions")
}

fn load_image(root: &Path, hash: &str) -> Result<Pixmap> {
    ensure!(digest(hash), "Invalid image reference");
    let reader = image::ImageReader::open(root.join(hash))?.with_guessed_format()?;
    let decoded = reader.decode()?.into_rgba8();
    let (width, height) = decoded.dimensions();
    let mut pixels = decoded.into_raw();
    premultiply(&mut pixels);
    let size = ash_canvas_render::IntSize::from_wh(width, height).context("Invalid image size")?;
    Pixmap::from_vec(pixels, size).context("Invalid image pixels")
}

impl Film {
    fn timeline(&self) -> Result<Vec<[f64; 4]>> {
        let mut rows = Vec::new();
        for shot in &self.scenes {
            let timing = &shot.timing;
            let start = timing.source_start.unwrap_or_default();
            let length = timing.source_duration.unwrap_or(timing.duration);
            ensure!(start >= 0. && length > 0., "Invalid Motion source interval");
            rows.push([0., timing.duration, start, length]);
        }
        cuts(&mut rows)?;
        ensure!(
            rows.last()
                .is_some_and(|row| row[0] == self.settings.duration),
            "Invalid film length"
        );
        ensure!(
            self.source_time.is_none_or(|time| time >= 0.
                && rows.len() == 1
                && self.settings.format == Format::Png),
            "Invalid still time"
        );
        Ok(rows)
    }

    fn audio<'a>(&'a self, rows: &[[f64; 4]]) -> Vec<Clip<'a>> {
        self.scenes
            .iter()
            .zip(rows)
            .flat_map(|(shot, &[end, length, source, span])| {
                shot.videos.iter().map(move |video| Clip {
                    video,
                    start: end - length,
                    source,
                    length,
                    speed: span / length,
                })
            })
            .collect()
    }
}

pub(super) async fn run(directory: Arc<TempDir>, progress: Arc<AtomicU32>) -> Result<()> {
    let root = directory.path();
    let mut film: Film = serde_json::from_reader(BufReader::new(File::open(root.join("scene"))?))
        .context("Invalid Motion scene")?;
    let rows = film.timeline()?;
    let plan = motion::plan(film.settings).context("Invalid Motion render settings")?;
    let mut target = surface(plan.width, plan.height)?;
    let mut encoder = if plan.format == Format::Png {
        None
    } else {
        Some(Encoder::start(root, plan, &film.audio(&rows)).await?)
    };
    let sources: HashMap<_, _> = film
        .images
        .into_iter()
        .map(|image| (image.id, image.sha256))
        .collect();
    let mut images = HashMap::new();
    let mut current = None;
    let mut decoders = Vec::new();
    let mut videos = HashMap::new();
    let fps = f64::from(plan.frame_rate);
    for i in 0..plan.frames {
        let [shot, _, time] =
            position(&rows, f64::from(i) * 1000. / fps, fps).context("Missing scene")?;
        let index = shot as usize;
        let time = film.source_time.unwrap_or(time);
        if let Some(frame) = film.scenes[index].frame.take() {
            let shot = &film.scenes[index];
            let scene = Scene::new(
                frame,
                film.settings.width as f32,
                film.settings.height as f32,
                shot.timing.caption.as_deref(),
            )?;
            decoders.clear();
            videos.clear();
            let mut stills = HashSet::new();
            scene.visit_images(|id, version| {
                if !shot.videos.iter().any(|clip| clip.shape_id == id) {
                    stills.insert(version.to_owned());
                }
            });
            images.retain(|version, _| stills.contains(version));
            for version in stills {
                if !images.contains_key(&version) {
                    let hash = sources.get(&version).context("Unknown image version")?;
                    images.insert(version, load_image(root, hash)?);
                }
            }
            current = Some(scene);
            let speed = rows[index][3] / rows[index][1];
            for video in &shot.videos {
                let (w, h) = (video.width, video.height);
                let scale = (f64::from(plan.width.max(plan.height)) / f64::from(w.max(h))).min(1.);
                let w = (f64::from(w) * scale).round() as u32;
                let h = (f64::from(h) * scale).round() as u32;
                let mut pixels = surface(w.max(1), h.max(1))?;
                let decoder = Decoder::start(root, video, time, fps / speed, &mut pixels).await?;
                videos.insert(video.shape_id.clone(), pixels);
                decoders.push((video.shape_id.clone(), decoder));
            }
        } else {
            for (id, decoder) in &mut decoders {
                decoder
                    .next(videos.get_mut(id).context("Missing video layer")?)
                    .await?;
            }
        }
        let background = encoder
            .as_ref()
            .map(|_| film.background.as_deref().unwrap_or("#ffffff"));
        current.as_ref().context("Missing frame")?.render(
            &mut target,
            &Frame {
                time,
                images: &images,
                videos: &videos,
            },
            background,
        )?;
        if let Some(writer) = &mut encoder {
            writer.write(&target).await?;
        } else {
            target.save_png(root.join("output"))?;
        }
        progress.store(
            ((u64::from(i) + 1) * 9900 / u64::from(plan.frames)) as u32,
            Ordering::Relaxed,
        );
        tokio::task::yield_now().await;
    }
    if let Some(writer) = encoder {
        writer.finish().await?;
    }
    Ok(())
}
