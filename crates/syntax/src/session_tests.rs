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
fn local_binding_rechecks_text_predicates_and_commits_before_moving() {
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
            rev(if version == 4 { 3 } else { 1 })
        );
        assert_eq!(session.checked.as_ref().unwrap().revision(), rev(version));
    }
    let cold = SyntaxDocument::open(language, rev(4), &text).unwrap();
    assert_eq!(
        session.prepare(&|| false).unwrap().document().snapshot(),
        cold.snapshot()
    );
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
fn comment_leaf_matches_cold_with_trailing_code_and_rejects_boundary_edits() {
    let rev = DocumentRevision::new;
    for language in [SyntaxLanguage::Javascript, SyntaxLanguage::Typescript] {
        let mut text = "/* 说明🦀\r\n * body\r\nend */ const n = 1;\r\nfunction f() { return /* price */ n; }\r\n// tail".to_owned();
        let mut session = ScheduledSyntaxSession::new(
            SyntaxSession::open_shared(language, rev(1), &text).unwrap(),
        );
        session.facts_delta(4, None, &|| false).unwrap();
        for (i, (find, replacement, local)) in [
            ("🦀", "🦀x", true),
            ("body", "内容😀", true),
            ("内容😀", "body", true),
            ("end", "ending", true),
            ("price", "金额", true),
            ("金额", "x\ny", false),
            ("tail", "line", false),
            ("body", "*/ const extra = 2; /*", false),
            ("*/ const extra = 2; /*", "body", false),
            ("ending */", "ending", false),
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
            assert!(matches!(
                session.prepare_structure(&|| true),
                Err(SyntaxError::ParseCancelled)
            ));
            let rows = [0..cold.line_count()];
            let (tokens, pairs, _) = session.query_viewport(&rows, 4, &|| false).unwrap();
            assert_eq!(session.checked.is_some(), local, "{language:?} {find}");
            assert_eq!(
                (tokens, pairs),
                cold.editor_viewport(&rows, 4, &|| false).unwrap()
            );
            let facts = session.facts_delta(4, None, &|| false).unwrap().delta;
            let fresh = cold.editor_facts(4, &|| false).unwrap().delta(None, &[]);
            assert_eq!(facts.symbols.items, fresh.symbols.items);
            assert_eq!(facts.folds.items, fresh.folds.items);
            assert_eq!(facts.diagnostics.items, fresh.diagnostics.items);
            assert_eq!(
                session.prepare(&|| false).unwrap().document().snapshot(),
                cold.snapshot()
            );
        }
    }
}

