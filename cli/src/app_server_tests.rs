use super::resolve_daemon_executable;
use std::io;

#[test]
fn debugger_uses_the_absolute_prepared_connector() {
    let prepared = std::env::temp_dir().join("ash-app-server-daemon");
    let path = resolve_daemon_executable(Some(prepared.clone().into_os_string()), || {
        panic!("an explicit connector must not consult the adjacent runtime")
    })
    .unwrap();
    assert_eq!(path, prepared);
}

#[test]
fn relative_override_does_not_fall_back_to_the_adjacent_connector() {
    let error = resolve_daemon_executable(Some("relative/daemon".into()), || {
        panic!("an invalid explicit connector must not fall back")
    })
    .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
}

#[test]
fn installed_cli_uses_its_adjacent_connector_without_an_override() {
    let directory = std::env::temp_dir();
    let path = resolve_daemon_executable(None, || Ok(directory.join("ash"))).unwrap();
    assert_eq!(
        path,
        directory.join(format!(
            "ash-app-server-daemon{}",
            std::env::consts::EXE_SUFFIX
        ))
    );
}
