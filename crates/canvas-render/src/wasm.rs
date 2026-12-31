//! Browser binding. The host decodes media and presents the changed pixels.
use std::collections::HashMap;

use wasm_bindgen::prelude::*;

use crate::Frame;
use crate::IntSize;
use crate::Pixmap;
use crate::Renderer;
use crate::Scene;

#[wasm_bindgen]
pub struct CanvasRenderer {
    renderer: Renderer,
    images: HashMap<String, Pixmap>,
    videos: HashMap<String, Pixmap>,
    rgba: Vec<u8>,
}

#[wasm_bindgen]
impl CanvasRenderer {
    #[wasm_bindgen(constructor)]
    pub fn new(
        snapshot: &str,
        width: f32,
        height: f32,
        pixel_width: u32,
        pixel_height: u32,
        caption: Option<String>,
    ) -> Result<Self, JsError> {
        let shape = serde_json::from_str(snapshot)?;
        let scene = Scene::new(shape, width, height, caption.as_deref()).map_err(js_error)?;
        Ok(Self {
            renderer: Renderer::new(scene, pixel_width, pixel_height).map_err(js_error)?,
            images: HashMap::new(),
            videos: HashMap::new(),
            rgba: Vec::new(),
        })
    }

    #[wasm_bindgen(js_name = setImage)]
    pub fn set_image(
        &mut self,
        version: String,
        width: u32,
        height: u32,
        data: Vec<u8>,
    ) -> Result<(), JsError> {
        self.images.insert(version, decode(width, height, data)?);
        Ok(())
    }

    #[wasm_bindgen(js_name = setVideo)]
    pub fn set_video(
        &mut self,
        layer: String,
        width: u32,
        height: u32,
        data: Vec<u8>,
    ) -> Result<(), JsError> {
        self.videos.insert(layer, decode(width, height, data)?);
        Ok(())
    }

    /// The packed RGBA view is valid until the next call into WASM.
    /// Return [address, left, top, width, height] or nothing for an unchanged frame.
    pub fn render(
        &mut self,
        time: f64,
        background: Option<String>,
    ) -> Result<Option<Vec<u32>>, JsError> {
        let frame = Frame {
            time,
            images: &self.images,
            videos: &self.videos,
        };
        let Some(area) = self
            .renderer
            .render(&frame, background.as_deref())
            .map_err(js_error)?
        else {
            return Ok(None);
        };
        let target = self.renderer.target();
        let width = area.width() as usize;
        self.rgba.clear();
        self.rgba.reserve(width * area.height() as usize * 4);
        for y in area.top()..area.bottom() {
            let offset = y as usize * target.width() as usize + area.left() as usize;
            let row = &target.data()[offset * 4..(offset + width) * 4];
            self.rgba.extend_from_slice(row);
        }
        for pixel in self.rgba.chunks_exact_mut(4) {
            let alpha = u32::from(pixel[3]);
            if alpha != 255 && alpha != 0 {
                for channel in &mut pixel[..3] {
                    *channel = ((u32::from(*channel) * 255 + alpha / 2) / alpha) as u8;
                }
            }
        }
        Ok(Some(vec![
            self.rgba.as_ptr() as u32,
            area.x() as u32,
            area.y() as u32,
            area.width(),
            area.height(),
        ]))
    }
}

fn decode(width: u32, height: u32, mut data: Vec<u8>) -> Result<Pixmap, JsError> {
    crate::premultiply(&mut data);
    IntSize::from_wh(width, height)
        .and_then(|size| Pixmap::from_vec(data, size))
        .ok_or_else(|| JsError::new("Invalid canvas media"))
}

fn js_error(error: anyhow::Error) -> JsError {
    JsError::new(&error.to_string())
}
