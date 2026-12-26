use std::time::Duration;

use pretty_assertions::assert_eq;

use super::FsmonitorOverride;
use super::GitClient;
use super::GitExecutionLimits;
use super::GitInvocation;
use super::GitVersion;
use super::REPOSITORY_SELECTOR_ENVIRONMENT;
use crate::GitError;
use crate::test_support::TestRepository;

#[tokio::test]
async fn bounded_read_keeps_pipe_storage_out_of_the_future_and_drains_excess() {
    let input = vec![7; 40 * 1024];
    for limit in [0, 17 * 1024, input.len()] {
        let mut pipe = input.as_slice();
        let read = super::read_bounded(&mut pipe, limit);
        let size = std::mem::size_of_val(&read);
        assert!(size < 1024, "pipe future grew to {size} bytes");
        let output = read.await.unwrap();
        assert_eq!(output.bytes, &input[..limit]);
        assert_eq!(output.truncated, limit < input.len());
        assert!(pipe.is_empty());
    }
}

#[tokio::test]
async fn overlapping_metadata_reads_share_only_the_same_owner_and_arguments() {
    #[derive(Debug, Default)]
    struct Observer(std::sync::atomic::AtomicUsize);
    impl super::GitProcessObserver for Observer {
        fn observe(&self, timing: super::GitProcessTiming) {
            if matches!(timing.kind, super::GitProcessKind::ForEachRef) {
                self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
        }
    }
    let repository = TestRepository::init();
    let observer = std::sync::Arc::new(Observer::default());
    let owner = GitClient::system();
    let client = owner
        .clone()
        .with_process_observer(observer.clone())
        .with_coalesced_metadata(&owner);
    let other = client.clone().with_coalesced_metadata(&GitClient::system());
    let read = |client: &GitClient| client.clone();
    let root = repository.root();
    let args = ["for-each-ref", "refs/heads"];
    let (first, shared, different, separate) = tokio::join!(
        client.run_query(root, args),
        client.run_query(root, args),
        client.run_query(root, ["for-each-ref", "refs/tags"]),
        other.run_query(root, args),
    );
    assert_eq!(first.unwrap().stdout, shared.unwrap().stdout);
    different.unwrap();
    separate.unwrap();
    assert_eq!(observer.0.load(std::sync::atomic::Ordering::Relaxed), 3);
    read(&client).run_query(root, args).await.unwrap();
    assert_eq!(observer.0.load(std::sync::atomic::Ordering::Relaxed), 4);
}

#[tokio::test]
async fn process_observer_follows_cloned_clients_and_stream_lifetimes() {
    #[derive(Debug, Default)]
    struct Observer(std::sync::Mutex<Vec<super::GitProcessTiming>>);
    impl super::GitProcessObserver for Observer {
        fn observe(&self, timing: super::GitProcessTiming) {
            self.0.lock().unwrap().push(timing);
        }
    }
    let repository = TestRepository::init();
    let observer = std::sync::Arc::new(Observer::default());
    let client = GitClient::system().with_process_observer(observer.clone());
    let cloned = client.clone();
    cloned
        .run_query(repository.root(), ["status", "--porcelain"])
        .await
        .unwrap();
    let before_stream = observer.0.lock().unwrap().len();
    let stream = client
        .start_query_stream(repository.root(), ["status", "--porcelain"])
        .await
        .unwrap();
    assert_eq!(observer.0.lock().unwrap().len(), before_stream);
    drop(stream);
    let timings = observer.0.lock().unwrap();
    assert_eq!(timings.len(), before_stream + 1);
    assert!(
        timings
            .iter()
            .any(|timing| matches!(timing.kind, super::GitProcessKind::Status))
    );
    assert!(
        timings
            .iter()
            .all(|timing| timing.elapsed >= timing.spawn_elapsed)
    );
}

#[test]
fn git_version_policy_accepts_vendor_versions_and_rejects_older_git() {
    for (version, supported) in [
        ("git version 1.9.5", false),
        ("git version 2.26.3", false),
        ("git version 2.39.9", false),
        ("git version 2.40.0", true),
        ("git version 2.40.0.windows.1", true),
        ("git version 2.50.1 (Apple Git-155)", true),
        ("git version 3.0.0", true),
    ] {
        let parsed = GitVersion::parse("git --version", version.as_bytes()).unwrap();
        assert_eq!(parsed.display, version);
        if supported {
            parsed.check_supported().unwrap();
        } else {
            assert!(matches!(
                parsed.check_supported(),
                Err(GitError::UnsupportedVersion { installed }) if installed == version
            ));
        }
    }
    for version in [
        "not Git",
        "git version 2.40",
        "git version 2.invalid.0",
        "git version 999999999999.0.0",
    ] {
        assert!(matches!(
            GitVersion::parse("git --version", version.as_bytes()),
            Err(GitError::InvalidOutput { .. })
        ));
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "current_thread")]
async fn version_gate_blocks_queries_mutations_and_streams_before_running_them() {
    use std::os::unix::fs::PermissionsExt;
    for version in ["2.39.9", "2.40.0"] {
        let root = tempfile::tempdir().unwrap();
        let executable = root.path().join("git");
        let log = root.path().join("commands");
        let quoted_log = format!("'{}'", log.display().to_string().replace('\'', "'\\''"));
        std::fs::write(&executable, format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> {quoted_log}\nfor arg do\n if [ \"$arg\" = --version ]; then printf '%s\\n' 'git version {version}'; exit 0; fi\ndone\nexit 0\n"
        )).unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let client = GitClient::with_executable(executable, GitExecutionLimits::default()).unwrap();
        let other = client.clone();
        let (query, mutation) = tokio::join!(
            client.run_query(root.path(), ["status"]),
            other.run_mutation(root.path(), ["add", "."])
        );
        let stream = client.start_query_stream(root.path(), ["log"]).await;
        let commands = std::fs::read_to_string(&log).unwrap();
        assert_eq!(
            commands
                .lines()
                .filter(|line| line.ends_with("--version"))
                .count(),
            1
        );
        if version == "2.39.9" {
            assert!(matches!(query, Err(GitError::UnsupportedVersion { .. })));
            assert!(matches!(mutation, Err(GitError::UnsupportedVersion { .. })));
            assert!(matches!(stream, Err(GitError::UnsupportedVersion { .. })));
            assert_eq!(
                commands.lines().count(),
                1,
                "only the version probe may run"
            );
        } else {
            assert!(query.unwrap().status.success());
            assert!(mutation.unwrap().status.success());
            let mut stream = stream.unwrap();
            assert_eq!(stream.next_field().await.unwrap(), None);
            assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 4);
        }
    }
}

