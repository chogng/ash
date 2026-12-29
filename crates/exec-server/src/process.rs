//! RPC operation identity and retention over the shared process session owner.
use crate::execution::CommandExecutionAuthority;
use crate::execution::CommandInput;
use crate::execution::CommandRequest;
use crate::execution::CommandSessionCursor;
use crate::execution::CommandSessionId;
use crate::execution::CommandSessionOptions;
use crate::execution::CommandSessionOutput;
use crate::execution::CommandSessionStatus;
use crate::execution::CommandTerminalSize;
use crate::execution::ExecutionError;
use crate::execution::ExecutionLimits;
use crate::execution::ProcessExecutor;
use crate::execution::ProcessSessionOwner;
use ash_async_utils::CancellationSource;
use ash_file_access::Grant;
use ash_file_access::Permission;
use ash_sandboxing::SandboxBackend;
use ash_sandboxing::SandboxBackends;
use ash_sandboxing::SandboxPolicy;
use exec_server_protocol::ExecError;
use exec_server_protocol::FileAccess;
use exec_server_protocol::NetworkAccess;
use exec_server_protocol::Output;
use exec_server_protocol::ProcessRead;
use exec_server_protocol::ProcessSnapshot;
use exec_server_protocol::ProcessStart;
use exec_server_protocol::ProcessState;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const MAX_RECORDS: usize = 1024;
const MAX_ACTIVE: usize = 32;
const RETENTION: Duration = Duration::from_secs(3600);

pub(crate) struct Processes {
    requirements: ash_config::PermissionRequirements,
    grant: Grant,
    policy: SandboxPolicy,
    executor: Arc<ProcessExecutor<SandboxBackends>>,
    packages: crate::service_package::ServicePackages,
    records: Mutex<HashMap<String, Arc<Record>>>,
    workers: Mutex<Vec<thread::JoinHandle<()>>>,
}
struct Record {
    request: ProcessStart,
    constraints: exec_server_protocol::ExecutionConstraints,
    network: Arc<crate::network_approval::NetworkApprovals>,
    cancellation: CancellationSource,
    state: Mutex<LaunchState>,
    launched: Condvar,
    finished: Mutex<Option<Instant>>,
    last_read: Mutex<Instant>,
}
// Only preparation failures lack a process session. Running and completed process data live
// exclusively in ProcessExecutor; this table owns RPC idempotency and expiration.
#[derive(Clone)]
enum LaunchState {
    Starting,
    Session(CommandSessionId),
    Rejected(ProcessState),
}
impl Processes {
    pub(crate) fn cancel_all(&self) -> Result<(), ExecError> {
        for record in self.records.lock().map_err(|_| ExecError::Busy)?.values() {
            record.cancellation.cancel();
        }
        Ok(())
    }

