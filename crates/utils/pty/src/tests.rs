use crate::SpawnedProcess;
use crate::TerminalSize;
use crate::spawn_pty_process;
use anyhow::Context;
use std::path::Path;
use std::time::Duration;
use tokio::time::timeout;

#[cfg(unix)]
#[path = "lifecycle_tests.rs"]
mod lifecycle_tests;
#[cfg(windows)]
#[path = "windows_tests.rs"]
mod windows_tests;

const DEADLINE: Duration = Duration::from_secs(10);

pub(crate) fn find_python() -> Option<String> {
    ["python3", "python"].into_iter().find_map(|name| {
        let result = std::process::Command::new(name)
            .args(["-c", "import sys; print(sys.executable)"])
            .output()
            .ok()?;
        if !result.status.success() {
            return None;
        }
        let path = String::from_utf8(result.stdout).ok()?.trim().to_owned();
        Path::new(&path).is_file().then_some(path)
    })
}

async fn launch(program: &str, args: &[&str]) -> anyhow::Result<SpawnedProcess> {
    let args = args.iter().copied().map(String::from).collect::<Vec<_>>();
    let mut env = std::env::vars().collect::<std::collections::HashMap<_, _>>();
    env.insert("PYTHON_BASIC_REPL".into(), "1".into());
    spawn_pty_process(
        program,
        &args,
        Path::new("."),
        &env,
        &None,
        TerminalSize::default(),
    )
    .await
}

#[cfg(unix)]
async fn python(script: &str) -> anyhow::Result<SpawnedProcess> {
    let program = find_python().context("PTY integration tests require Python")?;
    launch(&program, &["-u", "-c", script]).await
}

async fn until(child: &mut SpawnedProcess, marker: &str) -> anyhow::Result<String> {
    let mut bytes = Vec::new();
    timeout(DEADLINE, async {
        while !bytes
            .windows(marker.len())
            .any(|part| part == marker.as_bytes())
        {
            let chunk = child.stdout_rx.recv().await.context("terminal closed")?;
            bytes.extend(chunk);
        }
        anyhow::Ok(())
    })
    .await
    .map_err(anyhow::Error::from)
    .and_then(|result| result)
    .with_context(|| {
        format!(
            "expected {marker:?}, received {:?}",
            String::from_utf8_lossy(&bytes)
        )
    })?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

async fn finish(mut child: SpawnedProcess) -> anyhow::Result<(i32, String)> {
    timeout(DEADLINE, async {
        let (status, output) = tokio::join!(
            async {
                let status = child.exit_rx.await?;
                child.session.release_pty_handles_after_exit();
                anyhow::Ok(status)
            },
            async {
                let mut data = Vec::new();
                while let Some(bytes) = child.stdout_rx.recv().await {
                    data.extend(bytes);
                }
                String::from_utf8_lossy(&data).into_owned()
            }
        );
        let code = status?;
        assert_eq!(child.session.exit_code(), Some(code));
        assert!(child.session.has_exited());
        assert!(child.stderr_rx.recv().await.is_none());
        Ok((code, output))
    })
    .await?
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interactive_python_accepts_commands_and_delivers_all_output() -> anyhow::Result<()> {
    let program = find_python().context("PTY integration tests require Python")?;
    let mut child = launch(
        &program,
        &["-u", "-q", "-i", "-c", "print('interpreter ready')"],
    )
    .await?;
    until(&mut child, "interpreter ready").await?;
    let input = child.session.writer_sender();
    input.send(b"print('value', 24 * 37)\n".to_vec()).await?;
    until(&mut child, "value 888").await?;
    input
        .send(b"import sys; print('error-stream', 2**8, file=sys.stderr); exit()\n".to_vec())
        .await?;
    let (status, output) = finish(child).await?;
    assert_eq!(status, 0);
    assert!(output.contains("error-stream 256"), "{output}");
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn invalid_commands_fail_before_a_session_is_returned() {
    let err = launch("/no-such-directory/no-such-file", &[])
        .await
        .unwrap_err();
    let message = format!("{err:#}");
    assert!(
        message.contains("No such file")
            || message.contains("not found")
            || message.contains("os error 2"),
        "{message}"
    );
    let err = spawn_pty_process(
        "/absent",
        crate::PtyArguments::WindowsCommandLine("not parsed here"),
        Path::new("."),
        &Default::default(),
        &None,
        TerminalSize::default(),
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("require Windows"));
}

#[cfg(unix)]
#[tokio::test]
async fn reports_identity_and_resizes_an_existing_terminal() -> anyhow::Result<()> {
    let mut child = spawn_pty_process(
        "/bin/sh",
        &[
            "-c".into(),
            "stty -echo; echo $$; stty size; read word; echo $word; stty size".into(),
        ],
        Path::new("."),
        &std::env::vars().collect(),
        &None,
        TerminalSize {
            rows: 29,
            cols: 117,
        },
    )
    .await?;
    let startup = until(&mut child, "29 117\r\n").await?;
    assert_eq!(
        startup.lines().next().unwrap().parse::<u32>()?,
        child.session.process_id().unwrap()
    );
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    assert_eq!(
        child
            .session
            .current_working_directory()?
            .unwrap()
            .canonicalize()?,
        std::env::current_dir()?.canonicalize()?
    );
    child.session.resize(TerminalSize {
        rows: 51,
        cols: 149,
    })?;
    child
        .session
        .writer_sender()
        .send(b"resized\n".to_vec())
        .await?;
    child.session.close_stdin();
    let (code, output) = finish(child).await?;
    assert_eq!(code, 0);
    assert_eq!(output.lines().collect::<Vec<_>>(), ["resized", "51 149"]);
    Ok(())
}
