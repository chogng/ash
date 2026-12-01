use super::*;
use std::process::Command;

#[test]
fn rustc_covers_registered_paths_and_rejects_aliases_and_public_adapter_bypasses() {
    let sources = BTreeMap::from([
        (DEPENDENCY.into(), "pub fn index(x: usize) -> usize { x.saturating_sub(1) }".into()),
        (ADAPTER.into(), "
            fn zero_based_line_index(line_number: usize) -> usize { ash_diff::index(line_number) }
            pub fn compute_with_line_index(x: usize, line_index: impl Fn(usize) -> Option<usize>) -> usize {
                let line_index = |value| line_index(value).unwrap_or_else(|| zero_based_line_index(value));
                line_index(x)
            }
            pub fn compute(x: usize) -> usize { compute_with_line_index(x, |_| None) }
        ".into()),
        (LIVE.into(), "pub fn compute(x: usize) -> usize {
            if x == 0 { ash_app_server_diff::compute(x) }
            else { ash_app_server_diff::compute_with_line_index(x, Some) }
        }".into()),
        (HOST.into(), "pub fn compute(x: usize) -> usize { ash_app_server_diff::compute(x) }".into()),
    ]);
    let (helper, guarded) = guarded_sources(&sources).unwrap();
    assert_eq!(helper, "index");
    let temp = tempfile::tempdir().unwrap();
    let compile = |name: &str, source: &str, dependencies: &[&str]| {
        let root = temp.path();
        let file = root.join(format!("{name}.rs"));
        std::fs::write(&file, source).unwrap();
        let mut command = Command::new("rustc");
        command.current_dir(root).args([
            "--edition=2024",
            "--crate-type=rlib",
            "--crate-name",
            name,
            "-L",
            "dependency=.",
        ]);
        for dep in dependencies {
            command.arg("--extern").arg(format!("{dep}=lib{dep}.rlib"));
        }
        command.arg(file).output().unwrap()
    };
    for (name, path, deps) in [
        ("ash_diff", DEPENDENCY, &[][..]),
        ("ash_app_server_diff", ADAPTER, &["ash_diff"][..]),
        ("host", HOST, &["ash_app_server_diff"][..]),
        ("live", LIVE, &["ash_app_server_diff"][..]),
    ] {
        let output = compile(name, &guarded[path], deps);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    for (source, dep) in [
        (
            "use ash_diff::index as alias; macro_rules! get { () => { alias } } pub fn run(x: usize) -> Option<usize> { Some(x).map(get!()) }",
            "ash_diff",
        ),
        (
            "pub const NATIVE: fn(usize) -> usize = ash_app_server_diff::compute;",
            "ash_app_server_diff",
        ),
        (
            "pub fn run(x: usize) -> usize { ash_app_server_diff::compute_with_line_index(x, |_| None) }",
            "ash_app_server_diff",
        ),
    ] {
        let output = compile("unregistered", source, &[dep]);
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("E0284"));
    }
}
