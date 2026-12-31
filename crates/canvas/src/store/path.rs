//! Packed, ordered path records shared by file output and pane construction.

use std::sync::Arc;
use std::sync::OnceLock;

use serde::Serialize;
use serde::Serializer;
use serde::ser::SerializeMap;
use serde_json::Number;
use serde_json::Value;

use super::codec::Coordinate;
use super::invalid;
use crate::Error;
use crate::scene::Region;

// Normalized coordinates retain both handles, including the unused ends of
// open paths. Only the scene scales and closes contours for hit testing.
#[derive(PartialEq, Serialize)]
struct Anchor {
    x: Coordinate,
    y: Coordinate,
    incoming: Point,
    outgoing: Point,
}

#[derive(PartialEq, Serialize)]
struct Point {
    x: Coordinate,
    y: Coordinate,
}

// Keep the checked stream in its six-double representation. Only a JSON
// request needs editor anchors. Scene queries and saves use the same bytes.
struct Controls {
    values: Arc<[[f64; 6]]>,
    range: std::ops::Range<usize>,
}

impl Controls {
    fn slice(&self) -> &[[f64; 6]] {
        &self.values[self.range.clone()]
    }
}

impl PartialEq for Controls {
    fn eq(&self, other: &Self) -> bool {
        self.slice() == other.slice()
    }
}

impl Serialize for Controls {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.slice().iter().map(|&[x, y, ix, iy, ox, oy]| Anchor {
            x: Coordinate(x),
            y: Coordinate(y),
            incoming: Point {
                x: Coordinate(ix),
                y: Coordinate(iy),
            },
            outgoing: Point {
                x: Coordinate(ox),
                y: Coordinate(oy),
            },
        }))
    }
}

fn read_controls(count: u64, controls: &mut &[f64]) -> Result<(Controls, [f64; 2]), Error> {
    let values = checked(count, controls)?;
    Ok((
        Controls {
            values: values.as_chunks::<6>().0.into(),
            range: 0..count as usize,
        },
        radius(values)?,
    ))
}

fn checked<'a>(count: u64, controls: &mut &'a [f64]) -> Result<&'a [f64], Error> {
    if !(2..=10000).contains(&count) {
        return Err(invalid());
    }
    controls.split_off(..count as usize * 6).ok_or_else(invalid)
}

fn radius(values: &[f64]) -> Result<[f64; 2], Error> {
    let mut radius = [0.0_f64; 2];
    for &[a, b] in values.as_chunks::<2>().0 {
        if !a.is_finite() || !b.is_finite() {
            return Err(invalid());
        }
        let x = (a - 0.5).abs();
        let y = (b - 0.5).abs();
        if x > radius[0] {
            radius[0] = x;
        }
        if y > radius[1] {
            radius[1] = y;
        }
    }
    Ok(radius)
}

// ASH4's canonical path order allows the reader to defer both the ordered
// property map and the contour maps. Keep exact integer vs float encodings.
pub(super) struct PathHeader {
    pub id: String,
    pub frame: [Number; 5],
    pub fill: String,
    pub rule: Option<&'static str>,
    pub stroke: Number,
    pub closed: bool,
    pub count: u64,
    pub subpaths: Option<Vec<u64>>,
}

enum Fields {
    Rich(Value),
    Indexed(Box<PathHeader>, OnceLock<Value>),
    Contour(bool, OnceLock<Value>),
}

pub(super) struct PackedPath {
    fields: Fields,
    geometry: Arc<Geometry>,
}

impl PartialEq for PackedPath {
    fn eq(&self, other: &Self) -> bool {
        self.geometry == other.geometry && self.fields() == other.fields()
    }
}

#[derive(PartialEq)]
struct ContourData {
    nodes: Controls,
    subpaths: Vec<PackedPath>,
}

// Keep one checked span per independent path. A cold path must not pin
// other blocks from the same read after those blocks have been evicted.
struct Span {
    values: Arc<[[f64; 6]]>,
    count: u64,
    closed: bool,
    subpaths: Vec<u64>,
}

pub(crate) struct Geometry {
    pub(crate) radius: [f64; 2],
    span: Option<Span>,
    decoded: OnceLock<ContourData>,
}

impl Geometry {
    fn ready(nodes: Controls, radius: [f64; 2], subpaths: Vec<PackedPath>) -> Self {
        Self {
            radius,
            span: None,
            decoded: OnceLock::from(ContourData { nodes, subpaths }),
        }
    }

    pub(crate) fn deferred(&self) -> bool {
        self.span.is_some()
    }

