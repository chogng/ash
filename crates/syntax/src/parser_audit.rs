//! Manual audit. Never time a parse with Tree-sitter's per-event logger installed.
use super::*;
use std::time::Instant;
use tree_sitter::TreeCursor;

#[derive(Default, Debug)]
struct Work {
    incremental: usize,
    cold: usize,
    lex_bytes: usize,
    reuse: usize,
    reductions: usize,
    repeats: usize,
    mismatches: usize,
    changed: usize,
    fragile: usize,
    fragile_repeat: usize,
    rejected_leaf: usize,
    rejected_const: usize,
    scanner: usize,
}

fn trace(parser: &mut Parser, text: &Rope, old: &Tree) -> Work {
    // ASCII fixture only. Include skipped whitespace and repeated lexer visits.
    let work = std::rc::Rc::new(RefCell::new(Work::default()));
    let counts = work.clone();
    parser.set_logger(Some(Box::new(move |_, event| {
        let mut w = counts.borrow_mut();
        if event == "parse_after_edit" {
            w.incremental += 1;
        } else if event == "new_parse" {
            w.cold += 1;
        } else if event.starts_with("consume character:") || event.starts_with("skip character:") {
            w.lex_bytes += 1;
        } else if event.starts_with("reuse_node ") {
            w.reuse += 1;
        } else if event.starts_with("reduce sym:") {
            w.reductions += 1;
            if event.contains("repeat") {
                w.repeats += 1;
            }
        } else if event.starts_with("state_mismatch ") {
            w.mismatches += 1;
        } else if event.starts_with("cant_reuse_node_has_changes ") {
            w.changed += 1;
        } else if event.starts_with("cant_reuse_node_is_fragile ") {
            w.fragile += 1;
            w.fragile_repeat += usize::from(event.contains("repeat"));
        } else if event.starts_with("cant_reuse_node symbol:") {
            w.rejected_leaf += 1;
            w.rejected_const += usize::from(event.ends_with("first_leaf_symbol:const"));
        } else if event.starts_with("reusable_node_has_different_external_scanner_state ") {
            w.scanner += 1;
        }
    })));
    let replay = parse_rope(parser, text, Some(old));
    parser.set_logger(None);
    replay.unwrap();
    let result = std::rc::Rc::into_inner(work).unwrap().into_inner();
    assert_eq!((result.incremental, result.cold), (1, 0));
    result
}

fn advance(cursor: &mut TreeCursor<'_>) -> bool {
    if cursor.goto_first_child() {
        return true;
    }
    while !cursor.goto_next_sibling() {
        if !cursor.goto_parent() {
            return false;
        }
    }
    true
}

// Identifier extensions preserve shape. Walk all three trees together so
// the audit needs no allocation proportional to the number of public nodes.
fn compare(old: &Tree, new: &Tree, fresh: &Tree) -> usize {
    let (mut a, mut b, mut c) = (old.walk(), new.walk(), fresh.walk());
    let mut reused = 0;
    loop {
        let (prev, now, reference) = (a.node(), b.node(), c.node());
        assert_eq!(prev.kind_id(), now.kind_id());
        assert_eq!(prev.child_count(), now.child_count());
        reused += usize::from(prev.id() == now.id());
        assert_eq!(now.kind_id(), reference.kind_id());
        assert_eq!(now.child_count(), reference.child_count());
        assert_eq!(now.range(), reference.range());
        assert_eq!(b.field_id(), c.field_id());
        let more = advance(&mut b);
        assert_eq!(advance(&mut a), more);
        assert_eq!(advance(&mut c), more);
        if !more {
            return reused;
        }
    }
}

// Independently replay Tree::edit, excluding the clone and coordinate lookup.
fn tree_edit_us(doc: &SyntaxDocument, offset: usize) -> f64 {
    let mut tree = doc.tree.clone();
    let point = point_at(&doc.text, offset);
    let input = InputEdit {
        start_byte: offset,
        old_end_byte: offset,
        new_end_byte: offset + 1,
        start_position: point.into(),
        old_end_position: point.into(),
        new_end_position: advance_point(point, "x").into(),
    };
    let start = Instant::now();
    tree.edit(&input);
    ms(start) * 1000.0
}

