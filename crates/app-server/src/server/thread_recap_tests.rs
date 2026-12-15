use crate::model_catalog::automatic_short_text_model;
use crate::model_catalog::short_text_reasoning_effort;
use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
use ash_protocol::ModelId;
use ash_protocol::ModelInfo;
use ash_protocol::ModelRef;
use ash_protocol::ProviderId;
use ash_protocol::ReasoningEffort;

fn entry(provider: &str, name: &str) -> ModelCatalogEntry {
    let model = ModelRef::new(
        ProviderId::new(provider).unwrap(),
        ModelId::new(name).unwrap(),
    );
    let info = ModelInfo::new(model.model.clone(), name);
    ModelCatalogEntry::from_info(model, &info)
}

#[test]
fn recap_effort_uses_the_explicit_choice_or_a_supported_low_cost_level() {
    let mut model = entry("openai", "gpt-6-luna");
    model.supported_reasoning_efforts = [ReasoningEffort::Low, ReasoningEffort::High]
        .into_iter()
        .map(Into::into)
        .collect();

    assert_eq!(
        short_text_reasoning_effort(Some(&model), Some(ReasoningEffort::High)),
        Some(ReasoningEffort::High)
    );
    assert_eq!(
        short_text_reasoning_effort(Some(&model), None),
        Some(ReasoningEffort::Low)
    );
    assert_eq!(
        short_text_reasoning_effort(Some(&model), Some(ReasoningEffort::Max)),
        Some(ReasoningEffort::Low)
    );
}

#[test]
fn explicit_short_text_selection_survives_an_empty_catalog() {
    use crate::model_catalog::ModelCatalog;
    use crate::model_catalog::UnavailableModelCatalog;

    let conversation = entry("openai", "gpt-6.1-sol").model;
    let selected = ash_config::TaskModelSelection {
        model: entry("custom", "manual").model,
        reasoning_effort: Some(ReasoningEffort::High),
    };
    assert_eq!(
        UnavailableModelCatalog.short_text_selection(&conversation, Some(&selected)),
        Some(selected)
    );
    assert_eq!(
        UnavailableModelCatalog.short_text_selection(&conversation, None),
        None
    );
}

#[test]
fn automatic_short_text_prefers_luna_and_stays_on_the_conversation_provider() {
    let claude = entry("anthropic", "claude-haiku-4-5-20251001");
    let previous_luna = entry("openai", "gpt-5.6-luna");
    let luna = entry("openai", "gpt-6-luna");
    let sol = entry("openai", "gpt-6.1-sol");
    let entries = [
        claude.clone(),
        previous_luna.clone(),
        luna.clone(),
        sol.clone(),
    ];
    assert_eq!(
        automatic_short_text_model(&entries, &sol.model, |_| true),
        Some(&luna)
    );
    assert_eq!(
        automatic_short_text_model(&entries, &sol.model, |model| model != &luna.model),
        Some(&previous_luna)
    );
    assert_eq!(
        automatic_short_text_model(&entries, &claude.model, |_| true),
        Some(&claude)
    );
    assert_eq!(
        automatic_short_text_model(&entries, &sol.model, |model| model == &sol.model
            || model == &claude.model),
        None
    );
}

#[test]
fn automatic_short_text_skips_unavailable_and_retiring_models() {
    let mut latest = entry("google", "gemini-3.8-flash");
    let mut previous = entry("google", "gemini-3.7-flash");
    let conversation = latest.model.clone();
    latest.discovered = Some(false);
    previous.retirement = Some(ash_protocol::ModelRetirement {
        shutdown_date: None,
    });
    assert!(automatic_short_text_model(&[latest, previous], &conversation, |_| true).is_none());
}

#[test]
fn shared_recap_presence_waits_for_every_view_and_restarts_after_a_turn() {
    use super::RecapPresence;
    use super::RecapTurnChange;
    use ash_protocol::ThreadId;
    use std::sync::{Arc, Weak};

    let presence = Arc::new(RecapPresence::default());
    let thread = ThreadId::new("conversation").unwrap();
    let report = |connection, surface: &str, focused| {
        presence.set(
            Weak::new(),
            thread.clone(),
            connection,
            surface.into(),
            focused,
        );
    };
    let job = || presence.watches.lock().unwrap()[&thread].job.clone();

    report(1, "ide", Some(true));
    report(2, "agents", Some(true));
    report(1, "ide", Some(false));
    assert!(job().is_none());
    presence.close_connection(2);
    let first = job().unwrap();
    report(1, "ide", Some(false));
    assert_eq!(job().unwrap().id(), first.id());
    presence.turn_changed(&thread, 4, RecapTurnChange::Started);
    assert!(first.token().is_cancelled());
    assert!(job().is_none());
    presence.turn_changed(&thread, 6, RecapTurnChange::Finished);
    presence.turn_changed(&thread, 4, RecapTurnChange::Started);
    let after_turn = job().unwrap();
    report(3, "agents", Some(true));
    assert!(after_turn.token().is_cancelled());
    assert!(job().is_none());
    report(3, "agents", None);
    assert!(job().is_some());
    presence.turn_changed(&thread, 8, RecapTurnChange::Started);
}
