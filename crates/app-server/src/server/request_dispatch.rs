use super::message_queue::HostInputBudgets;
use super::message_queue::InputBudgets;
use super::message_queue::MessageBytes;
use super::message_queue::OutboundBytes;
use super::request_serialization::ConnectionClosed;
use super::request_serialization::RequestPermit;
use super::request_serialization::RequestScheduler;
use super::request_serialization::RequestSerializationScope;
use ash_app_server_transport::JsonlWriter;
use ash_async_utils::CancellationToken;
use futures::FutureExt as _;
use std::future::Future;
use std::io;
use std::io::Write;
use std::ops::Deref;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::Weak;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;
use tokio::sync::OnceCell;
use tokio::sync::OwnedSemaphorePermit;
use tokio::sync::Semaphore;
use tokio_util::task::TaskTracker;
use tokio_util::task::task_tracker::TaskTrackerToken;

const REQUEST_CAPACITY: usize = 64;
const CONTROL_CAPACITY: usize = 16;
const NETWORK_CAPACITY: usize = 8;
#[derive(Clone)]
pub(crate) struct IncomingRequest {
    raw: Arc<zeroize::Zeroizing<String>>,
    received_at: Instant,
    received_time: SystemTime,
    bytes: Option<Arc<MessageBytes>>,
    host_bytes: Option<Arc<MessageBytes>>,
}

impl From<String> for IncomingRequest {
    fn from(raw: String) -> Self {
        Self {
            raw: Arc::new(zeroize::Zeroizing::new(raw)),
            received_at: Instant::now(),
            received_time: SystemTime::now(),
            bytes: None,
            host_bytes: None,
        }
    }
}

impl IncomingRequest {
    pub(crate) fn clear(&mut self) {
        // Routing clones share one allocation. Its last owner zeroizes the original frame.
        self.raw = Arc::new(zeroize::Zeroizing::new(String::new()));
    }
    pub(crate) fn retain(&mut self, budgets: &InputBudgets, lane: RequestLane) -> Result<(), ()> {
        if self.bytes.is_none() {
            let budget = match lane {
                RequestLane::Control => &budgets.control,
                _ => &budgets.ordinary,
            };
            let bytes = budget.try_reserve(self.len()).ok_or(())?;
            let host_budget = if lane == RequestLane::Control {
                &budgets.host.control
            } else {
                &budgets.host.ordinary
            };
            let host_bytes = host_budget.try_reserve(self.len()).ok_or(())?;
            self.bytes = Some(Arc::new(bytes));
            self.host_bytes = Some(Arc::new(host_bytes));
        }
        Ok(())
    }
}

impl Deref for IncomingRequest {
    type Target = str;
    fn deref(&self) -> &str {
        &self.raw
    }
}

pub(crate) struct OutgoingMessage {
    pub(crate) raw: String,
    trace: ash_otel::OutboundTrace,
    pub(super) bytes: Option<OutboundBytes>,
}

impl From<String> for OutgoingMessage {
    fn from(raw: String) -> Self {
        Self {
            raw,
            trace: ash_otel::OutboundTrace::capture(),
            bytes: None,
        }
    }
}

