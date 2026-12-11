//! Model-facing definitions and export for the built-in App Tools service.
use std::collections::BTreeMap;

use ash_app_server_protocol::protocol::app_tools::ArtifactCanvasEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactDocumentEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactTableEdit;
use ash_protocol::ToolCategory;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;

use super::artifacts;

#[path = "catalog_contract.rs"]
mod contract;
use contract::AppTool;
use contract::Domain;

include!(concat!(env!("OUT_DIR"), "/app_tool_catalog.rs"));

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
    let properties = match tool {
        AppTool::ReadAttemptComparison
        | AppTool::ListProjects
        | AppTool::ListSidebarSections
        | AppTool::CheckAppUpdate
        | AppTool::FireConfetti
        | AppTool::ReadBoundArtifact => json!({}),
        AppTool::CompleteAttemptComparison => {
            json!({"verdict_json":{"type":"string","maxLength":16000}})
        }
        AppTool::GetComparisonModels => json!({"workspace_mode":comparison_workspace()}),
        AppTool::CreateModelComparison => {
            json!({"workspace_mode":comparison_workspace(), "prompt":{"type":"string","minLength":1,"maxLength":16000}, "attempts":{"type":"array","minItems":2,"maxItems":10,"items":comparison_selection(&string)}, "judge":comparison_selection(&string), "synthesizer":comparison_selection(&string)})
        }
        AppTool::ListModelComparisons => {
            json!({"include_archived":{"type":"boolean"}, "workspace":string, "comparison_ids":{"type":"array","items":string,"maxItems":100}, "cursor":string})
        }
        AppTool::ReadModelComparison => json!({"comparison_id":string}),
        AppTool::TasksList => json!({"directory":string}),
        AppTool::TasksRun => json!({"directory":string,"task_id":string,"revision":string}),
        AppTool::TasksStatus | AppTool::TasksCancel => json!({"directory":string,"run_id":string}),
        AppTool::TasksOutput => {
            json!({"directory":string,"run_id":string,"cursor":{"type":"integer","minimum":0,"maximum":9007199254740991u64,"description":"UTF-16 code-unit offset from nextCursor; start at zero. A mid-pair cursor rounds back to the complete character."},"max_characters":{"type":"integer","minimum":1,"maximum":65536,"description":"UTF-16 code-unit budget, from 1 to 65536. Pages preserve complete code points; a budget of 1 may return a two-unit character to make progress."}})
        }
        AppTool::ListThreads => json!({"archived":{"type":"boolean"}}),
        AppTool::ReadThread | AppTool::NavigateToAshPage => {
            json!({"session_id":string,"thread_id":string})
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
        AppTool::AutomationUpdate => return automation_parameters(),
        AppTool::EditBoundDocument => return artifacts::edit_parameters::<ArtifactDocumentEdit>(),
        AppTool::EditBoundTable => return artifacts::edit_parameters::<ArtifactTableEdit>(),
        AppTool::EditBoundCanvas => return artifacts::edit_parameters::<ArtifactCanvasEdit>(),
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
            "reasoning_effort":{"type":"string", "enum":["none","minimal","low","medium","high","extraHigh","max"]}
        }
    })
}

fn automation_parameters() -> Value {
    let string = json!({"type":"string", "minLength":1});
    let mut definition_schema = serde_json::to_value(
        schemars::generate::SchemaSettings::draft2020_12()
            .with(|settings| settings.inline_subschemas = true)
            .into_generator()
            .into_root_schema_for::<ash_protocol::AutomationDefinition>(),
    )
    .expect("automation schema serializes");
    // The model may follow CI. Artifact grants and Agent Merge are host controls and
    // must not increase every model request's tool budget or appear as callable options.
    definition_schema["properties"]["condition"] = json!({"anyOf":[{
        "type":"object","additionalProperties":false,
        "properties":{"type":{"const":"gitHubChecks"},"host":string,"owner":string,"repository":string,
            "number":{"type":"integer","minimum":1},"accountId":string,"credentialRevision":string},
        "required":["type","host","owner","repository","number","accountId","credentialRevision"]
    },{"type":"null"}]});
    json!({"type":"object","properties":{
        "mode":{"type":"string","enum":["list","view","save","delete","run","runs","stop"],"description":"Operation to perform. Unused fields must be null."},
        "id":{"type":["string","null"],"description":"Automation ID for view/save/delete/run/runs; null for list/stop."},
        "expected_revision":{"type":["integer","null"],"minimum":0,"description":"Required for save/delete; zero creates a new record; null otherwise."},
        "definition":{"anyOf":[definition_schema,{"type":"null"}],"description":"Automation definition for save; null otherwise."},
        "status":{"type":["string","null"],"enum":["enabled","paused",null],"description":"Saved status; null unless mode=save."},
        "run_id":{"type":["string","null"],"description":"Run ID for stop; null otherwise."}
    },"required":["mode","id","expected_revision","definition","status","run_id"],"additionalProperties":false})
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
