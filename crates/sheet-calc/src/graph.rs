use crate::Area;
use std::collections::HashMap;

type Tile = (usize, usize);
type Edges = Vec<(Area, usize)>;

/// Point reads use the dense grid. A rectangular read touches at most four
/// tiles at its scale even if its final row is far beyond the current grid.
#[derive(Default)]
pub(crate) struct Graph {
    width: usize,
    crowded: bool,
    points: Vec<Vec<usize>>,
    ranges: HashMap<Tile, HashMap<Tile, Edges>>,
}

impl Graph {
    // Removing edges one at a time from long reader lists can be quadratic
    // when a whole column switches to another common input.
    pub fn can_patch(&self) -> bool {
        !self.crowded
    }

    pub fn reset(&mut self, height: usize, width: usize) {
        self.crowded = false;
        self.width = width;
        self.points.resize_with(height * width, Vec::new);
        for p in &mut self.points {
            p.clear();
        }
        self.ranges.clear();
    }

    pub fn replace(&mut self, owner: usize, old: &[Area], new: &[Area]) {
        for &area in old {
            self.edge(area, owner, false);
        }
        for &area in new {
            self.edge(area, owner, true);
        }
    }

    fn edge(&mut self, a: Area, owner: usize, insert: bool) {
        if a.single() && a.left < self.width && a.top < self.points.len() / self.width {
            let point = &mut self.points[a.top * self.width + a.left];
            if insert {
                point.push(owner);
                self.crowded |= point.len() > 64;
            } else if let Some(i) = point.iter().position(|&key| key == owner) {
                point.swap_remove(i);
            }
            return;
        }
        let h = (a.bottom - a.top + 1).next_power_of_two();
        let w = (a.right - a.left + 1).next_power_of_two();
        let tiles = self.ranges.entry((h, w)).or_default();
        for r in a.top / h..=a.bottom / h {
            for c in a.left / w..=a.right / w {
                let edges = tiles.entry((r, c)).or_default();
                if insert {
                    edges.push((a, owner));
                    self.crowded |= edges.len() > 64;
                } else {
                    if let Some(i) = edges.iter().position(|e| *e == (a, owner)) {
                        edges.swap_remove(i);
                    }
                    if edges.is_empty() {
                        tiles.remove(&(r, c));
                    }
                }
            }
        }
        if tiles.is_empty() {
            self.ranges.remove(&(h, w));
        }
    }

    pub fn readers(&self, row: usize, col: usize, into: &mut Vec<usize>) {
        if col < self.width && row < self.points.len() / self.width {
            into.extend_from_slice(&self.points[row * self.width + col]);
        }
        for (&(h, w), tiles) in &self.ranges {
            if let Some(edges) = tiles.get(&(row / h, col / w)) {
                for &(area, owner) in edges {
                    if area.intersects(Area::point(row, col)) {
                        into.push(owner);
                    }
                }
            }
        }
    }
}

impl Graph {
    /// Switch to a summed-area table when many changed cells could traverse
    /// the same range edges. The snapshot only covers this wave of edits.
    pub fn batch(&self, keys: &[usize]) -> Option<Changes> {
        if self.ranges.is_empty() || keys.len() < 64 || keys.len() * 16 < self.points.len() {
            return None;
        }
        let pitch = self.width + 1;
        let height = self.points.len() / self.width;
        let mut counts = vec![0u32; (height + 1) * pitch];
        for &key in keys {
            counts[(key / self.width + 1) * pitch + key % self.width + 1] = 1;
        }
        for row in 1..=height {
            let mut total = 0;
            for i in row * pitch + 1..(row + 1) * pitch {
                total += counts[i];
                counts[i] = counts[i - pitch] + total;
            }
        }
        Some(Changes {
            counts,
            pitch,
            height,
        })
    }
}

pub(crate) struct Changes {
    counts: Vec<u32>,
    pitch: usize,
    height: usize,
}

impl Changes {
    pub fn intersects(&self, range: &Area) -> bool {
        let width = self.pitch - 1;
        if range.top >= self.height || range.left >= width {
            return false;
        }
        let top = range.top * self.pitch;
        let bottom = (range.bottom + 1).min(self.height) * self.pitch;
        let right = (range.right + 1).min(width);
        self.counts[bottom + right] - self.counts[bottom + range.left]
            > self.counts[top + right] - self.counts[top + range.left]
    }
}
