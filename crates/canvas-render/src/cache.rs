//! Buffers belong to a single output size and are released with its renderer.
use anyhow::Context;
use anyhow::Result;
use resvg::tiny_skia::Mask;

use crate::IntRect;
use crate::IntSize;
use crate::Pixmap;

/// Nested isolation needs one independent buffer per active depth. Keep only
/// the largest free buffer so a deep group cannot pin a stack of surfaces.
#[derive(Default)]
pub(super) struct Scratch {
    pixels: Vec<u8>,
    mask: Vec<u8>,
}

impl Scratch {
    pub(super) fn take(&mut self, size: IntSize) -> Result<Pixmap> {
        let mut pixels = std::mem::take(&mut self.pixels);
        pixels.resize(size.width() as usize * size.height() as usize * 4, 0);
        Pixmap::from_vec(pixels, size).context("Invalid compositing bounds")
    }

    pub(super) fn recycle(&mut self, layer: Pixmap) {
        let mut pixels = layer.take();
        if pixels.capacity() > self.pixels.capacity() {
            pixels.clear();
            self.pixels = pixels;
        }
    }

    pub(super) fn mask(&mut self, size: IntSize) -> Result<Mask> {
        let mut bytes = std::mem::take(&mut self.mask);
        bytes.clear();
        bytes.resize(size.width() as usize * size.height() as usize, 0);
        Mask::from_vec(bytes, size).context("Invalid clip mask")
    }

    pub(super) fn recycle_mask(&mut self, mask: Mask) {
        self.mask = mask.take();
    }
}

/// Restore exactly the pixels covered by the previous foreground. All
/// coordinates refer to the same device surface.
pub(super) fn restore(source: &Pixmap, target: &mut Pixmap, rect: IntRect) {
    let stride = target.width() as usize * 4;
    let len = rect.width() as usize * 4;
    for y in rect.top()..rect.bottom() {
        let offset = y as usize * stride + rect.left() as usize * 4;
        target.data_mut()[offset..offset + len]
            .copy_from_slice(&source.data()[offset..offset + len]);
    }
}
