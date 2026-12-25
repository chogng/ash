use super::*;

#[test]
fn shared_rope_facts_keep_dense_utf16_coordinates_after_edits() {
    let names = (0..200)
        .map(|index| format!("café{index}"))
        .collect::<Vec<_>>();
    let declarations = names
        .iter()
        .map(|name| format!("fn {name}() {{ \"中文😀\"; }}"))
        .collect::<Vec<_>>();
    let source = declarations
        .iter()
        .map(|line| format!("// 😀\r\n{line}\r\n"))
        .collect::<String>();
    let mut document =
        SyntaxSession::open_shared(SyntaxLanguage::Rust, DocumentRevision::new(1), &source)
            .unwrap();
    for shift in 0..2 {
        let facts = document.facts_delta(4, None, &|| false).unwrap();
        let symbols = facts.delta.symbols.items;
        assert_eq!(symbols.len(), names.len());
        for (index, symbol) in symbols.iter().enumerate() {
            let row = index * 2 + 1 + shift;
            assert_eq!(symbol.name, names[index]);
            assert_eq!(
                symbol.range,
                [row, 0, row, declarations[index].encode_utf16().count()]
            );
            assert_eq!(
                symbol.selection_range,
                [row, 3, row, 3 + symbol.name.encode_utf16().count()]
            );
        }
        if shift == 0 {
            document
                .update(
                    DocumentRevision::new(2),
                    &[SyntaxEdit::insert(0, "// inserted😀\r\n")],
                )
                .unwrap();
        }
    }
}

#[test]
fn an_unobserved_response_does_not_advance_the_consumers_base() {
    let rev = DocumentRevision::new;
    let mut session =
        SyntaxSession::open_shared(SyntaxLanguage::Rust, rev(1), "fn start() {}\n").unwrap();
    session.facts_delta(4, None, &|| false).unwrap();
    let base = Some((rev(1), 4));
    for next in [2, 3] {
        session
            .update(rev(next), &[SyntaxEdit::insert(0, "// 😀\n")])
            .unwrap();
        let patch = session.facts_delta(4, base, &|| false).unwrap();
        assert_eq!(patch.base_revision, Some(rev(1)));
        assert_eq!(patch.edits.len(), (next - 1) as usize);
    }
    let reset = session
        .facts_delta(4, Some((rev(1), 8)), &|| false)
        .unwrap();
    assert_eq!(reset.base_revision, None);
    assert!(reset.edits.is_empty());
}

#[test]
fn cancelled_parse_keeps_the_latest_text_and_skips_intermediate_trees() {
    let rev = DocumentRevision::new;
    let language = SyntaxLanguage::Javascript;
    let source = "const a = 1;\n".repeat(5000);
    let mut session =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(language, rev(1), &source).unwrap());
    session
        .update(rev(2), &[SyntaxEdit::insert(0, "/*😀")])
        .unwrap();
    let checks = std::cell::Cell::new(0);
    assert!(matches!(
        session.prepare(&|| {
            checks.set(checks.get() + 1);
            checks.get() >= 3
        }),
        Err(SyntaxError::ParseCancelled)
    ));
    assert_eq!(session.parsed.document().revision(), rev(1));
    assert_eq!(session.byte_offset_at_utf16_index(3), None);
    assert_eq!(session.byte_offset_at_utf16_index(4), Some(6));
    for version in 3..=100 {
        session
            .update(rev(version), &[SyntaxEdit::insert(2, "x")])
            .unwrap();
    }
    assert_eq!(session.changes.len(), 1);
    assert_eq!(session.parsed.document().revision(), rev(1));
    session
        .update(rev(101), &[SyntaxEdit::delete(0..104)])
        .unwrap();
    let parsed = session.prepare(&|| false).unwrap();
    assert_eq!(parsed.document().revision(), rev(101));
    assert_eq!(parsed.document().text(), source.as_str());
    assert!(session.changes.is_empty());
}

