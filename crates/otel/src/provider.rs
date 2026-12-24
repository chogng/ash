use diagnostics::Activity;
use diagnostics::Diagnostics;
use diagnostics::Observation;
use diagnostics::Outcome;
use opentelemetry::Context;
use opentelemetry::ContextGuard;
use opentelemetry::KeyValue;
use opentelemetry::context::FutureExt as _;
use opentelemetry::trace::SpanKind;
use opentelemetry::trace::Status;
use opentelemetry::trace::TraceContextExt;
use opentelemetry::trace::Tracer;
use opentelemetry::trace::TracerProvider;
use opentelemetry_sdk::trace::SdkTracerProvider;
use opentelemetry_sdk::trace::SpanData;
use opentelemetry_sdk::trace::SpanExporter;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;

/// Captures a message's parent trace and queue timestamp without attaching a thread-local guard.
/// It travels with the message until the transport writer starts synchronous execution.
pub struct OutboundTrace {
    context: Context,
    queued_at: SystemTime,
    queued: Instant,
}

impl OutboundTrace {
    pub fn capture() -> Self {
        Self {
            context: Context::current(),
            queued_at: SystemTime::now(),
            queued: Instant::now(),
        }
    }
}

#[derive(Clone)]
pub struct Telemetry {
    provider: SdkTracerProvider,
}

impl Telemetry {
    /// Measures transport queueing and writing separately from domain RPC execution.
    pub fn start_outbound(&self, trace: OutboundTrace) -> TelemetrySpan {
        let span = self
            .provider
            .tracer("ash")
            .span_builder("rpc.outbound")
            .with_kind(SpanKind::Internal)
            .with_start_time(trace.queued_at)
            .start_with_context(&self.provider.tracer("ash"), &trace.context);
        let context = Context::current_with_span(span);
        let guard = context.clone().attach();
        let span = TelemetrySpan {
            context,
            _guard: guard,
            outcome: Outcome::Failed,
        };
        span.record_duration("rpc.outbound_wait_ms", trace.queued.elapsed());
        span
    }

    pub fn new(diagnostics: Diagnostics) -> Self {
        Self {
            provider: SdkTracerProvider::builder()
                .with_simple_exporter(LocalExporter(diagnostics))
                .build(),
        }
    }

    /// Adds a host-owned exporter while retaining local diagnostic observations.
    pub fn with_exporter(diagnostics: Diagnostics, exporter: impl SpanExporter + 'static) -> Self {
        Self {
            provider: SdkTracerProvider::builder()
                .with_simple_exporter(LocalExporter(diagnostics))
                .with_simple_exporter(exporter)
                .build(),
        }
    }

    /// Starts a span on this thread. The guard must remain within synchronous execution.
    pub fn start(&self, activity: Activity) -> TelemetrySpan {
        self.start_at(activity, SystemTime::now())
    }

    /// Starts synchronous execution with an earlier admission timestamp. The context is attached
    /// only on the executing thread, while the span duration also includes queued work.
    pub fn start_at(&self, activity: Activity, started_at: SystemTime) -> TelemetrySpan {
        self.span_at(activity, started_at, |context| context.clone().attach())
    }

    /// Attach the request context only while polling its future, including after a thread switch.
    pub async fn in_span<F: Future>(
        &self,
        activity: Activity,
        started_at: SystemTime,
        work: impl FnOnce(TelemetrySpan<()>) -> F,
    ) -> F::Output {
        let span = self.span_at(activity, started_at, |_| ());
        let context = span.context.clone();
        work(span).with_context(context).await
    }