impl OutgoingMessage {
    pub(crate) fn write_to<W: Write>(
        self,
        writer: &mut JsonlWriter<W>,
        telemetry: &ash_otel::Telemetry,
        delivered: impl FnOnce(&str),
    ) -> io::Result<()> {
        let span = telemetry.start_outbound(self.trace);
        let started = Instant::now();
        let result = writer.write_message(&self.raw);
        if result.is_ok() {
            delivered(&self.raw);
        }
        span.record_duration("rpc.write_ms", started.elapsed());
        span.finish(if result.is_ok() {
            diagnostics::Outcome::Succeeded
        } else {
            diagnostics::Outcome::Failed
        });
        result
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RequestLane {
    Interactive,
    Background,
    Control,
    Network,
    Language,
    Search,
    Config,
}

impl RequestLane {
    const ALL: [Self; 7] = [
        Self::Interactive,
        Self::Background,
        Self::Control,
        Self::Network,
        Self::Language,
        Self::Search,
        Self::Config,
    ];

    fn concurrency(self) -> usize {
        match self {
            Self::Interactive | Self::Language | Self::Search => 2,
            Self::Background | Self::Control | Self::Config => 1,
            Self::Network => NETWORK_CAPACITY,
        }
    }

    fn index(self) -> usize {
        match self {
            Self::Interactive => 0,
            Self::Background => 1,
            Self::Control => 2,
            Self::Network => 3,
            Self::Language => 4,
            Self::Search => 5,
            Self::Config => 6,
        }
    }
}

type HostRequestPermit = (MessageBytes, Option<MessageBytes>);

fn reserve_host_request(
    budgets: &HostInputBudgets,
    lane: RequestLane,
) -> Result<HostRequestPermit, ()> {
    let budget = if lane == RequestLane::Control {
        &budgets.control_requests
    } else {
        &budgets.requests
    };
    let request = budget.try_reserve(1).ok_or(())?;
    let network = if lane == RequestLane::Network {
        Some(budgets.network_requests.try_reserve(1).ok_or(())?)
    } else {
        None
    };
    Ok((request, network))
}

/// In-process clients use the same host ceilings as transport requests. Initializing
/// a connection does not consume ordinary execution capacity.
pub(super) fn inline_admission(
    method: &str,
    params: &serde_json::Value,
    bytes: usize,
) -> Result<(HostRequestPermit, MessageBytes), ()> {
    let budgets = HostInputBudgets::shared();
    let lane = RequestLane::for_message(method, params);
    let budget = if lane == RequestLane::Control {
        &budgets.control
    } else {
        &budgets.ordinary
    };
    let bytes = budget.try_reserve(bytes).ok_or(())?;
    Ok((reserve_host_request(&budgets, lane)?, bytes))
}

/// A successful batch serializes only its result. Each subscriber still owns its
/// JSON-RPC id, cancellation outcome, telemetry and outbound byte reservation.
type ConfigSnapshot = OnceCell<Box<serde_json::value::RawValue>>;

#[derive(Debug, serde::Serialize)]
#[serde(untagged)]
pub(super) enum Reply<'a> {
    Value(serde_json::Value),
    Shared(&'a serde_json::value::RawValue),
}

pub(super) type ConfigReads = PendingReads<ConfigSnapshot>;
pub(super) type ListReads = PendingReads<ListSnapshot>;

pub(super) type GlobReads = PendingReads<super::search_operations::GlobSnapshot>;

enum ReadQueue {
    Config(Arc<ConfigReads>),
    List(Arc<ListReads>),
    Glob(Arc<GlobReads>),
}

pub(super) enum ReadBatch {
    Config(Arc<ConfigSnapshot>, ReadSlots),
    Glob(Arc<super::search_operations::GlobSnapshot>, ReadSlots),
    List(Arc<ListSnapshot>),
}

impl ReadQueue {
    fn join(self, lane: &Arc<Semaphore>) -> ReadBatch {
        match self {
            Self::Config(queue) => ReadBatch::Config(queue.join(), ReadSlots::new(lane)),
            Self::List(queue) => ReadBatch::List(queue.join()),
            Self::Glob(queue) => ReadBatch::Glob(queue.join(), ReadSlots::new(lane)),
        }
    }
}

/// A batch exists only while it has readers. If all readers cancel before
/// getting a permit, the next request must not inherit an abandoned query.
#[derive(Debug, Default)]
pub(super) struct PendingReads<T> {
    pending: Mutex<Weak<T>>,
}

impl<T: Default> PendingReads<T> {
    pub(super) fn join(&self) -> Arc<T> {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        pending.upgrade().unwrap_or_else(|| {
            let batch = Arc::default();
            *pending = Arc::downgrade(&batch);
            batch
        })
    }

    pub(super) fn detach(&self, batch: &Arc<T>) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if pending.ptr_eq(&Arc::downgrade(batch)) {
            *pending = Weak::new();
        }
    }
}

/// A request waits for a shared value without holding capacity. Limit the
/// producer and the copies made after publication using the original lane.
/// Both keep their permit through writer enqueue for bounded backpressure.
pub(super) struct ReadSlots {
    lane: Arc<Semaphore>,
    delivery: OnceLock<ReadDelivery>,
}

struct ReadDelivery {
    _permit: Option<OwnedSemaphorePermit>,
    source: ReadSource,
}

enum ReadSource {
    Producer { capacity: Duration, work: Duration },
    Shared { wait: Duration, credit: Duration },
}

impl ReadSlots {
    pub(super) fn new(lane: &Arc<Semaphore>) -> Self {
        Self {
            lane: Arc::clone(lane),
            delivery: OnceLock::new(),
        }
    }

