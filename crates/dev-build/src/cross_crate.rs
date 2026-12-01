//! Bind a closed scalar execution session to Cargo's selected native libraries.
//! The App Server also has callers outside its registered entry and cannot use
//! this proof to replace a dependency in the running process.

use crate::workspace::Package;
use crate::workspace::Snapshot;
use ash_rust_build_ir::CrateUnit;
use ash_rust_build_ir::Program;
use serde_json::Value;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::process::Command;
use syn2::visit::Visit;

pub(crate) struct Inputs {
    packages: Vec<Package>,
    snapshot: Snapshot,
    pub overflow_checks: bool,
}

impl Inputs {
    pub(crate) fn bind(
        repository: &Path,
        owner: &Package,
        programs: &[Program],
    ) -> Result<Self, String> {
        let mut units = BTreeMap::new();
        for unit in programs.iter().flat_map(|program| &program.units) {
            if units
                .insert(&unit.root, unit)
                .is_some_and(|other| other != unit)
            {
                return Err("conflicting semantic crate instances".into());
            }
        }
        let mut snapshot = Snapshot::default();
        let mut packages = Vec::new();
        for &unit in units.values() {
            let package = Package::for_source(repository, &unit.root)?;
            package.verify_library_root(repository, &unit.root)?;
            let inputs = package.snapshot(repository)?;
            inputs.verify_configuration()?;
            let text = inputs.files.get(&unit.root).ok_or("missing crate root")?;
            let file = syn2::parse_file(text).map_err(|error| error.to_string())?;
            if file.attrs.iter().any(|attr| !attr.path().is_ident("doc")) {
                return Err("configured library roots require Cargo".into());
            }
            // All graph definitions must be physical, unconditional items in their
            // selected library roots. Never infer a symbol from its spelling alone.
            for function in programs
                .iter()
                .flat_map(|program| &program.functions)
                .filter(|function| function.source_path == unit.root)
            {
                if !file.items.iter().any(|item| matches!(item, syn2::Item::Fn(item) if item.sig.ident == function.name && item.sig.ident.span().byte_range().start == function.name_start as usize)) {
                    return Err("cross-crate function is not a top-level definition in its Cargo library".into());
                }
            }
            // Attribute macros, glob imports or item macros can inject/shadow
            // module-scope bindings, including the extern names used by this graph.
            for item in &file.items {
                let mut scope = Scope { expanded: false };
                scope.visit_item(item);
                if scope.expanded {
                    return Err("expanded module bindings require Cargo".into());
                }
            }
            snapshot.files.extend(inputs.files);
            if snapshot.files.len() > 2048
                || snapshot.files.values().map(String::len).sum::<usize>() > 16 * 1024 * 1024
            {
                return Err("cross-crate source snapshot exceeds budget".into());
            }
            packages.push(package);
        }
        for program in programs {
            snapshot.verify_program(program)?;
            if program
                .functions
                .iter()
                .any(|function| !units.contains_key(&function.source_path))
            {
                return Err("cross-crate entry is outside its selected library root".into());
            }
        }
        let canonical = repository
            .canonicalize()
            .map_err(|error| error.to_string())?;
        let overflow_checks = cargo_units(&canonical, owner, &units, &packages)?;
        Ok(Self {
            packages,
            snapshot,
            overflow_checks,
        })
    }

    pub(crate) fn verify_current(&self, repository: &Path) -> Result<(), String> {
        let mut current = Snapshot::default();
        for package in &self.packages {
            current.files.extend(package.snapshot(repository)?.files);
        }
        if self.snapshot.files != current.files {
            return Err("cross-crate sources changed during compilation; retry".into());
        }
        Ok(())
    }
}

