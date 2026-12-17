use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use crate::RmcpClientError;
use rmcp::RoleClient;
use rmcp::service::RxJsonRpcMessage;
use rmcp::service::TxJsonRpcMessage;
use rmcp::transport::Transport;
use rmcp::transport::async_rw::AsyncRwTransport;
use std::io;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncRead;
use tokio::io::AsyncWrite;
use tokio::process::Child;

/// Host-selected process placement. The transport never retries a failed launch locally.
pub trait StdioServerLauncher: Send + Sync {
    fn launch(
        &self,
        command: StdioServerCommand,
    ) -> futures::future::BoxFuture<'static, io::Result<StdioTransport>>;
}

/// Direct child process for explicitly trusted services.
pub struct LocalStdioServerLauncher;

impl StdioServerLauncher for LocalStdioServerLauncher {
    fn launch(
        &self,
        command: StdioServerCommand,
    ) -> futures::future::BoxFuture<'static, io::Result<StdioTransport>> {
        Box::pin(async move { StdioTransport::spawn_local(command) })
    }
}

type Authority = Arc<dyn Fn() -> bool + Send + Sync>;

/// Local child-process command used by the stdio convenience connector.
#[derive(Clone)]
pub struct StdioServerCommand {
    program: OsString,
    args: Vec<OsString>,
    env: BTreeMap<OsString, OsString>,
    current_dir: Option<PathBuf>,
    clear_env: bool,
    launcher: Arc<dyn StdioServerLauncher>,
    authority: Option<Authority>,
}

// A trusted account-bound process can receive a credential in its environment.
impl std::fmt::Debug for StdioServerCommand {
    fn fmt(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        fmt.debug_struct("StdioServerCommand")
            .field("program", &self.program)
            .field("current_dir", &self.current_dir)
            .finish_non_exhaustive()
    }
}

impl StdioServerCommand {
    pub fn new(program: impl Into<OsString>) -> Self {
        Self {
            program: program.into(),
            args: Vec::new(),
            env: BTreeMap::new(),
            current_dir: None,
            clear_env: false,
            launcher: Arc::new(LocalStdioServerLauncher),
            authority: None,
        }
    }

    pub fn with_arg(mut self, argument: impl Into<OsString>) -> Self {
        self.args.push(argument.into());
        self
    }

    pub fn with_args<I, S>(mut self, arguments: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.args.extend(arguments.into_iter().map(Into::into));
        self
    }

    /// Ignore ambient service addresses, credentials and options for product-managed servers.
    pub fn with_clean_environment(mut self) -> Self {
        self.clear_env = true;
        self
    }

    pub fn with_env(mut self, name: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.insert(name.into(), value.into());
        self
    }

    pub fn with_current_dir(mut self, current_dir: impl Into<PathBuf>) -> Self {
        self.current_dir = Some(current_dir.into());
        self
    }

    pub fn with_launcher(mut self, launcher: Arc<dyn StdioServerLauncher>) -> Self {
        self.launcher = launcher;
        self
    }

    /// A live installation or activation check, independent of tool invocation approval.
    pub fn with_authority(mut self, check: impl Fn() -> bool + Send + Sync + 'static) -> Self {
        self.authority = Some(Arc::new(check));
        self
    }

    pub fn check_authority(&self) -> io::Result<()> {
        check(self.authority.as_ref())
    }

    pub fn arguments(&self) -> &[OsString] {
        &self.args
    }

    pub fn environment(&self) -> &BTreeMap<OsString, OsString> {
        &self.env
    }

    pub(crate) async fn launch(self) -> io::Result<StdioTransport> {
        self.check_authority()?;
        let authority = self.authority.clone();
        let mut transport = self.launcher.clone().launch(self).await?;
        check(authority.as_ref())?;
        transport.authority = authority;
        Ok(transport)
    }

    fn into_command(self) -> tokio::process::Command {
        let mut command = tokio::process::Command::new(self.program);
        if self.clear_env {
            command.env_clear();
        }
        command.args(self.args).envs(self.env).kill_on_drop(true);
        if let Some(current_dir) = self.current_dir {
            command.current_dir(current_dir);
        }
        command
    }

    pub fn program(&self) -> &OsStr {
        &self.program
    }

    pub fn current_dir(&self) -> Option<&Path> {
        self.current_dir.as_deref()
    }
}

fn check(authority: Option<&Authority>) -> io::Result<()> {
    if authority.is_some_and(|current| !current()) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "MCP server authority was revoked",
        ));
    }
    Ok(())
}

