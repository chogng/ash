use super::DEADLINE;
use super::find_python;
use super::finish;
use super::launch;
use super::until;
use crate::TerminalSize;
use crate::spawn_pty_process;
use anyhow::Context;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;
use tokio::time::timeout;

fn find_powershell() -> Option<String> {
    // A Store alias can pass a normal process probe but fail direct ConPTY
    // creation with ACCESS_DENIED. Use the installed system shell for this test.
    let program = std::path::PathBuf::from(std::env::var_os("SystemRoot")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    std::process::Command::new(&program)
        .args(["-NoLogo", "-NoProfile", "-Command", "exit 0"])
        .status()
        .ok()
        .filter(std::process::ExitStatus::success)
        .and_then(|_| program.to_str().map(str::to_owned))
}

struct Probe(PathBuf);

impl Drop for Probe {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

impl Probe {
    async fn wait(&self, file: &str) -> anyhow::Result<()> {
        timeout(DEADLINE, async {
            while !self.0.join(file).is_file() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .with_context(|| format!("missing descendant marker {file}"))?;
        Ok(())
    }
}

enum Exit {
    Terminate,
    Natural,
}

async fn exercise_job(exit: Exit) -> anyhow::Result<()> {
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("ash-console-{}-{unique}", std::process::id()));
    std::fs::create_dir(&dir)?;
    let probe = Probe(dir);

    let interpreter = find_python().context("ConPTY tests require Python")?;
    // The second process deliberately has no console. Only the Job can stop
    // it, and normal root exit must leave it able to observe our release file.
    let program = r#"
import subprocess,sys
code = '''
import pathlib,time,os
root = pathlib.Path.cwd()
(root / 'tmp').write_text(str(os.getpid()))
(root / 'tmp').rename(root / 'pid')
for _ in range(750):
    if (root / 'release').exists():
        (root / 'finished').touch()
        break
    time.sleep(.02)
'''
subprocess.Popen([sys.executable, '-c', code], creationflags=subprocess.DETACHED_PROCESS,
                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('launched')
input()
"#;
    let mut child = spawn_pty_process(
        &interpreter,
        &["-u".into(), "-c".into(), program.into()],
        &probe.0,
        &std::env::vars().collect(),
        &None,
        TerminalSize::default(),
    )
    .await?;
    until(&mut child, "launched").await?;
    probe.wait("pid").await?;
    let pid = sysinfo::Pid::from_u32(std::fs::read_to_string(probe.0.join("pid"))?.parse()?);
    match exit {
        Exit::Terminate => child.session.request_terminate(),
        Exit::Natural => child.session.writer_sender().send(b"ok\n".to_vec()).await?,
    }
    let (status, _) = finish(child).await?;
    std::fs::write(probe.0.join("release"), b"")?;
    match exit {
        Exit::Terminate => {
            assert_ne!(status, -1);
            assert_ne!(status, 0);
            let mut system = sysinfo::System::new();
            timeout(DEADLINE, async {
                while system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true) != 0
                {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await?;
            assert!(!probe.0.join("finished").exists());
        }
        Exit::Natural => {
            assert_eq!(status, 0);
            probe.wait("finished").await?;
        }
    }
    Ok(())
}

#[tokio::test]
async fn terminating_a_job_stops_detached_descendants() -> anyhow::Result<()> {
    exercise_job(Exit::Terminate).await
}

#[tokio::test]
async fn natural_exit_leaves_detached_descendants_running() -> anyhow::Result<()> {
    exercise_job(Exit::Natural).await
}

#[tokio::test]
async fn foreground_input_reaches_both_windows_shells() -> anyhow::Result<()> {
    let interpreter = find_python().context("ConPTY tests require Python")?;
    let cmd = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into());
    let mut shells = vec![(cmd, vec!["/D", "/Q"], format!(r#""{interpreter}""#))];
    if let Some(shell) = find_powershell() {
        shells.push((
            shell,
            vec!["-NoProfile", "-NoLogo"],
            format!("& '{}'", interpreter.replace('\'', "''")),
        ));
    }
    for (program, args, invoke) in shells {
        let mut shell = launch(&program, &args).await?;
        let input = shell.session.writer_sender();
        let run = format!(
            r#"{invoke} -u -c "print('shell'+'-listening'); print(input().encode().hex())""#
        );
        input.send(format!("{run}\n").into_bytes()).await?;
        until(&mut shell, "shell-listening").await?;
        let expected = "élève 漢字";
        input
            .send(format!("{expected}!\x08\n").into_bytes())
            .await?;
        let hex = expected
            .bytes()
            .map(|n| format!("{n:02x}"))
            .collect::<String>();
        until(&mut shell, &hex).await?;
        input.send(b"exit 0\n".to_vec()).await?;
        assert_eq!(finish(shell).await?.0, 0);
    }
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn conpty_ctrl_c_interrupts_powershell_foreground_child() -> anyhow::Result<()> {
    const DETACHED_HOST: &str = "ASH_TEST_DETACHED_PTY_HOST";
    if std::env::var_os(DETACHED_HOST).is_none() {
        use std::os::windows::process::CommandExt;
        use winapi::um::winbase::CREATE_NEW_PROCESS_GROUP;
        use winapi::um::winbase::CREATE_NO_WINDOW;

        // Match a managed backend's inherited Ctrl-C policy without changing
        // the signal state of this concurrent test harness.
        let status = std::process::Command::new(std::env::current_exe()?)
            .args([
                "--exact",
                "tests::windows_tests::conpty_ctrl_c_interrupts_powershell_foreground_child",
                "--nocapture",
            ])
            .env(DETACHED_HOST, "1")
            .creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW)
            .status()?;
        anyhow::ensure!(status.success(), "detached ConPTY host failed: {status}");
        return Ok(());
    }
    let Some(program) = find_powershell() else {
        return Ok(());
    };
    let mut shell = launch(
        &program,
        &[
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-NoExit",
            "-Command",
            "Write-Output '__ASH_SHELL_READY__'",
        ],
    )
    .await?;
    until(&mut shell, "__ASH_SHELL_READY__").await?;
    let writer = shell.session.writer_sender();
    writer.send(b"ping.exe -4 -t localhost\n".to_vec()).await?;
    until(&mut shell, "127.0.0.1").await?;
    writer.send(vec![3]).await?;
    timeout(DEADLINE, async {
        while shell.session.has_child_processes() == Some(true) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await?;
    writer.send(b"cmd.exe /D /C ver\n".to_vec()).await?;
    until(&mut shell, "Microsoft Windows").await?;
    writer.send(b"exit 0\n".to_vec()).await?;
    assert_eq!(finish(shell).await?.0, 0);
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn conpty_preserves_raw_shell_command_line_and_exit_code() -> anyhow::Result<()> {
    let program = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into());
    let env = std::env::vars().collect();
    let spawned = spawn_pty_process(
        &program,
        crate::PtyArguments::WindowsCommandLine(
            r#"/d /s /c "echo RAW:two words&echo RAW:second&exit /b 7""#,
        ),
        Path::new("."),
        &env,
        &None,
        TerminalSize::default(),
    )
    .await?;
    let (code, text) = finish(spawned).await?;
    assert_eq!(code, 7);
    assert!(text.contains("RAW:two words"), "{text}");
    assert!(text.contains("RAW:second"), "{text}");
    Ok(())
}
