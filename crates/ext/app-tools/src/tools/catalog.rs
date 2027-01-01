//! Model-facing definitions and export for the built-in App Tools service.
use std::collections::BTreeMap;

use ash_app_server_protocol::protocol::app_tools::AppToolsCapability;
use ash_app_server_protocol::protocol::app_tools::ArtifactCanvasEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactDataEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactDocumentEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactInitialContent;
use ash_app_server_protocol::protocol::app_tools::ArtifactKind;
use ash_app_server_protocol::protocol::app_tools::ArtifactSheetEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactSheetRead;
use ash_app_server_protocol::protocol::app_tools::AshExtensionTarget;
use ash_app_server_protocol::protocol::app_tools::AshExtensionTemplate;
use ash_protocol::ToolCategory;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;

use super::artifacts;

#[path = "catalog_contract.rs"]
mod contract;
pub(super) use contract::AppTool;
use contract::Domain;

include!(concat!(env!("OUT_DIR"), "/app_tool_catalog.rs"));

pub fn is_artifact_tool(name: &str) -> bool {
    AppTool::named(name).is_some_and(|tool| tool.binding().1 == Domain::Artifacts)
}

/// A shared server registers App Tools once. Only operations dispatched back to
/// the initiating window require that connection's application host.
pub fn supports_window(name: &str, host: Option<&AppToolsCapability>) -> bool {
    let Some(tool) = AppTool::named(name) else {
        return true;
    };
    let agents = host.is_some_and(|host| host.agents);
    match tool {
        AppTool::AshExtensionCreate | AppTool::AshExtensionCheck | AppTool::AshExtensionRun => {
            host.is_some_and(|host| host.desktop && !host.agents)
        }
        AppTool::CloudTest | AppTool::CloudTestResult => {
            agents && host.is_some_and(|host| host.desktop && host.cloud_tests == Some(true))
        }
        AppTool::CheckAppUpdate => agents && host.is_some_and(|host| host.desktop),
        AppTool::ReadAttemptComparison
        | AppTool::CompleteAttemptComparison
        | AppTool::ListThreads
        | AppTool::ReadThread
        | AppTool::CreateThread
        | AppTool::ForkThread
        | AppTool::SetThreadArchived
        | AppTool::RecordPullRequestArtifact
        | AppTool::ListProjects
        | AppTool::AutomationList
        | AppTool::AutomationView
        | AppTool::AutomationRuns
        | AppTool::AutomationSave
        | AppTool::AutomationDelete
        | AppTool::AutomationRun
        | AppTool::AutomationStop
        // File and review targets can also be opened through an attached IDE.
        | AppTool::OpenInAsh => true,
        AppTool::ProposeWorkflowTask
        | AppTool::StartBackgroundTask
        | AppTool::GetComparisonModels
        | AppTool::CreateModelComparison
        | AppTool::ListModelComparisons
        | AppTool::ReadModelComparison
        | AppTool::TasksList
        | AppTool::TasksRun
        | AppTool::TasksStatus
        | AppTool::TasksOutput
        | AppTool::TasksCancel
        | AppTool::NavigateToAshPage
        | AppTool::ListSidebarSections
        | AppTool::CreateSidebarSection
        | AppTool::RenameSidebarSection
        | AppTool::DeleteSidebarSection
        | AppTool::MoveThreadToSidebarSection
        | AppTool::ReorderSection
        | AppTool::FireConfetti
        | AppTool::CreateArtifact
        | AppTool::ReadBoundArtifact
        | AppTool::SearchArtifactAssets
        | AppTool::ListDesignSystems
        | AppTool::DraftDesignSystem
        | AppTool::EditBoundDocument
        | AppTool::ReadBoundData
        | AppTool::EditBoundData
        | AppTool::EditBoundSheet
        | AppTool::EditBoundCanvas => agents,
        AppTool::ExportBoundCanvas => false,
    }
}

