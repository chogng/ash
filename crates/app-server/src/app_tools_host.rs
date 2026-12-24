use std::sync::Arc;
use std::sync::OnceLock;
use std::sync::Weak;

use app_tools::AppToolContext;
use app_tools::AppToolHost;
use app_tools::AppToolOperation;
use ash_async_utils::CancellationToken;
use core_api::CoreError;

/// Keeps tool executors from extending the product backend's lifetime through a reference cycle.
#[derive(Default)]
pub(crate) struct AppToolsHost {
    server: OnceLock<Weak<crate::AppServer>>,
}

impl AppToolsHost {
    pub(crate) fn bind(&self, server: &Arc<crate::AppServer>) {
        self.server
            .set(Arc::downgrade(server))
            .expect("application tool host is bound once by product composition");
    }
}

impl AppToolHost for AppToolsHost {
    fn execute_async<'a>(
        &'a self,
        operation: AppToolOperation,
        context: &'a AppToolContext,
        cancellation: &'a CancellationToken,
    ) -> app_tools::AppToolFuture<'a> {
        Box::pin(async move {
            let server = self.server.get().and_then(Weak::upgrade).ok_or_else(|| {
                CoreError::Execution("application tool host is unavailable".into())
            })?;
            AppToolHost::execute_async(server.as_ref(), operation, context, cancellation).await
        })
    }
}
