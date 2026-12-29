//! Profile-bound learning. This adapter owns access checks, Thread observation and
//! the background worker. The domain owns all durable decisions and transactions.
mod worker;

use super::AppServer;
use super::ConnectionAuthority;
use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::memories_context::MemoryScopes;
use super::result;
use super::update_broker::UpdateBroker;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_async_utils::CancellationToken;
use ash_core::ThreadController;
use ash_extension_api::ContextContributor;
use ash_extension_api::ContextEvidence;
use ash_extension_api::ContextSourceRequest;
use ash_extension_api::ExtensionError;
use ash_learning::*;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::TurnId;
use ash_protocol::TurnStatus;
use core_api::ContextExposure;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::Weak;

pub(super) type LearningBinding = Arc<OnceLock<Arc<LearningRuntime>>>;

pub(super) type LearningObservations = Arc<Mutex<BTreeMap<(ThreadId, TurnId), Observed>>>;

pub(super) struct Observed {
    session: SessionId,
    space: LearningSpace,
    policy_revision: u32,
    references: Vec<LearningReference>,
    tools: std::collections::HashSet<ash_protocol::ToolCallId>,
}

pub(super) struct LearningRuntime {
    pub(super) store: Arc<LearningStore>,
    threads: Weak<ThreadController>,
    updates: Weak<UpdateBroker>,
    projects: Arc<ash_projects::ProjectCoordinator>,
    model: Arc<dyn core_api::ModelService>,
    skills: Option<Weak<ash_skills_extension::SkillRuntime>>,
    memories: Option<Arc<memories::Memories>>,
    scopes: Arc<MemoryScopes>,
    observations: LearningObservations,
    background: crate::host_runtime::BackgroundHandle,
}

impl AppServer {
    pub(crate) fn with_learning(
        mut self,
        store: Option<Arc<LearningStore>>,
        run_worker: bool,
    ) -> Result<Self, String> {
        let (Some(store), Some(projects)) = (store, self.projects.clone()) else {
            return Ok(self);
        };
        let runtime = Arc::new(LearningRuntime {
            store,
            projects,
            threads: Arc::downgrade(&self.threads),
            updates: Arc::downgrade(&self.updates),
            model: self.model.clone(),
            skills: self.skills.as_ref().map(Arc::downgrade),
            memories: self.memories.clone(),
            scopes: self.memory_scopes(),
            observations: self.updates.learning_observations.clone(),
            background: self.background.handle().clone(),
        });
        self.learning
            .set(runtime.clone())
            .map_err(|_| "Learning is already installed".to_owned())?;
        let mut builder =
            ash_extension_api::ExtensionRegistryBuilder::from_registry(&self.agent_extensions);
        builder.context_contributor("knowledge", runtime.clone());
        let server = self
            .with_agent_extensions(builder)?
            .with_context_extensions()?;
        if run_worker {
            runtime.start();
        }
        Ok(server)
    }