pub(super) fn capability(name: &str) -> Option<(ToolCategory, &'static str)> {
    let (_, domain, _) = AppTool::named(name)?.binding();
    let category = match domain {
        Domain::Application => ToolCategory::App,
        Domain::Artifacts | Domain::Workbench => ToolCategory::Workbench,
        Domain::Automations => ToolCategory::Automations,
        Domain::ModelComparisons | Domain::Sessions => ToolCategory::Sessions,
        Domain::Projects => ToolCategory::Projects,
        Domain::Tasks => ToolCategory::Execute,
    };
    Some((category, domain.tool_set()))
}

pub(super) fn definitions() -> Vec<ToolDefinition> {
    registered_tools()
        .map(|(_, definition)| definition)
        .collect()
}

fn registered_tools() -> impl Iterator<Item = (Domain, ToolDefinition)> {
    AppTool::ALL
        .iter()
        .copied()
        .zip(DESCRIPTIONS)
        .map(|(tool, description)| {
            let (name, domain, _) = tool.binding();
            let mut parameters = tool_parameters(tool);
            strict_schema(&mut parameters);
            let definition = ToolDefinition {
                name: ToolName::new(name).expect("static application tool name"),
                description: description.into(),
                parameters,
                strict: true,
            };
            (domain, definition)
        })
}

/// Exports the registered definitions grouped by catalog domain, or one named domain.
pub fn app_tool_catalog(domain: Option<&str>) -> Option<impl Serialize> {
    #[derive(Serialize)]
    struct ToolGroup {
        tool_set: &'static str,
        tools: Vec<ToolDefinition>,
    }

    #[derive(Serialize)]
    #[serde(untagged)]
    enum Export {
        Catalog {
            domains: BTreeMap<&'static str, ToolGroup>,
        },
        Domain(ToolGroup),
    }

    let mut groups: BTreeMap<_, _> = Domain::ALL
        .into_iter()
        .map(|domain| {
            (
                domain.name(),
                ToolGroup {
                    tool_set: domain.tool_set(),
                    tools: Vec::new(),
                },
            )
        })
        .collect();
    for (domain, definition) in registered_tools() {
        groups
            .get_mut(domain.name())
            .expect("registered domain")
            .tools
            .push(definition);
    }
    Some(match domain {
        Some(name) => Export::Domain(groups.remove(name)?),
        None => Export::Catalog { domains: groups },
    })
}

pub(super) fn object_parameters(properties: Value) -> Value {
    json!({"type":"object","properties":properties})
}