    fn decode(&self) -> &ContourData {
        self.decoded.get_or_init(|| {
            let span = self.span.as_ref().expect("checked geometry");
            let mut offset = 0;
            let mut take = |count: u64| {
                let start = offset;
                offset += count as usize;
                Controls {
                    values: Arc::clone(&span.values),
                    range: start..offset,
                }
            };
            let nodes = take(span.count);
            let subpaths = span
                .subpaths
                .iter()
                .map(|&count| {
                    let nodes = take(count);
                    let radius = radius(nodes.slice().as_flattened()).unwrap();
                    PackedPath {
                        fields: Fields::Contour(span.closed, OnceLock::new()),
                        geometry: Arc::new(Geometry::ready(nodes, radius, Vec::new())),
                    }
                })
                .collect();
            ContourData { nodes, subpaths }
        })
    }
}

impl PartialEq for Geometry {
    fn eq(&self, other: &Self) -> bool {
        self.decode() == other.decode()
    }
}

impl PackedPath {
    pub(super) fn header(&self) -> Option<&PathHeader> {
        match &self.fields {
            Fields::Indexed(header, _) => Some(header),
            _ => None,
        }
    }

    pub(super) fn stroke_width(&self) -> Option<f64> {
        self.header().map_or_else(
            || self.fields()["strokeWidth"].as_f64(),
            |h| h.stroke.as_f64(),
        )
    }

    fn closed(&self) -> bool {
        match &self.fields {
            Fields::Rich(value) => value["closed"] == true,
            Fields::Contour(closed, _) => *closed,
            Fields::Indexed(header, _) => header.closed,
        }
    }

    pub(super) fn fields(&self) -> &Value {
        match &self.fields {
            Fields::Rich(value) => value,
            Fields::Contour(closed, value) => value.get_or_init(
                || serde_json::json!({"nodes":self.geometry.decode().nodes.slice().len(),"closed":closed}),
            ),
            Fields::Indexed(header, value) => value.get_or_init(|| {
                let mut row = Value::Object(serde_json::Map::with_capacity(13));
                row["id"] = Value::from(header.id.as_str());
                for (key, n) in ["x", "y", "width", "height", "rotation"]
                    .into_iter()
                    .zip(&header.frame)
                {
                    row[key] = Value::Number(n.clone());
                }
                row["fill"] = Value::from(header.fill.as_str());
                if let Some(rule) = header.rule {
                    row["fillRule"] = Value::from(rule);
                }
                if header.subpaths.is_some() {
                    row["subpaths"] = Value::Array(Vec::new());
                }
                row["kind"] = Value::from("path");
                row["nodes"] = Value::from(header.count);
                row["closed"] = Value::Bool(header.closed);
                row["strokeWidth"] = Value::Number(header.stroke.clone());
                row
            }),
        }
    }
}
struct Contours {
    remaining: u64,
    geometry: Geometry,
}

impl Contours {
    fn new(n: u64, controls: &mut &[f64]) -> Result<Self, Error> {
        let (nodes, radius) = read_controls(n, controls)?;
        Ok(Self {
            remaining: 10000 - n,
            geometry: Geometry::ready(nodes, radius, Vec::new()),
        })
    }

    fn append(&mut self, fields: Fields, n: u64, controls: &mut &[f64]) -> Result<(), Error> {
        if n > self.remaining {
            return Err(invalid());
        }
        self.remaining -= n;
        let (nodes, radius) = read_controls(n, controls)?;
        for (total, part) in self.geometry.radius.iter_mut().zip(radius) {
            *total = total.max(part);
        }
        self.geometry
            .decoded
            .get_mut()
            .unwrap()
            .subpaths
            .push(PackedPath {
                fields,
                geometry: Arc::new(Geometry::ready(nodes, radius, Vec::new())),
            });
        Ok(())
    }
}

impl PackedPath {
    pub(super) fn deferred(
        mut header: Box<PathHeader>,
        controls: &mut &[f64],
    ) -> Result<Self, Error> {
        let start = *controls;
        let counts = header
            .subpaths
            .as_mut()
            .map(std::mem::take)
            .unwrap_or_default();
        checked(header.count, controls)?;
        for &n in &counts {
            checked(n, controls)?;
        }
        let values = &start[..start.len() - controls.len()];
        if values.len() > 10000 * 6 {
            return Err(invalid());
        }
        let geometry = Arc::new(Geometry {
            radius: radius(values)?,
            span: Some(Span {
                values: values.as_chunks::<6>().0.into(),
                count: header.count,
                closed: header.closed,
                subpaths: counts,
            }),
            decoded: OnceLock::new(),
        });
        Ok(Self {
            fields: Fields::Indexed(header, OnceLock::new()),
            geometry,
        })
    }

    pub(super) fn indexed(
        mut header: Box<PathHeader>,
        controls: &mut &[f64],
    ) -> Result<Self, Error> {
        let mut contours = Contours::new(header.count, controls)?;
        if let Some(counts) = &mut header.subpaths {
            for n in std::mem::take(counts) {
                let fields = Fields::Contour(header.closed, OnceLock::new());
                contours.append(fields, n, controls)?;
            }
        }
        Ok(Self {
            fields: Fields::Indexed(header, OnceLock::new()),
            geometry: Arc::new(contours.geometry),
        })
    }