    fn span_at<G>(
        &self,
        activity: Activity,
        started_at: SystemTime,
        attach: impl FnOnce(&Context) -> G,
    ) -> TelemetrySpan<G> {
        let span = self
            .provider
            .tracer("ash")
            .span_builder(match activity {
                Activity::Rpc => "rpc",
                Activity::Model => "model",
                Activity::Http => "http",
            })
            .with_kind(match activity {
                Activity::Rpc => SpanKind::Server,
                Activity::Model | Activity::Http => SpanKind::Client,
            })
            .with_start_time(started_at)
            .start(&self.provider.tracer("ash"));
        let context = Context::current_with_span(span);
        let guard = attach(&context);
        TelemetrySpan {
            context,
            _guard: guard,
            outcome: Outcome::Failed,
        }
    }

    pub fn instrument_http(
        &self,
        client: Arc<dyn ash_http_client::HttpClient>,
    ) -> Arc<dyn ash_http_client::HttpClient> {
        Arc::new(ash_http_client::TelemetryHttpClient::new(
            client,
            Arc::new(self.clone()),
        ))
    }

    pub fn instrument_model(
        &self,
        client: Arc<dyn ash_client::OperationClient>,
    ) -> Arc<dyn ash_client::OperationClient> {
        Arc::new(ash_client::TelemetryOperationClient::new(
            client,
            Arc::new(self.clone()),
            ash_client::ClientOperation::new("model"),
        ))
    }

    pub fn flush(&self) -> Result<(), String> {
        self.provider
            .force_flush()
            .map_err(|error| error.to_string())
    }
}

/// Dropping a span ends the observation. Synchronous spans also restore their parent.
pub struct TelemetrySpan<G = ContextGuard> {
    context: Context,
    _guard: G,
    outcome: Outcome,
}

impl<G> TelemetrySpan<G> {
    /// Identifies a registered RPC without recording its parameters or resource names.
    pub fn record_rpc(&self, method: &'static str, connection_id: u64, request_id: u64) {
        let span = self.context.span();
        span.set_attribute(KeyValue::new("rpc.method", method));
        span.set_attribute(KeyValue::new(
            "rpc.connection_id",
            connection_id.to_string(),
        ));
        span.set_attribute(KeyValue::new("rpc.request_id", request_id.to_string()));
    }

    /// Adds an interval on this span's clock without attaching a thread-local context.
    pub fn record_interval(&self, name: &'static str, started: SystemTime, elapsed: Duration) {
        record_interval(&self.context, name, started, elapsed);
    }

    /// Records bounded diagnostic counts without retaining request content.
    pub fn record_count(&self, name: &'static str, count: usize) {
        self.context
            .span()
            .set_attribute(KeyValue::new(name, count.min(i64::MAX as usize) as i64));
    }

    /// Records a duration in milliseconds without changing the span's execution context.
    pub fn record_duration(&self, name: &'static str, duration: Duration) {
        self.context.span().set_attribute(KeyValue::new(
            name,
            duration.as_millis().min(i64::MAX as u128) as i64,
        ));
    }

    pub fn finish(mut self, outcome: Outcome) {
        self.outcome = outcome;
    }
}

fn record_interval(context: &Context, name: &'static str, started: SystemTime, elapsed: Duration) {
    context.span().add_event_with_timestamp(
        name,
        started,
        vec![KeyValue::new(
            "duration_us",
            elapsed.as_micros().min(i64::MAX as u128) as i64,
        )],
    );
}

/// Measures synchronous work under the current request, including cancellation and failures.
pub fn measure_current<T>(name: &'static str, operation: impl FnOnce() -> T) -> T {
    let _measurement = Measurement::start(name);
    operation()
}

/// Records the full elapsed interval, including suspension and cancellation.
pub async fn measure_current_async<T>(name: &'static str, operation: impl Future<Output = T>) -> T {
    let _measurement = Measurement::start(name);
    operation.await
}