#[test]
fn large_comment_checks_both_splice_seams_and_preserves_line_terminators() {
    let rev = DocumentRevision::new;
    let body = " * 说明🦀\r\n".repeat(1024);
    for language in [SyntaxLanguage::Javascript, SyntaxLanguage::Typescript] {
        for (find, replacement, local) in [
            ("note", "/note", true),
            ("🦀", "🦀*", true),
            ("gap", "内容", true),
            ("gap", "", false),
            ("gap", "/left", false),
            ("gap", "right*", false),
            ("gap", "*/ /*", false),
            ("gap", "\u{2028}", false),
            ("gap", "\u{2029}", false),
            ("\r\n", "", false),
            ("/*", "//", false),
            ("*/", "**", false),
        ] {
            let mut text = format!("/*note\r\n{body} *gap/\r\nend */ const n = 1;");
            let mut session = ScheduledSyntaxSession::new(
                SyntaxSession::open_shared(language, rev(1), &text).unwrap(),
            );
            let start = text.find(find).unwrap();
            let range = start..start + find.len();
            text.replace_range(range.clone(), replacement);
            session
                .update(rev(2), &[SyntaxEdit::replace(range, replacement)])
                .unwrap();
            let cold = SyntaxDocument::open(language, rev(2), &text).unwrap();
            let rows = [0..cold.line_count()];
            let (tokens, pairs, _) = session.query_viewport(&rows, 4, &|| false).unwrap();
            assert_eq!(
                session.checked.is_some(),
                local,
                "{language:?} {find:?} {replacement:?}"
            );
            assert_eq!(
                (tokens, pairs),
                cold.editor_viewport(&rows, 4, &|| false).unwrap()
            );
        }
    }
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
fn checked_highlight_patches_require_the_exact_predecessor_and_preserve_brackets() {
    let rev = DocumentRevision::new;
    let js = SyntaxLanguage::Javascript;
    let mut text =
        String::from("// 🦀\r\nfunction compute(x) {\r\n  return obj.price + abs(x);\r\n}");
    let mut session =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(js, rev(1), &text).unwrap());
    let range = 0..4;
    let ranges = std::slice::from_ref(&range);
    let mut prior = session.query_viewport(ranges, 4, &|| false).unwrap().0;
    for version in 2..=5 {
        let offset = text.find(");").unwrap();
        text.insert(offset, 'x');
        session
            .update(rev(version), &[SyntaxEdit::insert(offset, "x")])
            .unwrap();
        let doc = session.viewport_document(&|| false).unwrap();
        let base = Some(rev(version - 1));
        let patch = doc
            .editor_viewport_since(ranges, 4, base, &|| false)
            .unwrap();
        assert_eq!(patch.base_revision, base);
        assert_eq!(patch.rows.len(), 1);
        assert_eq!(patch.rows[0].row, 2);
        prior[2] = patch.rows[0].clone();
        let full = SyntaxDocument::open(js, rev(version), &text)
            .unwrap()
            .editor_viewport(ranges, 4, &|| false)
            .unwrap();
        assert_eq!((&prior, patch.brackets), (&full.0, full.1));
        for other in [None, Some(rev(version)), Some(rev(version - 2))] {
            let result = doc
                .editor_viewport_since(ranges, 4, other, &|| false)
                .unwrap();
            assert_eq!(result.base_revision, None);
            assert_eq!(result.rows, prior);
        }
        let split = doc
            .editor_viewport_since(&[0..2, 2..4], 4, base, &|| false)
            .unwrap();
        assert_eq!(split.base_revision, None);
        assert_eq!(split.rows, prior);
    }
    // An intervening revision with no proof cannot witness the next one.
    let at = text.find(");").unwrap();
    for version in 6..=7 {
        session
            .update(rev(version), &[SyntaxEdit::insert(at, "x")])
            .unwrap();
    }
    let full = session
        .viewport_document(&|| false)
        .unwrap()
        .editor_viewport_since(ranges, 4, Some(rev(6)), &|| false)
        .unwrap();
    assert_eq!(full.base_revision, None);
    assert_eq!(full.rows.len(), 4);
    session
        .update(rev(8), &[SyntaxEdit::insert(at, "\n")])
        .unwrap();
    let full = session
        .viewport_document(&|| false)
        .unwrap()
        .editor_viewport_since(ranges, 4, Some(rev(7)), &|| false)
        .unwrap();
    assert_eq!(full.base_revision, None);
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

fn compare_unit(session: &mut ScheduledSyntaxSession, language: SyntaxLanguage, text: &str) {
    let cold = SyntaxDocument::open(language, session.revision(), text).unwrap();
    let rows = [0..1, 1..cold.line_count()];
    let (tokens, pairs, _) = session.query_viewport(&rows, 4, &|| false).unwrap();
    assert!(
        !session.units.is_empty(),
        "expected local structure for {text}"
    );
    assert_eq!(
        (tokens, pairs),
        cold.editor_viewport(&rows, 4, &|| false).unwrap()
    );
    let current = session.facts_delta(4, None, &|| false).unwrap().delta;
    let expected = cold.editor_facts(4, &|| false).unwrap().delta(None, &[]);
    assert_eq!(current.symbols.items, expected.symbols.items);
    assert_eq!(current.folds.items, expected.folds.items);
    assert_eq!(current.diagnostics.items, expected.diagnostics.items);
}

#[test]
fn local_structure_matches_cold_through_shape_changes_and_materialization() {
    let rev = DocumentRevision::new;
    for lang in [SyntaxLanguage::Javascript, SyntaxLanguage::Typescript] {
        let mut text="const before = '😀';\r\nexport class Counter {\r\n  value(input) { return input.count; }\r\n}\r\nfunction tail() { return true; }".to_string();
        let mut s =
            ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &text).unwrap());
        s.facts_delta(4, None, &|| false).unwrap();
        for (i, (old, new)) in [
            ("input.count", "input.count + 42"),
            (" + 42", "?.map(x => [x, '💡'])"),
            (
                "value(input)",
                "reset() {\r\n    this.count = 0;\r\n  }\r\n  value(input)",
            ),
            ("reset", "clear"),
            ("this.count = 0;", "if (ready) { this.count = 1; }"),
        ]
        .into_iter()
        .enumerate()
        {
            let at = text.find(old).unwrap();
            let range = at..at + old.len();
            text.replace_range(range.clone(), new);
            s.update(rev(i as u64 + 2), &[SyntaxEdit::replace(range, new)])
                .unwrap();
            assert!(matches!(
                s.query_viewport(&[0..1], 4, &|| true),
                Err(SyntaxError::ParseCancelled)
            ));
            compare_unit(&mut s, lang, &text);
        }
        let mut fork = s.fork_shared().unwrap();
        compare_unit(&mut fork, lang, &text);
        let cold = SyntaxDocument::open(lang, s.revision(), &text).unwrap();
        assert_eq!(
            s.prepare(&|| false).unwrap().document().snapshot(),
            cold.snapshot()
        );
        let at = text.find("this.count").unwrap();
        text.insert_str(at, "/*");
        fork.update(rev(7), &[SyntaxEdit::insert(at, "/*")])
            .unwrap();
        let cold = SyntaxDocument::open(lang, rev(7), &text).unwrap();
        let ranges = [0..cold.line_count()];
        let (rows, pairs, _) = fork.query_viewport(&ranges, 4, &|| false).unwrap();
        assert!(fork.units.is_empty());
        assert_eq!(
            (rows, pairs),
            cold.editor_viewport(&ranges, 4, &|| false).unwrap()
        );
    }
}

