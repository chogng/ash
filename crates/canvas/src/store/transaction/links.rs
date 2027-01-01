//! Repair prototype links and route connectors in the final world coordinates.
use std::collections::HashMap;
use std::collections::HashSet;

use serde_json::Value;
use serde_json::json;

use super::Node;
use super::invalid;
use super::merge;
use super::preorder;
use crate::Error;
use crate::scene;
use crate::store::file::Root;

fn endpoint(world: &[f64], shapes: &Value, shape: &Value) -> Result<Vec<f64>, Error> {
    let mut result = world[1..6].to_vec();
    let path = if shape["kind"] == "group"
        && shape["children"]
            .as_array()
            .is_some_and(|children| children.len() == 2)
        && shape["children"][1]
            .as_str()
            .is_some_and(|id| shapes[id]["kind"] == "text")
    {
        &shapes[shape["children"][0].as_str().ok_or_else(invalid)?]
    } else {
        shape
    };
    if path["kind"] != "path"
        || path["closed"] != true
        || path["nodes"].as_array().is_none_or(Vec::is_empty)
    {
        return Ok(result);
    }
    let mut contours = vec![];
    let mut count = 0;
    for contour in std::iter::once(path).chain(path["subpaths"].as_array().into_iter().flatten()) {
        let nodes = contour["nodes"].as_array().ok_or_else(invalid)?;
        count += nodes.len();
        if count > 64 {
            return Ok(result);
        }
        contours.push(nodes.len() as f64);
        for node in nodes {
            for point in [node, &node["incoming"], &node["outgoing"]] {
                contours.extend([
                    point["x"].as_f64().ok_or_else(invalid)?,
                    point["y"].as_f64().ok_or_else(invalid)?,
                ]);
            }
        }
    }
    if shape["kind"] == "group" {
        for v in [
            &shape["contentWidth"],
            &shape["contentHeight"],
            &path["x"],
            &path["y"],
            &path["width"],
            &path["height"],
        ] {
            result.push(v.as_f64().ok_or_else(invalid)?);
        }
    } else {
        result.extend([1., 1., 0., 0., 1., 1.]);
    }
    result.extend(contours);
    Ok(result)
}

fn route(art: &mut Value, nodes: &[Node]) -> Result<(), Error> {
    let shapes = &art["objects"];
    let mut rows = Vec::with_capacity(nodes.len() * 7);
    let mut lookup = HashMap::new();
    for (i, node) in nodes.iter().enumerate() {
        let shape = &shapes[&node.id];
        if shape.get("connector").is_none() {
            lookup.insert(node.id.as_str(), i);
        }
        rows.push(node.parent.map_or(-1., |slot| slot as f64));
        for k in ["x", "y", "width", "height", "rotation"] {
            rows.push(shape[k].as_f64().ok_or_else(invalid)?);
        }
        rows.push(shape["contentWidth"].as_f64().unwrap_or(0.));
    }
    let frames = scene::resolve_frames(&rows).map_err(|_| invalid())?;
    let frames = frames.as_chunks::<7>().0;
    let mut removed = HashSet::new();
    for (i, node) in nodes.iter().enumerate() {
        let shapes = &art["objects"];
        let shape = &shapes[&node.id];
        let Some(connector) = shape.get("connector") else {
            continue;
        };
        if shape["closed"] == true
            || shape.get("network").is_some()
            || shape.get("subpaths").is_some()
        {
            // An editor can explicitly turn a connector into ordinary vector artwork.
            merge(&mut art["objects"][&node.id], json!({"connector":null}))?;
            continue;
        }
        let resolve = |key: &str| {
            connector[key]
                .as_str()
                .and_then(|id| lookup.get(id))
                .copied()
        };
        let (Some(a), Some(b)) = (resolve("from"), resolve("to")) else {
            removed.insert(node.id.as_str());
            continue;
        };
        let from = endpoint(&frames[a], shapes, &shapes[&nodes[a].id])?;
        let to = endpoint(&frames[b], shapes, &shapes[&nodes[b].id])?;
        let mut owner = Vec::new();
        if let Some(p) = node.parent {
            owner.extend(&frames[p][1..6]);
            owner.push(frames[i][6]);
        }
        let mut points = scene::connector_route(&from, &to, &owner).map_err(|_| invalid())?;
        let xy = points.as_chunks_mut::<2>().0;
        let [x, y, w, h] = scene::contour::normalize(xy);
        let old = shape["nodes"].as_array().ok_or_else(invalid)?;
        let anchors: Vec<_> = xy
            .iter()
            .enumerate()
            .map(|(slot, [x, y])| {
                let mut anchor =
                    json!({"x":x,"y":y,"incoming":{"x":x,"y":y},"outgoing":{"x":x,"y":y}});
                let prior = if slot == 0 {
                    old.first()
                } else if slot + 1 == xy.len() {
                    old.last()
                } else {
                    None
                };
                if let Some(tip) = prior.and_then(|v| v.get("endpoint")) {
                    anchor["endpoint"] = tip.clone();
                }
                anchor
            })
            .collect();
        merge(
            &mut art["objects"][&node.id],
            json!({"x":x,"y":y,"width":w,"height":h,"rotation":0,"nodes":anchors}),
        )?;
    }
    if !removed.is_empty() {
        for node in nodes.iter().rev() {
            let shape = &mut art["objects"][&node.id];
            let group = shape["kind"] == "group";
            if let Some(children) = shape.get_mut("children").and_then(Value::as_array_mut) {
                children.retain(|id| !id.as_str().is_some_and(|v| removed.contains(v)));
                if group && children.is_empty() {
                    removed.insert(&node.id);
                }
            }
        }
        art["roots"]
            .as_array_mut()
            .ok_or_else(invalid)?
            .retain(|id| !id.as_str().is_some_and(|v| removed.contains(v)));
        art["objects"]
            .as_object_mut()
            .ok_or_else(invalid)?
            .retain(|id, _| !removed.contains(id.as_str()));
    }
    Ok(())
}

pub(super) fn resolve(art: &mut Value, root: &Root) -> Result<(), Error> {
    let nodes = preorder(art)?;
    let shapes = &art["objects"];
    if nodes.iter().any(|node| {
        ["flowStart", "interactions", "textRuns"]
            .iter()
            .any(|k| shapes[&node.id].get(k).is_some())
    }) {
        let layers = nodes.iter().map(|node| {
            let s=&shapes[&node.id];
            let mut links=json!({});
            for k in ["flowStart","interactions","textRuns"] {
                if let Some(v)=s.get(k) {links[k]=v.clone();}
            }
            json!({"id":node.id,"sourceId":s["sourceId"],"frame":s["kind"]=="frame","parent":node.parent,
                "component":s["component"]["kind"],"instance":s.get("instance").is_some(),"links":links})
        }).collect::<Vec<_>>();
        let text =
            crate::store::links::reconcile(&Value::Array(layers).to_string(), root.link_layers())?;
        let patches: Vec<(String, Value)> = serde_json::from_str(&text).map_err(|_| invalid())?;
        for (id, patch) in patches {
            merge(&mut art["objects"][id], patch)?;
        }
    }
    if nodes
        .iter()
        .any(|node| art["objects"][&node.id].get("connector").is_some())
    {
        route(art, &nodes)?;
    }
    Ok(())
}
