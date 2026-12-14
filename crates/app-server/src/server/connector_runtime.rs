use super::update_broker::UpdateBroker;
use connectors::ConnectorAuthority;
use std::sync::Arc;

pub(crate) struct ConnectorWatcher {
    _worker: crate::server::subscription_worker::SubscriptionWorker,
}

impl ConnectorWatcher {
    pub(crate) fn start(authority: &ConnectorAuthority, updates: Arc<UpdateBroker>) -> Self {
        let (changes, unsubscribe) = authority.subscribe_cancellable();
        let worker = crate::server::subscription_worker::SubscriptionWorker::start(
            "ash-connector-notifications",
            unsubscribe,
            move || {
                for change in changes {
                    updates.publish_connectors_changed(change.get());
                }
            },
        );
        Self { _worker: worker }
    }
}