#[test]
fn recovered_binding_unit_tracks_error_and_repair_at_each_position() {
    let rev = DocumentRevision::new;
    let lang = SyntaxLanguage::Javascript;
    for row in [0, 1, 2] {
        let mut text = "const value0 = 123;\nconst value1 = 2;\nconst value2 = 3;".to_string();
        let at = text.find(&format!("const value{row}")).unwrap();
        let mut s =
            ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &text).unwrap());
        s.facts_delta(4, None, &|| false).unwrap();
        for version in 2..=7 {
            let insert = version % 2 == 0;
            let range = at..at + usize::from(!insert);
            let value = if insert { "x" } else { "" };
            text.replace_range(range.clone(), value);
            s.update(rev(version), &[SyntaxEdit::replace(range, value)])
                .unwrap();
            compare_unit(&mut s, lang, &text);
        }
    }
}

fn compare_whole_document(s: &mut ScheduledSyntaxSession, cold: &SyntaxSession) {
    let n = cold.document().line_count();
    assert_eq!(s.line_count(), n);
    for start in (0..n).step_by(4096) {
        let ranges = [start..(start + 4096).min(n)];
        let (rows, pairs, _) = s.query_viewport(&ranges, 4, &|| false).unwrap();
        assert!(
            (rows, pairs)
                == cold
                    .document()
                    .editor_viewport(&ranges, 4, &|| false)
                    .unwrap()
        );
    }
    let fresh = cold
        .document()
        .editor_facts(4, &|| false)
        .unwrap()
        .delta(None, &[]);
    let facts = s.facts_delta(4, None, &|| false).unwrap().delta;
    assert_eq!(facts.symbols.items, fresh.symbols.items);
    assert_eq!(facts.folds.items, fresh.folds.items);
    assert_eq!(facts.diagnostics.items, fresh.diagnostics.items);
}

