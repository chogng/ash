//! Stable identity for local edits and simplification. The host assigns IDs
//! only to new edges and copies opaque endpoint attributes by source slot.
use super::Edge;
use super::Network;
use super::NetworkEdit;
use super::Point;
use super::SceneError;
use super::mirror;
use crate::scene::contour::Handles;

impl Network {
    fn edit(&self, points: &[Point]) -> Result<NetworkEdit, SceneError> {
        if points.len() != self.vertices {
            return Err(SceneError::InvalidScene);
        }
        Ok(NetworkEdit {
            mapping: (0..self.vertices).collect(),
            vertices: points
                .iter()
                .enumerate()
                .map(|(i, p)| (Some(i), *p))
                .collect(),
            edges: self
                .edges
                .iter()
                .enumerate()
                .map(|(i, e)| (Some(i), [e.start, e.end], [e.curve[1], e.curve[2]]))
                .collect(),
            replacements: (0..self.edges.len()).map(|i| vec![i]).collect(),
        })
    }

    /// Each record identifies a changed vertex or incident control. Moving a
    /// single anchor never needs to rebuild unrelated edges or face keys.
    pub fn translated(
        &self,
        points: &[Point],
        selected: &[u32],
        delta: Point,
    ) -> Result<Vec<f64>, SceneError> {
        if points.len() != self.vertices {
            return Err(SceneError::InvalidScene);
        }
        let mut output = Vec::new();
        let mut moving = vec![false; self.vertices];
        let mut emit = |i: usize, field: f64, [x, y]: Point| {
            output.extend([i as f64, field, x + delta[0], y + delta[1]])
        };
        for &v in selected {
            if let Some(flag) = moving.get_mut(v as usize)
                && !*flag
            {
                *flag = true;
                emit(v as usize, 0., points[v as usize]);
            }
        }
        for (i, edge) in self.edges.iter().enumerate() {
            if moving[edge.start] {
                emit(i, 1., edge.curve[1]);
            }
            if moving[edge.end] {
                emit(i, 2., edge.curve[2]);
            }
        }
        Ok(output)
    }

    pub fn split_edge(
        &self,
        points: &[Point],
        index: usize,
        t: f64,
    ) -> Result<NetworkEdit, SceneError> {
        let edge = self.edges.get(index).ok_or(SceneError::InvalidScene)?;
        if !(0. ..=1.).contains(&t) {
            return Err(SceneError::InvalidScene);
        }
        if points.len() >= 10000 || self.edges.len() >= 10000 {
            return Err(SceneError::NetworkComplexity);
        }
        let mut edit = self.edit(points)?;
        let [first, second] = edge.split(self.vertices, t);
        edit.vertices.push((None, first.curve[3]));
        edit.edges[index] = (
            Some(index),
            [first.start, first.end],
            [first.curve[1], first.curve[2]],
        );
        edit.replacements[index].push(edit.edges.len());
        edit.edges.push((
            None,
            [second.start, second.end],
            [second.curve[1], second.curve[2]],
        ));
        Ok(edit)
    }

    pub fn connect(
        &self,
        points: &[Point],
        start: usize,
        end: usize,
    ) -> Result<Option<NetworkEdit>, SceneError> {
        if start == end {
            return Ok(None);
        }
        if self.edges.len() >= 10000 {
            return Err(SceneError::NetworkComplexity);
        }
        let a = *points.get(start).ok_or(SceneError::InvalidScene)?;
        let b = *points.get(end).ok_or(SceneError::InvalidScene)?;
        let mut incident = self.incident(start);
        let handle = match (incident.next(), incident.next()) {
            (Some((_, edge)), None) => edge.curve[1],
            _ => a,
        };
        let mut edit = self.edit(points)?;
        edit.edges.push((
            None,
            [start, end],
            [[2. * a[0] - handle[0], 2. * a[1] - handle[1]], b],
        ));
        Ok(Some(edit))
    }