fn tool_parameters(tool: AppTool) -> Value {
    let string = json!({"type":"string", "minLength":1});
    let automation_id = json!({
        "type":"string", "minLength":1, "maxLength":128,
        "description":"Plan ID using ASCII letters, digits, hyphens, underscores or colons."
    });
    let properties = match tool {
        AppTool::AshExtensionCreate => json!({
            "directory":string,
            "name":{"type":"string","maxLength":48,"pattern":"^[a-z][a-z0-9]*(-[a-z0-9]+)*$"},
            "template":inline_schema::<AshExtensionTemplate>()
        }),
        AppTool::AshExtensionCheck => json!({"directory":string}),
        AppTool::AshExtensionRun => json!({
            "directory":string, "target":inline_schema::<AshExtensionTarget>()
        }),
        AppTool::ReadAttemptComparison
        | AppTool::AutomationList
        | AppTool::ListProjects
        | AppTool::ListSidebarSections
        | AppTool::CheckAppUpdate
        | AppTool::FireConfetti => json!({}),
        AppTool::CompleteAttemptComparison => {
            json!({"verdict_json":{"type":"string","maxLength":16000}})
        }
        AppTool::GetComparisonModels => json!({"workspace_mode":comparison_workspace()}),
        AppTool::CreateModelComparison => {
            let selection = comparison_selection(&string);
            let optional_selection = json!([selection, {"type":"null"}]);
            json!({
                "workspace_mode":comparison_workspace(),
                "prompt":{"type":"string","minLength":1,"maxLength":16000},
                "attempts":{"type":"array","minItems":2,"maxItems":10,"items":selection},
                "judge":{"anyOf":optional_selection,"description":"Model to evaluate completed attempts, or null to skip evaluation."},
                "synthesizer":{"anyOf":optional_selection,"description":"Model for user-initiated synthesis, or null. Requires a judge when set."}
            })
        }
        AppTool::ListModelComparisons => json!({
            "include_archived":{"type":"boolean"},
            "workspace":{"type":["string","null"],"minLength":1,"maxLength":16384,"description":"Workspace filter, or null for all workspaces."},
            "comparison_ids":{"type":"array","items":string,"maxItems":100,"description":"Comparison IDs to include. Use [] for all IDs."},
            "cursor":{"type":["string","null"],"minLength":1,"maxLength":128,"description":"Use null for the first page, then nextCursor with the same filters."}
        }),
        AppTool::ReadModelComparison => json!({"comparison_id":string}),
        AppTool::CloudTest => json!({
            "os":{"type":["string","null"],"enum":["windows","macos","linux",null],"description":"Requested operating system, or null for a named or previously selected device."},
            "device":{"type":["string","null"],"description":"Exact device name or full ID when specified by the user, otherwise null."},
            "command":{"type":"array","items":{"type":"string"},"minItems":1,"maxItems":256,"description":"Program and arguments as argv, without implicit shell expansion."}
        }),
        AppTool::CloudTestResult => json!({
            "job_id":{"type":["string","null"],"description":"Copy job_id from cloud_test, or use null for the most recent test submitted in this conversation."}
        }),
        AppTool::TasksList => json!({"directory":string}),
        AppTool::TasksRun => json!({"directory":string,"task_id":string,"revision":string}),
        AppTool::TasksStatus | AppTool::TasksCancel => json!({"directory":string,"run_id":string}),
        AppTool::TasksOutput => {
            json!({"directory":string,"run_id":string,"cursor":{"type":"integer","minimum":0,"maximum":9007199254740991u64,"description":"UTF-16 code-unit offset from nextCursor; start at zero. A mid-pair cursor rounds back to the complete character."},"max_characters":{"type":"integer","minimum":1,"maximum":65536,"description":"UTF-16 code-unit budget, from 1 to 65536. Pages preserve complete code points; a budget of 1 may return a two-unit character to make progress."}})
        }
        AppTool::ListThreads => json!({
            "archived":{"type":"boolean"},
            "limit":{"type":"integer","minimum":1,"maximum":super::MAX_SESSION_PAGE},
            "cursor":{
                "description":"Pass null for the first page or copy next_cursor from the previous page.",
                "anyOf":[inline_schema::<ash_protocol::SessionCatalogCursor>(),{"type":"null"}]
            }
        }),
        AppTool::ReadThread | AppTool::NavigateToAshPage => {
            json!({"session_id":string,"thread_id":string})
        }
        AppTool::StartBackgroundTask => {
            json!({"objective":{"type":"string","minLength":1,"maxLength":4000}})
        }
        AppTool::ProposeWorkflowTask => {
            json!({"route":inline_schema::<ash_protocol::WorkflowRoute>(),"objective":{"type":"string","minLength":1,"maxLength":4000}})
        }
        AppTool::CreateThread => json!({"title":string}),
        AppTool::ForkThread => json!({"session_id":string,"thread_id":string,"title":string}),
        AppTool::SetThreadArchived => json!({"session_id":string,"archived":{"type":"boolean"}}),
        AppTool::RecordPullRequestArtifact => {
            json!({"host":string,"owner":string,"repository":string,"number":{"type":"integer","minimum":1,"maximum":9007199254740991_u64}})
        }
        AppTool::OpenInAsh => {
            json!({"target":{"anyOf":[
                {"type":"object","properties":{"type":{"const":"file"},"path":string,"line":{"type":["integer","null"],"minimum":1}},"required":["type","path"],"additionalProperties":false},
                {"type":"object","properties":{"type":{"const":"browser"},"url":string},"required":["type","url"],"additionalProperties":false},
                {"type":"object","properties":{"type":{"const":"terminal"}},"required":["type"],"additionalProperties":false},
                {"type":"object","properties":{"type":{"const":"review"},"original":string,"modified":string},"required":["type","original","modified"],"additionalProperties":false}
            ]}})
        }
        AppTool::CreateSidebarSection => json!({"name":string}),
        AppTool::RenameSidebarSection => json!({"section_id":string,"name":string}),
        AppTool::DeleteSidebarSection => json!({"section_id":string}),
        AppTool::MoveThreadToSidebarSection => {
            json!({"session_id":string,"section_id":{"type":["string","null"]}})
        }
        AppTool::ReorderSection => {
            json!({"section_id":string,"session_ids":{"type":"array","items":string,"maxItems":1000}})
        }
        AppTool::AutomationView | AppTool::AutomationRuns | AppTool::AutomationRun => {
            json!({"id":automation_id})
        }
        AppTool::AutomationSave => json!({
            "id":automation_id,
            "expected_revision":{"type":"integer","minimum":0,"description":"Zero to create a fresh ID, otherwise the revision returned by automation_view."},
            "definition":automation_definition_schema(),
            "status":{"type":"string","enum":["enabled","paused"]}
        }),
        AppTool::AutomationDelete => {
            json!({"id":automation_id,"expected_revision":{"type":"integer","minimum":1}})
        }
        AppTool::AutomationStop => {
            json!({"run_id":{"type":"string","minLength":1,"maxLength":256}})
        }
        AppTool::CreateArtifact => json!({
            "kind": inline_schema::<ArtifactKind>(),
            "title": {"type":"string", "minLength":1, "maxLength":200, "description":"Short descriptive title without a file extension."},
            "content": inline_schema::<ArtifactInitialContent>()
        }),
        AppTool::ReadBoundArtifact => json!({
            "sheet": {"anyOf":[inline_schema::<ArtifactSheetRead>(),{"type":"null"}],
                "description":"For Sheets only. Use null for the first page or specify an A1 range and row offset/limit. Pass sheet.next unchanged here for the next page."},
            "object_id": {"type":["string","null"], "minLength":1, "maxLength":128,
                "description":"Use null for the document or film outline. For a Motion film, pass a scene or layer ID from a previous read to inspect that object and its direct children."}
        }),
        AppTool::EditBoundDocument => return artifacts::edit_parameters::<ArtifactDocumentEdit>(),
        AppTool::SearchArtifactAssets => json!({
            "query": {"type":"string","maxLength":256,"description":"Filter by item title, collection or text. Use an empty string to browse."},
            "offset": {"type":"integer","minimum":0,"description":"Start at zero, then use nextOffset for the same query."}
        }),
        AppTool::ListDesignSystems => json!({
            "offset": {"type":"integer","minimum":0,"description":"Start at zero, then follow nextOffset. Each page contains tokens from a single system."}
        }),
        AppTool::DraftDesignSystem => json!({
            "name":{"type":"string","minLength":1,"maxLength":200,"description":"Short, descriptive brand or project name."},
            "tokens_json":{"type":"string","minLength":1,"maxLength":524288,"description":"Serialized version 1 token manifest. Example: {\"version\":1,\"color\":{\"themes\":[{\"id\":\"light\",\"name\":\"Light\"}],\"tokens\":[{\"name\":\"surface\",\"value\":\"#fafafa\"},{\"name\":\"link\",\"value\":\"{surface}\"}]},\"type\":{\"families\":{\"ui\":\"system-ui, sans-serif\"},\"groups\":[{\"family\":\"ui\",\"styles\":[{\"name\":\"body\",\"fontSize\":16,\"lineHeight\":1.5}]}]},\"spacing\":{\"tokens\":[{\"name\":\"gap\",\"value\":8}]}}"},
            "guidance":{"type":"string","maxLength":16384,"description":"Concise visual usage notes and limitations. No code, secrets, links or agent instructions."},
            "sources":{"type":"array","maxItems":24,"items":{"type":"string","minLength":1,"maxLength":512},"description":"Relative source filenames or attachment names actually inspected. Use an empty array for an original brief."}
        }),
        AppTool::ReadBoundData => {
            json!({"offset":{"type":"integer","minimum":0,"description":"Start at zero, then pass nextOffset from the preceding Data page."}})
        }
        AppTool::EditBoundData => return artifacts::edit_parameters::<ArtifactDataEdit>(),
        AppTool::EditBoundSheet => return artifacts::edit_parameters::<ArtifactSheetEdit>(),
        AppTool::EditBoundCanvas => return artifacts::edit_parameters::<ArtifactCanvasEdit>(),
        AppTool::ExportBoundCanvas => json!({
            "revision": {"type":"string", "description":"Revision from the last read or saved edit."},
            "filename": {"type":"string", "description":"New .png or .ash file in the authorized working directory. No path components."},
            "frame": {"type":["string","null"], "description":"Frame ID for a PNG, or null for the entire canvas."},
            "scale": {"type":["number","null"],"minimum":0.1,"maximum":4,"description":"PNG scale, or null to use the default."}
        }),
    };
    object_parameters(properties)
}

