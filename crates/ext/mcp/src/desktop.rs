//! Sandboxed adapters correlate requests with host-approved tool calls.
//! Only the fixed native document interface runs on the interactive desktop.
#[path = "desktop_calls.rs"]
mod calls;

use ash_core_plugins::DesktopGrant;
use ash_plugin::AgentStdioOptions;
use ash_rmcp_client::StdioServerCommand;
use ash_windows_desktop::RequestFiles;
use ash_windows_desktop::Target;
use ash_windows_desktop::Worker;
use calls::Calls;
use calls::Scope;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::mpsc;
use std::thread;
use tempfile::TempDir;

const PREFIX: &str = "@ash-desktop ";
const CHANNEL: &str = "ash-desktop.cjs";

struct Connection {
    owner: Scope,
    worker: Worker,
    pending: mpsc::SyncSender<RequestFiles>,
}

pub(crate) struct Broker {
    _snapshot: TempDir,
    root: PathBuf,
    entry: PathBuf,
    application: String,
    target: Target,
}

fn denied() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "Desktop access denied")
}

// Import only verified files from one directory. Never resolve a caller's path
// on the desktop or include extra modules from the package's runtime tree.
fn read_file(root: &Path, name: &str) -> io::Result<String> {
    if !name.ends_with(".cjs")
        || name.len() > 128
        || name.eq_ignore_ascii_case(CHANNEL)
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
    {
        return Err(denied());
    }
    let path = root.join(name);
    if !fs::symlink_metadata(&path)?.is_file() || path.canonicalize()? != path {
        return Err(denied());
    }
    let mut text = String::new();
    fs::File::open(path)?
        .take(65537)
        .read_to_string(&mut text)?;
    if text.len() > 65536 || text.contains('\0') {
        return Err(denied());
    }
    Ok(text)
}

impl Broker {
    pub(crate) fn prepare(
        grant: &DesktopGrant,
        package: &Path,
        entry: &Path,
        args: &[String],
        options: &AgentStdioOptions,
    ) -> io::Result<Self> {
        let access = grant
            .authorize(options.desktop_access.as_ref())
            .ok_or_else(denied)?;
        let source = entry.parent().ok_or_else(denied)?;
        let main = entry
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(denied)?;
        if !source.starts_with(package)
            || source.canonicalize()? != source
            || !args.is_empty()
            || !options.env.is_empty()
            || options.cwd.is_some()
            || access.modules.len() > 32
        {
            return Err(denied());
        }
        let mut files = BTreeMap::new();
        for name in std::iter::once(main).chain(access.modules.iter().map(String::as_str)) {
            let text = read_file(source, name)?;
            if files.insert(name, text).is_some() {
                return Err(denied());
            }
        }
        let snapshot = tempfile::Builder::new().prefix("ash-desktop-").tempdir()?;
        let root = snapshot.path().canonicalize()?;
        fs::write(root.join(CHANNEL), include_str!("desktop_channel.cjs"))?;
        for (name, text) in files {
            fs::write(root.join(name), text)?;
        }
        Ok(Self {
            _snapshot: snapshot,
            entry: root.join(main),
            root,
            application: access.application.clone(),
            target: serde_json::from_str(&grant.target_json())?,
        })
    }

    pub(crate) fn entry(&self) -> &Path {
        &self.entry
    }