    fn incident(&self, v: usize) -> impl Iterator<Item = (usize, Edge)> + '_ {
        self.edges.iter().enumerate().filter_map(move |(i, e)| {
            if e.start == v {
                Some((i, *e))
            } else if e.end == v {
                Some((i, e.reverse()))
            } else {
                None
            }
        })
    }

    /// Keep the first edge on its original vertex. Each additional incident
    /// edge gets a distinct copy of the same anchor, including its attributes.
    pub fn cut(&self, points: &[Point], slot: usize) -> Result<NetworkEdit, SceneError> {
        let mut edit = self.edit(points)?;
        for (i, _) in self.incident(slot).skip(1) {
            let next = edit.vertices.len();
            if next >= 10000 {
                return Err(SceneError::NetworkComplexity);
            }
            edit.vertices.push((Some(slot), points[slot]));
            let ends = &mut edit.edges[i].1;
            for end in ends {
                if *end == slot {
                    *end = next;
                }
            }
        }
        Ok(edit)
    }

    /// Emit the same sparse control patches as a translation. Build the
    /// incident edge pairs once even when every vertex is selected.
    pub fn handles(&self, selected: &[u32], mode: Handles) -> Vec<f64> {
        if mode == Handles::Free {
            return Vec::new();
        }
        let mut incident = vec![None; self.vertices];
        let mut edits = Vec::new();
        for &i in selected {
            if let Some(entry) = incident.get_mut(i as usize) {
                *entry = Some((0usize, [0usize; 2]));
            }
        }
        for (i, e) in self.edges.iter().enumerate() {
            for (v, k) in [(e.start, 1), (e.end, 2)] {
                let Some((degree, pair)) = &mut incident[v] else {
                    continue;
                };
                if mode == Handles::Corner {
                    let [x, y] = if k == 1 { e.curve[0] } else { e.curve[3] };
                    edits.extend([i as f64, f64::from(k), x, y]);
                } else {
                    if let Some(slot) = pair.get_mut(*degree) {
                        *slot = i;
                    }
                    *degree += 1;
                }
            }
        }
        for (v, entry) in incident.into_iter().enumerate() {
            let Some((2, [a, b])) = entry else {
                continue;
            };
            let from = |i: usize| {
                let edge = self.edges[i];
                if edge.start == v {
                    (1., edge.curve[0], edge.curve[3])
                } else {
                    (2., edge.curve[3], edge.curve[0])
                }
            };
            let (ka, p, l) = from(a);
            let (kb, _, r) = from(b);
            let [dx, dy] = [0, 1].map(|j| (r[j] - l[j]) / 6.);
            edits.extend([
                a as f64,
                ka,
                p[0] - dx,
                p[1] - dy,
                b as f64,
                kb,
                p[0] + dx,
                p[1] + dy,
            ]);
        }
        edits
    }

    /// Only a degree-two vertex has an unambiguous opposite handle.
    pub fn opposite(
        &self,
        index: usize,
        outgoing: bool,
        target: Point,
        size: Point,
        equal: bool,
    ) -> Result<Option<[f64; 4]>, SceneError> {
        let edge = self.edges.get(index).ok_or(SceneError::InvalidScene)?;
        let v = if outgoing { edge.start } else { edge.end };
        let mut others = self.incident(v).filter(|(i, _)| *i != index);
        let Some((i, other)) = others.next() else {
            return Ok(None);
        };
        if others.next().is_some() {
            return Ok(None);
        }
        let [x, y] = mirror(other.curve[0], target, other.curve[1], size, equal);
        Ok(Some([i as f64, f64::from(self.edges[i].start == v), x, y]))
    }

    pub fn remove(
        &self,
        points: &[Point],
        vertices: &[u32],
        edge: Option<usize>,
    ) -> Result<Option<NetworkEdit>, SceneError> {
        if let Some(i) = edge
            && (self.edges.len() == 1 || i >= self.edges.len())
        {
            return Ok(None);
        }
        let mut edit = self.edit(points)?;
        for &v in vertices {
            if let Some(slot) = edit.mapping.get_mut(v as usize) {
                *slot = usize::MAX;
            }
        }
        edit.compact(|i| edge != Some(i));
        Ok(Some(edit))
    }

    pub fn simplified(
        self,
        points: &[Point],
        size: Point,
        tolerance: f64,
        heal: Option<&[u32]>,
    ) -> Result<Option<NetworkEdit>, SceneError> {
        let mut edit = self.edit(points)?;
        let merges = self.simplify(size, tolerance, heal);
        if merges.is_empty() {
            return Ok(None);
        }
        let mut targets: Vec<_> = (0..edit.edges.len()).collect();
        let (rows, _) = merges.as_chunks::<9>();
        for &[vertex, first, _, a, b, x, y, u, v] in rows {
            edit.mapping[vertex as usize] = usize::MAX;
            edit.edges[first as usize] = (
                Some(first as usize),
                [a as usize, b as usize],
                [[x, y], [u, v]],
            );
        }
        for &[_, first, second, ..] in rows.iter().rev() {
            targets[second as usize] = targets[first as usize];
        }
        edit.compact(|i| targets[i] == i);
        for (i, &target) in targets.iter().enumerate() {
            if target != i {
                edit.replacements[i] = edit.replacements[target].clone();
            }
        }
        Ok(Some(edit))
    }
}

impl NetworkEdit {
    fn compact(&mut self, keep: impl Fn(usize) -> bool) {
        let mut count = 0;
        self.vertices.retain(|(i, _)| {
            let slot = &mut self.mapping[i.unwrap()];
            if *slot == usize::MAX {
                return false;
            }
            *slot = count;
            count += 1;
            true
        });
        let mut count = 0;
        self.edges.retain_mut(|(source, ends, _)| {
            let i = source.unwrap();
            *ends = ends.map(|v| self.mapping[v]);
            if ends.contains(&usize::MAX) || !keep(i) {
                self.replacements[i].clear();
                return false;
            }
            self.replacements[i][0] = count;
            count += 1;
            true
        });
    }
}
