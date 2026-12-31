//! Native drawing for canvas snapshots. The caller supplies decoded images and
//! a source clock. The canvas has no file, codec or export job dependencies.
mod artwork;
#[cfg(test)]
mod tests;
mod text;

use std::collections::HashMap;

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use resvg::tiny_skia::BlendMode;
use resvg::tiny_skia::FillRule;
use resvg::tiny_skia::FilterQuality;
use resvg::tiny_skia::IntRect;
pub use resvg::tiny_skia::IntSize;
use resvg::tiny_skia::Mask;
use resvg::tiny_skia::PathBuilder;
pub use resvg::tiny_skia::Pixmap;
use resvg::tiny_skia::PixmapPaint;
use resvg::tiny_skia::Rect;
use resvg::tiny_skia::Transform;
use resvg::usvg;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    id: String,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    rotation: f32,
    opacity: Option<f32>,
    visible: Option<bool>,
    motion: Option<Motion>,
    blend_mode: Option<String>,
    #[serde(flatten)]
    kind: Kind,
    #[serde(flatten)]
    style: serde_json::Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Kind {
    Rectangle,
    Ellipse,
    Path {
        paths: Vec<artwork::Path>,
    },
    Text {
        text: String,
        font_size: f32,
        #[serde(default)]
        text_runs: Vec<text::Run>,
    },
    Frame {
        children: Vec<Shape>,
        clip: bool,
    },
    Group {
        children: Vec<Shape>,
        content_width: f32,
        content_height: f32,
    },
    Image {
        asset_version_id: String,
        crop: Crop,
    },
}

#[derive(Deserialize)]
struct Crop {
    x: f32,
    y: f32,
    width: f32,
    height: f32,
}

#[derive(Deserialize)]
struct Motion {
    duration: f64,
    #[serde(rename = "loop")]
    repeat: bool,
    keyframes: Vec<Keyframe>,
}

#[derive(Deserialize)]
struct Keyframe {
    offset: f64,
    x: f64,
    y: f64,
    rotation: f64,
    opacity: f64,
}

struct Track {
    duration: f64,
    repeat: bool,
    keys: Vec<[f64; 5]>,
}

struct Layer {
    pose: [f32; 4],
    width: f32,
    height: f32,
    track: Option<Track>,
    blend: BlendMode,
    clip: bool,
    scale: (f32, f32),
    art: Option<usvg::Tree>,
    image: Option<(String, String, Crop)>,
    children: Vec<Layer>,
}

fn positive(x: f32) -> bool {
    x.is_finite() && x > 0.
}

impl Layer {
    fn compile(shape: Shape, options: &usvg::Options<'_>) -> Result<Self> {
        let w = shape.width;
        let h = shape.height;
        ensure!(positive(w) && positive(h), "Invalid canvas bounds");
        let art = artwork::compile(&shape, options)?;
        let mut node = Self {
            pose: [
                shape.x,
                shape.y,
                shape.rotation,
                shape.opacity.unwrap_or(1.),
            ],
            width: w,
            height: h,
            track: None,
            clip: false,
            scale: (1., 1.),
            blend: artwork::blend(shape.blend_mode.as_deref()),
            art,
            image: None,
            children: Vec::new(),
        };
        if let Some(motion) = shape.motion {
            let keys: Vec<_> = motion
                .keyframes
                .into_iter()
                .map(|k| [k.offset, k.x, k.y, k.rotation, k.opacity])
                .collect();
            ensure!(
                keys.first().is_some_and(|k| k[0] == 0.)
                    && keys.last().is_some_and(|k| k[0] == 1.)
                    && keys.windows(2).all(|k| k[0][0] < k[1][0]),
                "Invalid canvas keyframes"
            );
            node.track = Some(Track {
                duration: motion.duration,
                repeat: motion.repeat,
                keys,
            });
        }
        let children = match shape.kind {
            Kind::Frame { children, clip } => {
                node.clip = clip;
                children
            }
            Kind::Group {
                children,
                content_width,
                content_height,
            } => {
                ensure!(
                    positive(content_width) && positive(content_height),
                    "Invalid canvas group"
                );
                node.scale = (w / content_width, h / content_height);
                children
            }
            Kind::Image {
                asset_version_id,
                crop,
            } => {
                ensure!(
                    positive(crop.width) && positive(crop.height),
                    "Invalid canvas crop"
                );
                node.image = Some((shape.id, asset_version_id, crop));
                node.clip = true;
                Vec::new()
            }
            _ => {
                node.clip = shape.style.get("textTruncate") == Some(&Value::Bool(true));
                Vec::new()
            }
        };
        node.children = children
            .into_iter()
            .filter(|s| s.visible != Some(false))
            .map(|s| Self::compile(s, options))
            .collect::<Result<_>>()?;
        Ok(node)
    }

