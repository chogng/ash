//! Fixed Hook recipes run in a fresh, already sandboxed product process. Neither the
//! application server nor the renderer executes package scripts or writes the log.
use ash_protocol::HookRecipe;
use cap_fs_ext::DirExt;
use cap_fs_ext::FollowSymlinks;
use cap_fs_ext::MetadataExt;
use cap_fs_ext::OpenOptionsFollowExt;
use cap_std::fs::Dir;
use cap_std::fs::OpenOptions;
use serde_json::Value;
use std::ffi::OsString;
use std::io;
use std::io::Read;
use std::io::Write;
use std::process::Command;
use std::process::Stdio;

pub const ARGUMENT: &str = "--ash-hook-recipe";

pub fn run(mut args: impl Iterator<Item = OsString>) -> io::Result<()> {
    let [Some(recipe), Some(message), None] = [args.next(), args.next(), args.next()] else {
        return Err(io::Error::other("invalid Hook arguments"));
    };
    let recipe: HookRecipe = serde_json::from_str(recipe.to_str().unwrap_or_default())?;
    let message = message
        .to_str()
        .filter(|s| s.len() <= 1024 && !s.contains(['\n', '\r']))
        .ok_or_else(|| io::Error::other("invalid Hook message"))?;
    let event = read_event(io::stdin(), recipe)?;
    let dir = Dir::open_ambient_dir(".", cap_std::ambient_authority())?;
    match recipe {
        HookRecipe::Lint
        | HookRecipe::Format
        | HookRecipe::Verify
        | HookRecipe::PrepareWorktree => {
            if let Some(reason) = scripts(&dir, recipe, message)? {
                println!("{}", serde_json::json!({"decision":"deny","reason":reason}));
            }
            Ok(())
        }
        HookRecipe::LogFailure => record(&dir, "failures.jsonl", event, None),
        HookRecipe::SaveProgress => record(
            &dir,
            "progress.jsonl",
            event,
            git(&["status", "--short", "--branch", "--untracked-files=no"]),
        ),
        HookRecipe::SessionSummary => record(
            &dir,
            "sessions.jsonl",
            event,
            git(&[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--stat",
                "HEAD",
                "--",
            ]),
        ),
        HookRecipe::Notify => notify(message),
    }
}

fn read_event(input: impl Read, recipe: HookRecipe) -> io::Result<Value> {
    let mut data = Vec::new();
    input.take(65537).read_to_end(&mut data)?;
    if data.len() > 65536 {
        return Err(io::Error::other("oversized Hook input"));
    }
    let input: Value = serde_json::from_slice(&data)?;
    let mut event = input["event"]
        .as_object()
        .cloned()
        .ok_or_else(|| io::Error::other("missing event"))?;
    if input["protocolVersion"] != 1
        || event.get("name") != Some(&serde_json::to_value(recipe.event())?)
    {
        return Err(io::Error::other("invalid Hook event"));
    }
    event.retain(|field, _| {
        matches!(
            field.as_str(),
            "name" | "sessionId" | "threadId" | "turnId" | "toolCallId" | "toolName" | "outcome"
        )
    });
    Ok(Value::Object(event))
}

fn private_dir(dir: &Dir, name: &str) -> io::Result<Dir> {
    let mut builder = cap_std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use cap_std::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(false);
    if let Err(error) = dir.create_dir_with(name, &builder)
        && error.kind() != io::ErrorKind::AlreadyExists
    {
        return Err(error);
    }
    dir.open_dir_nofollow(name)
}

fn record(dir: &Dir, file: &str, event: Value, git: Option<String>) -> io::Result<()> {
    let logs = private_dir(&private_dir(dir, ".ash")?, "hook-logs")?;
    let mut options = OpenOptions::new();
    options.append(true).create(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut handle = logs.open_with(file, &options)?;
    let metadata = handle.metadata()?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(io::Error::other("expected a private regular Hook log"));
    }
    let mut entry = serde_json::json!({"time":chrono::Utc::now().to_rfc3339(),"event":event});
    if let Some(summary) = git {
        entry["git"] = Value::String(summary);
    }
    let mut bytes = serde_json::to_vec(&entry)?;
    bytes.push(b'\n');
    handle.write_all(&bytes)
}

fn git(args: &[&str]) -> Option<String> {
    let mut child = Command::new("git")
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut data = Vec::new();
    let read = child.stdout.take()?.take(65537).read_to_end(&mut data);
    if read.is_err() || data.len() > 65536 {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }
    child
        .wait()
        .ok()?
        .success()
        .then(|| String::from_utf8_lossy(&data).trim_end().to_owned())
}

