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
    #[inline(always)]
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

impl Formatter for &mut CanvasFormat {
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

#[derive(Clone, Copy, PartialEq)]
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

/// Stream the manifest with the same formatter for ordinary values and cached
/// layers. Only the table owner decides which complete values can be reused.
pub(super) struct Writer {
    format: CanvasFormat,
    output: Vec<u8>,
}

impl Writer {
    fn new() -> Self {
        Self {
            format: CanvasFormat {
                prefix: b",\n".to_vec(),
                nonempty: false,
            },
            output: Vec::new(),
        }
    }

    pub fn same_value(left: &impl Serialize, right: &impl Serialize) -> bool {
        let mut writer = Self::new();
        let split = writer.value(left).len();
        writer.value(right);
        let (a, b) = writer.output.split_at(split);
        a == b
    }

    pub fn encode(fields: impl FnOnce(&mut Self)) -> String {
        let mut writer = Self::new();
        writer.object(fields);
        writer.output.push(b'\n');
        String::from_utf8(writer.output).expect("JSON is UTF-8")
    }

    fn object(&mut self, fields: impl FnOnce(&mut Self)) {
        (&mut self.format).begin_object(&mut self.output).unwrap();
        fields(self);
        (&mut self.format).end_object(&mut self.output).unwrap();
    }

    pub fn object_field(&mut self, key: &str, fields: impl FnOnce(&mut Self)) {
        self.key(key);
        self.object(fields);
        self.format.nonempty = true;
    }

    fn key(&mut self, key: &str) {
        self.format
            .line(&mut self.output, !self.format.nonempty)
            .unwrap();
        serde_json::to_writer(&mut self.output, key).unwrap();
        (&mut self.format)
            .begin_object_value(&mut self.output)
            .unwrap();
    }

    pub fn field(&mut self, key: &str, value: &impl Serialize) {
        self.key(key);
        self.value(value);
    }

    // Live layers have validated UUIDs. Standalone exports can have arbitrary
    // keys and continue to use the JSON string serializer.
    fn layer_key(&mut self, id: &str) {
        self.format
            .line(&mut self.output, !self.format.nonempty)
            .unwrap();
        self.output.push(b'"');
        self.output.extend_from_slice(id.as_bytes());
        self.output.extend_from_slice(b"\": ");
    }

    /// The live table has already validated UUIDs, hex fills and the two
    /// primitive kinds. Share number formatting and indentation with rich rows
    /// without escaping the same eight field names on every save.
    pub fn primitive(&mut self, id: &str, kind: &str, fill: &str, frame: [f64; 5]) {
        self.layer_key(id);
        self.format.start(&mut self.output, b'{').unwrap();
        self.format.line(&mut self.output, true).unwrap();
        self.output.extend_from_slice(b"\"id\": \"");
        self.output.extend_from_slice(id.as_bytes());
        self.output.push(b'"');
        let keys: [&[u8]; 5] = [
            b"\"x\": ",
            b"\"y\": ",
            b"\"width\": ",
            b"\"height\": ",
            b"\"rotation\": ",
        ];
        for (key, n) in keys.into_iter().zip(frame) {
            self.output.extend_from_slice(&self.format.prefix);
            self.output.extend_from_slice(key);
            self.value(&Coordinate(n));
        }
        self.output.extend_from_slice(&self.format.prefix);
        self.output.extend_from_slice(b"\"fill\": \"");
        self.output.extend_from_slice(fill.as_bytes());
        self.output.push(b'"');
        self.output.extend_from_slice(&self.format.prefix);
        self.output.extend_from_slice(b"\"kind\": \"");
        self.output.extend_from_slice(kind.as_bytes());
        self.output.push(b'"');
        self.format.finish(&mut self.output, b'}').unwrap();
    }

    pub fn layer(&mut self, id: &str, value: &impl Serialize) -> &[u8] {
        self.layer_key(id);
        self.value(value)
    }

    fn value(&mut self, value: &impl Serialize) -> &[u8] {
        let start = self.output.len();
        value
            .serialize(&mut serde_json::Serializer::with_formatter(
                &mut self.output,
                &mut self.format,
            ))
            .expect("validated canvas contains only finite JSON values");
        self.format.nonempty = true;
        &self.output[start..]
    }

    pub fn reuse(&mut self, key: &str, bytes: &[u8]) {
        self.layer_key(key);
        self.output.extend_from_slice(bytes);
        self.format.nonempty = true;
    }
}
