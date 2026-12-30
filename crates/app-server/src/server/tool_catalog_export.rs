use std::collections::BTreeMap;

use ash_protocol::ToolDefinition;
use ash_tools::to_protocol_tool_definition;

use super::AppServer;

impl AppServer {
    /// Collects native definitions from an isolated developer App Server for catalog export.
    /// Optional providers contribute their schemas without acquiring a runtime connection.
    pub fn tool_catalog_for_export(&self) -> Vec<ToolDefinition> {
        self.collect_tool_catalog(crate::github_extension::agent_tools::definitions())
    }

    /// Offline developer export only. The caller-supplied data never enters the live registry.
    pub fn tool_catalog_for_export_from(
        &self,
        github_catalog: &std::path::Path,
    ) -> Result<Vec<ToolDefinition>, String> {
        let github = crate::github_extension::agent_tools::catalog::for_export(github_catalog)?;
        Ok(self.collect_tool_catalog(github.into_iter()))
    }

    fn collect_tool_catalog(
        &self,
        github: impl Iterator<Item = ash_tools::ToolDefinition>,
    ) -> Vec<ToolDefinition> {
        let mut definitions = self
            .local_tool_runtime()
            .map(|ports| ports.definitions())
            .unwrap_or_default()
            .into_iter()
            .map(|definition| (definition.name.clone(), definition))
            .collect::<BTreeMap<_, _>>();

        let extension_definitions = [
            ash_web_search_extension::web_search_definition(),
            image_generation::image_tool_definition(),
        ]
        .into_iter()
        .chain(github)
        .map(|definition| to_protocol_tool_definition(&definition).expect("native function tool"));

        // A live Session supplies its own aliases.
        let mut environment = crate::execution_environments::environment_definition();
        environment.parameters["properties"]["environment"]["enum"] = serde_json::json!(["env000"]);
        for definition in crate::browser_tool::browser_tool_definitions()
            .into_iter()
            .chain(super::computer_use::definitions())
            .chain(crate::tool_composition::discovery_tool_definitions())
            .chain(ash_core::code_mode_control_definitions())
            .chain(extension_definitions)
            .chain([environment, ash_web_search_extension::read::definition()])
            .chain(ash_web_search_extension::search::definitions())
        {
            definitions
                .entry(definition.name.clone())
                .or_insert(definition);
        }
        definitions.into_values().collect()
    }
}