    pub(crate) fn has_active(&self) -> Result<bool, ExecError> {
        let records = self.records.lock().map_err(|_| ExecError::Busy)?;
        for record in records.values() {
            if record
                .finished
                .lock()
                .map_err(|_| ExecError::Busy)?
                .is_none()
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn new(
        grant: Grant,
        access: FileAccess,
        network: NetworkAccess,
        backend: Arc<dyn SandboxBackend>,
        requirements: ash_config::PermissionRequirements,
        tcp_upstream_proxy: Option<network_proxy::TcpUpstreamProxy>,
    ) -> Self {
        let policy = SandboxPolicy::new(
            match access {
                FileAccess::ReadOnly => ash_sandboxing::FileSystemAccess::ReadOnly,
                FileAccess::ReadWrite => ash_sandboxing::FileSystemAccess::DirectoryWrite,
            },
            match network {
                NetworkAccess::Denied => ash_sandboxing::NetworkAccess::Denied,
                NetworkAccess::Allowed => ash_sandboxing::NetworkAccess::Allowed,
                NetworkAccess::Managed => ash_sandboxing::NetworkAccess::Managed,
            },
        );
        let executor = Arc::new(
            ProcessExecutor::new(
                grant.dir().clone(),
                SandboxBackends::new(vec![("host", backend)]),
                ExecutionLimits {
                    timeout: Duration::from_secs(60),
                    max_output_bytes: exec_server_protocol::MAX_OUTPUT_BYTES,
                },
            )
            .with_tcp_upstream_proxy(tcp_upstream_proxy),
        );
        Self {
            requirements,
            grant,
            policy,
            executor,
            packages: Default::default(),
            records: Mutex::new(HashMap::new()),
            workers: Mutex::new(Vec::new()),
        }
    }
    fn with_service_authority<T>(
        &self,
        request: &ProcessStart,
        constraints: &exec_server_protocol::ExecutionConstraints,
        operation: impl FnOnce() -> Result<T, ExecError>,
    ) -> Result<T, ExecError> {
        // A narrower client envelope cannot turn a writable host into a service host.
        if self.policy.file_system() != ash_sandboxing::FileSystemAccess::ReadOnly
            || !matches!(
                request.input,
                exec_server_protocol::ProcessInput::IsolatedStdio { .. }
            )
        {
            return Err(ExecError::PermissionDenied);
        }
        let read = self
            .grant
            .authorize(Permission::ReadFiles)
            .map_err(|_| ExecError::PermissionDenied)?
            .constrained_by(&constraints.path_policy()?);
        // The entry is package-relative. Resolving against the grant directory
        // would require a preinstalled copy and inspect unrelated workspace files.
        let entry = request
            .program
            .strip_prefix("./")
            .ok_or(ExecError::InvalidInput)?;
        if !read.path_policy().allows(
            std::path::Path::new(entry),
            ash_file_access::PathOperation::Read,
        ) {
            return Err(ExecError::PermissionDenied);
        }
        read.execute(read.subject(), read.dir(), Permission::ReadFiles, operation)
            .map_err(|_| ExecError::PermissionDenied)?
    }

    pub(crate) fn transfer_package(
        &self,
        start: ProcessStart,
        transfer: exec_server_protocol::ServicePackageTransfer,
        constraints: &exec_server_protocol::ExecutionConstraints,
    ) -> Result<bool, ExecError> {
        start.validate()?;
        constraints.validate()?;
        // The cache must never be reachable via the host's workspace file API.
        if matches!(
            transfer,
            exec_server_protocol::ServicePackageTransfer::Begin
        ) && std::env::temp_dir()
            .canonicalize()
            .map_err(|_| ExecError::Io)?
            .starts_with(self.grant.dir().canonical_path())
        {
            return Err(ExecError::PermissionDenied);
        }
        let execute = self
            .grant
            .authorize(Permission::ExecuteCommands)
            .map_err(|_| ExecError::PermissionDenied)?;
        execute
            .execute(
                execute.subject(),
                execute.dir(),
                Permission::ExecuteCommands,
                || {
                    self.with_service_authority(&start, constraints, || {
                        self.packages.transfer(start.clone(), transfer, constraints)
                    })
                },
            )
            .map_err(|_| ExecError::PermissionDenied)?
    }

    pub fn start(
        &self,
        request: ProcessStart,
        constraints: &exec_server_protocol::ExecutionConstraints,
    ) -> Result<ProcessSnapshot, ExecError> {
        request.validate()?;
        constraints.validate()?;
        let authorization = self
            .grant
            .authorize(Permission::ExecuteCommands)
            .map_err(|_| ExecError::PermissionDenied)?;
        let (dir, package) =
            if let exec_server_protocol::ProcessInput::IsolatedStdio { sha256 } = request.input {
                let (dir, lease) = self.with_service_authority(&request, constraints, || {
                    self.packages
                        .acquire(sha256, std::path::Path::new(&request.program))
                })?;
                (dir, Some(lease))
            } else {
                (self.grant.dir().clone(), None)
            };
        let service = package.is_some();
        let mut records = self.records.lock().map_err(|_| ExecError::Busy)?;
        records.retain(|_, record| {
            let expired = record
                .finished
                .lock()
                .map(|at| at.is_some_and(|at| at.elapsed() >= RETENTION))
                .unwrap_or(false);
            if expired && let Ok(LaunchState::Session(id)) = record.state.lock().as_deref() {
                let _ = self.executor.release_session(&record.owner(), id);
            }
            !expired
        });
        if let Some(record) = records.get(&request.operation_id) {
            if record.request != request || &record.constraints != constraints {
                return Err(ExecError::Conflict);
            }
            return self.snapshot(record, 0, 0, Duration::ZERO);
        }
        if records.len() >= MAX_RECORDS
            || records
                .values()
                .filter(|r| r.finished.lock().map(|at| at.is_none()).unwrap_or(true))
                .count()
                >= MAX_ACTIVE
        {
            return Err(ExecError::Busy);
        }
        let record = Arc::new(Record {
            request: request.clone(),
            constraints: constraints.clone(),
            network: Arc::new(crate::network_approval::NetworkApprovals::new(
                request.operation_id.clone(),
                self.requirements.clone(),
            )),
            cancellation: CancellationSource::new(),
            state: Mutex::new(LaunchState::Starting),
            launched: Condvar::new(),
            finished: Mutex::new(None),
            last_read: Mutex::new(Instant::now()),
        });
        let worker = record.clone();
        let executor = self.executor.clone();
        let policy = ash_sandboxing::SandboxPolicy::new(
            if self.policy.file_system() == ash_sandboxing::FileSystemAccess::ReadOnly
                || constraints.command_access == FileAccess::ReadOnly
            {
                ash_sandboxing::FileSystemAccess::ReadOnly
            } else {
                self.policy.file_system()
            },
            if self.policy.network() == ash_sandboxing::NetworkAccess::Denied
                || constraints.network == NetworkAccess::Denied
            {
                ash_sandboxing::NetworkAccess::Denied
            } else if constraints.network == NetworkAccess::Managed {
                ash_sandboxing::NetworkAccess::Managed
            } else {
                self.policy.network()
            },
        );
        let policy = if service {
            SandboxPolicy::new(
                ash_sandboxing::FileSystemAccess::ReadOnly,
                ash_sandboxing::NetworkAccess::Denied,
            )
            .with_isolated_service(
                ash_sandboxing::ServiceLimits::from_host()
                    .map_err(|_| ExecError::PermissionDenied)?,
            )
        } else {
            policy
        };
        let access = if policy.file_system() == ash_sandboxing::FileSystemAccess::ReadOnly {
            ash_sandboxing::SandboxDirAccess::ReadOnly
        } else {
            ash_sandboxing::SandboxDirAccess::ReadWrite
        };
        let rules = constraints
            .paths
            .iter()
            .filter(|rule| rule.access != ash_file_access::PathAccess::ReadWrite)
            .map(|rule| {
                ash_sandboxing::SandboxPathRule::pattern(
                    dir.clone(),
                    rule.pattern.clone(),
                    match rule.access {
                        ash_file_access::PathAccess::Denied => {
                            ash_sandboxing::SandboxPathAccess::Denied
                        }
                        ash_file_access::PathAccess::ReadOnly
                        | ash_file_access::PathAccess::ReadWrite => {
                            ash_sandboxing::SandboxPathAccess::ReadOnly
                        }
                    },
                    ash_sandboxing::PatternMatchTiming::Continuous,
                )
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| ExecError::PermissionDenied)?;
        let scope = ash_sandboxing::SandboxScope::new(
            dir.clone(),
            vec![ash_sandboxing::SandboxDirGrant::new(dir, access)],
            vec![],
        )
        .and_then(|scope| {
            scope
                .with_host_read(if service {
                    ash_sandboxing::HostReadScope::Minimal
                } else {
                    match constraints.host_read {
                        ash_file_access::HostReadAccess::Host => {
                            ash_sandboxing::HostReadScope::Host
                        }
                        ash_file_access::HostReadAccess::GrantedRoots => {
                            ash_sandboxing::HostReadScope::Minimal
                        }
                    }
                })
                .with_path_rules(rules)
        })
        .map_err(|_| ExecError::PermissionDenied)?;
        records.insert(request.operation_id, record.clone());
        let handle = thread::Builder::new()
            .name("exec-process".into())
            .spawn(move || {
                let _package_lease = package;
                let result = authorization.execute(
                    authorization.subject(),
                    authorization.dir(),
                    Permission::ExecuteCommands,
                    || run(&worker, &executor, policy, &scope),
                );
                if result.is_err() {
                    worker.reject("execution permission revoked".into());
                }
            });
        match handle {
            Ok(handle) => {
                let mut workers = self.workers.lock().unwrap_or_else(|e| e.into_inner());
                let mut i = 0;
                while i < workers.len() {
                    if workers[i].is_finished() {
                        let _ = workers.swap_remove(i).join();
                    } else {
                        i += 1;
                    }
                }
                workers.push(handle);
            }
            Err(_) => record.reject("could not start execution worker".into()),
        }
        self.snapshot(&record, 0, 0, Duration::ZERO)
    }
    fn snapshot(
        &self,
        record: &Record,
        stdout: u64,
        stderr: u64,
        wait: Duration,
    ) -> Result<ProcessSnapshot, ExecError> {
        let deadline = Instant::now() + wait;
        let state = record.state.lock().map_err(|_| ExecError::Busy)?;
        let (state, _) = record
            .launched
            .wait_timeout_while(state, wait, |state| matches!(state, LaunchState::Starting))
            .map_err(|_| ExecError::Busy)?;
        let launch = state.clone();
        drop(state);
        let (state, out, err) = match launch {
            LaunchState::Session(id) => {
                let update = self
                    .executor
                    .read_session(
                        &record.owner(),
                        &id,
                        CommandSessionCursor { stdout, stderr },
                        deadline.saturating_duration_since(Instant::now()),
                    )
                    .map_err(|_| ExecError::InvalidInput)?;
                (
                    process_state(update.status),
                    output(update.stdout),
                    output(update.stderr),
                )
            }
            state => {
                if stdout != 0 || stderr != 0 {
                    return Err(ExecError::InvalidInput);
                }
                let state = match state {
                    LaunchState::Starting => ProcessState::Running,
                    LaunchState::Rejected(state) => state,
                    _ => unreachable!(),
                };
                (
                    state,
                    Output {
                        text: String::new(),
                        next_cursor: 0,
                        gap: false,
                    },
                    Output {
                        text: String::new(),
                        next_cursor: 0,
                        gap: false,
                    },
                )
            }
        };
        Ok(ProcessSnapshot {
            operation_id: record.request.operation_id.clone(),
            state,
            stdout: out,
            stderr: err,
        })
    }
    pub fn read(&self, request: &ProcessRead) -> Result<ProcessSnapshot, ExecError> {
        if request.wait_millis > exec_server_protocol::MAX_READ_WAIT_MILLIS {
            return Err(ExecError::InvalidInput);
        }
        let record = self.record(&request.operation_id)?;
        *record.last_read.lock().map_err(|_| ExecError::Busy)? = Instant::now();
        self.snapshot(
            record.as_ref(),
            request.stdout_cursor,
            request.stderr_cursor,
            Duration::from_millis(request.wait_millis),
        )
    }
    pub(crate) fn network_requests(
        &self,
        operation: &str,
    ) -> Result<Vec<exec_server_protocol::ProcessNetworkRequest>, ExecError> {
        self.record(operation)?.network.requests()
    }

    pub(crate) fn resolve_network(
        &self,
        operation: &str,
        request_id: &str,
        allow: bool,
    ) -> Result<(), ExecError> {
        self.record(operation)?.network.respond(request_id, allow)
    }

    pub fn cancel(&self, id: &str) -> Result<ProcessSnapshot, ExecError> {
        let record = self.record(id)?;
        record.cancellation.cancel();
        self.snapshot(&record, 0, 0, Duration::ZERO)
    }
    pub fn write(&self, id: &str, bytes: Vec<u8>) -> Result<(), ExecError> {
        if bytes.len() > exec_server_protocol::MAX_OUTPUT_BYTES {
            return Err(ExecError::InvalidInput);
        }
        self.control(id, |owner, id| {
            self.executor.write_session(owner, id, bytes)
        })
    }
    pub fn close_input(&self, id: &str) -> Result<(), ExecError> {
        if matches!(
            self.record(id)?.request.input,
            exec_server_protocol::ProcessInput::Terminal { .. }
        ) {
            return Err(ExecError::InvalidInput);
        }
        self.control(id, |owner, id| self.executor.close_session_input(owner, id))
    }
    pub fn resize(&self, id: &str, rows: u16, cols: u16) -> Result<(), ExecError> {
        if rows == 0 || cols == 0 {
            return Err(ExecError::InvalidInput);
        }
        self.control(id, |owner, id| {
            self.executor
                .resize_session(owner, id, CommandTerminalSize { rows, cols })
        })
    }
    pub fn interrupt(&self, id: &str) -> Result<(), ExecError> {
        self.control(id, |owner, id| self.executor.interrupt_session(owner, id))
    }
    fn control(
        &self,
        id: &str,
        operation: impl FnOnce(&ProcessSessionOwner, &CommandSessionId) -> Result<(), ExecutionError>,
    ) -> Result<(), ExecError> {
        let record = self.record(id)?;
        let state = record.state.lock().map_err(|_| ExecError::Busy)?;
        let state = if matches!(
            record.request.input,
            exec_server_protocol::ProcessInput::IsolatedStdio { .. }
        ) {
            record
                .launched
                .wait_timeout_while(state, Duration::from_secs(3), |value| {
                    matches!(value, LaunchState::Starting)
                })
                .map_err(|_| ExecError::Busy)?
                .0
        } else {
            state
        };
        let LaunchState::Session(id) = &*state else {
            return Err(ExecError::Conflict);
        };
        let owner = record.owner();
        let update = self
            .executor
            .read_session(&owner, id, CommandSessionCursor::default(), Duration::ZERO)
            .map_err(|_| ExecError::Conflict)?;
        if update.status != CommandSessionStatus::Running {
            return Err(ExecError::Conflict);
        }
        operation(&owner, id).map_err(|_| ExecError::Conflict)
    }
    fn record(&self, id: &str) -> Result<Arc<Record>, ExecError> {
        self.records
            .lock()
            .map_err(|_| ExecError::Busy)?
            .get(id)
            .cloned()
            .ok_or(ExecError::NotFound)
    }
}
impl Drop for Processes {
    fn drop(&mut self) {
        if let Ok(records) = self.records.lock() {
            for record in records.values() {
                record.cancellation.cancel();
            }
        }
        if let Ok(workers) = self.workers.get_mut() {
            for worker in workers.drain(..) {
                let _ = worker.join();
            }
        }
    }
}
impl Record {
    fn owner(&self) -> ProcessSessionOwner {
        ProcessSessionOwner::new(self.request.operation_id.clone())
    }
    fn reject(&self, message: String) {
        if let Ok(mut state) = self.state.lock() {
            *state = LaunchState::Rejected(ProcessState::Failed { message });
        }
        self.launched.notify_all();
        self.finish();
    }
    fn finish(&self) {
        if let Ok(mut at) = self.finished.lock() {
            *at = Some(Instant::now());
        }
    }
}
fn run(
    record: &Record,
    executor: &ProcessExecutor<SandboxBackends>,
    policy: SandboxPolicy,
    scope: &ash_sandboxing::SandboxScope,
) {
    let terminal = match record.request.input {
        exec_server_protocol::ProcessInput::Terminal { rows, cols } => {
            Some(CommandTerminalSize { rows, cols })
        }
        _ => None,
    };
    let owner = record.owner();
    let network = (policy.network() == ash_sandboxing::NetworkAccess::Managed)
        .then(|| record.network.policy());
    let result = executor.start_retained_session(
        CommandRequest {
            program: record.request.program.clone(),
            arguments: record.request.arguments.clone(),
            working_directory: record.request.cwd.clone().into(),
            input: CommandInput::Open,
            environment: Default::default(),
        },
        CommandExecutionAuthority::Sandboxed(policy),
        &record.cancellation.token(),
        Some(scope),
        network.as_ref(),
        owner.clone(),
        CommandSessionOptions {
            execution_timeout: Duration::from_millis(record.request.timeout_millis),
            wait_budget: Duration::ZERO,
            terminal,
        },
    );
    let id = match result {
        Ok(id) => id,
        Err(error) => {
            let state = match error {
                ExecutionError::CancelledBeforeStart(_)
                | ExecutionError::CancelledAfterStart(_) => ProcessState::Cancelled,
                ExecutionError::TimedOut => ProcessState::TimedOut,
                error => ProcessState::Failed {
                    message: format!("{error:?}"),
                },
            };
            if let Ok(mut launch) = record.state.lock() {
                *launch = LaunchState::Rejected(state);
            }
            record.launched.notify_all();
            record.finish();
            return;
        }
    };
    if matches!(
        record.request.input,
        exec_server_protocol::ProcessInput::Closed
    ) {
        let _ = executor.close_session_input(&owner, &id);
    }
    if let Ok(mut state) = record.state.lock() {
        *state = LaunchState::Session(id.clone());
    }
    record.launched.notify_all();
    // A disconnected service owner cannot leave an executor workload running
    // until the absolute deadline. Output polling doubles as the lease renewal.
    if matches!(
        record.request.input,
        exec_server_protocol::ProcessInput::IsolatedStdio { .. }
    ) {
        loop {
            if record
                .last_read
                .lock()
                .map_or(true, |last| last.elapsed() > Duration::from_secs(30))
            {
                record.cancellation.cancel();
                break;
            }
            if !executor.session_running(&owner, &id).unwrap_or(false) {
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }
    // Observe completion without copying output or maintaining a second process state machine.
    let observation = CancellationSource::new();
    let _ = ash_async_utils::block_on(executor.wait_session(
        &owner,
        &id,
        CommandSessionCursor::default(),
        Duration::from_secs(12 * 60 * 60 + 60),
        &observation.token(),
    ));
    record.finish();
}
fn output(value: CommandSessionOutput) -> Output {
    Output {
        text: value.text,
        next_cursor: value.next_cursor,
        gap: value.gap,
    }
}
fn process_state(status: CommandSessionStatus) -> ProcessState {
    match status {
        CommandSessionStatus::Running => ProcessState::Running,
        CommandSessionStatus::Exited(status) => ProcessState::Exited {
            code: match status {
                ash_protocol::ProcessExitStatus::Code(code) => Some(code),
                ash_protocol::ProcessExitStatus::Terminated => None,
            },
        },
        CommandSessionStatus::Cancelled | CommandSessionStatus::Terminated => {
            ProcessState::Cancelled
        }
        CommandSessionStatus::TimedOut => ProcessState::TimedOut,
        CommandSessionStatus::SandboxDenied => ProcessState::Failed {
            message: "sandbox denied process".into(),
        },
        CommandSessionStatus::Failed(message) => ProcessState::Failed { message },
    }
}
