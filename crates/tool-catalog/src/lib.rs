//! Build-time validation for built-in model tool descriptions.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Deserialize;

/// An owner-maintained catalog and its native tool names and schema references.
pub struct Source<'a> {
    pub path: &'a str,
    pub tool_set: Option<&'a str>,
    pub bindings: &'a [(&'a str, &'a str)],
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Catalog {
    tool_set: Option<String>,
    tools: BTreeMap<String, Record>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    input_schema: String,
    description: String,
}

/// Validates one-to-one correspondence with native bindings and retains the exact model text.
pub fn compile(sources: &[Source<'_>]) -> Result<BTreeMap<String, String>, String> {
    let root =
        PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("build manifest directory"));
    let mut descriptions = BTreeMap::new();
    for source in sources {
        let path = source.path;
        println!("cargo:rerun-if-changed={path}");
        let yaml = std::fs::read_to_string(root.join(path))
            .map_err(|error| format!("read {path}: {error}"))?;
        let mut catalog: Catalog =
            serde_saphyr::from_str(&yaml).map_err(|error| format!("{path}: {error}"))?;
        if catalog.tool_set.as_deref() != source.tool_set {
            return Err(format!("{path}: expected tool_set {:?}", source.tool_set));
        }
        for &(name, schema) in source.bindings {
            let record = catalog
                .tools
                .remove(name)
                .ok_or_else(|| format!("{path}: missing tool {name}"))?;
            if record.input_schema != schema {
                return Err(format!(
                    "{path}: {name}: expected input_schema {schema}, found {}",
                    record.input_schema
                ));
            }
            if record.description.trim().is_empty() {
                return Err(format!("{path}: {name}: description must not be empty"));
            }
            if descriptions
                .insert(name.to_owned(), record.description)
                .is_some()
            {
                return Err(format!("{path}: duplicate tool {name}"));
            }
        }
        if let Some((name, _)) = catalog.tools.first_key_value() {
            return Err(format!(
                "{path}: tool {name} has no native binding in this catalog"
            ));
        }
    }
    Ok(descriptions)
}

/// Emits one Rust string constant per validated built-in name.
pub fn write_descriptions(output: &str, sources: &[Source<'_>]) {
    use std::fmt::Write as _;

    let descriptions = compile(sources).unwrap_or_else(|error| panic!("{error}"));
    let mut rust = String::new();
    for (name, text) in descriptions {
        let identifier = name.replace('-', "_").to_ascii_uppercase();
        writeln!(rust, "pub(crate) const {identifier}: &str = {text:?};").expect("write to String");
    }
    write_generated(output, rust);
}

/// Writes a validated Rust projection into the calling package's build output.
pub fn write_generated(name: &str, rust: String) {
    let output = PathBuf::from(std::env::var_os("OUT_DIR").expect("build output directory"));
    std::fs::write(output.join(name), rust).unwrap_or_else(|error| panic!("write {name}: {error}"));
}