    pub(super) async fn acquire(&self) -> OwnedSemaphorePermit {
        Arc::clone(&self.lane)
            .acquire_owned()
            .await
            .expect("request lane remains open")
    }

    fn deliver(&self, permit: impl Into<Option<OwnedSemaphorePermit>>, source: ReadSource) {
        let delivery = ReadDelivery {
            _permit: permit.into(),
            source,
        };
        assert!(self.delivery.set(delivery).is_ok(), "one reply per request");
    }

    /// A dropped or failed initializer lets the next live caller retry.
    /// Detach the batch inside load, after capacity is available, so a busy
    /// lane does not turn a burst of identical reads into separate producers.
    pub(super) async fn snapshot<'a, T, E>(
        &self,
        cell: &'a OnceCell<T>,
        load: impl AsyncFnOnce() -> Result<T, E>,
    ) -> Result<&'a T, E> {
        // Preserve FIFO between completed replies and new producers. Otherwise
        // producers can immediately take every slot while a whole batch of
        // readers is still waking up to copy the previous result.
        let queued = Instant::now();
        let permit = self.acquire().await;
        let joined = Instant::now();
        let initial_wait = joined.duration_since(queued);
        if let Some(value) = cell.get() {
            self.deliver(
                permit,
                ReadSource::Shared {
                    wait: Duration::ZERO,
                    credit: initial_wait,
                },
            );
            return Ok(value);
        }
        // The initializer takes ownership before its first await. A pending
        // first poll with the permit still here means another reader owns
        // the load. Give its waiter no slot until publication or takeover.
        let initial = Mutex::new(Some(permit));
        let take = || {
            initial
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take()
        };
        let mut read = std::pin::pin!(cell.get_or_try_init(|| async {
            let permit = match take() {
                Some(permit) => permit,
                None => self.acquire().await,
            };
            let acquired = Instant::now();
            let value = load().await?;
            self.deliver(
                permit,
                ReadSource::Producer {
                    capacity: acquired.duration_since(queued),
                    work: acquired.elapsed(),
                },
            );
            Ok::<_, E>(value)
        }));
        let value = match futures::poll!(&mut read) {
            std::task::Poll::Ready(value) => value?,
            std::task::Poll::Pending => {
                drop(take());
                read.await?
            }
        };
        if self.delivery.get().is_none() {
            let published = Instant::now();
            let permit = match take() {
                Some(permit) => permit,
                None => self.acquire().await,
            };
            self.deliver(
                permit,
                ReadSource::Shared {
                    wait: published.duration_since(joined),
                    credit: initial_wait + published.elapsed(),
                },
            );
        }
        Ok(value)
    }
}

impl ReadBatch {
    pub(super) fn record_waits(&self, span: &ash_otel::TelemetrySpan<()>) {
        let slots = match self {
            Self::Config(_, slots) | Self::Glob(_, slots) => slots,
            Self::List(_) => return,
        };
        let Some(delivery) = slots.delivery.get() else {
            return;
        };
        match delivery.source {
            ReadSource::Producer { capacity, work } => {
                span.record_duration("rpc.producer_queue_wait_ms", capacity);
                span.record_duration("rpc.snapshot_load_ms", work);
            }
            ReadSource::Shared { wait, credit } => {
                span.record_duration("rpc.shared_result_wait_ms", wait);
                span.record_duration("rpc.reply_credit_wait_ms", credit);
            }
        }
    }
}

// Host and connection admission bound the number of small envelopes produced
// concurrently. Large replies retain the original single-copy memory bound.
const INLINE_CONFIG_BYTES: usize = 64 * 1024;

