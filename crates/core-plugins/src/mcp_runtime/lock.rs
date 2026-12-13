//! Signed stdio runtime lock. A flat list includes every transitive dependency.
//! Registry origins and installation semantics are fixed by the host.
use std::collections::BTreeSet;

use semver::VersionReq;
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeKind {
    Python,
    Node,
}

#[derive(Default, Copy, Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum DependencySource {
    #[default]
    Registry,
    Bundled,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuntimeLock {
    #[serde(rename = "type")]
    pub(super) kind: RuntimeKind,
    pub(super) version: String,
    #[serde(default, rename = "dependencySource")]
    pub(super) dependency_source: DependencySource,
    pub(super) dependencies: Vec<Dependency>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Dependency {
    pub(super) name: String,
    pub(super) version: String,
    pub(super) artifacts: Vec<Artifact>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Artifact {
    pub(super) target: String,
    pub(super) sha256: String,
    #[serde(default)]
    pub(super) wheel: Option<String>,
}

impl RuntimeLock {
    pub(crate) fn validate(&self, command: &str) -> Result<(), &'static str> {
        let extension = command.rsplit_once('.').map(|(_, ext)| ext);
        if !matches!(
            (self.kind, extension),
            (RuntimeKind::Python, Some("py")) | (RuntimeKind::Node, Some("js" | "mjs" | "cjs"))
        ) {
            return Err("MCP runtime does not match the packaged command");
        }
        if self.version.len() > 64
            || VersionReq::parse(&self.version).map_or(true, |req| req.comparators.is_empty())
            || self.dependencies.len() > 128
        {
            return Err("MCP runtime requires a version constraint and at most 128 dependencies");
        }
        let mut names = BTreeSet::new();
        for dep in &self.dependencies {
            if !valid_name(self.kind, &dep.name) || !names.insert(&dep.name) {
                return Err("invalid or duplicate MCP dependency name");
            }
            if semver::Version::parse(&dep.version).is_err()
                || dep.version.len() > 64
                || !dep
                    .version
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
                || dep.artifacts.is_empty()
                || dep.artifacts.len() > 16
            {
                return Err("MCP dependencies require exact versions and pinned artifacts");
            }
            let mut targets = BTreeSet::new();
            for file in &dep.artifacts {
                if !matches!(
                    file.target.as_str(),
                    "any"
                        | "x86_64-pc-windows-msvc"
                        | "aarch64-pc-windows-msvc"
                        | "x86_64-apple-darwin"
                        | "aarch64-apple-darwin"
                        | "x86_64-unknown-linux-gnu"
                        | "aarch64-unknown-linux-gnu"
                        | "x86_64-unknown-linux-musl"
                        | "aarch64-unknown-linux-musl"
                ) || (file.target == "any" && dep.artifacts.len() != 1)
                    || !targets.insert(&file.target)
                    || !hex(&file.sha256, 64)
                {
                    return Err("invalid MCP dependency target or SHA-256");
                }
                match (self.kind, &file.wheel) {
                    (RuntimeKind::Node, None) if file.target == "any" => {}
                    (RuntimeKind::Python, Some(wheel)) if valid_wheel(wheel, dep, &file.target) => {
                    }
                    _ => {
                        return Err(
                            "expected a matching PyPI wheel path or a portable npm tarball",
                        );
                    }
                }
            }
        }
        Ok(())
    }
}

fn valid_name(kind: RuntimeKind, name: &str) -> bool {
    fn component(value: &str) -> bool {
        value.starts_with(|c: char| c.is_ascii_alphanumeric())
            && !value.ends_with('.')
            && value != "node_modules"
            && value
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
    }
    name.len() <= 128
        && match kind {
            RuntimeKind::Python => {
                component(name)
                    && !name.contains(['_', '.'])
                    && !name.contains("--")
                    && !name.ends_with('-')
            }
            RuntimeKind::Node => {
                component(name)
                    || name
                        .strip_prefix('@')
                        .and_then(|tail| tail.split_once('/'))
                        .is_some_and(|(scope, package)| component(scope) && component(package))
            }
        }
}

fn hex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn valid_wheel(wheel: &str, dep: &Dependency, target: &str) -> bool {
    let parts: Vec<_> = wheel.split('/').collect();
    let [a, b, rest, file] = parts.as_slice() else {
        return false;
    };
    hex(a, 2)
        && hex(b, 2)
        && hex(rest, 60)
        && file.len() <= 255
        && file
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        && file.starts_with(&format!("{}-{}-", dep.name.replace('-', "_"), dep.version))
        && file
            .strip_suffix(".whl")
            .and_then(|stem| stem.rsplit_once('-'))
            .is_some_and(|(_, platforms)| {
                platforms
                    .split('.')
                    .any(|tag| matches_platform(tag, target))
            })
}

fn matches_platform(tag: &str, target: &str) -> bool {
    let Some((arch, platform)) = target.split_once('-') else {
        return target == "any" && tag == "any";
    };
    match platform {
        "pc-windows-msvc" => matches!(
            (arch, tag),
            ("x86_64", "win_amd64") | ("aarch64", "win_arm64")
        ),
        "apple-darwin" => {
            tag.starts_with("macosx_")
                && (tag.ends_with("_universal2")
                    || (arch == "aarch64" && tag.ends_with("_arm64"))
                    || (arch == "x86_64" && tag.ends_with("_x86_64")))
        }
        "unknown-linux-gnu" => tag.starts_with("manylinux") && tag.ends_with(arch),
        "unknown-linux-musl" => tag.starts_with("musllinux") && tag.ends_with(arch),
        _ => false,
    }
}
