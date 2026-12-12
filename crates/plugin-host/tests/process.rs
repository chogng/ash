use ash_plugin_host::PluginExit;
use ash_plugin_host::PluginProcess;
use ash_plugin_host::PluginProcessError;
use futures::SinkExt;
use futures::TryStreamExt;
use std::io;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
#[cfg(unix)]
use tokio::io::AsyncReadExt;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;
const LIMIT: Duration = Duration::from_secs(10);

async fn start() -> TestResult<PluginProcess> {
    let path = cargo_bin::cargo_bin!("ash-plugin-test-helper")?;
    let mut peer = timeout(
        LIMIT,
        PluginProcess::spawn(&path, &CancellationToken::new()),
    )
    .await??;
    let frame = peer.pipes().1.try_next().await?.unwrap();
    let id = u32::from_le_bytes(frame[..].try_into()?);
    assert_ne!(id, std::process::id());
    #[cfg(unix)]
    {
        let pid = rustix::process::Pid::from_raw(id as i32).unwrap();
        let group = rustix::process::getpgid(Some(pid))?;
        assert_ne!(group, rustix::process::getpgrp());
        assert_eq!(group, pid);
    }
    Ok(peer)
}

fn failed_handshake(
    result: Result<PluginProcess, PluginProcessError>,
    kind: ErrorKind,
) -> io::Result<Arc<PluginExit>> {
    let Err(PluginProcessError::Handshake {
        source,
        close_result,
    }) = result
    else {
        panic!("the helper must fail while exchanging the version frame")
    };
    assert_eq!(source.kind(), kind);
    let report = close_result?;
    assert!(!report.status.success());
    assert!(report.group_termination_error.is_none());
    assert!(report.stderr_read_error.is_none());
    Ok(report)
}

#[tokio::test]
async fn startup_validation_precedes_execution() -> TestResult {
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let missing = tempfile::tempdir()?.path().join("absent");
    for (path, token, kind) in [
        (
            Path::new("relative"),
            CancellationToken::new(),
            ErrorKind::InvalidInput,
        ),
        (missing.as_path(), cancelled, ErrorKind::Interrupted),
        (
            missing.as_path(),
            CancellationToken::new(),
            ErrorKind::NotFound,
        ),
    ] {
        let Err(PluginProcessError::Launch(error)) = PluginProcess::spawn(path, &token).await
        else {
            panic!("unexpected launch outcome for {path:?}");
        };
        assert_eq!(error.kind(), kind);
    }
    Ok(())
}

#[tokio::test]
async fn invalid_greeting_or_size_terminates_a_live_helper() -> TestResult {
    for name in ["bad-version", "bad-size"] {
        let dir = tempfile::tempdir()?;
        let path = dir
            .path()
            .join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        cargo_bin::copy_executable(&cargo_bin::cargo_bin!("ash-plugin-test-helper")?, &path)?;
        let result = timeout(
            LIMIT,
            PluginProcess::spawn(&path, &CancellationToken::new()),
        )
        .await?;
        failed_handshake(result, ErrorKind::InvalidData)?;
    }
    Ok(())
}

#[tokio::test]
async fn oversized_stderr_is_drained_during_boot_and_after_handoff() -> TestResult {
    let dir = tempfile::tempdir()?;
    let path = dir
        .path()
        .join(format!("startup-exit{}", std::env::consts::EXE_SUFFIX));
    cargo_bin::copy_executable(&cargo_bin::cargo_bin!("ash-plugin-test-helper")?, &path)?;
    let launched = timeout(
        LIMIT,
        PluginProcess::spawn(&path, &CancellationToken::new()),
    )
    .await?;
    let early = failed_handshake(launched, ErrorKind::UnexpectedEof)?;

    let mut running = start().await?;
    running.pipes().0.send(b"exit".as_slice().into()).await?;
    assert!(
        timeout(LIMIT, running.pipes().1.try_next())
            .await??
            .is_none()
    );
    let late = running.close().await?;
    assert!(Arc::ptr_eq(&late, &running.close().await?));

    let suffix = b"private crash text\n";
    for report in [early, late] {
        assert_eq!(report.status.code(), Some(37));
        assert!(report.group_termination_error.is_none());
        assert!(report.stderr_read_error.is_none());
        assert_eq!(report.stderr_tail.len(), 16384);
        assert_eq!(
            report.stderr_tail.strip_suffix(suffix.as_slice()).unwrap(),
            vec![0xff; 16384 - suffix.len()]
        );
        assert!(!format!("{report:?}").contains("private crash text"));
    }
    Ok(())
}

#[tokio::test]
async fn cancelling_a_close_wait_does_not_abandon_the_process_tree() -> TestResult {
    let mut peer = start().await?;
    let (writer, reader) = peer.pipes();
    for data in [b"".as_slice(), &[0xff, 0x00, 0x81][..]] {
        writer.send(data.into()).await?;
        assert_eq!(
            timeout(LIMIT, reader.try_next()).await??.unwrap().as_ref(),
            data
        );
    }
    writer.send(b"fork:".as_slice().into()).await?;
    assert_eq!(
        timeout(LIMIT, reader.try_next()).await??.unwrap().as_ref(),
        b"child online"
    );

    assert!(futures::poll!(std::pin::pin!(peer.close())).is_pending());
    let report = timeout(LIMIT, peer.close()).await??;
    assert!(report.group_termination_error.is_none());
    assert!(report.stderr_read_error.is_none());
    assert!(timeout(LIMIT, peer.pipes().1.try_next()).await??.is_none());
    assert!(Arc::ptr_eq(&report, &peer.close().await?));
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_before_ready_reaps_the_reported_pid() -> TestResult {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("pending");
    let listener = tokio::net::UnixListener::bind(path.with_extension("sock"))?;
    cargo_bin::copy_executable(&cargo_bin::cargo_bin!("ash-plugin-test-helper")?, &path)?;
    let stop = CancellationToken::new();
    let signal = async {
        let (mut connection, _) = listener.accept().await?;
        let id = connection.read_i32_le().await?;
        stop.cancel();
        io::Result::Ok(rustix::process::Pid::from_raw(id).unwrap())
    };
    let (launch, pid) = timeout(LIMIT, async {
        tokio::join!(PluginProcess::spawn(&path, &stop), signal)
    })
    .await?;
    failed_handshake(launch, ErrorKind::Interrupted)?;
    assert_eq!(
        rustix::process::getpgid(Some(pid?)),
        Err(rustix::io::Errno::SRCH)
    );
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn dropping_the_process_disconnects_a_live_descendant() -> TestResult {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("child");
    let listener = tokio::net::UnixListener::bind(&path)?;
    let mut peer = start().await?;
    let mut request = b"fork:".to_vec();
    request.extend_from_slice(path.as_os_str().as_encoded_bytes());
    peer.pipes().0.send(request.into()).await?;
    let (mut link, _) = timeout(LIMIT, listener.accept()).await??;
    drop(peer);
    assert_eq!(timeout(LIMIT, link.read(&mut [0])).await??, 0);
    Ok(())
}
