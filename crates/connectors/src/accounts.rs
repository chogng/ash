use crate::AppRegistry;

/// A host-owned account adapter materializes a server for exactly one revision.
/// An absent server keeps the account dormant, signed out or disabled.
pub trait AccountServer: Send + Sync {
    type Server;
    fn app_id(&self) -> &'static str;
    fn revision(&self) -> u64;
    fn materialize(&self, revision: u64) -> Option<Self::Server>;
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
                        .is_some_and(|app| matches!(app.sign_in, crate::SignIn::ProductAccount))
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

    pub fn servers(&self, revisions: &[u64]) -> Vec<S> {
        if !self.is_current(revisions) {
            return Vec::new();
        }
        self.0
            .iter()
            .zip(revisions)
            .filter_map(|(source, revision)| source.materialize(*revision))
            .collect()
    }
}
