use super::*;
#[cfg(unix)]
use std::os::unix::fs::symlink;
#[cfg(unix)]
use std::os::unix::net::UnixListener;

#[test]
fn native_watch_follows_a_new_docker_config_directory_and_file_replacement() {
    let fixture = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(fixture.path()).unwrap();
    let directory = root.join(".docker");
    let config = directory.join("config.json");
    let replacement = directory.join("config.tmp");
    let watch = || {
        NativeWatch::new(
            vec![watch_target(&config).unwrap()],
            [config.as_path()].into_iter(),
        )
        .unwrap()
    };
    let watcher = watch();
    std::fs::create_dir(&directory).unwrap();
    assert!(watcher.changed(Duration::from_secs(5)).unwrap());
    drop(watcher);

    std::fs::write(&config, r#"{"currentContext":"old"}"#).unwrap();
    std::fs::write(&replacement, r#"{"currentContext":"new"}"#).unwrap();
    let watcher = watch();
    std::fs::rename(replacement, &config).unwrap();
    assert!(watcher.changed(Duration::from_secs(5)).unwrap());
}

#[test]
#[cfg(unix)]
fn follows_dangling_docker_desktop_alias_and_watches_first_existing_parent() {
    let fixture = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(fixture.path()).unwrap();
    let alias = root.join("docker.sock");
    let socket = root.join("desktop/run/docker.sock");
    symlink("desktop/run/docker.sock", &alias).unwrap();
    assert_eq!(socket_paths(&alias), Some(vec![alias, socket.clone()]));
    assert_eq!(watch_target(&socket), Some((socket, root)));
}

#[test]
#[cfg(unix)]
fn native_watch_sees_a_unix_listener_appear() {
    let fixture = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(fixture.path()).unwrap();
    let socket = root.join("docker.sock");
    let watcher = NativeWatch::new(vec![(socket.clone(), root)], std::iter::empty()).unwrap();
    let _listener = UnixListener::bind(&socket).unwrap();
    assert!(watcher.changed(Duration::from_secs(5)).unwrap());
}