fn inverse_cases(doc: &mut SyntaxDocument) {
    // The crate receives inverse text edits, not an editor history command.
    // Drop the baseline for Backspace, retain both snapshots for undo/redo.
    for retain in [false, true] {
        let mut snapshots = Vec::new();
        let mut cases = vec![("insert", SyntaxEdit::insert(11, "x"))];
        if retain {
            cases.push(("undo", SyntaxEdit::delete(11..12)));
            cases.push(("redo", SyntaxEdit::insert(11, "x")));
        } else {
            cases.push(("backspace", SyntaxEdit::delete(11..12)));
        }
        for (name, edit) in cases {
            let facts = doc.editor_facts(4, &|| false).unwrap();
            if retain {
                snapshots.push(facts);
            }
            let restore = doc.editor_cache.borrow().restored_tree(&[&edit]).is_some();
            let start = Instant::now();
            doc.update_edits(DocumentRevision::new(doc.revision.value() + 1), &[edit])
                .unwrap();
            let update_ms = ms(start);
            doc.editor_viewport(&[0..24], 4, &|| false).unwrap();
            eprintln!(
                "inverse={name} retain={retain} restored={restore} update_ms={update_ms:.3} ready_ms={:.3}",
                ms(start)
            );
            assert_eq!(restore, retain && name != "insert");
        }
    }
}

fn rss_kib() -> Option<usize> {
    let out = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()?;
    std::str::from_utf8(&out.stdout).ok()?.trim().parse().ok()
}

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

