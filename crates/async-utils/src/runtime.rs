//! Tokio task ownership for services running on a host executor.

use crate::CancellationSource;
use crate::CancellationToken;
use std::future::Future;
use std::io;
use tokio::runtime::Handle;
use tokio::runtime::RuntimeFlavor;
use tokio::task::JoinHandle;

/// Lets Tokio replace a worker that must wait at a synchronous service boundary.
pub fn blocking<T>(operation: impl FnOnce() -> T) -> T {
    if tokio::task::try_id().is_some()
        && Handle::try_current()
            .is_ok_and(|handle| handle.runtime_flavor() == RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(operation)
    } else {
        operation()
    }
}

/// Polls a synchronous adapter's I/O with its dedicated multithreaded runtime.
/// Enter the adapter only after releasing the calling host worker. The adapter's
/// own workers drive timers and I/O without nesting Tokio executors.
#[cfg(feature = "wait")]
pub fn wait_for_io<F: Future>(runtime: &tokio::runtime::Runtime, operation: F) -> F::Output {
    blocking(|| {
        let _guard = runtime.enter();
        async_io::block_on(operation)
    })
}

/// Services explicitly await shutdown. Dropping the owner only signals cancellation.
#[derive(Debug)]
pub struct Worker {
    stop: CancellationSource,
    task: Option<JoinHandle<()>>,
}

impl Worker {
    /// The host must also service work submitted from native transport threads.
    pub fn check_runtime(executor: &Handle) -> io::Result<()> {
        if executor.runtime_flavor() != RuntimeFlavor::MultiThread {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Background workers require a multithreaded Tokio runtime",
            ));
        }
        Ok(())
    }

    pub fn spawn<F>(executor: &Handle, run: impl FnOnce(CancellationToken) -> F) -> io::Result<Self>
    where
        F: Future<Output = ()> + Send + 'static,
    {
        Self::check_runtime(executor)?;
        let stop = CancellationSource::new();
        let task = executor.spawn(run(stop.token()));
        Ok(Self {
            stop,
            task: Some(task),
        })
    }

    pub fn is_running(&self) -> bool {
        self.task.as_ref().is_some_and(|task| !task.is_finished())
    }

    /// Signal all related workers before joining any one of them.
    pub fn cancel(&self) {
        self.stop.cancel();
    }

    pub async fn shutdown(mut self) {
        self.cancel();
        if let Some(task) = &mut self.task {
            report(task.await);
        }
        self.task.take();
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel();
    }
}

fn report(result: Result<(), tokio::task::JoinError>) {
    if let Err(error) = result
        && !error.is_cancelled()
    {
        log::warn!("Background worker failed: {error}");
    }
}