struct LocalProcess {
    child: Child,
    _watch: ash_utils_process::resource_protection::Watch,
    #[cfg(windows)]
    job: ash_utils_process::JobObject,
}

enum Owner {
    Local(LocalProcess),
    Executor(Box<dyn Send>),
}

type Reader = Box<dyn AsyncRead + Send + Unpin>;
type Writer = Box<dyn AsyncWrite + Send + Unpin>;

/// Keeps the process owner alive through initialization, messaging and shutdown.
pub struct StdioTransport {
    transport: AsyncRwTransport<RoleClient, Reader, Writer>,
    owner: Option<Owner>,
    pub(crate) failure: Arc<std::sync::OnceLock<String>>,
    pub(crate) sandbox_state: Option<serde_json::Value>,
    pub(crate) sandbox_launcher: Option<serde_json::Value>,
    authority: Option<Authority>,
    next_check: tokio::time::Instant,
}

impl StdioTransport {
    /// The executor guard must terminate its process tree on drop, including cancelled startup.
    pub fn from_executor(
        stdout: impl AsyncRead + Send + Unpin + 'static,
        stdin: impl AsyncWrite + Send + Unpin + 'static,
        guard: impl Send + 'static,
    ) -> Self {
        Self::new(
            Box::new(stdout),
            Box::new(stdin),
            Owner::Executor(Box::new(guard)),
        )
    }

    /// A supervisor can report a terminal failure before closing the pipes.
    pub fn with_process_failure(mut self, failure: Arc<std::sync::OnceLock<String>>) -> Self {
        self.failure = failure;
        self
    }

    /// Only the executor which installed the policy can report enforced limits.
    pub fn with_sandbox_state(mut self, state: Option<serde_json::Value>) -> Self {
        self.sandbox_state = state;
        self
    }

    /// A launcher is meaningful only for an isolated process on this same host.
    pub fn with_sandbox_launcher(mut self, launcher: Option<serde_json::Value>) -> Self {
        self.sandbox_launcher = launcher;
        self
    }

    fn new(stdout: Reader, stdin: Writer, owner: Owner) -> Self {
        Self {
            transport: AsyncRwTransport::new(stdout, stdin),
            owner: Some(owner),
            failure: Arc::default(),
            sandbox_state: None,
            sandbox_launcher: None,
            authority: None,
            next_check: tokio::time::Instant::now() + Duration::from_millis(500),
        }
    }

    fn spawn_local(command: StdioServerCommand) -> io::Result<Self> {
        let mut command = command.into_command();
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        #[cfg(unix)]
        ash_utils_process::process_group::configure_command_session(command.as_std_mut());
        #[cfg(windows)]
        let job = ash_utils_process::JobObject::create()?;
        #[cfg(windows)]
        let mut child = job.spawn_contained(&mut command)?;
        #[cfg(not(windows))]
        let mut child = command.spawn()?;
        let watch = ash_utils_process::resource_protection::Watch::register(
            child
                .id()
                .ok_or_else(|| io::Error::other("Missing MCP process identity"))?,
            [],
        )?;
        let failure = watch.reason();
        let stdout = child.stdout.take().expect("piped MCP stdout");
        let stdin = child.stdin.take().expect("piped MCP stdin");
        Ok(Self::new(
            Box::new(stdout),
            Box::new(stdin),
            Owner::Local(LocalProcess {
                child,
                _watch: watch,
                #[cfg(windows)]
                job,
            }),
        )
        .with_process_failure(failure))
    }

    async fn shutdown(&mut self) -> io::Result<()> {
        let closed = self.transport.close().await;
        match self.owner.take() {
            Some(Owner::Local(mut process)) => process.shutdown().await?,
            Some(Owner::Executor(guard)) => drop(guard),
            None => {}
        }
        closed
    }
}

impl LocalProcess {
    fn terminate_tree(&mut self) -> io::Result<()> {
        #[cfg(windows)]
        self.job.terminate()?;
        #[cfg(unix)]
        if let Some(pid) = self.child.id() {
            // No wait/try_wait may reap the leader before its session is cleaned up.
            ash_utils_process::process_group::kill_process_session(pid)?;
        }
        self.child.start_kill()
    }

