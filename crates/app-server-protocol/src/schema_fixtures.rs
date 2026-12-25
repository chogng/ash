use super::*;
use crate::protocol::config::ApprovalReviewModelSelectionDto;
use crate::protocol::config::ConfigUpdateParams;
use crate::protocol::config::ExecPolicyRuleUpsertParams;
use crate::protocol::config::GrepBackendDto;
use crate::protocol::config::LanguageServerModeDto;
use crate::protocol::config::McpServerUpsertParams;
use crate::protocol::config::SkillSourceAddParams;
use crate::protocol::fs::FsChanged;
use crate::protocol::registry::CLIENT_METHODS;
use crate::protocol::registry::HOST_METHODS;
use crate::protocol::registry::SERVER_NOTIFICATIONS;
use crate::protocol::session::SessionRequest;
use crate::protocol::session::SessionStartTurnParams;
use crate::protocol::slash_commands::SlashCommandArgumentModeDto;
use crate::protocol::slash_commands::SlashCommandDefinition;
use crate::protocol::text_document::{
    TextDocumentApplyParams, TextDocumentApplyResult, TextDocumentChangeDto, TextDocumentReadResult,
};
use crate::protocol::turn::InputItem;
use crate::rpc::JsonRpcFailure;
use crate::rpc::JsonRpcId;
use crate::rpc::JsonRpcNotification;
use crate::rpc::JsonRpcRequest;
use crate::rpc::JsonRpcSuccess;
use ash_protocol::ContentDigest;
use ash_protocol::Patch;
use ash_protocol::ReasoningEffort;
use ash_protocol::SkillId;
use ash_protocol::SkillName;
use ash_protocol::SkillRef;
use ash_protocol::SkillSourceId;
use ash_protocol::ThreadEvent;
use std::collections::BTreeSet;
use std::path::Path;

fn generated_typescript() -> String {
    typescript_files()
        .into_iter()
        .map(|(_, contents)| contents)
        .collect::<String>()
}

#[test]
fn project_root_environment_id_keeps_its_schema_name() {
    let schema = crate::export::protocol_schema_value();
    let definitions = &schema["$defs"];
    assert_eq!(definitions["EnvId"]["type"], "string");
    assert_eq!(
        definitions["ProjectRootDto"]["properties"]["environmentId"]["$ref"],
        "#/$defs/EnvId"
    );
}

#[test]
fn document_reads_require_the_callback_proof_and_preserve_it_on_disk_reads() {
    use crate::protocol::fs::FsReadFileParams;
    use crate::protocol::text_document::TextDocumentReadParams;
    let callback = serde_json::json!({"path":"/workspace/file", "readAccess":"operation-proof"});
    let parsed: TextDocumentReadParams = serde_json::from_value(callback.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), callback);
    assert!(
        serde_json::from_value::<TextDocumentReadParams>(
            serde_json::json!({"path":"/workspace/file"})
        )
        .is_err()
    );
    let read = serde_json::json!({"path":"/workspace/file", "readAccess":"operation-proof", "encoding":"utf8"});
    let parsed: FsReadFileParams = serde_json::from_value(read.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), read);
}

#[test]
fn filesystem_casing_preserves_directory_scopes_and_rejects_invalid_rules() {
    use crate::protocol::fs::FsReadPathCaseSensitivityParams;
    use crate::protocol::fs::FsReadPathCaseSensitivityResult;
    let request = serde_json::json!({"dirId":"workspace", "path":"Parent/missing.txt"});
    let parsed: FsReadPathCaseSensitivityParams = serde_json::from_value(request.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), request);
    let result = serde_json::json!({"scopes":[{"path":".","sensitivity":"sensitive"},{"path":"Parent","sensitivity":"insensitive"},{"path":"Parent/nested","sensitivity":"unknown"}]});
    let parsed: FsReadPathCaseSensitivityResult = serde_json::from_value(result.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap(), result);
    assert!(
        serde_json::from_value::<FsReadPathCaseSensitivityResult>(
            serde_json::json!({"scopes":[{"path":".","sensitivity":"guess"}]})
        )
        .is_err()
    );
}

#[test]
fn skill_enablement_preserves_optional_session_lookup_scope() {
    use crate::protocol::skills::SkillSetEnablementParams;
    let legacy = serde_json::json!({
        "commandId": "disable-review", "expectedRevision": 1,
        "skillId": { "source": "directory:skill-source:test", "name": "review" }, "enablement": "disabled"
    });
    let params: SkillSetEnablementParams = serde_json::from_value(legacy.clone()).unwrap();
    assert!(params.session_id.is_none());
    assert_eq!(serde_json::to_value(&params).unwrap(), legacy);
    let mut scoped = legacy;
    scoped["sessionId"] = serde_json::json!("session-review");
    let params: SkillSetEnablementParams = serde_json::from_value(scoped.clone()).unwrap();
    assert_eq!(
        params.session_id.as_ref().unwrap().as_str(),
        "session-review"
    );
    assert_eq!(serde_json::to_value(&params).unwrap(), scoped);
}

#[test]
fn skill_catalog_preserves_author_metadata_and_defaults_missing_metadata() {
    use crate::protocol::skills::SkillDto;
    let mut value = serde_json::json!({
        "id": {"source":"builtin:skill-source:ash-release","name":"create-instructions"},
        "description":"Create project instructions.", "sourceKind":"builtIn",
        "contentDigest":format!("sha256:{}", "a".repeat(64)),
        "enablement":"enabled", "compatibility":{"type":"compatible"},
        "metadata":{"author":"Ash","version":"1.0.0","updated-at":"2026-10-22"}
    });
    let skill: SkillDto = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(skill).unwrap(), value);
    value.as_object_mut().unwrap().remove("metadata");
    let skill: SkillDto = serde_json::from_value(value.clone()).unwrap();
    assert!(skill.metadata.is_empty());
    value["metadata"] = serde_json::json!({"author":42});
    assert!(serde_json::from_value::<SkillDto>(value).is_err());
}

#[test]
fn start_turn_reasoning_effort_round_trips_and_omitted_approval_inherits_profile() {
    let request = serde_json::json!({
        "type": "startTurn",
        "threadId": "thread-1",
        "expectedSequence": 1,
        "model": { "provider": "openai", "model": "gpt-6-astra" },
        "reasoningEffort": "high",
        "input": [{ "type": "text", "text": "hello" }]
    });
    let parsed: SessionRequest = serde_json::from_value(request.clone()).unwrap();
    assert!(matches!(
        &parsed,
        SessionRequest::StartTurn(SessionStartTurnParams {
            approval_mode: None,
            reasoning_effort: Some(ReasoningEffort::High),
            ..
        })
    ));
    assert_eq!(serde_json::to_value(parsed).unwrap(), request);
    let mut invalid = request.clone();
    invalid["unknownField"] = serde_json::json!(true);
    assert!(serde_json::from_value::<SessionRequest>(invalid).is_err());
    let mut explicit = request.clone();
    explicit["approvalMode"] = serde_json::json!("auto");
    let parsed: SessionRequest = serde_json::from_value(explicit.clone()).unwrap();
    assert!(matches!(
        &parsed,
        SessionRequest::StartTurn(SessionStartTurnParams {
            approval_mode: Some(ash_protocol::ApprovalMode::Auto),
            ..
        })
    ));
    assert_eq!(serde_json::to_value(parsed).unwrap(), explicit);
    let mut legacy = request;
    legacy.as_object_mut().unwrap().remove("reasoningEffort");
    let mut no_reasoning = legacy.clone();
    no_reasoning["reasoningEffort"] = serde_json::json!("none");
    let parsed: SessionRequest = serde_json::from_value(no_reasoning).unwrap();
    assert!(matches!(
        parsed,
        SessionRequest::StartTurn(SessionStartTurnParams {
            reasoning_effort: Some(ReasoningEffort::None),
            ..
        })
    ));
    let parsed: SessionRequest = serde_json::from_value(legacy).unwrap();
    assert!(matches!(
        parsed,
        SessionRequest::StartTurn(SessionStartTurnParams {
            reasoning_effort: None,
            ..
        })
    ));
}

