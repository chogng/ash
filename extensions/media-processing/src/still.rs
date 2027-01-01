//! Isolated v1 still jobs receive only a resolved drawing or a video digest.
//! A job has no access to the working copy, filename or destination.
use crate::ffmpeg::Decoder;
use crate::native::digest;
use crate::render::Video;
use anyhow::{Context, Result, ensure};
use ash_canvas_render::{Pixmap, Scene, Shape, still};
use serde::Deserialize;
use std::collections::HashMap;
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufReader, BufWriter, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use tempfile::TempDir;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    version: u32,
    width: u32,
    height: u32,
    source: Input,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Input {
    Drawing {
        root: Box<Shape>,
        background: Option<String>,
        format: Format,
        view_width: f32,
        view_height: f32,
        images: Vec<Image>,
    },
    VideoPoster {
        sha256: String,
        media_type: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format {
    Png,
    Jpeg,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Image {
    id: String,
    sha256: String,
}

fn encode(directory: &TempDir, pixmap: Pixmap, format: Format) -> Result<()> {
    let mut output = BufWriter::new(File::create_new(directory.path().join("output"))?);
    match format {
        Format::Png => still::write_png(pixmap, &mut output)?,
        Format::Jpeg => {
            // The JPEG page contract composites transparent pixels over white.
            let mut rgb = Vec::with_capacity(pixmap.data().len() / 4 * 3);
            for px in pixmap.data().chunks_exact(4) {
                for &value in &px[..3] {
                    rgb.push(value.saturating_add(255 - px[3]));
                }
            }
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, 92).encode(
                &rgb,
                pixmap.width(),
                pixmap.height(),
                image::ExtendedColorType::Rgb8,
            )?;
        }
    }
    output.flush()?;
    Ok(())
}

pub(super) async fn run(directory: Arc<TempDir>, progress: Arc<AtomicU32>) -> Result<()> {
    let root = directory.path();
    let manifest: Manifest =
        serde_json::from_reader(BufReader::new(File::open(root.join("scene"))?))
            .context("Invalid still request")?;
    let Manifest {
        version,
        width,
        height,
        source,
    } = manifest;
    ensure!(version == 1, "Unknown still request version");
    still::validate_size(width, height)?;
    progress.store(500, Ordering::Relaxed);
    match source {
        Input::VideoPoster { sha256, media_type } => {
            ensure!(width.max(height) <= 1920, "Invalid video poster size");
            let source = Video {
                shape_id: String::new(),
                sha256,
                media_type,
                width,
                height,
            };
            let mut frame = Pixmap::new(width, height).context("Invalid poster dimensions")?;
            let decoder = Decoder::start(root, &source, 0., 30., &mut frame).await?;
            drop(decoder);
            progress.store(8000, Ordering::Relaxed);
            encode(&directory, frame, Format::Png)
        }
        Input::Drawing {
            root: shape,
            background,
            format,
            view_width,
            view_height,
            images,
        } => {
            let scene = Scene::new(*shape, view_width, view_height, None)?;
            let mut required = HashSet::new();
            scene.visit_images(|_, id| {
                required.insert(id.to_owned());
            });
            ensure!(required.len() == images.len(), "Missing or unused image");
            let mut decoded = HashMap::new();
            let mut pixels = 0;
            for image in images {
                ensure!(
                    digest(&image.sha256) && required.remove(&image.id),
                    "Invalid image reference"
                );
                let path = root.join(image.sha256);
                let value =
                    tokio::task::spawn_blocking(move || still::decode(&std::fs::read(path)?))
                        .await??;
                pixels += value.data().len();
                ensure!(pixels <= 512 * 1024 * 1024, "Decoded image budget exceeded");
                decoded.insert(image.id, value);
            }
            progress.store(3500, Ordering::Relaxed);
            tokio::task::spawn_blocking(move || {
                let pixels = still::draw(scene, width, height, &decoded, background.as_deref())?;
                progress.store(8000, Ordering::Relaxed);
                encode(&directory, pixels, format)
            })
            .await?
        }
    }
}
