use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use serde::Serializer;
use serde::ser::SerializeMap;
use serde::ser::SerializeStruct;
use serde_json::ser::PrettyFormatter;
use serde_json::value::RawValue;

use crate::model::Composition;
use crate::model::Manifest;
use crate::model::Mode;

// Optional manifest fields may be absent. Explicit null is only valid in tool patches.
pub(crate) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

// JSON.stringify's decimal and exponent boundaries are part of the artifact digest.
pub(crate) fn number<S: Serializer>(value: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    let mut buffer = ryu_js::Buffer::new();
    let raw: &RawValue =
        serde_json::from_str(buffer.format_finite(*value)).map_err(serde::ser::Error::custom)?;
    raw.serialize(serializer)
}

impl Serialize for Composition {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut state = serializer.serialize_struct("Composition", 5)?;
        state.serialize_field("kind", &self.kind)?;
        if let Some(background) = &self.background {
            state.serialize_field("background", background)?;
        }
        if self.mode != Mode::Design {
            state.serialize_field("mode", &self.mode)?;
        }
        state.serialize_field("roots", &self.roots)?;
        state.serialize_field("objects", &OrderedObjects(self))?;
        state.end()
    }
}

// Object keys follow the tree's paint order regardless of map or insertion order.
struct OrderedObjects<'a>(&'a Composition);

impl Serialize for OrderedObjects<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.objects.len()))?;
        let mut pending: Vec<_> = self.0.roots.iter().rev().collect();
        while let Some(id) = pending.pop() {
            let shape = &self.0.objects[id];
            map.serialize_entry(id, shape)?;
            if let Some(children) = &shape.children {
                pending.extend(children.iter().rev());
            }
        }
        map.end()
    }
}

pub(crate) fn encode(manifest: &Manifest) -> String {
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
