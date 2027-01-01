//! Resolve a half-edge walk into authored anchors. Bridges keep their
//! handles in the face, but never contribute to the persisted paint key.
use std::collections::HashSet;

use anyhow::{Context, Result};
use ash_canvas::scene::vector::Network;
use serde_json::Value;

use super::{Contour, node, xy};

struct Graph<'a> {
    vertices: &'a [Value],
    edges: &'a [Value],
    degree: Vec<usize>,
}

impl<'a> Graph<'a> {
    fn side(&self, i: usize) -> (usize, usize, &'a Value, &'a Value) {
        let e = &self.edges[i / 2];
        let a = e["start"].as_f64().unwrap() as usize;
        let b = e["end"].as_f64().unwrap() as usize;
        if i % 2 == 0 {
            (a, b, &e["outgoing"], &e["incoming"])
        } else {
            (b, a, &e["incoming"], &e["outgoing"])
        }
    }

    fn walk(&self, sides: &[usize], closed: bool) -> Result<Contour<'a>> {
        let first = *sides.first().context("empty walk")?;
        let last = *sides.last().unwrap();
        let mut previous = self.side(last).3;
        let mut nodes = Vec::with_capacity(sides.len() + 1);
        for &i in sides {
            let (start, _, outgoing, incoming) = self.side(i);
            let p = &self.vertices[start];
            let a = if nodes.is_empty() && !closed {
                p
            } else {
                previous
            };
            nodes.push(node(p, a, outgoing)?);
            previous = incoming;
        }
        let mut item = Contour::new(nodes, closed);
        if !closed {
            let end = self.side(last).1;
            let p = &self.vertices[end];
            item.nodes.push(node(p, previous, p)?);
            item.tips = [self.side(first).0, end].map(|v| {
                if self.degree[v] == 1 {
                    self.vertices[v]["endpoint"].as_str()
                } else {
                    Some("butt")
                }
            });
        }
        Ok(item)
    }
}

pub(super) fn resolve<'a>(
    value: &'a Value,
    fills: &mut Vec<Contour<'a>>,
    strokes: &mut Vec<Contour<'a>>,
) -> Result<bool> {
    // The shared schema checked all indices, UUIDs, directions and limits.
    let vertices = value["vertices"].as_array().context("vertices")?;
    let edges = value["edges"].as_array().context("edges")?;
    let mut graph = Graph {
        vertices,
        edges,
        degree: vec![0; vertices.len()],
    };
    let mut rows = Vec::with_capacity(edges.len());
    for i in 0..edges.len() {
        let (start, end, a, b) = graph.side(2 * i);
        let [x, y] = xy(&vertices[start])?;
        let [u, v] = xy(&vertices[end])?;
        let [ax, ay] = xy(a)?;
        let [bx, by] = xy(b)?;
        rows.push([start as f64, end as f64, x, y, ax, ay, bx, by, u, v]);
        graph.degree[start] += 1;
        graph.degree[end] += 1;
    }
    let network = Network::new(vertices.len(), &rows)?;
    let runs = network.strokes();
    let mut run = runs.as_slice();
    while let Some((&n, tail)) = run.split_first() {
        let (sides, rest) = tail.split_at(n.unsigned_abs() as usize);
        strokes.push(graph.walk(
            &sides.iter().map(|i| *i as usize).collect::<Vec<_>>(),
            n < 0,
        )?);
        run = rest;
    }

    let regions = network.regions();
    let disabled = value["unfilledRegions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<HashSet<_>>();
    let mut faces = regions.rows.as_slice();
    let mut contours = vec![];
    let mut enabled = vec![];
    let mut colors = vec![];
    while !faces.is_empty() {
        let (boundary, rest) = faces[5..].split_at(faces[1] as usize);
        faces = rest;
        let mut ids = Vec::new();
        let mut sides = Vec::with_capacity(boundary.len());
        for &edge in boundary {
            let i = edge as i32;
            if i >= 0 {
                ids.push(edges[i as usize / 2]["id"].as_str().context("edge")?);
            }
            sides.push(if i < 0 { !i } else { i } as usize);
        }
        ids.sort_unstable();
        ids.dedup();
        let key = ids.join(",");
        enabled.push(u8::from(!disabled.contains(key.as_str())));
        colors.push(value["regionFills"][&key].as_str());
        contours.push(graph.walk(&sides, true)?);
    }
    let mut color = None;
    for index in regions.fills(&enabled)? {
        let hole = index < 0;
        let i = if hole { !index } else { index } as usize;
        let mut contour = contours[i].clone();
        if hole {
            contour.reverse();
        } else {
            color = colors[i];
        }
        contour.fill = color;
        fills.push(contour);
    }
    Ok(graph.degree.iter().all(|n| *n <= 2))
}
