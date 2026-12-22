//! Trusted host policy for long-lived plugin processes. Only the host can select
//! a launcher. An unavailable backend must never cause a direct process launch.
use std::collections::BTreeSet;
use std::io;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

use ash_install_context::InstallContext;
use ash_plugin::Permission;
use ash_rmcp_client::StdioServerCommand;
use ash_sandboxing::FileSystemAccess;
use ash_sandboxing::HostReadScope;
use ash_sandboxing::ManagedNetworkAccess;
use ash_sandboxing::NetworkAccess;
use ash_sandboxing::SandboxCommand;
use ash_sandboxing::SandboxDirAccess;
use ash_sandboxing::SandboxDirGrant;
use ash_sandboxing::SandboxKind;
use ash_sandboxing::SandboxManager;
use ash_sandboxing::SandboxPolicy;
use ash_sandboxing::SandboxScope;
use file_access::Dir;
use network_proxy::NetworkDecision;
use network_proxy::NetworkPolicyHandle;
use network_proxy::NetworkProtocol;
use network_proxy::NetworkProxy;
use network_proxy::NetworkRequest;
use network_proxy::ProxyEnvironment;

use crate::RuntimeInvocationFence;
use crate::stdio_executor::Execution;
use crate::stdio_executor::ExecutorStdioServerLauncher;
use crate::stdio_executor::StdioExecutor;

#[derive(Clone)]
pub(crate) struct PluginSandbox {
    package: PathBuf,
    data: PathBuf,
    helper: Option<PathBuf>,
    interpreter: Option<PathBuf>,
    dependencies: Option<PathBuf>,
    hosts: BTreeSet<String>,
    #[cfg(windows)]
    managed_node: Option<PathBuf>,
    #[cfg(windows)]
    desktop: Option<Arc<crate::desktop::Broker>>,
}

impl PluginSandbox {
    pub(crate) fn new(package: &Path, data: &Path, requests: &[Permission]) -> Self {
        let mut hosts = BTreeSet::new();
        for request in requests {
            if let Permission::Network { hosts: declared } = request {
                hosts.extend(declared.iter().map(ToString::to_string));
            }
        }
        Self {
            package: package.to_owned(),
            data: data.to_owned(),
            helper: None,
            interpreter: None,
            dependencies: None,
            hosts,
            #[cfg(windows)]
            managed_node: None,
            #[cfg(windows)]
            desktop: None,
        }
    }

    #[cfg(windows)]
    pub(crate) fn with_managed_node(mut self, program: &Path) -> Self {
        self.managed_node = Some(program.to_owned());
        self
    }

    #[cfg(windows)]
    pub(crate) fn attach_desktop(
        &mut self,
        grant: &ash_core_plugins::DesktopGrant,
        entry: &Path,
        args: &[String],
        options: &ash_plugin::AgentStdioOptions,
    ) -> io::Result<(&Path, PathBuf)> {
        if self.managed_node.is_none() || !self.hosts.is_empty() {
            return Err(io::Error::other(
                "Desktop access requires an offline managed Node service",
            ));
        }
        let broker = crate::desktop::Broker::prepare(grant, &self.package, entry, args, options)?;
        let entry = broker.entry().to_owned();
        self.package = broker.root().to_owned();
        self.dependencies = None;
        self.desktop = Some(Arc::new(broker));
        Ok((&self.package, entry))
    }

    pub(crate) fn with_interpreter(mut self, root: &Path) -> Self {
        self.interpreter = Some(root.to_path_buf());
        self
    }

    pub(crate) fn with_dependencies(mut self, path: &Path, package: &Path) -> Self {
        self.package = package.to_owned();
        self.dependencies = Some(path.to_path_buf());
        self
    }

