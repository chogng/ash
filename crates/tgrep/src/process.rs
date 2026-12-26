use super::Error;
use super::Executable;
use super::PreparedDirectory;
use super::RUNTIME;
use super::TIMEOUT;
use super::check;
use super::failed;
use super::startup_poll;
use ash_async_utils::CancellationToken;
use ash_install_context::InstallContext;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::io::Write;
use std::net::Ipv4Addr;
use std::net::SocketAddr;
use std::net::TcpStream;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::process::ExitStatus;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Once;
use std::sync::OnceLock;
use std::sync::TryLockError;
use std::sync::Weak;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const POLL: Duration = Duration::from_millis(25);
const MAX_RESPONSE: usize = 64 * 1024 * 1024;

// Keep the leader unreaped until its descendants are stopped. Otherwise its PID can
// be reused while cleanup still treats it as an owned session identity.
struct OwnedChild {
    child: ash_utils_process::OwnedChild,
    retiring: bool,
    diagnostics: Option<thread::JoinHandle<String>>,
    stderr: String,
}
impl OwnedChild {
    fn spawn(command: Command) -> std::io::Result<Self> {
        Ok(Self {
            child: ash_utils_process::OwnedChild::spawn(command)?,
            retiring: false,
            diagnostics: None,
            stderr: String::new(),
        })
    }

    fn capture_diagnostics(&mut self) {
        let mut stderr = self.child.take_stderr().expect("piped server stderr");
        self.diagnostics = Some(thread::spawn(move || {
            let mut retained = Vec::new();
            let _ = stderr.by_ref().take(4096).read_to_end(&mut retained);
            // Keep draining after the diagnostic limit so a long-lived server cannot block.
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
            String::from_utf8_lossy(&retained).into_owned()
        }));
    }
    fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
        let status = self.child.try_wait()?;
        if status.is_some() {
            self.stop()?;
        }
        Ok(status)
    }
    fn stop(&mut self) -> std::io::Result<()> {
        self.child.close()?;
        if let Some(diagnostics) = self.diagnostics.take() {
            self.stderr = diagnostics.join().unwrap_or_default();
        }
        Ok(())
    }
}
impl Drop for OwnedChild {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

type SharedChild = Arc<Mutex<OwnedChild>>;
static CHILDREN: OnceLock<Mutex<Vec<Weak<Mutex<OwnedChild>>>>> = OnceLock::new();

fn register(child: &SharedChild) {
    static REGISTER: Once = Once::new();
    REGISTER.call_once(|| process_hardening::register_exit_cleanup(stop_owned_servers_at_exit));
    let mut children = CHILDREN
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    children.retain(|child| child.strong_count() != 0);
    children.push(Arc::downgrade(child));
}

// Hosts may use process::exit or retain background runtime Arcs until process termination.
// A normal process exit must still release every owned server and its index lock.
fn stop_owned_servers_at_exit() {
    if let Some(children) = CHILDREN.get() {
        let children = children
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter_map(Weak::upgrade)
            .collect::<Vec<_>>();
        let mut supervised = Vec::new();
        for child in &children {
            let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
            supervised.push(child.child.take_stdin().is_some());
        }
        // Close every host/owner pipe first. Managed daemons can cancel and reap their
        // producers before exit; plain servers retain the existing forced cleanup.
        let deadline = Instant::now() + Duration::from_secs(10);
        for (child, supervised) in children.into_iter().zip(supervised) {
            let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
            if supervised {
                while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
                    thread::sleep(POLL);
                }
            }
            let _ = child.stop();
        }
    }
}

#[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd)]
pub(super) enum Runtime {
    Managed,
    #[cfg(test)]
    Legacy,
    #[cfg(test)]
    UnwatchedDirectory,
}

pub(super) struct Server {
    child: SharedChild,
    address: SocketAddr,
    index: PathBuf,
    protocol: Protocol,
}
enum Protocol {
    Directory(DirectoryDiscovery),
    Shared(Discovery),
    Managed(ManagedIdentity),
}
#[derive(Deserialize)]
struct Discovery {
    pid: u32,
    port: u16,
    protocol: u32,
    instance: String,
    repository: String,
    storage: PathBuf,
}
#[derive(Deserialize)]
struct ManagedIdentity {
    registration: ManagedDiscovery,
    authorization: String,
}
#[derive(Deserialize, PartialEq)]
struct ManagedDiscovery {
    pid: u32,
    port: u16,
    protocol: u32,
    namespace: String,
    instance: String,
    repository: String,
    storage: PathBuf,
}

