//! Versioned managed lifecycle client. Journals contain protocol intent and receipts;
//! authoritative views, generations, ownership and collection remain in the engine.
use super::Error;
use super::Executable;
use super::Status;
use super::check;
use super::failed;
use super::process;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::sync::OnceLock;
use std::sync::TryLockError;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Category {
    InvalidInput,
    Busy,
    StaleIdentity,
    StaleVersion,
    CacheEvicted,
    CacheMissing,
    GitObjectsUnavailable,
    Incompatible,
    CorruptMetadata,
    ResourcePressure,
    Permission,
    Io,
    Cancelled,
    Deadline,
    ReceiptExpired,
    RecoveryRequired,
}
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Commitment {
    NotCommitted,
    Committed,
    Unknown,
}

/// A typed failure from the managed process boundary, retained for safe replay decisions.
#[derive(Debug, Deserialize)]
pub struct ManagementError {
    category: Category,
    reason_code: String,
    retryable: bool,
    committed_state: Commitment,
    detail: String,
    #[serde(default, rename = "operation_id")]
    _operation_id: Option<String>,
    #[serde(default, rename = "current_version")]
    _current_version: Option<u64>,
}
impl std::fmt::Display for ManagementError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.detail)
    }
}
impl ManagementError {
    pub(super) fn is_catalog_contention(&self) -> bool {
        self.category == Category::Busy
            && self.reason_code == "catalog-io"
            && self.retryable
            && self.committed_state == Commitment::NotCommitted
    }

    pub(super) fn is_preparation_contention(&self) -> bool {
        self.category == Category::Busy
            && self.retryable
            && self.committed_state == Commitment::NotCommitted
            && matches!(
                self.reason_code.as_str(),
                "operation-result-still-in-use"
                    | "operation-still-protects-preparation"
                    | "view-preparation-invalidated"
            )
    }

    pub(super) fn into_error(self) -> Error {
        if self.category == Category::Busy
            && self.retryable
            && self.committed_state == Commitment::NotCommitted
            && matches!(
                self.reason_code.as_str(),
                "view-not-loaded"
                    | "view-not-ready"
                    | "view-input-pending"
                    | "query-input-changed"
                    | "query-snapshot-changed"
                    | "checkpoint-not-current"
                    | "view-has-no-published-pin"
            )
        {
            Error::NotReady(self.detail)
        } else {
            Error::Management(self)
        }
    }
}

fn token() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "{}-{time}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}
fn persist(path: &Path, value: &Value) -> Result<(), Error> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(&serde_json::to_vec(value)?)?;
    file.sync_all()?;
    // The request is never sent until its intent has reached stable storage.
    #[cfg(unix)]
    std::fs::File::open(
        path.parent()
            .ok_or_else(|| failed("journal has no parent"))?,
    )?
    .sync_all()?;
    Ok(())
}
#[derive(Clone)]
struct Operation {
    sequence: u64,
    method: String,
    envelope: Value,
    id: Option<String>,
    attempt: u8,
}

const MAX_ATTACH_ATTEMPTS: u8 = 4;

impl Operation {
    fn can_retry_attach(&self, receipt: &Value) -> bool {
        self.method == "views.attach"
            && self.attempt < MAX_ATTACH_ATTEMPTS
            && receipt["kind"] == "attach"
            && receipt["state"] == "failed"
            && receipt["cancelled"] == false
            && receipt["committed_state"] == "not-committed"
            && serde_json::from_value::<ManagementError>(receipt["error"].clone())
                .is_ok_and(|error| error.is_catalog_contention())
    }
}

// Only the generation is stable for a view version. Readiness, membership and
// input epochs can change without a version change and must come from each RPC.
struct QueryPin {
    version: u64,
    generation: Value,
}

