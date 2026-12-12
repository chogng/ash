use crate::CancellablePipeReader;
use ash_utils_process::background_command;
use std::io::Read;
use std::io::Write;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;

#[test]
fn ordinary_eof_follows_the_last_available_byte() -> anyhow::Result<()> {
    let mut process = background_command("cmd.exe")
        .args(["/d", "/q", "/c", "echo terminal"])
        .stdout(Stdio::piped())
        .spawn()?;
    let mut reader = CancellablePipeReader::new(process.stdout.take().unwrap(), Arc::default());
    assert!(process.wait()?.success());
    assert_eq!(reader.read(&mut [])?, 0);
    let mut prefix = [0; 3];
    reader.read_exact(&mut prefix)?;
    assert_eq!(&prefix, b"ter");
    let mut rest = Vec::new();
    reader.read_to_end(&mut rest)?;
    assert_eq!(rest, b"minal\r\n");
    Ok(())
}

#[test]
fn a_connection_can_disconnect_without_closing_the_writer() -> anyhow::Result<()> {
    let mut process = background_command("cmd.exe")
        .args(["/d", "/q", "/c", "echo waiting&set /p answer="])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let stop = Arc::new(AtomicBool::new(false));
    let mut reader = CancellablePipeReader::new(process.stdout.take().unwrap(), stop.clone());
    let (ready, started) = mpsc::channel();
    let (result, end) = mpsc::channel();
    let thread = std::thread::spawn(move || {
        let mut message = [0; 9];
        reader.read_exact(&mut message).unwrap();
        ready.send(message).unwrap();
        let _ = result.send(reader.read(&mut [0]));
    });
    let limit = Duration::from_secs(3);
    let marker = started.recv_timeout(limit);
    stop.store(true, Ordering::Release);
    let stopped = end.recv_timeout(limit);
    let alive = process.try_wait()?.is_none();
    if alive {
        process.stdin.take().unwrap().write_all(b"done\r\n")?;
    }
    let status = process.wait()?;
    thread.join().unwrap();
    assert_eq!(&marker?, b"waiting\r\n");
    assert_eq!(stopped??, 0);
    assert!(alive);
    assert!(status.success());
    Ok(())
}
