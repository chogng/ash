use super::AppServer;
use super::session_execution_router::SessionExecutionRouter;
use crate::dir_grants::DirGrants;
use ash_file_access::Permission;
use ash_projects::ProjectCoordinator;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_teams::TeamCoordinator;
use memories::MemoryError;
use memories::MemoryScope;
use memories_extension::MemoryScopeProvider;
use std::sync::Arc;

/// Adapts task identity and current directory authority to the Memory domain.
pub(super) struct MemoryScopes {
    learning: std::sync::Weak<super::learning::LearningRuntime>,
    context_router: SessionExecutionRouter,
    config: Option<Arc<ash_config::ConfigStore>>,
    projects: Option<Arc<ProjectCoordinator>>,
    teams: Option<Arc<TeamCoordinator>>,
    dirs: Arc<DirGrants>,
}

impl AppServer {
    pub(super) async fn validate_memory_origin(
        &self,
        origin: &memories::MemoryTurnSource,
        scope: &MemoryScope,
    ) -> Result<(), super::RpcError> {
        use ash_app_server_protocol::protocol::error::AppServerErrorName;
        use ash_protocol::ThreadItem;

        let invalid = || super::RpcError::new(-32602, AppServerErrorName::InvalidParams);
        let (project_id, access) = match scope {
            MemoryScope::Project { project_id } => (project_id, SessionAccess::Workspace),
            MemoryScope::ChatProject { project_id } => (project_id, SessionAccess::Profile),
            _ => return Err(invalid()),
        };
        let project = self
            .projects
            .as_ref()
            .ok_or_else(invalid)?
            .read(project_id)
            .map_err(|_| invalid())?;
        if !project.is_active()
            || !project.session_ids.contains(&origin.session_id)
            || self
                .threads
                .read_session_catalog(&origin.session_id)
                .await
                .map_err(|_| invalid())?
                .is_none_or(|session| session.access != access)
        {
            return Err(invalid());
        }
        let thread = self
            .threads
            .read_thread(&origin.thread_id)
            .await
            .map_err(|_| invalid())?;
        if thread.session_id != origin.session_id
            || !thread.items.iter().any(|item| {
                matches!(item, ThreadItem::UserMessage { item_id, turn_id, .. }
                if *item_id == origin.item_id && *turn_id == origin.turn_id)
            })
        {
            return Err(invalid());
        }
        Ok(())
    }

    pub(super) async fn memory_scope_labels(
        &self,
        thread_id: Option<&ThreadId>,
    ) -> Result<Vec<(MemoryScope, String)>, String> {
        let Some(thread_id) = thread_id else {
            return Ok(vec![(MemoryScope::Profile, "Personal memories".into())]);
        };
        let thread = self
            .threads
            .read_thread(thread_id)
            .await
            .map_err(|error| error.to_string())?;
        let access = self
            .threads
            .read_session_catalog(&thread.session_id)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("Session unavailable")?
            .access;
        let dirs = self
            .environment_runtime
            .read()
            .map_err(|_| "Environment lock poisoned")?
            .dir_grants
            .clone();
        let scopes = MemoryScopes {
            learning: self.learning.get().map(Arc::downgrade).unwrap_or_default(),
            context_router: SessionExecutionRouter::new(&self.threads),
            config: self.config.clone(),
            projects: self.projects.clone(),
            teams: self.teams.clone(),
            dirs: dirs.clone(),
        }
        .available_scopes(access, &thread.session_id, thread_id)
        .await
        .map_err(|error| error.to_string())?;
        let mut directory_labels = std::collections::BTreeMap::new();
        if let Some(scope) = dirs
            .thread_scope(thread_id, Permission::ReadFiles)
            .map_err(|error| error.to_string())?
        {
            let dir = scope.primary().dir();
            directory_labels.insert(dir.id(), dir.requested_path().display().to_string());
        }
        for entry in dirs.list(&thread.session_id) {
            directory_labels.insert(
                entry.dir().id(),
                entry.dir().requested_path().display().to_string(),
            );
        }
        let mut labels = Vec::new();
        for scope in scopes
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>()
        {
            let label = match &scope {
                MemoryScope::Profile => "Personal memories".into(),
                MemoryScope::Project { project_id } | MemoryScope::ChatProject { project_id } => {
                    format!(
                        "Project: {}",
                        self.projects
                            .as_ref()
                            .ok_or("Projects unavailable")?
                            .read(project_id)
                            .map_err(|error| error.to_string())?
                            .name
                    )
                }
                MemoryScope::Team { team_id } => format!(
                    "Team: {}",
                    self.teams
                        .as_ref()
                        .ok_or("Teams unavailable")?
                        .read(team_id)
                        .await
                        .map_err(|error| error.to_string())?
                        .name
                ),
                MemoryScope::Dir { dir_id } => format!(
                    "Directory: {}",
                    directory_labels
                        .get(dir_id)
                        .ok_or("Directory authorization changed; refresh memory scopes")?
                ),
            };
            labels.push((scope, label));
        }
        Ok(labels)
    }

