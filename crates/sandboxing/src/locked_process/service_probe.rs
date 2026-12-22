//! Standalone stdio probe without the test harness UI dependencies.
use std::fs;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::time::Duration;

fn main() {
    if std::env::var_os("ASH_DEFER_BAD_HANDSHAKE").is_some() {
        std::io::stdout().write_all(b"X").unwrap();
        std::io::stdout().flush().unwrap();
        // Keep the pipe open so this tests rejection of the byte, not EOF.
        let _ = std::io::stdin().read_exact(&mut [0]);
        return;
    }
    if let Some(data) = std::env::var_os("ASH_DEFER_DATA") {
        let data = Path::new(&data);
        let root = data.parent().unwrap();
        let public = root.join("public");
        let entry = root.join("package/main.cjs");
        assert!(std::env::var_os("DATA").is_none());
        assert!(fs::read(&entry).is_err());
        assert!(fs::write(data.join("out"), "too early").is_err());
        // This fixture explicitly grants Everyone and All Application Packages.
        fs::write(public.join("before"), "startup").unwrap();
        std::io::stdout().write_all(b"R").unwrap();
        std::io::stdout().flush().unwrap();
        let mut gate = [0];
        std::io::stdin().read_exact(&mut gate).unwrap();
        assert_eq!(gate, [1]);
        assert!(fs::read(&entry).is_ok());
        assert!(fs::write(&entry, "no").is_err());
        assert!(fs::write(public.join("out"), "no").is_err());
        fs::write(data.join("out"), "ok").unwrap();
        return;
    }
    let data = std::env::var_os("ASH_TEST_CONTAINER_DATA").unwrap();
    let data = Path::new(&data);
    fs::write(data.join("result"), "ok").unwrap();
    assert!(fs::write("forbidden", "no").is_err());
    assert!(fs::read(data.parent().unwrap().join("secret")).is_err());
    assert!(fs::write(data.parent().unwrap().join("escape"), "no").is_err());
    let endpoint = std::env::var("ASH_TEST_ENDPOINT").unwrap().parse().unwrap();
    assert!(std::net::TcpStream::connect_timeout(&endpoint, Duration::from_millis(500)).is_err());
}