    fn scope(&self, cwd: &Path, scratch: &Path) -> io::Result<(SandboxScope, PathBuf)> {
        // Dependencies may contain a private copy of the package. Never grant
        // its parent when the interpreter uses the immutable package instead.
        let package = self.package.canonicalize()?;
        let data = self.data.canonicalize()?;
        if package != self.package
            || data != self.data
            || cwd.canonicalize()? != cwd
            || (!cwd.starts_with(&package) && !cwd.starts_with(&data))
        {
            return Err(io::Error::other(
                "MCP package, data or working directory changed",
            ));
        }
        let mut roots = vec![
            (data.clone(), SandboxDirAccess::ReadWrite),
            (scratch.canonicalize()?, SandboxDirAccess::ReadWrite),
        ];
        if let Some(interpreter) = &self.interpreter {
            if interpreter.parent().is_none() || interpreter.canonicalize()? != *interpreter {
                return Err(io::Error::other("MCP interpreter directory changed"));
            }
            roots.push((interpreter.clone(), SandboxDirAccess::ReadOnly));
        }
        if let Some(helper) = &self.helper {
            roots.push((helper.clone(), SandboxDirAccess::ReadOnly));
        }
        let mut code = package;
        if let Some(runtime) = &self.dependencies {
            let path = runtime.canonicalize()?;
            if path != *runtime {
                return Err(io::Error::other("MCP runtime directory changed"));
            }
            if code.starts_with(&path) {
                code = path;
            } else {
                roots.push((path, SandboxDirAccess::ReadOnly));
            }
        }
        roots.push((code.clone(), SandboxDirAccess::ReadOnly));
        let open = |path: &Path| Dir::open_local(path).map_err(io::Error::other);
        let command_dir = open(if cwd.starts_with(&data) { &data } else { &code })?;
        let relative = command_dir
            .strip_canonical_prefix(cwd)
            .map_err(io::Error::other)?;
        let grants = roots
            .into_iter()
            .map(|(path, access)| Ok(SandboxDirGrant::new(open(&path)?, access)))
            .collect::<io::Result<Vec<_>>>()?;
        let scope = SandboxScope::new(command_dir, grants, vec![])
            .map(|scope| scope.with_host_read(HostReadScope::Minimal))
            .map_err(io::Error::other)?;
        Ok((scope, Path::new(".").join(relative)))
    }

    fn state(&self) -> serde_json::Value {
        let network = if self.hosts.is_empty() {
            serde_json::json!({"mode": "denied"})
        } else {
            serde_json::json!({"mode": "managed", "protocol":"https-connect", "hosts":self.hosts,"port":443})
        };
        let state = serde_json::json!({
            "version": 1,
            "filesystem": {"pluginRoot":"readOnly","pluginData":"readWrite","workspace":"none"},
            "network":network
        });
        #[cfg(windows)]
        if let Some(broker) = &self.desktop {
            let mut state = state;
            state["desktop"] =
                serde_json::json!({"application":broker.application(), "mode":"brokered"});
            return state;
        }
        state
    }
}