    async fn shutdown(&mut self) -> io::Result<()> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        while tokio::time::Instant::now() < deadline {
            #[cfg(unix)]
            let exited = match self.child.id() {
                Some(pid) => ash_utils_process::process_group::child_has_exited(pid)?,
                None => true,
            };
            #[cfg(not(unix))]
            let exited = self.child.try_wait()?.is_some();
            if exited {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let terminated = self.terminate_tree();
        let reaped = self.child.wait().await;
        terminated?;
        reaped?;
        Ok(())
    }
}

impl Drop for LocalProcess {
    fn drop(&mut self) {
        // Synchronous signalling still works when the Tokio runtime is already shutting down.
        // Tokio's child owner handles reaping after start_kill; no cleanup task must be spawned.
        let _ = self.terminate_tree();
    }
}

impl Transport<RoleClient> for StdioTransport {
    type Error = io::Error;

    fn send(
        &mut self,
        item: TxJsonRpcMessage<RoleClient>,
    ) -> impl std::future::Future<Output = Result<(), Self::Error>> + Send + 'static {
        if let Err(error) = check(self.authority.as_ref()).and_then(|_| {
            self.failure
                .get()
                .map_or(Ok(()), |reason| Err(io::Error::other(reason.clone())))
        }) {
            self.owner.take();
            return futures::future::Either::Left(std::future::ready(Err(error)));
        }
        futures::future::Either::Right(self.transport.send(item))
    }

    fn receive(
        &mut self,
    ) -> impl std::future::Future<Output = Option<RxJsonRpcMessage<RoleClient>>> + Send {
        async move {
            let receive = self.transport.receive();
            tokio::pin!(receive);
            loop {
                tokio::select! {
                    biased;
                    _ = tokio::time::sleep_until(self.next_check) => {
                        if self.failure.get().is_some() || check(self.authority.as_ref()).is_err() {
                            self.owner.take();
                            return None;
                        }
                        self.next_check = tokio::time::Instant::now() + Duration::from_millis(500);
                    }
                    item = &mut receive => return item,
                }
            }
        }
    }

    fn close(&mut self) -> impl std::future::Future<Output = Result<(), Self::Error>> + Send {
        self.shutdown()
    }
}

/// Secret bearer token material supplied by the host at connection time.
///
/// This type intentionally does not implement `Clone` or expose `Debug` content.
pub struct BearerToken(String);

impl BearerToken {
    pub fn new(value: impl Into<String>) -> Result<Self, RmcpClientError> {
        let value = value.into();
        if value.trim().is_empty() || value.contains(['\r', '\n']) {
            return Err(RmcpClientError::InvalidBearerToken);
        }
        Ok(Self(value))
    }

    pub(crate) fn into_inner(self) -> String {
        self.0
    }
}

impl std::fmt::Debug for BearerToken {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("BearerToken([REDACTED])")
    }
}

/// Authorization material for one Streamable HTTP connection.
#[derive(Debug, Default)]
pub enum HttpAuthorization {
    #[default]
    Unauthenticated,
    Bearer(BearerToken),
    Managed(ManagedHttpCredential),
}

pub struct ManagedHttpCredential(pub(crate) std::sync::Arc<dyn crate::HttpCredentialProvider>);
impl std::fmt::Debug for ManagedHttpCredential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ManagedHttpCredential([REDACTED])")
    }
}

/// Streamable HTTP endpoint and connection-time authorization.
#[derive(Debug)]
pub struct StreamableHttpServer {
    uri: String,
    authorization: HttpAuthorization,
}

impl StreamableHttpServer {
    pub fn new(uri: impl Into<String>) -> Result<Self, RmcpClientError> {
        let uri = uri.into();
        if !(uri.starts_with("https://") || uri.starts_with("http://"))
            || uri.contains(['\r', '\n'])
        {
            return Err(RmcpClientError::InvalidHttpEndpoint);
        }
        Ok(Self {
            uri,
            authorization: HttpAuthorization::Unauthenticated,
        })
    }

    pub fn with_bearer_token(mut self, token: BearerToken) -> Self {
        self.authorization = HttpAuthorization::Bearer(token);
        self
    }

    pub fn with_credentials(
        mut self,
        credentials: std::sync::Arc<dyn crate::HttpCredentialProvider>,
    ) -> Self {
        self.authorization = HttpAuthorization::Managed(ManagedHttpCredential(credentials));
        self
    }

    pub fn uri(&self) -> &str {
        &self.uri
    }

    pub(crate) fn into_parts(self) -> (String, HttpAuthorization) {
        (self.uri, self.authorization)
    }
}
