use crate::Error;
use ash_protocol::ApprovalMode;
use ash_protocol::ContentDigest;
use ash_protocol::SymphonyAutomation;
use ash_protocol::SymphonyIssueSettings;
use ash_protocol::SymphonyTemplate;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Issue {
    pub id: String,
    pub identifier: String,
    pub title: String,
    pub description: String,
    pub state: String,
    pub url: Option<String>,
    pub labels: Vec<String>,
    pub priority: Option<i64>,
    pub created_at: String,
    #[serde(default)]
    pub updated_at: Option<String>,
    pub closed_at: Option<String>,
    pub due_at: Option<String>,
    pub milestone: Option<String>,
    pub creator: Option<String>,
    pub parent_issue_id: Option<String>,
    #[serde(default)]
    pub assignees: Vec<String>,
    #[serde(default)]
    pub branch_name: Option<String>,
    #[serde(default)]
    pub assignee_id: Option<String>,
    /// A blocking issue's ID and current tracker state.
    pub blocked_by: BTreeMap<String, String>,
    pub local: bool,
    #[serde(default = "dispatchable_default")]
    pub dispatchable: bool,
}

fn dispatchable_default() -> bool {
    true
}

impl Issue {
    pub fn created_at_ms(&self) -> Option<u64> {
        timestamp_ms(&self.created_at)
    }

    pub fn updated_at_ms(&self) -> Option<u64> {
        self.updated_at.as_deref().and_then(timestamp_ms)
    }

    pub fn due_at_ms(&self) -> Option<u64> {
        self.due_at.as_deref().and_then(timestamp_ms)
    }

    pub fn closed_at_ms(&self) -> Option<u64> {
        self.closed_at.as_deref().and_then(timestamp_ms)
    }

    /// Label conventions are display hints, never dispatch priority.
    pub fn board_priority(&self) -> Option<i64> {
        self.priority.or_else(|| {
            self.labels
                .iter()
                .filter_map(|label| {
                    let label = label.trim();
                    let value = match label.split_once(':') {
                        Some((key, value)) if key.trim().eq_ignore_ascii_case("priority") => {
                            value.trim()
                        }
                        _ => label,
                    };
                    match value.as_bytes() {
                        [b'p' | b'P', digit @ b'0'..=b'4'] => Some(i64::from(digit - b'0')),
                        _ => None,
                    }
                })
                .min()
        })
    }

    pub fn validate(&self) -> Result<(), Error> {
        if self.id.is_empty()
            || self.id.len() > 512
            || self.identifier.is_empty()
            || self.identifier.len() > 512
            || self.title.trim().is_empty()
            || self.title.len() > 4096
            || self.description.len() > 256 * 1024
            || self.assignees.len() > 100
            || self
                .assignees
                .iter()
                .chain(self.creator.iter())
                .chain(self.milestone.iter())
                .chain(self.parent_issue_id.iter())
                .any(|text| {
                    text.trim().is_empty()
                        || text.len() > 1024
                        || text.chars().any(char::is_control)
                })
        {
            return Err(Error::Invalid(
                "issue identity or content is invalid".into(),
            ));
        }
        Ok(())
    }
}

