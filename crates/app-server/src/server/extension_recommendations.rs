use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::path::Path;

use ash_app_server_protocol::protocol::extension_packages::ExtensionsRecommendationEnvironmentResult;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsRecommendationPlatformDto;

use super::development_publication::invalid;
use super::product_resources::Resource;
use serde::Deserialize;
use serde::Serialize;
use std::io;

static RECOMMENDATIONS: Resource<Recommendations> = Resource::new(
    "extension-recommendations",
    "ash-resources/extension-recommendations.json",
    Recommendations::parse,
);

#[derive(Default)]
struct Recommendations {
    catalog: Option<serde_json::Value>,
    names: BTreeSet<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Catalog {
    schema_version: u32,
    projects: Vec<Project>,
    executables: Vec<Tool>,
    keymaps: Vec<Tip>,
    remote: Vec<Tip>,
    web: Vec<Tip>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Project {
    filename: String,
    language: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tip {
    id: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tool {
    id: String,
    name: String,
    executables: Vec<String>,
    important: bool,
}

fn identifier(value: &str, extra: &str) -> bool {
    value.starts_with(|ch: char| ch.is_ascii_lowercase() || ch.is_ascii_digit())
        && value.chars().all(|ch| {
            ch.is_ascii_lowercase()
                || ch.is_ascii_digit()
                || "._-".contains(ch)
                || extra.contains(ch)
        })
}

fn valid_tip(id: &str, name: &str) -> bool {
    !name.trim().is_empty()
        && name.chars().count() <= 256
        && !name.contains(char::is_control)
        && id.len() <= 256
        && id
            .split_once('@')
            .is_some_and(|(id, source)| identifier(id, "/") && identifier(source, ""))
}

impl Recommendations {
    fn parse(data: &[u8]) -> io::Result<Self> {
        let catalog: Catalog = serde_json::from_slice(data)?;
        if catalog.schema_version != 1
            || [
                catalog.projects.len(),
                catalog.executables.len(),
                catalog.keymaps.len(),
                catalog.remote.len(),
                catalog.web.len(),
            ]
            .into_iter()
            .any(|count| count > 100)
            || catalog.projects.iter().any(|project| {
                let file = &project.filename;
                file.is_empty()
                    || file == "."
                    || file == ".."
                    || file.len() > 255
                    || !file
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
                    || !identifier(&project.language, "")
            })
            || catalog
                .keymaps
                .iter()
                .chain(&catalog.remote)
                .chain(&catalog.web)
                .any(|tip| !valid_tip(&tip.id, &tip.name))
        {
            return Err(invalid());
        }
        let mut names = BTreeSet::new();
        for tool in &catalog.executables {
            if !valid_tip(&tool.id, &tool.name) || !(1..=10).contains(&tool.executables.len()) {
                return Err(invalid());
            }
            for name in &tool.executables {
                if name.len() > 64 || !identifier(name, "") || name.ends_with('.') {
                    return Err(invalid());
                }
                names.insert(name.clone());
            }
        }
        Ok(Self {
            names,
            catalog: Some(serde_json::to_value(catalog)?),
        })
    }
}

/// Probe the exact product snapshot returned to this client. The request
/// accepts no names or paths and never executes a discovered program.
pub(super) fn environment() -> ExtensionsRecommendationEnvironmentResult {
    let recommendations = RECOMMENDATIONS.current();
    let path = std::env::var_os("PATH").unwrap_or_default();
    ExtensionsRecommendationEnvironmentResult {
        platform: if cfg!(target_os = "macos") {
            ExtensionsRecommendationPlatformDto::Macos
        } else if cfg!(target_os = "windows") {
            ExtensionsRecommendationPlatformDto::Windows
        } else if cfg!(target_os = "linux") {
            ExtensionsRecommendationPlatformDto::Linux
        } else {
            ExtensionsRecommendationPlatformDto::Other
        },
        executables: available(&recommendations.names, &path),
        catalog: recommendations.catalog.clone(),
    }
}

fn available(names: &BTreeSet<String>, path: &OsStr) -> Vec<String> {
    let directories: Vec<_> = std::env::split_paths(path)
        .filter(|directory| directory.is_absolute())
        .collect();
    names
        .iter()
        .filter(|name| {
            directories.iter().any(|directory| {
                if cfg!(windows) {
                    [".exe", ".com", ".cmd", ".bat"]
                        .iter()
                        .any(|suffix| executable(&directory.join(format!("{name}{suffix}"))))
                } else {
                    executable(&directory.join(name))
                }
            })
        })
        .cloned()
        .collect()
}

fn executable(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(test)]
#[path = "extension_recommendations_tests.rs"]
mod tests;
