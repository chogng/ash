use super::AppServer;

impl app_tools::AppToolHost for AppServer {
    fn execute_async<'a>(
        &'a self,
        operation: app_tools::AppToolOperation,
        context: &'a app_tools::AppToolContext,
        cancellation: &'a ash_async_utils::CancellationToken,
    ) -> app_tools::AppToolFuture<'a> {
        Box::pin(async move {
            self.app_tools_processor()
                .execute_app_tool(operation, context, cancellation)
                .await
        })
    }
}
