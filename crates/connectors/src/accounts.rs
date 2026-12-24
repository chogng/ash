use crate::AppRegistry;

/// A host-owned account adapter materializes a server for exactly one revision.
/// An absent server keeps the account dormant, signed out or disabled.
#[async_trait::async_trait]
pub trait AccountServer: Send + Sync {
    type Server;
    fn app_id(&self) -> &'static str;
    fn revision(&self) -> u64;
    async fn materialize(&self, revision: u64) -> Option<Self::Server>;
}

/// Directory-owned sources are kept separate from the shared profile registry.
pub struct Accounts<S>(Vec<Box<dyn AccountServer<Server = S>>>);

impl<R> AppRegistry<R> {
    pub fn accounts<S>(
        &self,
        sources: impl IntoIterator<Item = Box<dyn AccountServer<Server = S>>>,
    ) -> Accounts<S> {
        Accounts(
            sources
                .into_iter()
                .filter(|source| {
                    self.get(source.app_id())
                        .is_some_and(|app| app.remote().is_none())
                })
                .collect(),
        )
    }
}

impl<S> Accounts<S> {
    pub fn revisions(&self) -> Vec<u64> {
        self.0.iter().map(|source| source.revision()).collect()
    }

    pub fn is_current(&self, revisions: &[u64]) -> bool {
        self.0
            .iter()
            .map(|source| source.revision())
            .eq(revisions.iter().copied())
    }

    pub async fn servers(&self, revisions: &[u64]) -> Vec<S> {
        if !self.is_current(revisions) {
            return Vec::new();
        }
        let mut servers = Vec::new();
        for (source, &revision) in self.0.iter().zip(revisions) {
            if let Some(server) = source.materialize(revision).await {
                servers.push(server);
            }
        }
        if self.is_current(revisions) {
            servers
        } else {
            Vec::new()
        }
    }
}
