use serde_json::Value;
use serde_json::json;
use std::io::Write;
use std::path::Path;
use std::process::Command;
use std::process::Stdio;

fn request(profile: &Path, path: &Path, operation: Value) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_ash-remote-server"))
        .arg("workspace-file")
        .env("ASH_HOME", profile)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let request = json!({"path": path, "request": operation});
    child
        .stdin
        .take()
        .unwrap()
        .write_all(request.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn remote_workspace_operations_are_exact_and_compare_revisions_across_processes() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let workspace = root.path().join("team 中文.ash-workspace");
    let request_workspace = |operation| request(&profile, &workspace, operation);
    let read = || request_workspace(json!({"operation": "read"}));
    assert_eq!(read()["error"], "notFound");
    let created = request_workspace(
        json!({"operation": "write", "create": true, "overwrite": false, "content": "{\"folders\": []}"}),
    );
    assert_eq!(read()["revision"], created["revision"]);
    assert_eq!(read()["content"], "{\"folders\": []}");

    let external = "// external\n{\"folders\": []}";
    std::fs::write(&workspace, external).unwrap();
    let write = request_workspace(
        json!({"operation": "write", "create": false, "overwrite": true, "content": "{}", "expectedRevision": created["revision"]}),
    );
    assert_eq!(write["error"], "revisionConflict");
    assert_eq!(std::fs::read_to_string(&workspace).unwrap(), external);
    let changed =
        request_workspace(json!({"operation": "waitForChange", "revision": created["revision"]}));
    assert_eq!(changed["revision"], read()["revision"]);

    let unrelated = root.path().join("private.txt");
    std::fs::write(&unrelated, "private").unwrap();
    assert_eq!(
        request(&profile, &unrelated, json!({"operation": "read"}))["error"],
        "fileError"
    );
    std::fs::remove_file(&workspace).unwrap();
    std::fs::create_dir(&workspace).unwrap();
    assert_eq!(read()["error"], "fileError");
}
