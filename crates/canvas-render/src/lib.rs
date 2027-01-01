//! Shared native and WebAssembly rasterization of resolved canvas snapshots.
mod artwork;
mod blur;
mod cache;
mod effects;
mod fonts;
pub mod outline;
mod paint;
mod renderer;
mod scene;
#[cfg(not(target_arch = "wasm32"))]
pub mod still;
#[cfg(test)]
mod tests;
mod text;
pub mod vector;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

pub use renderer::Frame;
pub use renderer::Renderer;
pub use renderer::editor::Editor;
pub use renderer::editor::Update;
pub use resvg::tiny_skia::IntRect;
pub use resvg::tiny_skia::IntSize;
pub use resvg::tiny_skia::Pixmap;
pub use scene::Scene;
pub use scene::Shape;
pub use text::TextLayout;
pub use text::TextLine;
pub use text::measure_text;

/// tiny-skia composites premultiplied pixels. Decoders supply straight RGBA.
pub fn premultiply(pixels: &mut [u8]) {
    for pixel in pixels.as_chunks_mut::<4>().0 {
        let alpha = u16::from(pixel[3]);
        if alpha != 255 {
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
    }
}
