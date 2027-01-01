//! Match canvasRenderBounds for the static authored pose. Track the frame,
//! stroke and filter padding separately until the root viewport is known.
use ash_canvas::scene::Frame;
use ash_canvas::scene::rotate;
use ash_canvas_render::{Shape, measure_text, vector};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Error, Result, num};

pub(super) struct Extent {
    pub frame: Frame,
    stroke: f64,
    effect: f64,
    padding: f64,
}

fn supported_spread(layer: &Value) -> bool {
    let opaque = |color: &Value, opacity: f64| {
        let alpha = color
            .as_str()
            .and_then(|c| c.get(7..9))
            .and_then(|a| u8::from_str_radix(a, 16).ok())
            .unwrap_or(255);
        f64::from(alpha) * opacity >= 2.55
    };
    match layer["kind"].as_str() {
        Some("rectangle" | "ellipse") => true,
        Some("frame") if layer["clip"] == true => {
            let Some(fills) = layer["fills"].as_array() else {
                return opaque(&layer["fill"], 1.);
            };
            fills.iter().any(|paint| {
                let opacity = paint["opacity"].as_f64().unwrap_or(1.);
                paint["visible"] != false
                    && if paint["type"] == "solid" {
                        opaque(&paint["color"], opacity)
                    } else {
                        paint["stops"]
                            .as_array()
                            .is_some_and(|stops| stops.iter().any(|s| opaque(&s["color"], opacity)))
                    }
            })
        }
        _ => false,
    }
}

fn effects(layer: &mut Value) -> f64 {
    if layer.get("effects").is_none() {
        return 0.;
    }
    let spread = supported_spread(layer);
    let effects = &mut layer["effects"];
    if effects.is_object() {
        // Legacy single shadows predate the effect stack.
        effects["type"] = json!("drop-shadow");
        effects["showBehind"] = json!(true);
        *effects = Value::Array(vec![effects.take()]);
    }
    let Some(stack) = effects.as_array_mut() else {
        return 0.;
    };
    stack.retain(|effect| effect["visible"] != false);
    let mut shadow = 0_f64;
    let mut blur = 0_f64;
    for e in stack {
        if !spread && e.get("spread").is_some() {
            e["spread"] = json!(0);
        }
        let value = |key: &str| e[key].as_f64().unwrap_or_default();
        match e["type"].as_str() {
            Some("drop-shadow") => {
                let offset = value("x").abs().max(value("y").abs());
                shadow = shadow.max(offset + 2. * value("blur") + value("spread").max(0.));
            }
            Some("layer-blur") => {
                blur =
                    value("blur").max(e["progressive"]["startBlur"].as_f64().unwrap_or_default());
            }
            _ => {}
        }
    }
    shadow + 2. * blur
}

impl Extent {
    pub fn layer(layer: &mut Value) -> Result<Self> {
        let frame = Frame::deserialize(&*layer)?;
        let effect = effects(layer);
        Ok(Self {
            frame,
            stroke: 0.,
            effect,
            padding: 0.,
        })
    }

    pub fn path(&mut self, layer: &Value) -> Result<Value> {
        let [x, y, w, h, angle] = self.frame.values();
        let (sin, cos) = angle.to_radians().sin_cos();
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        let paths = vector::paths_with_points(layer, |[px, py]| {
            let u = (px - 0.5) * w;
            let v = (py - 0.5) * h;
            let point = [
                x + w / 2. + u * cos - v * sin,
                y + h / 2. + u * sin + v * cos,
            ];
            for i in 0..2 {
                min[i] = min[i].min(point[i]);
                max[i] = max[i].max(point[i]);
            }
        })
        .map_err(|_| Error::Render)?;
        if min[0].is_finite() {
            let bounds = Frame::from([
                min[0],
                min[1],
                (max[0] - min[0]).max(1.),
                (max[1] - min[1]).max(1.),
                0.,
            ]);
            self.frame = Frame::union([self.frame, bounds]);
        }
        let miter = layer["strokeJoin"].as_str().unwrap_or("miter") == "miter";
        self.stroke = num(&layer["strokeWidth"])? * if miter { 4. } else { 1. };
        Ok(paths)
    }

    pub fn text(&mut self, layer: &Value) -> Result<()> {
        if layer["textTruncate"] == true {
            return Ok(());
        }
        let size = measure_text(&Shape::deserialize(layer)?).map_err(|_| Error::Render)?;
        let [x, y, w, h, angle] = self.frame.values();
        let height = f64::from(size.height);
        let offset = match layer["textVerticalAlign"].as_str() {
            Some("center") => (h - height) / 2.,
            Some("bottom") => h - height,
            _ => 0.,
        };
        let [dx, dy] = rotate([0., offset + (height - h) / 2.], angle);
        let ink = Frame::from([
            x + dx,
            y + dy + (h - height) / 2.,
            w.max(f64::from(size.width)),
            height,
            angle,
        ]);
        self.frame = Frame::union([self.frame, ink]);
        Ok(())
    }

    pub fn include(&mut self, layer: &Value, child: Self) -> Result<()> {
        let [_, _, width, height, _] = self.frame.values();
        let (sx, sy) = if layer["kind"] == "group" {
            (
                width / num(&layer["contentWidth"])?,
                height / num(&layer["contentHeight"])?,
            )
        } else {
            (1., 1.)
        };
        self.frame = Frame::union([self.frame, child.frame.placed(self.frame, sx)]);
        self.stroke = child.stroke * sx;
        self.effect += child.effect * sx.max(sy);
        Ok(())
    }

    pub fn union(layers: impl Iterator<Item = (Self, f64)>) -> Self {
        let mut stroke = 0_f64;
        let mut effect = 0_f64;
        let mut padding = 0_f64;
        let frame = Frame::union(layers.map(|(item, angle)| {
            let (sin, cos) = angle.to_radians().sin_cos();
            let bleed = item.effect * (sin.abs() + cos.abs());
            stroke = stroke.max(item.stroke);
            effect = effect.max(bleed);
            padding = padding.max(item.stroke + bleed);
            item.frame
        }));
        Self {
            frame,
            stroke,
            effect,
            padding,
        }
    }

    pub fn viewport(self) -> [f64; 4] {
        let [x, y, w, h, _] = self.frame.values();
        let pad = self.padding;
        [x - pad, y - pad, w + 2. * pad, h + 2. * pad]
    }
}
