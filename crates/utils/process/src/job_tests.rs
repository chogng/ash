use super::*;
use std::process::Command;
use std::process::Stdio;

fn probe() -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["--exact", "job::tests::inspect_job"])
        .stdin(Stdio::null());
    command
}

#[test]
fn inspect_job() {
    if let Some(path) = std::env::var_os("ASH_PROCESS_PROBE") {
        std::fs::write(path, b"started").unwrap();
    }
    if let Ok(allowed) = std::env::var("ASH_PROCESS_EXPECT_BREAKAWAY") {
        assert_eq!(
            JobObject::current_allows_breakaway().unwrap(),
            allowed == "yes"
        );
    }
}

#[test]
fn child_observes_explicit_breakaway_only() -> io::Result<()> {
    for (extra, expected) in [(0, "no"), (winnt::JOB_OBJECT_LIMIT_BREAKAWAY_OK, "yes")] {
        let holder = JobObject::create()?;
        holder.limits(winnt::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | extra)?;
        let mut child =
            holder.spawn_contained_std(probe().env("ASH_PROCESS_EXPECT_BREAKAWAY", expected))?;
        assert!(child.wait()?.success());
    }
    Ok(())
}

#[tokio::test]
async fn rejected_membership_leaves_no_child_side_effects() -> io::Result<()> {
    let marker = std::env::temp_dir().join(format!("ash-job-probe-{}", std::process::id()));
    let _ = std::fs::remove_file(&marker);
    let file = std::fs::File::open(std::env::current_exe()?)?;
    let invalid = JobObject {
        job: file.into(),
        phase: Mutex::new(Phase::Owning),
    };
    let mut cmd = probe();
    cmd.env("ASH_PROCESS_PROBE", &marker);
    assert!(invalid.spawn_contained_std(&mut cmd).is_err());
    assert!(invalid.spawn_contained(&mut cmd.into()).is_err());
    assert!(!marker.try_exists()?);
    Ok(())
}

#[tokio::test]
async fn completed_jobs_cannot_admit_new_processes() -> io::Result<()> {
    let holder = JobObject::create()?;
    let mut command = tokio::process::Command::from(probe());
    let mut child = holder.spawn_contained(&mut command)?;
    assert!(child.wait().await?.success());
    holder.preserve_descendants()?;
    holder.terminate()?;
    assert!(holder.spawn_contained(&mut command).is_err());
    let second = JobObject::create()?;
    second.terminate()?;
    assert!(second.spawn_contained_std(&mut probe()).is_err());
    Ok(())
}

#[tokio::test]
async fn failing_to_create_the_process_propagates_the_os_error() -> io::Result<()> {
    let holder = JobObject::create()?;
    let mut cmd = tokio::process::Command::new("missing-ash-child-fixture.exe");
    let error = holder.spawn_contained(&mut cmd).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::NotFound);
    Ok(())
}