#[test]
fn scheduled_edits_match_cold_captures_across_multiline_boundaries() {
    let rev = DocumentRevision::new;
    let js = SyntaxLanguage::Javascript;
    for (language, source, prefix, suffix) in [
        (js, "const a = 1;\nconst b = 2;\n".repeat(10), "/*", "*/"),
        (js, "a😀".repeat(32768), "const s = \"", "\";"),
        (
            js,
            "hello\n${foo({x: `nested`})}\nworld".into(),
            "const s = `",
            "`;",
        ),
        (
            SyntaxLanguage::Markdown,
            "const a = 1;\n/* b */\n".into(),
            "```js\n",
            "```\n",
        ),
    ] {
        let mut session = ScheduledSyntaxSession::new(
            SyntaxSession::open_shared(language, rev(1), &source).unwrap(),
        );
        let mut expected = source;
        for (i, edits) in [
            vec![SyntaxEdit::insert(0, prefix)],
            vec![SyntaxEdit::insert(expected.len() + prefix.len(), suffix)],
            vec![
                SyntaxEdit::insert(0, "\n"),
                SyntaxEdit::insert(prefix.len(), "😀"),
            ],
            vec![
                SyntaxEdit::delete(0..1),
                SyntaxEdit::delete(1 + prefix.len()..5 + prefix.len()),
            ],
        ]
        .into_iter()
        .enumerate()
        {
            let revision = rev(i as u64 + 2);
            session.update(revision, &edits).unwrap();
            for edit in edits.iter().rev() {
                expected.replace_range(edit.range(), edit.replacement());
            }
            if i == 2 {
                continue;
            }
            let current = session.prepare(&|| false).unwrap().document();
            let cold = SyntaxDocument::open(language, revision, &expected).unwrap();
            let rows = 0..cold.line_count();
            assert_eq!(current.text(), expected.as_str());
            assert_eq!(
                current.editor_highlight(rows.clone(), &|| false).unwrap(),
                cold.editor_highlight(rows, &|| false).unwrap()
            );
        }
    }
}

#[test]
fn local_binding_viewport_defers_structure_until_requested() {
    let rev = DocumentRevision::new;
    for language in [SyntaxLanguage::Javascript, SyntaxLanguage::Typescript] {
        let mut text = "// 😀\r\nconst foo0 = () => call('💡');\r\nlet tail = {};\r\n".to_string();
        let mut session = ScheduledSyntaxSession::new(
            SyntaxSession::open_shared(language, rev(1), &text).unwrap(),
        );
        let baseline = session
            .prepare(&|| false)
            .unwrap()
            .facts_delta(4, None, &|| false)
            .unwrap();
        assert_eq!(baseline.delta.symbols.items[0].name, "foo0");
        let at = text.find("foo0").unwrap() + 3;
        for version in 2..=20 {
            session
                .update(rev(version), &[SyntaxEdit::insert(at, "x")])
                .unwrap();
            text.insert(at, 'x');
            let (rows, pairs, _) = session.query_viewport(&[0..4], 4, &|| false).unwrap();
            let cold = SyntaxDocument::open(language, rev(version), &text).unwrap();
            assert_eq!(
                (rows, pairs),
                cold.editor_viewport(&[0..4], 4, &|| false).unwrap()
            );
            assert_eq!(session.parsed.document().revision(), rev(1));
            assert_eq!(session.changes.len(), 1);
        }
        assert!(matches!(
            session.query_viewport(&[0..4], 4, &|| true),
            Err(SyntaxError::ParseCancelled)
        ));
        assert_eq!(session.parsed.document().revision(), rev(1));
        let current = session.prepare(&|| false).unwrap();
        assert_eq!(current.document().text(), text.as_str());
        assert_eq!(current.document().revision(), rev(20));
        let cold = SyntaxDocument::open(language, rev(20), &text).unwrap();
        let patch = current
            .facts_delta(4, Some((rev(1), 4)), &|| false)
            .unwrap();
        assert_eq!(patch.base_revision, Some(rev(1)));
        assert_eq!(
            patch.delta.symbols.items[0].name,
            format!("foo{}0", "x".repeat(19))
        );
        assert_eq!(
            patch.delta.symbols.items,
            cold.editor_facts(4, &|| false)
                .unwrap()
                .delta(None, &[])
                .symbols
                .items
        );
    }
}

