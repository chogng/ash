//! Preserve vertex and edge identities across junction edits. Only the host
//! assigns UUIDs to new segments and attaches styles to the returned slots.
use std::collections::HashMap;

use super::Edge;
use super::Network;
use super::Point;
use super::SceneError;
use super::at;
use super::distance;
use super::project_segment;
use crate::scene::split_cubic;

const LIMIT: usize = 10_000;

pub struct NetworkEdit {
    /// Original vertex slot to compacted slot.
    pub mapping: Vec<usize>,
    /// Original vertex (when retaining attributes) and final coordinates.
    pub vertices: Vec<(Option<usize>, Point)>,
    /// Original edge (when retaining its ID), endpoints and handles.
    pub edges: Vec<(Option<usize>, [usize; 2], [Point; 2])>,
    /// New boundary segments for each old edge, including shared overlaps.
    pub replacements: Vec<Vec<usize>>,
}

fn root(parents: &mut [usize], mut i: usize) -> usize {
    while parents[i] != i {
        parents[i] = parents[parents[i]];
        i = parents[i];
    }
    i
}

impl Edge {
    pub(super) fn split(self, mid: usize, t: f64) -> [Self; 2] {
        let [a, b, c, d, e, f, g] = split_cubic(self.curve, t);
        [
            Self {
                start: self.start,
                end: mid,
                curve: [a, b, c, d],
            },
            Self {
                start: mid,
                end: self.end,
                curve: [d, e, f, g],
            },
        ]
    }

    // The caller has already matched the unordered endpoints. A straight
    // overlap can have different control speeds after subdivision.
    fn equivalent(self, other: Self) -> bool {
        let [a, b, c, d] = self.curve;
        let [_, e, f, _] = if self.start == other.start {
            other
        } else {
            other.reverse()
        }
        .curve;
        (distance(b, e) < 1e-9 && distance(c, f) < 1e-9)
            || [b, c, e, f]
                .into_iter()
                .all(|p| project_segment(p, a, d)[1] < 1e-10)
    }
}

struct Junctions {
    points: Vec<Point>,
    sources: Vec<Option<usize>>,
    parents: Vec<usize>,
    cuts: Vec<Vec<(f64, usize)>>,
}

impl Junctions {
    fn new(network: &Network, points: &[Point]) -> Result<Self, SceneError> {
        if points.len() != network.vertices {
            return Err(SceneError::InvalidScene);
        }
        Ok(Self {
            points: points.to_vec(),
            sources: (0..points.len()).map(Some).collect(),
            parents: (0..points.len()).collect(),
            cuts: vec![Vec::new(); network.edges.len()],
        })
    }

    fn locate(&mut self, network: &Network, index: f64, time: f64) -> Result<usize, SceneError> {
        let i = index as usize;
        let edge = network.edges.get(i).ok_or(SceneError::InvalidScene)?;
        if index != i as f64 || !time.is_finite() {
            return Err(SceneError::InvalidScene);
        }
        if time <= 1e-8 {
            return Ok(edge.start);
        }
        if time >= 1. - 1e-8 {
            return Ok(edge.end);
        }
        if let Some(&(_, slot)) = self.cuts[i].iter().find(|(t, _)| (t - time).abs() < 1e-8) {
            return Ok(slot);
        }
        let slot = self.points.len();
        if slot >= LIMIT || network.edges.len() + slot - network.vertices >= LIMIT {
            return Err(SceneError::NetworkComplexity);
        }
        self.points.push(at(edge.curve, time));
        self.parents.push(slot);
        self.sources.push(None);
        self.cuts[i].push((time, slot));
        Ok(slot)
    }