#[test]
fn execution_limits_reject_zero_values() {
    let error = GitExecutionLimits::new(Duration::ZERO, Duration::from_secs(1), 1)
        .expect_err("zero query timeout");
    assert!(matches!(
        error,
        GitError::InvalidConfiguration {
            field: "query_timeout",
            requirement: "must be non-zero",
        }
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn query_runner_captures_system_git_output() {
    let repository = TestRepository::init();
    let output = GitClient::system()
        .run_query(repository.root(), ["--version"])
        .await
        .expect("run git version");

    assert!(output.status.success());
    assert!(
        String::from_utf8(output.stdout)
            .expect("version is UTF-8")
            .starts_with("git version ")
    );
    assert_eq!(output.stderr, Vec::<u8>::new());
}

#[tokio::test(flavor = "current_thread")]
async fn clone_repository_uses_an_unused_child_folder() {
    let source = TestRepository::init();
    let destination = tempfile::tempdir().unwrap();
    let name = source.root().file_name().unwrap().to_string_lossy();
    let first = GitClient::system()
        .clone_repository(source.root().to_str().unwrap(), destination.path())
        .await
        .unwrap();
    assert_eq!(
        first.canonicalize().unwrap(),
        destination
            .path()
            .canonicalize()
            .unwrap()
            .join(name.as_ref())
    );
    assert!(first.join(".git").exists());

    let second = GitClient::system()
        .clone_repository(source.root().to_str().unwrap(), destination.path())
        .await
        .unwrap();
    assert_eq!(
        second.canonicalize().unwrap(),
        destination
            .path()
            .canonicalize()
            .unwrap()
            .join(format!("{name}-1"))
    );
    assert!(second.join(".git").exists());
}

#[tokio::test(flavor = "current_thread")]
async fn clone_repository_to_selects_branches_tags_and_exact_commits() {
    let source = TestRepository::init();
    source.write("payload.txt", "first\n");
    source.commit_all("first");
    let first = source.git(&["rev-parse", "HEAD"]);
    source.git(&["tag", "release"]);
    source.git(&["branch", "review"]);
    source.write("payload.txt", "second\n");
    source.commit_all("second");
    let second = source.git(&["rev-parse", "HEAD"]);
    // A SHA-shaped branch must never substitute a different commit for an immutable pin.
    source.git(&["branch", &first, &second]);
    let destination = tempfile::tempdir().unwrap();
    let uppercase = first.to_ascii_uppercase();
    for (index, reference) in ["review", "release", first.as_str(), uppercase.as_str()]
        .into_iter()
        .enumerate()
    {
        let target = destination.path().join(index.to_string());
        GitClient::system()
            .clone_repository_to(source.root().to_str().unwrap(), &target, Some(reference))
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(target.join("payload.txt"))
                .unwrap()
                .trim(),
            "first"
        );
        let head = std::process::Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(&target)
            .output()
            .unwrap();
        assert!(head.status.success());
        assert_eq!(String::from_utf8(head.stdout).unwrap().trim(), first);
    }
}

#[tokio::test(flavor = "current_thread")]
async fn clone_repository_to_preserves_existing_directories_and_rejects_invalid_refs() {
    let source = TestRepository::init();
    let destination = tempfile::tempdir().unwrap();
    let existing = destination.path().join("existing");
    std::fs::create_dir(&existing).unwrap();
    std::fs::write(existing.join("keep.txt"), "keep").unwrap();
    assert!(
        GitClient::system()
            .clone_repository_to(source.root().to_str().unwrap(), &existing, None)
            .await
            .is_err()
    );
    assert_eq!(
        std::fs::read_to_string(existing.join("keep.txt")).unwrap(),
        "keep"
    );
    let target = destination.path().join("invalid");
    for reference in ["--upload-pack=bad", "bad\nref", ""] {
        assert!(
            GitClient::system()
                .clone_repository_to(source.root().to_str().unwrap(), &target, Some(reference))
                .await
                .is_err()
        );
        assert!(!target.exists());
    }
}

#[cfg(windows)]
#[tokio::test(flavor = "current_thread")]
async fn clone_repository_accepts_a_verbatim_parent_with_spaces_and_unicode() {
    let source = TestRepository::init();
    let root = tempfile::tempdir().unwrap();
    let destination = root.path().join("克隆 destination");
    std::fs::create_dir(&destination).unwrap();
    let verbatim = destination.canonicalize().unwrap();
    assert!(verbatim.to_string_lossy().starts_with(r"\\?\"));

    let cloned = GitClient::system()
        .clone_repository(source.root().to_str().unwrap(), &verbatim)
        .await
        .unwrap();

    assert_eq!(cloned.parent().unwrap().canonicalize().unwrap(), verbatim);
    assert!(cloned.join(".git/HEAD").is_file());
    let result = std::process::Command::new("git")
        .args(["rev-parse", "--is-inside-work-tree"])
        .current_dir(cloned)
        .output()
        .unwrap();
    assert!(result.status.success());
    assert_eq!(result.stdout, b"true\n");
}

#[tokio::test(flavor = "current_thread")]
async fn clone_repository_rejects_a_url_without_a_repository_name() {
    let destination = tempfile::tempdir().unwrap();
    let error = GitClient::system()
        .clone_repository("https://example.com/", destination.path())
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        GitError::InvalidConfiguration {
            field: "clone URL",
            ..
        }
    ));
    assert_eq!(destination.path().read_dir().unwrap().count(), 0);
}

#[cfg(unix)]
#[tokio::test(flavor = "current_thread")]
async fn concurrent_clones_reserve_distinct_destinations_before_git_starts() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let destination = root.path().join("clones");
    let alias = root.path().join("alias");
    let started = root.path().join("started");
    let release = root.path().join("release");
    std::fs::create_dir(&destination).unwrap();
    std::fs::create_dir(&started).unwrap();
    std::os::unix::fs::symlink(&destination, &alias).unwrap();
    let executable = root.path().join("git");
    std::fs::write(&executable, format!(
        "#!/bin/sh\nfor arg do if [ \"$arg\" = --version ]; then printf '%s\\n' 'git version 2.40.0'; exit 0; fi; target=\"$arg\"; done\nprintf '%s' \"$target\" > '{}/'$$\nwhile [ ! -f '{}' ]; do sleep 0.01; done\nmkdir -p \"$target/.git\"\n",
        started.display(), release.display(),
    )).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client = GitClient::with_executable(executable, GitExecutionLimits::default()).unwrap();
    let unblock = std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while started.read_dir().unwrap().count() < 2 && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let targets: Vec<_> = started
            .read_dir()
            .unwrap()
            .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
            .collect();
        std::fs::write(release, "").unwrap();
        targets
    });
    let (first, second) = tokio::join!(
        client.clone_repository("https://example.com/repo.git", &destination),
        client.clone_repository("https://example.com/repo.git", &alias),
    );
    let first = first.unwrap();
    let second = second.unwrap();
    let targets = unblock.join().unwrap();
    assert_eq!(targets.len(), 2);
    assert_ne!(targets[0], targets[1]);
    assert_ne!(first, second);
    assert!(first.join(".git").exists());
    assert!(second.join(".git").exists());
}

