use crate::CoreError;
use core_api::ThreadWorktreeBinder;
use core_api::ThreadWorktreeBindingRequest;

pub struct NoThreadWorktreeBinder;

impl ThreadWorktreeBinder for NoThreadWorktreeBinder {
    fn provision<'a>(
        &'a self,
        _: &'a ThreadWorktreeBindingRequest,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<(), CoreError>> + Send + 'a>> {
        Box::pin(async move { Ok(()) })
    }
}