#[test]
fn registry_method_and_notification_names_are_unique() {
    let methods = CLIENT_METHODS
        .iter()
        .map(|definition| definition.method)
        .collect::<BTreeSet<_>>();
    let notifications = SERVER_NOTIFICATIONS
        .iter()
        .map(|definition| definition.method)
        .collect::<BTreeSet<_>>();
    let host_methods = HOST_METHODS
        .iter()
        .map(|definition| definition.method)
        .collect::<BTreeSet<_>>();

    assert_eq!(methods.len(), CLIENT_METHODS.len());
    assert_eq!(notifications.len(), SERVER_NOTIFICATIONS.len());
    assert_eq!(host_methods.len(), HOST_METHODS.len());
    assert!(methods.contains("initialize"));
    assert!(methods.contains("session/request"));
    assert!(methods.contains("session/create"));
    assert!(methods.contains("session/thread/read"));
    assert!(methods.contains("session/thread/subscribe"));
    assert!(methods.contains("session/thread/unsubscribe"));
    for obsolete in [
        "session/thread/create",
        "session/thread/fork",
        "session/thread/rewind",
        "session/thread/archive",
        "session/complete",
        "session/archive",
        "session/stop",
        "session/model/set",
        "thread/read",
        "thread/subscribe",
        "thread/unsubscribe",
        "turn/start",
        "turn/shell/start",
        "turn/interrupt",
        "turn/interaction/resolve",
        "document/typst/compile",
    ] {
        assert!(
            !methods.contains(obsolete),
            "obsolete method remains registered: {obsolete}"
        );
    }
    assert!(methods.contains("fs/getMetadata"));
    assert!(methods.contains("fs/readDirectory"));
    assert!(methods.contains("fs/readFile"));
    assert!(methods.contains("fs/readBinaryFile"));
    assert!(methods.contains("fs/writeFile"));
    assert!(methods.contains("git/status"));
    assert!(methods.contains("git/repositories"));
    assert!(methods.contains("git/textDiff"));
    assert!(methods.contains("git/branch/list"));
    assert!(methods.contains("git/branch/switch"));
    assert!(methods.contains("git/stage"));
    assert!(methods.contains("git/unstage"));
    assert!(methods.contains("git/discardWorktree"));
    assert!(methods.contains("git/commit"));
    assert!(methods.contains("git/fetch"));
    assert!(methods.contains("git/pull"));
    assert!(methods.contains("git/push"));
    assert!(methods.contains("grep/search/start"));
    assert!(methods.contains("grep/search/read"));
    assert!(methods.contains("grep/search/cancel"));
    assert!(methods.contains("codebase/status"));
    assert!(methods.contains("codebase/search"));
    assert!(methods.contains("codebase/retrieve"));
    assert!(methods.contains("codebase/rebuild"));
    assert!(methods.contains("terminal/profile/list"));
    assert!(methods.contains("terminal/create"));
    assert!(methods.contains("terminal/attach"));
    assert!(methods.contains("terminal/write"));
    assert!(methods.contains("terminal/resize"));
    assert!(methods.contains("terminal/read"));
    assert!(methods.contains("terminal/close"));
    assert!(methods.contains("textDocument/confirmRename"));
    assert!(methods.contains("plugin/request/upsert"));
    assert!(methods.contains("hook/upsert"));
    assert!(methods.contains("memory/add"));
    assert!(methods.contains("memory/list"));
    assert!(methods.contains("memory/read"));
    assert!(methods.contains("memory/search"));
    assert!(methods.contains("memory/delete"));
    assert!(methods.contains("memory/citation/read"));
    assert!(methods.contains("memory/policy/read"));
    assert!(methods.contains("memory/policy/update"));
    assert!(methods.contains("memoryDiagnostics/start"));
    assert!(!methods.contains("memory/start"));
    assert!(notifications.contains("session/changed"));
    assert!(notifications.contains("session/thread/update"));
    assert!(notifications.contains("agent/request"));
    assert!(!notifications.contains("thread/update"));
    assert!(notifications.contains("git/statusChanged"));
    assert!(notifications.contains("fs/changed"));
    assert!(notifications.contains("memory/changed"));
    assert_eq!(
        host_methods,
        BTreeSet::from([
            "app/request",
            "ide/hostRequest",
            "hostResource/read",
            "hostResource/release",
            "browser/close",
            "browser/sharing/set",
            "extensionClient/request",
            "browser/create",
            "browser/canvases/list",
            "browser/list",
            "browser/observe",
            "browser/perform",
            "textDocument/apply",
            "textDocument/applyRename",
            "textDocument/list",
            "textDocument/prepareRename",
            "textDocument/read",
            "textDocument/references",
            "textDocument/release",
        ])
    );
}

#[test]
fn issue_browser_and_agent_session_types_are_declared_without_workflow_methods() {
    let output = generated_typescript();
    for name in [
        "IssueConfigDto",
        "IssueConfigureParams",
        "IssueRepository",
        "IssueSummary",
        "IssueState",
        "IssueListParams",
        "IssueListResult",
        "IssueReadParams",
        "IssueReadResult",
        "IssueComment",
    ] {
        assert!(
            output.contains(&format!("export type {name} =")),
            "missing {name}"
        );
    }
    assert!(output.contains(
        "\"issue/configure\": { params: IssueConfigureParams; response: ConfigCommandResult }"
    ));
    for removed in [
        "issue/workflow/",
        "issue/assignment/",
        "issue/assignments/",
        "issue/task/",
        "issue/pr/",
        "issue/plan",
    ] {
        assert!(!output.contains(removed));
    }
    assert!(output.contains("AgentRoleSelection"));
}