impl ConfigReads {
    pub(super) async fn read<'a, E>(
        &self,
        batch: &'a Arc<ConfigSnapshot>,
        slots: &ReadSlots,
        load: impl AsyncFnOnce() -> Result<serde_json::Value, E>,
    ) -> Result<&'a serde_json::value::RawValue, E> {
        let joined = Instant::now();
        let value = batch
            .get_or_try_init(|| async {
                // Wait for a producer, not a permit per subscriber. Detach only
                // after acquiring capacity so late arrivals cannot see old data.
                let permit = slots.acquire().await;
                let acquired = Instant::now();
                self.detach(batch);
                let result = load().await?;
                let encoded =
                    serde_json::value::to_raw_value(&result).expect("JSON values always serialize");
                slots.deliver(
                    permit,
                    ReadSource::Producer {
                        capacity: acquired.duration_since(joined),
                        work: acquired.elapsed(),
                    },
                );
                Ok::<_, E>(encoded)
            })
            .await?;
        if slots.delivery.get().is_none() {
            let published = Instant::now();
            let permit = if value.get().len() > INLINE_CONFIG_BYTES {
                Some(slots.acquire().await)
            } else {
                None
            };
            slots.deliver(
                permit,
                ReadSource::Shared {
                    wait: published.duration_since(joined),
                    credit: published.elapsed(),
                },
            );
        }
        Ok(value.as_ref())
    }
}

/// Each connection has a separate queue per list method. Only the first
/// parameter set in a batch is shared, so the queue never grows with key count.
#[derive(Debug, Default)]
pub(super) struct ListSnapshot {
    params: OnceLock<serde_json::Value>,
    result: OnceCell<serde_json::Value>,
}

impl ListReads {
    pub(super) async fn read<E>(
        &self,
        batch: Option<&ReadBatch>,
        params: &serde_json::Value,
        load: impl AsyncFnOnce() -> Result<serde_json::Value, E>,
    ) -> Result<serde_json::Value, E> {
        let Some(ReadBatch::List(batch)) = batch else {
            return load().await;
        };
        self.detach(batch);
        // A solitary read needs neither a key nor a copy of the result.
        if (Arc::strong_count(batch) == 1 && batch.params.get().is_none())
            || batch.params.get_or_init(|| params.clone()) != params
        {
            return load().await;
        }
        batch.result.get_or_try_init(|| load()).await.cloned()
    }
}

pub(crate) struct RequestAdmission {
    pub(super) read_batch: Option<ReadBatch>,
    pub(crate) permit: Result<Option<RequestPermit>, ConnectionClosed>,
    pub(crate) ready_at: Instant,
    pub(super) first_poll: Instant,
}

/// The connection slot covers queued and executing requests. Host budgets,
/// delivery credit and task tracking also cover response delivery.
struct Reservation {
    read_queue: Option<ReadQueue>,
    _host: HostRequestPermit,
    connection_slot: OwnedSemaphorePermit,
    _network: Option<OwnedSemaphorePermit>,
    _tracked: TaskTrackerToken,
}

type JobFuture = Pin<Box<dyn Future<Output = io::Result<()>> + Send>>;
type Job = Box<dyn FnOnce(RequestAdmission, OwnedSemaphorePermit) -> JobFuture + Send>;

/// A connection owns its admissions. The host owns all execution threads.
pub(crate) struct RequestDispatcher {
    handle: RequestDispatchHandle,
    _connection: MessageBytes,
}

#[derive(Clone)]
pub(crate) struct RequestDispatchHandle {
    executor: tokio::runtime::Handle,
    tasks: TaskTracker,
    ordinary: Arc<Semaphore>,
    control: Arc<Semaphore>,
    network: Arc<Semaphore>,
    lanes: [Arc<Semaphore>; RequestLane::ALL.len()],
    failure: Arc<Mutex<Option<io::Error>>>,
    budgets: InputBudgets,
}

