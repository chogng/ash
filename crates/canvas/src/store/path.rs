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
#[derive(PartialEq)]
struct Controls(Box<[[f64; 6]]>);

impl Serialize for Controls {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.iter().map(|&[x, y, ix, iy, ox, oy]| Anchor {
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
    if !(2..=10000).contains(&count) {
        return Err(invalid());
    }
    let values = controls
        .split_off(..count as usize * 6)
        .ok_or_else(invalid)?;
    let mut radius = [0.0_f64; 2];
    for &[a, b] in values.as_chunks::<2>().0 {
        if !a.is_finite() || !b.is_finite() {
            return Err(invalid());
        }
        radius[0] = radius[0].max((a - 0.5).abs());
        radius[1] = radius[1].max((b - 0.5).abs());
    }
    Ok((Controls(values.as_chunks::<6>().0.into()), radius))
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
pub(crate) struct Geometry {
    pub(crate) radius: [f64; 2],
    nodes: Controls,
    subpaths: Vec<PackedPath>,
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
                || serde_json::json!({"nodes":self.geometry.nodes.0.len(),"closed":closed}),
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
            geometry: Geometry {
                nodes,
                radius,
                subpaths: Vec::new(),
            },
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
        self.geometry.subpaths.push(PackedPath {
            fields,
            geometry: Arc::new(Geometry {
                nodes,
                radius,
                subpaths: Vec::new(),
            }),
        });
        Ok(())
    }
}

impl PackedPath {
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
        &self.geometry.subpaths
    }

    pub(super) fn pack_controls(&self, controls: &mut Vec<u8>) {
        for path in std::iter::once(self).chain(self.subpaths()) {
            let offset = controls.len();
            controls.resize(offset + path.geometry.nodes.0.len() * 48, 0);
            for (bytes, n) in controls[offset..]
                .as_chunks_mut::<8>()
                .0
                .iter_mut()
                .zip(path.geometry.nodes.0.as_flattened())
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
        std::iter::once((closed, &self.nodes.0))
            .chain(
                self.subpaths
                    .iter()
                    .map(|path| (path.closed(), &path.geometry.nodes.0)),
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
                "nodes" => map.serialize_entry(key, &self.geometry.nodes)?,
                "subpaths" => map.serialize_entry(key, &self.geometry.subpaths)?,
                _ => map.serialize_entry(key, field)?,
            }
        }
        map.end()
    }
}