    fn draw(&self, target: &mut Pixmap, parent: Transform, frame: &Frame<'_>) -> Result<()> {
        let [x, y, rotation, opacity] = if let Some(track) = &self.track {
            let [_, x, y, r, a] =
                ash_canvas::motion::sample(&track.keys, frame.time, track.duration, track.repeat)?;
            [x as f32, y as f32, r as f32, a as f32]
        } else {
            self.pose
        };
        if opacity <= 0. {
            return Ok(());
        }
        let transform =
            parent
                .pre_translate(x, y)
                .pre_rotate_at(rotation, self.width / 2., self.height / 2.);
        let mask = if self.clip {
            let rect = Rect::from_xywh(0., 0., self.width, self.height).context("Invalid clip")?;
            let mut mask = Mask::new(target.width(), target.height()).context("Invalid mask")?;
            mask.fill_path(
                &PathBuilder::from_rect(rect),
                FillRule::Winding,
                true,
                transform,
            );
            Some(mask)
        } else {
            None
        };
        let paint = PixmapPaint {
            opacity: opacity.min(1.),
            blend_mode: self.blend,
            quality: FilterQuality::Bilinear,
        };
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
            target.draw_pixmap(
                0,
                0,
                image.as_ref(),
                &paint,
                transform.pre_translate(left, top).pre_scale(zoom, zoom),
                mask.as_ref(),
            );
        } else if opacity >= 1. && self.blend == BlendMode::SourceOver && mask.is_none() {
            self.paint(target, transform, frame)?;
        } else if mask.is_none()
            && self.children.is_empty()
            && let Some(art) = &self.art
        {
            // A fading label should allocate only its visible pixels, not a film-sized surface.
            let viewport = IntRect::from_xywh(0, 0, target.width(), target.height())
                .context("Invalid viewport")?;
            if let Some(bounds) = art
                .root()
                .abs_layer_bounding_box()
                .to_rect()
                .transform(transform)
                .and_then(|r| r.round_out())
                .and_then(|r| r.intersect(&viewport))
            {
                let mut layer =
                    Pixmap::new(bounds.width(), bounds.height()).context("Invalid layer size")?;
                let (x, y) = (bounds.x(), bounds.y());
                self.paint(
                    &mut layer,
                    transform.post_translate(-x as f32, -y as f32),
                    frame,
                )?;
                target.draw_pixmap(x, y, layer.as_ref(), &paint, Transform::identity(), None);
            }
        } else {
            // Apply group opacity and clipping once, after compositing its children.
            let mut layer =
                Pixmap::new(target.width(), target.height()).context("Invalid canvas size")?;
            self.paint(&mut layer, transform, frame)?;
            target.draw_pixmap(
                0,
                0,
                layer.as_ref(),
                &paint,
                Transform::identity(),
                mask.as_ref(),
            );
        }
        Ok(())
    }

    fn paint(&self, target: &mut Pixmap, transform: Transform, frame: &Frame<'_>) -> Result<()> {
        if let Some(art) = &self.art {
            resvg::render(art, transform, &mut target.as_mut());
        }
        let nested = transform.pre_scale(self.scale.0, self.scale.1);
        for child in &self.children {
            child.draw(target, nested, frame)?;
        }
        Ok(())
    }
}

/// One immutable scene with reusable vector geometry and shaped text.
pub struct Scene {
    root: Layer,
    letterbox: Option<String>,
    caption: Option<usvg::Tree>,
    width: f32,
    height: f32,
}

/// Images are keyed by asset version. A decoded video frame replaces only its layer.
pub struct Frame<'a> {
    pub time: f64,
    pub images: &'a HashMap<String, Pixmap>,
    pub videos: &'a HashMap<String, Pixmap>,
}

impl Scene {
    pub fn new(mut shape: Shape, width: f32, height: f32, caption: Option<&str>) -> Result<Self> {
        ensure!(
            positive(width) && positive(height),
            "Invalid scene dimensions"
        );
        let letterbox = if shape.width * height != shape.height * width {
            shape
                .style
                .get("fill")
                .and_then(Value::as_str)
                .map(str::to_owned)
        } else {
            None
        };
        if let Some(motion) = &mut shape.motion {
            for pose in &mut motion.keyframes {
                pose.x -= f64::from(shape.x);
                pose.y -= f64::from(shape.y);
            }
        }
        shape.x = 0.;
        shape.y = 0.;
        let options = artwork::options();
        let mut root = Layer::compile(shape, &options)?;
        // The target itself clips an untransformed, full-bleed frame.
        root.clip = root.track.is_some()
            || root.pose[2] != 0.
            || root.width * height != root.height * width
            || root.image.is_some();
        let caption = caption
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|text| artwork::caption(text, width, height, &options))
            .transpose()?;
        Ok(Self {
            root,
            letterbox,
            caption,
            width,
            height,
        })
    }

    /// Visit the image layers needed by this scene. The caller can supply a
    /// decoded frame by layer ID or load the still identified by its version.
    pub fn visit_images(&self, mut visit: impl FnMut(&str, &str)) {
        fn walk(layer: &Layer, visit: &mut impl FnMut(&str, &str)) {
            if let Some((id, version, _)) = &layer.image {
                visit(id, version);
            }
            for child in &layer.children {
                walk(child, visit);
            }
        }
        walk(&self.root, &mut visit);
    }

    pub fn render(
        &self,
        target: &mut Pixmap,
        frame: &Frame<'_>,
        background: Option<&str>,
    ) -> Result<()> {
        let output = Transform::from_scale(
            target.width() as f32 / self.width,
            target.height() as f32 / self.height,
        );
        let fit = (self.width / self.root.width).min(self.height / self.root.height);
        let left = (self.width - fit * self.root.width) / 2.;
        let top = (self.height - fit * self.root.height) / 2.;
        target.fill(artwork::background(
            self.letterbox.as_deref().or(background),
        )?);
        self.root.draw(
            target,
            output.pre_translate(left, top).pre_scale(fit, fit),
            frame,
        )?;
        if let Some(caption) = &self.caption {
            resvg::render(caption, output, &mut target.as_mut());
        }
        Ok(())
    }
}
