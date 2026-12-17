//! Supplement native limits with a portable watchdog. Only the retained
//! process handle can terminate the tree. PIDs are used for observation only.
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use crate::ServiceLimits;
use sysinfo::Pid;
use sysinfo::ProcessRefreshKind;
use sysinfo::ProcessesToUpdate;
use sysinfo::System;

/// Samples service descendants and writable roots while the owner polls its process.
pub struct ServiceMonitor {
    limits: ServiceLimits,
    roots: Vec<PathBuf>,
    system: System,
    last_sample: Instant,
    high_cpu: u32,
    tick: u32,
    capacity: f32,
}

impl ServiceMonitor {
    /// Check pre-existing data before starting a service.
    pub fn new(
        limits: ServiceLimits,
        roots: impl IntoIterator<Item = PathBuf>,
    ) -> io::Result<Self> {
        let monitor = Self {
            limits,
            roots: roots.into_iter().collect(),
            system: System::new(),
            last_sample: Instant::now(),
            high_cpu: 0,
            tick: 0,
            capacity: thread::available_parallelism().map_or(1, usize::from) as f32,
        };
        monitor.check_storage()?;
        Ok(monitor)
    }

    fn check_storage(&self) -> io::Result<()> {
        let mut remaining = self.limits.storage_bytes;
        let mut count = 100_000usize;
        let mut pending = self.roots.to_vec();
        while let Some(path) = pending.pop() {
            let metadata = match fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    continue;
                }
            }
            if metadata.is_dir() {
                for entry in fs::read_dir(path)? {
                    count = count
                        .checked_sub(1)
                        .ok_or_else(|| io::Error::other("MCP entry limit exceeded"))?;
                    pending.push(entry?.path());
                }
            } else if metadata.is_file() {
                remaining = remaining
                    .checked_sub(metadata.len())
                    .ok_or_else(|| io::Error::other("MCP storage limit exceeded"))?;
            }
        }
        Ok(())
    }

    pub(crate) fn check(&mut self, pid: u32) -> io::Result<()> {
        if self.last_sample.elapsed() < Duration::from_secs(1) {
            return Ok(());
        }
        self.last_sample = Instant::now();
        self.tick = self.tick.wrapping_add(1);
        let (cpu, memory) = tree_usage(&mut self.system, Pid::from_u32(pid));
        self.high_cpu = if cpu > self.limits.cpu_percent as f32 * self.capacity {
            self.high_cpu + 1
        } else {
            0
        };
        if memory > self.limits.memory_bytes || self.high_cpu >= 10 {
            return Err(io::Error::other("MCP process tree exceeded service limits"));
        }
        if self.tick.is_multiple_of(5) {
            self.check_storage()?;
        }
        Ok(())
    }
}

fn tree_usage(system: &mut System, leader: Pid) -> (f32, u64) {
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .without_tasks(),
    );
    let mut tree = HashSet::from([leader]);
    loop {
        let before = tree.len();
        for (id, process) in system.processes() {
            if process
                .parent()
                .is_some_and(|parent| tree.contains(&parent))
            {
                tree.insert(*id);
            }
        }
        if before == tree.len() {
            break;
        }
    }
    tree.into_iter().filter_map(|pid| system.process(pid)).fold(
        (0.0, 0u64),
        |(cpu, mem), process| {
            (
                cpu + process.cpu_usage(),
                mem.saturating_add(process.memory()),
            )
        },
    )
}

#[cfg(test)]
#[path = "service_limits_tests.rs"]
mod tests;
