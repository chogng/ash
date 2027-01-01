//! Browser binding. The host decodes media and presents the changed pixels.
use std::collections::HashMap;

use wasm_bindgen::prelude::*;

use crate::Editor;
use crate::Frame;
use crate::IntRect;
use crate::IntSize;
use crate::Pixmap;
use crate::Renderer;
use crate::Scene;

/// Retain one copy per source during a conversion. Collections and variable
/// faces share the same buffer. Only editable glyph contours leave this host.
#[wasm_bindgen]
pub struct CanvasOutlineFont(Vec<u8>);

#[wasm_bindgen]
impl CanvasOutlineFont {
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: Vec<u8>) -> Self {
        Self(bytes)
    }

    pub fn faces(&self) -> Result<String, JsError> {
        let faces = crate::outline::faces(&self.0).map_err(js_error)?;
        Ok(serde_json::to_string(&faces)?)
    }

    pub fn covers(&self, index: u32, text: &str) -> bool {
        crate::outline::covers(&self.0, index, text)
    }

    pub fn shape(
        &self,
        index: u32,
        text: &str,
        rtl: bool,
        options: &str,
    ) -> Result<String, JsError> {
        let run = crate::outline::shape(&self.0, index, text, rtl, options).map_err(js_error)?;
        Ok(serde_json::to_string(&run)?)
    }
}

/// Synchronous document measurement once the canvas module is loaded.
#[wasm_bindgen(js_name = measureCanvasText)]
pub fn measure_canvas_text(json: &str) -> Result<String, JsError> {
    let layout = crate::measure_text(&serde_json::from_str(json)?).map_err(js_error)?;
    Ok(serde_json::to_string(&layout)?)
}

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
        Ok(Some(pack(
            &mut self.rgba,
            self.renderer.target(),
            area,
            area,
        )))
    }
}

#[wasm_bindgen]
#[derive(Default)]
pub struct CanvasEditorRenderer {
    editor: Editor,
    images: HashMap<String, Pixmap>,
    rgba: Vec<u8>,
}

#[wasm_bindgen]
impl CanvasEditorRenderer {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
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

    #[wasm_bindgen(js_name = removeImage)]
    pub fn remove_image(&mut self, version: &str) {
        self.images.remove(version);
    }

    pub fn update(&mut self, json: &str) -> Result<Option<Vec<u32>>, JsError> {
        let frame = Frame {
            time: 0.,
            images: &self.images,
            videos: &HashMap::new(),
        };
        let tile = self
            .editor
            .update(serde_json::from_str(json)?, &frame)
            .map_err(js_error)?;
        Ok(pack_tile(&mut self.rgba, tile))
    }

    pub fn place(
        &mut self,
        slots: &[u32],
        x: f32,
        y: f32,
        rotation: f32,
    ) -> Result<Option<Vec<u32>>, JsError> {
        let frame = Frame {
            time: 0.,
            images: &self.images,
            videos: &HashMap::new(),
        };
        let tile = self
            .editor
            .place(slots, [x, y, rotation], &frame)
            .map_err(js_error)?;
        Ok(pack_tile(&mut self.rgba, tile))
    }
}

fn pack_tile(rgba: &mut Vec<u8>, tile: Option<(IntRect, &Pixmap)>) -> Option<Vec<u32>> {
    let (area, tile) = tile?;
    Some(pack(rgba, tile, area.size().to_int_rect(0, 0), area))
}

fn pack(rgba: &mut Vec<u8>, target: &Pixmap, source: IntRect, area: IntRect) -> Vec<u32> {
    let width = area.width() as usize;
    rgba.clear();
    rgba.reserve(width * area.height() as usize * 4);
    for y in source.top()..source.bottom() {
        let offset = y as usize * target.width() as usize + source.left() as usize;
        let row = &target.data()[offset * 4..(offset + width) * 4];
        rgba.extend_from_slice(row);
    }
    for pixel in rgba.as_chunks_mut::<4>().0 {
        let alpha = u32::from(pixel[3]);
        if alpha != 255 && alpha != 0 {
            for channel in &mut pixel[..3] {
                *channel = ((u32::from(*channel) * 255 + alpha / 2) / alpha) as u8;
            }
        }
    }
    vec![
        rgba.as_ptr() as u32,
        area.x() as u32,
        area.y() as u32,
        area.width(),
        area.height(),
    ]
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