    async fn learning_for(
        &self,
        connection: &ConnectionState,
        space: &LearningSpace,
    ) -> Result<&LearningRuntime, RpcError> {
        if !matches!(connection.authority, ConnectionAuthority::ProductHost)
            || (space.mode == LearningMode::Chat && !connection.allows_chat_project_memories())
        {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let learning = self
            .learning
            .get()
            .ok_or_else(|| RpcError::new(-32603, AppServerErrorName::InternalError))?;
        if !learning.active(space).await {
            return Err(rpc_error(LearningError::Missing));
        }
        Ok(learning)
    }

    pub(super) async fn learning_read(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: LearningReadParams = decode(value)?;
        let runtime = self.learning_for(connection, &params.space).await?;
        let mut view = runtime.store.view(&params).await.map_err(rpc_error)?;
        view.memory_ready = runtime.memory_ready(&params.space).await;
        view.projects = runtime
            .projects
            .list_async()
            .await
            .map_err(|_| rpc_error(LearningError::Missing))?
            .into_iter()
            .filter(|p| {
                p.is_active()
                    && (project_mode(p) == LearningMode::Code
                        || connection.allows_chat_project_memories())
            })
            .map(|p| LearningProject {
                mode: project_mode(&p),
                id: p.project_id,
                name: p.name,
            })
            .collect();
        let visible = |space: &LearningSpace| {
            (space.mode == LearningMode::Code || connection.allows_chat_project_memories())
                && space.project.as_ref().is_none_or(|id| {
                    view.projects
                        .iter()
                        .any(|p| &p.id == id && p.mode == space.mode)
                })
        };
        view.connected.retain(|c| visible(&c.space));
        if let Some(page) = view.page.as_mut() {
            page.shared_with.retain(visible);
        }
        result(&view)
    }

    pub(super) async fn learning_feedback(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        if !matches!(connection.authority, ConnectionAuthority::ProductHost) {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let params: LearningFeedbackParams = decode(value)?;
        let Some(runtime) = self.learning.get() else {
            return Ok(serde_json::json!({}));
        };
        let Some(space) = runtime.space(&params.session).await else {
            return Ok(serde_json::json!({}));
        };
        self.learning_for(connection, &space).await?;
        if runtime
            .store
            .policy(&space)
            .await
            .map_err(rpc_error)?
            .0
            .enabled()
        {
            let snapshot = self
                .threads
                .read_thread(&params.thread)
                .await
                .map_err(|_| rpc_error(LearningError::Missing))?;
            if snapshot.session_id != params.session
                || !snapshot.origin.is_root()
                || snapshot.archived_at_unix_ms.is_some()
                || !snapshot
                    .turns
                    .iter()
                    .any(|t| t.turn_id == params.turn && t.status == TurnStatus::Completed)
                || !final_answer(&snapshot, &params.turn).is_some_and(|(id, _)| id == params.item)
            {
                return Err(rpc_error(LearningError::Invalid));
            }
            runtime
                .store
                .feedback(&space, &params)
                .await
                .map_err(rpc_error)?;
        }
        Ok(serde_json::json!({}))
    }

    pub(super) async fn learning_write(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: LearningWriteParams = decode(value)?;
        let runtime = self.learning_for(connection, &params.space).await?;
        if let LearningAction::Connect {
            destination,
            connected: true,
            ..
        } = &params.action
        {
            self.learning_for(connection, destination).await?;
        }
        let receipt = runtime.store.write(&params).await.map_err(rpc_error)?;
        self.updates.publish_learning_changed();
        result(&receipt)
    }
}

fn rpc_error(error: LearningError) -> RpcError {
    match error {
        LearningError::Conflict => RpcError::new(-32012, AppServerErrorName::CommandConflict),
        LearningError::Missing | LearningError::Invalid | LearningError::Unverified => {
            RpcError::new(-32602, AppServerErrorName::InvalidParams)
        }
        LearningError::Data(_) | LearningError::Storage(_) | LearningError::Open(_) => {
            RpcError::new(-32603, AppServerErrorName::InternalError)
        }
    }
}

fn project_mode(project: &ash_projects::Project) -> LearningMode {
    match project.scope() {
        ash_projects::ProjectScope::Chat => LearningMode::Chat,
        ash_projects::ProjectScope::Code => LearningMode::Code,
    }
}

impl LearningRuntime {
    pub(super) async fn forget_session(&self, session: &SessionId) -> Result<(), LearningError> {
        self.observations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|_, work| &work.session != session);
        self.store.forget_session(session).await
    }

    pub(super) async fn approved_skills(
        &self,
        session: &SessionId,
    ) -> Vec<ash_skills::ManagedSkill> {
        let Some(space) = self.space(session).await else {
            return vec![];
        };
        self.store
            .enabled_skills(&space)
            .await
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(summary, content)| {
                ash_skills::ManagedSkill::new(
                    &summary.id,
                    summary.title,
                    content.description,
                    content.body,
                )
                .ok()
            })
            .collect()
    }

    async fn memory_ready(&self, space: &LearningSpace) -> Option<bool> {
        let memory = self.memories.as_ref()?;
        let scope = space.memory_scope()?;
        let access = match space.mode {
            LearningMode::Chat => SessionAccess::Profile,
            LearningMode::Code => SessionAccess::Workspace,
        };
        Some(
            self.scopes.memory_enabled(access).unwrap_or(false)
                && memory.policy(&scope).await.is_ok_and(|policy| {
                    policy.automatic_read == memories::MemoryReadMode::FirstInvocation
                        && policy.model_write == memories::MemoryWriteMode::Enabled
                }),
        )
    }

    async fn observing(&self, space: &LearningSpace, policy: &LearningPolicy) -> bool {
        policy.organize
            || policy.suggest_skills
            || (policy.maintain_memory && self.memory_ready(space).await == Some(true))
    }

