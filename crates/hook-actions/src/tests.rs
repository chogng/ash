use super::*;
use std::fs;
use std::path::Path;

// A child test lets the real helper read stdin and use its own cwd and PATH, without
// changing those of other tests or needing a system Node installation.
#[test]
fn helper() {
    let Some(recipe) = std::env::var_os("ASH_RECIPE_FIXTURE") else {
        return;
    };
    run([recipe, "lint failed".into()].into_iter()).unwrap();
}

fn invoke(dir: &Path, recipe: HookRecipe) -> std::process::Output {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "tests::helper", "--nocapture"])
        .env(
            "ASH_RECIPE_FIXTURE",
            serde_json::to_string(&recipe).unwrap(),
        )
        .env("PATH", dir)
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    serde_json::to_writer(child.stdin.take().unwrap(), &serde_json::json!({
        "protocolVersion": 1, "event": {"name": recipe.event(),"toolName":"test","toolCallId":"call","subject":"private"}
    })).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn no_interpreter_or_git_required_and_logs_omit_subjects() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    for (recipe, file) in [
        (HookRecipe::LogFailure, "failures"),
        (HookRecipe::SaveProgress, "progress"),
        (HookRecipe::SessionSummary, "sessions"),
    ] {
        for _ in 0..2 {
            let out = invoke(dir, recipe);
            assert!(out.status.success(), "{out:?}");
        }
        let log = fs::read_to_string(dir.join(format!(".ash/hook-logs/{file}.jsonl"))).unwrap();
        assert_eq!(log.lines().count(), 2);
        assert!(!log.contains("private"));
        let entry: Value = serde_json::from_str(log.lines().next().unwrap()).unwrap();
        assert_eq!(entry["event"]["toolCallId"], "call");
        assert_eq!(
            entry["event"]["name"],
            serde_json::to_value(recipe.event()).unwrap()
        );
    }
    assert!(
        read_event(
            br#"{"protocolVersion":1,"event":{"name":"stop"}}"#.as_slice(),
            HookRecipe::Lint
        )
        .is_err()
    );
}

#[test]
fn project_scripts_are_optional_but_missing_managers_are_errors() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    for recipe in [
        HookRecipe::Lint,
        HookRecipe::Format,
        HookRecipe::Verify,
        HookRecipe::PrepareWorktree,
    ] {
        assert!(invoke(dir, recipe).status.success());
    }
    fs::write(
        dir.join("package.json"),
        r#"{"scripts":{},"packageManager":"unknown"}"#,
    )
    .unwrap();
    assert!(invoke(dir, HookRecipe::Lint).status.success());
    fs::write(dir.join("package.json"), r#"{"scripts":{"lint":"test"}}"#).unwrap();
    assert!(!invoke(dir, HookRecipe::Lint).status.success());
    let root = Dir::open_ambient_dir(dir, cap_std::ambient_authority()).unwrap();
    assert_eq!(manager(&root, &Value::Null).unwrap(), "npm");
    fs::write(dir.join("yarn.lock"), "").unwrap();
    assert_eq!(manager(&root, &Value::Null).unwrap(), "yarn");
    fs::write(dir.join("bun.lock"), "").unwrap();
    assert!(manager(&root, &Value::Null).is_err());
    assert_eq!(
        manager(&root, &serde_json::json!({"packageManager":"pnpm@10.2.1"})).unwrap(),
        "pnpm"
    );
}

#[cfg(unix)]
#[test]
fn script_output_is_not_a_hook_decision_and_failed_lint_denies() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(dir.join("package.json"), r#"{"packageManager":"pnpm@10","scripts":{"lint":"x","format":"x","typecheck":"x","test":"x","worktree:prepare":"x"}}"#).unwrap();
    let pnpm = dir.join("pnpm");
    fs::write(
        &pnpm,
        r#"#!/bin/sh
[ "$COREPACK_ENABLE_NETWORK" = 0 ] || exit 2
echo "$@" >> invoked
echo '{"decision":"deny","reason":"project stdout"}'
[ "$2" != lint ]
"#,
    )
    .unwrap();
    fs::set_permissions(pnpm, fs::Permissions::from_mode(0o755)).unwrap();
    for recipe in [
        HookRecipe::Lint,
        HookRecipe::Format,
        HookRecipe::Verify,
        HookRecipe::PrepareWorktree,
    ] {
        let out = invoke(dir, recipe);
        assert!(out.status.success(), "{out:?}");
        let output = String::from_utf8(out.stdout).unwrap();
        assert!(!output.contains("project stdout"));
        assert_eq!(
            output.contains(r#""decision":"deny""#),
            recipe == HookRecipe::Lint
        );
    }
    assert_eq!(
        fs::read_to_string(dir.join("invoked")).unwrap(),
        "run lint\nrun format\nrun typecheck\nrun test\nrun worktree:prepare\n"
    );
}

#[cfg(unix)]
#[test]
fn logging_rejects_symlink_directories_and_linked_files() {
    let tmp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    std::os::unix::fs::symlink(outside.path(), dir.join(".ash")).unwrap();
    assert!(!invoke(dir, HookRecipe::LogFailure).status.success());
    assert!(!outside.path().join("hook-logs").exists());
    fs::remove_file(dir.join(".ash")).unwrap();
    let logs = dir.join(".ash/hook-logs");
    fs::create_dir_all(&logs).unwrap();
    let target = outside.path().join("target");
    fs::write(&target, "").unwrap();
    fs::hard_link(&target, logs.join("failures.jsonl")).unwrap();
    assert!(!invoke(dir, HookRecipe::LogFailure).status.success());
    assert_eq!(fs::read(target).unwrap(), b"");
}