#[test]
#[ignore = "Manual P0 input recovery and whole-document comparison"]
fn input_recovery_probe() {
    let rev = DocumentRevision::new;
    let lang = SyntaxLanguage::Javascript;
    let n = 201040;
    // Match syntax-workload.mjs, including the two startup edits.
    for (scenario, prefix, suffix) in [
        (
            "commentFar",
            "/* note",
            format!("\n{}end */", " * text\n".repeat(15)),
        ),
        (
            "commentLong",
            "/* note",
            format!("\n{}end */ const n = 1;", " * text\n".repeat(2047)),
        ),
        (
            "commentBody",
            "/* 说明🦀\n * 内容",
            "\nend */ const n = 1;".to_owned(),
        ),
        (
            "expression",
            "function compute(input, count) {\n  return input.price * count",
            format!(" + {n};\n}}"),
        ),
    ] {
        let mut text = format!("{prefix}{suffix}");
        for i in text.lines().count()..n {
            text.push_str(&format!("\nconst value{i} = {i};"));
        }
        let mut session =
            ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &text).unwrap());
        assert_eq!(session.line_count(), n);
        session.facts_delta(4, None, &|| false).unwrap();
        let mut visible = Vec::new();
        for version in 2..=55 {
            let at = prefix.len() + (version - 2) as usize;
            text.insert(at, 'x');
            let start = Instant::now();
            session
                .update(rev(version), &[SyntaxEdit::insert(at, "x")])
                .unwrap();
            session.query_viewport(&[0..39], 4, &|| false).unwrap();
            if version > 3 {
                visible.push(start.elapsed());
            }
            assert!(session.checked.is_some(), "{scenario} version {version}");
            session
                .facts_delta(4, Some((rev(version - 1), 4)), &|| false)
                .unwrap();
        }
        visible.sort();
        let start = Instant::now();
        let cold = SyntaxSession::open_shared(lang, session.revision(), &text).unwrap();
        let cold_parse = start.elapsed();
        compare_whole_document(&mut session, &cold);
        eprintln!(
            "scenario={scenario} local=54 visible_p95={:?} cold_parse={cold_parse:?} cold_checked={n}",
            visible[(visible.len() * 95).div_ceil(100) - 1]
        );
    }
}