#[derive(Deserialize)]
struct DirectoryDiscovery {
    pid: u32,
    port: u16,
    instance: String,
    authorization: String,
}

fn startup_line(
    output: std::process::ChildStdout,
    limit: usize,
    cancellation: &CancellationToken,
    deadline: Instant,
) -> Result<Vec<u8>, Error> {
    let (sender, receiver) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut line = Vec::new();
        let result = BufReader::new(output.take(limit as u64 + 1))
            .read_until(b'\n', &mut line)
            .map(|_| line);
        let _ = sender.send(result);
    });
    loop {
        check(cancellation, deadline)?;
        match receiver.recv_timeout(POLL) {
            Ok(result) => {
                let line = result?;
                // An owner that rejects a claim may exit immediately after its JSON error.
                if line.is_empty() || line.len() > limit {
                    return Err(failed("invalid tgrep startup acknowledgement"));
                }
                return Ok(line);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(failed("tgrep startup reader stopped"));
            }
        }
    }
}

/// Successful version checks are shared by clones of one executable. Never cache
/// failures or hold the cache lock across subprocess I/O for another repository.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct VerifiedBinary {
    len: u64,
    modified: std::time::SystemTime,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
    #[cfg(not(unix))]
    created: std::time::SystemTime,
}
impl VerifiedBinary {
    fn read(path: &Path) -> std::io::Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(path)?;
        Ok(Self {
            len: metadata.len(),
            modified: metadata.modified()?,
            #[cfg(unix)]
            identity: (
                metadata.dev(),
                metadata.ino(),
                metadata.ctime(),
                metadata.ctime_nsec(),
            ),
            #[cfg(not(unix))]
            created: metadata.created()?,
        })
    }
}
impl Executable {
    fn verify_version(
        &self,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), Error> {
        let stamp = VerifiedBinary::read(&self.0).ok();
        if stamp.is_some() && *self.1.lock().unwrap_or_else(|e| e.into_inner()) == stamp {
            return Ok(());
        }
        let mut version = Command::new(&self.0);
        version.arg("--version");
        let lines = capture(version, cancellation, deadline, 1)?;
        if lines.first().and_then(|line| line.strip_prefix("tgrep ")) != Some(RUNTIME.version) {
            return Err(failed(format!(
                "expected packaged tgrep {}",
                RUNTIME.version
            )));
        }
        if stamp.is_some() && stamp == VerifiedBinary::read(&self.0).ok() {
            *self.1.lock().unwrap_or_else(|e| e.into_inner()) = stamp;
        }
        Ok(())
    }
}