    pub(crate) fn application(&self) -> &str {
        &self.application
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn attach(
        self: Arc<Self>,
        authority: StdioServerCommand,
        input: impl Read + Send + 'static,
        stdin: Box<dyn Write + Send>,
        stderr: Box<dyn Read + Send>,
    ) -> io::Result<Workers> {
        let calls = Arc::new(Mutex::new(Calls::default()));
        let workers = Workers {
            calls: calls.clone(),
        };
        let output = Arc::new(Mutex::new(stdin));
        // RMCP and desktop replies share stdin. Hold the lock for a full line,
        // including messages larger than a single pipe buffer.
        let mcp = output.clone();
        let inbound = calls.clone();

        thread::Builder::new()
            .name("desktop-mcp".into())
            .spawn(move || {
                let _ = lines(input, |line| {
                    // Revoke before forwarding disconnect and closing the worker.
                    let closing = inbound.lock().map_err(|_| denied())?.request(line)?;
                    write_line(&mcp, line.as_bytes())?;
                    if let Some(id) = closing {
                        inbound.lock().map_err(|_| denied())?.close_session(&id);
                    }
                    Ok(())
                });
                shutdown(&inbound);
            })?;
        thread::Builder::new()
            .name("desktop-requests".into())
            .spawn(move || {
                let result = lines(stderr, |line| {
                    let Some(frame) = line.strip_prefix(PREFIX) else {
                        return Ok(());
                    };
                    let request = serde_json::from_str(frame)?;
                    authority.check_authority()?;
                    self.dispatch(&calls, &output, request)
                });
                if result.is_err() {
                    log::warn!("Desktop channel closed unexpectedly");
                }
                shutdown(&calls);
            })?;
        Ok(workers)
    }

    fn dispatch(&self, calls: &Mutex<Calls>, output: &Input, request: Request) -> io::Result<()> {
        let Request {
            id,
            action,
            call,
            data,
        } = request;
        let mut state = calls.lock().map_err(|_| denied())?;
        if matches!(action, Action::Close) {
            state.children.remove(&id);
            return Ok(());
        }
        if state.closed {
            return Err(denied());
        }
        let (scope, invocation) = state.authorize(&call)?;
        if matches!(action, Action::Probe) != (scope == Scope::Probe) {
            return Err(denied());
        }
        match action {
            Action::Probe => {
                drop(state);
                reply(output, id, Value::Bool(self.target.installed()))?;
                reply(output, id, Value::Null)?;
            }
            Action::Open => {
                if !data.is_null() || state.children.contains_key(&id) || state.children.len() >= 32
                {
                    return Err(denied());
                }
                drop(state);
                // Neither signature verification nor process creation holds the
                // authorization lock. Check the call again before exposing it.
                match start_worker(&self.target) {
                    Ok(mut child) => {
                        let mut state = calls.lock().map_err(|_| denied())?;
                        if state.closed || state.authorize(&call)?.0 != scope {
                            return Err(denied());
                        }
                        let stdout = child.process.stdout.take().ok_or_else(denied)?;
                        let output = output.clone();
                        // Each connection serves one request at a time. Release
                        // host files on its native reply, before notifying JS.
                        let (pending, replies) = mpsc::sync_channel(1);
                        state.children.insert(
                            id,
                            Connection {
                                owner: scope,
                                worker: child,
                                pending,
                            },
                        );
                        thread::Builder::new()
                            .name("desktop-reply".into())
                            .spawn(move || {
                                let _ = lines(stdout, |line| {
                                    drop(replies.try_recv().map_err(|_| denied())?);
                                    reply(&output, id, serde_json::from_str(line)?)
                                });
                                let _ = reply(&output, id, Value::Null);
                            })?;
                    }
                    Err(error) => {
                        log::warn!("Native desktop bridge unavailable: {error}");
                        reply(output, id, Value::Null)?;
                    }
                }
            }
            Action::Write => {
                let child = state.children.get(&id).ok_or_else(denied)?;
                if child.owner != scope || !matches!(scope, Scope::Session(_)) || !data.is_object()
                {
                    return Err(denied());
                }
                drop(state);
                // Pass only the opaque snapshot stamp from the sandbox. Targets,
                // operations and arguments always come from the original call.
                let stamp = data["stamp"]
                    .as_str()
                    .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()));
                let Ok((payload, files)) = self.target.prepare_request(invocation, stamp) else {
                    return reply(output, id, serde_json::json!({"kind":"unavailable"}));
                };
                // Preparing a picture may have taken time. Recheck the session
                // and window after doing that work outside the authority lock.
                let mut state = calls.lock().map_err(|_| denied())?;
                if state.closed || state.authorize(&call)?.0 != scope {
                    return Err(denied());
                }
                let child = state.children.get_mut(&id).ok_or_else(denied)?;
                child.worker.check_target().map_err(io::Error::other)?;
                let mut stdin = child.worker.process.stdin.take().ok_or_else(denied)?;
                child.pending.try_send(files).map_err(|_| denied())?;
                drop(state);
                if writeln!(stdin, "{payload}").is_err() {
                    drop(stdin);
                    calls.lock().map_err(|_| denied())?.children.remove(&id);
                    reply(output, id, Value::Null)?;
                } else if let Some(child) =
                    calls.lock().map_err(|_| denied())?.children.get_mut(&id)
                {
                    child.worker.process.stdin = Some(stdin);
                }
            }
            Action::Close => unreachable!(),
        }
        Ok(())
    }
}

pub(crate) struct Workers {
    calls: Arc<Mutex<Calls>>,
}

impl Workers {
    pub(crate) fn monitor(&self) -> impl FnOnce(&mut dyn Read, &mut dyn Write) + Send + 'static {
        let calls = self.calls.clone();
        move |input, output| {
            let _ = lines(input, |line| {
                calls.lock().map_err(|_| denied())?.response(line)?;
                writeln!(output, "{line}")
            });
            shutdown(&calls);
        }
    }
}

impl Drop for Workers {
    fn drop(&mut self) {
        shutdown(&self.calls);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: u32,
    action: Action,
    #[serde(default)]
    call: Value,
    #[serde(default)]
    data: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Open,
    Probe,
    Write,
    Close,
}

type Input = Arc<Mutex<Box<dyn Write + Send>>>;

fn shutdown(calls: &Mutex<Calls>) {
    if let Ok(mut state) = calls.lock() {
        state.shutdown();
    }
}

fn start_worker(target: &Target) -> io::Result<Worker> {
    let host = arg0::registered_host();
    #[cfg(test)]
    let fixture = std::env::var_os("ASH_TEST_MCP_HOST").map(PathBuf::from);
    #[cfg(test)]
    let host = host.or(fixture.as_deref());
    #[cfg(test)]
    if let Ok(pid) = std::env::var("ASH_TEST_EXCEL_PID") {
        return target
            .start_fixture(
                host.ok_or_else(denied)?,
                pid.parse().map_err(io::Error::other)?,
            )
            .map_err(io::Error::other);
    }
    target
        .start(host.ok_or_else(denied)?)
        .map_err(io::Error::other)
}

fn lines(input: impl Read, mut handle: impl FnMut(&str) -> io::Result<()>) -> io::Result<()> {
    let mut reader = BufReader::new(input);
    let mut line = String::new();
    loop {
        line.clear();
        if reader.by_ref().take(8 * 1024 * 1024).read_line(&mut line)? == 0 {
            return Ok(());
        }
        if !line.ends_with('\n') {
            return Err(io::Error::other("Invalid desktop message"));
        }
        handle(line.trim_end())?;
    }
}

fn reply(output: &Input, id: u32, data: Value) -> io::Result<()> {
    let body = serde_json::json!({"id":id,"data":data});
    write_line(output, format!("{PREFIX}{body}").as_bytes())
}

fn write_line(output: &Input, line: &[u8]) -> io::Result<()> {
    let mut out = output
        .lock()
        .map_err(|_| io::Error::other("Desktop channel closed"))?;
    out.write_all(line)?;
    out.write_all(b"\n")
}

#[cfg(test)]
#[path = "desktop_tests.rs"]
mod tests;
