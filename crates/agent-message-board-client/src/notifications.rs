use crate::NotificationWatch;
use crate::RemoteMessageBoard;
use agent_message_board::BoardBackend;
use agent_message_board::BoardTurnHost;
use agent_message_board::Error;
use agent_message_board::RemoteUnread;
use async_utils::CancelOnDrop;
use async_utils::CancellationSource;
use extension_api::ExtensionError;
use extension_api::ExtensionRegistryBuilder;
use extension_api::ExtensionScope;
use extension_api::ExtensionState;
use extension_api::LifecycleObserver;
use extension_api::ThreadContext;
use extension_api::ThreadLifecycle;
use extension_api::TurnInputContext;
use extension_api::TurnInputContributor;
use protocol::SessionId;
use protocol::ThreadId;
use protocol::TurnId;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

/// Refreshes unread context in the background for each active Turn. The Turn scope
/// owns cancellation and discards the snapshot even if a request completes late.
pub fn install_notifications(
    registry: &mut ExtensionRegistryBuilder,
    host: Arc<dyn BoardTurnHost>,
    board: Arc<RemoteMessageBoard>,
) {
    let notifications = Arc::new(Notifications {
        host,
        executor: tokio::runtime::Handle::current(),
        state: registry.state(),
        board,
    });
    registry.lifecycle_observer("agent-message-board-remote", notifications.clone());
    registry.turn_input_contributor("agent-message-board-remote", notifications);
}

struct Notifications {
    executor: tokio::runtime::Handle,
    host: Arc<dyn BoardTurnHost>,
    state: Arc<ExtensionState>,
    board: Arc<RemoteMessageBoard>,
}

#[derive(Default)]
struct Receiver(Mutex<Option<CancelOnDrop>>);

impl Notifications {
    fn ensure(
        &self,
        session: &SessionId,
        caller: &ThreadId,
        turn: &TurnId,
    ) -> Result<(), ExtensionError> {
        let scope = ExtensionScope::Turn(session.clone(), caller.clone(), turn.clone());
        let receiver = self.state.get_or_insert::<Receiver>(scope.clone())?;
        let mut owner = receiver
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if owner.is_some() {
            return Ok(());
        }
        let unread = self.state.get_or_insert::<RemoteUnread>(scope)?;
        let cancellation = CancellationSource::new();
        let token = cancellation.token();
        let host = self.host.clone();
        let board = self.board.clone();
        let session = session.clone();
        let caller = caller.clone();
        let turn_id = turn.clone();
        self.executor.spawn(async move {
            let mut after = 0;
            while !token.is_cancelled() {
                let observation = unread.start_observation(&token);
                let attempt = async {
                    let (scope, members) = host.tree_members(&caller).await?;
                    if scope.session != session {
                        return Err(Error::Input("board receiver belongs to another Session".into()));
                    }
                    board.register_members(&scope,&members,&observation).await?;
                    let refresh = async || {
                        let revision = unread.revision();
                        let snapshot=board.unread(&scope,&caller,&observation).await?;
                        if !observation.is_cancelled() {
                            unread.publish(revision,snapshot);
                        }
                        Ok::<(), Error>(())
                    };
                    refresh().await?;
                    let watch=NotificationWatch {scope:scope.clone(),caller:caller.clone(),turn_id:turn_id.clone(),after};
                    // SSE only invalidates the unread page. Coalesce bursts without
                    // advancing the resume cursor until the durable read succeeds.
                    let (changes,mut changed)=tokio::sync::watch::channel(after);
                    let mut receive=|notice:agent_message_board::BoardNotification| {
                        changes.send_modify(|cursor| {
                            if let Some(id)=notice.post["id"].as_i64(){*cursor=(*cursor).max(id);}
                        });
                        Ok(())
                    };
                    let stream=board.notifications(&watch,&observation,&mut receive);
                    tokio::pin!(stream);
                    loop {
                        tokio::select! {
                            result=&mut stream=>{
                                if changed.has_changed().unwrap_or(false) && !observation.is_cancelled() {
                                    refresh().await?;
                                    after=*changed.borrow_and_update();
                                }
                                break result;
                            }
                            _=changed.changed()=>{
                                let next=*changed.borrow_and_update();
                                refresh().await?;
                                after=next;
                            }
                        }
                    }
                }.await;
                if observation.is_cancelled(){continue;}
                if let Err(error)=attempt {
                    log::warn!("Board notification connection failed: {error}");
                }
                tokio::select!{
                    _=observation.cancelled()=>{},
                    _=tokio::time::sleep(Duration::from_secs(1))=>{}
                }
            }
        });
        *owner = Some(cancellation.cancel_on_drop());
        Ok(())
    }
}

impl LifecycleObserver for Notifications {
    fn config_changed(&self, _: u64) {}

    fn thread_changed(&self, context: ThreadContext<'_>, event: &ThreadLifecycle) {
        if let ThreadLifecycle::TurnStarted(turn) = event
            && let Err(error) = self.ensure(context.session_id, context.thread_id, turn)
        {
            log::warn!("Could not start board notification receiver: {error}");
        }
    }
}

impl TurnInputContributor for Notifications {
    fn contribute<'a>(
        &'a self,
        context: TurnInputContext<'a>,
    ) -> extension_api::TurnInputFuture<'a> {
        Box::pin(async move {
            let (Some(session), Some(caller), Some(turn)) =
                (context.session_id(), context.thread_id(), context.turn_id())
            else {
                return Ok(Vec::new());
            };
            let scope = ExtensionScope::Turn(session.clone(), caller.clone(), turn.clone());
            if !context.cancellation().is_cancelled()
                && self.state.get::<RemoteUnread>(&scope)?.is_none()
                && let Err(error) = self
                    .host
                    .with_active_turn(caller, session, turn, &mut || {
                        if let Err(error) = self.ensure(session, caller, turn) {
                            log::warn!("Could not restart board notification receiver: {error}");
                        }
                    })
                    .await
            {
                log::warn!("Could not verify the board notification Turn: {error}");
            }
            Ok(Vec::new())
        })
    }
}

#[cfg(test)]
#[path = "notifications_tests.rs"]
mod tests;
