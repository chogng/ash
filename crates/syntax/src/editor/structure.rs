//! Demand-driven document facts. Only publish a fully computed revision.
use super::super::{SyntaxDiagnostic, collect_symbols, syntax_range};
use super::{
    EditorDiagnostic, EditorFacts, EditorFold, EditorSymbol, FactChange, NodeFacts,
    SyntaxDiagnosticKind, SyntaxDocument, SyntaxError, SyntaxPoint, SyntaxRange, child_boundary,
    merge_dirty_ranges,
};
use std::cmp::Reverse;
use std::collections::{BTreeSet, HashMap};
use std::ops::Range;
use std::sync::Arc;
use tree_sitter::{Node, QueryCursor, StreamingIterator};

struct FactWindow {
    old: Range<usize>,
    new: Range<usize>,
}

impl SyntaxDocument {
    /// Rebuilds only the edited top-level interval. Unchanged facts retain their
    /// UTF-16 coordinates relative to the subtree and share storage with the
    /// consumer's acknowledged revision.
    pub fn editor_facts(
        &self,
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Arc<EditorFacts>, SyntaxError> {
        self.facts_with_units(tab_size, &[], cancelled)
    }

    pub(crate) fn facts_with_units(
        &self,
        tab_size: usize,
        units: &[crate::document::StatementUnit],
        cancelled: &impl Fn() -> bool,
    ) -> Result<Arc<EditorFacts>, SyntaxError> {
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        let input = self.query_input();
        let mut cache = self.editor_cache.borrow_mut();
        if cache
            .result
            .as_ref()
            .is_some_and(|facts| facts.revision == input.revision && facts.tab_size == tab_size)
        {
            return Ok(Arc::clone(cache.result.as_ref().unwrap()));
        }
        let root = input.root();
        let previous = cache.result.clone();
        let mut windows: Vec<FactWindow> = Vec::new();
        if let (Some(old), Some(tree)) = (&previous, &cache.tree) {
            let mut ranges = cache.dirty.clone();
            // Compare the last published facts tree, shifted through every edit,
            // with the current tree only when a structural consumer needs it.
            // Explicit edits also cover text changes with identical syntax.
            if cache.needs_tree_diff && !ranges.is_empty() {
                ranges.extend(
                    tree.changed_ranges(input.tree)
                        .map(|range| range.start_byte..range.end_byte),
                );
                merge_dirty_ranges(&mut ranges);
                if cancelled() {
                    return Err(SyntaxError::ParseCancelled);
                }
            }
            let old_root = tree.root_node();
            for range in ranges {
                let window = FactWindow {
                    old: child_boundary(old_root, |node| node.end_byte() < range.start)
                        .saturating_sub(1)
                        ..(child_boundary(old_root, |node| node.start_byte() <= range.end) + 1)
                            .min(old.nodes.len()),
                    new: child_boundary(root, |node| node.end_byte() < range.start)
                        .saturating_sub(1)
                        ..(child_boundary(root, |node| node.start_byte() <= range.end) + 1)
                            .min(root.child_count() as usize),
                };
                if let Some(last) = windows.last_mut().filter(|last| {
                    window.old.start <= last.old.end || window.new.start <= last.new.end
                }) {
                    last.old.end = last.old.end.max(window.old.end);
                    last.new.end = last.new.end.max(window.new.end);
                } else {
                    windows.push(window);
                }
            }
            let mut old_end = 0;
            let mut new_end = 0;
            let aligned = windows.iter().all(|window| {
                let aligned = window.old.start - old_end == window.new.start - new_end;
                old_end = window.old.end;
                new_end = window.new.end;
                aligned
            }) && old.nodes.len() - old_end == root.child_count() as usize - new_end;
            if !aligned {
                // Error recovery can join otherwise separate scopes. Fall back to
                // the enclosing root when sibling gaps no longer correspond.
                windows = vec![FactWindow {
                    old: 0..old.nodes.len(),
                    new: 0..root.child_count() as usize,
                }];
            }
        } else {
            windows.push(FactWindow {
                old: 0..0,
                new: 0..root.child_count() as usize,
            });
        }
        let left = windows.first().map_or_else(
            || previous.as_ref().map_or(0, |old| old.nodes.len()),
            |window| window.old.start,
        );
        let old_right = windows.last().map_or(left, |window| window.old.end);
        let right = windows.last().map_or(left, |window| window.new.end);
        let mut nodes = Vec::with_capacity(root.child_count() as usize);
        // A cursor retains its query allocations across sibling subtrees.
        let mut symbol_cursor = QueryCursor::new();
        let mut old_end = 0;
        for window in &windows {
            if let Some(old) = &previous {
                nodes.extend_from_slice(&old.nodes[old_end..window.old.start]);
            }
            let mut old_ids = None;
            let mut cursor = root.walk();
            let mut children = root.children(&mut cursor);
            let full = window.new.start == 0 && window.new.end == root.child_count() as usize;
            for index in window.new.clone() {
                if (index - window.new.start) % 128 == 0 && cancelled() {
                    return Err(SyntaxError::ParseCancelled);
                }
                let node = if full {
                    children.next().unwrap()
                } else {
                    root.child(index as u32).unwrap()
                };
                if let Ok(slot) = units.binary_search_by_key(&index, |unit| unit.index) {
                    let unit = &units[slot];
                    // A recovered error or a split declaration can have several
                    // children. Their ranges share the original slot's origin.
                    let mut combined = NodeFacts {
                        folds: Vec::new(),
                        symbols: Vec::new(),
                        diagnostics: Vec::new(),
                    };
                    let local = unit.local.tree.root_node();
                    for child in unit.children.clone() {
                        let facts = unit.local.collect_editor_node(
                            local.child(child).unwrap(),
                            node.start_position(),
                            &mut symbol_cursor,
                            cancelled,
                        )?;
                        combined.folds.extend(facts.folds);
                        combined.symbols.extend(facts.symbols);
                        combined.diagnostics.extend(facts.diagnostics);
                    }
                    nodes.push(Arc::new(combined));
                    continue;
                }
                let old = previous.as_ref().and_then(|old| {
                    let root = old.tree.root_node();
                    let ids = old_ids.get_or_insert_with(|| {
                        window
                            .old
                            .clone()
                            .map(|index| (root.child(index as u32).unwrap().id(), index))
                            .collect::<HashMap<_, _>>()
                    });
                    ids.get(&node.id()).map(|index| &old.nodes[*index])
                });
                let facts = if let Some(facts) = old {
                    Arc::clone(facts)
                } else if let Some(facts) = cache.pending.get(&node.id()) {
                    Arc::clone(facts)
                } else {
                    let facts = Arc::new(self.collect_editor_node(
                        node,
                        node.start_position(),
                        &mut symbol_cursor,
                        cancelled,
                    )?);
                    cache.pending.insert(node.id(), Arc::clone(&facts));
                    facts
                };
                nodes.push(facts);
            }
            old_end = window.old.end;
        }
        if let Some(old) = &previous {
            nodes.extend_from_slice(&old.nodes[old_end..]);
        }
        let line_folds = cache.lines.update(self, tab_size, cancelled)?;
        let parser_folds_unchanged = previous.as_ref().is_some_and(|old| {
            !cache.rows_moved
                && old.nodes.len() == nodes.len()
                && (left..right).all(|i| old.nodes[i].folds == nodes[i].folds)
        });
        let folds = if parser_folds_unchanged && Arc::ptr_eq(&line_folds, &cache.line_folds) {
            Arc::clone(&previous.as_ref().unwrap().folds)
        } else {
            let mut folds = Vec::new();
            let mut cursor = root.walk();
            for (tree_node, node) in root.children(&mut cursor).zip(&nodes) {
                if folds.len() == self.limits.max_folding_ranges {
                    break;
                }
                if node.folds.is_empty() {
                    continue;
                }
                let row = tree_node.start_position().row;
                folds.extend(
                    node.folds
                        .iter()
                        .take(self.limits.max_folding_ranges - folds.len())
                        .map(|fold| EditorFold {
                            start_line_index: row + fold.start_line_index,
                            end_line_index: row + fold.end_line_index,
                            kind: fold.kind,
                        }),
                );
            }
            let structural_starts = folds
                .iter()
                .map(|fold| fold.start_line_index)
                .collect::<BTreeSet<_>>();
            folds.extend(
                line_folds
                    .iter()
                    .filter(|fold| {
                        fold.kind == Some("region")
                            || !structural_starts.contains(&fold.start_line_index)
                    })
                    .cloned(),
            );
            folds.sort_by_key(|fold| (fold.start_line_index, Reverse(fold.end_line_index)));
            folds.dedup_by_key(|fold| fold.start_line_index);
            folds.truncate(self.limits.max_folding_ranges);
            Arc::new(folds)
        };
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        let mut offsets = Vec::with_capacity(nodes.len() + 1);
        if let Some(old) = &previous {
            offsets.extend_from_slice(&old.offsets[..=left]);
        } else {
            offsets.push((0, 0));
        }
        for node in &nodes[left..right] {
            let (symbols, diagnostics) = *offsets.last().unwrap();
            offsets.push((
                symbols + node.symbols.len(),
                diagnostics + node.diagnostics.len(),
            ));
        }
        if let Some(old) = &previous {
            let end = *offsets.last().unwrap();
            let old_end = old.offsets[old_right];
            if end == old_end {
                offsets.extend_from_slice(&old.offsets[old_right + 1..]);
            } else {
                offsets.extend(old.offsets[old_right + 1..].iter().map(
                    |(symbols, diagnostics)| {
                        (symbols - old_end.0 + end.0, diagnostics - old_end.1 + end.1)
                    },
                ));
            }
        }
        let change = previous.as_ref().map(|old| FactChange {
            base: old.revision,
            left,
            old_right,
            right,
        });
        let facts = Arc::new(EditorFacts {
            revision: input.revision,
            tab_size,
            tree: input.tree.clone(),
            text: input.text.clone(),
            nodes,
            folds,
            offsets,
            change,
            limits: self.limits,
        });
        cache.tree = Some(input.tree.clone());
        cache.result = Some(Arc::clone(&facts));
        cache.dirty.clear();
        cache.needs_tree_diff = false;
        cache.rows_moved = false;
        cache.pending.clear();
        cache.line_folds = line_folds;
        Ok(facts)
    }

    fn collect_editor_node(
        &self,
        root: Node<'_>,
        origin: tree_sitter::Point,
        symbol_cursor: &mut QueryCursor,
        cancelled: &impl Fn() -> bool,
    ) -> Result<NodeFacts, SyntaxError> {
        let mut folds = Vec::new();
        let mut diagnostics = Vec::new();
        let mut interrupted = false;
        let mut cursor = root.walk();
        loop {
            let node = cursor.node();
            if cancelled() {
                interrupted = true;
                break;
            }
            let multiline = node.end_position().row > node.start_position().row;
            // A valid single-line subtree cannot contain a fold or diagnostic.
            // Error recovery still descends through single-line and missing nodes.
            let descend = multiline || node.has_error();
            if (node.is_error() || node.is_missing())
                && diagnostics.len() < self.limits.max_diagnostics
            {
                diagnostics.push(SyntaxDiagnostic {
                    range: syntax_range(node),
                    kind: if node.is_missing() {
                        SyntaxDiagnosticKind::Missing
                    } else {
                        SyntaxDiagnosticKind::Error
                    },
                });
            }
            if descend && cursor.goto_first_child() {
                continue;
            }
            loop {
                if cursor.goto_next_sibling() {
                    break;
                }
                if !cursor.goto_parent() {
                    break;
                }
            }
            if cursor.node() == root {
                break;
            }
        }
        if interrupted {
            return Err(SyntaxError::ParseCancelled);
        }
        diagnostics
            .sort_by_key(|diagnostic| (diagnostic.range.bytes.start, diagnostic.range.bytes.end));
        let mut symbols = Vec::new();
        self.collect_structure(root, symbol_cursor, cancelled, 0, &mut folds, &mut symbols)?;
        symbols.sort_by_key(|symbol| {
            (
                symbol.selection_range.bytes.start,
                symbol.selection_range.bytes.end,
                symbol.kind,
            )
        });
        symbols.dedup();

        // Adjacent range/selection endpoints often share a line. Reuse its
        // Rope slice rather than seeking from the document root for each field.
        let input = self.query_input();
        let mut line: Option<(usize, ropey::RopeSlice<'_>)> = None;
        let mut column = |point: SyntaxPoint| {
            if point.column == 0 {
                return 0;
            }
            if line.as_ref().is_none_or(|(row, _)| *row != point.row) {
                line = Some((point.row, input.text.line(point.row)));
            }
            line.as_ref()
                .unwrap()
                .1
                .byte_slice(..point.column)
                .len_utf16_cu()
        };
        let origin_column = column(origin.into());
        let mut relative = |range: &SyntaxRange| {
            let mut point = |point: SyntaxPoint| {
                [
                    point.row - origin.row,
                    column(point)
                        - if point.row == origin.row {
                            origin_column
                        } else {
                            0
                        },
                ]
            };
            let start = point(range.start);
            let end = point(range.end);
            [start[0], start[1], end[0], end[1]]
        };
        Ok(NodeFacts {
            folds: folds
                .into_iter()
                .map(|fold| EditorFold {
                    start_line_index: fold.start_line_index - origin.row,
                    end_line_index: fold.end_line_index - origin.row,
                    kind: fold.kind,
                })
                .collect(),
            diagnostics: diagnostics
                .into_iter()
                .map(|diagnostic| EditorDiagnostic {
                    range: relative(&diagnostic.range),
                    kind: diagnostic.kind,
                })
                .collect(),
            symbols: symbols
                .into_iter()
                .map(|symbol| EditorSymbol {
                    range: relative(&symbol.range),
                    selection_range: relative(&symbol.selection_range),
                    name: symbol.name,
                    kind: symbol.kind,
                })
                .collect(),
        })
    }

    // Keep global coordinates until the host subtree cache makes them relative.
    // Embedded parsers read the same Rope and never include the host delimiters.
    fn collect_structure(
        &self,
        root: Node<'_>,
        cursor: &mut QueryCursor,
        cancelled: &impl Fn() -> bool,
        depth: usize,
        folds: &mut Vec<EditorFold>,
        symbols: &mut Vec<crate::DocumentSymbol>,
    ) -> Result<(), SyntaxError> {
        let input = self.query_input();
        let query = &input.configuration.folds;
        let mut captures = cursor.captures(query, root, input.source());
        while let Some((matched, index)) = captures.next() {
            if cancelled() {
                return Err(SyntaxError::ParseCancelled);
            }
            if folds.len() >= self.limits.max_folding_ranges {
                break;
            }
            let node = matched.captures[*index].node;
            let end = node.end_position();
            let end_row = end.row.saturating_sub(usize::from(end.column == 0));
            if end_row > node.start_position().row {
                folds.push(EditorFold {
                    start_line_index: node.start_position().row,
                    end_line_index: end_row,
                    kind: node
                        .kind()
                        .to_ascii_lowercase()
                        .contains("comment")
                        .then_some("comment"),
                });
            }
        }
        drop(captures);
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        symbols.extend(collect_symbols(
            cursor,
            &input.configuration.tags,
            root,
            input.text,
            self.limits.max_symbols.saturating_sub(symbols.len()),
        ));
        self.visit_injections(
            root,
            root.start_position().row..root.end_position().row + 1,
            cancelled,
            depth,
            &mut |child, _, _| {
                child.collect_structure(
                    child.query_input().root(),
                    cursor,
                    cancelled,
                    depth + 1,
                    folds,
                    symbols,
                )
            },
        )
    }
}