fn manager(dir: &Dir, package: &Value) -> io::Result<&'static str> {
    if let Some(value) = package.get("packageManager") {
        return match value.as_str().and_then(|s| s.split('@').next()) {
            Some("npm") => Ok("npm"),
            Some("pnpm") => Ok("pnpm"),
            Some("yarn") => Ok("yarn"),
            Some("bun") => Ok("bun"),
            _ => Err(io::Error::other(
                "unsupported packageManager in package.json",
            )),
        };
    }
    let mut selected = None;
    for (file, name) in [
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
        ("bun.lock", "bun"),
        ("bun.lockb", "bun"),
        ("package-lock.json", "npm"),
        ("npm-shrinkwrap.json", "npm"),
    ] {
        match dir.symlink_metadata(file) {
            Ok(_) if selected.is_some_and(|prior| prior != name) => {
                return Err(io::Error::other(
                    "conflicting lockfiles, set packageManager in package.json",
                ));
            }
            Ok(_) => selected = Some(name),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(selected.unwrap_or("npm"))
}

fn scripts<'a>(dir: &Dir, recipe: HookRecipe, message: &'a str) -> io::Result<Option<&'a str>> {
    let file = match dir.open_with(
        "package.json",
        OpenOptions::new().read(true).follow(FollowSymlinks::No),
    ) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("expected a regular package.json"));
    }
    let mut data = Vec::new();
    file.take(2_097_153).read_to_end(&mut data)?;
    if data.len() > 2_097_152 {
        return Err(io::Error::other("package.json exceeds 2 MiB"));
    }
    let package: Value = serde_json::from_slice(&data)?;
    let names: &[&str] = match recipe {
        HookRecipe::Lint => &["lint"],
        HookRecipe::Format => &["format"],
        HookRecipe::Verify => &["typecheck", "test"],
        HookRecipe::PrepareWorktree => &["worktree:prepare"],
        HookRecipe::Notify
        | HookRecipe::LogFailure
        | HookRecipe::SaveProgress
        | HookRecipe::SessionSummary => return Err(io::Error::other("expected project script")),
    };
    for name in names {
        if package["scripts"].get(name).is_none() {
            continue;
        }
        if !package["scripts"][name].is_string() {
            return Err(io::Error::other("invalid package script"));
        }
        let program = manager(dir, &package)?;
        #[cfg(windows)]
        let mut command = {
            // Windows package managers commonly expose .cmd shims. Resolve only
            // absolute PATH entries, never let cmd search the project first.
            let path = std::env::var_os("PATH").unwrap_or_default();
            let executable = std::env::split_paths(&path)
                .filter(|root| root.is_absolute())
                .flat_map(|root| {
                    [
                        root.join(format!("{program}.exe")),
                        root.join(format!("{program}.cmd")),
                    ]
                })
                .find(|path| path.is_file())
                .ok_or_else(|| io::Error::other(format!("cannot find {program} on PATH")))?;
            Command::new(executable)
        };
        #[cfg(not(windows))]
        let mut command = Command::new(program);
        let status = command
            .args(["run", name])
            .env("COREPACK_ENABLE_NETWORK", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::from(io::stderr()))
            .status()
            .map_err(|err| io::Error::other(format!("cannot run {program}: {err}")))?;
        if !status.success() {
            if recipe == HookRecipe::Lint {
                return Ok(Some(message));
            }
            return Err(io::Error::other(format!(
                "{program} run {name} failed ({status})"
            )));
        }
    }
    Ok(None)
}

fn notify(message: &str) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut cmd = Command::new("/usr/bin/osascript");
        cmd.args([
            "-e",
            "on run argv",
            "-e",
            r#"display notification (item 1 of argv) with title "Ash""#,
            "-e",
            "end run",
            "--",
            message,
        ]);
        cmd
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut cmd = Command::new("powershell.exe");
        cmd.env("ASH_TASK_MESSAGE",message).args(["-NoProfile","-NonInteractive","-Command",r#"Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(3000, "Ash", $env:ASH_TASK_MESSAGE, 1); Start-Sleep -Seconds 3; $n.Dispose()"#]);
        cmd
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut cmd = {
        let mut cmd = Command::new("notify-send");
        cmd.args(["--", "Ash", message]);
        cmd
    };
    if !cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()?
        .success()
    {
        return Err(io::Error::other("desktop notification unavailable"));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