fn cargo_units(
    repository: &Path,
    owner: &Package,
    units: &BTreeMap<&String, &CrateUnit>,
    packages: &[Package],
) -> Result<bool, String> {
    let target = crate::machine::target()?;
    let mut check = owner.check_command(repository);
    let output = check
        .args(["--target", target])
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        eprint!("{}", String::from_utf8_lossy(&output.stderr));
        for message in String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        {
            if let Some(rendered) = message.pointer("/message/rendered").and_then(Value::as_str) {
                eprint!("{rendered}");
            }
        }
        return Err("rustc rejected the cross-crate package".into());
    }
    let metadata = Command::new("cargo")
        .current_dir(repository)
        .args([
            "metadata",
            "--locked",
            "--offline",
            "--format-version",
            "1",
            "--filter-platform",
            target,
        ])
        .output()
        .map_err(|error| error.to_string())?;
    if !metadata.status.success() {
        return Err(String::from_utf8_lossy(&metadata.stderr).into_owned());
    }
    let metadata: Value =
        serde_json::from_slice(&metadata.stdout).map_err(|error| error.to_string())?;
    let nodes = metadata
        .pointer("/resolve/nodes")
        .and_then(Value::as_array)
        .ok_or("missing Cargo dependency graph")?;
    let mut artifacts = BTreeMap::new();
    let mut overflow = None;
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let message: Value = serde_json::from_str(line).map_err(|error| error.to_string())?;
        if message["reason"] != "compiler-artifact"
            || message["target"]["kind"] != serde_json::json!(["lib"])
        {
            continue;
        }
        let path = Path::new(
            message["target"]["src_path"]
                .as_str()
                .ok_or("missing library source")?,
        );
        let path = path.canonicalize().map_err(|error| error.to_string())?;
        let Ok(path) = path.strip_prefix(repository) else {
            continue;
        };
        let path = path.to_string_lossy().replace('\\', "/");
        let Some(&unit) = units.get(&path) else {
            continue;
        };
        verify_unit(unit, &message)?;
        let manifest = Path::new(
            message["manifest_path"]
                .as_str()
                .ok_or("missing Cargo manifest")?,
        );
        let manifest = manifest.canonicalize().map_err(|error| error.to_string())?;
        let package_name = packages
            .iter()
            .find(|package| Some(package.directory.as_path()) == manifest.parent())
            .ok_or("Cargo artifact has a different package manifest")?;
        verify_flags(&message, &package_name.name)?;
        let checks = message["profile"]["overflow_checks"]
            .as_bool()
            .ok_or("missing overflow policy")?;
        if overflow
            .replace(checks)
            .is_some_and(|previous| previous != checks)
        {
            return Err("cross-crate overflow policies differ".into());
        }
        let package = message["package_id"]
            .as_str()
            .ok_or("missing Cargo package ID")?
            .to_owned();
        if artifacts.insert(path, package).is_some() {
            return Err("ambiguous Cargo compilation unit".into());
        }
    }
    for &unit in units.values() {
        let id = artifacts
            .get(&unit.root)
            .ok_or("semantic crate has no Cargo library artifact")?;
        if metadata["packages"]
            .as_array()
            .and_then(|packages| {
                packages
                    .iter()
                    .find(|package| package["id"].as_str() == Some(id))
            })
            .and_then(|package| package["targets"].as_array())
            .is_none_or(|targets| {
                targets
                    .iter()
                    .any(|target| target["kind"] == serde_json::json!(["custom-build"]))
            })
        {
            return Err("cross-crate build scripts require Cargo".into());
        }
        let dependencies = nodes
            .iter()
            .find(|node| node["id"].as_str() == Some(id))
            .and_then(|node| node["deps"].as_array())
            .ok_or("missing Cargo dependencies")?;
        for (name, root) in &unit.dependencies {
            let expected = artifacts.get(root).ok_or("missing dependency artifact")?;
            let mut ids = dependencies
                .iter()
                .filter(|dep| {
                    dep["name"] == *name
                        && dep["dep_kinds"]
                            .as_array()
                            .is_some_and(|kinds| kinds.iter().any(|kind| kind["kind"].is_null()))
                })
                .filter_map(|dep| dep["pkg"].as_str());
            if ids.next() != Some(expected) || ids.next().is_some() {
                return Err("Cargo and analysis selected different extern crates".into());
            }
        }
    }
    overflow.ok_or("missing Cargo overflow policy".into())
}

struct Scope {
    expanded: bool,
}