impl StdioExecutor for PluginSandbox {
    fn start(
        &self,
        command: &StdioServerCommand,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> io::Result<Execution> {
        command.check_authority()?;
        let cwd = command
            .current_dir()
            .ok_or_else(|| io::Error::other("Missing MCP working directory"))?;
        let scratch = tempfile::Builder::new().prefix("ash-mcp-").tempdir()?;
        let launcher = crate::child_launcher::Launcher::acquire().unwrap_or_else(|error| {
            log::warn!("MCP child launcher unavailable: {error}");
            None
        });
        let mut sandbox = self.clone();
        sandbox.helper = launcher
            .as_ref()
            .and_then(|l| l.path.parent())
            .map(Path::to_owned);
        let (scope, relative) = sandbox.scope(cwd, scratch.path())?;
        let mut request = SandboxCommand::new(command.program(), command.arguments(), relative);
        #[cfg(windows)]
        if let Some(node) = &self.managed_node {
            if node.as_os_str() != command.program() {
                return Err(io::Error::other("Managed Node interpreter changed"));
            }
            request = request.with_managed_node();
        }
        #[cfg(windows)]
        if let Some(broker) = &self.desktop {
            if self.managed_node.is_none()
                || cwd != broker.root()
                || !matches!(command.arguments(), [flag, entry] if flag == "--no-global-search-paths" && Path::new(entry) == broker.entry())
            {
                return Err(io::Error::other("Desktop service launch changed"));
            }
        }
        let mut env = command
            .environment()
            .iter()
            .map(|(key, value)| Ok((unicode(key)?, unicode(value)?)))
            .collect::<io::Result<Vec<_>>>()?;
        let temporary = unicode(scratch.path().canonicalize()?.as_os_str())?;
        env.retain(|(key, _)| {
            let upper = key.to_ascii_uppercase();
            upper != "ASH_MCP_SESSION"
                && !upper.ends_with("_PROXY")
                && !matches!(
                    upper.as_str(),
                    "TMPDIR" | "TMP" | "TEMP" | "HOME" | "USERPROFILE"
                )
        });
        for key in ["TMPDIR", "TMP", "TEMP", "HOME", "USERPROFILE"] {
            env.push((key.into(), temporary.clone()));
        }
        let mut state = self.state();
        let metadata = if let Some(helper) = launcher.as_ref().and_then(|l| l.path.to_str()) {
            let mut random = [0; 16];
            getrandom::getrandom(&mut random)
                .map_err(|_| io::Error::other("Missing MCP session identity"))?;
            let session = format!("{:032x}", u128::from_le_bytes(random));
            env.push(("ASH_MCP_SESSION".into(), session.clone()));
            state["session"] = session.into();
            Some(serde_json::json!({"executable":helper, "argument":"--ash-mcp-child"}))
        } else {
            None
        };
        let (network, proxy) = if self.hosts.is_empty() {
            (NetworkAccess::Denied, None)
        } else {
            let hosts = self.hosts.clone();
            let policy = NetworkPolicyHandle::new(move |request, _| {
                let decision = decide_network(&hosts, &request);
                async move { decision }
            });
            let proxy = NetworkProxy::start(policy, cancellation)?;
            let port = proxy.port().try_into().expect("bound port");
            request = request.with_network_proxy(ManagedNetworkAccess::new(port));
            env.extend(
                ProxyEnvironment::new(port)
                    .variables()
                    .into_iter()
                    .map(|(key, value)| (key.to_owned(), value)),
            );
            (NetworkAccess::Managed, Some(proxy))
        };
        let policy = SandboxPolicy::new(FileSystemAccess::DirectoryWrite, network)
            .with_isolated_service(ash_sandboxing::ServiceLimits::from_host()?);
        #[cfg(windows)]
        let policy = if self.desktop.is_none()
            && std::env::var_os("ASH_MCP_WINDOWS_ACCOUNT").as_deref()
                == Some(std::ffi::OsStr::new("1"))
        {
            policy
                .with_host_acl_changes(ash_sandboxing::HostAclChanges::ScopedWithTraversal)
                .with_file_system_isolation(ash_sandboxing::FileSystemIsolation::WindowsAccount)
        } else if network == NetworkAccess::Denied {
            policy
                .with_host_acl_changes(ash_sandboxing::HostAclChanges::Scoped)
                .with_file_system_isolation(
                    ash_sandboxing::FileSystemIsolation::WindowsAppContainer,
                )
        } else {
            policy
        };
        let backend =
            exec_server::LocalSandbox::new(InstallContext::current()).build_for_service(policy);
        let manager = SandboxManager::new(scope.command_dir().clone(), backend);
        let prepared = manager
            .prepare_scoped(&request, policy, &scope)
            .map_err(io::Error::other)?;
        if prepared.kind() != SandboxKind::Restricted {
            return Err(io::Error::other("MCP isolation is unavailable"));
        }
        command.check_authority()?;
        if cancellation.is_cancelled() {
            return Err(io::Error::other("MCP launch cancelled"));
        }
        let child = prepared
            .spawn(&env)
            .map_err(io::Error::other)?
            .with_resource_protection([self.data.clone(), scratch.path().to_owned()], None)?;
        Ok(Execution {
            child,
            resources: Box::new((proxy, scratch, launcher)),
            #[cfg(windows)]
            desktop: self.desktop.clone().map(|broker| (broker, command.clone())),
            sandbox_state: Some(state),
            sandbox_launcher: metadata,
        })
    }
}

fn unicode(value: &std::ffi::OsStr) -> io::Result<String> {
    value
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| io::Error::other("MCP sandbox requires Unicode paths and environment"))
}

fn decide_network(hosts: &BTreeSet<String>, request: &NetworkRequest) -> NetworkDecision {
    let host = request.host();
    if request.protocol() == NetworkProtocol::HttpsConnect
        && request.port() == 443
        && host != "localhost"
        && !host.ends_with(".localhost")
        && host.parse::<std::net::IpAddr>().is_err()
        && hosts.contains(host)
    {
        NetworkDecision::Allow
    } else {
        NetworkDecision::Deny("Destination outside approved MCP hosts".into())
    }
}

pub(crate) fn bind(
    command: StdioServerCommand,
    sandbox: Option<PluginSandbox>,
    fence: Arc<dyn RuntimeInvocationFence>,
) -> StdioServerCommand {
    let command = command.with_authority(move || fence.authorizes());
    match sandbox {
        Some(sandbox) => command.with_launcher(Arc::new(ExecutorStdioServerLauncher(sandbox))),
        None => command,
    }
}

#[cfg(test)]
#[path = "stdio_server_launcher_tests.rs"]
mod tests;
