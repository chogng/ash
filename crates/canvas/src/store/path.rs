//! Packed, ordered path records shared by file output and pane construction.

use std::sync::Arc;

use serde::Serialize;
use serde::Serializer;
use serde::ser::SerializeMap;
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

fn read_anchors(fields: &Value, controls: &mut &[f64]) -> Result<(Vec<Anchor>, [f64; 2]), Error> {
    let count = fields["nodes"]
        .as_u64()
        .filter(|n| (2..=10000).contains(n))
        .ok_or_else(invalid)?;
    let values = controls
        .split_off(..count as usize * 6)
        .ok_or_else(invalid)?;
    let mut radius = [0.0_f64; 2];
    let mut nodes = Vec::with_capacity(count as usize);
    for &[x, y, ix, iy, ox, oy] in values.as_chunks::<6>().0 {
        for [a, b] in [[x, y], [ix, iy], [ox, oy]] {
            if !a.is_finite() || !b.is_finite() {
                return Err(invalid());
            }
            radius[0] = radius[0].max((a - 0.5).abs());
            radius[1] = radius[1].max((b - 0.5).abs());
        }
        nodes.push(Anchor {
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
        });
    }
    Ok((nodes, radius))
}

#[derive(PartialEq)]
pub(super) struct PackedPath {
    pub(super) fields: Value,
    geometry: Arc<Geometry>,
}

#[derive(PartialEq)]
pub(crate) struct Geometry {
    pub(crate) radius: [f64; 2],
    nodes: Vec<Anchor>,
    subpaths: Vec<PackedPath>,
}

impl PackedPath {
    pub(super) fn read(mut fields: Value, controls: &mut &[f64]) -> Result<Self, Error> {
        if fields.get("network").is_some()
            || !fields["closed"].is_boolean()
            || fields["strokeWidth"].as_f64().is_none_or(|v| v < 0.)
        {
            return Err(invalid());
        }
        let (nodes, mut radius) = read_anchors(&fields, controls)?;
        let mut count = nodes.len();
        let mut subpaths = Vec::new();
        if let Some(items) = fields.get_mut("subpaths") {
            for item in items.as_array_mut().ok_or_else(invalid)?.drain(..) {
                if !item["closed"].is_boolean() || item.get("subpaths").is_some() {
                    return Err(invalid());
                }
                let (nodes, child_radius) = read_anchors(&item, controls)?;
                radius[0] = radius[0].max(child_radius[0]);
                radius[1] = radius[1].max(child_radius[1]);
                count += nodes.len();
                if count > 10000 {
                    return Err(invalid());
                }
                subpaths.push(Self {
                    fields: item,
                    geometry: Arc::new(Geometry {
                        radius: child_radius,
                        nodes,
                        subpaths: Vec::new(),
                    }),
                });
            }
        }
        Ok(Self {
            fields,
            geometry: Arc::new(Geometry {
                nodes,
                subpaths,
                radius,
            }),
        })
    }

    pub(super) fn subpaths(&self) -> &[Self] {
        &self.geometry.subpaths
    }

    pub(super) fn pack_controls(&self, controls: &mut Vec<u8>) {
        for path in std::iter::once(self).chain(self.subpaths()) {
            controls.reserve(path.geometry.nodes.len() * 48);
            for a in &path.geometry.nodes {
                for n in [
                    a.x,
                    a.y,
                    a.incoming.x,
                    a.incoming.y,
                    a.outgoing.x,
                    a.outgoing.y,
                ] {
                    controls.extend_from_slice(&n.0.to_le_bytes());
                }
            }
        }
    }

    /// File tiles include unused end handles as well as the rendered cubics.
    pub(super) fn control_radius(&self) -> [f64; 2] {
        self.geometry.radius.map(|r| r.max(0.5))
    }

    pub(super) fn with_fields(&self, fields: Value) -> Self {
        Self {
            fields,
            geometry: Arc::clone(&self.geometry),
        }
    }

    pub(super) fn shares_geometry(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.geometry, &other.geometry)
    }

    /// End caps, variable widths and offset strokes need host-resolved outlines.
    pub(super) fn region(&self) -> Option<Region> {
        let fields = &self.fields;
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
        std::iter::once((closed, &self.nodes))
            .chain(
                self.subpaths
                    .iter()
                    .map(|path| (path.fields["closed"] == true, &path.geometry.nodes)),
            )
            .map(move |(closed, nodes)| {
                let first = [nodes[0].x.0 * width, nodes[0].y.0 * height];
                let segments = (0..nodes.len() - usize::from(!closed)).flat_map(move |i| {
                    let a = &nodes[i];
                    let b = &nodes[(i + 1) % nodes.len()];
                    [
                        [a.outgoing.x.0 * width, a.outgoing.y.0 * height],
                        [b.incoming.x.0 * width, b.incoming.y.0 * height],
                        [b.x.0 * width, b.y.0 * height],
                    ]
                });
                (closed, std::iter::once(first).chain(segments))
            })
    }
}

/// Replace counts in place so key order stays identical to the full projection.
impl Serialize for PackedPath {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let fields = self.fields.as_object().unwrap();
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
