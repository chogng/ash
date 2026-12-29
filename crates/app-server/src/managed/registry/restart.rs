//! One-shot handoff between two generations of the same managed profile.
use super::ProfileAppServerRegistry;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use serde::Deserialize;
use serde::Serialize;
use std::io;
use std::path::Path;

const HANDOFF: &str = "managed-restart.json";

#[derive(Deserialize, Serialize)]
struct Handoff {
    instance: String,
    turns: Vec<PendingTurn>,
}

#[derive(Deserialize, Serialize)]
struct PendingTurn {
    thread: ThreadId,
    turn: TurnId,
    sequence: u64,
}

impl ProfileAppServerRegistry {
    pub(in crate::managed) fn turns_need_host(&self) -> bool {
        self.profile_runtime.threads.has_live_turns()
    }

    pub(in crate::managed) async fn save_restart(&self, instance: &str) {
        let threads = &self.profile_runtime.threads;
        let mut turns = Vec::new();
        for (thread, turn) in threads.executing_turns() {
            let Ok(snapshot) = threads.read_thread(&thread).await else {
                continue;
            };
            if snapshot
                .restart_candidate()
                .is_some_and(|active| active.turn_id == turn)
            {
                turns.push(PendingTurn {
                    thread,
                    turn,
                    sequence: snapshot.sequence,
                });
            }
        }
        if !turns.is_empty() {
            let data = Handoff {
                instance: instance.to_owned(),
                turns,
            };
            let path = self.host.profile_root().join(HANDOFF);
            if let Err(error) = serde_json::to_vec(&data)
                .map_err(io::Error::other)
                .and_then(|bytes| ash_utils_path::write_atomically(&path, &bytes))
            {
                log::warn!("Cannot save managed restart: {error}");
            }
        }
    }

    pub(in crate::managed) async fn restore_restart(&self, previous: Option<&str>) {
        let path = self.host.profile_root().join(HANDOFF);
        let turns = match take_handoff(&path, previous) {
            Ok(turns) => turns,
            Err(error) => {
                log::warn!("Cannot read managed restart: {error}");
                return;
            }
        };
        for pending in turns {
            if let Err(error) = self.restore_turn(&pending).await {
                log::warn!(
                    "Cannot continue Turn {} after restart: {error}",
                    pending.turn
                );
            }
        }
    }

    async fn restore_turn(&self, pending: &PendingTurn) -> Result<(), String> {
        let PendingTurn {
            thread,
            turn,
            sequence,
        } = pending;
        let snapshot = self
            .profile_runtime
            .threads
            .read_thread(thread)
            .await
            .map_err(|error| error.to_string())?;
        if snapshot.interrupted_restart_turn(turn, *sequence).is_none() {
            return Ok(());
        }
        // As on ordinary Turn admission, open the project host. It resolves the
        // Thread's managed worktree separately, using its own directory grants.
        let root = match &snapshot.execution_target {
            Some(SessionExecutionTarget::Local { root }) => Some(root.as_path()),
            None => None,
            _ => return Ok(()),
        };
        let cancellation = ash_async_utils::CancellationSource::new();
        let server = self
            .open_session_host(root, &cancellation.token())
            .await
            .map_err(|error| error.to_string())?;
        server
            .continue_after_restart(thread, turn, *sequence)
            .await
            .map_err(|error| error.to_string())
    }
}

// The endpoint lease excludes a second consumer. Remove before dispatch, even on
// a cold start, a mismatched generation, or an incompatible snapshot.
fn take_handoff(path: &Path, previous: Option<&str>) -> io::Result<Vec<PendingTurn>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    std::fs::remove_file(path)?;
    let Some(previous) = previous else {
        return Ok(Vec::new());
    };
    let data: Handoff = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
    Ok(if previous == data.instance {
        data.turns
    } else {
        Vec::new()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_immediate_successor_can_take_a_handoff_once() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(HANDOFF);
        let handoff = Handoff {
            instance: "old".into(),
            turns: vec![PendingTurn {
                thread: ThreadId::new("thread").unwrap(),
                turn: TurnId::new("turn").unwrap(),
                sequence: 9,
            }],
        };
        for (generation, expected) in [(None, 0), (Some("stale"), 0), (Some("old"), 1)] {
            std::fs::write(&path, serde_json::to_vec(&handoff).unwrap()).unwrap();
            assert_eq!(take_handoff(&path, generation).unwrap().len(), expected);
            assert!(take_handoff(&path, Some("old")).unwrap().is_empty());
        }
        std::fs::write(&path, b"{").unwrap();
        assert!(take_handoff(&path, Some("old")).is_err());
        assert!(!path.exists());
    }
}