struct Measurement(Context, &'static str, SystemTime, Instant);
impl Measurement {
    fn start(name: &'static str) -> Self {
        Self(Context::current(), name, SystemTime::now(), Instant::now())
    }
}
impl Drop for Measurement {
    fn drop(&mut self) {
        record_interval(&self.0, self.1, self.2, self.3.elapsed());
    }
}

impl<G> Drop for TelemetrySpan<G> {
    fn drop(&mut self) {
        let span = self.context.span();
        span.set_attribute(KeyValue::new(
            "outcome",
            match self.outcome {
                Outcome::Succeeded => "succeeded",
                Outcome::Failed => "failed",
                Outcome::Cancelled => "cancelled",
            },
        ));
        span.set_status(match self.outcome {
            Outcome::Succeeded => Status::Ok,
            Outcome::Failed => Status::error("failed"),
            Outcome::Cancelled => Status::error("cancelled"),
        });
        span.end();
    }
}

impl ash_client::ClientTelemetry for Telemetry {
    fn finish_async(&self, event: ash_client::ClientTelemetryEvent) {
        let now = SystemTime::now();
        let span = self.start_at(
            Activity::Model,
            now.checked_sub(event.elapsed).unwrap_or(now),
        );
        ash_client::ClientTelemetrySpan::finish(Box::new(span), event);
    }

    fn start(
        &self,
        _: ash_client::ClientOperation,
    ) -> Box<dyn ash_client::ClientTelemetrySpan + '_> {
        Box::new(self.start(Activity::Model))
    }
}

impl ash_client::ClientTelemetrySpan for TelemetrySpan {
    fn finish(self: Box<Self>, event: ash_client::ClientTelemetryEvent) {
        TelemetrySpan::finish(
            *self,
            match event.outcome {
                ash_client::ClientTelemetryOutcome::Succeeded => Outcome::Succeeded,
                ash_client::ClientTelemetryOutcome::Failed => Outcome::Failed,
                ash_client::ClientTelemetryOutcome::Cancelled => Outcome::Cancelled,
            },
        );
    }
}

impl ash_http_client::HttpClientTelemetry for Telemetry {
    fn finish_async(&self, event: ash_http_client::HttpClientTelemetryEvent) {
        let now = SystemTime::now();
        let span = self.start_at(
            Activity::Http,
            now.checked_sub(event.elapsed).unwrap_or(now),
        );
        ash_http_client::HttpClientTelemetrySpan::finish(Box::new(span), event);
    }

    fn start(&self) -> Box<dyn ash_http_client::HttpClientTelemetrySpan + '_> {
        Box::new(self.start(Activity::Http))
    }
}

impl ash_http_client::HttpClientTelemetrySpan for TelemetrySpan {
    fn finish(self: Box<Self>, event: ash_http_client::HttpClientTelemetryEvent) {
        TelemetrySpan::finish(
            *self,
            match event.outcome {
                ash_http_client::HttpTransportOutcome::Response {
                    status_class: ash_http_client::HttpStatusClass::Success,
                } => Outcome::Succeeded,
                _ => Outcome::Failed,
            },
        );
    }
}

#[derive(Debug)]
struct LocalExporter(Diagnostics);

impl SpanExporter for LocalExporter {
    async fn export(&self, batch: Vec<SpanData>) -> opentelemetry_sdk::error::OTelSdkResult {
        for span in batch {
            let activity = match span.name.as_ref() {
                "rpc" => Activity::Rpc,
                "model" => Activity::Model,
                "http" => Activity::Http,
                _ => continue,
            };
            let outcome = span
                .attributes
                .iter()
                .find(|attribute| attribute.key.as_str() == "outcome")
                .map(|attribute| attribute.value.as_str());
            let outcome = match outcome.as_deref() {
                Some("succeeded") => Outcome::Succeeded,
                Some("cancelled") => Outcome::Cancelled,
                Some("failed") => Outcome::Failed,
                _ => continue,
            };
            let Ok(elapsed) = span.end_time.duration_since(span.start_time) else {
                continue;
            };
            self.0.record(Observation {
                activity,
                outcome,
                elapsed_ms: elapsed.as_millis().min(u64::MAX as u128) as u64,
            });
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