    async fn active(&self, space: &LearningSpace) -> bool {
        match &space.project {
            Some(id) => self
                .projects
                .read_async(id)
                .await
                .is_ok_and(|p| p.is_active() && project_mode(&p) == space.mode),
            None => true,
        }
    }

    pub(super) async fn space(&self, session: &SessionId) -> Option<LearningSpace> {
        let threads = self.threads.upgrade()?;
        let facts = threads.read_session_catalog(session).await.ok()??;
        if facts.source.is_some() || facts.status != ash_protocol::SessionStatus::Active {
            return None;
        }
        let mode = match facts.access {
            SessionAccess::Profile => LearningMode::Chat,
            SessionAccess::Workspace => LearningMode::Code,
        };
        let project = match self.projects.owner_for_session(session).await.ok()? {
            Some(project) if project.is_active() && project_mode(&project) == mode => {
                Some(project.project_id)
            }
            Some(_) => return None,
            None => None,
        };
        Some(LearningSpace { mode, project })
    }

    pub(super) fn exposure(
        &self,
        thread: &ThreadId,
        turn: &TurnId,
        references: &[ContextExposure],
        tools: &[&ash_protocol::ToolCallId],
    ) {
        let mut observations = self
            .observations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(work) = observations.get_mut(&(thread.clone(), turn.clone())) else {
            return;
        };
        work.tools.extend(tools.iter().map(|id| (*id).clone()));
        if references.is_empty() {
            return;
        }
        work.references = references
            .iter()
            .filter(|r| matches!(r.source.as_str(), "memories" | "knowledge"))
            .map(|r| LearningReference {
                source: r.source.clone(),
                reference: r.reference.clone(),
                revision: r.revision.clone(),
                loaded: r.loaded,
                cited: false,
            })
            .collect();
    }

    pub(super) async fn on_event(&self, update: &ThreadUpdateEnvelope, event: &ThreadEvent) {
        let turn = match event {
            ThreadEvent::TurnCompleted { turn_id, .. }
            | ThreadEvent::TurnFailed { turn_id, .. }
            | ThreadEvent::TurnInterrupted { turn_id, .. } => turn_id,
            _ => return,
        };
        let observed = self
            .observations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(update.thread_id.clone(), turn.clone()));
        let Some(mut work) = observed else { return };
        if work.session != update.session_id
            || !matches!(event, ThreadEvent::TurnCompleted { .. })
            || self.space(&update.session_id).await.as_ref() != Some(&work.space)
        {
            return;
        }
        let Ok((policy, revision)) = self.store.policy(&work.space).await else {
            return;
        };
        if revision != work.policy_revision || !self.observing(&work.space, &policy).await {
            return;
        }
        let Some(threads) = self.threads.upgrade() else {
            return;
        };
        let Ok(snapshot) = threads.read_thread(&update.thread_id).await else {
            return;
        };
        let Some(task) = snapshot
            .turns
            .iter()
            .find(|t| &t.turn_id == turn && t.status == TurnStatus::Completed)
        else {
            return;
        };
        if !snapshot.origin.is_root()
            || snapshot.session_id != update.session_id
            || snapshot.archived_at_unix_ms.is_some()
        {
            return;
        }
        let Some(query) = snapshot.items.iter().find_map(|item| match item {
            ThreadItem::UserMessage { turn_id, text, .. } if turn_id == turn => Some(text),
            _ => None,
        }) else {
            return;
        };
        let mut readers = BTreeMap::new();
        for item in snapshot.items.iter().filter(|item| item.turn_id() == turn) {
            match item {
                ThreadItem::ToolCall {
                    tool_call_id, name, ..
                } if work.tools.contains(tool_call_id)
                    && matches!(
                        name.as_str(),
                        "skills-read" | "memories-read" | "memories-search"
                    ) =>
                {
                    readers.insert(tool_call_id, name.as_str());
                }
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: false,
                    ..
                } => {
                    if let Some(name) = readers.get(tool_call_id) {
                        work.references.extend(read_references(name, text));
                    }
                }
                _ => {}
            }
        }
        let Some((_, answer)) = final_answer(&snapshot, turn) else {
            return;
        };
        for r in &mut work.references {
            r.cited |= r.loaded && answer.contains(&r.reference);
        }
        for load in &task.skill_loads {
            work.references.push(LearningReference {
                source: "skills".into(),
                reference: format!("{}:{}", load.skill.id.source, load.skill.id.name),
                revision: load.skill.content_digest.to_string(),
                loaded: true,
                cited: false,
            });
        }
        if let Err(error) = self
            .store
            .record(
                &work.space,
                CompletedWork {
                    session: &update.session_id,
                    thread: &update.thread_id,
                    turn,
                    previous: snapshot.turns.windows(2).find_map(|pair| {
                        (&pair[1].turn_id == turn
                            && pair[0].status == TurnStatus::Completed
                            && pair[0].model == pair[1].model)
                            .then_some(&pair[0].turn_id)
                    }),
                    sequence: update.durable_sequence,
                    policy_revision: work.policy_revision,
                    query,
                    references: work.references,
                },
            )
            .await
        {
            log::warn!("Could not enqueue completed work: {error}");
        }
    }
}