fn managed_allocation(hello: &Value) -> Result<u64, Error> {
    if hello["storage"] != "managed"
        || hello["profile"] != super::profile()
        || ![
            "versioned-views",
            "instance-owner-guards",
            "operation-replay",
            "private-rpc-authentication",
            "host-owner-lifetime",
            "file-fuzzy",
            "file-glob",
            "file-pages",
            "request-cancellation",
        ]
        .iter()
        .all(|capability| {
            hello["capabilities"]
                .as_array()
                .is_some_and(|caps| caps.iter().any(|value| value == *capability))
        })
    {
        return Err(failed("unsupported managed search protocol"));
    }
    hello["allocation"]["version"]
        .as_u64()
        .ok_or_else(|| failed("invalid managed allocation"))
}

pub(super) struct Session {
    process: Arc<process::Server>,
    root: PathBuf,
    queue_items: usize,
    journal: PathBuf,
    bootstrap: String,
    claim: Mutex<Option<Value>>,
    holder: Mutex<Option<process::Owner>>,
    lease: String,
    view: OnceLock<String>,
    query_pin: Mutex<Option<Arc<QueryPin>>>,
    pending: Mutex<Option<Operation>>,
    sequence: AtomicU64,
    // Content work is serialized per registration; filenames do not acquire this gate.
    content: Mutex<()>,
    closed: AtomicBool,
    retiring: AtomicBool,
}
impl Session {
    pub(super) fn open(
        process: Arc<process::Server>,
        executable: &Executable,
        root: &Path,
        revision: &str,
        cancellation: &CancellationToken,
        lifetime: impl Send + 'static,
    ) -> Result<Arc<Self>, Error> {
        // Negotiate once per attachment, before creating owner state. A pooled
        // server may have a newer allocation than it had at startup.
        let deadline = Instant::now() + super::TIMEOUT;
        let hello = process.rpc("hello", json!({}), cancellation, deadline)?;
        let allocation = managed_allocation(&hello)?;
        let bootstrap = token();
        let journal = process.index().join("clients").join(&bootstrap);
        std::fs::create_dir_all(&journal)?;
        persist(&journal.join("bootstrap.json"), &json!({"token":bootstrap}))?;
        let session = Arc::new(Self {
            process,
            root: root.into(),
            // Without a hint limit, refresh the whole view.
            queue_items: hello["policy"]["policy"]["work"]["queue_items"]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .unwrap_or_default(),
            journal,
            bootstrap,
            claim: Mutex::new(None),
            holder: Mutex::new(None),
            lease: token(),
            view: OnceLock::new(),
            query_pin: Mutex::new(None),
            pending: Mutex::new(None),
            sequence: AtomicU64::new(1),
            content: Mutex::new(()),
            closed: AtomicBool::new(false),
            retiring: AtomicBool::new(false),
        });
        let result = session.initialize(executable, revision, allocation, cancellation, deadline);
        if let Err(error) = result {
            session.retire(lifetime);
            return Err(error);
        }
        Ok(session)
    }
    fn initialize(
        &self,
        executable: &Executable,
        revision: &str,
        allocation: u64,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let prepared = self.process.rpc(
            "owners.prepare",
            json!({"token":self.bootstrap,"ash_parent":true}),
            cancellation,
            deadline,
        )?;
        let claim = prepared
            .get("claim")
            .cloned()
            .ok_or_else(|| failed("missing managed owner claim"))?;
        let (namespace, instance) = self.process.managed_identity()?;
        if claim["namespace"] != namespace
            || claim["instance"] != instance
            || claim["owner"].as_str().is_none_or(str::is_empty)
        {
            return Err(failed("managed owner identity changed"));
        }
        *self.claim.lock().unwrap_or_else(|e| e.into_inner()) = Some(claim.clone());
        let claim_path = self.journal.join("claim.json");
        persist(&claim_path, &claim)?;
        let holder = process::Owner::start(executable, &claim_path, cancellation, deadline)?;
        *self.holder.lock().unwrap_or_else(|e| e.into_inner()) = Some(holder);
        self.process.rpc(
            "owners.register",
            json!({"claim":claim}),
            cancellation,
            deadline,
        )?;
        let current = self.attached_root(cancellation, deadline)?;
        let acceptance = current
            .as_ref()
            .filter(|current| current["active"] == true)
            .map(|current| json!({"view":current["view"],"version":current["version"]}));
        let request = json!({"root":self.root,"revision":if acceptance.is_some(){None}else{Some(revision)},
            "profile":super::profile(),"lease":self.lease,"owner":self.owner()?,
            "accept_current":acceptance,"migratable":true,"allocation_version":allocation});
        let mut operation = self.prepare("views.attach", request)?;
        // Keep intent available to cancellation cleanup before any RPC can commit it.
        *self.pending.lock().unwrap_or_else(|e| e.into_inner()) = Some(operation.clone());
        loop {
            let receipt = self.next_receipt(&mut operation, cancellation, deadline)?;
            self.terminal_error(&receipt)?;
            if let Some(view) = receipt["progress"]["view"]
                .as_str()
                .or_else(|| receipt["result"]["current"]["id"].as_str())
            {
                if self.view.get_or_init(|| view.to_owned()) != view {
                    return Err(failed("managed attachment changed view"));
                }
                // The observer and original root are installed before content construction.
                match self.rpc("status", json!({}), cancellation, deadline) {
                    Ok(_) => return Ok(()),
                    Err(Error::NotReady(_)) => {}
                    Err(error) => return Err(error),
                }
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    fn attached_root(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Option<Value>, Error> {
        match self
            .process
            .rpc("lookup", json!({"root":self.root}), cancellation, deadline)
        {
            Ok(current) => Ok(Some(current)),
            Err(Error::Management(error))
                if error.category == Category::Busy
                    && error.reason_code == "worktree-not-attached"
                    && error.retryable
                    && error.committed_state == Commitment::NotCommitted =>
            {
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }
    fn owner(&self) -> Result<String, Error> {
        self.claim
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|v| v["owner"].as_str())
            .map(str::to_owned)
            .ok_or_else(|| failed("managed owner is unavailable"))
    }
    fn prepare(&self, method: &str, request: Value) -> Result<Operation, Error> {
        let sequence = self.sequence.fetch_add(1, Ordering::Relaxed);
        let envelope = json!({"token":{"scope":self.owner()?,"sequence":sequence,"token":token()},"request":request});
        persist(
            &self.journal.join(format!("{sequence}.request.json")),
            &json!({"method":method,"params":envelope}),
        )?;
        Ok(Operation {
            sequence,
            method: method.into(),
            envelope,
            id: None,
            attempt: 1,
        })
    }
    fn validate_receipt(&self, op: &Operation, receipt: &Value) -> Result<(), Error> {
        let (_, instance) = self.process.managed_identity()?;
        if receipt["token"] != op.envelope["token"]
            || receipt["request"] != op.envelope["request"]
            || receipt["instance"] != instance
            || receipt["id"].as_str().is_none_or(str::is_empty)
            || op.id.as_ref().is_some_and(|id| receipt["id"] != *id)
            || !matches!(
                receipt["state"].as_str(),
                Some(
                    "accepted"
                        | "preparing"
                        | "committed"
                        | "completed"
                        | "cancelling"
                        | "cancelled"
                        | "failed"
                )
            )
        {
            return Err(failed("invalid managed operation receipt"));
        }
        Ok(())
    }
    fn submit(
        &self,
        op: &mut Operation,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Value, Error> {
        let receipt = self
            .process
            .rpc(&op.method, op.envelope.clone(), cancellation, deadline)?;
        self.validate_receipt(op, &receipt)?;
        op.id = receipt["id"].as_str().map(str::to_owned);
        Ok(receipt)
    }
    fn inspect(
        &self,
        op: &Operation,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Value, Error> {
        let receipt = if let Some(id) = &op.id {
            self.process.rpc(
                "operations.inspect",
                json!({"id":id}),
                cancellation,
                deadline,
            )?
        } else {
            self.process.rpc(
                "operations.lookup",
                op.envelope["token"].clone(),
                cancellation,
                deadline,
            )?
        };
        self.validate_receipt(op, &receipt)?;
        Ok(receipt)
    }
    fn terminal_error(&self, receipt: &Value) -> Result<(), Error> {
        if matches!(receipt["state"].as_str(), Some("failed" | "cancelled")) {
            let error: ManagementError = serde_json::from_value(receipt["error"].clone())?;
            return Err(Error::Management(error));
        }
        Ok(())
    }
    fn same_attach_target(
        &self,
        op: &Operation,
        receipt: &Value,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<bool, Error> {
        let request = &op.envelope["request"];
        let accepted = &request["accept_current"];
        let progress = &receipt["progress"];
        let Some(current) = self.attached_root(cancellation, deadline)? else {
            return Ok(accepted.is_null()
                && self.view.get().is_none()
                && progress["view"].is_null());
        };
        if current["active"] != true
            || current["generation"]["profile"] != request["profile"]
            || self.view.get().is_some_and(|id| current["view"] != *id)
            || (!progress["view"].is_null() && current["view"] != progress["view"])
        {
            return Ok(false);
        }
        if !accepted.is_null() {
            return Ok(
                current["view"] == accepted["view"] && current["version"] == accepted["version"]
            );
        }
        // An initial attach can leave a lease on a pending, uncommitted view.
        let view = self.process.rpc(
            "views.recover",
            json!({"id":current["view"]}),
            cancellation,
            deadline,
        )?;
        Ok(view["version"] == 1
            && view["committed"] == false
            && view["active"] == true
            && view["pending"]["commit"] == request["revision"])
    }
    fn next_receipt(
        &self,
        op: &mut Operation,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Value, Error> {
        loop {
            check(cancellation, deadline)?;
            let receipt = if op.id.is_none() {
                // Lost submission responses must replay the original persisted token.
                let receipt = self.submit(op, cancellation, deadline)?;
                *self.pending.lock().unwrap_or_else(|e| e.into_inner()) = Some(op.clone());
                receipt
            } else {
                match std::fs::read(self.journal.join(format!("{}.result.json", op.sequence))) {
                    Ok(bytes) => {
                        let receipt = serde_json::from_slice(&bytes)?;
                        self.validate_receipt(op, &receipt)?;
                        receipt
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        self.inspect(op, cancellation, deadline)?
                    }
                    Err(error) => return Err(error.into()),
                }
            };
            if !op.can_retry_attach(&receipt)
                || !self.same_attach_target(op, &receipt, cancellation, deadline)?
            {
                return Ok(receipt);
            }

            // A failed token always replays its terminal receipt. Keep the old
            // journal recoverable until the identical intent has a new token.
            self.acknowledge(op, &receipt, cancellation, deadline)?;
            std::thread::sleep(
                Duration::from_millis(25).min(deadline.saturating_duration_since(Instant::now())),
            );
            check(cancellation, deadline)?;
            let mut next = self.prepare(&op.method, op.envelope["request"].clone())?;
            next.attempt = op.attempt + 1;
            *self.pending.lock().unwrap_or_else(|e| e.into_inner()) = Some(next.clone());
            self.remove_journal(op);
            *op = next;
        }
    }
    fn acknowledge(
        &self,
        op: &Operation,
        receipt: &Value,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let result_path = self.journal.join(format!("{}.result.json", op.sequence));
        if !result_path.exists() {
            persist(&result_path, receipt)?;
        }
        loop {
            check(cancellation, deadline)?;
            match self.process.rpc(
                "operations.acknowledge",
                json!({"scope":self.owner()?,"through":op.sequence}),
                cancellation,
                deadline,
            ) {
                // Terminal publication precedes release of the worker's result guard.
                // Retry only this explicit, uncommitted acknowledgment contention.
                Err(Error::Management(error))
                    if error.category == Category::Busy
                        && error.retryable
                        && error.committed_state == Commitment::NotCommitted
                        && matches!(
                            error.reason_code.as_str(),
                            "operation-result-still-in-use"
                                | "operation-still-protects-preparation"
                        ) =>
                {
                    std::thread::sleep(Duration::from_millis(25));
                }
                result => {
                    result?;
                    break;
                }
            }
        }
        Ok(())
    }
    fn remove_journal(&self, op: &Operation) {
        let _ = std::fs::remove_file(self.journal.join(format!("{}.request.json", op.sequence)));
        let _ = std::fs::remove_file(self.journal.join(format!("{}.result.json", op.sequence)));
    }
    fn finish(
        &self,
        mut op: Operation,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Value, Error> {
        loop {
            let receipt = self.next_receipt(&mut op, cancellation, deadline)?;
            if matches!(
                receipt["state"].as_str(),
                Some("completed" | "failed" | "cancelled")
            ) {
                self.acknowledge(&op, &receipt, cancellation, deadline)?;
                let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                if pending
                    .as_ref()
                    .is_some_and(|pending| pending.sequence == op.sequence)
                {
                    pending.take();
                }
                drop(pending);
                self.remove_journal(&op);
                self.terminal_error(&receipt)?;
                return Ok(receipt["result"].clone());
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    fn await_pending(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let operation = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(operation) = operation {
            self.finish(operation, cancellation, deadline)?;
        }
        Ok(())
    }
    pub(super) fn view_id(&self) -> Result<&str, Error> {
        self.view
            .get()
            .map(String::as_str)
            .ok_or_else(|| failed("missing managed view"))
    }
    pub(super) fn lookup(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Value, Error> {
        let value =
            self.process
                .rpc("lookup", json!({"root":self.root}), cancellation, deadline)?;
        if dunce::simplified(&serde_json::from_value::<PathBuf>(value["root"].clone())?)
            != self.root
            || value["version"].as_u64().is_none()
            || value["generation"]["profile"] != super::profile()
            || value["view"] != self.view_id()?
        {
            return Err(failed("managed view identity changed"));
        }
        Ok(value)
    }
    fn query_pin(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Arc<QueryPin>, Error> {
        if let Some(pin) = self
            .query_pin
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            return Ok(pin);
        }
        // Never hold the lock across socket I/O. Another reader may have
        // already installed a newer pin while this lookup was in flight.
        let mut value = self.lookup(cancellation, deadline)?;
        let pin = Arc::new(QueryPin {
            version: value["version"].as_u64().expect("validated view version"),
            generation: value["generation"].take(),
        });
        let mut cached = self.query_pin.lock().unwrap_or_else(|e| e.into_inner());
        Ok(Arc::clone(cached.get_or_insert(pin)))
    }
    pub(super) fn rpc(
        &self,
        method: &str,
        query: Value,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Value, Error> {
        let view = self.view_id()?;
        let mut retries = 2;
        loop {
            let pin = self.query_pin(cancellation, deadline)?;
            let params = json!({
                "root": self.root, "view": view,
                "expected_version": pin.version, "query": query,
            });
            let value = match self.process.rpc(method, params, cancellation, deadline) {
                Err(Error::Management(error))
                    if error.category == Category::StaleVersion
                        && error.committed_state == Commitment::NotCommitted =>
                {
                    let mut cached = self.query_pin.lock().unwrap_or_else(|e| e.into_inner());
                    if cached.as_ref().is_some_and(|p| Arc::ptr_eq(p, &pin)) {
                        cached.take();
                    }
                    if retries == 0 {
                        return Err(Error::Management(error));
                    }
                    retries -= 1;
                    continue;
                }
                result => result?,
            };
            if dunce::simplified(&serde_json::from_value::<PathBuf>(value["root"].clone())?)
                != self.root
                || value["view"] != view
                || value["version"] != pin.version
                || value["generation"] != pin.generation
            {
                return Err(failed("managed query publication changed"));
            }
            // A watcher can invalidate an eventual view between admission and pinning.
            if method == "search" && value["lagging"] == true {
                return Err(Error::NotReady("search index is catching up".into()));
            }
            if method != "status" {
                let readiness = if method.starts_with("files/") {
                    "files_ready"
                } else {
                    "ready"
                };
                if value[readiness] != true || value["epoch"].as_u64().is_none() {
                    return Err(failed("managed query is not ready"));
                }
            }
            return Ok(value);
        }
    }
    pub(super) fn status(&self, cancellation: &CancellationToken) -> Result<Status, Error> {
        let value = self.rpc(
            "status",
            json!({}),
            cancellation,
            Instant::now() + super::TIMEOUT,
        )?;
        if let Some(error) = value["status"]["error"].as_object() {
            return Err(Error::Management(serde_json::from_value(Value::Object(
                error.clone(),
            ))?));
        }
        Ok(Status {
            indexed_file_count: value["num_files"]
                .as_u64()
                .ok_or_else(|| failed("invalid managed file count"))?
                as usize,
            indexing: value["reconcile_running"]
                .as_bool()
                .ok_or_else(|| failed("invalid managed reconciliation status"))?,
            ready: value["ready"]
                .as_bool()
                .ok_or_else(|| failed("invalid managed readiness"))?,
            watcher_active: value["watch_mode"] == "native",
            files_ready: value["files_ready"]
                .as_bool()
                .ok_or_else(|| failed("invalid managed filename readiness"))?,
            file_count: value["file_count"]
                .as_u64()
                .ok_or_else(|| failed("invalid managed filename count"))?
                as usize,
        })
    }
    fn content(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<MutexGuard<'_, ()>, Error> {
        loop {
            check(cancellation, deadline)?;
            match self.content.try_lock() {
                Ok(guard) => return Ok(guard),
                Err(TryLockError::Poisoned(error)) => return Ok(error.into_inner()),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(25)),
            }
        }
    }
    /// Serialize with local rebuilds and recover interrupted operations before a warm query.
    pub(super) fn synchronize_content(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let _content = self.content(cancellation, deadline)?;
        self.await_pending(cancellation, deadline)
    }
    pub(super) fn wait_ready(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let _content = self.content(cancellation, deadline)?;
        self.await_pending(cancellation, deadline)?;
        self.wait_reconciled(cancellation, deadline, 0)
    }
    fn wait_reconciled(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
        epoch: u64,
    ) -> Result<(), Error> {
        loop {
            check(cancellation, deadline)?;
            let status = self.rpc("status", json!({}), cancellation, deadline)?;
            if let Some(error) = status["status"]["error"].as_object() {
                return Err(Error::Management(serde_json::from_value(Value::Object(
                    error.clone(),
                ))?));
            }
            if status["ready"] == true
                && status["epoch"].as_u64().is_some_and(|value| value >= epoch)
            {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    pub(super) fn refresh(
        &self,
        changed: &[PathBuf],
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let _content = self.content(cancellation, deadline)?;
        self.await_pending(cancellation, deadline)?;
        let pin = self.lookup(cancellation, deadline)?;
        // Managed invalidation bounds hint count by its work queue. A larger Ash batch
        // becomes one full invalidation rather than failing every subsequent query.
        let full = changed.is_empty() || changed.len() > self.queue_items;
        let changed = if full { &[][..] } else { changed };
        let response=self.process.rpc("views.invalidate",json!({"view":pin["view"],"expected_version":pin["version"],"owner":self.owner()?,"changed":changed,"full":full}),cancellation,deadline)?;
        let epoch = response["input_epoch"]
            .as_u64()
            .ok_or_else(|| failed("invalid managed invalidation epoch"))?;
        self.wait_reconciled(cancellation, deadline, epoch)
    }
    pub(super) fn rebuild(
        &self,
        executable: &Executable,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let _content = self.content(cancellation, deadline)?;
        self.await_pending(cancellation, deadline)?;
        let pin = self.lookup(cancellation, deadline)?;
        let revision = executable
            .identity(&self.root, cancellation)?
            .revision
            .ok_or_else(|| failed("managed worktree has no commit"))?;
        let hello = self
            .process
            .rpc("hello", json!({}), cancellation, deadline)?;
        let allocation = managed_allocation(&hello)?;
        let (method, request) = if pin["commit"] != revision {
            (
                "views.advance",
                json!({"view":pin["view"],"root":self.root,"expected_version":pin["version"],"target_commit":revision,"profile":super::profile(),"owner":self.owner()?,"allocation_version":allocation}),
            )
        } else {
            (
                "views.refresh",
                json!({"view":pin["view"],"expected_version":pin["version"],"owner":self.owner()?,"allocation_version":allocation}),
            )
        };
        let operation = self.prepare(method, request)?;
        *self.pending.lock().unwrap_or_else(|e| e.into_inner()) = Some(operation.clone());
        self.finish(operation, cancellation, deadline)?;
        Ok(())
    }
    pub(super) fn close(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        if self.closed.load(Ordering::Acquire) {
            return Ok(());
        }
        let _content = self.content(cancellation, deadline)?;
        if self.process.is_stopped()? {
            self.closed.store(true, Ordering::Release);
            return Ok(());
        }
        if self
            .claim
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_none()
        {
            let prepared = self.process.rpc(
                "owners.prepare",
                json!({"token":self.bootstrap,"ash_parent":true}),
                cancellation,
                deadline,
            )?;
            *self.claim.lock().unwrap_or_else(|e| e.into_inner()) = Some(prepared["claim"].clone());
        }
        let claim = self
            .claim
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| failed("missing managed owner"))?;
        // Closing the owner first fences a late, disconnected lifecycle request. It also
        // cancels accepted work without accidentally starting an intent just to clean it up.
        self.process.rpc(
            "owners.release",
            json!({"claim":claim}),
            cancellation,
            deadline,
        )?;
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(operation) = pending {
            loop {
                check(cancellation, deadline)?;
                let receipt = self.process.rpc(
                    "operations.lookup",
                    operation.envelope["token"].clone(),
                    cancellation,
                    deadline,
                )?;
                if receipt.is_null() {
                    break;
                }
                self.validate_receipt(&operation, &receipt)?;
                if matches!(
                    receipt["state"].as_str(),
                    Some("completed" | "failed" | "cancelled")
                ) {
                    let path = self
                        .journal
                        .join(format!("{}.result.json", operation.sequence));
                    if !path.exists() {
                        persist(&path, &receipt)?;
                    }
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            self.pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take();
        }
        loop {
            check(cancellation, deadline)?;
            match self.process.rpc(
                "views.detach",
                json!({"owner":self.owner()?,"lease":self.lease}),
                cancellation,
                deadline,
            ) {
                Ok(value)
                    if value["root_handles_released"] == true
                        || value["remaining_leases"].as_u64().is_some_and(|n| n > 0) =>
                {
                    break;
                }
                Ok(_) => std::thread::sleep(Duration::from_millis(25)),
                Err(Error::Management(error)) if error.reason_code == "lease-not-found" => break,
                Err(error) => return Err(error),
            }
        }
        self.holder.lock().unwrap_or_else(|e| e.into_inner()).take();
        self.closed.store(true, Ordering::Release);
        // A new daemon instance uses fresh owners and tokens; terminal acknowledged intent
        // is no longer needed once every lease and root read has drained.
        std::fs::remove_dir_all(&self.journal)?;
        Ok(())
    }
    pub(super) fn retire(self: &Arc<Self>, lifetime: impl Send + 'static) {
        if self.retiring.swap(true, Ordering::AcqRel) {
            return;
        }
        let session = Arc::clone(self);
        std::thread::spawn(move || {
            let _lifetime = lifetime;
            let token = CancellationSource::new().token();
            if session
                .close(&token, Instant::now() + super::INDEX_TIMEOUT)
                .is_err()
            {
                while session.process.stop().is_err() {
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        });
    }
}

#[cfg(test)]
#[path = "managed_tests.rs"]
mod tests;