#[tokio::test(flavor = "current_thread")]
async fn failed_clone_releases_its_empty_destination_reservation() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("missing.git");
    let destination = root.path().join("clones");
    std::fs::create_dir(&destination).unwrap();
    assert!(
        GitClient::system()
            .clone_repository(source.to_str().unwrap(), &destination)
            .await
            .is_err()
    );
    assert_eq!(destination.read_dir().unwrap().count(), 0);
}

#[test]
fn git_commands_remove_inherited_repository_selectors() {
    let client = GitClient::system();
    let invocation = GitInvocation::query(
        std::path::Path::new("/dir"),
        ["status"],
        FsmonitorOverride::Disabled,
    );
    let (command, _) = client.configure_command(&invocation).unwrap();
    let environment = command
        .as_std()
        .get_envs()
        .collect::<std::collections::HashMap<_, _>>();

    for name in REPOSITORY_SELECTOR_ENVIRONMENT {
        assert_eq!(environment.get(std::ffi::OsStr::new(name)), Some(&None));
    }
}

#[tokio::test]
async fn system_git_uses_an_absolute_installation_path_when_workspace_contains_git() {
    let directory = tempfile::tempdir().unwrap();
    let impostor = directory
        .path()
        .join(if cfg!(windows) { "git.exe" } else { "git" });
    std::fs::write(impostor, b"not an installed Git executable").unwrap();
    let client = GitClient::system();
    let path = client.executable().unwrap();
    assert!(path.is_absolute());
    assert!(!path.starts_with(directory.path()));
    let output = client
        .run_query(directory.path(), ["--version"])
        .await
        .unwrap();
    assert!(output.stdout.starts_with(b"git version "));
    assert!(GitClient::with_executable("git".into(), GitExecutionLimits::default()).is_err());
}