impl Deref for RequestDispatcher {
    type Target = RequestDispatchHandle;
    fn deref(&self) -> &Self::Target {
        &self.handle
    }
}
impl RequestDispatcher {
    pub(crate) fn start(executor: &tokio::runtime::Handle) -> io::Result<Self> {
        let budgets = InputBudgets::default();
        let connection = budgets
            .host
            .connections
            .try_reserve(1)
            .ok_or_else(|| io::Error::other("ServerOverloaded"))?;
        Ok(Self {
            handle: RequestDispatchHandle {
                executor: executor.clone(),
                tasks: TaskTracker::new(),
                ordinary: Arc::new(Semaphore::new(REQUEST_CAPACITY)),
                control: Arc::new(Semaphore::new(CONTROL_CAPACITY)),
                network: Arc::new(Semaphore::new(NETWORK_CAPACITY)),
                lanes: RequestLane::ALL.map(|lane| Arc::new(Semaphore::new(lane.concurrency()))),
                failure: Arc::new(Mutex::new(None)),
                budgets,
            },
            _connection: connection,
        })
    }
    pub(crate) fn handle(&self) -> RequestDispatchHandle {
        self.handle.clone()
    }

    pub(crate) async fn finish(self) -> io::Result<()> {
        self.tasks.close();
        self.tasks.wait().await;
        let failure = self
            .failure
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        failure.map_or(Ok(()), Err)
    }
}

impl Drop for RequestDispatcher {
    fn drop(&mut self) {
        self.tasks.close();
    }
}

impl RequestDispatchHandle {
    pub(crate) fn budgets(&self) -> InputBudgets {
        self.budgets.clone()
    }

    pub(crate) fn retain_input(
        &self,
        raw: &mut IncomingRequest,
        lane: RequestLane,
    ) -> Result<(), ()> {
        raw.retain(&self.budgets, lane)
    }
    fn reserve(&self, lane: RequestLane) -> Result<Reservation, ()> {
        // Acquire a token before testing close. A concurrent finish either observes
        // the reservation or closes the dispatcher before admission succeeds.
        let tracked = self.tasks.token();
        if self.tasks.is_closed() {
            return Err(());
        }
        let capacity = if lane == RequestLane::Control {
            &self.control
        } else {
            &self.ordinary
        };
        Ok(Reservation {
            read_queue: None,
            _host: reserve_host_request(&self.budgets.host, lane)?,
            connection_slot: Arc::clone(capacity).try_acquire_owned().map_err(|_| ())?,
            _network: if lane == RequestLane::Network {
                Some(
                    Arc::clone(&self.network)
                        .try_acquire_owned()
                        .map_err(|_| ())?,
                )
            } else {
                None
            },
            _tracked: tracked,
        })
    }

    fn schedule(
        &self,
        reservation: Reservation,
        scheduler: &RequestScheduler,
        connection_id: u64,
        resource: Option<RequestSerializationScope>,
        cancellation: CancellationToken,
        lane: RequestLane,
        job: Job,
    ) {
        let available = Arc::clone(&self.lanes[lane.index()]);
        let executor = self.executor.clone();
        let failure = Arc::clone(&self.failure);
        let ready = move |permit| {
            let read_batch = reservation.read_queue.map(|q| q.join(&available));
            let ready_at = Instant::now();
            executor.spawn(async move {
                let admission = RequestAdmission {
                    read_batch,
                    permit,
                    ready_at,
                    first_poll: Instant::now(),
                };
                let Reservation {
                    read_queue: _,
                    connection_slot,
                    _host,
                    _network,
                    _tracked,
                } = reservation;
                let _slot = match admission.read_batch {
                    Some(ReadBatch::Config(..) | ReadBatch::Glob(..)) => None,
                    Some(ReadBatch::List(_)) | None => Some(
                        available
                            .acquire()
                            .await
                            .expect("request lane remains open"),
                    ),
                };
                let result =
                    std::panic::AssertUnwindSafe(
                        async move { job(admission, connection_slot).await },
                    )
                    .catch_unwind()
                    .await
                    .unwrap_or_else(|_| Err(io::Error::other("request task panicked")));
                if let Err(error) = result {
                    failure
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .get_or_insert(error);
                }
            });
        };
        match resource {
            Some(resource) => {
                scheduler.schedule(connection_id, resource, cancellation, move |permit| {
                    ready(permit.map(Some))
                })
            }
            None => ready(Ok(None)),
        }
    }

