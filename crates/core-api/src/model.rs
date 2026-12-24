use crate::CoreError;
use ash_async_utils::CancellationToken;
use ash_context_engine::ContextBudget;
use ash_context_engine::ContextTokenMeasurementCapability;
use ash_context_engine::ContextTokenMeasurementOutcome;
use ash_protocol::ModelBillingScope;
use ash_protocol::ModelRef;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ModelStreamEvent;
use ash_protocol::ReasoningConfig;
use ash_protocol::ReasoningEffort;
use ash_utils_image::PromptImageDetailLimits;

/// Receives provider-neutral incremental output for one model invocation.
///
/// Implementations must preserve event order and should return an error when the receiving
/// execution can no longer safely consume a delta, such as after cancellation.
pub trait ModelStreamSink: Send {
    /// Observes the provider-neutral request after attachment materialization, before transport.
    /// Diagnostic consumers record this locally; other consumers incur no additional work.
    fn request_prepared(&mut self, _: &ModelRequest) {}
    fn emit(&mut self, event: ModelStreamEvent) -> Result<(), CoreError>;
}

/// Selects the immutable model runtime used for one Turn.
///
/// Legacy Sessions without a durable selection use the resolved configuration default. New
/// Sessions pass their snapshotted model explicitly so later configuration or Session changes
/// cannot alter an already-started Turn.
#[derive(Clone, Copy)]
pub enum ModelSelection<'a> {
    ConfiguredDefault,
    Session(&'a ModelRef),
}

pub type MeasurementFuture<'a> = std::pin::Pin<
    Box<dyn Future<Output = Result<ContextTokenMeasurementOutcome, CoreError>> + Send + 'a>,
>;
pub type ModelFuture<'a> =
    std::pin::Pin<Box<dyn Future<Output = Result<ModelResponse, CoreError>> + Send + 'a>>;

/// Executes one provider-independent model invocation.
///
/// Implementations receive a complete immutable request assembled by Core. They must not read
/// Thread state or mutable product configuration. Implementations should observe `cancellation`
/// before beginning expensive work and at every safe checkpoint supported by their transport.
pub trait ModelService: Send + Sync {
    fn supports_async(&self) -> bool {
        false
    }
    fn execute_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn ModelStreamSink>,
    ) -> ModelFuture<'a> {
        Box::pin(async move {
            crate::run_sync_callback(|| match sink {
                Some(sink) => self.stream(selection, request, cancellation, sink),
                None => self.invoke(selection, request, cancellation),
            })
        })
    }

    /// Reports the selected runtime's actual output path. Unary services never synthesize deltas;
    /// configuration-backed services and their frozen snapshots delegate to the selected invoker.
    fn output_transport(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<ash_protocol::ModelOutputTransport, CoreError> {
        Ok(ash_protocol::ModelOutputTransport::Unary)
    }

    /// Freezes a configuration-backed selector for one invocation. Already immutable services
    /// return `None`; callers retain that same service for preparation and invocation.
    fn snapshot(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<Option<std::sync::Arc<dyn ModelService>>, CoreError> {
        Ok(None)
    }

    /// Freezes model configuration for the host-admitted directory of this Turn.
    fn snapshot_for_turn(
        &self,
        selection: ModelSelection<'_>,
        _: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<Option<std::sync::Arc<dyn ModelService>>, CoreError> {
        self.snapshot(selection)
    }

    /// Resolves the configured approval model against this Turn's frozen configuration.
    /// Absence means automatic model review is unavailable.
    fn approval_review_model(
        &self,
    ) -> Result<Option<(ModelRef, std::sync::Arc<dyn ModelService>)>, CoreError> {
        Ok(None)
    }

    /// Returns the verified billing surface for the selected immutable runtime.
    fn billing_scope(&self, _: ModelSelection<'_>) -> Result<ModelBillingScope, CoreError> {
        Ok(ModelBillingScope::Unavailable)
    }

    /// Returns the immutable context budget for the selected model invocation.
    ///
    /// Implementations should return a Core-managed budget only when the model window and product
    /// output reservation are known. Unknown or unlisted models retain provider-managed overflow
    /// behavior rather than receiving a fabricated context limit.
    fn context_budget(&self, _: ModelSelection<'_>) -> Result<ContextBudget, CoreError> {
        Ok(ContextBudget::provider_managed())
    }

    /// Returns the provider/model image limits used only for the outbound request clone.
    ///
    /// Unknown adapters use a conservative product default. Implementations that can resolve an
    /// immutable provider/model snapshot should override this with that snapshot's declared
    /// policy; durable attachment bytes are never changed by this operation.
    fn image_input_policy(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<PromptImageDetailLimits, CoreError> {
        Ok(PromptImageDetailLimits::default())
    }

    /// Resolves the requested effort against the selected model and its configuration.
    fn reasoning_config(
        &self,
        _: ModelSelection<'_>,
        requested: Option<ReasoningEffort>,
    ) -> Result<Option<ReasoningConfig>, CoreError> {
        Ok(requested.map(|effort| ReasoningConfig {
            effort,
            summary: false,
        }))
    }

    /// Reports whether the selected immutable model can measure input locally or remotely.
    fn input_token_measurement_capability(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<ContextTokenMeasurementCapability, CoreError> {
        Ok(ContextTokenMeasurementCapability::Unavailable)
    }

    fn measure_input_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
    ) -> MeasurementFuture<'a> {
        Box::pin(async move { self.measure_input(selection, request, cancellation) })
    }
    /// Measures one fully assembled candidate request before invocation.
    ///
    /// Implementations must measure the same immutable model and canonical request snapshot that
    /// [`Self::invoke`] receives. Post-response usage does not satisfy this contract.
    fn measure_input(
        &self,
        _: ModelSelection<'_>,
        _: &ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ContextTokenMeasurementOutcome, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        Ok(ContextTokenMeasurementOutcome::Unavailable)
    }

    fn invoke(
        &self,
        selection: ModelSelection<'_>,
        request: &ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ModelResponse, CoreError>;

    /// Returns the authoritative result and delivers incremental output when the service supports it.
    /// Synchronous services return only the result. They never synthesize deltas from completed text.
    fn stream(
        &self,
        selection: ModelSelection<'_>,
        request: &ModelRequest,
        cancellation: &CancellationToken,
        _: &mut dyn ModelStreamSink,
    ) -> Result<ModelResponse, CoreError> {
        self.invoke(selection, request, cancellation)
    }
}