#[test]
fn local_binding_falls_back_on_ambiguous_edits() {
    let rev = DocumentRevision::new;
    for (source, insert) in [
        ("const foo0 = 1;\nconst next = 2;", "/*"),
        ("const foo0 = 1;\nconst next = 2;", "\n"),
        ("const foo0 = 1;\nconst next = 2;", "😀"),
        ("const foo0 = 1\nconst next = 2;", "x"),
        ("const foo0 = 1;\nconst next = ;", "x"),
        ("function f(){ const foo0 = 1; }", "*/"),
        ("const foo0 = `line\nline`;", "x"),
    ] {
        let language = SyntaxLanguage::Javascript;
        let mut session = ScheduledSyntaxSession::new(
            SyntaxSession::open_shared(language, rev(1), source).unwrap(),
        );
        let at = source.find("foo0").unwrap() + 3;
        session
            .update(rev(2), &[SyntaxEdit::insert(at, insert)])
            .unwrap();
        let mut text = source.to_owned();
        text.insert_str(at, insert);
        let cold = SyntaxDocument::open(language, rev(2), &text).unwrap();
        let ranges = [0..cold.line_count()];
        let (rows, pairs, _) = session.query_viewport(&ranges, 4, &|| false).unwrap();
        assert_eq!(session.parsed.document().revision(), rev(2));
        assert_eq!(
            (rows, pairs),
            cold.editor_viewport(&ranges, 4, &|| false).unwrap()
        );
    }
}

#[test]
fn local_binding_rechecks_text_predicates_and_merges_following_edits() {
    let rev = DocumentRevision::new;
    let language = SyntaxLanguage::Javascript;
    let mut text = "const old = 0;\nconst cons = fn('😀', [1]);\nconst next = 3;".to_string();
    let mut session =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(language, rev(1), &text).unwrap());
    let at = text.find("cons =").unwrap() + 4;
    let ranges = [0..1, 1..3];
    for (version, edit) in [
        (2, SyntaxEdit::insert(at, "ole")),
        (3, SyntaxEdit::delete(at + 1..at + 2)),
        (4, SyntaxEdit::insert(8, "x")),
    ] {
        text.replace_range(edit.range(), edit.replacement());
        session.update(rev(version), &[edit]).unwrap();
        let (rows, pairs, _) = session.query_viewport(&ranges, 4, &|| false).unwrap();
        let cold = SyntaxDocument::open(language, rev(version), &text).unwrap();
        if version == 2 {
            assert!(rows[1].tokens.iter().any(|t| t.name == "variable.builtin"));
        }
        assert_eq!(
            (rows, pairs),
            cold.editor_viewport(&ranges, 4, &|| false).unwrap()
        );
        assert_eq!(
            session.parsed.document().revision(),
            rev(if version == 4 { 4 } else { 1 })
        );
    }
}

#[test]
#[ignore = "Manual comparison of interactive and document completion for large JS bindings"]
fn binding_recovery_probe() {
    measure_viewport_recovery(false);
}

#[test]
#[ignore = "Manual comparison of interactive and document completion for large JS function edits"]
fn function_recovery_probe() {
    measure_viewport_recovery(true);
}

