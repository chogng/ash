use super::CatalogEntry;
use super::ReasoningLevel;
use std::path::Path;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncBufReadExt;
use tokio::io::AsyncWriteExt;
use tokio::io::BufReader;
use tokio::process::Command;

// Codex checks its cache identity against the current login before returning model/list.
// Reading that API avoids treating a previous account's models_cache.json as current.
pub(super) async fn local_models(cache_path: &Path) -> Option<Vec<CatalogEntry>> {
    if !cache_path.is_file() {
        return None;
    }
    let home = cache_path.parent()?;
    let mut child = Command::new(codex_binary())
        .arg("app-server")
        .arg("--stdio")
        .env("CODEX_HOME", home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;
    let requests = concat!(
        "{\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"ash-catalog-import\",\"version\":\"1\"},\"capabilities\":{}}}\n",
        "{\"method\":\"initialized\",\"params\":{}}\n",
        "{\"id\":2,\"method\":\"model/list\",\"params\":{}}\n"
    );
    let models = tokio::time::timeout(Duration::from_secs(10), async {
        stdin.write_all(requests.as_bytes()).await.ok()?;
        stdin.flush().await.ok()?;
        read_models(BufReader::new(stdout)).await
    })
    .await
    .ok()
    .flatten();
    let _ = child.kill().await;
    models.filter(|models| !models.is_empty())
}

async fn read_models(reader: impl tokio::io::AsyncBufRead + Unpin) -> Option<Vec<CatalogEntry>> {
    let mut lines = reader.lines();
    while let Some(line) = lines.next_line().await.ok()? {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        if value.get("id") == Some(&serde_json::json!(2)) {
            let models = serde_json::from_value::<Vec<CodexModel>>(
                value.get("result")?.get("data")?.clone(),
            )
            .ok()?;
            return Some(
                models
                    .into_iter()
                    .map(CodexModel::into_catalog_entry)
                    .collect(),
            );
        }
    }
    None
}

fn codex_binary() -> PathBuf {
    if cfg!(target_os = "macos") {
        for path in [
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
            "/Applications/ChatGPT.app/Contents/Resources/codex",
            "/Applications/Codex.app/Contents/Resources/codex",
        ] {
            if Path::new(path).is_file() {
                return PathBuf::from(path);
            }
        }
    }
    PathBuf::from("codex")
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodexModel {
    id: String,
    display_name: Option<String>,
    description: Option<String>,
    hidden: bool,
    default_reasoning_effort: Option<String>,
    #[serde(default)]
    supported_reasoning_efforts: Vec<CodexReasoningEffort>,
    #[serde(default)]
    service_tiers: Vec<ash_protocol::ModelServiceTier>,
    default_service_tier: Option<String>,
}

impl CodexModel {
    fn into_catalog_entry(self) -> CatalogEntry {
        CatalogEntry {
            slug: self.id,
            priority: None,
            display_name: self.display_name,
            description: self.description,
            visibility: (!self.hidden).then_some("list".into()),
            context_window: None,
            default_reasoning_level: self.default_reasoning_effort,
            supported_reasoning_levels: self
                .supported_reasoning_efforts
                .into_iter()
                .map(|effort| ReasoningLevel {
                    effort: effort.reasoning_effort,
                    description: effort.description,
                })
                .collect(),
            service_tiers: self.service_tiers,
            default_service_tier: self.default_service_tier,
            ..CatalogEntry::default()
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CodexReasoningEffort {
    reasoning_effort: String,
    description: Option<String>,
}

#[cfg(test)]
#[path = "codex_tests.rs"]
mod tests;
