use super::DEADLINE;
use super::finish;
use super::launch;
use super::python;
use super::until;
use crate::ProcessSignal;
use anyhow::Context;
use std::io;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;
use tokio::runtime::Builder;
use tokio::time::timeout;

#[test]
fn no_reactor_returns_an_error_before_launch() -> anyhow::Result<()> {
    let rt = Builder::new_current_thread().enable_time().build()?;
    let error = rt.block_on(launch("/bin/true", &[])).unwrap_err();
    assert_eq!(
        error.to_string(),
        "PTY I/O requires a Tokio runtime with I/O enabled"
    );
    Ok(())
}

#[tokio::test]
async fn interrupt_targets_the_foreground_group_without_killing_the_shell() -> anyhow::Result<()> {
    let mut child = python(
        r#"
import os, signal
signal.alarm(15)
signal.signal(signal.SIGTTOU, signal.SIG_IGN)
task = os.fork()
if not task:
    os.setpgid(0, 0)
    os.tcsetpgrp(0, os.getpgrp())
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    print("job is active")
    signal.pause()
    os._exit(72)
_, status = os.waitpid(task, 0)
os.tcsetpgrp(0, os.getpgrp())
assert os.WIFSIGNALED(status) and os.WTERMSIG(status) == signal.SIGINT
print("shell resumed")
input()
"#,
    )
    .await?;
    until(&mut child, "job is active").await?;
    assert_eq!(child.session.has_child_processes(), Some(true));
    child.session.signal(ProcessSignal::Interrupt)?;
    until(&mut child, "shell resumed").await?;
    assert_eq!(child.session.has_child_processes(), Some(false));
    child.session.writer_sender().send(b"\n".to_vec()).await?;
    assert_eq!(finish(child).await?.0, 0);
    Ok(())
}

fn exists(pid: i32) -> io::Result<bool> {
    // SAFETY: signal zero queries a child PID reported by the fixture.
    if unsafe { libc::kill(pid, 0) } == 0 {
        Ok(true)
    } else {
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ESRCH) => Ok(false),
            _ => Err(error),
        }
    }
}

async fn read_pid(child: &mut crate::SpawnedProcess) -> anyhow::Result<i32> {
    let line = until(child, "\n").await?;
    let pid = line.trim().parse::<i32>()?;
    anyhow::ensure!(
        pid > 1 && pid != std::process::id() as i32,
        "invalid child PID"
    );
    Ok(pid)
}

