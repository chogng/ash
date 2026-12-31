//! Shared native and WebAssembly rasterization of resolved canvas snapshots.
mod artwork;
mod cache;
mod effects;
mod fonts;
mod paint;
mod renderer;
mod scene;
#[cfg(test)]
mod tests;
mod text;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

pub use renderer::Frame;
pub use renderer::Renderer;
pub use resvg::tiny_skia::IntRect;
pub use resvg::tiny_skia::IntSize;
pub use resvg::tiny_skia::Pixmap;
pub use scene::Scene;
pub use scene::Shape;

/// tiny-skia composites premultiplied pixels. Decoders supply straight RGBA.
pub fn premultiply(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = u16::from(pixel[3]);
        if alpha != 255 {
            for channel in &mut pixel[..3] {
                *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
    }
}
