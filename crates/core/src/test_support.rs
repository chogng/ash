//! Inert interaction and output ports for tests that exercise a tool outside a live turn.
use crate::CoreError;
use crate::ToolInteractionFuture;
use crate::ToolInteractionService;
use crate::ToolOutputSink;
use crate::ToolUserInputOutcome;
use ash_action_policy::ActionReviewRequest;
use ash_async_utils::CancellationToken;
use ash_protocol::ActionApprovalDecision;
use ash_protocol::RequestUserInput;
use ash_protocol::ToolOutputStream;

pub struct TestToolPort;

impl ToolInteractionService for TestToolPort {
    fn approve_network_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> ToolInteractionFuture<'a, ActionApprovalDecision> {
        Box::pin(async { Err(CoreError::Policy("unexpected network request".into())) })
    }

    fn request_user_input_async<'a>(
        &'a self,
        _: RequestUserInput,
    ) -> ToolInteractionFuture<'a, ToolUserInputOutcome> {
        Box::pin(async { Err(CoreError::Policy("unexpected user input request".into())) })
    }
}

impl ToolOutputSink for TestToolPort {
    fn emit(&mut self, _: ToolOutputStream, _: String) -> Result<(), CoreError> {
        Ok(())
    }
}
