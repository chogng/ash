//! A single sampler per execution host. PIDs are observation keys only. The
//! owner of the live process handle is the only code allowed to stop its tree.
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::Weak;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use std::time::Instant;
use sysinfo::Pid;
use sysinfo::ProcessRefreshKind;
use sysinfo::ProcessesToUpdate;
use sysinfo::System;

const INTERVAL: Duration = Duration::from_secs(5);
const DISK_INTERVAL: Duration = Duration::from_secs(60);
const STOPPED: &str = "Ash stopped this process tree after sustained high memory use under system pressure. The operation is incomplete. Do not retry automatically.";

#[derive(Default)]
struct Registry {
    running: bool,
    watches: Vec<Weak<Registration>>,
}

static REGISTRY: Mutex<Registry> = Mutex::new(Registry {
    running: false,
    watches: Vec::new(),
});

pub fn host_warn_only() -> bool {
    std::env::var_os("ASH_RESOURCE_PROTECTION").as_deref() == Some(std::ffi::OsStr::new("warn"))
}

/// The host shares one decision across commands, but attributes each stop
/// to the thread that issued that specific command.
#[derive(Clone, Default)]
pub struct SessionProtection {
    lifted: Arc<AtomicBool>,
    on_stop: Option<Arc<dyn Fn(u64, u64) + Send + Sync>>,
}

impl PartialEq for SessionProtection {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.lifted, &other.lifted)
    }
}

impl Eq for SessionProtection {}

impl SessionProtection {
    pub fn for_command(&self, callback: impl Fn(u64, u64) + Send + Sync + 'static) -> Self {
        Self {
            lifted: self.lifted.clone(),
            on_stop: Some(Arc::new(callback)),
        }
    }

    pub fn enabled(&self) -> bool {
        !self.lifted.load(Ordering::Acquire)
    }

    pub fn allow_high_memory(&self) {
        self.lifted.store(true, Ordering::Release);
    }

    pub fn session_deleted(&self) {
        self.lifted.store(false, Ordering::Release);
    }
}

struct Registration {
    session: Option<SessionProtection>,
    leader: Pid,
    storage: Vec<PathBuf>,
    pending: OnceLock<(u64, u64)>,
    stopped: Arc<OnceLock<String>>,
}

/// A registration lasts only as long as the owning process handle.
pub struct Watch(Arc<Registration>);

impl Watch {
    pub fn register(pid: u32, storage: impl IntoIterator<Item = PathBuf>) -> io::Result<Self> {
        Self::register_scoped(pid, storage, None)
    }

    pub fn register_scoped(
        pid: u32,
        storage: impl IntoIterator<Item = PathBuf>,
        session: Option<SessionProtection>,
    ) -> io::Result<Self> {
        let watch = Arc::new(Registration {
            session,
            leader: Pid::from_u32(pid),
            storage: storage.into_iter().collect(),
            pending: OnceLock::new(),
            stopped: Arc::default(),
        });
        let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
        if !registry.running {
            thread::Builder::new()
                .name("ash-resource-protection".into())
                .spawn(sample)?;
            registry.running = true;
        }
        registry.watches.push(Arc::downgrade(&watch));
        Ok(Self(watch))
    }

    fn failure(&self) -> Option<io::Error> {
        if let Some(reason) = self.0.stopped.get() {
            return Some(io::Error::other(reason.clone()));
        }
        (self.0.pending.get().is_some()
            && self
                .0
                .session
                .as_ref()
                .is_some_and(SessionProtection::enabled))
        .then(|| io::Error::other(STOPPED))
    }

    /// Report a scoped stop only after the owner closes its live process.
    pub fn stop_if_needed(&self, close: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
        let Some(error) = self.failure() else {
            return Ok(());
        };
        close()?;
        if let Some(&(used, total)) = self.0.pending.get()
            && self.0.stopped.set(STOPPED.to_owned()).is_ok()
            && let Some(callback) = self.0.session.as_ref().and_then(|s| s.on_stop.as_ref())
        {
            callback(used, total);
        }
        Err(error)
    }

    pub fn reason(&self) -> Arc<OnceLock<String>> {
        self.0.stopped.clone()
    }
}

/// Check free space on the volume without enumerating any files.
pub fn low_disk_space(path: &Path) -> bool {
    fs2::statvfs(path).is_ok_and(|volume| {
        volume.available_space() < (volume.total_space() / 20).min(1024 * 1024 * 1024)
    })
}

#[cfg(target_os = "macos")]
fn footprint(pid: Pid, _: &sysinfo::Process) -> Option<(u64, u64)> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::uninit();
    // SAFETY: the requested version matches the size and alignment of info.
    let result = unsafe {
        libc::proc_pid_rusage(
            pid.as_u32() as i32,
            libc::RUSAGE_INFO_V2,
            info.as_mut_ptr().cast(),
        )
    };
    if result != 0 {
        return None;
    }
    // SAFETY: a successful proc_pid_rusage initialized the v2 structure.
    let info = unsafe { info.assume_init() };
    Some((info.ri_proc_start_abstime, info.ri_phys_footprint))
}

#[cfg(any(target_os = "linux", test))]
fn linux_private_bytes(status: &str) -> Option<u64> {
    let bytes = |key: &str| {
        status
            .lines()
            .find_map(|line| line.strip_prefix(key))?
            .trim()
            .strip_suffix(" kB")?
            .trim()
            .parse::<u64>()
            .ok()?
            .checked_mul(1024)
    };
    bytes("RssAnon:")?.checked_add(bytes("VmSwap:")?)
}