#[test]
fn turn_input_items_preserve_ordered_text_context_image_and_skill_shapes() {
    let input = vec![
        InputItem::Issue { number: 3 },
        InputItem::Text {
            text: "describe".into(),
        },
        InputItem::Context {
            source_url: None,
            name: "Git commit abc1234".into(),
            content: "diff --git a/file b/file".into(),
        },
        InputItem::LocalAttachment {
            uri: "file:///outside/report.txt".into(),
            kind: ash_protocol::LocalAttachmentKind::File,
        },
        InputItem::ChatReference {
            name: "Earlier design".into(),
            session_id: ash_protocol::SessionId::new("design-session").unwrap(),
            thread_id: ash_protocol::ThreadId::new("design-branch").unwrap(),
        },
        InputItem::ToolSelection {
            artifact: None,
            scope: None,
            disabled: vec![ash_protocol::ToolName::new("shell-command").unwrap()],
        },
        InputItem::Image {
            url: "https://example.test/image.png".into(),
        },
        InputItem::Instruction {
            path: "/workspace/.ash/instructions/review.md".into(),
        },
        InputItem::Skill {
            skill: SkillRef::pinned(
                SkillId::new(
                    SkillSourceId::new("user:skill-source:personal").unwrap(),
                    SkillName::new("review").unwrap(),
                ),
                ContentDigest::sha256(b"skill"),
            ),
        },
    ];

    assert_eq!(
        serde_json::to_value(input).unwrap(),
        serde_json::json!([
            {"type": "issue", "number": 3},
            {"type": "text", "text": "describe"},
            {
                "type": "context",
                "name": "Git commit abc1234",
                "content": "diff --git a/file b/file"
            },
            {
                "type": "localAttachment",
                "uri": "file:///outside/report.txt",
                "kind": "file"
            },
            {
                "type": "chatReference",
                "name": "Earlier design",
                "sessionId": "design-session",
                "threadId": "design-branch"
            },
            {"type":"toolSelection", "disabled":["shell-command"]},
            {"type": "image", "url": "https://example.test/image.png"},
            {"type":"instruction", "path":"/workspace/.ash/instructions/review.md"},
            {
                "type": "skill",
                "skill": {
                    "id": {
                        "source": "user:skill-source:personal",
                        "name": "review"
                    },
                    "version": {
                        "type": "pinnedDigest",
                        "digest": "sha256:9c53c074d7ac6a2728b638ac1f376c5fa9eb8f71603017c3ea638c2fd40548df"
                    }
                }
            }
        ])
    );
}

#[test]
fn filesystem_change_hints_are_relative_or_request_a_rescan() {
    assert_eq!(
        serde_json::to_value(FsChanged::PathsChanged {
            dir_id: None,
            paths: vec!["src/lib.rs".into()],
        })
        .unwrap(),
        serde_json::json!({"type":"pathsChanged","paths":["src/lib.rs"]}),
    );
    assert_eq!(
        serde_json::to_value(FsChanged::RescanRequired { dir_id: None }).unwrap(),
        serde_json::json!({"type":"rescanRequired"}),
    );
}

#[test]
fn filesystem_byte_writes_accept_explicit_options_and_legacy_paste_requests() {
    use crate::protocol::fs::FsFileWriteMode;
    use crate::protocol::fs::FsWriteBinaryFileParams;

    let legacy = serde_json::json!({"path":"bytes.bin","dataBase64":"AP8="});
    let decoded: FsWriteBinaryFileParams = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(decoded.options, None);
    assert_eq!(serde_json::to_value(decoded).unwrap(), legacy);

    let conditional = serde_json::json!({
        "path":"bytes.bin","dataBase64":"AP8=",
        "options":{"mode":"replace","expectedRevision":"previous"}
    });
    let decoded: FsWriteBinaryFileParams = serde_json::from_value(conditional.clone()).unwrap();
    assert_eq!(
        decoded.options.as_ref().unwrap().mode,
        FsFileWriteMode::Replace
    );
    assert_eq!(serde_json::to_value(decoded).unwrap(), conditional);
    assert!(
        serde_json::from_value::<FsWriteBinaryFileParams>(serde_json::json!({
            "path":"bytes.bin","dataBase64":"AP8=","options":{"mode":"append"}
        }))
        .is_err()
    );
}

#[test]
fn slash_command_definition_preserves_discovery_and_argument_shape() {
    let definition = SlashCommandDefinition {
        name: "diagnose".into(),
        description: "inspect the current directory".into(),
        argument_mode: SlashCommandArgumentModeDto::Optional,
        argument_hint: None,
    };

    assert_eq!(
        serde_json::to_value(definition).unwrap(),
        serde_json::json!({
            "name": "diagnose",
            "description": "inspect the current directory",
            "argumentMode": "optional"
        })
    );

    let with_hint = SlashCommandDefinition {
        name: "cd".into(),
        description: "move this session to a new working directory".into(),
        argument_mode: SlashCommandArgumentModeDto::Optional,
        argument_hint: Some("<path>".into()),
    };

    assert_eq!(
        serde_json::to_value(with_hint).unwrap(),
        serde_json::json!({
            "name": "cd",
            "description": "move this session to a new working directory",
            "argumentMode": "optional",
            "argumentHint": "<path>"
        })
    );
}

#[test]
fn frontend_session_requirements_are_exported_from_the_rust_compatibility_owner() {
    let requirements = crate::protocol::initialize::REQUIRED_SESSION_CAPABILITIES
        .iter()
        .map(|requirement| match requirement {
            crate::protocol::initialize::CapabilityRequirement::Enabled(name) => *name,
            crate::protocol::initialize::CapabilityRequirement::Contract { .. } => {
                panic!("unexpected session contract requirement")
            }
        })
        .collect::<Vec<_>>();
    let files = typescript_files()
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();
    let protocol = &files[Path::new("protocol.ts")];
    assert!(protocol.contains(&format!(
        "export const APP_SERVER_REQUIRED_SESSION_CAPABILITIES = {} as const;",
        serde_json::to_string(&requirements).unwrap()
    )));
    assert!(files[Path::new("index.ts")].contains("APP_SERVER_REQUIRED_SESSION_CAPABILITIES"));
}

#[test]
fn rpc_envelopes_preserve_json_rpc_2_shape() {
    let request = JsonRpcRequest::new(
        JsonRpcId::Number(7),
        "session/list".into(),
        serde_json::json!({}),
    );
    let notification = JsonRpcNotification::new(
        "session/thread/update".into(),
        serde_json::json!({
            "sessionId": "session-1",
            "threadId": "thread-1",
            "durableSequence": 1,
            "update": {
                "type": "committed",
                "event": {
                    "type": "threadCreated",
                    "access": "workspace",
                    "sessionId": "session-1",
                    "threadId": "thread-1",
                    "title": "Thread"
                }
            }
        }),
    );
    let success = JsonRpcSuccess::new(JsonRpcId::Number(7), serde_json::json!({}));
    let failure = JsonRpcFailure::new(
        JsonRpcId::Null(()),
        serde_json::json!({"code": -32600, "message": "InvalidRequest", "data": null}),
    );

    assert_eq!(
        serde_json::to_value(request).unwrap(),
        serde_json::json!({"jsonrpc": "2.0", "id": 7, "method": "session/list", "params": {}}),
    );
    assert_eq!(
        serde_json::to_value(notification).unwrap(),
        serde_json::json!({
            "jsonrpc": "2.0",
            "method": "session/thread/update",
            "params": {
                "sessionId": "session-1",
                "threadId": "thread-1",
                "durableSequence": 1,
                "update": {
                    "type": "committed",
                    "event": {
                        "type": "threadCreated",
                        "access": "workspace",
                        "sessionId": "session-1",
                        "threadId": "thread-1",
                        "title": "Thread"
                    }
                }
            }
        }),
    );
    assert_eq!(
        serde_json::to_value(success).unwrap(),
        serde_json::json!({"jsonrpc": "2.0", "id": 7, "result": {}}),
    );
    assert_eq!(
        serde_json::to_value(failure).unwrap(),
        serde_json::json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32600, "message": "InvalidRequest", "data": null}}),
    );
}

