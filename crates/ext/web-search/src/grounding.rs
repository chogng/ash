//! Single-use delivery to the requesting thread. Provider HTML and grounded answers
//! never enter the transcript, generic extension item list, model context or traces.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ash_extension_api::{ExtensionError, ExtensionScope, ExtensionState};
use ash_protocol::{SessionId, ThreadId, ToolCallId, TurnId};
use ash_web_search::GroundedAnswer;
use tokio::time::Instant;

const MAX_PENDING: usize = 4;
const DELIVERY_TIMEOUT: Duration = Duration::from_secs(90);

type Key = (TurnId, ToolCallId);

#[derive(Default)]
struct PendingAnswers(Mutex<HashMap<Key, (Instant, GroundedAnswer)>>);

fn unavailable() -> ExtensionError {
    ExtensionError::new("Web Search display is unavailable")
}

pub(crate) fn deliver(
    state: &ExtensionState,
    session: &SessionId,
    thread: &ThreadId,
    turn: &TurnId,
    call: &ToolCallId,
    answer: GroundedAnswer,
) -> Result<(), ExtensionError> {
    let pending = state
        .get_or_insert::<PendingAnswers>(ExtensionScope::Thread(session.clone(), thread.clone()))?;
    let key = (turn.clone(), call.clone());
    let deadline = Instant::now() + DELIVERY_TIMEOUT;
    {
        let mut answers = pending.0.lock().map_err(|_| unavailable())?;
        if answers.len() >= MAX_PENDING || answers.contains_key(&key) {
            return Err(unavailable());
        }
        answers.insert(key.clone(), (deadline, answer));
    }
    // Never retain the thread or payload in the expiry task. Closing the thread or
    // claiming the result immediately drops the only backend copy.
    let weak = Arc::downgrade(&pending);
    tokio::spawn(async move {
        tokio::time::sleep_until(deadline).await;
        if let Some(pending) = weak.upgrade()
            && let Ok(mut answers) = pending.0.lock()
            && answers
                .get(&key)
                .is_some_and(|(expires, _)| *expires == deadline)
        {
            answers.remove(&key);
        }
    });
    Ok(())
}

pub fn take_grounded_answer(
    state: &ExtensionState,
    session: &SessionId,
    thread: &ThreadId,
    turn: &TurnId,
    call: &ToolCallId,
) -> Result<Option<GroundedAnswer>, ExtensionError> {
    let scope = ExtensionScope::Thread(session.clone(), thread.clone());
    let Some(pending) = state.get::<PendingAnswers>(&scope)? else {
        return Ok(None);
    };
    let mut answers = pending.0.lock().map_err(|_| unavailable())?;
    Ok(answers
        .remove(&(turn.clone(), call.clone()))
        .and_then(|(deadline, answer)| (Instant::now() < deadline).then_some(answer)))
}
