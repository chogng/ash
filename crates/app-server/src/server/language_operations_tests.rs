use ash_app_server_protocol::protocol::language::LanguageCompletionInsertTextFormatDto;
use ash_app_server_protocol::protocol::language::LanguageCompletionTriggerKindDto;
use ash_lsp_manager::LanguageCompletionInsertTextFormat;
use ash_lsp_manager::LanguageCompletionItem;
use ash_lsp_manager::LanguageCompletionItemKind;
use ash_lsp_manager::LanguageCompletionTrigger;
use ash_lsp_manager::LanguageTextEdit;
use ash_lsp_manager::LanguageTextRange;

use super::completion_item_to_dto;
use super::completion_trigger;
use super::language_text;
use super::language_text::MAX_LANGUAGE_TARGET_BYTES;

#[test]
fn empty_document_edit_range_round_trips_through_utf16() {
    let range = super::byte_range_to_utf16("", 0..0).unwrap();
    assert_eq!(super::utf8_byte_range("", range), Some(0..0));
    assert!(
        super::utf8_byte_range(
            "",
            super::LanguageRangeDto {
                start: super::LanguagePositionDto {
                    line_index: 0,
                    column_index: 0
                },
                end: super::LanguagePositionDto {
                    line_index: 0,
                    column_index: 1
                },
            },
        )
        .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn on_type_formatting_processor_rejects_invalid_character_and_position_before_resolving_the_directory()
 {
    let server = crate::tests::server().await;
    let mut connection = server.connection();
    crate::tests::initialize(&server, &mut connection).await;
    for (character, column) in [("", 0), (";;", 0), ("\0", 0), (";", 1)] {
        let cancellation = ash_async_utils::CancellationSource::new();
        let error = server.language_processor(connection.connection_id).language_on_type_formatting(
            &serde_json::json!({
                "operationId":"typing", "request":{
                    "document":{"path":"missing.rs", "languageId":"rust", "revision":1, "text":"🦀;"},
                    "position":{"lineIndex":0, "columnIndex":column}, "character":character,
                    "options":{"tabSize":2, "insertSpaces":true, "trimTrailingWhitespace":null}
                }
            }),
            &cancellation.token(),
        ).await.unwrap_err();
        assert_eq!(error.code, -32072);
        assert_eq!(
            error.message,
            ash_app_server_protocol::protocol::error::AppServerErrorName::LanguageRequestFailed
        );
    }
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn language_save_rejects_oversized_utf8_content_before_resolving_a_directory() {
    let server = crate::tests::server().await;
    let mut connection = server.connection();
    crate::tests::initialize(&server, &mut connection).await;
    let response = crate::tests::call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":2, "method":"language/save",
            "params":{"path":"demo.txt","text":"é".repeat(MAX_LANGUAGE_TARGET_BYTES / 2 + 1)}
        }),
    )
    .await;
    assert_eq!(response["error"]["code"], -32602, "{response}");
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn synchronize_edits_checks_the_combined_utf8_size_before_directory_access() {
    let server = crate::tests::server().await;
    let mut connection = server.connection();
    crate::tests::initialize(&server, &mut connection).await;
    let response = crate::tests::call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":2, "method":"language/synchronizeEdits",
            "params":{
                "path":"demo.txt","languageId":"plaintext","baseRevision":1,"revision":2,
                "edits":[
                    {"startOffset":0,"endOffset":0,"text":"é".repeat(MAX_LANGUAGE_TARGET_BYTES / 2)},
                    {"startOffset":0,"endOffset":0,"text":"x"}
                ]
            }
        }),
    )
    .await;
    assert_eq!(response["error"]["code"], -32602, "{response}");
    server.close_connection(connection).await;
}

