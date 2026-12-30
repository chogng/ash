use super::*;
use clap::Parser;

fn options(args: &[&str]) -> Options {
    let parsed =
        crate::Cli::try_parse_from(["ash", "app"].into_iter().chain(args.iter().copied())).unwrap();
    let Some(crate::Command::App(options)) = parsed.command else {
        panic!("expected app")
    };
    options
}

#[test]
fn executable_launch_preserves_workspace_as_one_positional_argument() {
    let root = tempfile::tempdir().unwrap();
    let app = root.path().join("Ash executable");
    std::fs::write(&app, "fixture").unwrap();
    let workspace = root.path().join("-project with 'quotes' and {0}");
    let options = options(&[]);
    let mut command = launch_command(&app, &options).unwrap();
    options.forward(&mut command, std::slice::from_ref(&workspace), None);
    assert_eq!(command.get_program(), app);
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        [std::ffi::OsStr::new("--"), workspace.as_os_str()]
    );
}

#[test]
fn directory_is_not_an_application_executable() {
    let root = tempfile::tempdir().unwrap();
    assert!(launch_command(root.path(), &options(&[])).is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn bundle_launch_uses_launch_services_and_forwards_to_existing_instances() {
    let root = tempfile::tempdir().unwrap();
    let app = root.path().join("Ash.app");
    std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
    std::fs::write(app.join("Contents/MacOS/Ash"), "fixture").unwrap();
    let options = options(&[]);
    let mut command = launch_command(&app, &options).unwrap();
    options.forward(&mut command, &[root.path().to_owned()], None);
    assert_eq!(command.get_program(), "/usr/bin/open");
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        [
            std::ffi::OsStr::new("-n"),
            std::ffi::OsStr::new("-a"),
            app.as_os_str(),
            std::ffi::OsStr::new("--args"),
            std::ffi::OsStr::new("--"),
            root.path().as_os_str(),
        ]
    );
}

#[test]
fn forwards_window_policy_and_wait_before_literal_diff_targets() {
    let options = options(&["-rwd", "--", "-before", "after file"]);
    let mut command = Command::new("Ash");
    options.forward(&mut command, &options.paths, Some(Path::new("wait marker")));
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        [
            "--reuse-window",
            "--diff",
            "--wait",
            "--waitMarkerFilePath",
            "wait marker",
            "--",
            "-before",
            "after file"
        ]
    );
}

#[test]
fn goto_resolves_the_file_before_appending_one_based_positions() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("a b.rs");
    std::fs::write(&file, "line").unwrap();
    let target = format!("{}:3:5", file.display());
    let options = options(&["-ng", &target]);
    let targets = options.resolve_targets().unwrap();
    let mut command = Command::new("Ash");
    options.forward(&mut command, &targets, None);
    let expected = format!("{}:3:5", resolve_existing_path(&file).unwrap().display());
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        ["--new-window", "--goto", "--", &expected]
    );
    assert_eq!(
        split_location(Path::new(r"C:\a b.rs:2")).unwrap(),
        (Path::new(r"C:\a b.rs"), ":2")
    );
}

#[test]
fn rejects_conflicting_modes_and_malformed_locations_before_launch() {
    for flags in [["-n", "--reuse-window"], ["--diff", "-g"]] {
        assert!(crate::Cli::try_parse_from(["ash", "app"].into_iter().chain(flags)).is_err());
    }
    for target in ["file", "file:0", "file:1:0", "file:0:1", "file:xyz", ":1"] {
        assert_eq!(
            options(&["-g", target])
                .resolve_targets()
                .unwrap_err()
                .exit_code,
            2
        );
    }
    for args in [
        &["-d", "one"][..],
        &["--diff", "a", "b", "c"],
        &["-d", ".", "."],
    ] {
        assert_eq!(options(args).resolve_targets().unwrap_err().exit_code, 2);
    }
}
