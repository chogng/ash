//! Versioned patches between two immutable structure snapshots.
use super::{
    EditorDiagnostic, EditorFacts, EditorFactsDelta, EditorFactsSplice, EditorFold, NodeFacts,
    SyntaxDiagnosticKind, child_boundary, shift_row,
};
use std::sync::Arc;
use tree_sitter::Point;

impl EditorFacts {
    pub(crate) fn tab_size(&self) -> usize {
        self.tab_size
    }

    pub fn revision(&self) -> crate::DocumentRevision {
        self.revision
    }

    /// Edits describe the consumer's base followed by descending replacements
    /// in each intermediate version, using zero-based UTF-16 positions.
    pub fn delta(&self, previous: Option<&Self>, edits: &[[usize; 6]]) -> EditorFactsDelta {
        let mut prefix = 0;
        let mut suffix = 0;
        if let Some(previous) = previous {
            // An insertion exactly on a cached range boundary has right affinity
            // in the editor. Include touching subtrees even when their IDs survive.
            // Positions from any intermediate revision differ from base rows by
            // at most the sum of row deltas; this envelope is conservative.
            let movement = edits.iter().map(|e| e[4].abs_diff(e[2])).sum::<usize>();
            let dirty = edits.iter().map(|e| e[0]).min().map(|start| {
                start.saturating_sub(movement)
                    ..=edits
                        .iter()
                        .map(|e| e[2].max(e[4]))
                        .max()
                        .unwrap()
                        .saturating_add(movement)
            });
            let root = previous.tree.root_node();
            let unsafe_nodes = if let Some(first) = edits.first().filter(|first| {
                edits
                    .iter()
                    .all(|edit| edit[0] == first[0] && edit[2] == first[0] && edit[4] == first[0])
            }) {
                // Keep a minified line incremental too. Intermediate columns can
                // move by at most the total inserted/deleted UTF-16 width.
                let movement = edits
                    .iter()
                    .map(|edit| edit[5].abs_diff(edit[3]))
                    .sum::<usize>();
                let start = [
                    first[0],
                    edits
                        .iter()
                        .map(|edit| edit[1])
                        .min()
                        .unwrap()
                        .saturating_sub(movement),
                ];
                let end = [
                    first[0],
                    edits
                        .iter()
                        .map(|edit| edit[3].max(edit[5]))
                        .max()
                        .unwrap()
                        .saturating_add(movement),
                ];
                child_boundary(root, |node| {
                    previous.utf16_point(node.end_position()) < start
                })..child_boundary(root, |node| {
                    previous.utf16_point(node.start_position()) <= end
                })
            } else {
                dirty
                    .map(|rows| {
                        child_boundary(root, |node| node.end_position().row < *rows.start())
                            ..child_boundary(root, |node| node.start_position().row <= *rows.end())
                    })
                    .unwrap_or(0..0)
            };
            if let Some(change) = &self.change {
                if change.base == previous.revision {
                    prefix = change.left.min(unsafe_nodes.start);
                    suffix = (previous.nodes.len() - change.old_right)
                        .min(previous.nodes.len() - unsafe_nodes.end);
                    // The cache proved these outside intervals unchanged. Only
                    // included boundary neighbors need identity comparisons.
                    debug_assert_eq!(
                        previous.nodes.len() - change.old_right,
                        self.nodes.len() - change.right
                    );
                }
            }
            while prefix < previous.nodes.len().min(self.nodes.len()) - suffix
                && !unsafe_nodes.contains(&prefix)
                && Arc::ptr_eq(&previous.nodes[prefix], &self.nodes[prefix])
            {
                prefix += 1;
            }
            while suffix < (previous.nodes.len() - prefix).min(self.nodes.len() - prefix) {
                let old = previous.nodes.len() - suffix - 1;
                let new = self.nodes.len() - suffix - 1;
                if unsafe_nodes.contains(&old)
                    || !Arc::ptr_eq(&previous.nodes[old], &self.nodes[new])
                {
                    break;
                }
                suffix += 1;
            }
        }
        let symbols = self.node_splice(
            (prefix, suffix, self.limits.max_symbols),
            (
                self.offsets.last().unwrap().0,
                previous.map_or(0, |facts| facts.offsets.last().unwrap().0),
                self.offsets[prefix].0,
                self.offsets.last().unwrap().0 - self.offsets[self.nodes.len() - suffix].0,
            ),
            |node| &node.symbols,
            |symbol, origin| {
                let mut symbol = symbol.clone();
                place_range(&mut symbol.range, origin);
                place_range(&mut symbol.selection_range, origin);
                symbol
            },
        );
        let diagnostics_full = self.tree.root_node().is_error()
            || previous.is_some_and(|facts| facts.tree.root_node().is_error());
        let mut diagnostics = self.node_splice(
            (
                if diagnostics_full { 0 } else { prefix },
                if diagnostics_full { 0 } else { suffix },
                self.limits.max_diagnostics,
            ),
            (
                self.offsets.last().unwrap().1,
                previous.map_or(0, |facts| facts.offsets.last().unwrap().1),
                self.offsets[if diagnostics_full { 0 } else { prefix }].1,
                if diagnostics_full {
                    0
                } else {
                    self.offsets.last().unwrap().1 - self.offsets[self.nodes.len() - suffix].1
                },
            ),
            |node| &node.diagnostics,
            |diagnostic, origin| {
                let mut diagnostic = diagnostic.clone();
                place_range(&mut diagnostic.range, origin);
                diagnostic
            },
        );
        if diagnostics_full {
            if let Some(previous) = previous {
                diagnostics.delete_count = (previous.offsets.last().unwrap().1
                    + usize::from(previous.tree.root_node().is_error()))
                .min(self.limits.max_diagnostics);
            }
            if self.tree.root_node().is_error() && self.limits.max_diagnostics > 0 {
                let root = self.tree.root_node();
                let end = root.end_position();
                diagnostics.items.insert(
                    0,
                    EditorDiagnostic {
                        kind: SyntaxDiagnosticKind::Error,
                        range: [
                            root.start_position().row,
                            self.text
                                .line(root.start_position().row)
                                .byte_slice(..root.start_position().column)
                                .len_utf16_cu(),
                            end.row,
                            self.text
                                .line(end.row)
                                .byte_slice(..end.column)
                                .len_utf16_cu(),
                        ],
                    },
                );
                diagnostics.items.truncate(self.limits.max_diagnostics);
            }
        }
        let old_folds = previous
            .map(|facts| facts.folds.as_slice())
            .unwrap_or_default();
        // Consumers move ranges inside a multiline replacement even when its
        // line count is unchanged. Such edits still need a correcting patch.
        let folds = if previous.is_some_and(|facts| Arc::ptr_eq(&facts.folds, &self.folds))
            && edits
                .iter()
                .all(|edit| edit[0] == edit[2] && edit[2] == edit[4])
        {
            EditorFactsSplice {
                start: old_folds.len(),
                delete_count: 0,
                items: Vec::new(),
            }
        } else {
            // Row-changing edits affect suffix coordinates. Compare them lazily;
            // do not clone and rewrite the entire acknowledged facts snapshot.
            let shifted = |fold: &EditorFold| {
                let mut fold = fold.clone();
                for edit in edits {
                    fold.start_line_index = shift_row(fold.start_line_index, *edit);
                    fold.end_line_index = shift_row(fold.end_line_index, *edit);
                }
                fold
            };
            let start = old_folds
                .iter()
                .zip(self.folds.iter())
                .take_while(|(old, new)| shifted(old) == **new)
                .count();
            let end = old_folds[start..]
                .iter()
                .rev()
                .zip(self.folds[start..].iter().rev())
                .take_while(|(old, new)| shifted(old) == **new)
                .count();
            EditorFactsSplice {
                start,
                delete_count: old_folds.len() - start - end,
                items: self.folds[start..self.folds.len() - end].to_vec(),
            }
        };
        EditorFactsDelta {
            symbols,
            folds,
            diagnostics,
        }
    }

