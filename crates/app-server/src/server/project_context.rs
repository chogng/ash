use ash_async_utils::CancellationToken;
use ash_extension_api::ContextContributor;
use ash_extension_api::ContextEvidence;
use ash_extension_api::ContextSourceRequest;
use ash_extension_api::ExtensionError;
use ash_projects::ProjectCoordinator;
use ash_projects::ProjectMaterial;
use std::sync::Arc;

/// Supplies user-authored project context for linked sessions in either mode.
/// Folder and file references never grant access to the underlying files.
pub(super) struct ProjectContext(pub(super) Arc<ProjectCoordinator>);

#[async_trait::async_trait]
impl ContextContributor for ProjectContext {
    async fn collect(
        &self,
        request: &ContextSourceRequest<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Vec<ContextEvidence>, ExtensionError> {
        cancellation
            .check()
            .map_err(|signal| ExtensionError::new(signal.reason().to_string()))?;
        let Some(project) = self
            .0
            .active_for_session(request.session_id)
            .await
            .map_err(|error| ExtensionError::new(error.to_string()))?
        else {
            return Ok(Vec::new());
        };
        let limit = 16 * 1024;
        let mut body = project.description.trim().to_owned();
        for material in &project.materials {
            if body.len() >= limit {
                break;
            }
            if let ProjectMaterial::Text { name, content, .. } = material {
                body.push_str(&format!("\n\n{name}\n{content}"));
            }
        }
        if body.is_empty() {
            return Ok(Vec::new());
        }
        body.truncate(body.floor_char_boundary(limit));
        Ok(vec![ContextEvidence {
            source: "projects".into(),
            reference: format!("project:{}", project.project_id),
            revision: project.revision.to_string(),
            body,
        }])
    }
}