    pub(crate) async fn dispatch<D: Future<Output = io::Result<()>> + Send + 'static>(
        &self,
        server: Arc<super::AppServer>,
        connection: &super::ConnectionState,
        raw: impl Into<IncomingRequest>,
        deliver: impl FnOnce(String) -> D + Send + 'static,
    ) -> io::Result<()> {
        let raw = raw.into();
        let prepared = server.prepare_request(connection, &raw).await;
        self.dispatch_prepared(server, connection, raw, prepared, deliver)
            .await
    }

    pub(super) async fn dispatch_decoded<D: Future<Output = io::Result<()>> + Send + 'static>(
        &self,
        server: Arc<super::AppServer>,
        connection: &super::ConnectionState,
        raw: IncomingRequest,
        envelope: serde_json::Value,
        deliver: impl FnOnce(String) -> D + Send + 'static,
    ) -> io::Result<()> {
        let prepared = server
            .prepare_envelope(connection, envelope, raw.received_at, raw.received_time)
            .await;
        self.dispatch_prepared(server, connection, raw, prepared, deliver)
            .await
    }

    async fn dispatch_prepared<D: Future<Output = io::Result<()>> + Send + 'static>(
        &self,
        server: Arc<super::AppServer>,
        connection: &super::ConnectionState,
        mut raw: IncomingRequest,
        prepared: Result<super::PreparedRequest, String>,
        deliver: impl FnOnce(String) -> D + Send + 'static,
    ) -> io::Result<()> {
        let mut prepared = match prepared {
            Ok(prepared) => prepared,
            Err(response) => {
                raw.clear();
                return deliver(response).await;
            }
        };
        prepared.received_at = raw.received_at;
        prepared.received_time = raw.received_time;
        let lane = RequestLane::for_message(&prepared.request.method, &prepared.request.params);
        let request_id = prepared.request.id.clone();
        let scheduler = server.request_scheduler.clone();
        let connection_id = connection.connection_id;
        let resource = prepared.scope.clone();
        let cancellation = prepared.cancellation.clone();
        let mut connection = connection.clone();
        // Bound the cost of retaining and comparing a list's parameter set.
        let share_list =
            raw.len() <= 4096 && connection.authority == super::ConnectionAuthority::ProductHost;
        let retained = self.retain_input(&mut raw, lane);
        raw.clear();
        let bytes = (raw.bytes.take(), raw.host_bytes.take());
        let mut reservation = match retained.and_then(|()| self.reserve(lane)) {
            Ok(ticket) => ticket,
            Err(()) => {
                drop(prepared.registration);
                return deliver(super::serialize_response(super::error_response(
                    request_id,
                    -32000,
                    super::AppServerErrorName::ServerOverloaded,
                )))
                .await;
            }
        };
        reservation.read_queue = match super::client_method(&prepared.request.method) {
            Some(super::ClientMethod::ConfigRead) => {
                Some(ReadQueue::Config(Arc::clone(&connection.config_reads)))
            }
            Some(super::ClientMethod::ProjectList) if share_list => {
                Some(ReadQueue::List(Arc::clone(&connection.project_reads)))
            }
            Some(super::ClientMethod::ArtifactCatalogList) if share_list => {
                Some(ReadQueue::List(Arc::clone(&connection.artifact_reads)))
            }
            Some(super::ClientMethod::FileGlob) => {
                Some(ReadQueue::Glob(Arc::clone(&connection.glob_reads)))
            }
            _ => None,
        };
        let job: Job = Box::new(move |admission, connection_slot| {
            Box::pin(async move {
                let _bytes = bytes;
                server
                    .execute_request(&mut connection, prepared, admission, move |response| {
                        // The writer may expose the response to a closed-loop client
                        // before this task resumes. Allow its replacement immediately.
                        drop(connection_slot);
                        deliver(response)
                    })
                    .await
            })
        });
        self.schedule(
            reservation,
            &scheduler,
            connection_id,
            resource,
            cancellation,
            lane,
            job,
        );

        Ok(())
    }
}

#[cfg(test)]
#[path = "request_dispatch_tests.rs"]
pub(crate) mod tests;