    fn utf16_point(&self, point: Point) -> [usize; 2] {
        if point.column == 0 {
            return [point.row, 0];
        }
        [
            point.row,
            self.text
                .line(point.row)
                .byte_slice(..point.column)
                .len_utf16_cu(),
        ]
    }

    fn node_splice<T: Clone>(
        &self,
        (prefix, mut suffix, limit): (usize, usize, usize),
        (total, old_total, prefix_count, suffix_count): (usize, usize, usize, usize),
        values: impl Fn(&NodeFacts) -> &[T],
        place: impl Fn(&T, [usize; 2]) -> T,
    ) -> EditorFactsSplice<T> {
        if total == 0 {
            return EditorFactsSplice {
                start: 0,
                delete_count: old_total.min(limit),
                items: Vec::new(),
            };
        }
        let start = prefix_count.min(limit);
        let old_len = old_total.min(limit);
        // A cap can cut a shared subtree at different items after an insertion.
        // Preserve the common prefix, but include the bounded tail in that case.
        if old_total >= limit || total >= limit {
            suffix = 0;
        }
        let end = if suffix == 0 { 0 } else { suffix_count };
        let mut items = Vec::new();
        let root = self.tree.root_node();
        let mut cursor = root.walk();
        let mut children = root.children(&mut cursor);
        let full = prefix == 0 && suffix == 0;
        let mut next_child = 0;
        for index in prefix..self.nodes.len() - suffix {
            if start + items.len() == limit {
                break;
            }
            let node_values = values(&self.nodes[index]);
            if node_values.is_empty() {
                continue;
            }
            // Full requests walk siblings once; local patches use indexed access
            // and never walk the prefix to reach an edit near EOF.
            let node = if full {
                let node = children.nth(index - next_child).unwrap();
                next_child = index + 1;
                node
            } else {
                root.child(index as u32).unwrap()
            };
            let origin = self.utf16_point(node.start_position());
            items.extend(
                node_values
                    .iter()
                    .take(limit - start - items.len())
                    .map(|item| place(item, origin)),
            );
        }
        EditorFactsSplice {
            start,
            delete_count: old_len - start - end,
            items,
        }
    }
}

fn place_range(range: &mut [usize; 4], origin: [usize; 2]) {
    for index in [0, 2] {
        if range[index] == 0 {
            range[index + 1] += origin[1];
        }
        range[index] += origin[0];
    }
}

// Tree-sitter's indexed child lookup avoids walking every sibling to locate an
// edit. Include touching children because names and error recovery can cross it.
