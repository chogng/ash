//! Exercise the actual entry role in a fresh process, including argument boundaries.
use std::process::Command;

fn main() {
    if let Some(result) = arg0::dispatch_hook() {
        if result.is_err() {
            std::process::exit(2);
        }
        return;
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--echo-fixture")) {
        println!("{}", std::env::args().nth(2).unwrap());
        return;
    }
    let host = arg0::registered_host().unwrap();
    let session = "b".repeat(32);
    let run = |key: &str| {
        Command::new(host)
            .env("ASH_MCP_SESSION", &session)
            .env("PLUGIN_ROOT", host.parent().unwrap())
            .args(["--ash-mcp-child", key, "--"])
            .arg(host.file_name().unwrap())
            .args(["--echo-fixture", "a $(echo wrong) & b"])
            .output()
            .unwrap()
    };
    assert_eq!(run(&"a".repeat(32)).status.code(), Some(2));
    let ok = run(&session);
    assert!(ok.status.success());
    assert_eq!(
        String::from_utf8(ok.stdout).unwrap().trim(),
        "a $(echo wrong) & b"
    );
}
