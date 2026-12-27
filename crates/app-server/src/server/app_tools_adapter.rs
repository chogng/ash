use super::AppServer;

impl app_tools::AppToolHost for AppServer {
    fn execute_async<'a>(
        &'a self,
        operation: app_tools::AppToolOperation,
        context: &'a app_tools::AppToolContext,
        cancellation: &'a ash_async_utils::CancellationToken,
    ) -> app_tools::AppToolFuture<'a> {
        Box::pin(async move {
            let proposal = matches!(
                operation,
                app_tools::AppToolOperation::ProposeWorkflowTask { .. }
            );
            let result = self
                .app_tools_processor()
                .execute_app_tool(operation, context, cancellation)
                .await?;
            if proposal {
                self.updates.publish_workflow_changed();
            }
            Ok(result)
        })
    }
}