#[tokio::test]
async fn termination_reaches_both_inherited_and_new_process_groups() -> anyhow::Result<()> {
    for group in ["pass", "os.setpgid(0, 0)"] {
        let mut child = python(&format!(
            r#"
import os, signal
signal.signal(signal.SIGHUP, signal.SIG_IGN)
if os.fork() == 0:
    {group}
    print(os.getpid())
signal.alarm(15)
signal.pause()
"#
        ))
        .await?;
        let descendant = read_pid(&mut child).await?;
        assert!(exists(descendant)?);
        child.session.terminate();
        timeout(DEADLINE, child.exit_rx).await??;
        timeout(Duration::from_secs(3), async {
            while exists(descendant)? {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            anyhow::Ok(())
        })
        .await??;
    }
    Ok(())
}

#[tokio::test]
async fn canonical_eof_follows_the_final_bytes_even_when_writes_are_partial() -> anyhow::Result<()>
{
    let mut child = python(
        r#"
import sys, signal, termios
signal.alarm(15)
settings = termios.tcgetattr(0)
settings[3] &= ~termios.ECHO
settings[6][termios.VEOF] = b'\x1e'
termios.tcsetattr(0, termios.TCSANOW, settings)
print("reading")
data = sys.stdin.buffer.read()
assert data == (b'0123456789abcdef\n' * 65536) + b'end\n', len(data)
print("accepted", len(data))
"#,
    )
    .await?;
    until(&mut child, "reading\r\n").await?;
    let writer = child.session.writer_sender();
    writer.send(b"0123456789abcdef\n".repeat(65536)).await?;
    writer.send(b"end".to_vec()).await?;
    drop(writer);
    child.session.close_stdin();
    assert!(child.session.writer_sender().is_closed());
    let (status, text) = finish(child).await?;
    assert_eq!(status, 0, "{text}");
    assert_eq!(text.trim(), "accepted 1114116");
    Ok(())
}

#[tokio::test]
async fn losing_the_consumer_does_not_block_the_producer() -> anyhow::Result<()> {
    let terminal =
        python("import signal,sys; signal.alarm(15); sys.stdout.buffer.write(b'z' * 4194304)")
            .await?;
    drop(terminal.stdout_rx);
    assert_eq!(timeout(DEADLINE, terminal.exit_rx).await??, 0);
    Ok(())
}

#[test]
fn full_output_queue_does_not_hold_the_runtime_open() -> anyhow::Result<()> {
    let rt = Builder::new_current_thread().enable_all().build()?;
    let (session, output) = rt.block_on(async {
        let child =
            python("import signal,os\nsignal.alarm(15)\nwhile True: os.write(1, bytes(8192))")
                .await?;
        timeout(DEADLINE, async {
            while child.stdout_rx.capacity() != 0 {
                tokio::task::yield_now().await;
            }
        })
        .await?;
        child.session.terminate();
        timeout(DEADLINE, child.exit_rx).await??;
        anyhow::Ok((child.session, child.stdout_rx))
    })?;

    let (done, wait) = mpsc::channel();
    let release = std::thread::spawn(move || {
        let _ = wait.recv_timeout(Duration::from_secs(4));
        drop(output);
    });
    let start = Instant::now();
    drop(rt);
    let elapsed = start.elapsed();
    let _ = done.send(());
    release.join().unwrap();
    assert!(elapsed < Duration::from_secs(2), "{elapsed:?}");
    assert!(session.has_exited());
    Ok(())
}

struct Detached(i32);

impl Drop for Detached {
    fn drop(&mut self) {
        // SAFETY: the detached test child has no owner left to shut it down.
        unsafe { libc::kill(self.0, libc::SIGKILL) };
    }
}

#[test]
fn blocked_input_is_cancellable_with_an_unrelated_session_still_using_the_slave()
-> anyhow::Result<()> {
    enum Shutdown {
        Close,
        Drop,
    }
    for mode in [Shutdown::Close, Shutdown::Drop] {
        let runtime = Builder::new_current_thread().enable_all().build()?;
        let (guard, retained) = runtime.block_on(async {
            let mut terminal = python(
                r#"
import os,signal,tty
signal.signal(signal.SIGHUP,signal.SIG_IGN)
tty.setraw(0)
if os.fork() == 0:
    signal.alarm(12)
    os.setsid()
    print(os.getpid())
    assert os.read(0,1) == b'Q'
    print("buffer occupied")
else:
    signal.alarm(12)
signal.pause()
"#,
            )
            .await?;
            let guard = Detached(read_pid(&mut terminal).await?);
            let tx = terminal.session.writer_sender();
            tx.send(vec![b'Q'; 1 << 20]).await?;
            tx.send(vec![b'R']).await?;
            until(&mut terminal, "buffer occupied").await?;
            assert_eq!(tx.max_capacity() - tx.capacity(), 1);
            drop(tx);
            let mut owner = Some(terminal.session);
            match mode {
                Shutdown::Close => owner.as_ref().unwrap().terminate(),
                Shutdown::Drop => drop(owner.take()),
            }
            timeout(Duration::from_secs(2), terminal.exit_rx).await??;
            anyhow::Ok((guard, owner))
        })?;
        let before = Instant::now();
        drop(runtime);
        assert!(before.elapsed() < Duration::from_secs(2));
        assert!(exists(guard.0)?);
        drop(retained);
    }
    Ok(())
}

#[test]
fn queued_waiter_still_reaps_the_leader_after_drop() -> anyhow::Result<()> {
    let rt = Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()?;
    let (entered, wait) = mpsc::channel();
    let (resume, gate) = mpsc::channel();
    let blocker = rt.spawn_blocking(move || {
        entered.send(()).unwrap();
        gate.recv_timeout(DEADLINE)
    });
    wait.recv_timeout(DEADLINE)?;
    rt.block_on(async {
        let mut child = launch("/bin/sh", &["-c", "echo $$; read pending"]).await?;
        let pid = read_pid(&mut child).await?;
        assert_eq!(child.session.process_id(), Some(pid as u32));
        child.session.terminate();
        drop(child.session);
        resume.send(())?;
        blocker.await??;
        timeout(DEADLINE, child.exit_rx).await??;
        // SAFETY: querying the known leader without requesting a status buffer.
        let wait = unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) };
        let error = io::Error::last_os_error();
        anyhow::ensure!(wait == -1, "the terminal owner did not reap {pid}");
        assert_eq!(
            error.raw_os_error().context("waitpid must fail")?,
            libc::ECHILD
        );
        Ok(())
    })
}
