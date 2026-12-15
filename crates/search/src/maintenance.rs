use crate::Backend;
use crate::Service;
use ash_async_utils::CancelOnDrop;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_file_access::Authorization;
use ash_file_access::Permission;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;
use std::time::Instant;

const IDLE: Duration = Duration::from_secs(30);

/// The workspace owns this handle. Rescheduling cancels the previous pass without
/// waiting for a blocking read. Final shutdown waits for all directory leases.
#[derive(Default)]
pub struct Maintenance {
    cancellation: Option<CancelOnDrop>,
    workers: Vec<JoinHandle<()>>,
}

impl Maintenance {
    pub fn cancel(&mut self) {
        self.cancellation = None;
        self.workers.retain(|worker| !worker.is_finished());
    }

    pub fn schedule(
        &mut self,
        service: &Arc<Service>,
        directories: impl Iterator<Item = Authorization>,
    ) {
        self.cancel();
        if service.backend() != Backend::Tgrep {
            return;
        }
        let mut roots = BTreeSet::new();
        let directories: Vec<_> = directories
            .filter(|grant| {
                grant.permission() == Permission::SearchFiles && roots.insert(grant.dir().id())
            })
            .collect();
        if directories.is_empty() {
            return;
        }
        let service = Arc::clone(service);
        let cancellation = CancellationSource::new();
        let token = cancellation.token();
        match std::thread::Builder::new()
            .name("search-warmup".into())
            .spawn(move || maintain(&service, directories, &token))
        {
            Ok(worker) => {
                self.workers.push(worker);
                self.cancellation = Some(cancellation.cancel_on_drop());
            }
            Err(error) => log::debug!("failed to start search index warmup: {error}"),
        }
    }

    pub fn is_idle(&self) -> bool {
        self.workers.is_empty()
    }
}

impl Drop for Maintenance {
    fn drop(&mut self) {
        self.cancel();
        for worker in self.workers.drain(..) {
            let _ = worker.join();
        }
    }
}

fn maintain(service: &Service, directories: Vec<Authorization>, token: &CancellationToken) {
    for authorization in directories {
        if token.is_cancelled() {
            return;
        }
        let dir = authorization.dir();
        let result = authorization.execute(
            authorization.subject(),
            dir,
            Permission::SearchFiles,
            || service.prepare_index(dir, token),
        );
        if let Ok(Err(error)) = result
            && !token.is_cancelled()
        {
            log::debug!("search index warmup failed: {error}");
        }
    }
    while ash_async_utils::block_on(ash_async_utils::wait_until(
        std::future::pending::<()>(),
        Instant::now() + IDLE,
        token,
    ))
    .is_ok()
    {
        if let Err(error) = service.suspend_idle_indexes(IDLE, token)
            && !token.is_cancelled()
        {
            log::debug!("failed to suspend idle search index: {error}");
        }
    }
}