    pub(super) fn memory_scopes(&mut self) -> Arc<MemoryScopes> {
        Arc::new(MemoryScopes {
            learning: self.learning.get().map(Arc::downgrade).unwrap_or_default(),
            context_router: SessionExecutionRouter::new(&self.threads),
            config: self.config.clone(),
            projects: self.projects.clone(),
            teams: self.teams.clone(),
            dirs: Arc::clone(&self.environment_runtime_mut().dir_grants),
        })
    }

    pub(super) fn with_context_extensions(mut self) -> Result<Self, String> {
        if self.memories.is_none() && self.projects.is_none() {
            return Ok(self);
        }
        let mut builder =
            ash_extension_api::ExtensionRegistryBuilder::from_registry(&self.agent_extensions);
        if let Some(projects) = &self.projects {
            if projects.workflows().is_some() {
                builder.context_contributor(
                    "workflows",
                    Arc::new(super::workflow_context::WorkflowContext {
                        projects: projects.clone(),
                        threads: Arc::downgrade(&self.threads),
                        symphony: self.symphony.clone(),
                    }),
                );
            }
            builder.context_contributor(
                "projects",
                Arc::new(super::project_context::ProjectContext(projects.clone())),
            );
        }
        if let Some(memories) = self.memories.clone() {
            let scopes = self.memory_scopes();
            memories_extension::install(&mut builder, memories, scopes, self.updates.clone());
        }
        self.with_agent_extensions(builder)
    }
}

#[async_trait::async_trait]
impl MemoryScopeProvider for MemoryScopes {
    async fn rank_context(
        &self,
        request: &ash_extension_api::ContextSourceRequest<'_>,
        items: &mut [ash_extension_api::ContextEvidence],
    ) {
        if items.len() < 2 {
            return;
        }
        let Some(learning) = self.learning.upgrade() else {
            return;
        };
        let Some(space) = learning.space(request.session_id).await else {
            return;
        };
        let refs = items
            .iter()
            .map(|item| ash_learning::LearningReference {
                source: item.source.clone(),
                reference: item.reference.clone(),
                revision: item.revision.clone(),
                loaded: false,
                cited: false,
            })
            .collect::<Vec<_>>();
        let Ok(scores) = learning
            .store
            .adjustments(&space, request.query, &refs)
            .await
        else {
            return;
        };
        if scores.iter().all(|s| *s == 0) {
            return;
        }
        let ranks = refs
            .iter()
            .zip(scores)
            .enumerate()
            .map(|(index, (item, score))| (item.reference.as_str(), index as i32 - score))
            .collect::<std::collections::BTreeMap<_, _>>();
        items.sort_by_key(|item| {
            ranks
                .get(item.reference.as_str())
                .copied()
                .unwrap_or_default()
        });
    }

    async fn scopes(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
    ) -> Result<Vec<MemoryScope>, MemoryError> {
        let access = self.route(session_id).await?.access();
        if !self.memory_enabled(access)? {
            return Ok(Vec::new());
        }
        self.model_scopes(access, session_id, thread_id).await
    }

    async fn automatic_scopes(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
    ) -> Result<Vec<MemoryScope>, MemoryError> {
        let route = self.route(session_id).await?;
        if !self.memory_enabled(route.access())? {
            return Ok(Vec::new());
        }
        if route.access() == SessionAccess::Profile || route.allows_workspace() {
            self.model_scopes(route.access(), session_id, thread_id)
                .await
        } else {
            Ok(vec![MemoryScope::Profile])
        }
    }
}

