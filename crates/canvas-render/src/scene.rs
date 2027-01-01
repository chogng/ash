//! Project a resolved snapshot into local artwork and validated motion tracks.
use anyhow::Result;
use anyhow::ensure;
use resvg::tiny_skia::Rect;
use resvg::tiny_skia::Transform;
use resvg::usvg;
use serde::Deserialize;
use serde_json::Value;

use crate::artwork;
use crate::effects::Effects;
use crate::paint::Blend;
use crate::text;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    id: String,
    x: f32,
    y: f32,
    pub(super) width: f32,
    pub(super) height: f32,
    rotation: f32,
    pub(super) opacity: Option<f32>,
    visible: Option<bool>,
    pub(super) motion: Option<Motion>,
    blend_mode: Option<String>,
    #[serde(flatten)]
    pub(super) kind: Kind,
    #[serde(flatten)]
    pub(super) style: serde_json::Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Kind {
    Rectangle,
    Ellipse,
    Path {
        #[serde(deserialize_with = "crate::vector::read")]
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
pub(super) struct Crop {
    pub(super) x: f32,
    pub(super) y: f32,
    pub(super) width: f32,
    pub(super) height: f32,
}

#[derive(Deserialize)]
pub(super) struct Motion {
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

pub(super) struct Track {
    pub(super) duration: f64,
    pub(super) repeat: bool,
    pub(super) keys: Vec<[f64; 5]>,
}

#[derive(Default)]
pub(super) struct Sample {
    pub(super) transform: Transform,
    pub(super) opacity: f32,
    pub(super) bounds: Option<Rect>,
}

pub(super) struct Layer {
    pub(super) pose: [f32; 4],
    pub(super) width: f32,
    pub(super) height: f32,
    pub(super) track: Option<Track>,
    pub(super) blend: Blend,
    pub(super) isolated: bool,
    pub(super) reads_backdrop: bool,
    pub(super) effects: Option<Box<Effects>>,
    pub(super) clip: bool,
    pub(super) scale: (f32, f32),
    pub(super) art: Option<Box<artwork::Artwork>>,
    pub(super) image: Option<(String, String, Crop)>,
    pub(super) children: Vec<Layer>,
    pub(super) sampled: Sample,
}

fn positive(x: f32) -> bool {
    x.is_finite() && x > 0.
}

impl Layer {
    pub(super) fn compile(mut shape: Shape, options: &usvg::Options<'_>) -> Result<Self> {
        let w = shape.width;
        let h = shape.height;
        ensure!(positive(w) && positive(h), "Invalid canvas bounds");
        let effects = Effects::compile(&shape)?;
        let art = artwork::compile(&mut shape, options, effects.as_deref())?.map(Box::new);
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
            reads_backdrop: false,
            isolated: shape
                .blend_mode
                .as_ref()
                .is_some_and(|mode| mode != "pass-through"),
            effects,
            blend: crate::paint::blend(shape.blend_mode.as_deref()),
            art,
            image: None,
            children: Vec::new(),
            sampled: Sample::default(),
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
            Kind::Rectangle | Kind::Ellipse | Kind::Path { .. } | Kind::Text { .. } => {
                node.clip = shape.style.get("textTruncate") == Some(&Value::Bool(true));
                Vec::new()
            }
        };
        node.children = children
            .into_iter()
            .filter(|s| s.visible != Some(false))
            .map(|s| Self::compile(s, options))
            .collect::<Result<_>>()?;
        node.update_backdrop();
        Ok(node)
    }

    pub(super) fn update_backdrop(&mut self) {
        self.reads_backdrop = self
            .effects
            .as_ref()
            .is_some_and(|e| e.background.is_some())
            || self.children.iter().any(|child| child.reads_backdrop);
    }
}

/// One immutable scene with reusable vector geometry and shaped text.
pub struct Scene {
    pub(super) root: Layer,
    pub(super) letterbox: Option<String>,
    pub(super) caption: Option<usvg::Tree>,
    pub(super) width: f32,
    pub(super) height: f32,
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
}