#[test]
#[ignore = "Manual Tree-sitter work counts and separate uninstrumented timings"]
fn parser_reuse_audit() {
    use SyntaxLanguage::{Javascript, Typescript};
    for (size, language, grouped, keyword) in [
        (201040, Javascript, false, "const"),
        (6343, Javascript, false, "const"),
        (201040, Javascript, true, "const"),
        (201040, Javascript, false, "var"),
        (201040, Typescript, false, "const"),
    ] {
        let control = grouped || keyword != "const" || language != Javascript;
        let mut source = String::new();
        for i in 0..size {
            if i != 0 {
                source.push('\n');
            }
            if grouped && i % 256 == 0 {
                source.push_str("{\n");
            }
            source.push_str(&format!(
                "{keyword} value{i} = {};",
                if i == 0 { size } else { i }
            ));
            if grouped && (i % 256 == 255 || i + 1 == size) {
                source.push_str("\n}");
            }
        }
        assert!(source.is_ascii());
        let limits = AnalysisLimits {
            max_document_bytes: 20 * 1024 * 1024,
            ..AnalysisLimits::default()
        };
        let before = rss_kib();
        let start = Instant::now();
        let mut doc =
            SyntaxDocument::open_with_limits(language, DocumentRevision::new(1), &source, limits)
                .unwrap();
        let open_ms = ms(start);
        let opened = rss_kib();
        let mut base = doc.editor_facts(4, &|| false).unwrap();
        eprintln!(
            "size={size} language={language:?} keyword={keyword} grouped={grouped} bytes={} open_ms={open_ms:.3} rss_kib_before={before:?} opened={opened:?} with_facts={:?}",
            source.len(),
            rss_kib()
        );
        // Control only. Production skips parsing a text-identical revision.
        let start = Instant::now();
        let noop = parse_rope(&mut doc.parser, &doc.text, Some(&doc.tree)).unwrap();
        let noop_ms = ms(start);
        drop(noop);
        eprintln!(
            "unchanged_ms={noop_ms:.3} {:?}",
            trace(&mut doc.parser, &doc.text, &doc.tree)
        );
        let positions = [
            ("identifier", source.find("value0").unwrap() + 5),
            ("continued", source.find("value0").unwrap() + 6),
            (
                "middle",
                source.find(&format!("value{}", size / 2)).unwrap() + 7,
            ),
            (
                "end",
                source.find(&format!("value{}", size - 1)).unwrap() + 8,
            ),
        ];
        for (index, (name, offset)) in positions.into_iter().enumerate() {
            if control && index > 0 {
                break;
            }
            let tree_us = tree_edit_us(&doc, offset);
            let edit = SyntaxEdit::insert(offset, "x");
            let edits = [&edit];
            assert!(doc.editor_cache.borrow().restored_tree(&edits).is_none());
            let started = Instant::now();
            let (text, shifted) = edit_input(&doc.text, &doc.tree, &edits, &|| false).unwrap();
            let edit_us = ms(started) * 1000.0;
            let start = Instant::now();
            let tree = parse_rope(&mut doc.parser, &text, Some(&shifted)).unwrap();
            let parse_ms = ms(start);

            let old = std::mem::replace(&mut doc.tree, tree);
            let start = Instant::now();
            doc.editor_cache
                .get_mut()
                .apply_edits(&edits, &doc.text, shifted.clone());
            let invalidate_us = ms(start) * 1000.0;
            doc.text = text;
            doc.injection_cache.get_mut().clear();
            doc.revision = DocumentRevision::new(index as u64 + 2);
            let start = Instant::now();
            let rows = doc.editor_viewport(&[0..24], 4, &|| false).unwrap();
            let viewport_ms = ms(start);
            let viewport_ready_ms = ms(started);
            let start = Instant::now();
            let facts = doc.editor_facts(4, &|| false).unwrap();
            let facts_ms = ms(start);
            let structure_ready_ms = ms(started);
            let published = rss_kib();
            let start = Instant::now();
            assert!(Arc::ptr_eq(
                &facts,
                &doc.editor_facts(4, &|| false).unwrap()
            ));
            let hit_us = ms(start) * 1000.0;
            let replaced = facts.audit_replaced(&base);
            base = facts;
            let start = Instant::now();
            let ranges = shifted.changed_ranges(&doc.tree).collect::<Vec<_>>();
            let diff_ms = ms(start);
            let total = doc.tree.root_node().descendant_count();

            let work = trace(&mut doc.parser, &doc.text, &shifted);
            source.insert(offset, 'x');
            assert_eq!(doc.text, source.as_str());
            let start = Instant::now();
            let mut parser = Parser::new();
            parser.set_language(&doc.tree.language()).unwrap();
            let init_us = ms(start) * 1000.0;
            let start = Instant::now();
            let fresh = parse_rope(&mut parser, &doc.text, None).unwrap();
            let cold_ms = ms(start);
            let reused = compare(&old, &doc.tree, &fresh);
            assert!(!doc.tree.root_node().has_error());
            assert_eq!(rows.0.len(), 24);
            eprintln!(
                "case={name} offset={offset} init_us={init_us:.2} tree_us={tree_us:.2} edit_us={edit_us:.2} parse_ms={parse_ms:.3} cold_ms={cold_ms:.3} invalidate_us={invalidate_us:.2} viewport_ms={viewport_ms:.3} viewport_ready_ms={viewport_ready_ms:.3} facts_ms={facts_ms:.3} structure_ready_ms={structure_ready_ms:.3} hit_us={hit_us:.2} replaced={replaced} diff_ms={diff_ms:.3} ranges={} total={total} reused={reused} new={} published_rss_kib={published:?} {work:?}",
                ranges.len(),
                total - reused
            );
        }
        drop(base);
        if !control {
            let reference =
                SyntaxDocument::open_with_limits(language, doc.revision, &source, limits).unwrap();
            for row in (0..doc.line_count()).step_by(4096) {
                let rows = row..(row + 4096).min(doc.line_count());
                let actual = doc.editor_highlight(rows.clone(), &|| false).unwrap();
                let expected = reference.editor_highlight(rows.clone(), &|| false).unwrap();
                assert_eq!(actual.len(), rows.len());
                assert!(actual == expected, "highlight mismatch in {rows:?}");
            }
            eprintln!("verified_token_lines={}", doc.line_count());
            drop(reference);
            inverse_cases(&mut doc);
        }
    }
}
