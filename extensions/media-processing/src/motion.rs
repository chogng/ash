//! The extension selects the render grid and sampling clock for every output.
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Format {
    Mp4,
    Gif,
    Png,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub(super) format: Format,
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) duration: f64,
    pub(super) sound: bool,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plan {
    pub(super) format: Format,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) frame_rate: u32,
    pub(super) frames: u32,
    pub(super) sound: bool,
}

pub(super) fn plan(request: Request) -> Option<Plan> {
    let Request {
        format,
        width,
        height,
        duration,
        sound,
    } = request;
    if ![width, height, duration]
        .iter()
        .all(|v| v.is_finite() && *v > 0.0)
        || sound && format != Format::Mp4
    {
        return None;
    }
    let (edge, pixels, frame_rate) = match format {
        Format::Mp4 => (1920., 1920. * 1080., 30),
        Format::Gif => (512., 512. * 512., 12),
        Format::Png => (4096., 4096. * 4096., 1),
    };
    let scale = 1.0_f64
        .min(edge / width.max(height))
        .min((pixels / (width * height)).sqrt());
    let dimension = |value: f64| match format {
        // AVC 4:2:0 requires an even luma grid.
        Format::Mp4 => 2 * ((value * scale / 2.).floor() as u32).max(1),
        Format::Gif | Format::Png => ((value * scale).round() as u32).max(1),
    };
    let frames = if format == Format::Png {
        1.
    } else {
        (duration * f64::from(frame_rate) / 1000.).ceil()
    };
    if frames < 1. || frames > f64::from(u32::MAX) {
        return None;
    }
    Some(Plan {
        format,
        width: dimension(width),
        height: dimension(height),
        frame_rate,
        frames: frames as u32,
        sound,
    })
}
