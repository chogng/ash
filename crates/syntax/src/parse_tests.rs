use super::*;

#[test]
fn parser_stops_reductions_and_backtracking_that_make_no_forward_progress() {
    let mut progress = ParseProgress::new(0);
    assert!(progress.advance(1_000).is_continue());
    for index in 1..MAX_STALLED_PARSE_CHECKS {
        // Alternating between positions must not replenish the work budget.
        assert!(progress.advance(999 + index % 2).is_continue());
    }
    assert!(progress.advance(1_000).is_break());
}

#[test]
fn forward_progress_replenishes_the_parse_budget() {
    let mut progress = ParseProgress::new(0);
    for offset in 1..10 {
        assert!(progress.advance(offset).is_continue());
        for _ in 1..MAX_STALLED_PARSE_CHECKS {
            assert!(progress.advance(offset).is_continue());
        }
    }
}

#[test]
fn cancelled_parse_releases_partial_state_before_parsing_different_text() {
    let mut parser = Parser::new();
    let _configuration = LanguageConfiguration::load(SyntaxLanguage::Javascript, &mut parser)
        .expect("JavaScript grammar");
    let interrupted = Rope::from_str(&"const unfinished = 1;\n".repeat(1_000));
    let mut cancel = |_: &ParseState| ControlFlow::Break(());
    assert!(matches!(
        parse_rope_with_options(
            &mut parser,
            &interrupted,
            None,
            ParseOptions::new().progress_callback(&mut cancel),
        ),
        Err(SyntaxError::ParseCancelled)
    ));

    let replacement = Rope::from_str("function recovered() { return 42; }\n");
    let tree = parse_rope(&mut parser, &replacement, None).expect("fresh parse after cancellation");
    assert!(!tree.root_node().has_error());
    assert_eq!(tree.root_node().end_byte(), replacement.len_bytes());
    assert_eq!(
        tree.root_node().named_child(0).unwrap().kind(),
        "function_declaration"
    );
}

#[test]
#[ignore = "Manual timing of a non-empty edit and propagation into a warm facts cache"]
fn visible_recovery_phase_probe() {
    use std::time::Instant;
    for size in [6343, 201040] {
        let text = (0..size)
            .map(|i| format!("const value{i} = {};", if i == 0 { size } else { i }))
            .collect::<Vec<_>>()
            .join("\n");
        let mut doc = SyntaxDocument::open_with_limits(
            SyntaxLanguage::Javascript,
            DocumentRevision::new(1),
            text,
            AnalysisLimits {
                max_document_bytes: 20 * 1024 * 1024,
                ..AnalysisLimits::default()
            },
        )
        .unwrap();
        doc.editor_facts(4, &|| false).unwrap();
        for i in 0..10 {
            let edit = if i % 2 == 0 {
                SyntaxEdit::insert(0, "x")
            } else {
                SyntaxEdit::delete(0..1)
            };
            let edits = [&edit];
            let start = Instant::now();
            let (text, edited_tree) = edit_input(&doc.text, &doc.tree, &edits, &|| false).unwrap();
            let edited = Instant::now();
            let tree =
                parse_cancellable(&mut doc.parser, &text, Some(&edited_tree), &|| false).unwrap();
            let parsed = ParsedEdit {
                text,
                edited_tree,
                tree,
            };
            let parsed_at = Instant::now();
            doc.editor_cache
                .get_mut()
                .apply_edits(&edits, &doc.text, parsed.edited_tree);
            let propagated = Instant::now();
            doc.text = parsed.text;
            doc.tree = parsed.tree;
            doc.injection_cache.get_mut().clear();
            doc.revision = DocumentRevision::new(i + 2);
            let committed = Instant::now();
            let (rows, _) = doc.editor_viewport(&[0..40], 4, &|| false).unwrap();
            assert_eq!(rows.len(), 40);
            let visible = Instant::now();
            doc.editor_facts(4, &|| false).unwrap();
            eprintln!(
                "lines={size} step={i} edit={:?} parse={:?} propagate={:?} commit={:?} viewport={:?} ready={:?} facts={:?}",
                edited - start,
                parsed_at - edited,
                propagated - parsed_at,
                committed - propagated,
                visible - committed,
                visible - start,
                visible.elapsed()
            );
        }
    }
}

#[path = "parser_audit.rs"]
mod audit;