#[test]
fn dto_driven_typescript_preserves_model_ref_and_patch_shape() {
    let typescript = generated_typescript();

    assert!(typescript.contains("export type ModelRef = { provider: string, model: string, };"));
    for field in [
        "export type ModelCatalogEntry = { model: ModelRef, display_name: string,",
        "context_window: number | null,",
        "default_context_window: number | null,",
        "long_context: boolean | null,",
        "selected_acceleration: string | null,",
        "maximum_context_window: number | null,",
        "capabilities: ModelCapabilities,",
        "description: string | null,",
        "supported_reasoning_efforts: Array<ModelReasoningEffortOption>,",
        "default_reasoning_effort: ReasoningEffort | null,",
        "effective_reasoning_effort?: ReasoningEffort | null,",
    ] {
        assert!(typescript.contains(field), "missing catalog field: {field}");
    }

    assert!(
        typescript
            .contains("export type ApprovalReviewModelSelection = { \"type\": \"automatic\" }")
    );
    assert!(typescript.contains("model: ModelRef | null"));
    assert!(typescript.contains("model?: ModelRef | null"));
    assert!(typescript.contains("modelReasoningEffort?: ReasoningEffort | null"));
    assert!(typescript.contains("approvalReviewModel: ApprovalReviewModelSelection"));
    assert!(typescript.contains("approvalReviewModel?: ApprovalReviewModelSelection | null"));
    assert!(
        typescript.contains("export type ActionApprovalDecision = \"approveOnce\" | \"approveForSession\" | \"approveFileWriteForSession\" | \"approveCommandPrefixForSession\" | \"approveAndSaveRule\" | \"decline\"")
    );
    assert!(typescript.contains("{ \"type\": \"approval\", request: ActionApprovalRequest, }"));
    assert!(typescript.contains("{ \"type\": \"approval\", response: ActionApprovalResponse, }"));
    assert!(typescript.contains("expectedRevision: number"));
    assert!(typescript.contains("export type ProviderConfigDto ="));
    assert!(typescript.contains("export type ModelContextConfigDto ="));
    assert!(typescript.contains("modelContext?: { [key in string]: ModelContextConfigDto }"));
    assert!(typescript.contains(r#""provider/configure": { method: "provider/configure" }"#));
    assert!(typescript.contains(r#""provider/list": { method: "provider/list" }"#));
    assert!(typescript.contains(r#""provider/apiKey/set": { method: "provider/apiKey/set" }"#));
    assert!(typescript.contains("export type ProviderCatalogEntryDto ="));
    assert!(typescript.contains("export type McpServerConfigDto ="));
    assert!(typescript.contains("credentialRef: string"));
    assert!(typescript.contains("export type SkillSourceConfigDto ="));
    assert!(typescript.contains("export type PluginRequestDto ="));
    assert!(typescript.contains("export type HookConfigDto ="));
    assert!(typescript.contains(
        "export type LanguageFoldingRangesParams = { document: LanguageDocumentDto, previousResultId?: string, };"
    ));
    assert!(typescript.contains(
        "export type LanguageFoldingSplice = { start: number, deleteCount: number, suffixShift: number, };"
    ));
    assert!(typescript.contains(
        "ranges: Array<LanguageFoldingRangeDto>, resultId?: string, splice?: LanguageFoldingSplice,"
    ));
    assert!(typescript.contains("export type LanguageServerModeDto = \"disabled\" | \"enabled\";"));
    assert!(typescript.contains(r#""mcp/server/upsert": { method: "mcp/server/upsert" }"#));
    assert!(typescript.contains(r#""skill/source/add": { method: "skill/source/add" }"#));
    assert!(typescript.contains(r#""plugin/request/upsert": { method: "plugin/request/upsert" }"#));
    assert!(typescript.contains(r#""hook/upsert": { method: "hook/upsert" }"#));
    assert!(typescript.contains("export type SkillName = string;"));
    assert!(typescript.contains("export type SkillSourceId = string;"));
    assert!(typescript.contains("export type ContentDigest = string;"));
    assert!(typescript.contains("export type SkillRef ="));
    assert!(typescript.contains("export type FrozenSkillActivation ="));
    assert!(typescript.contains("export type ContextCheckpoint ="));
    assert!(typescript.contains(r#"{ "type": "skill", skill: SkillRef, }"#));
    assert!(typescript.contains(r#""skills/list": { method: "skills/list" }"#));
    assert!(typescript.contains(r#""skill/resource/open": { method: "skill/resource/open" }"#));
    assert!(typescript.contains(r#""skills/changed": { method: "skills/changed" }"#));
    assert!(typescript.contains(r#""git/statusChanged": { method: "git/statusChanged" }"#));
    assert!(!typescript.contains("preferredModel:"));
    assert!(typescript.contains(r#""type": "toolResult""#));
    assert!(typescript.contains("export type ToolName = string;"));
    assert!(typescript.contains("items: Array<ThreadItem>"));
    assert!(!typescript.contains("items?: Array<ThreadItem>"));
    assert!(typescript.contains("export type Session ="));
    assert!(typescript.contains("parentSequence: number"));
    assert!(typescript.contains("export type ToolExecutionAuthority ="));
    assert!(typescript.contains(r#"{ "type": "autoReviewed", assessmentId: string, }"#));
    assert!(typescript.contains("export type ProcessExecutionOutput ="));
    assert!(typescript.contains("export type SandboxDenialOutput ="));
    assert!(typescript.contains("replaySafety: ToolReplaySafety"));
    assert!(typescript.contains("dataBase64: string"));
    assert!(typescript.contains("decodedLength: number"));
    assert!(!typescript.contains(
        "ResourceReadResult = { resourceId: string, offset: number, data: Array<number>"
    ));
    assert!(typescript.contains("export const APP_SERVER_METHODS:"));
    assert!(typescript.contains(r#""session/create": { method: "session/create" }"#));
    assert!(typescript.contains(r#""session/request": { method: "session/request" }"#));
    assert!(typescript.contains(r#""session/thread/read": { method: "session/thread/read" }"#));
    assert!(
        typescript
            .contains(r#""session/thread/subscribe": { method: "session/thread/subscribe" }"#)
    );
    assert!(
        typescript
            .contains(r#""session/thread/unsubscribe": { method: "session/thread/unsubscribe" }"#)
    );
    assert!(!typescript.contains(r#""turn/start": { method: "turn/start" }"#));
    assert!(!typescript.contains(r#""turn/shell/start": { method: "turn/shell/start" }"#));
    assert!(typescript.contains(
        r#"export type InputItem = { "type": "issue", number: number, } | { "type": "text", text: string, } | { "type": "context", name: string, content: string,"#
    ));
    assert!(typescript.contains(
        r#"sourceUrl?: string | null, } | { "type": "localAttachment", uri: string, kind: LocalAttachmentKind, } | { "type": "chatReference", name: string, sessionId: SessionId, threadId: ThreadId, }"#
    ));
    assert!(typescript.contains("sourceUrl?: string | null, localAttachment?: LocalAttachment, }"));
    assert!(typescript.contains(
        r#"{ "type": "hostResource", name: string, resource: HostResourceRef, } | { "type": "toolSelection", artifact?: ArtifactIntent, disabled: Array<ToolName>,"#
    ));
    assert!(typescript.contains("threadRecapModel?: TaskModelSelectionDto | null"));
    assert!(typescript.contains("recap?: string | null"));
    assert!(typescript.contains(
        r#"{ "type": "threadRecapUpdated", threadId: ThreadId, turnId: TurnId, text: string, }"#
    ));
    assert!(typescript.contains("scope?: ToolScope | null,"));
    assert!(!typescript.contains("InputItemKind"));
    assert!(typescript.contains(r#"{ "type": "userImage""#));
    assert!(typescript.contains(r#"{ "type": "userImageAttachment""#));
    assert!(
        !typescript
            .contains(r#""turn/interaction/resolve": { method: "turn/interaction/resolve" }"#)
    );
    assert!(typescript.contains(r#""fs/getMetadata": { method: "fs/getMetadata" }"#));
    assert!(typescript.contains(r#""fs/readDirectory": { method: "fs/readDirectory" }"#));
    assert!(typescript.contains(r#""fs/readFile": { method: "fs/readFile" }"#));
    assert!(typescript.contains(r#""fs/readBinaryFile": { method: "fs/readBinaryFile" }"#));
    assert!(typescript.contains(r#""fs/writeFile": { method: "fs/writeFile" }"#));
    assert!(typescript.contains("export type SessionDirSelector ="));
    assert!(typescript.contains("export type DirContributionsDto ="));
    assert!(typescript.contains(r#""fs/changed": { method: "fs/changed" }"#));
    assert!(typescript.contains(r#""grep/search/start": { method: "grep/search/start" }"#));
    assert!(typescript.contains(r#""codebase/search": { method: "codebase/search" }"#));
    assert!(typescript.contains(r#""codebase/retrieve": { method: "codebase/retrieve" }"#));
    assert!(typescript.contains(r#""codebase/cloud/status": { method: "codebase/cloud/status" }"#));
    assert!(
        typescript.contains(r#""codebase/cloud/preview": { method: "codebase/cloud/preview" }"#)
    );
    assert!(
        typescript
            .contains(r#""codebase/cloud/authorize": { method: "codebase/cloud/authorize" }"#)
    );
    assert!(typescript.contains(r#""codebase/cloud/sync": { method: "codebase/cloud/sync" }"#));
    assert!(typescript.contains(r#""codebase/cloud/revoke": { method: "codebase/cloud/revoke" }"#));
    assert!(typescript.contains(r#""terminal/profile/list": { method: "terminal/profile/list" }"#));
    assert!(typescript.contains(r#""terminal/create": { method: "terminal/create" }"#));
    assert!(typescript.contains(r#""terminal/attach": { method: "terminal/attach" }"#));
    assert!(typescript.contains(r#""terminal/read": { method: "terminal/read" }"#));
    assert!(typescript.contains("export type TerminalProfile ="));
    assert!(typescript.contains("profileId: string"));
    assert!(typescript.contains("export type TerminalProfileSelection ="));
    assert!(typescript.contains("export type TerminalProfileListResult ="));
    assert!(typescript.contains("export type TerminalLifecycle ="));
    assert!(typescript.contains("export type TerminalReconnectLease ="));
    assert!(typescript.contains("export type TerminalAttachParams ="));
    assert!(typescript.contains("export type TerminalAttachResult ="));
    assert!(typescript.contains("export type TerminalCommandStatus ="));
    assert!(typescript.contains("export type TerminalCommandStatusEvent ="));
    assert!(typescript.contains("export type TerminalReadResult ="));
    assert!(typescript.contains("export type ContentSearchMatch ="));
    assert!(typescript.contains("export type CodebaseStatusResult ="));
    assert!(typescript.contains("sourceState: CodebaseStateDto"));
    assert!(typescript.contains("embedding: CodebaseEmbeddingStatusDto"));
    assert!(typescript.contains("export type CodebaseSearchResult ="));
    assert!(typescript.contains("export type CodebaseRetrievalResult ="));
    assert!(typescript.contains("rrfScore: number"));
    assert!(
        typescript.contains("export type CodebaseDeploymentModeDto = \"localOnly\" | \"cloud\";")
    );
    assert!(!typescript.contains("CloudCodebaseModeDto"));
    assert!(!typescript.contains("cloudManaged"));
    assert!(typescript.contains("export type CloudCodebaseSelectionDto ="));
    assert!(typescript.contains("export type CloudCodebaseStatusResult ="));
    assert!(typescript.contains("syncedLocalGeneration: number | null"));
    assert!(typescript.contains("export type TurnInteraction ="));
    assert!(typescript.contains("export type PendingInteraction ="));
    assert!(
        typescript.contains("export type ToolMode = \"direct\" | \"codeMode\" | \"codeModeOnly\";")
    );
    assert!(typescript.contains("export const APP_SERVER_NOTIFICATIONS:"));
    assert!(!typescript.contains("ThreadStartParams"));
}

#[test]
fn dto_driven_schema_contains_registered_rpc_envelopes() {
    let schema: serde_json::Value = serde_json::from_str(&json_schema()).unwrap();
    let definitions = schema["$defs"]
        .as_object()
        .expect("generated schema should contain shared definitions");

    assert!(definitions.contains_key("JsonRpcRequest"));
    assert!(definitions.contains_key("JsonRpcResponse"));
    assert!(definitions.contains_key("JsonRpcNotification"));
    assert!(definitions.contains_key("ModelRefDto"));
    assert!(definitions.contains_key("ApprovalReviewModelSelectionDto"));
    assert!(definitions.contains_key("ActionApprovalRequest"));
    assert!(definitions.contains_key("ActionApprovalResponse"));
    assert!(definitions.contains_key("McpServerConfigDto"));
    assert!(definitions.contains_key("SkillSourceConfigDto"));
    assert!(definitions.contains_key("Session"));
    assert!(definitions.contains_key("ThreadItem"));
    assert!(definitions.contains_key("ToolMode"));
    assert!(definitions.contains_key("ContentSearchStartParams"));
    assert!(definitions.contains_key("ContentSearchReadResult"));
    assert!(definitions.contains_key("CodebaseStatusResult"));
    assert!(definitions.contains_key("CodebaseEmbeddingStatusDto"));
    assert!(definitions.contains_key("CodebaseSearchParams"));
    assert!(definitions.contains_key("CodebaseSearchResult"));
    assert!(definitions.contains_key("CodebaseRetrievalParams"));
    assert!(definitions.contains_key("CodebaseRetrievalResult"));
    assert!(definitions.contains_key("TerminalProfile"));
    assert!(definitions.contains_key("TerminalProfileSelection"));
    assert!(definitions.contains_key("TerminalProfileListResult"));
    assert!(definitions.contains_key("TerminalCreateParams"));
    assert!(definitions.contains_key("TerminalLifecycle"));
    assert!(definitions.contains_key("TerminalReconnectLease"));
    assert!(definitions.contains_key("TerminalAttachParams"));
    assert!(definitions.contains_key("TerminalAttachResult"));
    assert!(definitions.contains_key("TerminalCommandStatus"));
    assert!(definitions.contains_key("TerminalCommandStatusEvent"));
    assert!(definitions.contains_key("TerminalReadResult"));
    assert!(definitions.contains_key("TerminalProcessReady"));
    assert!(definitions.contains_key("TerminalProcessInfo"));
    assert!(definitions.contains_key("TerminalProcessInfoParams"));
    assert!(definitions.contains_key("TerminalWriteBinaryParams"));
    assert!(definitions.contains_key("TerminalSendSignalParams"));
    assert_eq!(
        definitions["TerminalProcessReady"]["properties"]["pid"]["minimum"],
        1
    );
    assert!(definitions.contains_key("GitStatusResult"));
    assert!(
        definitions["GitStatusResult"]["required"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("historyRevision"))
    );
    assert!(definitions.contains_key("GitPathsParams"));
    assert!(definitions.contains_key("GitCommitParams"));
    assert_eq!(
        definitions["GitCommitParams"]["required"],
        serde_json::json!(["message"])
    );
    assert!(definitions["GitCommitParams"]["properties"]["scope"].is_object());
    assert!(definitions["GitCommitParams"]["properties"]["mode"].is_object());
    assert!(definitions["GitCommitParams"]["properties"]["signoff"].is_object());
    assert!(definitions["GitCommitParams"]["properties"]["signing"].is_object());
    assert!(definitions["GitCommitParams"]["properties"]["empty"].is_object());
    assert_eq!(
        definitions["GitCommitSigningDto"]["enum"],
        serde_json::json!(["configured", "required"])
    );
    assert_eq!(
        definitions["GitEmptyCommitPolicyDto"]["enum"],
        serde_json::json!(["reject", "allow"])
    );
    assert!(definitions["GitCommitParams"]["properties"]["expectedHead"].is_object());
    assert_eq!(
        definitions["GitCommitScopeDto"]["enum"],
        serde_json::json!(["staged", "tracked", "includeUntracked"])
    );
    assert_eq!(
        definitions["GitCommitModeDto"]["enum"],
        serde_json::json!(["create", "amend"])
    );
    assert_eq!(
        definitions["GitCommitSignoffDto"]["enum"],
        serde_json::json!(["none", "add"])
    );
    assert!(definitions.contains_key("GitOperationResult"));
    assert!(definitions.contains_key("GitCommitResult"));
    assert_eq!(definitions["ThreadId"]["minLength"], 1);
    assert_eq!(definitions["SessionId"]["minLength"], 1);
    assert_eq!(definitions["CommandId"]["minLength"], 1);
    assert_eq!(definitions["MemoryId"]["pattern"], "^[A-Za-z0-9._:-]+$");
    let start_turn_request = definitions["SessionRequest"]["oneOf"]
        .as_array()
        .expect("SessionRequest should be a tagged union")
        .iter()
        .find(|request| request["properties"]["type"]["const"] == "startTurn")
        .expect("SessionRequest should contain startTurn");
    assert_eq!(start_turn_request["properties"]["input"]["minItems"], 1);
    assert_eq!(
        definitions["ResourceReadParams"]["properties"]["maxBytes"]["maximum"],
        262_144
    );
    for name in [
        "ResourceMetadataParams",
        "ResourceReadParams",
        "ResourceReleaseParams",
    ] {
        assert!(definitions[name]["properties"].get("sessionId").is_none());
        assert_eq!(definitions[name]["additionalProperties"], false);
    }
    assert!(definitions["ResourceReadResult"]["properties"]["dataBase64"].is_object());
    assert_eq!(
        definitions["ResourceReadResult"]["properties"]["decodedLength"]["maximum"],
        262_144
    );
    assert!(
        definitions["ResourceReadResult"]["properties"]
            .get("data")
            .is_none()
    );
}

#[test]
fn resource_requests_reject_the_removed_session_selector() {
    use crate::protocol::resources::ResourceMetadataParams;
    use crate::protocol::resources::ResourceReadParams;
    use crate::protocol::resources::ResourceReleaseParams;
    let legacy = serde_json::json!({"resourceId":"resource", "sessionId":"session"});
    assert!(serde_json::from_value::<ResourceMetadataParams>(legacy.clone()).is_err());
    assert!(serde_json::from_value::<ResourceReleaseParams>(legacy).is_err());
    assert!(
        serde_json::from_value::<ResourceReadParams>(serde_json::json!({
            "resourceId":"resource", "sessionId":"session", "offset":0, "maxBytes":1
        }))
        .is_err()
    );
}

#[test]
fn config_patch_fixture_round_trips_the_provider_scoped_model() {
    let fixture = serde_json::json!({
        "commandId": "config-model",
        "expectedRevision": 4,
        "model": {
            "provider": "openai",
            "model": "gpt-5.6"
        },
        "modelReasoningEffort": "high",
        "approvalReviewModel": {
            "type": "explicit",
            "connection": "chatgpt-subscription",
            "reasoningEffort": "low",
            "model": {
                "provider": "openai",
                "model": "codex-auto-review"
            }
        },
        "threadTitleModel": {"provider": "openai", "model": "gpt-6-luna", "reasoningEffort": "high"},
        "threadRecapModel": {"provider": "openai", "model": "gpt-6-luna"},
        "codeReviewModel": null,
        "grepBackend": "tgrep"
    });
    let params: ConfigUpdateParams = serde_json::from_value(fixture.clone()).unwrap();

    assert!(matches!(
        &params.model,
        Patch::Value(model) if model.provider == "openai"
    ));
    assert_eq!(
        params.model_reasoning_effort,
        Patch::Value(ReasoningEffort::High)
    );
    assert!(matches!(
        &params.approval_review_model,
        Patch::Value(ApprovalReviewModelSelectionDto::Explicit { model, connection, reasoning_effort })
            if model.model == "codex-auto-review" && connection.as_deref() == Some("chatgpt-subscription")
                && reasoning_effort == &Some(ReasoningEffort::Low)
    ));
    assert!(matches!(
        &params.thread_title_model,
        Patch::Value(selection) if selection.reasoning_effort == Some(ReasoningEffort::High)
    ));
    assert!(matches!(
        &params.thread_recap_model,
        Patch::Value(selection) if selection.reasoning_effort.is_none()
    ));
    assert_eq!(params.code_review_model, Patch::Null);
    assert_eq!(params.expected_revision, 4);
    assert_eq!(params.grep_backend, Patch::Value(GrepBackendDto::Tgrep));
    assert_eq!(serde_json::to_value(params).unwrap(), fixture);
}

#[test]
fn config_patch_distinguishes_missing_null_and_value() {
    let missing: ConfigUpdateParams = serde_json::from_value(serde_json::json!({
        "commandId": "missing",
        "expectedRevision": 0
    }))
    .unwrap();
    let null: ConfigUpdateParams = serde_json::from_value(serde_json::json!({
        "commandId": "null",
        "expectedRevision": 3,
        "model": null,
        "approvalReviewModel": null,
        "grepBackend": null,
        "gui": null,
        "tui": null
    }))
    .unwrap();

    assert_eq!(missing.model, Patch::Missing);
    assert_eq!(missing.approval_review_model, Patch::Missing);
    assert_eq!(missing.grep_backend, Patch::Missing);
    assert_eq!(missing.gui, Patch::Missing);
    assert_eq!(missing.tui, Patch::Missing);
    assert_eq!(missing.expected_revision, 0);
    assert_eq!(null.model, Patch::Null);
    assert_eq!(null.approval_review_model, Patch::Null);
    assert_eq!(null.grep_backend, Patch::Null);
    assert_eq!(null.gui, Patch::Null);
    assert_eq!(null.tui, Patch::Null);
    assert_eq!(
        serde_json::to_value(missing).unwrap(),
        serde_json::json!({"commandId": "missing", "expectedRevision": 0})
    );
    assert_eq!(
        serde_json::to_value(null).unwrap(),
        serde_json::json!({
            "commandId": "null",
            "expectedRevision": 3,
            "model": null,
            "approvalReviewModel": null,
            "grepBackend": null,
            "gui": null,
            "tui": null
        })
    );
    assert!(
        serde_json::from_value::<ConfigUpdateParams>(serde_json::json!({
            "commandId": "old-model-key",
            "expectedRevision": 3,
            "preferredModel": {"provider": "openai", "model": "gpt-5.6"}
        }))
        .is_err()
    );
    assert!(
        serde_json::from_value::<ConfigUpdateParams>(serde_json::json!({
            "commandId": "old-effort-key",
            "expectedRevision": 3,
            "preferredReasoningEffort": "high"
        }))
        .is_err()
    );
}

#[test]
fn mcp_and_skill_config_commands_round_trip() {
    let mcp_fixture = serde_json::json!({
        "commandId": "github-mcp",
        "expectedRevision": 7,
        "server": {
            "id": "user:mcp:github",
            "displayName": "GitHub",
            "transport": {"type": "streamableHttp", "url": "https://mcp.github.example"},
            "credential": {"type": "reference", "credentialRef": "user:credential:github"},
            "enablement": "disabled"
        }
    });
    let skill_fixture = serde_json::json!({
        "commandId": "personal-skills",
        "expectedRevision": 8,
        "source": {
            "id": "user:skill-source:personal",
            "rootReference": "user:skill-root:personal",
            "enablement": "enabled"
        }
    });

    let mcp: McpServerUpsertParams = serde_json::from_value(mcp_fixture.clone()).unwrap();
    let skill: SkillSourceAddParams = serde_json::from_value(skill_fixture.clone()).unwrap();

    assert_eq!(serde_json::to_value(mcp).unwrap(), mcp_fixture);
    assert_eq!(serde_json::to_value(skill).unwrap(), skill_fixture);
}

#[test]
fn exec_policy_rule_command_round_trips_recursive_typed_selectors() {
    let fixture = serde_json::json!({
        "commandId": "allow-git-status",
        "expectedRevision": 9,
        "rule": {
            "id": "allow-git-status",
            "selector": {
                "type": "all",
                "selectors": [
                    {
                        "type": "source",
                        "source": "built_in_tool",
                        "sourceId": "shell-command"
                    },
                    {
                        "type": "commandPrefix",
                        "pattern": [
                            {"type": "literal", "value": "git"},
                            {"type": "oneOf", "value": ["status", "diff"]}
                        ]
                    }
                ]
            },
            "effect": {"type": "allowUnsandboxed"},
            "justification": "explicit user rule"
        }
    });
    let params: ExecPolicyRuleUpsertParams = serde_json::from_value(fixture.clone()).unwrap();

    assert_eq!(serde_json::to_value(params).unwrap(), fixture);
}

#[test]
fn durable_thread_events_without_model_snapshots_remain_readable() {
    let turn: ThreadEvent = serde_json::from_value(serde_json::json!({
        "type": "turnAccepted",
        "kind": "coding",
        "threadId": "thread-1",
        "turnId": "turn-1"
    }))
    .unwrap();

    assert!(matches!(
        turn,
        ThreadEvent::TurnAccepted { model: None, .. }
    ));
}

#[test]
fn schema_hash_is_stable_sha256_of_the_generated_schema() {
    let first = schema_hash();
    let second = schema_hash();

    assert_eq!(first, second);
    assert_eq!(first, crate::export::schema_hash());
    assert_eq!(first.len(), "sha256:".len() + 64);
    assert!(first.starts_with("sha256:"));
}

#[test]
fn language_server_mode_rejects_automatic() {
    assert!(
        serde_json::from_value::<LanguageServerModeDto>(serde_json::json!("automatic")).is_err()
    );
}

#[test]
fn generated_method_maps_match_the_protocol_registries() {
    let output = generated_typescript();

    assert!(output.contains("export interface AppServerRequestMap {"));
    assert!(output.contains("export interface AppServerNotificationMap {"));
    assert!(output.contains("export interface AppServerServerRequestMap {"));
    assert!(!output.contains("AppServerMethodMap"));
    assert!(!output.contains("AppServerHostMethodMap"));
    for method in CLIENT_METHODS {
        assert!(output.contains(&format!(
            "  {:?}: {{ params: {}; response: {} }};",
            method.method,
            method.params_type(),
            method.result_type()
        )));
    }
    for notification in SERVER_NOTIFICATIONS {
        assert!(output.contains(&format!(
            "  {:?}: {};",
            notification.method,
            notification.params_type()
        )));
    }
    for request in HOST_METHODS {
        assert!(output.contains(&format!(
            "  {:?}: {{ params: {}; response: {} }};",
            request.method,
            request.params_type(),
            request.result_type()
        )));
    }
}

#[test]
fn generated_typescript_separates_types_from_protocol_entrypoints() {
    let files = typescript_files()
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();

    assert!(!files.contains_key(Path::new("types.ts")));
    assert!(files.contains_key(Path::new("protocol.ts")));
    assert!(files.contains_key(Path::new("types/index.ts")));
    let model_catalog = files.get(Path::new("types/ModelCatalogEntry.ts")).unwrap();
    assert!(model_catalog.contains("import type { ModelRef } from './ModelRef.js';"));
    assert!(model_catalog.contains("export type ModelCatalogEntry ="));
    let request_map = files.get(Path::new("AppServerRequestMap.ts")).unwrap();
    assert!(request_map.contains("export interface AppServerRequestMap {"));
    assert!(request_map.contains("from './types/InitializeParams.js';"));
    assert!(!request_map.contains("from './types.js'"));
    let index = files.get(Path::new("index.ts")).unwrap();
    assert!(index.contains("export type * from './types/index.js';"));
}

#[test]
fn issue_list_requires_an_explicit_supported_state() {
    use crate::protocol::issues::IssueListParams;
    use crate::protocol::issues::IssueState;
    for (name, state) in [("open", IssueState::Open), ("closed", IssueState::Closed)] {
        let params: IssueListParams = serde_json::from_value(
            serde_json::json!({"operationId": "issue-list", "page": 2, "state": name, "query": "", "mode": "cached"}),
        )
        .unwrap();
        assert_eq!((params.state, params.page), (state, 2));
    }
    for value in [
        serde_json::json!({"page": 1}),
        serde_json::json!({"page": 1, "state": "all"}),
    ] {
        assert!(serde_json::from_value::<IssueListParams>(value).is_err());
    }
}

#[test]
fn fork_session_request_round_trips_source_and_title() {
    let value = serde_json::json!({
        "commandId": "copy-command",
        "sessionId": "source-session",
        "request": { "type": "forkSession", "parentThreadId": "source-thread", "title": "Copy" }
    });
    let request: crate::protocol::session::SessionRequestParams =
        serde_json::from_value(value.clone()).unwrap();
    assert!(matches!(
        request.request,
        crate::protocol::session::SessionRequest::ForkSession { .. }
    ));
    assert_eq!(serde_json::to_value(request).unwrap(), value);
}

#[test]
fn move_thread_to_session_request_round_trips_both_sessions_and_thread() {
    let value = serde_json::json!({
        "commandId": "move-command",
        "sessionId": "source-session",
        "request": {
            "type": "moveThreadToSession",
            "threadId": "original-thread",
            "destinationSessionId": "target-session"
        }
    });
    let request: crate::protocol::session::SessionRequestParams =
        serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(request).unwrap(), value);
}

#[test]
fn audio_upload_and_turn_input_round_trip_without_image_fields() {
    use crate::protocol::attachments::AttachmentUploadStartParams;
    let upload = serde_json::json!({"mediaType":"wav","encodedBytes":32044});
    let params: AttachmentUploadStartParams = serde_json::from_value(upload.clone()).unwrap();
    assert!(matches!(params, AttachmentUploadStartParams::Audio { .. }));
    assert_eq!(serde_json::to_value(params).unwrap(), upload);
    assert!(
        serde_json::from_value::<AttachmentUploadStartParams>(
            serde_json::json!({"mediaType":"wav","encodedBytes":32044,"detail":"auto"})
        )
        .is_err()
    );
    let attachment = ash_protocol::AudioAttachmentRef {
        content_digest: ash_protocol::ContentDigest::sha256(b"recording"),
        media_type: ash_protocol::AudioMediaType::Wav,
        encoded_bytes: 32044,
        duration_ms: 1000,
    };
    let input = InputItem::AudioAttachment {
        attachment: attachment.clone(),
    };
    assert_eq!(
        serde_json::from_value::<InputItem>(serde_json::to_value(&input).unwrap()).unwrap(),
        input
    );
    let content = ash_protocol::ContentPart::AudioAttachment { attachment };
    assert_eq!(
        serde_json::from_value::<ash_protocol::ContentPart>(
            serde_json::to_value(&content).unwrap()
        )
        .unwrap(),
        content
    );
}

#[test]
fn queued_model_and_effort_round_trip_and_reject_unknown_fields() {
    let value = serde_json::json!({"commandId":"queued", "sessionId":"session", "threadId":"thread",
        "input":[{"type":"text","text":"/ask Explain the module"}],
        "model":{"provider":"test", "model":"model"}, "reasoningEffort":"high", "approvalMode":"manual"});
    let request: crate::protocol::queue::QueueEnqueueParams =
        serde_json::from_value(value.clone()).unwrap();
    assert_eq!(request.tool_mode, None);
    assert_eq!(serde_json::to_value(request).unwrap(), value);
    let mut invalid = value;
    invalid["unknownField"] = serde_json::json!(true);
    assert!(serde_json::from_value::<crate::protocol::queue::QueueEnqueueParams>(invalid).is_err());
}

#[test]
fn snapshots_round_trip_unsaved_bom_free_crlf_text() {
    let value =
        serde_json::json!({"kind": "document", "snapshot": "lease-1", "text": "dirty\r\ntext"});
    let snapshot: TextDocumentReadResult = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(snapshot).unwrap(), value);
    let documents = serde_json::json!({"kind":"documents", "documents":[{"relativePath":"src/file.txt", "text":"dirty\r\ntext"}]});
    let list: crate::protocol::text_document::TextDocumentListResult =
        serde_json::from_value(documents.clone()).unwrap();
    assert_eq!(serde_json::to_value(list).unwrap(), documents);
    assert!(
        serde_json::from_value::<TextDocumentReadResult>(serde_json::json!({
            "kind": "document", "snapshot": "lease-1", "text": "text", "version": 1
        }))
        .is_err()
    );
}

#[test]
fn changes_require_snapshot_identity_and_preserve_typed_commit_outcomes() {
    assert!(
        serde_json::from_value::<TextDocumentChangeDto>(serde_json::json!({
            "kind": "update", "path": "/file", "text": "text"
        }))
        .is_err()
    );
    let changes = serde_json::json!({"threadId": "thread", "turnId": "turn", "changes": [
        {"kind": "update", "snapshot": "lease-1", "text": "new\ntext"},
        {"kind": "move", "snapshot": "lease-2", "target": "/new", "text": "moved"}
    ]});
    let request: TextDocumentApplyParams = serde_json::from_value(changes.clone()).unwrap();
    assert_eq!(serde_json::to_value(request).unwrap(), changes);
    for outcome in [
        serde_json::json!({"kind": "conflict"}),
        serde_json::json!({"kind": "cancelled"}),
        serde_json::json!({"kind": "outcomeUnknown", "message": "connection closed"}),
    ] {
        let result: TextDocumentApplyResult = serde_json::from_value(outcome.clone()).unwrap();
        assert_eq!(serde_json::to_value(result).unwrap(), outcome);
    }
}

#[test]
fn git_history_filters_and_binary_payloads_keep_legacy_requests_readable() {
    use crate::protocol::git::GitCommitFileContentDto;
    use crate::protocol::git::GitGraphParams;
    let legacy: GitGraphParams = serde_json::from_value(serde_json::json!({"limit": 50})).unwrap();
    assert!(legacy.revisions.is_none());
    let selected: GitGraphParams =
        serde_json::from_value(serde_json::json!({"limit": 1, "revisions": ["a".repeat(40)]}))
            .unwrap();
    assert_eq!(selected.revisions.unwrap(), vec!["a".repeat(40)]);
    let legacy: GitCommitFileContentDto =
        serde_json::from_value(serde_json::json!({"kind": "binary"})).unwrap();
    assert_eq!(legacy, GitCommitFileContentDto::Binary { data: None });
    let bytes = GitCommitFileContentDto::Binary {
        data: Some("AAH/".into()),
    };
    assert_eq!(
        serde_json::to_value(bytes).unwrap(),
        serde_json::json!({"kind": "binary", "data": "AAH/"})
    );
}

#[test]
fn git_default_reference_is_optional_and_publication_carries_the_reviewed_head() {
    use crate::protocol::git::GitCommandDto;
    use crate::protocol::git::GitHistoryRefsResult;
    let mut legacy = serde_json::json!({
        "status": {"repositoryId": "repo", "streamInstanceId": "stream", "revision": 1,
            "historyRevision": 1, "path": ".", "head": {"type": "unborn", "name": "main"}, "changes": []},
        "graphRevision": 1, "references": [], "remotes": [], "branches": []
    });
    let decoded: GitHistoryRefsResult = serde_json::from_value(legacy.clone()).unwrap();
    assert!(decoded.base_reference.is_none());
    assert!(!decoded.status.history_change_silent);
    legacy["status"]["historyChangeSilent"] = serde_json::json!(false);
    assert_eq!(serde_json::to_value(decoded).unwrap(), legacy);
    let mut snapshot = legacy;
    snapshot["status"]["historyChangeSilent"] = serde_json::json!(true);
    snapshot["baseReference"] = serde_json::json!({"name": "origin/main", "objectId": "a".repeat(40),
        "kind": "remoteBranch", "remoteName": "origin", "current": false});
    let decoded: GitHistoryRefsResult = serde_json::from_value(snapshot.clone()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), snapshot);
    let intent = serde_json::json!({"kind": "publishBranch", "remote": "origin", "name": "topic",
        "branch": "topic", "expectedHead": "b".repeat(40)});
    let decoded: GitCommandDto = serde_json::from_value(intent.clone()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), intent);
    let mut incomplete = intent;
    incomplete.as_object_mut().unwrap().remove("expectedHead");
    assert!(serde_json::from_value::<GitCommandDto>(incomplete).is_err());
}

#[test]
fn literal_command_interpretation_round_trips_without_changing_legacy_turn_requests() {
    let legacy = serde_json::json!({"type":"startTurn", "threadId":"thread", "expectedSequence":0,
        "input":[{"type":"text", "text":"/team ordinary message"}]});
    let request: SessionRequest = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(serde_json::to_value(request).unwrap(), legacy);
    let mut literal = legacy;
    literal["commandInterpretation"] = serde_json::json!("literal");
    let request: SessionRequest = serde_json::from_value(literal.clone()).unwrap();
    assert!(matches!(
        &request,
        SessionRequest::StartTurn(SessionStartTurnParams {
            command_interpretation: Some(ash_protocol::CommandInterpretation::Literal),
            ..
        })
    ));
    assert_eq!(serde_json::to_value(request).unwrap(), literal);
    literal["commandInterpretation"] = serde_json::json!("unknown");
    assert!(serde_json::from_value::<SessionRequest>(literal).is_err());
}
