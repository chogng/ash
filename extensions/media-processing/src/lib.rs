//! Native Motion export and browser render planning.
#[cfg(not(target_arch = "wasm32"))]
mod ffmpeg;
mod motion;
#[cfg(any(test, target_arch = "wasm32"))]
mod mp4;
#[cfg(not(target_arch = "wasm32"))]
mod render;
#[cfg(not(target_arch = "wasm32"))]
mod still;

#[cfg(not(target_arch = "wasm32"))]
mod native;
#[cfg(not(target_arch = "wasm32"))]
pub use native::MediaProcessing;

/// Standalone browsers have no extension host. Reuse the same stateless layout.
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
#[wasm_bindgen::prelude::wasm_bindgen(js_name = mp4Layout)]
pub fn mp4_layout(request: &str) -> Result<String, String> {
    let metadata = serde_json::from_str(request).map_err(|e| e.to_string())?;
    let result = mp4::layout(metadata).ok_or("Invalid AVC or AAC track metadata")?;
    serde_json::to_string(&result).map_err(|e| e.to_string())
}

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
#[wasm_bindgen::prelude::wasm_bindgen(js_name = motionPlan)]
pub fn motion_plan(request: &str) -> Result<String, String> {
    let settings = serde_json::from_str(request).map_err(|e| e.to_string())?;
    let result = motion::plan(settings).ok_or("Invalid motion render settings")?;
    serde_json::to_string(&result).map_err(|e| e.to_string())
}