#[test]
fn edited_document_limits_include_the_retained_utf8_text() {
    use ash_app_server_protocol::protocol::language::LanguageDocumentEditDto;
    use ash_lsp_manager::LanguageDocumentRevision;
    use ash_lsp_manager::LspDocumentSnapshot;

    let base = LspDocumentSnapshot::new(
        "demo.txt",
        "plaintext",
        LanguageDocumentRevision::INITIAL,
        "x",
    )
    .unwrap();
    let apply = |end_offset| {
        let edits = vec![LanguageDocumentEditDto {
            start_offset: 0,
            end_offset,
            text: "é".repeat(MAX_LANGUAGE_TARGET_BYTES / 2),
        }];
        language_text::validate_edit_size(&edits).unwrap();
        language_text::apply_document_edits(&base, LanguageDocumentRevision::new(2), edits)
    };
    assert!(apply(0).is_none());
    assert_eq!(base.text(), "x");
    assert_eq!(apply(1).unwrap().text().len(), MAX_LANGUAGE_TARGET_BYTES);
}

#[tokio::test]
async fn target_text_respects_read_limits_and_revocation() {
    use super::super::language_runtime::AppServerLanguageRuntime;
    use super::super::language_runtime::LanguageRuntimeGuard;
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;

    let root = tempfile::tempdir().unwrap();
    let dir = Dir::open_local(root.path()).unwrap();
    let relative = std::path::Path::new("target.txt");
    let absolute = dir.canonical_path().join(relative);
    let grant = Grant::for_environment(
        dir,
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ReadFiles]),
    );
    let files = ash_file_system::LocalFileSystem::new(grant.clone());
    let runtime = std::sync::Mutex::new(AppServerLanguageRuntime::new(Default::default()));
    let documents = LanguageRuntimeGuard::acquire(runtime.lock().unwrap(), 1)
        .await
        .document_snapshots();
    let read = || language_text::target_text(&documents, &files, &absolute, relative);
    let file = std::fs::File::create(&absolute).unwrap();
    file.set_len(MAX_LANGUAGE_TARGET_BYTES as u64 + 1).unwrap();
    assert!(read().is_none());
    file.set_len(MAX_LANGUAGE_TARGET_BYTES as u64).unwrap();
    assert_eq!(read().unwrap().len(), MAX_LANGUAGE_TARGET_BYTES);
    grant.revoke();
    assert!(read().is_none());
}

#[test]
fn completion_item_projection_preserves_utf16_and_snippet_semantics() {
    let item = LanguageCompletionItem {
        label: "println!".into(),
        kind: LanguageCompletionItemKind::Snippet,
        detail: Some("macro".into()),
        documentation: Some("Prints one line".into()),
        filter_text: Some("println".into()),
        sort_text: Some("001".into()),
        preselect: Some(true),
        commit_characters: vec!["(".into()],
        insert_text_format: LanguageCompletionInsertTextFormat::Snippet,
        edit: Some(LanguageTextEdit {
            range: LanguageTextRange::new(4..7),
            new_text: "println!($0)".into(),
        }),
        additional_text_edits: Vec::new(),
        command: None,
        provider_data: serde_json::Value::Null,
    };

    let dto = completion_item_to_dto("🦀pri", item).expect("completion DTO");

    assert_eq!(dto.range.start.column_index, 2);
    assert_eq!(dto.range.end.column_index, 5);
    assert_eq!(
        dto.insert_text_format,
        LanguageCompletionInsertTextFormatDto::Snippet
    );
    assert_eq!(dto.insert_text, "println!($0)");
}

#[test]
fn completion_trigger_rejects_ambiguous_character_shapes() {
    assert!(matches!(
        completion_trigger(LanguageCompletionTriggerKindDto::Invoke, None),
        Ok(LanguageCompletionTrigger::Invoked)
    ));
    assert!(matches!(
        completion_trigger(
            LanguageCompletionTriggerKindDto::TriggerCharacter,
            Some(".")
        ),
        Ok(LanguageCompletionTrigger::TriggerCharacter(character)) if character == "."
    ));
    assert!(completion_trigger(LanguageCompletionTriggerKindDto::Invoke, Some(".")).is_err());
    assert!(
        completion_trigger(
            LanguageCompletionTriggerKindDto::TriggerCharacter,
            Some("ab")
        )
        .is_err()
    );
    assert!(
        completion_trigger(
            LanguageCompletionTriggerKindDto::TriggerCharacter,
            Some("\n")
        )
        .is_err()
    );
}
