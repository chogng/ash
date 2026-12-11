use std::collections::BTreeMap;

use ash_protocol::ToolDefinition;
use ash_tools::to_protocol_tool_definition;

use super::AppServer;

impl AppServer {
    /// Collects native definitions from an isolated developer App Server for catalog export.
    /// Optional providers contribute their schemas without acquiring a runtime connection.
    pub fn tool_catalog_for_export(&self) -> Vec<ToolDefinition> {
        let mut definitions = self
            .local_environment_tool_ports()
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
        .chain(crate::github_extension::agent_tools::definitions())
        .map(|definition| to_protocol_tool_definition(&definition).expect("native function tool"));

        // Environment IDs are host-specific. Use a fixture ID for the optional schema.
        let environment = crate::execution_environments::environment_definition(vec!["example"]);
        for definition in crate::browser_tool::browser_tool_definitions()
            .into_iter()
            .chain(super::computer_use_catalog::definitions())
            .chain(crate::tool_composition::discovery_tool_definitions())
            .chain(crate::local_tools::pdf_tool_definitions())
            .chain(ash_core::code_mode_tool_definitions())
            .chain(extension_definitions)
            .chain([environment])
        {
            definitions
                .entry(definition.name.clone())
                .or_insert(definition);
        }
        definitions.into_values().collect()
    }
}
