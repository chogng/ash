use super::git_turn_changes_runtime::publish_records;
use super::update_broker::UpdateBroker;
use ash_config::ConfigStore;
use ash_core::ThreadController;
use ash_file_access::DirId;
use ash_state::SqliteTurnChangeStore;
use core_api::ModelSelection;
use core_api::ModelService;
use git_turn_changes::MessageState;
use git_turn_changes::TurnChangeStore;
use std::sync::Arc;

pub(super) fn spawn_message_job(
    background: &crate::host_runtime::BackgroundHandle,
    store: Arc<SqliteTurnChangeStore>,
    threads: Arc<ThreadController>,
    model: Arc<dyn ModelService>,
    config: Arc<ConfigStore>,
    dir_id: DirId,
    updates: Arc<UpdateBroker>,
    change_set_id: git_turn_changes::ChangeSetId,
) {
    background.spawn(|source| async move {
        let token = source.token();
        if let Err(error) = generate_message(
            &store,
            &threads,
            model.as_ref(),
            &config,
            &dir_id,
            &updates,
            &change_set_id,
            &token,
        )
        .await
        {
            if let Err(state_error) =
                fail_pending_message(&store, &updates, &change_set_id, error.clone()).await
            {
                log::warn!("failed to record commit-message failure: {state_error}");
            }
            log::warn!("commit-message generation failed: {error}");
        }
    });
}

async fn fail_pending_message(
    store: &SqliteTurnChangeStore,
    updates: &UpdateBroker,
    change_set_id: &git_turn_changes::ChangeSetId,
    error: String,
) -> Result<(), String> {
    let mut record = store
        .load(change_set_id)
        .await
        .map_err(|store_error| store_error.to_string())?;
    if !matches!(
        record.message_state,
        MessageState::Queued | MessageState::Generating
    ) {
        return Ok(());
    }
    let expected = record.revision;
    record
        .fail_message_generation(error)
        .map_err(|state_error| state_error.to_string())?;
    store
        .compare_and_swap(expected, &record)
        .await
        .map_err(|store_error| store_error.to_string())?;
    publish_records(updates, &[record]);
    Ok(())
}

async fn generate_message(
    store: &SqliteTurnChangeStore,
    threads: &ThreadController,
    model: &dyn ModelService,
    config: &ConfigStore,
    dir_id: &DirId,
    updates: &UpdateBroker,
    change_set_id: &git_turn_changes::ChangeSetId,
    cancellation: &ash_async_utils::CancellationToken,
) -> Result<(), String> {
    let mut record = store
        .load(change_set_id)
        .await
        .map_err(|error| error.to_string())?;
    let snapshot = config
        .read_snapshot_async()
        .await
        .map_err(|error| error.0)?;
    let selected_model = selected_message_model(
        threads,
        &snapshot.values,
        &record.thread_id,
        &record.turn_id,
    )
    .await?;
    snapshot
        .values
        .commit_messages
        .authorized_model(dir_id, Some(&selected_model), &snapshot.values.providers)
        .ok_or_else(|| "commit-message model is not authorized for this Directory".to_string())?;
    if record.message_state == MessageState::Queued {
        let expected = record.revision;
        record
            .begin_message_generation()
            .map_err(|error| error.to_string())?;
        store
            .compare_and_swap(expected, &record)
            .await
            .map_err(|error| error.to_string())?;
        publish_records(updates, &[record.clone()]);
    } else if record.message_state != MessageState::Generating {
        return Ok(());
    }

    let outcome = async {
        let updates = threads
            .thread_updates_after(&record.thread_id, 0)
            .await
            .map_err(|error| error.to_string())?;
        let request = record
            .commit_message_request(updates, &snapshot.values.commit_message_instructions)
            .await
            .map_err(|error| error.to_string())?;
        let response = model
            .execute_async(
                ModelSelection::Session(&selected_model),
                &request,
                cancellation,
                None,
            )
            .await
            .map_err(|error| error.to_string())?;
        let message = response.text().trim().to_string();
        if message.is_empty() {
            return Err("commit-message model returned no text".into());
        }
        Ok(message)
    };
    // Keep the durable pending state for recovery if the directory closes during inference.
    let outcome = tokio::select! {
        biased;
        _ = cancellation.cancelled() => return Ok(()),
        outcome = outcome => outcome,
    };

    let mut latest = store
        .load(change_set_id)
        .await
        .map_err(|error| error.to_string())?;
    let expected = latest.revision;
    match outcome {
        Ok(message) => latest
            .finish_message_generation(message)
            .map_err(|error| error.to_string())?,
        Err(error) => latest
            .fail_message_generation(error)
            .map_err(|error| error.to_string())?,
    }
    store
        .compare_and_swap(expected, &latest)
        .await
        .map_err(|error| error.to_string())?;
    publish_records(updates, &[latest]);
    Ok(())
}

/// Inheritance is tied to the originating Turn, never the current Thread selection or user default.
pub(super) async fn selected_message_model(
    threads: &ThreadController,
    config: &ash_config::ResolvedConfig,
    thread_id: &ash_protocol::ThreadId,
    turn_id: &ash_protocol::TurnId,
) -> Result<ash_protocol::ModelRef, String> {
    if let Some(model) = &config.commit_message_model {
        return Ok(model.clone());
    }
    threads
        .read_thread(thread_id)
        .await
        .map_err(|error| error.to_string())?
        .turns
        .iter()
        .find(|turn| &turn.turn_id == turn_id)
        .and_then(|turn| turn.model.clone())
        .ok_or_else(|| {
            "originating Turn has no model to inherit; select a commit-message model".into()
        })
}

#[cfg(test)]
#[path = "git_turn_changes_message_tests.rs"]
mod tests;