    fn build(mut self, network: &Network, translate: bool) -> Result<NetworkEdit, SceneError> {
        let mut vertices = Vec::new();
        let mut mapping = vec![0; self.parents.len()];
        // The lowest slot represents each connected component.
        for i in 0..mapping.len() {
            let j = root(&mut self.parents, i);
            if i == j {
                mapping[i] = vertices.len();
                vertices.push((self.sources[i], self.points[i]));
            } else {
                mapping[i] = mapping[j];
            }
        }
        let mut edges = Vec::<(Option<usize>, Edge)>::new();
        let mut pairs = HashMap::<(usize, usize), Vec<usize>>::new();
        let mut replacements = vec![Vec::new(); network.edges.len()];
        for (i, mut edge) in network.edges.iter().copied().enumerate() {
            self.cuts[i].sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut previous = 0.;
            let mut source = Some(i);
            let mut add = |edge: Edge, id| {
                let pair = (edge.start.min(edge.end), edge.start.max(edge.end));
                let candidates = pairs.entry(pair).or_default();
                let index = candidates
                    .iter()
                    .copied()
                    .find(|&j| edge.equivalent(edges[j].1))
                    .unwrap_or_else(|| {
                        candidates.push(edges.len());
                        edges.push((id, edge));
                        edges.len() - 1
                    });
                replacements[i].push(index);
            };
            for cut in self.cuts[i].iter().copied().map(Some).chain([None]) {
                let mut segment = if let Some((t, slot)) = cut {
                    let [first, second] = edge.split(slot, (t - previous) / (1. - previous));
                    edge = second;
                    previous = t;
                    first
                } else {
                    edge
                };
                for (slot, end, handle) in [(&mut segment.start, 0, 1), (&mut segment.end, 3, 2)] {
                    let (original, point) = vertices[mapping[*slot]];
                    if translate && original != Some(*slot) {
                        segment.curve[handle] = [0, 1]
                            .map(|j| segment.curve[handle][j] + point[j] - segment.curve[end][j]);
                    }
                    segment.curve[end] = point;
                    *slot = mapping[*slot];
                }
                let id = source.take();
                if segment.start != segment.end {
                    add(segment, id);
                } else {
                    let [a, b, c, d] = segment.curve;
                    if distance(a, b) + distance(d, c) >= 1e-10 {
                        // A curved self-loop needs a second editable anchor.
                        let [first, second] = segment.split(vertices.len(), 0.5);
                        vertices.push((None, first.curve[3]));
                        add(first, id);
                        add(second, None);
                    }
                }
            }
        }
        if vertices.len() > LIMIT || edges.len() > LIMIT {
            return Err(SceneError::NetworkComplexity);
        }
        mapping.truncate(network.vertices);
        Ok(NetworkEdit {
            mapping,
            vertices,
            replacements,
            edges: edges
                .into_iter()
                .map(|(id, e)| (id, [e.start, e.end], [e.curve[1], e.curve[2]]))
                .collect(),
        })
    }
}

impl Network {
    /// Join selected vertices, carrying their incident handles to the anchor.
    pub fn merge(
        &self,
        points: &[Point],
        selected: &[u32],
        target: Option<u32>,
    ) -> Result<Option<NetworkEdit>, SceneError> {
        let mut graph = Junctions::new(self, points)?;
        let slots: Vec<_> = selected
            .iter()
            .map(|&i| i as usize)
            .filter(|&i| i < self.vertices)
            .collect();
        if slots.len() < 2 {
            return Ok(None);
        }
        let keep = *slots.iter().min().ok_or(SceneError::InvalidScene)?;
        let source = target.map(|i| i as usize);
        graph.sources[keep] = source;
        graph.points[keep] = if let Some(i) = source {
            *points.get(i).ok_or(SceneError::InvalidScene)?
        } else {
            [0, 1].map(|axis| {
                slots
                    .iter()
                    .map(|&i| points[i][axis] / slots.len() as f64)
                    .sum()
            })
        };
        for i in slots {
            graph.parents[i] = keep;
        }
        graph.build(self, true).map(Some)
    }

    /// Each crossing supplies two pairs of edge index and cubic parameter.
    pub fn intersect(
        &self,
        points: &[Point],
        hits: &[[f64; 4]],
    ) -> Result<NetworkEdit, SceneError> {
        let mut graph = Junctions::new(self, points)?;
        for &[first, t, second, u] in hits {
            let a = graph.locate(self, first, t)?;
            let b = graph.locate(self, second, u)?;
            let a = root(&mut graph.parents, a);
            let b = root(&mut graph.parents, b);
            graph.parents[a.max(b)] = a.min(b);
        }
        graph.build(self, false)
    }
}
