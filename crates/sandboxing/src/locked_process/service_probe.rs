//! Standalone stdio probe without the test harness UI dependencies.
use std::fs;
use std::path::Path;
use std::time::Duration;

fn main() {
    let data = std::env::var_os("ASH_TEST_CONTAINER_DATA").unwrap();
    let data = Path::new(&data);
    fs::write(data.join("result"), "ok").unwrap();
    assert!(fs::write("forbidden", "no").is_err());
    assert!(fs::read(data.parent().unwrap().join("secret")).is_err());
    assert!(fs::write(data.parent().unwrap().join("escape"), "no").is_err());
    let endpoint = std::env::var("ASH_TEST_ENDPOINT").unwrap().parse().unwrap();
    assert!(std::net::TcpStream::connect_timeout(&endpoint, Duration::from_millis(500)).is_err());
}
