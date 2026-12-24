use std::io;
use tokio::task::JoinHandle;

/// The UI polls for completed requests without waiting for a busy transport.
pub(crate) struct RequestTask<T> {
    task: JoinHandle<T>,
}

impl<T: Send + 'static> RequestTask<T> {
    pub(crate) fn spawn(
        name: impl Into<String>,
        request: impl Future<Output = T> + Send + 'static,
    ) -> Result<Self, io::Error> {
        let runtime = tokio::runtime::Handle::try_current().map_err(|error| {
            io::Error::other(format!("could not start {}: {error}", name.into()))
        })?;
        Ok(Self {
            task: runtime.spawn(request),
        })
    }

    pub(crate) fn poll(&mut self) -> Result<Option<T>, io::Error> {
        if !self.task.is_finished() {
            return Ok(None);
        }
        match std::pin::Pin::new(&mut self.task)
            .poll(&mut std::task::Context::from_waker(std::task::Waker::noop()))
        {
            std::task::Poll::Ready(result) => result.map(Some).map_err(io::Error::other),
            std::task::Poll::Pending => Ok(None),
        }
    }
}

impl<T> Drop for RequestTask<T> {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[cfg(test)]
#[path = "request_task_tests.rs"]
mod tests;