impl MemoryScopes {
    async fn route(
        &self,
        session_id: &SessionId,
    ) -> Result<super::session_execution_router::SessionExecutionRoute, MemoryError> {
        self.context_router
            .resolve(session_id)
            .await
            .map_err(|error| MemoryError::Storage(error.to_string()))
    }

    pub(super) fn memory_enabled(&self, access: SessionAccess) -> Result<bool, MemoryError> {
        let feature = match access {
            SessionAccess::Profile => features::Feature::ChatMemories,
            SessionAccess::Workspace => features::Feature::Memories,
        };
        self.config
            .as_ref()
            .map(|config| {
                config
                    .read_snapshot()
                    .map(|snapshot| feature.enabled(&snapshot.values.features))
            })
            .transpose()
            .map(|enabled| enabled.unwrap_or_else(|| feature.default_enabled()))
            .map_err(|error| MemoryError::Storage(error.to_string()))
    }

    // Preserve the consent and citation namespace of existing records. Only linked
    // project memories can cross modes, and both model memory switches must be on.
    async fn model_scopes(
        &self,
        access: SessionAccess,
        session_id: &SessionId,
        thread_id: &ThreadId,
    ) -> Result<Vec<MemoryScope>, MemoryError> {
        let mut scopes = self.available_scopes(access, session_id, thread_id).await?;
        let other = match access {
            SessionAccess::Profile => SessionAccess::Workspace,
            SessionAccess::Workspace => SessionAccess::Profile,
        };
        if self.memory_enabled(other)? {
            for index in 0..scopes.len() {
                let shared = match &scopes[index] {
                    MemoryScope::Project { project_id } => MemoryScope::ChatProject {
                        project_id: project_id.clone(),
                    },
                    MemoryScope::ChatProject { project_id } => MemoryScope::Project {
                        project_id: project_id.clone(),
                    },
                    MemoryScope::Profile | MemoryScope::Dir { .. } | MemoryScope::Team { .. } => {
                        continue;
                    }
                };
                scopes.push(shared);
            }
        }
        Ok(scopes)
    }

    async fn available_scopes(
        &self,
        access: SessionAccess,
        session_id: &SessionId,
        thread_id: &ThreadId,
    ) -> Result<Vec<MemoryScope>, MemoryError> {
        let mut scopes = Vec::new();
        if access == SessionAccess::Workspace {
            scopes.push(MemoryScope::Profile);
        }
        if let Some(projects) = &self.projects
            && let Some(project) = projects
                .active_for_session(session_id)
                .await
                .map_err(|error| MemoryError::Storage(error.to_string()))?
        {
            match access {
                SessionAccess::Profile => scopes.push(MemoryScope::ChatProject {
                    project_id: project.project_id,
                }),
                SessionAccess::Workspace => scopes.push(MemoryScope::Project {
                    project_id: project.project_id,
                }),
            }
        }
        if access == SessionAccess::Profile {
            return Ok(scopes);
        }
        if let Some(teams) = &self.teams {
            if let Some(team_id) = teams
                .team_for_thread(session_id, thread_id)
                .await
                .map_err(|error| MemoryError::Storage(error.to_string()))?
            {
                scopes.push(MemoryScope::Team { team_id });
            }
        }
        if let Some(dir_id) = self.dirs.thread_dir_id(thread_id) {
            scopes.push(MemoryScope::Dir { dir_id });
        }
        for entry in self.dirs.list(session_id) {
            if entry.permissions().allows(Permission::ReadFiles) {
                scopes.push(MemoryScope::Dir {
                    dir_id: entry.dir().id(),
                });
            }
        }
        Ok(scopes)
    }
}

impl memories_extension::MemoryEventSink for super::update_broker::UpdateBroker {
    fn changed(&self, scope: &MemoryScope, catalog_revision: u64) {
        self.publish_memory_changed(ash_app_server_protocol::protocol::memory::MemoryChanged {
            scope: scope.clone(),
            catalog_revision,
        });
    }
}

#[cfg(test)]
#[path = "memories_context_tests.rs"]
mod tests;