impl Server {
    pub(super) fn shared(
        prepared: &PreparedDirectory,
        index: &Path,
        cancellation: &CancellationToken,
        runtime: Runtime,
    ) -> Result<Arc<Self>, Error> {
        let executable = &prepared.executable;
        type Slot = Arc<Mutex<Weak<Server>>>;
        type Pool = std::collections::BTreeMap<(PathBuf, PathBuf, Runtime), Slot>;
        static SERVERS: OnceLock<Mutex<Pool>> = OnceLock::new();
        let key = (executable.0.clone(), index.to_path_buf(), runtime);
        let slot = {
            let mut servers = SERVERS
                .get_or_init(Mutex::default)
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            servers.retain(|_, slot| {
                Arc::strong_count(slot) > 1
                    || match slot.try_lock() {
                        Ok(server) => server.strong_count() != 0,
                        Err(TryLockError::Poisoned(error)) => {
                            error.into_inner().strong_count() != 0
                        }
                        Err(TryLockError::WouldBlock) => true,
                    }
            });
            Arc::clone(
                servers
                    .entry(key)
                    .or_insert_with(|| Arc::new(Mutex::new(Weak::new()))),
            )
        };
        // Only callers opening the same repository storage wait for its process startup.
        // The pool never owns a strong server reference or holds its map lock during I/O.
        let deadline = Instant::now() + TIMEOUT;
        let mut pooled = loop {
            check(cancellation, deadline)?;
            match slot.try_lock() {
                Ok(guard) => break guard,
                Err(TryLockError::Poisoned(error)) => break error.into_inner(),
                Err(TryLockError::WouldBlock) => thread::sleep(POLL),
            }
        };
        if let Some(server) = pooled.upgrade() {
            // Pair the strong reference with the retirement check. A new
            // registration must never attach to a signalled process.
            let mut child = server.child.lock().unwrap_or_else(|e| e.into_inner());
            if !child.retiring {
                drop(child);
                return Ok(server);
            }
            child.stop()?;
        }
        let server = Arc::new(Self::start_runtime(prepared, index, cancellation, runtime)?);
        *pooled = Arc::downgrade(&server);
        Ok(server)
    }
    #[cfg(test)]
    pub(super) fn start(
        executable: &Executable,
        root: &Path,
        index: &Path,
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        Self::start_runtime(
            &executable.prepare_directory(root, cancellation)?,
            index,
            cancellation,
            Runtime::Managed,
        )
    }
    fn start_runtime(
        prepared: &PreparedDirectory,
        index: &Path,
        cancellation: &CancellationToken,
        runtime: Runtime,
    ) -> Result<Self, Error> {
        let deadline = Instant::now() + TIMEOUT;
        let PreparedDirectory {
            executable,
            root,
            identity,
        } = prepared;
        executable.verify_version(cancellation, deadline)?;
        std::fs::create_dir_all(index)?;
        let mut command = Command::new(&executable.0);
        command.arg("serve").arg(root);
        let supervised = identity.revision.is_none() || runtime == Runtime::Managed;
        if identity.revision.is_some() {
            command.arg("--shared").arg("--shared-storage").arg(index);
            if runtime == Runtime::Managed {
                let installation = InstallContext::current();
                let policy = match installation.package_layout() {
                    Some(layout) => layout
                        .resources_directory()
                        .join("tgrep/managed-policy.json"),
                    None => Path::new(env!("CARGO_MANIFEST_DIR")).join("managed-policy.json"),
                };
                command
                    .arg("--shared-policy")
                    .arg(policy)
                    .arg("--ash-parent");
            }
        } else {
            // A standalone directory rebuild replaces its index with new allocations.
            // Keep macOS from accumulating the freed large buffers across rebuilds.
            #[cfg(target_os = "macos")]
            command.env("MallocLargeCache", "0");
            #[cfg(test)]
            if runtime == Runtime::UnwatchedDirectory {
                command.arg("--no-watch");
            }
            command
                .arg("--index-path")
                .arg(index)
                .arg("--no-require-git")
                .arg("--ash-parent");
        }
        if supervised {
            command.stdin(Stdio::piped()).stdout(Stdio::piped());
        } else {
            command.stdin(Stdio::null()).stdout(Stdio::null());
        }
        command.stderr(Stdio::piped());
        let mut process = OwnedChild::spawn(command)?;
        process.capture_diagnostics();
        let pid = process.child.id();
        let output = process.child.take_stdout();
        let child = Arc::new(Mutex::new(process));
        register(&child);
        // Only the owned child can write this pipe. Never obtain credentials from
        // a workspace marker, and never include the acknowledgement in errors.
        let (port, protocol) = if let Some(output) = output {
            let line = startup_line(output, 4096, cancellation, deadline).map_err(|error| {
                let mut process = child.lock().unwrap_or_else(|e| e.into_inner());
                if let Ok(Some(status)) = process.try_wait() {
                    return failed(format!(
                        "tgrep server exited during startup: {status}: {}",
                        process.stderr.trim()
                    ));
                }
                error
            })?;
            if !line.ends_with(b"\n") {
                return Err(failed("incomplete tgrep server acknowledgement"));
            }
            if identity.revision.is_some() {
                let auth: ManagedIdentity = serde_json::from_slice(&line)
                    .map_err(|_| failed("invalid managed startup identity"))?;
                let info = &auth.registration;
                let marker = identity.directory.join("tgrep-daemon-v2.json");
                let public: ManagedDiscovery =
                    serde_json::from_reader(std::fs::File::open(marker)?.take(4096))?;
                // Canonicalize both sides with the same Windows long path prefix.
                if info != &public
                    || info.pid != pid
                    || info.port == 0
                    || info.protocol != 2
                    || info.namespace.is_empty()
                    || info.instance.is_empty()
                    || info.repository.is_empty()
                    || auth.authorization.is_empty()
                    || !std::fs::canonicalize(&info.storage)?
                        .starts_with(std::fs::canonicalize(index)?)
                {
                    return Err(failed("managed credential identity changed"));
                }
                (info.port, Protocol::Managed(auth))
            } else {
                let info: DirectoryDiscovery = serde_json::from_slice(&line)
                    .map_err(|_| failed("invalid directory startup identity"))?;
                if info.pid != pid
                    || info.port == 0
                    || info.instance.is_empty()
                    || info.authorization.is_empty()
                {
                    return Err(failed("invalid directory startup identity"));
                }
                (info.port, Protocol::Directory(info))
            }
        } else {
            // Unmanaged v1 is exercised only by compatibility tests.
            let marker = identity.directory.join("tgrep-daemon-v1.json");
            let mut attempt = 0;
            loop {
                check(cancellation, deadline)?;
                if let Some(status) = child.lock().unwrap_or_else(|e| e.into_inner()).try_wait()? {
                    return Err(failed(format!(
                        "tgrep server exited during startup: {status}"
                    )));
                }
                if let Ok(bytes) = std::fs::read(&marker)
                    && bytes.len() <= 4096
                    && let Ok(info) = serde_json::from_slice::<Discovery>(&bytes)
                    && info.pid == pid
                    && info.port != 0
                    && info.protocol == 1
                    && !info.instance.is_empty()
                    && !info.repository.is_empty()
                    && dunce::canonicalize(&info.storage)? == dunce::canonicalize(index)?
                {
                    break (info.port, Protocol::Shared(info));
                }
                thread::sleep(startup_poll(attempt));
                attempt += 1;
            }
        };
        let server = Self {
            child,
            address: SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
            index: index.into(),
            protocol,
        };
        if server.is_shared() {
            let hello = server.rpc("hello", json!({}), cancellation, deadline)?;
            if hello["capabilities"]
                != json!([
                    "leases",
                    "recoverable-attach",
                    "worktree-overlays",
                    "refresh",
                    "search",
                    "files",
                    "file-pages",
                    "file-fuzzy",
                    "file-glob",
                    "request-cancellation"
                ])
                || hello["profile"] != super::profile()
            {
                return Err(failed("unsupported shared search protocol"));
            }
        }
        Ok(server)
    }
    pub(super) fn is_shared(&self) -> bool {
        matches!(self.protocol, Protocol::Shared(_))
    }
    pub(super) fn is_managed(&self) -> bool {
        matches!(self.protocol, Protocol::Managed(_))
    }
    pub(super) fn managed_identity(&self) -> Result<(&str, &str), Error> {
        match &self.protocol {
            Protocol::Managed(info) => {
                Ok((&info.registration.namespace, &info.registration.instance))
            }
            _ => Err(failed("not a managed search service")),
        }
    }
    pub(super) fn index(&self) -> &Path {
        &self.index
    }
    pub(super) fn try_retire(self: &Arc<Self>) -> bool {
        let Ok(mut child) = self.child.try_lock() else {
            return false;
        };
        if Arc::strong_count(self) != 1 || child.child.start_kill().is_err() {
            return false;
        }
        child.retiring = true;
        true
    }

