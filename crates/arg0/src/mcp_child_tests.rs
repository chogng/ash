use super::*;

#[test]
fn stale_sessions_and_escaping_executables_are_rejected() {
    let exe = std::env::current_exe().unwrap().canonicalize().unwrap();
    let root = exe.parent().unwrap();
    let session = "a".repeat(32);
    let parse = |key: &str, path: &OsStr| {
        entry(
            &mut [OsString::from(key), "--".into(), path.into()].into_iter(),
            &session,
            root,
        )
    };
    assert_eq!(parse(&session, exe.file_name().unwrap()).unwrap(), exe);
    assert!(parse(&"b".repeat(32), exe.file_name().unwrap()).is_err());
    assert!(parse(&session, OsStr::new("../outside")).is_err());
    assert!(parse(&session, exe.as_os_str()).is_err());
}
