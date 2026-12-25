//! Device-independent glyph placement and incremental WebGPU upload planning.
//! Browser font metrics and atlas handles enter in visual order. The GPU sees
//! one tightly packed instance per painted glyph, independent of line length.

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
use wasm_bindgen::prelude::wasm_bindgen;

const MAX_GLYPHS: usize = 1 << 20;
const GLYPH_FIELDS: usize = 5;
const MAX_WRITES: usize = 32;

type Cell = [f32; 4];

/// Last submitted viewport, with a bounded list of dirty cell intervals.
/// A shorter frame simply draws fewer instances. No stale tail is drawn.
#[derive(Default)]
#[cfg_attr(all(target_arch = "wasm32", feature = "wasm"), wasm_bindgen)]
pub struct GlyphFrame {
    cells: Vec<Cell>,
    cursor: usize,
    writes: Vec<[usize; 2]>,
}

#[cfg_attr(all(target_arch = "wasm32", feature = "wasm"), wasm_bindgen)]
impl GlyphFrame {
    #[cfg_attr(
        all(target_arch = "wasm32", feature = "wasm"),
        wasm_bindgen(constructor)
    )]
    pub fn new() -> Self {
        Self::default()
    }

    /// Build a visible row in UTF-16 coordinates. Fixed-width text needs no
    /// metrics. For shaped text, NaN marks a continuation of a grapheme.
    /// One return crosses the Wasm boundary. The first UTF-16 length + 1
    /// entries are caret positions, followed by offsets requiring atlas lookups.
    pub fn layout(
        &mut self,
        text: &str,
        origin: f64,
        advance: f64,
        tab_size: u32,
        widths: &[f64],
    ) -> Vec<f64> {
        let length = if text.is_ascii() {
            text.len()
        } else {
            text.encode_utf16().count()
        };
        let mut positions = Vec::with_capacity(2 * length + 1);
        positions.resize(length + 1, 0.);
        let mut x = origin;
        let mut start = x;
        let mut column = 0;
        let tab = tab_size.max(1) as usize;
        for (i, unit) in text.encode_utf16().enumerate() {
            let width = widths.get(i).copied().unwrap_or(advance);
            if width.is_nan() {
                positions[i] = start;
                column += 1;
                continue;
            }
            start = x;
            positions[i] = x;
            let step = if unit == 9 { tab - column % tab } else { 1 };
            x += width * step as f64;
            column += step;
            if unit != 9 && (unit != 32 || widths.get(i + 1).is_some_and(|w| w.is_nan())) {
                positions.push(i as f64);
            }
        }
        positions[length] = x;
        positions
    }

    pub fn begin(&mut self) {
        self.cursor = 0;
        self.writes.clear();
    }

    /// Advance over an unchanged row at its previous compact offset.
    /// Changes in earlier rows may have shifted it, requiring re-encoding.
    pub fn retain(&mut self, previous_offset: usize, count: usize) -> bool {
        if self.cursor != previous_offset || count > self.cells.len() - self.cursor {
            return false;
        }
        self.cursor += count;
        true
    }

    /// Each glyph is [horizontal origin, ascent, descent, atlas glyph, page].
    /// Keep fractional metrics until snapping to device pixels, including at
    /// negative scroll offsets where JS rounds half pixels towards +infinity.
    pub fn row(&mut self, top: f64, height: f64, glyphs: &[f64]) -> bool {
        if !glyphs.len().is_multiple_of(GLYPH_FIELDS)
            || glyphs.len() / GLYPH_FIELDS > MAX_GLYPHS - self.cursor
            || !top.is_finite()
            || !height.is_finite()
            || height <= 0.0
        {
            return false;
        }
        for glyph in glyphs.chunks_exact(GLYPH_FIELDS) {
            let baseline = top + ((height - glyph[1] - glyph[2]) / 2.0).floor() + glyph[1];
            let cell = [
                glyph[0].floor() as f32,
                (baseline + 0.5).floor() as f32,
                glyph[3] as f32,
                glyph[4] as f32,
            ];
            let index = self.cursor;
            self.cursor += 1;
            if self.cells.get(index) == Some(&cell) {
                continue;
            }
            if index == self.cells.len() {
                self.cells.push(cell);
            } else {
                self.cells[index] = cell;
            }
            // Sending a short unchanged gap costs less than another GPU call.
            let saturated = self.writes.len() == MAX_WRITES;
            if let Some(last) = self.writes.last_mut()
                && (saturated || index <= last[1] + 4)
            {
                last[1] = index + 1;
            } else {
                self.writes.push([index, index + 1]);
            }
        }
        true
    }

    pub fn finish(&mut self) -> usize {
        self.cells.truncate(self.cursor);
        if self.cells.capacity() > self.cursor.max(1024) * 4 {
            self.cells.shrink_to(self.cursor.max(1024));
        }
        self.cursor
    }

    /// Byte address in Wasm memory. Valid after finish until the next mutation.
    pub fn address(&self) -> usize {
        self.cells.as_ptr() as usize
    }

    pub fn write_count(&self) -> usize {
        self.writes.len()
    }

    pub fn start(&self, index: usize) -> usize {
        self.writes[index][0]
    }

    pub fn end(&self, index: usize) -> usize {
        self.writes[index][1]
    }
}

#[cfg(test)]
mod tests;
