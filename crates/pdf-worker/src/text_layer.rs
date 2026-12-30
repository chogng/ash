//! Recover text from TeX files where two incompatible Type 1 fonts share a
//! ToUnicode stream. The original document always supplies pixels and edits.
use std::cell::OnceCell;
use std::collections::HashSet;

use lopdf::Document;
use lopdf::Object;
use pdfium_render::prelude::PdfDocument;
use pdfium_render::prelude::PdfPage;
use pdfium_render::prelude::PdfPageTextChar;
use pdfium_render::prelude::Pdfium;

pub(super) struct TextLayer<'a> {
    pdfium: &'a Pdfium,
    fallback: OnceCell<Option<PdfDocument<'a>>>,
}

impl<'a> TextLayer<'a> {
    pub(super) fn new(pdfium: &'a Pdfium) -> Self {
        Self {
            pdfium,
            fallback: OnceCell::new(),
        }
    }

    pub(super) fn page(&self, index: i32) -> Option<PdfPage<'_>> {
        self.fallback.get()?.as_ref()?.pages().get(index).ok()
    }

    /// Returns true only on the transition to a recovered text layer.
    /// Observe the ordinary extraction pass to avoid a second PDFium walk.
    pub(super) fn recover(
        &self,
        document: &PdfDocument<'_>,
        character: &PdfPageTextChar<'_>,
        value: char,
    ) -> bool {
        if !matches!(value, '\u{4e00}'..='\u{9fff}')
            || self.fallback.get().is_some()
            || !latin_font(character.font_name().as_bytes())
        {
            return false;
        }
        let pdfium = self.pdfium;
        self.fallback
            .get_or_init(|| {
                let bytes = document.save_to_bytes().ok()?;
                let copy = text_copy(bytes)?;
                let loaded = pdfium.load_pdf_from_byte_vec(copy, None).ok()?;
                (loaded.pages().len() == document.pages().len()).then_some(loaded)
            })
            .is_some()
    }
}

fn latin_font(name: &[u8]) -> bool {
    let name = name.rsplit(|c| *c == b'+').next().unwrap_or_default();
    [b"CMR".as_slice(), b"CMBX", b"CMSS", b"CMTT", b"CMTI"]
        .into_iter()
        .any(|prefix| {
            name.strip_prefix(prefix)
                .is_some_and(|size| !size.is_empty() && size.iter().all(u8::is_ascii_digit))
        })
}

fn text_copy(mut bytes: Vec<u8>) -> Option<Vec<u8>> {
    if bytes.len() > ash_pdf::MAX_FILE_BYTES {
        return None;
    }
    let mut doc = Document::load_mem(&bytes).ok()?;
    if doc.is_encrypted() {
        return None;
    }
    let mut ideographic = HashSet::new();
    let mut latin = Vec::new();
    for (&id, object) in &doc.objects {
        let Ok(font) = object.as_dict() else { continue };
        if !font.has_type(b"Font")
            || !matches!(font.get(b"Subtype").and_then(Object::as_name), Ok(b"Type1"))
        {
            continue;
        }
        let (Ok(cmap), Ok(name), Ok(descriptor)) = (
            font.get(b"ToUnicode").and_then(Object::as_reference),
            font.get(b"BaseFont").and_then(Object::as_name),
            font.get_deref(b"FontDescriptor", &doc)
                .and_then(Object::as_dict),
        ) else {
            continue;
        };
        let Ok(charset) = descriptor.get(b"CharSet").and_then(Object::as_str) else {
            continue;
        };
        let mut glyphs = charset.split(|c| *c == b'/').filter(|g| !g.is_empty());
        if latin_font(name)
            && descriptor.has(b"FontFile")
            && !font.has(b"Encoding")
            && glyphs.any(|g| g == b"zero" || g == b"one")
        {
            latin.push((id, cmap));
        } else if glyphs.any(|g| {
            g.strip_prefix(b"uni")
                .filter(|s| s.len() == 4)
                .and_then(|s| std::str::from_utf8(s).ok())
                .and_then(|s| u16::from_str_radix(s, 16).ok())
                .is_some_and(|v| (0x4e00..=0x9fff).contains(&v))
        }) {
            ideographic.insert(cmap);
        }
    }
    let mut changed = false;
    for (id, cmap) in latin {
        if ideographic.contains(&cmap) {
            // Let PDFium use the embedded font's own encoding. Never guess
            // characters by shifting Unicode values or changing the CJK font.
            doc.get_dictionary_mut(id).ok()?.remove(b"ToUnicode");
            changed = true;
        }
    }
    if !changed {
        return None;
    }
    bytes.clear();
    doc.save_to(&mut bytes).ok()?;
    (bytes.len() <= ash_pdf::MAX_FILE_BYTES).then_some(bytes)
}

#[cfg(test)]
#[path = "text_layer_tests.rs"]
mod tests;
