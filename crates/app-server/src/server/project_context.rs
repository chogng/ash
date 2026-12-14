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

impl ContextContributor for ProjectContext {
    fn collect(
        &self,
        request: &ContextSourceRequest<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Vec<ContextEvidence>, ExtensionError> {
        let mut evidence = Vec::new();
        let mut remaining = 16 * 1024;
        let projects = self
            .0
            .list()
            .map_err(|error| ExtensionError::new(error.to_string()))?;
        for project in projects {
            cancellation
                .check()
                .map_err(|signal| ExtensionError::new(signal.reason().to_string()))?;
            if !project.is_active() || !project.session_ids.contains(request.session_id) {
                continue;
            }
            let mut body = project.description.trim().to_owned();
            for material in &project.materials {
                if body.len() >= remaining {
                    break;
                }
                if let ProjectMaterial::Text { name, content, .. } = material {
                    body.push_str(&format!("\n\n{name}\n{content}"));
                }
            }
            if body.is_empty() {
                continue;
            }
            body.truncate(body.floor_char_boundary(remaining));
            remaining -= body.len();
            evidence.push(ContextEvidence {
                source: "projects".into(),
                reference: format!("project:{}", project.project_id),
                revision: project.revision.to_string(),
                body,
            });
            if remaining < 4 {
                break;
            }
        }
        Ok(evidence)
    }
}
