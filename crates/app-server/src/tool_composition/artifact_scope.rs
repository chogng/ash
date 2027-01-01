//! One artifact policy for both the picker and turn admission.
use std::collections::BTreeSet;

use ash_app_server_protocol::protocol::agent::AgentToolCapabilityDto;
use ash_app_server_protocol::protocol::agent::ToolAuthorityDto;
use ash_app_server_protocol::protocol::agent::ToolExposureDto;
use ash_app_server_protocol::protocol::agent::ToolSourceDto;
use ash_protocol::ArtifactIntent;
use ash_protocol::ArtifactOrigin;
use ash_protocol::ToolCategory;
use ash_protocol::ToolName;

use super::ToolGeneration;

#[derive(Clone, Copy, Default)]
pub(crate) struct ArtifactScope<'a> {
    pub(crate) native_canvas: bool,
    pub(crate) workflow_tool: Option<&'static str>,
    pub(crate) intent: Option<&'a ArtifactIntent>,
    pub(crate) session: Option<&'a ash_protocol::SessionId>,
    pub(crate) thread: Option<&'a ash_protocol::ThreadId>,
}

impl ArtifactScope<'_> {
    /// None leaves ordinary tools alone. An empty positive scope never grants the full catalog.
    pub(super) fn allowed<'g>(&self, generation: &'g ToolGeneration) -> Option<BTreeSet<&'g str>> {
        let intent = self.intent?;
        let native = app_tools::artifact_tools(intent);
        let accepts = |tool: &&AgentToolCapabilityDto| {
            if tool.exposure == ToolExposureDto::Hidden {
                return false;
            }
            if self.native_canvas {
                return tool.source == ToolSourceDto::Host
                    && (tool.name == "export_bound_canvas"
                        || native.contains(&tool.name.as_str()))
                    && matches!(
                        tool.name.as_str(),
                        "read_bound_artifact"
                            | "edit_bound_canvas"
                            | "export_bound_canvas"
                            | "list_design_systems"
                            | "search_artifact_assets"
                    );
            }
            if let ArtifactIntent::External { binding_id } = intent {
                let (Some(session), Some(thread)) = (self.session, self.thread) else {
                    return false;
                };
                return tool.source == ToolSourceDto::Mcp
                    && ToolName::new(tool.name.clone()).is_ok_and(|name| {
                        generation.documents.bound_document_tool(
                            &name,
                            session.as_str(),
                            thread.as_str(),
                            binding_id,
                        )
                    });
            }
            if tool.source == ToolSourceDto::Host && native.contains(&tool.name.as_str()) {
                return true;
            }
            !matches!(
                intent,
                ArtifactIntent::Bound {
                    origin: ArtifactOrigin::Code,
                    ..
                }
            ) && source_tool(tool)
        };
        Some(
            generation
                .catalog
                .iter()
                .filter(accepts)
                .map(|tool| tool.name.as_str())
                .collect(),
        )
    }
}

fn source_tool(tool: &AgentToolCapabilityDto) -> bool {
    match tool.source {
        ToolSourceDto::Local | ToolSourceDto::Environment => matches!(
            tool.name.as_str(),
            "read_file" | "glob" | "grep" | "shell-command"
        ),
        ToolSourceDto::Mcp => {
            tool.exposure == ToolExposureDto::Direct
                && tool.category == Some(ToolCategory::Read)
                && tool.authority == ToolAuthorityDto::DirectoryRead
        }
        ToolSourceDto::Host | ToolSourceDto::Dynamic | ToolSourceDto::Extension => false,
    }
}