#[async_trait::async_trait]
impl ContextContributor for LearningRuntime {
    async fn collect(
        &self,
        request: &ContextSourceRequest<'_>,
        cancel: &CancellationToken,
    ) -> Result<Vec<ContextEvidence>, ExtensionError> {
        if cancel.is_cancelled() {
            return Ok(vec![]);
        }
        let Some(space) = self.space(request.session_id).await else {
            return Ok(vec![]);
        };
        let Ok((policy, policy_revision)) = self.store.policy(&space).await else {
            return Ok(vec![]);
        };
        if self.observing(&space, &policy).await {
            let mut observations = self
                .observations
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if observations.len() >= 512 {
                observations.pop_first();
            }
            observations.insert(
                (request.thread_id.clone(), request.turn_id.clone()),
                Observed {
                    session: request.session_id.clone(),
                    space: space.clone(),
                    policy_revision,
                    references: vec![],
                    tools: Default::default(),
                },
            );
        }
        if !policy.recall {
            return Ok(vec![]);
        }
        let mut evidence = Vec::new();
        for hit in self
            .store
            .recall(&space, request.query)
            .await
            .unwrap_or_default()
        {
            if cancel.is_cancelled() {
                return Ok(vec![]);
            }
            if hit.space != space && !self.active(&hit.space).await {
                continue;
            }
            evidence.push(ContextEvidence {
                source: "knowledge".into(),
                reference: format!("knowledge:{}", hit.summary.id),
                revision: hit.summary.revision.to_string(),
                body: format!("{}\n{}", hit.summary.title, hit.body),
            });
        }
        Ok(evidence)
    }
}

/// Use the same final visible message for feedback, citations and later synthesis.
fn final_answer<'a>(
    thread: &'a ash_core::ThreadSnapshot,
    turn: &TurnId,
) -> Option<(&'a str, &'a str)> {
    thread.items.iter().rev().find_map(|entry| match entry {
        ThreadItem::AgentMessage {
            turn_id,
            item_id,
            text,
            phase: None | Some(ash_protocol::MessagePhase::FinalAnswer),
            ..
        } if turn_id == turn && !text.trim().is_empty() => Some((item_id.as_str(), text.as_str())),
        _ => None,
    })
}

/// Only parse outputs of a matching successful built-in reader whose result made
/// it into a subsequent request. Never index arbitrary JSON pasted by the model.
fn read_references(tool: &str, text: &str) -> Vec<LearningReference> {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return vec![];
    };
    let mut references = Vec::new();
    match tool {
        "skills-read" if value["target"] == "instructions" => {
            if let (Some(source), Some(name), Some(digest)) = (
                value["source"].as_str(),
                value["name"].as_str(),
                value["skill_content_digest"].as_str(),
            ) {
                references.push(LearningReference {
                    source: "skills".into(),
                    reference: format!("{source}:{name}"),
                    revision: digest.to_owned(),
                    loaded: true,
                    cited: false,
                });
            }
        }
        "memories-read" | "memories-search" => {
            let hits = value["matches"]
                .as_array()
                .map_or(std::slice::from_ref(&value), |hits| hits.as_slice());
            for hit in hits {
                if let Ok(c) = serde_json::from_value::<memories::MemoryCitation>(
                    hit["memory"]["citation"].clone(),
                ) && let Ok(reference) = c.reference()
                {
                    references.push(LearningReference {
                        source: "memories".into(),
                        reference,
                        revision: c.revision.to_string(),
                        loaded: true,
                        cited: false,
                    });
                }
            }
        }
        _ => {}
    }
    references
}

#[cfg(test)]
#[path = "learning_tests.rs"]
mod tests;
