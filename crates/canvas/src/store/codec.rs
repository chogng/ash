use std::io;
use std::io::Write;

use serde::Serialize;
use serde::Serializer;
use serde_json::ser::Formatter;

/// The v2 digest includes tab indentation and JavaScript number formatting.
/// Keep the separator and indentation together so each field needs one prefix
/// write regardless of depth. Serde still handles keys, escaping and ordering.
struct CanvasFormat {
    prefix: Vec<u8>,
    nonempty: bool,
}

impl CanvasFormat {
    fn line<W: ?Sized + Write>(&self, w: &mut W, first: bool) -> io::Result<()> {
        w.write_all(&self.prefix[usize::from(first)..])
    }

    fn start<W: ?Sized + Write>(&mut self, w: &mut W, token: u8) -> io::Result<()> {
        self.prefix.push(b'\t');
        self.nonempty = false;
        w.write_all(&[token])
    }

    fn finish<W: ?Sized + Write>(&mut self, w: &mut W, token: u8) -> io::Result<()> {
        self.prefix.pop();
        if self.nonempty {
            self.line(w, true)?;
        }
        w.write_all(&[token])
    }
}

impl Formatter for CanvasFormat {
    // Emit the decimal directly, without reparsing it as a raw JSON value.
    fn write_f64<W: ?Sized + Write>(&mut self, w: &mut W, value: f64) -> io::Result<()> {
        w.write_all(ryu_js::Buffer::new().format_finite(value).as_bytes())
    }

    fn begin_object<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.start(w, b'{')
    }

    fn begin_array<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.start(w, b'[')
    }

    fn end_object<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.finish(w, b'}')
    }

    fn end_array<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        self.finish(w, b']')
    }

    fn begin_array_value<W: ?Sized + Write>(&mut self, w: &mut W, first: bool) -> io::Result<()> {
        self.line(w, first)
    }

    fn end_array_value<W: ?Sized + Write>(&mut self, _w: &mut W) -> io::Result<()> {
        self.nonempty = true;
        Ok(())
    }

    fn begin_object_key<W: ?Sized + Write>(&mut self, w: &mut W, first: bool) -> io::Result<()> {
        self.line(w, first)
    }

    fn begin_object_value<W: ?Sized + Write>(&mut self, w: &mut W) -> io::Result<()> {
        w.write_all(b": ")
    }

    fn end_object_value<W: ?Sized + Write>(&mut self, _w: &mut W) -> io::Result<()> {
        self.nonempty = true;
        Ok(())
    }
}

pub(super) const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

pub(super) struct Coordinate(pub f64);

impl Serialize for Coordinate {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.0.abs() <= MAX_SAFE_INTEGER && self.0.fract() == 0.0 {
            serializer.serialize_i64(self.0 as i64)
        } else {
            serializer.serialize_f64(self.0)
        }
    }
}

pub(super) fn encode(manifest: &impl Serialize) -> String {
    let mut output = Vec::new();
    let formatter = CanvasFormat {
        prefix: b",\n".to_vec(),
        nonempty: false,
    };
    manifest
        .serialize(&mut serde_json::Serializer::with_formatter(
            &mut output,
            formatter,
        ))
        .expect("validated canvas contains only finite JSON values");
    output.push(b'\n');
    String::from_utf8(output).expect("JSON is UTF-8")
}