#[tokio::test]
async fn git_version_distinguishes_a_missing_executable_from_a_launch_failure() {
    let directory = tempfile::tempdir().unwrap();
    let executable = directory
        .path()
        .join(format!("git{}", std::env::consts::EXE_SUFFIX));
    let client =
        GitClient::with_executable(executable.clone(), GitExecutionLimits::default()).unwrap();
    assert!(matches!(
        client.version().await,
        Err(GitError::ExecutableNotFound { .. })
    ));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The executable exists, but spawning it still returns NotFound.
        let interpreter = directory.path().join("missing-interpreter");
        std::fs::write(&executable, format!("#!{}\n", interpreter.display())).unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    #[cfg(windows)]
    std::fs::write(&executable, b"invalid executable").unwrap();

    assert!(matches!(
        client.version().await,
        Err(GitError::LaunchFailed { .. })
    ));
}

#[tokio::test]
async fn git_version_survives_a_missing_temporary_directory() {
    const CHILD: &str = "ASH_GIT_VERSION_MISSING_TEMP_TEST";
    if std::env::var_os(CHILD).is_some() {
        assert!(!std::env::temp_dir().exists());
        assert!(
            !GitClient::system()
                .version()
                .await
                .unwrap()
                .display
                .is_empty()
        );
        return;
    }
    let temporary = tempfile::tempdir().unwrap();
    let missing = temporary.path().join("missing");
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "client::tests::git_version_survives_a_missing_temporary_directory",
            "--nocapture",
        ])
        .env(CHILD, "1")
        .env("TMPDIR", &missing)
        .env("TMP", &missing)
        .env("TEMP", &missing)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && stdout.contains("1 passed"),
        "{stdout}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[cfg(any(unix, windows))]
#[path = "process_tests.rs"]
mod process;

#[tokio::test(flavor = "current_thread")]
async fn clone_into_reserved_child_selects_the_requested_branch() {
    let source = TestRepository::init();
    source.write("file.txt", "first");
    source.commit_all("first");
    let first = source.git(&["rev-parse", "HEAD"]);
    source.git(&["branch", "topic"]);
    source.write("file.txt", "second");
    source.commit_all("second");
    let parent = tempfile::tempdir().unwrap();
    let target = GitClient::system()
        .clone_repository_reference(
            source.root().to_str().unwrap(),
            parent.path(),
            Some("topic"),
        )
        .await
        .unwrap();
    let head = std::process::Command::new("git")
        .arg("-C")
        .arg(&target)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    assert!(head.status.success());
    assert_eq!(String::from_utf8(head.stdout).unwrap().trim(), first);
    assert_eq!(
        std::fs::read_to_string(target.join("file.txt")).unwrap(),
        "first"
    );
}
