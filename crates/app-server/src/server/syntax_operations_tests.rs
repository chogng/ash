use super::Utf16PositionIndex;
use super::byte_range_for_utf16;
use super::project;
use super::syntax_language;
use crate::AppServer;
use ash_app_server_protocol::protocol::syntax::SyntaxDiagnosticKindDto;
use ash_app_server_protocol::protocol::syntax::SyntaxLanguageDto;
use ash_app_server_protocol::protocol::syntax::SyntaxPositionDto;
use ash_app_server_protocol::protocol::syntax::SyntaxRangeDto;
use ash_app_server_protocol::protocol::syntax::SyntaxSymbolKindDto;
use ash_app_server_protocol::protocol::syntax::SyntaxTokenKindDto;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_model_provider::EchoModel;
use ash_syntax::DocumentRevision;
use ash_syntax::SyntaxDocument;
use ash_syntax::SyntaxLanguage;
use serde_json::json;
use std::sync::Arc;

impl super::SyntaxRequestProcessor {
    fn syntax_query(
        &self,
        connection: &super::ConnectionState,
        params: &serde_json::Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<serde_json::Value, super::RpcError> {
        let now = std::time::Instant::now();
        self.syntax_query_at(
            connection,
            params,
            cancellation,
            super::super::RequestTiming {
                received: now,
                admitted: now,
                executing: now,
            },
        )
    }
}

#[test]
fn projects_syntax_ranges_as_utf16_positions() {
    let source = "{\n  \"emoji😀\": [\n  ]\n}\n";
    let document = SyntaxDocument::open(SyntaxLanguage::Json, DocumentRevision::new(12), source)
        .expect("JSON grammar should load");

    let result = project(&document, &document.snapshot());
    let string = result
        .tokens
        .iter()
        .find(|token| token.kind == SyntaxTokenKindDto::String)
        .expect("string token should be projected");

    assert_eq!(result.revision, 12);
    assert_eq!(string.range.start.line_index, 1);
    assert_eq!(string.range.start.column_index, 2);
    assert_eq!(string.range.end.line_index, 1);
    assert_eq!(string.range.end.column_index, 11);
    assert!(
        result
            .folding_ranges
            .iter()
            .any(|range| { range.range.start.line_index == 1 && range.range.end.line_index == 2 })
    );
}

#[test]
fn maps_ecmascript_protocol_languages_to_the_authoritative_grammars() {
    assert_eq!(
        syntax_language(SyntaxLanguageDto::Javascript),
        SyntaxLanguage::Javascript
    );
    assert_eq!(
        syntax_language(SyntaxLanguageDto::Javascriptreact),
        SyntaxLanguage::Javascriptreact
    );
    assert_eq!(
        syntax_language(SyntaxLanguageDto::Typescript),
        SyntaxLanguage::Typescript
    );
    assert_eq!(
        syntax_language(SyntaxLanguageDto::Typescriptreact),
        SyntaxLanguage::Typescriptreact
    );
}

#[test]
fn projects_only_requested_structural_selection_scopes() {
    let source = "fn café() {}\n";
    let document = SyntaxDocument::open(SyntaxLanguage::Rust, DocumentRevision::new(4), source)
        .expect("Rust grammar should load");
    let requested = byte_range_for_utf16(
        &document,
        SyntaxRangeDto {
            start: SyntaxPositionDto {
                line_index: 0,
                column_index: 3,
            },
            end: SyntaxPositionDto {
                line_index: 0,
                column_index: 7,
            },
        },
    )
    .expect("UTF-16 range should project to byte boundaries");
    let ranges = document
        .selection_ranges(requested)
        .expect("selection query should succeed");
    let positions = Utf16PositionIndex::for_selection_ranges(&document, &ranges);

    assert!(
        ranges
            .iter()
            .any(|selection| &source[selection.range.bytes.clone()] == "café")
    );
    assert!(
        ranges
            .iter()
            .any(|selection| &source[selection.range.bytes.clone()] == "fn café() {}")
    );
    assert!(
        ranges
            .iter()
            .all(|selection| selection.range.bytes != (0..source.len()))
    );
    let identifier = ranges
        .iter()
        .find(|selection| &source[selection.range.bytes.clone()] == "café")
        .expect("identifier scope");
    assert_eq!(
        super::project_range(&positions, &identifier.range)
            .end
            .column_index,
        7
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parser_sessions_reuse_one_document_per_connection_and_release_on_close() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let first = server.connection();
    let second = server.connection();
    server
        .syntax_processor
        .syntax_open(
            &first,
            &json!({
                "documentId": "model-1", "language": "rust", "revision": 1,
                "text": "fn café() {}\n",
            }),
        )
        .unwrap();
    server
        .syntax_processor
        .syntax_open(
            &second,
            &json!({
                "documentId": "model-1", "language": "rust", "revision": 1,
                "text": "fn other() {}\n",
            }),
        )
        .unwrap();
    let first_result = server
        .syntax_processor
        .syntax_analyze(&first, &json!({"documentId": "model-1", "revision": 1}))
        .unwrap();
    let second_result = server
        .syntax_processor
        .syntax_analyze(&second, &json!({"documentId": "model-1", "revision": 1}))
        .unwrap();
    assert_eq!(first_result["symbols"][0]["name"], "café");
    assert_eq!(second_result["symbols"][0]["name"], "other");
    let document = Arc::clone(
        &server.syntax_processor.syntax_documents.lock().unwrap()
            [&(first.connection_id, "model-1".into())],
    );

    assert!(
        server
            .syntax_processor
            .syntax_update(
                &first,
                &json!({
                    "documentId": "model-1", "previousRevision": 1, "revision": 1,
                    "edits": [{"startOffset": 3, "endOffset": 7, "text": "cafè_new"}],
                })
            )
            .is_err()
    );
    server
        .syntax_processor
        .syntax_update(
            &first,
            &json!({
                "documentId": "model-1", "previousRevision": 1, "revision": 2,
                "edits": [{"startOffset": 3, "endOffset": 7, "text": "cafè_new"}],
            }),
        )
        .unwrap();
    let changed = server
        .syntax_processor
        .syntax_analyze(&first, &json!({"documentId": "model-1", "revision": 2}))
        .unwrap();
    assert_eq!(changed["revision"], 2);
    assert_eq!(changed["symbols"][0]["name"], "cafè_new");
    assert!(Arc::ptr_eq(
        &document,
        &server.syntax_processor.syntax_documents.lock().unwrap()
            [&(first.connection_id, "model-1".into())]
    ));
    let selected = server
        .syntax_processor
        .syntax_selection_ranges(
            &first,
            &json!({
                "documentId": "model-1", "revision": 2,
                "ranges": [{
                    "start": {"lineIndex": 0, "columnIndex": 3},
                    "end": {"lineIndex": 0, "columnIndex": 11}
                }]
            }),
        )
        .unwrap();
    assert_eq!(selected["revision"], 2);
    assert!(selected["ranges"].as_array().unwrap().len() > 0);
    assert!(
        server
            .syntax_processor
            .syntax_analyze(&first, &json!({"documentId": "model-1", "revision": 1}))
            .is_err()
    );
    assert!(
        server
            .syntax_processor
            .syntax_update(
                &first,
                &json!({
                    "documentId": "model-1", "previousRevision": 1, "revision": 3,
                    "edits": [{"startOffset": 3, "endOffset": 3, "text": "stale"}],
                })
            )
            .is_err()
    );

    server
        .syntax_processor
        .syntax_close(&first, &json!({"documentId": "model-1"}))
        .unwrap();
    assert_eq!(
        server
            .syntax_processor
            .syntax_documents
            .lock()
            .unwrap()
            .len(),
        1
    );
    server.close_connection(second).await;
    assert!(
        server
            .syntax_processor
            .syntax_documents
            .lock()
            .unwrap()
            .is_empty()
    );
    server.close_connection(first).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn syntax_operations_only_patch_a_known_highlight_revision() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let connection = server.connection();
    let source = ash_async_utils::CancellationSource::new();
    let token = source.token();
    let processor = &server.syntax_processor;
    let text = "function cost(n) {\n  return item.price + abs(n);\n}";
    processor
        .syntax_open_shared(
            &connection,
            &json!({
                "documentId":"item", "language":"javascript", "revision":1, "text":text
            }),
        )
        .unwrap();
    let offset = text.find(");").unwrap();
    processor
        .syntax_update(
            &connection,
            &json!({
                "documentId":"item", "previousRevision":1, "revision":2,
                "edits":[{"startOffset":offset,"endOffset":offset,"text":"x"}]
            }),
        )
        .unwrap();
    let query = |base| {
        processor.syntax_query(&connection, &json!({
        "documentId":"item", "operationId":"highlight", "revision":2, "kind":"highlight",
        "highlightBaseRevision":base, "tabSize":4, "lines":[],
        "ranges":[{"startLineIndex":0,"endLineIndex":3}]
    }), &token).unwrap()
    };
    let patch = query(1);
    let full = query(0);
    assert_eq!(patch["highlightBaseRevision"], 1);
    assert!(full.get("highlightBaseRevision").is_none());
    assert_eq!(full["rows"].as_array().unwrap().len(), 3);
    assert_eq!(patch["rows"], json!([full["rows"][1]]));
    assert_eq!(patch["brackets"], full["brackets"]);
    assert!(!patch["brackets"].as_array().unwrap().is_empty());
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_syntax_queries_use_one_rust_tree_and_release_with_the_connection() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let first = server.connection();
    let second = server.connection();
    let source = ash_async_utils::CancellationSource::new();
    let token = source.token();
    server.syntax_processor.syntax_open_shared(&first, &json!({"documentId":"shared", "language":"javascript", "revision":1, "text":"// 😀\r\nfunction café() {\r\n  return [1];\r\n}\r\n"})).unwrap();
    let query = |kind: &str, revision: u64| json!({"documentId":"shared", "operationId":"query", "revision":revision, "kind":kind, "tabSize":4, "ranges":[{"startLineIndex":0,"endLineIndex":4}], "lineIndex":null,"lines":[]});
    let highlighted = server
        .syntax_processor
        .syntax_query(&first, &query("highlight", 1), &token)
        .unwrap();
    assert_eq!(highlighted["rows"][0]["tokens"][0]["end"], 5);
    assert!(!highlighted["brackets"].as_array().unwrap().is_empty());
    assert_eq!(highlighted["incremental"], false);
    let timing = &highlighted["timing"];
    let phases = [
        "admittedMs",
        "executingMs",
        "handlerMs",
        "preparedMs",
        "finishedMs",
    ]
    .map(|name| timing[name].as_f64().unwrap());
    assert!(phases.is_sorted());
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    assert!(timing["threadCpuMs"].as_f64().unwrap() >= 0.0);
    assert!(
        server
            .syntax_processor
            .syntax_query(&second, &query("facts", 1), &token)
            .is_err()
    );
    let facts = server
        .syntax_processor
        .syntax_query(&first, &query("facts", 1), &token)
        .unwrap();
    assert_eq!(facts["facts"]["symbols"]["items"][0][0], "café");
    assert!(facts["facts"]["baseRevision"].is_null());
    server.syntax_processor.syntax_update(&first, &json!({"documentId":"shared","previousRevision":1,"revision":5,"edits":[{"startOffset":20,"endOffset":20,"text":"新"}]})).unwrap();
    let reference = |revision| json!({"syntaxDocumentId":"shared", "request":{"document":{"revision":revision,"text":""}}});
    let mut current = reference(5);
    server
        .syntax_processor
        .resolve_language_text(&first, &mut current, &token)
        .await
        .unwrap();
    assert_eq!(
        current["request"]["document"]["text"],
        "// 😀\r\nfunction café新() {\r\n  return [1];\r\n}\r\n"
    );
    assert!(
        server
            .syntax_processor
            .resolve_language_text(&first, &mut current, &token)
            .await
            .is_err()
    );
    assert!(
        server
            .syntax_processor
            .resolve_language_text(&first, &mut reference(1), &token)
            .await
            .is_err()
    );
    assert!(
        server
            .syntax_processor
            .resolve_language_text(&second, &mut reference(5), &token)
            .await
            .is_err()
    );
    let mut updated_query = query("facts", 5);
    updated_query["factsRevision"] = json!(1);
    updated_query["factsTabSize"] = json!(4);
    let updated = server
        .syntax_processor
        .syntax_query(&first, &updated_query, &token)
        .unwrap();
    assert_eq!(updated["facts"]["symbols"]["items"][0][0], "café新");
    assert_eq!(updated["incremental"], true);
    assert_eq!(updated["revision"], 5);
    assert_eq!(updated["facts"]["baseRevision"], 1);
    assert!(
        server
            .syntax_processor
            .syntax_query(&first, &query("facts", 2), &token)
            .is_err()
    );
    assert!(
        server
            .syntax_processor
            .syntax_query(&first, &query("highlight", 1), &token)
            .is_err()
    );
    let mut invalid = query("highlight", 5);
    invalid["ranges"][0]["endLineIndex"] = json!(999);
    assert!(
        server
            .syntax_processor
            .syntax_query(&first, &invalid, &token)
            .is_err()
    );
    source.cancel();
    assert!(
        server
            .syntax_processor
            .syntax_query(&first, &query("facts", 5), &token)
            .is_err()
    );
    server.close_connection(first).await;
    assert!(
        server
            .syntax_processor
            .syntax_documents
            .lock()
            .unwrap()
            .is_empty()
    );
    server.close_connection(second).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn viewport_brackets_use_utf16_columns_after_unicode_prefixes_near_eof() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let connection = server.connection();
    let cancellation = ash_async_utils::CancellationSource::new();
    let line = "const label = '😀'; function café() { return [1]; }";
    let text = "// 😀\r\n".repeat(4096) + line;
    server
        .syntax_processor
        .syntax_open_shared(
            &connection,
            &json!({"documentId":"tail", "language":"javascript", "revision":1, "text":text}),
        )
        .unwrap();
    let result = server.syntax_processor.syntax_query(&connection, &json!({"documentId":"tail", "operationId":"tail", "revision":1,"kind":"highlight","tabSize":4,"ranges":[{"startLineIndex":4096,"endLineIndex":4097}],"lineIndex":null,"lines":[]}), &cancellation.token()).unwrap();
    let pairs = result["brackets"].as_array().unwrap();
    for (opening, closing) in [('(', ')'), ('{', '}'), ('[', ']')] {
        let pair = pairs
            .iter()
            .find(|pair| pair["text"] == opening.to_string())
            .unwrap();
        let start = line[..line.find(opening).unwrap()].encode_utf16().count();
        let end = line[..line.find(closing).unwrap()].encode_utf16().count();
        assert_eq!(
            pair["opening"],
            json!({"start":{"lineIndex":4096,"columnIndex":start},"end":{"lineIndex":4096,"columnIndex":start+1}})
        );
        assert_eq!(
            pair["closing"],
            json!({"start":{"lineIndex":4096,"columnIndex":end},"end":{"lineIndex":4096,"columnIndex":end+1}})
        );
    }
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_facts_transmit_small_patches_and_reset_missing_or_changed_bases() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let connection = server.connection();
    let source = ash_async_utils::CancellationSource::new();
    let token = source.token();
    let text = (0..1000)
        .map(|index| format!("function item{index}() {{\n  return '😀';\n}}\n"))
        .collect::<String>();
    server.syntax_processor.syntax_open_shared(&connection, &json!({ "documentId": "patches", "language": "javascript", "revision": 1, "text": text })).unwrap();
    let query = |revision, base, tab_size| json!({ "documentId": "patches", "operationId": "facts", "revision": revision, "kind": "facts", "ranges": [], "tabSize": tab_size, "factsRevision": base, "factsTabSize": 4, "lineIndex": null, "lines": [] });
    let first = server
        .syntax_processor
        .syntax_query(&connection, &query(1, None, 4), &token)
        .unwrap();
    assert_eq!(
        first["facts"]["symbols"]["items"].as_array().unwrap().len(),
        1000
    );
    let mut current: AppliedFacts = serde_json::from_value::<
        ash_app_server_protocol::protocol::syntax::SyntaxQueryResult,
    >(first)
    .map(|result| {
        let facts = result.facts.unwrap();
        AppliedFacts {
            revision: 1,
            symbols: facts.symbols.items,
            folds: facts.folds.items,
            diagnostics: facts.diagnostics.items,
        }
    })
    .unwrap();
    let initial = current.clone();
    for (revision, offset, replacement) in [
        (2, 14, "X"),
        (3, 0, "// leading 😀\n"),
        (4, 0, "// another\n"),
    ] {
        server.syntax_processor.syntax_update(&connection, &json!({ "documentId": "patches", "previousRevision": revision - 1, "revision": revision,
            "edits": [{ "startOffset": offset, "endOffset": offset, "text": replacement }] })).unwrap();
        let base = if revision == 3 { 1 } else { revision - 1 };
        if revision == 3 {
            current = initial.clone();
        }
        let patch = server
            .syntax_processor
            .syntax_query(&connection, &query(revision, Some(base), 4), &token)
            .unwrap();
        assert!(
            serde_json::to_vec(&patch).unwrap().len() < 1500,
            "a local edit must not resend a thousand symbols"
        );
        let patch: ash_app_server_protocol::protocol::syntax::SyntaxQueryResult =
            serde_json::from_value(patch).unwrap();
        let patch = patch.facts.unwrap();
        assert_eq!(patch.base_revision, Some(base));
        for edit in patch.edits {
            current.apply_edit(edit);
        }
        current.symbols.splice(
            patch.symbols.start..patch.symbols.start + patch.symbols.delete_count,
            patch.symbols.items,
        );
        current.folds.splice(
            patch.folds.start..patch.folds.start + patch.folds.delete_count,
            patch.folds.items,
        );
        current.diagnostics.splice(
            patch.diagnostics.start..patch.diagnostics.start + patch.diagnostics.delete_count,
            patch.diagnostics.items,
        );
        current.revision = revision;
        let fresh = server
            .syntax_processor
            .syntax_query(&connection, &query(revision, None, 4), &token)
            .unwrap();
        let fresh: ash_app_server_protocol::protocol::syntax::SyntaxQueryResult =
            serde_json::from_value(fresh).unwrap();
        let fresh = fresh.facts.unwrap();
        assert_eq!(current.symbols, fresh.symbols.items);
        assert_eq!(current.folds, fresh.folds.items);
        assert_eq!(current.diagnostics, fresh.diagnostics.items);
    }
    let tab_change = server
        .syntax_processor
        .syntax_query(&connection, &query(4, Some(4), 2), &token)
        .unwrap();
    assert_eq!(tab_change["facts"]["baseRevision"], 4);
    // Same document revision can have different tab-size dependent folding.
    let old_tab_base = server
        .syntax_processor
        .syntax_query(&connection, &query(4, Some(4), 4), &token)
        .unwrap();
    assert_eq!(
        old_tab_base["facts"]["baseRevision"], 4,
        "an acknowledged base includes its tab size even after another query"
    );
    let missed = server
        .syntax_processor
        .syntax_query(&connection, &query(4, Some(1), 4), &token)
        .unwrap();
    assert!(missed["facts"]["baseRevision"].is_null());
    assert_eq!(
        missed["facts"]["symbols"]["items"]
            .as_array()
            .unwrap()
            .len(),
        1000
    );
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Manual isolated Rust structural-result latency measurement"]
async fn shared_facts_latency_probe() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let connection = server.connection();
    let source = ash_async_utils::CancellationSource::new();
    let mut rows = Vec::new();
    // Restricting the fixture also measures a fresh process's first large document,
    // before the shared language queries have been compiled by a smaller file.
    let size_filter = std::env::var("ASH_SYNTAX_BENCH_SIZE").ok().map(|value| {
        value
            .parse::<usize>()
            .expect("benchmark size must be an integer")
    });
    assert!(size_filter.is_none_or(|size| [1_000, 10_000, 100_000].contains(&size)));
    for size in [1_000, 10_000, 100_000] {
        if size_filter.is_some_and(|filter| filter != size) {
            continue;
        }
        let count = size / 6;
        let text = (0..count).map(|i| format!("export function item{i}(value) {{\n  const label = '😀';\n  const offset = {i};\n  return value + offset;\n}}\n\n")).collect::<String>();
        for (position, index) in [("head", 0), ("middle", count / 2), ("tail", count - 1)] {
            let id = format!("bench-{size}-{position}");
            let query = |rev, base| json!({"documentId":id,"operationId":"facts","revision":rev,"kind":"facts","tabSize":4,"factsRevision":base,"factsTabSize":4,"ranges":[],"lineIndex":null,"lines":[]});
            let start = std::time::Instant::now();
            server
                .syntax_processor
                .syntax_open_shared(
                    &connection,
                    &json!({"documentId":id,"language":"javascript","revision":1,"text":text}),
                )
                .unwrap();
            let parse_ms = start.elapsed().as_secs_f64() * 1000.;
            let start = std::time::Instant::now();
            let initial = server
                .syntax_processor
                .syntax_query(&connection, &query(1, None), &source.token())
                .unwrap();
            let facts_ms = start.elapsed().as_secs_f64() * 1000.;
            assert_eq!(
                initial["facts"]["symbols"]["items"]
                    .as_array()
                    .unwrap()
                    .len(),
                count
            );
            let start = std::time::Instant::now();
            let bytes = serde_json::to_vec(&initial).unwrap().len();
            let serialize_ms = start.elapsed().as_secs_f64() * 1000.;
            rows.push(json!({"size":size,"position":position,"kind":"open","parseMs":parse_ms,"factsMs":facts_ms,"queryMs":initial["queryMs"],"serializeMs":serialize_ms,"bytes":bytes}));
            let name = format!("item{index}");
            let offset = text[..text.find(&name).unwrap() + name.len()]
                .encode_utf16()
                .count();
            for step in 0..24 {
                let rev = step + 2;
                let (start_offset, end_offset, replacement, kind) = if step < 16 {
                    if step % 2 == 0 {
                        (offset, offset, "X", "name")
                    } else {
                        (offset, offset + 1, "", "name")
                    }
                } else if step % 2 == 0 {
                    (offset, offset, "\n", "newline")
                } else {
                    (offset, offset + 1, "", "newline")
                };
                let start = std::time::Instant::now();
                server.syntax_processor.syntax_update(&connection,&json!({"documentId":id,"previousRevision":rev-1,"revision":rev,"edits":[{"startOffset":start_offset,"endOffset":end_offset,"text":replacement}]})).unwrap();
                let parse_ms = start.elapsed().as_secs_f64() * 1000.;
                let start = std::time::Instant::now();
                let result = server
                    .syntax_processor
                    .syntax_query(&connection, &query(rev, Some(rev - 1)), &source.token())
                    .unwrap();
                let facts_ms = start.elapsed().as_secs_f64() * 1000.;
                let start = std::time::Instant::now();
                let bytes = serde_json::to_vec(&result).unwrap().len();
                let serialize_ms = start.elapsed().as_secs_f64() * 1000.;
                assert_eq!(result["facts"]["baseRevision"], rev - 1);
                assert!(bytes < 4000, "local edits should send small patches");
                rows.push(json!({"size":size,"position":position,"kind":kind,"warmup":step<4||step==16||step==17,"parseMs":parse_ms,"factsMs":facts_ms,"serializeMs":serialize_ms,"bytes":bytes}));
            }
        }
    }
    println!(
        "SYNTAX_FACTS_SAMPLES={}",
        serde_json::to_string(&rows).unwrap()
    );
    server.close_connection(connection).await;
}

#[derive(Clone, Default)]
struct AppliedFacts {
    revision: u64,
    symbols: Vec<(String, SyntaxSymbolKindDto, [usize; 4], [usize; 4])>,
    folds: Vec<(usize, usize, Option<String>)>,
    diagnostics: Vec<([usize; 4], SyntaxDiagnosticKindDto)>,
}
impl AppliedFacts {
    fn apply_edit(&mut self, edit: [usize; 6]) {
        for (_, _, range, selection) in &mut self.symbols {
            shift_fact_range(range, edit);
            shift_fact_range(selection, edit);
        }
        for (start, end, _) in &mut self.folds {
            *start = shift_fact_position([*start, 0], edit)[0];
            *end = shift_fact_position([*end, 0], edit)[0];
        }
        for (range, _) in &mut self.diagnostics {
            shift_fact_range(range, edit);
        }
    }
}
fn shift_fact_position(point: [usize; 2], edit: [usize; 6]) -> [usize; 2] {
    if point < [edit[0], edit[1]] {
        point
    } else if point < [edit[2], edit[3]] {
        [edit[0], edit[1]]
    } else {
        [
            point[0] - edit[2] + edit[4],
            if point[0] == edit[2] {
                point[1] - edit[3] + edit[5]
            } else {
                point[1]
            },
        ]
    }
}
fn shift_fact_range(range: &mut [usize; 4], edit: [usize; 6]) {
    let start = shift_fact_position([range[0], range[1]], edit);
    let end = shift_fact_position([range[2], range[3]], edit);
    *range = [start[0], start[1], end[0], end[1]];
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_fact_patches_match_full_results_with_skipped_versions_and_unicode_boundaries() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let connection = server.connection();
    let cancellation = ash_async_utils::CancellationSource::new();
    for (id, language, text) in [
        (
            "js-boundaries",
            "javascript",
            "function café() { return '😀'; } function tail() {}\r\n",
        ),
        (
            "nested-ts",
            "typescript",
            "export class Café {\n  run() { return '😀'; }\n}\nfunction tail() {}\n",
        ),
        (
            "rs-boundaries",
            "rust",
            "fn café() { \"😀\"; } fn tail() {}\r\n",
        ),
        (
            "errors",
            "javascript",
            "function broken( {\n  return '😀';\n}\nfunction tail() {}\n",
        ),
        ("json-errors", "json", "{\n  \"😀\": [\n}\n"),
    ] {
        server
            .syntax_processor
            .syntax_open_shared(
                &connection,
                &json!({"documentId":id,"language":language,"revision":1,"text":text}),
            )
            .unwrap();
        let query = |revision, base| json!({"documentId":id,"operationId":"facts","revision":revision,"kind":"facts","tabSize":4,"factsRevision":base,"factsTabSize":4,"ranges":[],"lineIndex":null,"lines":[]});
        let decode = |result| {
            serde_json::from_value::<ash_app_server_protocol::protocol::syntax::SyntaxQueryResult>(
                result,
            )
            .unwrap()
            .facts
            .unwrap()
        };
        let full = decode(
            server
                .syntax_processor
                .syntax_query(&connection, &query(1, None), &cancellation.token())
                .unwrap(),
        );
        let mut current = AppliedFacts {
            revision: 1,
            symbols: full.symbols.items,
            folds: full.folds.items,
            diagnostics: full.diagnostics.items,
        };
        for step in 0..40 {
            let revision = step + 2;
            // Alternating header edits preserve parser validity where it existed,
            // while moving every following symbol through CRLF and UTF-16 text.
            let (end, replacement) = match step % 4 {
                0 => (0, "// 😀\r\n"),
                1 => (7, ""),
                2 => (0, "  "),
                _ => (2, ""),
            };
            server.syntax_processor.syntax_update(&connection,&json!({"documentId":id,"previousRevision":revision-1,"revision":revision,"edits":[{"startOffset":0,"endOffset":end,"text":replacement}]})).unwrap();
            if step % 9 == 0 {
                continue;
            }
            let patch = decode(
                server
                    .syntax_processor
                    .syntax_query(
                        &connection,
                        &query(revision, Some(current.revision)),
                        &cancellation.token(),
                    )
                    .unwrap(),
            );
            assert_eq!(patch.base_revision, Some(current.revision));
            // A completed response can be discarded by the renderer after an edit.
            if step % 7 == 0 {
                continue;
            }
            for edit in patch.edits {
                current.apply_edit(edit);
            }
            current.symbols.splice(
                patch.symbols.start..patch.symbols.start + patch.symbols.delete_count,
                patch.symbols.items,
            );
            current.folds.splice(
                patch.folds.start..patch.folds.start + patch.folds.delete_count,
                patch.folds.items,
            );
            current.diagnostics.splice(
                patch.diagnostics.start..patch.diagnostics.start + patch.diagnostics.delete_count,
                patch.diagnostics.items,
            );
            current.revision = revision;
            let full = decode(
                server
                    .syntax_processor
                    .syntax_query(&connection, &query(revision, None), &cancellation.token())
                    .unwrap(),
            );
            assert_eq!(
                current.symbols, full.symbols.items,
                "{id} symbols revision {revision}"
            );
            assert_eq!(
                current.folds, full.folds.items,
                "{id} folds revision {revision}"
            );
            assert_eq!(
                current.diagnostics, full.diagnostics.items,
                "{id} diagnostics revision {revision}"
            );
        }
    }
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_markdown_snapshot_updates_send_only_effective_utf16_fact_edits() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let connection = server.connection();
    let cancellation = ash_async_utils::CancellationSource::new();
    let original = (0..20_000)
        .map(|i| format!("# Section{i} é😀\n\ncontent\n\ntext\n"))
        .collect::<String>();
    let changed = original.replacen("é😀", "ê🦀", 1);
    let query = |revision, base| json!({"documentId":"snapshots","operationId":"facts","revision":revision,"kind":"facts","tabSize":4,"factsRevision":base,"factsTabSize":4,"ranges":[],"lineIndex":null,"lines":[]});
    server
        .syntax_processor
        .syntax_open_shared(
            &connection,
            &json!({"documentId":"snapshots","language":"markdown","revision":1,"text":original}),
        )
        .unwrap();
    let first: ash_app_server_protocol::protocol::syntax::SyntaxQueryResult =
        serde_json::from_value(
            server
                .syntax_processor
                .syntax_query(&connection, &query(1, None), &cancellation.token())
                .unwrap(),
        )
        .unwrap();
    let first = first.facts.unwrap();
    let mut current = AppliedFacts {
        revision: 1,
        symbols: first.symbols.items,
        folds: first.folds.items,
        diagnostics: first.diagnostics.items,
    };
    assert_eq!(current.symbols.len(), 20_000);
    assert_eq!(
        current.folds.last().map(|f| (f.0, f.1)),
        Some((99_995, 99_999))
    );
    let mut previous_text = &original;
    for (revision, text) in [(2, &original), (3, &changed), (4, &changed), (5, &original)] {
        server.syntax_processor.syntax_update(&connection, &json!({"documentId":"snapshots","previousRevision":revision-1,"revision":revision,"edits":[{"startOffset":0,"endOffset":previous_text.encode_utf16().count(),"text":text}]})).unwrap();
        previous_text = text;
        // Skip a response to cover accumulation across an unchanged revision and
        // an actual edit, including the base retained after a discarded response.
        if revision == 4 {
            continue;
        }
        let response = server
            .syntax_processor
            .syntax_query(
                &connection,
                &query(revision, Some(current.revision)),
                &cancellation.token(),
            )
            .unwrap();
        assert!(
            serde_json::to_vec(&response).unwrap().len() < 2000,
            "snapshot edits must not resend 20,000 symbols and folds"
        );
        let patch: ash_app_server_protocol::protocol::syntax::SyntaxQueryResult =
            serde_json::from_value(response).unwrap();
        let patch = patch.facts.unwrap();
        assert_eq!(patch.base_revision, Some(current.revision));
        if revision == 2 {
            assert!(patch.edits.is_empty());
            assert!(patch.symbols.items.is_empty());
            assert!(patch.folds.items.is_empty());
        } else {
            assert_eq!(patch.edits, vec![[0, 11, 0, 14, 0, 14]]);
        }
        for edit in patch.edits {
            current.apply_edit(edit);
        }
        current.symbols.splice(
            patch.symbols.start..patch.symbols.start + patch.symbols.delete_count,
            patch.symbols.items,
        );
        current.folds.splice(
            patch.folds.start..patch.folds.start + patch.folds.delete_count,
            patch.folds.items,
        );
        current.diagnostics.splice(
            patch.diagnostics.start..patch.diagnostics.start + patch.diagnostics.delete_count,
            patch.diagnostics.items,
        );
        current.revision = revision;
        // Query a separate session so checking against a cold parse cannot alter
        // the incremental session's acknowledged base or pending changes.
        server
            .syntax_processor
            .syntax_open_shared(
                &connection,
                &json!({"documentId":"cold","language":"markdown","revision":revision,"text":text}),
            )
            .unwrap();
        let mut cold_query = query(revision, None);
        cold_query["documentId"] = json!("cold");
        let cold: ash_app_server_protocol::protocol::syntax::SyntaxQueryResult =
            serde_json::from_value(
                server
                    .syntax_processor
                    .syntax_query(&connection, &cold_query, &cancellation.token())
                    .unwrap(),
            )
            .unwrap();
        let cold = cold.facts.unwrap();
        assert_eq!(current.symbols, cold.symbols.items);
        assert_eq!(current.folds, cold.folds.items);
        assert_eq!(current.diagnostics, cold.diagnostics.items);
    }
    server.close_connection(connection).await;
}

#[test]
fn structure_does_not_hold_the_viewport_resource_or_its_session() {
    use super::super::request_dispatch::RequestLane;
    use ash_app_server_protocol::protocol::registry::ClientRequestSerializationScope;
    use ash_app_server_protocol::protocol::registry::client_method_definition;
    use ash_app_server_protocol::protocol::syntax::SyntaxQueryKindDto;
    let namespace = |kind: &str| {
        let params = json!({"kind":kind,"documentId":"shared"});
        let method = client_method_definition("syntax/query").unwrap();
        let Some(ClientRequestSerializationScope::ConnectionResource { namespace, .. }) =
            method.serialization_scope(&params).unwrap()
        else {
            panic!("expected per-document serialization")
        };
        (namespace, RequestLane::for_message("syntax/query", &params))
    };
    let (foreground, viewport_lane) = namespace("highlight");
    let (background, structure_lane) = namespace("facts");
    assert_ne!(foreground, background);
    assert_ne!(viewport_lane, structure_lane);
    let rev = DocumentRevision::new;
    let source = "const value = 1;\nconst next = 2;";
    let handle = super::SyntaxHandle::new(
        ash_syntax::SyntaxSession::open_shared(SyntaxLanguage::Javascript, rev(1), source).unwrap(),
    )
    .unwrap();
    let mut running = handle.for_query(SyntaxQueryKindDto::Facts, 1).unwrap();
    {
        // Keep the background guard alive for the entire edit and paint.
        let mut front = handle
            .viewport
            .try_lock()
            .expect("a running facts traversal must not hold the viewport lock");
        let edits = vec![ash_syntax::SyntaxEdit::insert(0, "x")];
        front.update(rev(2), &edits).unwrap();
        handle.record(rev(2), edits).unwrap();
        let (rows, _, _) = front.query_viewport(&[0..2], 4, &|| false).unwrap();
        let cold =
            SyntaxDocument::open(SyntaxLanguage::Javascript, rev(2), format!("x{source}")).unwrap();
        assert_eq!(rows, cold.editor_highlight(0..2, &|| false).unwrap());
    }
    let obsolete = || handle.revision.load(std::sync::atomic::Ordering::Acquire) != 1;
    assert!(matches!(
        running.facts_delta(4, None, &obsolete),
        Err(ash_syntax::SyntaxError::ParseCancelled)
    ));
    drop(running);
    assert!(handle.for_query(SyntaxQueryKindDto::Facts, 1).is_err());
    let mut latest = handle.for_query(SyntaxQueryKindDto::Facts, 2).unwrap();
    let facts = latest.facts_delta(4, None, &|| false).unwrap();
    assert!(!facts.delta.diagnostics.items.is_empty());
    drop(latest);
    // A bounded journal can reset to the latest foreground fork.
    *handle.journal.lock().unwrap() = None;
    let mut reset = handle.for_query(SyntaxQueryKindDto::Facts, 2).unwrap();
    let full = reset.facts_delta(4, Some((rev(1), 4)), &|| false).unwrap();
    assert!(full.base_revision.is_none());
    assert_eq!(facts.delta.diagnostics.items, full.delta.diagnostics.items);
}