#[cfg(target_os = "linux")]
fn footprint(pid: Pid, process: &sysinfo::Process) -> Option<(u64, u64)> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    Some((process.start_time(), linux_private_bytes(&status)?))
}

#[cfg(windows)]
fn footprint(_: Pid, process: &sysinfo::Process) -> Option<(u64, u64)> {
    // On Windows sysinfo maps this to PROCESS_MEMORY_COUNTERS_EX.PrivateUsage
    // (private committed bytes), including pages that left the working set.
    Some((process.start_time(), process.virtual_memory()))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn footprint(_: Pid, process: &sysinfo::Process) -> Option<(u64, u64)> {
    Some((process.start_time(), process.memory()))
}

#[cfg(any(not(target_os = "macos"), test))]
fn under_pressure(total: u64, available: u64) -> bool {
    total > 0 && available < total / 20
}

#[cfg(target_os = "macos")]
fn native_pressure() -> Option<bool> {
    let mut pressure = 0i32;
    let mut size = size_of_val(&pressure);
    // SAFETY: sysctlbyname writes at most the supplied length into a live
    // integer. No new value is passed. Unknown levels do not justify stopping a command.
    let result = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&raw mut pressure).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if result != 0 || size != size_of_val(&pressure) {
        return None;
    }
    match pressure {
        1 => Some(false),
        2 | 4 => Some(true),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn memory_pressure(_: &System) -> bool {
    native_pressure().unwrap_or(false)
}

#[cfg(not(target_os = "macos"))]
fn memory_pressure(system: &System) -> bool {
    under_pressure(system.total_memory(), system.available_memory())
}

#[derive(Default)]
struct PressureGuard {
    history: HashMap<Pid, (Weak<Registration>, u64, Instant)>,
    warned: bool,
}

impl PressureGuard {
    fn observe<'a>(
        &mut self,
        total: u64,
        observations: impl IntoIterator<Item = (&'a Arc<Registration>, Pid, u64, u64)>,
        warn_only: bool,
    ) {
        let now = Instant::now();
        let threshold = total.max(16 << 30).saturating_mul(2);
        let mut next = HashMap::new();
        let mut largest = None;
        for (watch, pid, start, usage) in observations {
            if total == 0
                || start == 0
                || usage < threshold
                || watch.stopped.get().is_some()
                || watch.pending.get().is_some()
                || watch.session.as_ref().is_some_and(|s| !s.enabled())
            {
                continue;
            }
            let owner = Arc::downgrade(watch);
            if let Some((prior, since, time)) = self.history.get(&pid)
                && prior.ptr_eq(&owner)
                && *since == start
                && now.duration_since(*time) <= Duration::from_secs(60)
                && largest.is_none_or(|(bytes, _)| usage > bytes)
            {
                largest = Some((usage, watch));
            }
            next.insert(pid, (owner, start, now));
        }
        self.history = next;
        let Some((usage, watch)) = largest else {
            return;
        };
        if warn_only {
            if !self.warned {
                log::warn!(
                    "Sustained high process memory use under system pressure. Automatic termination is disabled for this host session."
                );
                self.warned = true;
            }
            return;
        }
        if watch.session.is_some() {
            let _ = watch.pending.set((usage, total));
        } else {
            // Shared MCP transports observe the reason directly.
            let _ = watch.stopped.set(STOPPED.to_owned());
        }
        self.history.clear();
    }
}

fn sample() {
    let mut system = System::new();
    let mut guard = PressureGuard::default();
    let mut disk_check = Instant::now();
    let mut low = false;
    let warn_only = host_warn_only();
    loop {
        thread::sleep(INTERVAL);
        let watches = {
            let mut registry = REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            let active: Vec<_> = registry.watches.iter().filter_map(Weak::upgrade).collect();
            if active.is_empty() {
                registry.running = false;
                registry.watches.clear();
                return;
            }
            registry.watches.retain(|w| w.strong_count() != 0);
            active
        };
        if Instant::now() >= disk_check {
            let scarce = low_disk_space(&std::env::temp_dir())
                || watches
                    .iter()
                    .flat_map(|w| &w.storage)
                    .any(|path| low_disk_space(path));
            if scarce && !low {
                log::warn!(
                    "Ash is low on disk space. Unused temporary packages can be reclaimed. Persistent plugin data is preserved."
                );
            }
            low = scarce;
            disk_check = Instant::now() + DISK_INTERVAL;
        }
        system.refresh_memory();
        if !memory_pressure(&system) {
            guard = PressureGuard::default();
            continue;
        }
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_memory().without_tasks(),
        );
        let mut children = HashMap::<Pid, Vec<Pid>>::new();
        for (id, process) in system.processes() {
            if let Some(parent) = process.parent() {
                children.entry(parent).or_default().push(*id);
            }
        }
        let observations = watches.iter().filter_map(|watch| {
            system.process(watch.leader)?;
            let mut pending = vec![watch.leader];
            let mut seen = std::collections::HashSet::new();
            let mut largest = None;
            while let Some(id) = pending.pop() {
                if seen.insert(id)
                    && let Some(process) = system.process(id)
                {
                    if let Some((start, usage)) = footprint(id, process)
                        && largest.is_none_or(|(_, _, _, bytes)| usage > bytes)
                    {
                        largest = Some((watch, id, start, usage));
                    }
                    pending.extend(children.get(&id).into_iter().flatten().copied());
                }
            }
            largest
        });
        guard.observe(system.total_memory(), observations, warn_only);
    }
}

#[cfg(test)]
#[path = "resource_protection_tests.rs"]
mod tests;