#[test]
#[ignore = "Manual 201040-line structure recovery and cold equivalence"]
fn structure_unit_recovery_probe() {
    let rev = DocumentRevision::new;
    use SyntaxLanguage::Javascript;
    use SyntaxLanguage::Typescript;
    let n = 201040;
    let source = (0..n)
        .map(|i| format!("const value{i} = {};", if i == 0 { n } else { i }))
        .collect::<Vec<_>>()
        .join("\n");
    for (lang, row, valid) in [
        (Javascript, 0, false),
        (Javascript, n / 2, false),
        (Javascript, n - 1, false),
        (Javascript, n / 2, true),
        (Typescript, n / 2, true),
    ] {
        let mut s =
            ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &source).unwrap());
        s.facts_delta(4, None, &|| false).unwrap();
        let at = s.text.line_to_byte(row);
        let mut visible = Vec::new();
        let mut structure = Vec::new();
        for version in 2..=21 {
            let insert = version % 2 == 0;
            let edit = if valid {
                let replacement = if insert {
                    "export class Counter { next() { return 1; } }"
                } else {
                    "export function next(value) { return value + 1; }"
                };
                SyntaxEdit::replace(at..s.text.line_to_byte(row + 1) - 1, replacement)
            } else if insert {
                SyntaxEdit::insert(at, "x")
            } else {
                SyntaxEdit::delete(at..at + 1)
            };
            let started = Instant::now();
            s.update(rev(version), &[edit]).unwrap();
            let view = [row.min(n - 24)..(row + 24).min(n)];
            let (tokens, pairs, _) = s.query_viewport(&view, 4, &|| false).unwrap();
            visible.push(started.elapsed());
            assert!(!s.units.is_empty(), "row {row} version {version}");
            let started = Instant::now();
            let delta = s
                .facts_delta(4, Some((rev(version - 1), 4)), &|| false)
                .unwrap();
            structure.push(started.elapsed());
            assert_eq!(delta.base_revision, Some(rev(version - 1)));
            if version >= 20 {
                let cold =
                    SyntaxSession::open_shared(lang, rev(version), &s.text.to_string()).unwrap();
                assert_eq!(
                    (tokens, pairs),
                    cold.document()
                        .editor_viewport(&view, 4, &|| false)
                        .unwrap()
                );
                compare_whole_document(&mut s, &cold);
            }
        }
        visible.sort();
        structure.sort();
        eprintln!(
            "row={} language={lang:?} valid={valid} local=20 visible_p95={:?} facts_p95={:?} cold_checked=2x{n}",
            row + 1,
            visible[18],
            structure[18]
        );
    }
}

#[test]
fn independent_statement_units_follow_moved_lines_and_stay_out_of_neighbor_queries() {
    let rev = DocumentRevision::new;
    let lang = SyntaxLanguage::Javascript;
    let mut text="function first() { return 1; }\nconst separator = 0;\nfunction second(obj) { return obj.test; }\nconst next = 1;\nconst last = 3;".to_string();
    let mut s =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &text).unwrap());
    s.facts_delta(4, None, &|| false).unwrap();
    for (version, (old, new, count)) in [
        ("obj.test", "obj.test([1,2])", 1),
        ("return 1;", "\n  return ['😀', 1];\n", 2),
        ("const last", "xconst last", 3),
        ("test([1,2])", "value?.map(x => (x + 1))", 3),
        ("['😀', 1]", "true", 3),
        ("xconst last", "const last", 3),
    ]
    .into_iter()
    .enumerate()
    {
        let start = text.find(old).unwrap();
        let edit = SyntaxEdit::replace(start..start + old.len(), new);
        text.replace_range(edit.range(), new);
        s.update(rev(2 + version as u64), &[edit]).unwrap();
        compare_unit(&mut s, lang, &text);
        assert_eq!(s.units.len(), count);
        let cold = SyntaxDocument::open(lang, s.revision(), &text).unwrap();
        let ranges = [0..cold.line_count(), 1..3];
        let (rows, pairs, _) = s.query_viewport(&ranges, 4, &|| false).unwrap();
        assert_eq!(
            (rows, pairs),
            cold.editor_viewport(&ranges, 4, &|| false).unwrap()
        );
    }
    let cold = SyntaxDocument::open(lang, s.revision(), &text).unwrap();
    assert_eq!(
        s.prepare(&|| false).unwrap().document().snapshot(),
        cold.snapshot()
    );
}

