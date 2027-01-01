//! The indexed path codec has a fixed wire order. Use it for ordinary paths too
//! so expanding a packed row or opening a legacy manifest in WASM cannot change
//! the resource digest. Preserve unknown fields for the caller's validation.
use serde_json::Map;
use serde_json::Value;

const FIELDS: &[&str] = &[
    "fills",
    "blendMode",
    "id",
    "x",
    "y",
    "width",
    "height",
    "rotation",
    "fill",
    "sourceId",
    "overrides",
    "motion",
    "name",
    "sizing",
    "constraints",
    "sizeLimits",
    "gridCell",
    "opacity",
    "visible",
    "locked",
    "effects",
    "layoutGuide",
    "bindings",
    "styleBindings",
    "variableModes",
    "flowStart",
    "interactions",
    "overflowDirection",
    "scrollPosition",
    "layoutPositioning",
    "connector",
    "cornerSmoothing",
    "fillRule",
    "strokeCap",
    "strokeAlignment",
    "strokeJoin",
    "stroke",
    "dashArray",
    "widthPoints",
    "subpaths",
    "kind",
    "network",
    "nodes",
    "closed",
    "strokeWidth",
];

fn order(value: &mut Value, keys: &[&str]) {
    let Some(record) = value.as_object_mut() else {
        return;
    };
    // Compare in one pass. Keep the existing keys, values and allocation on
    // a canonical input. Sorting never copies a contour or materializes it.
    let mut expected = keys.iter();
    if record.keys().all(|key| expected.any(|k| *k == key)) {
        return;
    }
    let mut ordered = Map::with_capacity(record.len());
    ordered.extend(
        keys.iter()
            .filter_map(|key| record.shift_remove_entry(*key)),
    );
    ordered.extend(std::mem::take(record));
    *record = ordered;
}

// The browser retains vertex field order, then appends the two handles
// with canonical x/y points. A moved optional field must not change a digest.
fn anchors(path: &mut Value) {
    let Some(nodes) = path.get_mut("nodes").and_then(Value::as_array_mut) else {
        return;
    };
    for node in nodes {
        let Some(map) = node.as_object_mut() else {
            continue;
        };
        for field in ["incoming", "outgoing"] {
            if let Some(point) = map.get_mut(field) {
                order(point, &["x", "y"]);
            }
        }
        let mut keys = map.keys().rev();
        if keys.next().is_some_and(|k| k == "outgoing")
            && keys.next().is_some_and(|k| k == "incoming")
        {
            continue;
        }
        for name in ["incoming", "outgoing"] {
            if let Some((key, value)) = map.shift_remove_entry(name) {
                map.insert(key, value);
            }
        }
    }
}

pub(super) fn fields(shape: &mut Value) {
    order(shape, FIELDS);
    anchors(shape);
    if let Some(paths) = shape.get_mut("subpaths").and_then(Value::as_array_mut) {
        for path in paths {
            anchors(path);
            order(path, &["nodes", "closed", "fill"]);
        }
    }
    if let Some(points) = shape.get_mut("widthPoints").and_then(Value::as_array_mut) {
        for point in points {
            order(point, &["id", "contour", "position", "width", "slope"]);
        }
    }
    if let Some(connector) = shape.get_mut("connector") {
        order(connector, &["from", "to"]);
    }
    if let Some(network) = shape.get_mut("network") {
        order(
            network,
            &["vertices", "edges", "unfilledRegions", "regionFills"],
        );
        if let Some(edges) = network.get_mut("edges").and_then(Value::as_array_mut) {
            for edge in edges {
                order(edge, &["id", "start", "end", "outgoing", "incoming"]);
            }
        }
    }
}