    pub(super) fn is_stopped(&self) -> Result<bool, Error> {
        Ok(self
            .child
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .try_wait()?
            .is_some())
    }
    pub(super) fn stop(&self) -> Result<(), Error> {
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        child.stop()?;
        Ok(())
    }
    pub(super) fn rpc(
        &self,
        method: &str,
        params: Value,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Value, Error> {
        check(cancellation, deadline)?;
        if let Some(status) = self
            .child
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .try_wait()?
        {
            return Err(failed(format!("tgrep server exited: {status}")));
        }
        let mut socket = TcpStream::connect_timeout(&self.address, Duration::from_secs(1))?;
        socket.set_read_timeout(Some(POLL))?;
        socket.set_write_timeout(Some(Duration::from_secs(1)))?;
        let mut envelope = json!({"jsonrpc":"2.0","id":1,"method":method});
        envelope["params"] = params;
        if !self.is_managed()
            && matches!(
                method,
                "files/glob" | "files/fuzzy" | "files/refresh" | "files/page"
            )
        {
            envelope["cancellable"] = json!(true);
        }
        if let Protocol::Directory(info) = &self.protocol {
            envelope["authorization"] = json!(info.authorization);
        }
        if let Protocol::Shared(info) = &self.protocol {
            envelope["protocol"] = json!(info.protocol);
            envelope["instance"] = json!(info.instance);
            envelope["repository"] = json!(info.repository);
        }
        if let Protocol::Managed(info) = &self.protocol {
            envelope["protocol"] = json!(2);
            envelope["namespace"] = json!(info.registration.namespace);
            envelope["instance"] = json!(info.registration.instance);
            envelope["repository"] = json!(info.registration.repository);
            envelope["authorization"] = json!(info.authorization);
        }
        let mut request = serde_json::to_vec(&envelope)?;
        if request.len() >= 1024 * 1024 {
            return Err(failed("tgrep request exceeds 1 MiB"));
        }
        request.push(b'\n');
        socket.write_all(&request)?;
        let mut response = Vec::new();
        let mut buffer = [0u8; 8192];
        loop {
            check(cancellation, deadline)?;
            match socket.read(&mut buffer) {
                Ok(0) => return Err(failed("tgrep closed the connection without a response")),
                Ok(count) => {
                    if response.len() + count > MAX_RESPONSE {
                        return Err(failed("tgrep response exceeds 64 MiB"));
                    }
                    response.extend_from_slice(&buffer[..count]);
                    if response.last() == Some(&b'\n') {
                        break;
                    }
                }
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock
                            | std::io::ErrorKind::TimedOut
                            | std::io::ErrorKind::Interrupted
                    ) => {}
                Err(e) => return Err(e.into()),
            }
        }
        let mut response: Value = serde_json::from_slice(&response)?;
        if let Protocol::Directory(info) = &self.protocol
            && response["instance"] != info.instance
        {
            return Err(failed("stale or incompatible directory service"));
        }
        if !response.is_object() || response["jsonrpc"] != "2.0" {
            return Err(failed("invalid tgrep response identity"));
        }
        if let Some(error) = response.get("error") {
            if !response.get("id").is_some_and(|id| id == 1 || id.is_null())
                || response.get("result").is_some()
                || error["code"].as_i64().is_none()
                || error["message"].as_str().is_none()
            {
                return Err(failed("invalid tgrep error response"));
            }
            if self.is_managed() {
                let failure: super::managed::ManagementError =
                    serde_json::from_value(error["data"].clone())?;
                return Err(failure.into_error());
            }
            let message = format!(
                "tgrep: {}",
                error["message"].as_str().expect("validated message")
            );
            return Err(if error["code"] == -32002 {
                Error::NotReady(message)
            } else {
                failed(message)
            });
        }
        if response["id"] != 1 {
            return Err(failed("invalid tgrep response identity"));
        }
        let mut result = response
            .as_object_mut()
            .and_then(|v| v.remove("result"))
            .ok_or_else(|| failed("missing tgrep result"))?;
        if let Protocol::Shared(info) = &self.protocol
            && (result["protocol"] != info.protocol
                || result["instance"] != info.instance
                || result["repository"] != info.repository)
        {
            return Err(failed("stale or incompatible tgrep service"));
        }
        if let Protocol::Managed(info) = &self.protocol {
            if result["protocol"] != 2
                || result["namespace"] != info.registration.namespace
                || result["instance"] != info.registration.instance
                || result["repository"] != info.registration.repository
            {
                return Err(failed("stale or incompatible managed service"));
            }
            return result
                .as_object_mut()
                .and_then(|object| object.remove("data"))
                .ok_or_else(|| failed("missing managed response data"));
        }
        Ok(result)
    }
}