#[test]
fn paired_edits_preserve_unit_and_descending_history_after_moving_from_a_token_edit() {
    let rev = DocumentRevision::new;
    let lang = SyntaxLanguage::Javascript;
    let mut text =
        "const value = '😀';\nfunction f(arg) { return arg + 1; }\nconst tail = 2;".to_owned();
    let mut s =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &text).unwrap());
    s.facts_delta(4, None, &|| false).unwrap();
    s.update(rev(2), &[SyntaxEdit::insert(8, "x")]).unwrap();
    text.insert(8, 'x');
    s.query_viewport(&[0..3], 4, &|| false).unwrap();
    assert!(s.checked.is_some());

    let start = text.find("arg +").unwrap();
    let end = text.find("; }").unwrap();
    s.update(
        rev(3),
        &[SyntaxEdit::insert(start, "["), SyntaxEdit::insert(end, "]")],
    )
    .unwrap();
    text.insert(end, ']');
    text.insert(start, '[');
    let patch = s.facts_delta(4, Some((rev(1), 4)), &|| false).unwrap();
    assert_eq!(patch.base_revision, Some(rev(1)));
    assert_eq!(patch.edits.len(), 3);
    assert!(patch.edits[1][1] > patch.edits[2][1]);
    compare_unit(&mut s, lang, &text);
    let at = text.find("const tail").unwrap();
    s.update(rev(4), &[SyntaxEdit::insert(at, "x")]).unwrap();
    s.update(rev(5), &[SyntaxEdit::delete(at..at + 1)]).unwrap();
    compare_unit(&mut s, lang, &text);
    assert_eq!(s.units.len(), 1);
    assert_eq!(s.parsed.document().revision(), rev(5));

    // A declaration adjacent to a replacement lacks a reliable native guard.
    s.update(rev(6), &[SyntaxEdit::insert(at, "x")]).unwrap();
    text.insert(at, 'x');
    let cold = SyntaxDocument::open(lang, rev(6), &text).unwrap();
    let (rows, pairs, _) = s.query_viewport(&[0..3], 4, &|| false).unwrap();
    assert!(s.units.is_empty());
    assert_eq!(
        (rows, pairs),
        cold.editor_viewport(&[0..3], 4, &|| false).unwrap()
    );
}

#[test]
fn declaration_split_and_rejoin_preserve_symbols_and_offsets() {
    let rev = DocumentRevision::new;
    for lang in [SyntaxLanguage::Javascript, SyntaxLanguage::Typescript] {
        let mut text = "const first = 0;\n  const old = 1;\nconst last = 2;".to_owned();
        let mut s =
            ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &text).unwrap());
        s.facts_delta(4, None, &|| false).unwrap();
        let start = text.find("const old").unwrap();
        for (version, replacement) in [
            "function café() { return '💡'; } class B { method() {} }",
            "export function run() {\n    return 1;\n  }\n  const b = () => 2;",
            "const old = 1;",
        ]
        .into_iter()
        .enumerate()
        {
            let end = text.find("\nconst last").unwrap();
            s.update(
                rev(version as u64 + 2),
                &[SyntaxEdit::replace(start..end, replacement)],
            )
            .unwrap();
            text.replace_range(start..end, replacement);
            compare_unit(&mut s, lang, &text);
        }
    }
}

#[test]
fn snapshot_journal_only_retains_changed_bytes_and_replays_skipped_revisions() {
    let rev = DocumentRevision::new;
    let lang = SyntaxLanguage::Javascript;
    let source = "const label = '😀';\nconst value = 0;\nconst end = 3;\n".repeat(22000);
    let mut front =
        ScheduledSyntaxSession::new(SyntaxSession::open_shared(lang, rev(1), &source).unwrap());
    let mut back = front.fork_shared().unwrap();
    let changed = source.replacen("0;", "[0, 1];", 1);
    let mut previous = &source;
    for (revision, text) in [(2, &source), (3, &changed), (4, &changed)] {
        let edits = front
            .update_recorded(
                rev(revision),
                vec![SyntaxEdit::replace(0..previous.len(), text.as_str())],
            )
            .unwrap();
        if revision == 3 {
            assert_eq!(edits.len(), 1);
            assert_eq!(edits[0].replacement(), "[0, 1]");
        } else {
            assert!(edits.is_empty());
        }
        back.update(rev(revision), &edits).unwrap();
        previous = text;
    }
    assert_eq!(front.text, back.text);
    assert_eq!(back.text, changed.as_str());
    back.prepare_structure(&|| false).unwrap();
    assert_eq!(back.units.len(), 1);
}