impl<'ast> syn2::visit::Visit<'ast> for Scope {
    fn visit_attribute(&mut self, attr: &'ast syn2::Attribute) {
        // These built-in attributes do not inject module-scope bindings.
        self.expanded |= !(attr.path().is_ident("doc")
            || attr.path().is_ident("cfg")
            || attr.path().is_ident("path")
            || attr.path().is_ident("allow"));
    }
    fn visit_item_macro(&mut self, _: &'ast syn2::ItemMacro) {
        self.expanded = true;
    }
    fn visit_use_glob(&mut self, _: &'ast syn2::UseGlob) {
        self.expanded = true;
    }
    fn visit_block(&mut self, _: &'ast syn2::Block) {}
    fn visit_item_impl(&mut self, item: &'ast syn2::ItemImpl) {
        for attr in &item.attrs {
            self.visit_attribute(attr);
        }
    }
}

// Cargo's compiler-artifact profile precedes explicit rustflags such as
// -Coverflow-checks. The matching fingerprint records the flags actually passed
// to this exact rmeta. Unknown fingerprint layouts conservatively use Cargo.
fn verify_flags(artifact: &Value, package: &str) -> Result<(), String> {
    let library = artifact["filenames"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(Path::new)
        .find(|path| path.extension().is_some_and(|ext| ext == "rmeta"))
        .ok_or("missing checked library metadata")?;
    let (_, hash) = library
        .file_stem()
        .and_then(|stem| stem.to_str())
        .and_then(|stem| stem.rsplit_once('-'))
        .ok_or("invalid library metadata name")?;
    let profile = library
        .parent()
        .and_then(Path::parent)
        .ok_or("missing Cargo profile directory")?;
    let name = artifact["target"]["name"]
        .as_str()
        .ok_or("missing library name")?
        .replace('-', "_");
    let path = profile
        .join(".fingerprint")
        .join(format!("{package}-{hash}"))
        .join(format!("lib-{name}.json"));
    let record: Value = serde_json::from_slice(
        &std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?,
    )
    .map_err(|error| error.to_string())?;
    let flags = record["rustflags"]
        .as_array()
        .ok_or("missing effective Cargo rustflags")?;
    let mut flags = flags.iter();
    while let Some(flag) = flags.next() {
        let flag = flag.as_str().ok_or("invalid Cargo rustflag")?;
        let setting = if flag == "-C" {
            flags.next().and_then(Value::as_str)
        } else {
            flag.strip_prefix("-C")
        };
        if !setting.is_some_and(|setting| {
            setting.starts_with("link-arg=") || setting == "target-feature=+crt-static"
        }) {
            return Err("custom library rustflags require Cargo".into());
        }
    }
    Ok(())
}

fn verify_unit(unit: &CrateUnit, artifact: &Value) -> Result<(), String> {
    let features = artifact["features"]
        .as_array()
        .ok_or("missing Cargo features")?
        .iter()
        .map(|feature| feature.as_str().ok_or("invalid Cargo feature"))
        .collect::<Result<BTreeSet<_>, _>>()?;
    let semantic: BTreeSet<_> = unit
        .cfg
        .iter()
        .filter_map(|atom| atom.strip_prefix("feature = \"")?.strip_suffix('"'))
        .collect();
    if features != semantic
        || artifact["target"]["edition"] != unit.edition
        || unit.cfg.iter().any(|atom| atom == "test")
        || artifact["profile"]["test"] != false
    {
        return Err("Cargo library edition, features or target differs from analysis".into());
    }
    for (name, value) in [
        ("target_arch", std::env::consts::ARCH),
        ("target_os", std::env::consts::OS),
        ("target_pointer_width", "64"),
        ("target_endian", "little"),
    ] {
        if !unit.cfg.contains(&format!("{name} = \"{value}\"")) {
            return Err("semantic target differs from the native code target".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artifact_features_test_and_target_must_match_the_library() {
        let mut unit = CrateUnit {
            root: "src/lib.rs".into(),
            edition: "2024".into(),
            dependencies: BTreeMap::new(),
            cfg: vec![
                format!("target_arch = \"{}\"", std::env::consts::ARCH),
                format!("target_os = \"{}\"", std::env::consts::OS),
                "target_pointer_width = \"64\"".into(),
                "target_endian = \"little\"".into(),
                "feature = \"one\"".into(),
            ],
        };
        let mut artifact = serde_json::json!({"features":["one"],"target":{"edition":"2024"},"profile":{"test":false}});
        verify_unit(&unit, &artifact).unwrap();
        artifact["features"] = serde_json::json!(["two"]);
        assert!(verify_unit(&unit, &artifact).is_err());
        artifact["features"] = serde_json::json!(["one"]);
        unit.cfg.push("test".into());
        assert!(verify_unit(&unit, &artifact).is_err());
        unit.cfg.pop();
        unit.cfg.retain(|atom| !atom.starts_with("target_arch"));
        assert!(verify_unit(&unit, &artifact).is_err());
    }
}
