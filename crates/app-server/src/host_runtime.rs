//! The process or embedding host owns Tokio. Services only receive handles.

use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
pub(crate) use ash_async_utils::runtime::Worker;
pub(crate) use ash_async_utils::runtime::blocking;
use std::future::Future;
use std::io;
use tokio::runtime::Builder;
use tokio::runtime::Handle;
use tokio::runtime::Runtime;
use tokio_util::task::TaskTracker;

pub(crate) fn build() -> io::Result<Runtime> {
    Builder::new_multi_thread()
        .enable_all()
        .worker_threads(2)
        // Polling the managed startup future can overflow the default worker
        // stack on macOS before the first document request is accepted.
        .thread_stack_size(16 * 1024 * 1024)
        .thread_name("ash-app-server")
        .build()
}

/// A validated handle shared by a profile and all of its directories.
/// The process or embedding application owns the runtime and its shutdown.
#[derive(Clone)]
pub(crate) struct HostRuntime(Handle);

impl HostRuntime {
    pub(crate) fn current() -> io::Result<Self> {
        let handle = Handle::try_current().map_err(io::Error::other)?;
        Worker::check_runtime(&handle)?;
        Ok(Self(handle))
    }

    pub(crate) fn handle(&self) -> &Handle {
        &self.0
    }
}

/// All workers borrow the runtime validated at startup.
pub(crate) fn spawn_worker<F>(executor: &Handle, run: impl FnOnce(CancellationToken) -> F) -> Worker
where
    F: Future<Output = ()> + Send + 'static,
{
    Worker::spawn(executor, run).expect("validated App Server runtime")
}

/// Tracks jobs that can outlive a request but must settle before directory shutdown.
pub(crate) struct BackgroundTasks {
    stop: CancellationSource,
    handle: BackgroundHandle,
}

#[derive(Clone)]
pub(crate) struct BackgroundHandle {
    executor: Handle,
    stop: CancellationToken,
    tasks: TaskTracker,
}

impl BackgroundTasks {
    pub(crate) fn new(executor: &Handle) -> Self {
        let stop = CancellationSource::new();
        let handle = BackgroundHandle {
            executor: executor.clone(),
            stop: stop.token(),
            tasks: TaskTracker::new(),
        };
        Self { stop, handle }
    }

    pub(crate) async fn shutdown(&self) {
        self.stop.cancel();
        self.handle.tasks.close();
        self.handle.tasks.wait().await;
    }

    pub(crate) fn handle(&self) -> &BackgroundHandle {
        &self.handle
    }
}

impl BackgroundHandle {
    /// Cleanup inherits the admission of the operation that created the guard.
    /// It must run even after shutdown has stopped admission of new work.
    pub(crate) fn cleanup<F>(&self, work: F) -> tokio::task::JoinHandle<F::Output>
    where
        F: Future + Send + 'static,
        F::Output: Send + 'static,
    {
        self.tasks.spawn_on(work, &self.executor)
    }

    /// An admitted operation owns its rollback guard until the caller takes the result.
    /// Dropping the waiter lets the task finish and dispose of its unclaimed result.
    pub(crate) async fn complete<F>(&self, work: F) -> io::Result<F::Output>
    where
        F: Future + Send + 'static,
        F::Output: Send + 'static,
    {
        let admitted = self.tasks.token();
        if self.stop.is_cancelled() {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "directory is closing",
            ));
        }
        // Keep admission alive in the returned tuple. If the waiter is gone, Tokio
        // drops the unclaimed result (including its rollback guard) before the token.
        let (result, _admitted) = self
            .executor
            .spawn(async move { (work.await, admitted) })
            .await
            .map_err(io::Error::other)?;
        Ok(result)
    }

    /// Workers receive their own cancellation domain so a replaced job cannot stop siblings.
    pub(crate) fn spawn<F>(&self, run: impl FnOnce(CancellationSource) -> F) -> CancellationSource
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let job = self.stop.child_source();
        let task = self.tasks.track_future(run(job.clone()));
        if !self.stop.is_cancelled() {
            self.executor.spawn(task);
        }
        job
    }

    /// Signal the model at the deadline and let it finish its own cleanup. The caller
    /// owns both futures, including when the request itself is cancelled.
    pub(crate) async fn with_deadline<F: Future>(
        &self,
        source: &CancellationSource,
        duration: std::time::Duration,
        work: F,
    ) -> F::Output {
        let _cancel = source.cancel_on_drop();
        async {
            tokio::pin!(work);
            tokio::select! {
                result = &mut work => result,
                _ = tokio::time::sleep(duration) => {
                    source.cancel_with(ash_async_utils::CancellationReason::DeadlineExceeded);
                    work.await
                }
            }
        }
        .await
    }
}

impl Drop for BackgroundTasks {
    fn drop(&mut self) {
        self.stop.cancel();
        self.handle.tasks.close();
    }
}