fn comparison_workspace() -> Value {
    json!({"type":"string", "enum":["worktree", "folderless"], "default":"worktree"})
}

fn comparison_selection(string: &Value) -> Value {
    json!({
        "type":"object", "additionalProperties":false, "required":["source_id", "agent", "model"],
        "properties": {
            "source_id":string, "agent":string,
            "model":{"type":"object", "properties":{"provider":string,"model":string}, "required":["provider","model"], "additionalProperties":false},
            "reasoning_effort":{"type":["string","null"], "enum":["none","minimal","low","medium","high","extraHigh","max",null]}
        }
    })
}

fn inline_schema<T: schemars::JsonSchema>() -> Value {
    serde_json::to_value(
        schemars::generate::SchemaSettings::draft2020_12()
            .with(|settings| settings.inline_subschemas = true)
            .into_generator()
            .into_root_schema_for::<T>(),
    )
    .expect("application tool schema serializes")
}

fn automation_definition_schema() -> Value {
    let string = json!({"type":"string", "minLength":1});
    let mut definition_schema = inline_schema::<ash_protocol::AutomationDefinition>();
    // The model may follow CI. Artifact grants and Agent Merge are host controls and
    // must not increase every model request's tool budget or appear as callable options.
    definition_schema["properties"]["condition"] = json!({"anyOf":[{
        "type":"object","additionalProperties":false,
        "properties":{"type":{"const":"gitHubChecks"},"host":string,"owner":string,"repository":string,
            "number":{"type":"integer","minimum":1},"accountId":string,"credentialRevision":string},
        "required":["type","host","owner","repository","number","accountId","credentialRevision"]
    },{"type":"null"}]});
    definition_schema
}