/// The stdin lifetime is the upstream OS owner guard, independent of RPC connections.
pub(super) struct Owner {
    _child: SharedChild,
}
impl Owner {
    pub(super) fn start(
        executable: &Executable,
        claim: &Path,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Self, Error> {
        // Recovery can briefly hold the catalog writer during startup. Retry only a
        // rejected, uncommitted claim, keeping the original owner and deadline.
        let mut delay = POLL;
        loop {
            check(cancellation, deadline)?;
            match Self::acquire(executable, claim, cancellation, deadline) {
                Err(Error::Management(error)) if error.is_catalog_contention() => {
                    if Instant::now() + delay >= deadline {
                        return Err(Error::Management(error));
                    }
                    thread::sleep(delay);
                    delay = (delay * 2).min(Duration::from_millis(100));
                }
                result => return result,
            }
        }
    }

    fn acquire(
        executable: &Executable,
        claim: &Path,
        cancellation: &CancellationToken,
        deadline: Instant,
    ) -> Result<Self, Error> {
        let mut command = Command::new(&executable.0);
        command
            .args(["shared", "owner-hold", "--claim"])
            .arg(claim)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = OwnedChild::spawn(command)?;
        let output = child
            .child
            .take_stdout()
            .ok_or_else(|| failed("missing owner output"))?;
        let child = Arc::new(Mutex::new(child));
        register(&child);
        let line = startup_line(output, 1024 * 1024, cancellation, deadline)?;
        let result: Value = serde_json::from_slice(&line)?;
        if result["ok"] == false && result.get("holding").is_none() {
            return Err(Error::Management(
                super::managed::ManagementError::deserialize(&result["error"])?,
            ));
        }
        if result["holding"] != true {
            return Err(failed("owner guard was not acquired"));
        }
        Ok(Self { _child: child })
    }
}

/// Drain both pipes while polling cancellation. A bounded channel prevents output buffering
/// from growing with repository size; reaching the global row limit reaps the CLI child.
pub(super) fn scan(
    command: Command,
    limit: usize,
    cancellation: &CancellationToken,
    deadline: Instant,
    admit: &dyn Fn(&Value) -> Result<bool, Error>,
) -> Result<Vec<Value>, Error> {
    let lines = capture_selected(command, cancellation, deadline, limit, &|line| {
        let record: Value = serde_json::from_str(line)?;
        Ok(record["type"] == "match" && admit(&record)?)
    })?;
    lines
        .into_iter()
        .map(|line| serde_json::from_str(&line).map_err(Into::into))
        .collect()
}
pub(super) fn capture(
    command: Command,
    cancellation: &CancellationToken,
    deadline: Instant,
    limit: usize,
) -> Result<Vec<String>, Error> {
    capture_selected(command, cancellation, deadline, limit, &|line| {
        Ok(limit == 1
            || serde_json::from_str::<Value>(line)?
                .get("type")
                .is_some_and(|kind| kind == "match"))
    })
}
fn capture_selected(
    mut command: Command,
    cancellation: &CancellationToken,
    deadline: Instant,
    limit: usize,
    admit: &dyn Fn(&str) -> Result<bool, Error>,
) -> Result<Vec<String>, Error> {
    check(cancellation, deadline)?;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = OwnedChild::spawn(command)?;
    let stdout = child.child.take_stdout().expect("piped stdout");
    let stderr = child.child.take_stderr().expect("piped stderr");
    thread::scope(|scope| {
        let (sender, receiver) = mpsc::sync_channel(8);
        let output_reader = scope.spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut bytes = Vec::new();
                let read = reader
                    .by_ref()
                    .take(MAX_RESPONSE as u64 + 1)
                    .read_until(b'\n', &mut bytes);
                let value = match read {
                    Ok(0) => break,
                    Ok(_) if bytes.len() <= MAX_RESPONSE => {
                        String::from_utf8(bytes).map_err(|e| failed(e.to_string()))
                    }
                    Ok(_) => Err(failed("tgrep output line exceeds 64 MiB")),
                    Err(e) => Err(e.into()),
                };
                if sender.send(value).is_err() {
                    break;
                }
            }
        });
        let errors = scope.spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut retained = Vec::new();
            let mut buffer = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                let keep = n.min(65536usize.saturating_sub(retained.len()));
                retained.extend_from_slice(&buffer[..keep]);
            }
            String::from_utf8_lossy(&retained).into_owned()
        });
        let result = (|| {
            let mut output = Vec::new();
            let mut output_bytes = 0usize;
            loop {
                check(cancellation, deadline)?;
                match receiver.recv_timeout(POLL) {
                    Ok(line) => {
                        let line = line?;
                        output_bytes = output_bytes.saturating_add(line.len());
                        if output_bytes > MAX_RESPONSE {
                            return Err(failed("tgrep output exceeds 64 MiB"));
                        }
                        let line = line.trim_end_matches(['\r', '\n']).to_owned();
                        if admit(&line)? {
                            output.push(line);
                            if output.len() == limit {
                                return Ok((output, true));
                            }
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        // Descendants can inherit the pipes after the launcher exits. Observe
                        // the leader independently of EOF so cleanup can release those pipes.
                        // Reaping the tree releases inherited pipes, but the reader
                        // may still be delivering buffered output or its final line.
                        // Drain through channel EOF before returning those results.
                        let _ = child.try_wait()?;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
            loop {
                check(cancellation, deadline)?;
                if let Some(status) = child.try_wait()? {
                    if !matches!(status.code(), Some(0 | 1)) {
                        return Err(failed(format!("tgrep exited with {status}")));
                    }
                    return Ok((output, false));
                }
                thread::sleep(POLL);
            }
        })();
        let _ = child.stop();
        drop(receiver);
        let _ = output_reader.join();
        let stderr = errors.join().unwrap_or_default();
        result.map(|(lines, _)| lines).map_err(|error| match error {
            Error::Failed(message) if !stderr.trim().is_empty() => {
                failed(format!("{message}: {}", stderr.trim()))
            }
            other => other,
        })
    })
}

#[cfg(test)]
#[path = "process_tests.rs"]
mod tests;
