use serde::Serialize;
use serde::Serializer;
use serde_json::ser::PrettyFormatter;
use serde_json::value::RawValue;

// JSON.stringify's decimal and exponent boundaries are part of the artifact digest.
pub(crate) fn number<S: Serializer>(value: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    let mut buffer = ryu_js::Buffer::new();
    let raw: &RawValue =
        serde_json::from_str(buffer.format_finite(*value)).map_err(serde::ser::Error::custom)?;
    raw.serialize(serializer)
}

pub(super) const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

pub(super) struct Coordinate(pub f64);

impl Serialize for Coordinate {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.0.abs() <= MAX_SAFE_INTEGER && self.0.fract() == 0.0 {
            serializer.serialize_i64(self.0 as i64)
        } else {
            number(&self.0, serializer)
        }
    }
}

pub(crate) fn encode(manifest: &impl Serialize) -> String {
    let mut output = Vec::new();
    let formatter = PrettyFormatter::with_indent(b"\t");
    manifest
        .serialize(&mut serde_json::Serializer::with_formatter(
            &mut output,
            formatter,
        ))
        .expect("validated canvas contains only finite JSON values");
    output.push(b'\n');
    String::from_utf8(output).expect("JSON is UTF-8")
}
