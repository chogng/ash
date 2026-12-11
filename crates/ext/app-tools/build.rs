#[path = "src/tools/catalog_contract.rs"]
mod contract;

use ash_tool_catalog::Source;
use contract::AppTool;
use contract::Domain;

fn main() {
    let domains = Domain::ALL.map(|domain| {
        let path = format!("src/tools/{}/tools.yaml", domain.name());
        let bindings = AppTool::ALL
            .iter()
            .filter_map(|tool| {
                let (name, owner, schema) = tool.binding();
                if domain != owner {
                    return None;
                }
                assert!(AppTool::named(name).is_some());
                Some((name, schema))
            })
            .collect::<Vec<_>>();
        (path, domain.tool_set(), bindings)
    });
    let sources = domains
        .iter()
        .map(|(path, tool_set, bindings)| Source {
            path,
            tool_set: Some(tool_set),
            bindings,
        })
        .collect::<Vec<_>>();
    let descriptions =
        ash_tool_catalog::compile(&sources).unwrap_or_else(|error| panic!("{error}"));
    let ordered = AppTool::ALL
        .iter()
        .map(|tool| &descriptions[tool.binding().0])
        .collect::<Vec<_>>();
    ash_tool_catalog::write_generated(
        "app_tool_catalog.rs",
        format!("const DESCRIPTIONS: [&str; AppTool::ALL.len()] = {ordered:?};\n"),
    );
}