fn timestamp_ms(timestamp: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(timestamp)
        .ok()?
        .timestamp_millis()
        .try_into()
        .ok()
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum Tracker {
    Local,
    Github { repo: String },
}

impl Tracker {
    fn github(repo: String) -> Result<Self, Error> {
        let valid = |s: &str| {
            !matches!(s, "" | "." | "..")
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        };
        if !repo
            .split_once('/')
            .is_some_and(|(owner, name)| valid(owner) && valid(name))
        {
            return Err(Error::Invalid(
                "GitHub provider.repo must be owner/repository".into(),
            ));
        }
        Ok(Self::Github { repo })
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Hooks {
    pub after_create: Option<String>,
    pub before_run: Option<String>,
    pub after_run: Option<String>,
    pub before_remove: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Workflow {
    pub id: String,
    pub directory: String,
    pub tracker: Tracker,
    #[serde(default)]
    pub(crate) auto_dispatch: bool,
    #[serde(default)]
    pub(crate) periodic: bool,
    #[serde(default)]
    pub(crate) plan_first: bool,
    #[serde(default)]
    pub(crate) max_retries: Option<u32>,
    pub active_states: Vec<String>,
    pub terminal_states: Vec<String>,
    #[serde(default = "default_review_states")]
    pub review_states: Vec<String>,
    pub required_labels: Vec<String>,
    /// Explicit creations are tracked even when an import filter excludes them.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub published_ids: BTreeSet<String>,
    #[serde(default)]
    pub published_only: bool,
    /// Reject repository polls started before a single-issue refresh or edit.
    #[serde(default)]
    pub(crate) issue_revision: u64,
    #[serde(default)]
    pub(crate) source_owner: String,
    pub poll_interval_ms: u64,
    pub max_concurrent_agents: u32,
    pub max_concurrent_agents_by_state: BTreeMap<String, u32>,
    pub max_turns: u32,
    pub max_retry_backoff_ms: u64,
    pub stall_timeout_ms: u64,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
    pub hooks: Hooks,
    pub prompt: String,
    pub digest: String,
    /// Set only for workflows that create and clean up their own issue directories.
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub codex: Codex,
}

/// Upstream execution settings retained at the workflow boundary; the host maps execution to Ash.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct Codex {
    pub command: String,
    pub approval_policy: serde_json::Value,
    pub thread_sandbox: Option<String>,
    pub turn_sandbox_policy: serde_json::Value,
    pub turn_timeout_ms: u64,
    pub read_timeout_ms: u64,
    pub stall_timeout_ms: i64,
}
impl Default for Codex {
    fn default() -> Self {
        Self {
            command: "codex app-server".into(),
            approval_policy: serde_json::Value::Null,
            thread_sandbox: None,
            turn_sandbox_policy: serde_json::Value::Null,
            turn_timeout_ms: 3_600_000,
            read_timeout_ms: 5000,
            stall_timeout_ms: 300_000,
        }
    }
}

impl Codex {
    /// Extracts the existing model/effort preferences from Codex launch arguments. No shell
    /// expansion or command execution occurs while resolving configuration.
    pub fn model_selection(
        &self,
    ) -> Result<(Option<String>, Option<ash_protocol::ReasoningEffort>), Error> {
        let words = shell_words::split(&self.command)
            .map_err(|_| Error::Invalid("codex.command quoting is invalid".into()))?;
        let mut model = None;
        let mut effort = None;
        let mut words = words.iter();
        while let Some(word) = words.next() {
            let setting = if word == "--config" || word == "-c" {
                words.next().map(String::as_str)
            } else {
                word.strip_prefix("--config=")
            };
            if let Some((key, value)) = setting.and_then(|setting| setting.split_once('=')) {
                let value = value.trim().trim_matches('"');
                match key.trim() {
                    "model" => model = Some(value.into()),
                    "model_reasoning_effort" => {
                        effort =
                            Some(ash_protocol::ReasoningEffort::parse(value).ok_or_else(|| {
                                Error::Invalid("workflow reasoning effort is invalid".into())
                            })?)
                    }
                    _ => {}
                }
            }
        }
        Ok((model, effort))
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Definition {
    tracker: TrackerOptions,
    polling: Polling,
    agent: Agent,
    hooks: Hooks,
    workspace: Workspace,
    codex: Codex,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Workspace {
    root: Option<String>,
    isolation: Option<Isolation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Isolation {
    Worktree,
    Directory,
}

impl Workspace {
    fn resolve(self, directory: &Path, github: bool) -> Result<Option<String>, Error> {
        match (self.isolation, self.root) {
            (Some(Isolation::Worktree), Some(_)) => Err(Error::Invalid(
                "workspace.root cannot be used with workspace.isolation: worktree".into(),
            )),
            (Some(Isolation::Worktree), None) => Ok(None),
            (_, Some(root)) => resolve_root(&root, directory).map(Some),
            (None, None) if !github => Ok(None),
            _ => Ok(Some(
                std::env::temp_dir()
                    .join("symphony_workspaces")
                    .to_string_lossy()
                    .into_owned(),
            )),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct TrackerOptions {
    kind: String,
    auto_dispatch: bool,
    provider: Provider,
    active_states: Vec<String>,
    terminal_states: Vec<String>,
    review_states: Option<Vec<String>>,
    required_labels: Vec<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Provider {
    repo: String,
}

#[derive(Deserialize)]
#[serde(default)]
struct Polling {
    interval_ms: u64,
}
impl Default for Polling {
    fn default() -> Self {
        Self {
            interval_ms: 30_000,
        }
    }
}

#[derive(Deserialize)]
#[serde(default)]
struct Agent {
    max_retries: Option<u32>,
    max_concurrent_agents: u32,
    max_concurrent_agents_by_state: BTreeMap<String, u32>,
    max_turns: u32,
    max_retry_backoff_ms: u64,
    approval_mode: Option<ApprovalMode>,
}
impl Default for Agent {
    fn default() -> Self {
        Self {
            max_retries: None,
            max_concurrent_agents: 10,
            max_concurrent_agents_by_state: BTreeMap::new(),
            max_turns: 20,
            max_retry_backoff_ms: 300_000,
            approval_mode: None,
        }
    }
}

pub fn identity(value: &str) -> String {
    ContentDigest::sha256(value.as_bytes())
        .to_string()
        .replace(':', "-")
}

impl Workflow {
    pub(crate) fn builtin_local(
        directory: &Path,
        template: SymphonyTemplate,
    ) -> Result<Self, Error> {
        if !directory.is_absolute() {
            return Err(Error::Invalid("select an absolute task directory".into()));
        }
        let directory = directory
            .canonicalize()
            .map_err(|_| Error::Invalid("task directory is unavailable".into()))?;
        if !directory.is_dir() {
            return Err(Error::Invalid("task directory is not a directory".into()));
        }
        Self::from_template(&directory, template)
    }

    pub(crate) fn from_template(
        directory: &Path,
        template: SymphonyTemplate,
    ) -> Result<Self, Error> {
        Self::parse(include_str!("../WORKFLOW.md"), directory, template)
    }

    pub(crate) fn builtin_github(directory: &Path, repository: &str) -> Result<Self, Error> {
        Self::builtin_local(directory, SymphonyTemplate::Maintenance)?.with_repository(repository)
    }

    pub(crate) fn with_repository(mut self, repository: &str) -> Result<Self, Error> {
        let repo = repository.to_ascii_lowercase();
        self.id = identity(&format!("builtin-github:{repo}:{}", self.directory));
        self.tracker = Tracker::github(repo)?;
        self.poll_interval_ms = default_poll_interval_ms();
        self.active_states = vec!["open".into()];
        Ok(self)
    }

    pub(crate) fn automation(&self) -> Option<SymphonyAutomation> {
        matches!(self.tracker, Tracker::Github { .. }).then(|| SymphonyAutomation {
            interval_minutes: self
                .periodic
                .then_some((self.poll_interval_ms / 60_000) as u32),
            auto_dispatch: self.auto_dispatch,
            max_concurrent_agents: self.max_concurrent_agents,
        })
    }

    pub(crate) fn set_required_labels(&mut self, labels: Vec<String>) -> Result<(), Error> {
        if labels.len() > 32
            || labels.iter().any(|label| {
                label.trim().is_empty()
                    || label.chars().count() > 50
                    || label.chars().any(char::is_control)
            })
        {
            return Err(Error::Invalid("invalid repository labels".into()));
        }
        let mut seen = std::collections::BTreeSet::new();
        self.required_labels = labels
            .into_iter()
            .map(|label| label.trim().to_owned())
            .filter(|label| seen.insert(label.to_ascii_lowercase()))
            .collect();
        self.refresh_automation_digest()
    }

    pub(crate) fn set_automation(&mut self, options: &SymphonyAutomation) -> Result<(), Error> {
        validate_automation(options.interval_minutes, options.max_concurrent_agents)?;
        self.periodic = options.interval_minutes.is_some();
        self.poll_interval_ms = options
            .interval_minutes
            .map_or_else(default_poll_interval_ms, |minutes| {
                u64::from(minutes) * 60_000
            });
        self.auto_dispatch = options.auto_dispatch;
        self.max_concurrent_agents = options.max_concurrent_agents;
        self.refresh_automation_digest()
    }

    pub(crate) fn refresh_automation_digest(&mut self) -> Result<(), Error> {
        let options = self
            .automation()
            .ok_or_else(|| Error::Invalid("a built-in repository workflow is required".into()))?;
        // A result already in flight belongs to the settings it was started with.
        self.digest = identity(&serde_json::to_string(&(
            &self.id,
            options,
            &self.required_labels,
            self.published_only,
            &self.source_owner,
        ))?);
        Ok(())
    }

    pub(crate) fn parse(
        source: &str,
        directory: &Path,
        template: SymphonyTemplate,
    ) -> Result<Self, Error> {
        let normalized = source.replace("\r\n", "\n");
        let (yaml, prompt) = frontmatter(&normalized);
        let definition: Definition = if yaml.trim().is_empty() {
            Definition::default()
        } else {
            serde_saphyr::from_str(yaml)
                .map_err(|_| Error::Invalid("workflow YAML is invalid".into()))?
        };
        let options = definition.tracker;
        let tracker = match options.kind.as_str() {
            "" | "local" | "memory" => Tracker::Local,
            "github" => Tracker::github(options.provider.repo)?,
            _ => {
                return Err(Error::Invalid(
                    "supported trackers are local and github".into(),
                ));
            }
        };
        let agent = definition.agent;
        if agent.max_concurrent_agents == 0
            || agent.max_turns == 0
            || definition.polling.interval_ms == 0
            || agent.max_retry_backoff_ms == 0
            || definition.codex.command.trim().is_empty()
            || definition.codex.turn_timeout_ms == 0
            || definition.codex.read_timeout_ms == 0
        {
            return Err(Error::Invalid(
                "workflow concurrency, polling or retry limits are invalid".into(),
            ));
        }
        if definition
            .hooks
            .timeout_ms
            .is_some_and(|timeout| timeout == 0)
            || agent
                .max_concurrent_agents_by_state
                .values()
                .any(|limit| *limit == 0)
        {
            return Err(Error::Invalid(
                "hook timeout or state concurrency limit is invalid".into(),
            ));
        }
        let prompt = prompt.trim();
        if prompt.is_empty() {
            return Err(Error::Invalid("workflow instructions are empty".into()));
        }
        let path = directory.to_string_lossy().into_owned();
        // The selected issue type owns the approval gate, even when the instructions change.
        let (id, plan_first) = match template {
            SymphonyTemplate::Maintenance => (identity(&format!("builtin-local:{path}")), false),
            SymphonyTemplate::Development => {
                (identity(&format!("builtin-development:{path}")), true)
            }
        };
        let github = matches!(tracker, Tracker::Github { .. });
        Ok(Self {
            id,
            directory: path,
            tracker,
            auto_dispatch: options.auto_dispatch,
            periodic: github,
            plan_first,
            max_retries: agent.max_retries,
            active_states: if options.active_states.is_empty() {
                if github {
                    vec!["open".into()]
                } else {
                    vec!["Todo".into(), "In Progress".into()]
                }
            } else {
                options.active_states
            },
            terminal_states: if options.terminal_states.is_empty() {
                vec![
                    "Done".into(),
                    "Closed".into(),
                    "Cancelled".into(),
                    "Canceled".into(),
                    "Duplicate".into(),
                ]
            } else {
                options.terminal_states
            },
            review_states: options.review_states.unwrap_or_else(default_review_states),
            required_labels: options.required_labels,
            published_ids: BTreeSet::new(),
            published_only: false,
            issue_revision: 0,
            source_owner: String::new(),
            poll_interval_ms: definition.polling.interval_ms,
            max_concurrent_agents: agent.max_concurrent_agents,
            max_concurrent_agents_by_state: agent
                .max_concurrent_agents_by_state
                .into_iter()
                .map(|(state, limit)| (state.trim().to_lowercase(), limit))
                .collect(),
            max_turns: agent.max_turns,
            max_retry_backoff_ms: agent.max_retry_backoff_ms,
            stall_timeout_ms: u64::try_from(definition.codex.stall_timeout_ms).unwrap_or(0),
            approval_mode: agent.approval_mode,
            hooks: definition.hooks,
            prompt: prompt.to_owned(),
            digest: identity(source),
            workspace_root: definition.workspace.resolve(directory, github)?,
            codex: definition.codex,
        })
    }

    pub fn active(&self, issue: &Issue) -> bool {
        issue.local
            || (contains(&self.active_states, &issue.state)
                && !contains(&self.terminal_states, &issue.state)
                && issue.dispatchable
                && (self.published_ids.contains(&issue.id)
                    || (!self.published_only
                        && self.required_labels.iter().all(|label| {
                            !label.trim().is_empty() && contains(&issue.labels, label)
                        }))))
    }

    pub fn dispatchable(&self, issue: &Issue) -> bool {
        self.active(issue)
            && (!issue.state.trim().eq_ignore_ascii_case("todo")
                || issue
                    .blocked_by
                    .values()
                    .all(|state| contains(&self.terminal_states, state)))
    }

    pub fn terminal(&self, issue: &Issue) -> bool {
        !issue.local && contains(&self.terminal_states, &issue.state)
    }

    pub(crate) fn in_review(&self, issue: &Issue) -> bool {
        !issue.local && contains(&self.review_states, &issue.state)
    }

    #[cfg(test)]
    pub(crate) fn render(&self, issue: &Issue, attempt: Option<u32>) -> Result<String, Error> {
        self.render_stage(
            issue,
            attempt,
            1,
            false,
            None,
            &SymphonyIssueSettings::default(),
        )
    }

    pub(crate) fn render_stage(
        &self,
        issue: &Issue,
        attempt: Option<u32>,
        turn: u32,
        planning: bool,
        feedback: Option<&str>,
        settings: &SymphonyIssueSettings,
    ) -> Result<String, Error> {
        let template = liquid::ParserBuilder::with_stdlib()
            .build()
            .map_err(|_| Error::Invalid("workflow template engine is unavailable".into()))?
            .parse(&self.prompt)
            .map_err(|_| Error::Invalid("workflow template is invalid".into()))?;
        let mut issue = serde_json::to_value(issue)?;
        issue["blocked_by"] = serde_json::to_value(
            issue["blocked_by"]
                .as_object()
                .unwrap()
                .iter()
                .map(|(id, state)| serde_json::json!({"id": id, "state": state}))
                .collect::<Vec<_>>(),
        )?;
        let context = serde_json::json!({
            "issue": issue,
            "attempt": attempt,
            "turn": turn,
            "max_turns": self.max_turns,
            "plan_first": self.plan_first,
            "planning": planning,
            "feedback": feedback,
            "independent_review": settings.independent_review,
            "merge_after_tests": settings.merge_after_tests,
            "confirm_before_merge": settings.confirm_before_merge,
        });
        let globals = liquid::to_object(&context)
            .map_err(|_| Error::Invalid("workflow template context is invalid".into()))?;
        template
            .render(&globals)
            .map_err(|_| Error::Invalid("workflow template references an unknown variable".into()))
    }
}

fn default_poll_interval_ms() -> u64 {
    u64::from(SymphonyIssueSettings::default().interval_minutes) * 60_000
}

pub(crate) const MIN_INTERVAL_MINUTES: u32 = 10;

pub(crate) fn validate_automation(interval: Option<u32>, limit: u32) -> Result<(), Error> {
    if interval.is_some_and(|n| !(MIN_INTERVAL_MINUTES..=1440).contains(&n))
        || !(1..=32).contains(&limit)
    {
        return Err(Error::Invalid("invalid issue automation settings".into()));
    }
    Ok(())
}

fn resolve_root(value: &str, directory: &Path) -> Result<String, Error> {
    let path = if let Some(name) = value.strip_prefix('$') {
        std::env::var_os(name)
            .map(std::path::PathBuf::from)
            .ok_or_else(|| {
                Error::Invalid("workspace root environment variable is unavailable".into())
            })?
    } else if let Some(rest) = value.strip_prefix("~/") {
        let home = std::env::var_os("HOME")
            .filter(|value| !value.is_empty())
            .map(std::path::PathBuf::from)
            .or_else(std::env::home_dir)
            .ok_or_else(|| Error::Invalid("home directory is unavailable".into()))?;
        home.join(rest)
    } else {
        std::path::PathBuf::from(value)
    };
    let path = if path.is_absolute() {
        path
    } else {
        directory.join(path)
    };
    Ok(path.to_string_lossy().into_owned())
}

fn default_review_states() -> Vec<String> {
    ["In Review", "Human Review", "Ready for Review"]
        .into_iter()
        .map(str::to_owned)
        .collect()
}

fn contains(values: &[String], value: &str) -> bool {
    values
        .iter()
        .any(|entry| entry.trim().eq_ignore_ascii_case(value.trim()))
}

fn frontmatter(source: &str) -> (&str, &str) {
    if let Some(front) = source.strip_prefix("---\n") {
        front
            .split_once("\n---\n")
            .or_else(|| front.strip_suffix("\n---").map(|yaml| (yaml, "")))
            .unwrap_or((front, ""))
    } else {
        ("", source)
    }
}
