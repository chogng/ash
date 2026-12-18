use serde_json::Map;
use serde_json::Value;

fn strip_instructions(instructions: &mut Value) -> bool {
    let Some(fields) = instructions.as_object_mut() else {
        return false;
    };
    let mut changed = fields.remove("modeInstructions").is_some();
    if let Some(messages) = fields
        .get_mut("modelGuidance")
        .and_then(|guidance| guidance.get_mut("messages"))
        .and_then(Value::as_object_mut)
    {
        let agent_modes = messages.remove("agentModes");
        let collaboration_modes = messages.remove("collaborationModes");
        if agent_modes.is_some() || collaboration_modes.is_some() {
            messages
                .entry("taskCommands")
                .or_insert_with(|| Value::Object(Map::new()));
            changed = true;
        }
    }
    changed
}

pub(super) fn discard_retired_turn_fields(turn: &mut Value) -> bool {
    let Some(fields) = turn.as_object_mut() else {
        return false;
    };
    let mode_removed = fields.remove("mode").is_some();
    let instructions_changed = fields
        .get_mut("instructions")
        .is_some_and(strip_instructions);
    mode_removed || instructions_changed
}

pub(super) fn start_command(receipt: &mut Value) -> Option<&mut Value> {
    receipt
        .get_mut("command")
        .filter(|command| command.get("type").and_then(Value::as_str) == Some("startTurn"))
}

pub(super) fn used_retired_execution(turn: &Value) -> bool {
    turn.get("mode")
        .is_some_and(|mode| mode.as_str() != Some("agent"))
        && turn
            .pointer("/instructions/taskCommand")
            .is_none_or(Value::is_null)
}

pub(super) fn strip_event(event: &mut Value) -> bool {
    match event.get("type").and_then(Value::as_str) {
        Some("turnAccepted") => discard_retired_turn_fields(event),
        Some("historyImported" | "forkHistoryImported") => {
            let mut changed = false;
            if let Some(turns) = event.get_mut("turns").and_then(Value::as_array_mut) {
                for turn in turns {
                    changed |= discard_retired_turn_fields(turn);
                }
            }
            changed
        }
        Some("forkTurnImported") => event
            .get_mut("turn")
            .is_some_and(discard_retired_turn_fields),
        Some("threadCreated") => event
            .get_mut("agent")
            .is_some_and(discard_retired_agent_fields),
        Some("agentContextSeedCommitted" | "delegationRequested") => event
            .get_mut("seed")
            .is_some_and(discard_retired_agent_fields),
        _ => false,
    }
}

fn discard_retired_agent_fields(agent: &mut Value) -> bool {
    agent
        .get_mut("baseInstructions")
        .is_some_and(strip_instructions)
}

pub(super) fn project_session_access(event: &mut Value, version: u32) -> Result<(), &'static str> {
    let fields = event.as_object_mut().ok_or("Invalid Thread creation")?;
    if version < 21
        && let Some(target) = fields.remove("workspace")
        && fields.insert("executionTarget".into(), target).is_some()
    {
        return Err("Thread creation has two execution targets");
    }
    if fields.contains_key("access") {
        // Leave conflicting fields for the strict protocol decoder to reject.
        return Ok(());
    }
    let kind = fields.remove("kind").or_else(|| {
        if version < 33 {
            fields.remove("surface")
        } else {
            None
        }
    });
    let access = match kind {
        Some(Value::String(kind)) if kind == "chat" => "profile",
        Some(Value::String(kind)) if kind == "code" => "workspace",
        // Before v33 an omitted classification meant Code.
        None if version < 33 => "workspace",
        _ => return Err("Invalid legacy Session kind"),
    };
    fields.insert("access".into(), access.into());
    Ok(())
}