fn measure_viewport_recovery(in_function: bool) {
    let rev = DocumentRevision::new;
    let language = SyntaxLanguage::Javascript;
    let n = 201040;
    let source = (0..n)
        .map(|i| {
            if in_function && [0, n / 2, n - 1].contains(&i) {
                format!("function compute{i}(input) {{ return input.value{i} + {i}; }}")
            } else {
                format!("const value{i} = {};", if i == 0 { n } else { i })
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let mut session =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(language, rev(1), &source).unwrap());
    session
        .prepare(&|| false)
        .unwrap()
        .facts_delta(4, None, &|| false)
        .unwrap();
    session.take_parse_time();
    let mut version = 1;
    for row in [0, n / 2, n - 1] {
        let mut samples = Vec::new();
        let line = session.text.line(row).to_string();
        let mut at = session.text.line_to_byte(row) + line.find("value").unwrap() + "value".len();
        let mut last_view = None;
        let range = row.min(n - 24)..(row + 24).min(n);
        let base = session.revision();
        for _ in 0..20 {
            let start = Instant::now();
            version += 1;
            session
                .update(rev(version), &[SyntaxEdit::insert(at, "x")])
                .unwrap();
            let (tokens, brackets, _) = session
                .query_viewport(std::slice::from_ref(&range), 4, &|| false)
                .unwrap();
            samples.push(start.elapsed());
            assert_eq!(tokens.len(), 24);
            assert_eq!(!brackets.is_empty(), in_function);
            last_view = Some((tokens, brackets));
            assert_eq!(session.parsed.document().revision(), base);
            at += 1;
        }
        let started = Instant::now();
        let prepared = session.prepare(&|| false).unwrap();
        prepared.facts_delta(4, Some((base, 4)), &|| false).unwrap();
        let background = started.elapsed();
        let cold = SyntaxSession::open_shared(
            language,
            rev(version),
            &prepared.document().text().to_string(),
        )
        .unwrap();
        assert_eq!(
            last_view.unwrap(),
            cold.document()
                .editor_viewport(std::slice::from_ref(&range), 4, &|| false)
                .unwrap()
        );
        let facts = prepared
            .document()
            .editor_facts(4, &|| false)
            .unwrap()
            .delta(None, &[]);
        let fresh = cold
            .document()
            .editor_facts(4, &|| false)
            .unwrap()
            .delta(None, &[]);
        assert_eq!(facts.symbols.items, fresh.symbols.items);
        assert_eq!(facts.folds.items, fresh.folds.items);
        assert_eq!(facts.diagnostics.items, fresh.diagnostics.items);
        for first in (0..n).step_by(4096) {
            let range = first..(first + 4096).min(n);
            assert!(
                prepared
                    .document()
                    .editor_highlight(range.clone(), &|| false)
                    .unwrap()
                    == cold.document().editor_highlight(range, &|| false).unwrap()
            );
        }
        samples.sort();
        eprintln!(
            "line={} interactive_p95={:?} structure_after_viewport={:?} verified_lines={n}",
            row + 1,
            samples[18],
            background
        );
    }
}

#[test]
fn checked_viewport_matches_cold_queries_inside_complete_statements() {
    let rev = DocumentRevision::new;
    for language in [SyntaxLanguage::Javascript, SyntaxLanguage::Typescript] {
        let mut cases = vec![
            (
                "function compute(input) {\n  return input.va|lue0 + 1;\n}",
                "x",
            ),
            (
                "export function compute(input) {\n  const lo|cal = input;\n  return local;\n}",
                "ng",
            ),
            ("function* gen() {\n  yield nested(ite|m);\n}", "x"),
            (
                "class Counter {\n  next() { return this.va|lue + 1; }\n}",
                "x",
            ),
            ("const fn = (arg) => {\n  return arg + 1|2;\n};", "3"),
            ("const total = cart.co|unt * cost;", "x"),
            ("send(wo|rd, 2);", "x"),
            ("function log() {\n  print('he|llo');\n}", "y"),
            (
                "function f() {\n  const nested = () => ({ va|lue });\n}",
                "x",
            ),
            ("function f() {\n  return `text ${fn(va|lue)}`;\n}", "x"),
        ];
        if language == SyntaxLanguage::Typescript {
            cases.push((
                "export function greet(x: Us|er) {\n  return x.name;\n}",
                "x",
            ));
        }
        for (marked, insert) in cases {
            let source = format!(
                "// 😀\r\n{}\r\nfunction tail() {{ return [1]; }}",
                marked.replace('\n', "\r\n")
            );
            let at = source.find('|').unwrap();
            let mut text = source.replace('|', "");
            let mut session = ScheduledSyntaxSession::new(
                SyntaxSession::open_shared(language, rev(1), &text).unwrap(),
            );
            session
                .prepare(&|| false)
                .unwrap()
                .facts_delta(4, None, &|| false)
                .unwrap();
            for version in 2..=4 {
                text.insert_str(at, insert);
                session
                    .update(rev(version), &[SyntaxEdit::insert(at, insert)])
                    .unwrap();
                let cold = SyntaxDocument::open(language, rev(version), &text).unwrap();
                let ranges = [0..2, 2..cold.line_count()];
                let (rows, pairs, _) = session.query_viewport(&ranges, 4, &|| false).unwrap();
                assert_eq!(
                    session.parsed.document().revision(),
                    rev(1),
                    "{language:?} {marked}"
                );
                assert_eq!(
                    (rows, pairs),
                    cold.editor_viewport(&ranges, 4, &|| false).unwrap(),
                    "{language:?} {marked}"
                );
            }
            let current = session.prepare(&|| false).unwrap();
            let cold = SyntaxDocument::open(language, rev(4), &text).unwrap();
            let actual = current.facts_delta(4, None, &|| false).unwrap().delta;
            let expected = cold.editor_facts(4, &|| false).unwrap().delta(None, &[]);
            assert_eq!(actual.symbols.items, expected.symbols.items);
            assert_eq!(actual.folds.items, expected.folds.items);
        }
    }
}

#[test]
fn checked_viewport_rejects_token_changes_and_incomplete_boundaries() {
    let rev = DocumentRevision::new;
    let large = format!("function f() {{\n{}\nreturn val|ue;\n}}", " ".repeat(8192));
    for (marked, insert) in [
        ("function f() { return tru|; }", "e"),
        ("function f() { return val|ue; }", " + "),
        ("function f() { return val|ue; }", "/*"),
        ("function f() { return 'a|b'; }", "'"),
        ("function f() { return `a|b`; }", "${"),
        ("function f() { return 1|2; }", "."),
        ("function f() { return val|ue; }", "\r\n"),
        ("function f() { return val|ue;", "x"),
        (large.as_str(), "x"),
    ] {
        let at = marked.find('|').unwrap();
        let source = marked.replace('|', "");
        let language = SyntaxLanguage::Javascript;
        let mut session = ScheduledSyntaxSession::new(
            SyntaxSession::open_shared(language, rev(1), &source).unwrap(),
        );
        session
            .update(rev(2), &[SyntaxEdit::insert(at, insert)])
            .unwrap();
        let cold = SyntaxDocument::open(language, rev(2), marked.replace('|', insert)).unwrap();
        let ranges = [0..cold.line_count()];
        let (rows, brackets, _) = session.query_viewport(&ranges, 4, &|| false).unwrap();
        assert_eq!(session.parsed.document().revision(), rev(2), "{marked}");
        assert_eq!(
            (rows, brackets),
            cold.editor_viewport(&ranges, 4, &|| false).unwrap()
        );
    }
}

#[test]
fn checked_viewport_preserves_replacements_and_deletions_until_commit() {
    let language = SyntaxLanguage::Javascript;
    let rev = DocumentRevision::new;
    let mut text = "function f(obj) { return obj.value; }\nconst tail = 1;".to_owned();
    let at = text.find("value").unwrap();
    let mut session =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(language, rev(1), &text).unwrap());
    for (version, range, replacement) in [(2, at + 1..at + 4, "ariab"), (3, at + 2..at + 4, "")] {
        text.replace_range(range.clone(), replacement);
        session
            .update(rev(version), &[SyntaxEdit::replace(range, replacement)])
            .unwrap();
        let cold = SyntaxDocument::open(language, rev(version), &text).unwrap();
        let ranges = [0..cold.line_count()];
        let (rows, pairs, _) = session.query_viewport(&ranges, 4, &|| false).unwrap();
        assert_eq!(session.parsed.document().revision(), rev(1));
        assert_eq!(
            (rows, pairs),
            cold.editor_viewport(&ranges, 4, &|| false).unwrap()
        );
    }
    let committed = session.prepare(&|| false).unwrap().document();
    assert_eq!(committed.revision(), rev(3));
    assert_eq!(committed.text(), text.as_str());
}

#[test]
fn checked_publication_matches_cold_structure_through_renames_and_fallback() {
    let rev = DocumentRevision::new;
    for language in [SyntaxLanguage::Javascript, SyntaxLanguage::Typescript] {
        let mut text = "// 💡\r\nexport class Counter {\r\n  value(input) { return input.count; }\r\n}\r\nfunction tail() { return true; }".to_owned();
        let mut session = ScheduledSyntaxSession::new(
            SyntaxSession::open_shared(language, rev(1), &text).unwrap(),
        );
        session
            .prepare(&|| false)
            .unwrap()
            .facts_delta(4, None, &|| false)
            .unwrap();
        for (i, (find, replacement)) in [
            ("Counter", "Renamed"),
            ("value", "method"),
            ("count", "total"),
            ("total", "total + 42"),
            ("tail", "other"),
            ("input.total", "/*"),
            ("/*", "input.total"),
        ]
        .into_iter()
        .enumerate()
        {
            let version = rev(2 + i as u64);
            let start = text.find(find).unwrap();
            let range = start..start + find.len();
            text.replace_range(range.clone(), replacement);
            session
                .update(version, &[SyntaxEdit::replace(range, replacement)])
                .unwrap();
            let cold = SyntaxDocument::open(language, version, &text).unwrap();
            let rows = [0..cold.line_count()];
            if i != 1 {
                let (tokens, pairs, _) = session.query_viewport(&rows, 4, &|| false).unwrap();
                assert_eq!(
                    (tokens, pairs),
                    cold.editor_viewport(&rows, 4, &|| false).unwrap()
                );
                assert_eq!(session.checked.is_some(), matches!(i, 0 | 2 | 4));
            }
            assert!(matches!(
                session.prepare(&|| true),
                Err(SyntaxError::ParseCancelled)
            ));
            let current = session.prepare(&|| false).unwrap();
            assert_eq!(current.document().snapshot(), cold.snapshot());
            assert_eq!(
                current
                    .document()
                    .editor_viewport(&rows, 4, &|| false)
                    .unwrap(),
                cold.editor_viewport(&rows, 4, &|| false).unwrap()
            );
            let facts = current.facts_delta(4, None, &|| false).unwrap().delta;
            let fresh = cold.editor_facts(4, &|| false).unwrap().delta(None, &[]);
            assert_eq!(facts.symbols.items, fresh.symbols.items);
            assert_eq!(facts.folds.items, fresh.folds.items);
            assert_eq!(facts.diagnostics.items, fresh.diagnostics.items);
        }
    }
}

#[test]
fn coalesced_inverse_identifier_edits_publish_no_spurious_fact_shift() {
    let rev = DocumentRevision::new;
    let text = "function name() { return 1; }";
    let mut session = ScheduledSyntaxSession::new(
        SyntaxSession::open_shared(SyntaxLanguage::Javascript, rev(1), text).unwrap(),
    );
    session
        .prepare(&|| false)
        .unwrap()
        .facts_delta(4, None, &|| false)
        .unwrap();
    session
        .update(rev(2), &[SyntaxEdit::insert(10, "new")])
        .unwrap();
    session.viewport_document(&|| false).unwrap();
    assert!(session.checked.is_some());
    session
        .update(rev(3), &[SyntaxEdit::delete(10..13)])
        .unwrap();
    let current = session.prepare(&|| false).unwrap();
    assert_eq!(current.document().text(), text);
    let delta = current
        .facts_delta(4, Some((rev(1), 4)), &|| false)
        .unwrap();
    assert_eq!(delta.base_revision, Some(rev(1)));
    assert!(delta.edits.is_empty());
    assert!(delta.delta.symbols.items.is_empty());
}

#[test]
fn only_complete_text_invariant_js_captures_allow_interior_edits() {
    let rev = DocumentRevision::new;
    let language = SyntaxLanguage::Javascript;
    for (text, expected) in [
        ("const name = input.value;", vec!["value"]),
        (
            "let value0 = 1, $input = 2, result_ = 3;",
            vec!["value0", "$input", "result_"],
        ),
        ("let Name0 = 1, _x0 = 2, normal = 3, café0 = 4;", vec![]),
        ("const obj = { value: 1 }; obj.run();", vec![]),
        ("obj.café + obj.\\u0061bc;", vec![]),
        ("function bad() { return obj.value;", vec![]),
        (
            "obj?.value + other.nested.prop;",
            vec!["value", "nested", "prop"],
        ),
    ] {
        let doc = SyntaxDocument::open(language, rev(1), text).unwrap();
        let rows = doc.editor_highlight(0..1, &|| false).unwrap();
        let utf16 = text.encode_utf16().collect::<Vec<_>>();
        let marked = rows[0]
            .tokens
            .iter()
            .filter(|t| t.stable_identifier)
            .map(|t| String::from_utf16(&utf16[t.start..t.end]).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(marked, expected, "{text}");
    }
}
