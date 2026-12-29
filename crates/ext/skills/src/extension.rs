use crate::SkillRuntime;
use crate::catalog_prompt::catalog_prompt;
use crate::tool::SkillToolContributor;
use ash_extension_api::ExtensionError;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::PromptFragment;
use ash_extension_api::PromptFragmentLayer;
use ash_extension_api::PromptFragmentRetention;
use ash_extension_api::PromptFragmentSource;
use ash_extension_api::SKILL_TURN_INPUT_CONTRIBUTOR;
use ash_extension_api::SkillActivationContext;
use ash_extension_api::SkillActivationContributor;
use ash_extension_api::TurnInputContext;
use ash_extension_api::TurnInputContributor;
use ash_protocol::FrozenSkillActivation;
use ash_protocol::SkillActivationReason;
use ash_protocol::UserInput;
use std::sync::Arc;

/// Installs one Skill runtime into the generic agent extension registry.
pub fn install(builder: &mut ExtensionRegistryBuilder, runtime: Arc<SkillRuntime>) {
    builder.skill_activation_contributor(runtime.clone());
    builder.read_only_tool_contributor(
        "skills",
        Arc::new(SkillToolContributor::new(runtime.clone())),
    );
    builder.turn_input_contributor(SKILL_TURN_INPUT_CONTRIBUTOR, runtime);
}

#[async_trait::async_trait]
impl SkillActivationContributor for SkillRuntime {
    async fn contribute(
        &self,
        input: SkillActivationContext<'_>,
    ) -> Result<Vec<FrozenSkillActivation>, ExtensionError> {
        let mut activations = Vec::new();
        for item in input.user_input() {
            let UserInput::Skill { skill: selected } = item else {
                continue;
            };
            let activated = match input.session_id() {
                Some(session_id) if ash_skills::ManagedSkill::matches(&selected.id) => {
                    self.activate_managed(session_id, selected, SkillActivationReason::Explicit)
                        .await
                }
                Some(session_id) => self.activate_explicit_for_session(session_id, selected),
                None => self.activate_explicit(selected),
            }
            .map_err(ExtensionError::new)?;
            activations.push(activated.activation().clone());
        }
        let excluded = activations
            .iter()
            .map(|activation| activation.id.clone())
            .collect::<Vec<_>>();
        let automatic = match input.session_id() {
            None => self.select_automatic(input.user_input(), &excluded),
            Some(session_id) => {
                self.select_automatic_for_session(session_id, input.user_input(), &excluded)
                    .await
            }
        };
        if let Some(selected) = automatic.map_err(ExtensionError::new)? {
            activations.push(selected.activation().clone());
        }
        Ok(activations)
    }
}

impl TurnInputContributor for SkillRuntime {
    fn contribute<'a>(
        &'a self,
        input: TurnInputContext<'a>,
    ) -> ash_extension_api::TurnInputFuture<'a> {
        Box::pin(async move {
            let snapshot = match input.session_id() {
                None => self.list(crate::SkillCatalogReload::Cached),
                Some(session_id) => self.list_context_for_session(session_id).await,
            }
            .map_err(ExtensionError::new)?;
            let mut fragments = catalog_prompt(snapshot.as_ref())
                .into_iter()
                .collect::<Vec<_>>();
            for frozen in input.activated_skills() {
                let activated = match input.session_id() {
                    Some(session_id) if ash_skills::ManagedSkill::matches(&frozen.id) => {
                        self.activate_managed(
                            session_id,
                            &ash_protocol::SkillRef::pinned(
                                frozen.id.clone(),
                                frozen.content_digest.clone(),
                            ),
                            frozen.reason,
                        )
                        .await
                    }
                    Some(session_id) => self.load_frozen_for_session(session_id, frozen),
                    None => self.load_frozen(frozen),
                }
                .map_err(ExtensionError::new)?;
                let identity = format!("{}:{}", frozen.id.source, frozen.id.name);
                fragments.push(PromptFragment::new(
                    PromptFragmentSource::new(
                        "skill",
                        identity,
                        frozen.content_digest.as_str(),
                    ),
                    PromptFragmentLayer::Skill,
                    match frozen.reason {
                        SkillActivationReason::Explicit => PromptFragmentRetention::Required,
                        SkillActivationReason::Automatic => PromptFragmentRetention::BestEffort,
                    },
                    format!(
                        "<skill-instructions source=\"{}\" name=\"{}\" revision=\"{}\">\n{}\n</skill-instructions>",
                        escape_attribute(frozen.id.source.as_str()),
                        escape_attribute(frozen.id.name.as_str()),
                        escape_attribute(frozen.content_digest.as_str()),
                        activated.body().trim(),
                    ),
                ));
            }
            Ok(fragments)
        })
    }
}

fn escape_attribute(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