    pub(super) fn read(mut fields: Value, controls: &mut &[f64]) -> Result<Self, Error> {
        if fields.get("network").is_some()
            || !fields["closed"].is_boolean()
            || fields["strokeWidth"].as_f64().is_none_or(|v| v < 0.)
        {
            return Err(invalid());
        }
        let n = fields["nodes"].as_u64().ok_or_else(invalid)?;
        let mut contours = Contours::new(n, controls)?;
        if let Some(items) = fields.get_mut("subpaths") {
            for item in items.as_array_mut().ok_or_else(invalid)?.drain(..) {
                if !item["closed"].is_boolean() || item.get("subpaths").is_some() {
                    return Err(invalid());
                }
                let n = item["nodes"].as_u64().ok_or_else(invalid)?;
                contours.append(Fields::Rich(item), n, controls)?;
            }
        }
        Ok(Self {
            fields: Fields::Rich(fields),
            geometry: Arc::new(contours.geometry),
        })
    }

    pub(super) fn subpaths(&self) -> &[Self] {
        &self.geometry.decode().subpaths
    }

    pub(super) fn pack_controls(&self, controls: &mut Vec<u8>) {
        for path in std::iter::once(self).chain(self.subpaths()) {
            let offset = controls.len();
            controls.resize(offset + path.geometry.decode().nodes.slice().len() * 48, 0);
            for (bytes, n) in controls[offset..]
                .as_chunks_mut::<8>()
                .0
                .iter_mut()
                .zip(path.geometry.decode().nodes.slice().as_flattened())
            {
                *bytes = n.to_le_bytes();
            }
        }
    }

    /// File tiles include unused end handles as well as the rendered cubics.
    pub(super) fn control_radius(&self) -> [f64; 2] {
        self.geometry.radius.map(|r| r.max(0.5))
    }

    pub(super) fn with_fields(&self, fields: Value) -> Self {
        Self {
            fields: Fields::Rich(fields),
            geometry: Arc::clone(&self.geometry),
        }
    }

    pub(super) fn shares_geometry(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.geometry, &other.geometry)
    }

    /// End caps, variable widths and offset strokes need host-resolved outlines.
    pub(super) fn region(&self) -> Option<Region> {
        if let Some(header) = self.header() {
            return Some(Region::packed(
                Arc::clone(&self.geometry),
                [header.frame[2].as_f64()?, header.frame[3].as_f64()?],
                header.closed,
                header.rule == Some("evenodd"),
                header.stroke.as_f64()?,
            ));
        }
        let fields = self.fields();
        if fields.get("widthPoints").is_some()
            || fields.get("strokeAlignment").is_some_and(|v| v != "center")
            || fields.get("strokeCap").is_some_and(|v| v != "butt")
        {
            return None;
        }
        let width = fields["width"].as_f64()?;
        let height = fields["height"].as_f64()?;
        let stroke = fields["strokeWidth"].as_f64()?;
        Some(Region::packed(
            Arc::clone(&self.geometry),
            [width, height],
            fields["closed"] == true,
            fields["fillRule"] == "evenodd",
            stroke,
        ))
    }
}

impl Geometry {
    /// Stream the same cubic sequence to the hull and the exact hit sampler.
    /// Exclude the unused endpoint handles on open contours.
    pub(crate) fn contours(
        &self,
        closed: bool,
        [width, height]: [f64; 2],
    ) -> impl Iterator<Item = (bool, impl Iterator<Item = [f64; 2]>)> {
        let data = self.decode();
        std::iter::once((closed, data.nodes.slice()))
            .chain(
                data.subpaths
                    .iter()
                    .map(|path| (path.closed(), path.geometry.decode().nodes.slice())),
            )
            .map(move |(closed, nodes)| {
                let first = [nodes[0][0] * width, nodes[0][1] * height];
                let segments = (0..nodes.len() - usize::from(!closed)).flat_map(move |i| {
                    let a = &nodes[i];
                    let b = &nodes[(i + 1) % nodes.len()];
                    [
                        [a[4] * width, a[5] * height],
                        [b[2] * width, b[3] * height],
                        [b[0] * width, b[1] * height],
                    ]
                });
                (closed, std::iter::once(first).chain(segments))
            })
    }
}

/// Replace counts in place so key order stays identical to the full projection.
impl Serialize for PackedPath {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let fields = self.fields().as_object().unwrap();
        let mut map = serializer.serialize_map(Some(fields.len()))?;
        for (key, field) in fields {
            match key.as_str() {
                "nodes" => map.serialize_entry(key, &self.geometry.decode().nodes)?,
                "subpaths" => map.serialize_entry(key, &self.geometry.decode().subpaths)?,
                _ => map.serialize_entry(key, field)?,
            }
        }
        map.end()
    }
}

#[cfg(test)]
mod tests;
