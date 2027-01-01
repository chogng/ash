//! Validate expanded contours on the public file boundary. Packed path sizes
//! and numeric controls are checked by the binary reader before expansion.
use std::collections::HashSet;

use serde_json::Value;

use super::{color, id, integer, nonnegative, only, unit};
use crate::scene::vector::Network;

pub(super) fn point(p: &Value) -> bool {
    p["x"].is_number() && p["y"].is_number() && p.as_object().is_some_and(|p| p.len() == 2)
}

fn vertex(v: &Value, controls: bool) -> bool {
    if point(v) {
        return !controls;
    }
    v["x"].is_number()
        && v["y"].is_number()
        && (!controls || point(&v["incoming"]) && point(&v["outgoing"]))
        && v.as_object().is_some_and(|m| {
            m.iter().all(|(key, value)| match key.as_str() {
                "x" | "y" => true,
                "outgoing" | "incoming" => controls,
                "cornerRadius" => nonnegative(value),
                "mirroring" => matches!(value.as_str(), Some("none" | "angle" | "angle-length")),
                "endpoint" => matches!(
                    value.as_str(),
                    Some(
                        "butt"
                            | "round"
                            | "square"
                            | "line-arrow"
                            | "triangle-arrow"
                            | "reverse-triangle"
                            | "diamond-arrow"
                            | "circle-arrow"
                    )
                ),
                _ => false,
            })
        })
}

fn contour(v: &Value, remaining: &mut usize) -> Option<()> {
    let nodes = v["nodes"].as_array()?;
    if !v["closed"].is_boolean()
        || !(2..=*remaining).contains(&nodes.len())
        || !nodes.iter().all(|p| vertex(p, true))
    {
        return None;
    }
    *remaining -= nodes.len();
    Some(())
}

fn network(v: &Value, widths: bool) -> Option<usize> {
    let vertices = v["vertices"].as_array()?;
    let edges = v["edges"].as_array()?;
    if !only(v, &["vertices", "edges", "unfilledRegions", "regionFills"])
        || !(2..=10000).contains(&vertices.len())
        || !vertices.iter().all(|p| vertex(p, false))
        || !(1..=10000).contains(&edges.len())
    {
        return None;
    }
    let mut ids = HashSet::with_capacity(edges.len());
    let mut rows = Vec::new();
    let max = (vertices.len() - 1) as f64;
    for edge in edges {
        if !only(edge, &["id", "start", "end", "incoming", "outgoing"])
            || !id(&edge["id"])
            || !ids.insert(edge["id"].as_str()?)
            || !integer(&edge["start"], 0., max)
            || !integer(&edge["end"], 0., max)
            || !point(&edge["incoming"])
            || !point(&edge["outgoing"])
        {
            return None;
        }
        let (a, b) = (edge["start"].as_f64()?, edge["end"].as_f64()?);
        if a == b {
            return None;
        }
        if widths {
            // The shared stroke walk needs only incidence, not Bézier coordinates.
            rows.push([a, b, 0., 0., 0., 0., 0., 0., 0., 0.]);
        }
    }
    let mut budget = edges.len() * 150;
    let mut region = |key: &str| {
        if key.len() > budget || !key.split(',').all(|s| ids.contains(s)) {
            return false;
        }
        budget -= key.len();
        true
    };
    if let Some(keys) = v.get("unfilledRegions") {
        let keys = keys.as_array()?;
        if keys.len() > 10000
            || !keys
                .iter()
                .all(|key| key.as_str().is_some_and(|s| s.len() <= 380000 && region(s)))
        {
            return None;
        }
    }
    if let Some(fills) = v.get("regionFills")
        && !fills
            .as_object()?
            .iter()
            .all(|(key, fill)| region(key) && color(fill))
    {
        return None;
    }
    // A stroke contains one length followed by one entry for each incident edge.
    Some(if widths {
        Network::new(vertices.len(), &rows).ok()?.strokes().len() - edges.len()
    } else {
        0
    })
}

fn widths(points: &Value, contours: usize) -> bool {
    let mut ids = HashSet::new();
    points.as_array().is_some_and(|items| {
        items.len() <= 1000
            && items.iter().all(|p| {
                only(p, &["id", "contour", "position", "width", "slope"])
                    && id(&p["id"])
                    && ids.insert(p["id"].as_str().unwrap())
                    && integer(&p["contour"], 0., contours as f64 - 1.)
                    && unit(&p["position"])
                    && p["width"]
                        .as_f64()
                        .is_some_and(|x| (0. ..=10000.).contains(&x))
                    && p.get("slope").is_none_or(Value::is_number)
            })
    })
}

pub(super) fn path(v: &Value) -> Option<()> {
    if !nonnegative(&v["strokeWidth"])
        || v.get("stroke").is_some_and(|x| !color(x))
        || v.get("cornerSmoothing").is_some_and(|x| !unit(x))
        || v.get("fillRule")
            .is_some_and(|x| !matches!(x.as_str(), Some("nonzero" | "evenodd")))
        || v.get("strokeCap")
            .is_some_and(|x| !matches!(x.as_str(), Some("butt" | "round" | "square")))
        || v.get("strokeAlignment")
            .is_some_and(|x| !matches!(x.as_str(), Some("center" | "inside" | "outside")))
        || v.get("strokeJoin")
            .is_some_and(|x| !matches!(x.as_str(), Some("miter" | "round" | "bevel")))
        || v.get("dashArray").is_some_and(|x| {
            !x.as_array().is_some_and(|a| {
                a.len() <= 32 && a.iter().all(|n| n.as_f64().is_some_and(|n| n >= 0.01))
            })
        })
    {
        return None;
    }
    if let Some(link) = v.get("connector")
        && (!only(link, &["from", "to"])
            || !id(&link["from"])
            || !id(&link["to"])
            || link["from"] == link["to"]
            || v.get("network").is_some()
            || v.get("subpaths").is_some()
            || v["closed"] != false)
    {
        return None;
    }
    let points = v.get("widthPoints");
    let count = if let Some(graph) = v.get("network") {
        if v.get("subpaths").is_some()
            || v.get("closed").is_some_and(|x| x != false)
            || v.get("nodes")
                .is_some_and(|nodes| !nodes.as_array().is_some_and(Vec::is_empty))
        {
            return None;
        }
        network(
            graph,
            points
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty()),
        )?
    } else {
        let mut remaining = 10000;
        contour(v, &mut remaining)?;
        let mut count = 1;
        if let Some(subpaths) = v.get("subpaths") {
            let paths = subpaths.as_array()?;
            if paths.len() > 1000 {
                return None;
            }
            for p in paths {
                if !only(p, &["nodes", "closed", "fill"])
                    || p.get("fill").is_some_and(|x| !color(x))
                {
                    return None;
                }
                contour(p, &mut remaining)?;
            }
            count += paths.len();
        }
        count
    };
    points
        .is_none_or(|points| widths(points, count))
        .then_some(())
}