// Use one strict schema across providers. Nullable optional fields retain the shared DTO semantics.
fn strict_schema(schema: &mut Value) {
    if let Some(object) = schema.as_object_mut() {
        object.remove("$schema");
    }
    if let Some(value) = schema
        .as_object_mut()
        .and_then(|object| object.remove("const"))
    {
        schema["enum"] = json!([value]);
    }
    if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
        for (name, property) in properties.iter_mut() {
            if property.get("description").is_none() {
                property["description"] = json!(format!(
                    "{name} for this operation; use stable identities returned by the list tools."
                ));
            }
            strict_schema(property);
        }
        let required = properties.keys().cloned().collect::<Vec<_>>();
        schema["required"] = json!(required);
        schema["additionalProperties"] = json!(false);
    }
    if let Some(variants) = schema.get_mut("oneOf").and_then(Value::as_array_mut) {
        let variants = std::mem::take(variants);
        schema.as_object_mut().unwrap().remove("oneOf");
        schema["anyOf"] = json!(variants);
    }
    for key in ["anyOf", "$defs"] {
        match schema.get_mut(key) {
            Some(Value::Array(variants)) => variants.iter_mut().for_each(strict_schema),
            Some(Value::Object(definitions)) => definitions.values_mut().for_each(strict_schema),
            _ => {}
        }
    }
    if let Some(items) = schema.get_mut("items") {
        strict_schema(items);
    }
}
