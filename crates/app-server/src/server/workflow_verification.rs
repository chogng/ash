//! Read-only evidence for one complete set of upstream results. Only the managed
//! host performs IO. Listing a workflow never contacts a provider or opens files.
mod pr;
use super::AppServer;
use ash_projects::{WorkflowObservation, WorkflowStep};
use ash_protocol::{
    ThreadId, TurnId, WorkflowCheckState as Check, WorkflowRecord, WorkflowReportCheck,
    WorkflowReportFile, WorkflowStepRule, WorkflowVerification,
};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path, time::Duration};

const MAX_REPORT: u64 = 64 * 1024;

pub(super) fn valid_rule(rule: &WorkflowStepRule) -> bool {
    let sources = rule.sources().collect::<Vec<_>>();
    let ci = rule.ci_tasks();
    let valid_report = rule.report_check.as_ref().is_none_or(|check| {
        rule.report_file.is_none()
            && rule.max_p95_ms.is_some()
            && ci.len() == 1
            && !check.name.trim().is_empty()
            && check.name.len() <= 128
            && !check.name.chars().any(char::is_control)
            && !check.app_slug.is_empty()
            && check.app_slug.len() <= 100
            && check
                .app_slug
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    });
    let valid_repair = rule.repair.as_ref().is_none_or(|policy| {
        rule.has_checks()
            && (1..=3).contains(&policy.max_attempts)
            && sources.contains(&&policy.source)
            && (ci.is_empty() || ci == std::slice::from_ref(&policy.source))
            && (rule.max_p95_ms.is_none() || rule.has_report())
    });
    let valid_actions = rule.actions.as_ref().is_none_or(|a| {
        ci.len() == 1
            && rule.report_file.is_none()
            && rule.report_check.is_none()
            && rule.max_p95_ms.is_some()
            && (!a.push || rule.repair.is_some())
            && (a.request_review != Some(true) || (a.checks_pr() && rule.repair.is_some()))
            && a.workflow.len() <= 128
            && (a.workflow.ends_with(".yml") || a.workflow.ends_with(".yaml"))
            && a.workflow
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            && !a.artifact.trim().is_empty()
            && a.artifact.len() <= 128
            && !a.artifact.chars().any(char::is_control)
    });
    valid_actions
        && valid_report
        && valid_repair
        && sources.len() <= 16
        && sources
            .iter()
            .enumerate()
            .all(|(i, s)| !sources[..i].contains(s))
        && ci.len() <= sources.len()
        && ci
            .iter()
            .enumerate()
            .all(|(i, s)| sources.contains(&s) && !ci[..i].contains(s))
        && rule
            .report_file
            .as_ref()
            .is_none_or(|file| rule.max_p95_ms.is_some() && valid_path(file))
}

fn valid_path(file: &WorkflowReportFile) -> bool {
    Path::new(&file.root).is_absolute()
        && file.path.len() <= 512
        && file.path.ends_with(".json")
        && file.path.split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && !part.contains(['\\', ':', '\0'])
                && !part.chars().any(char::is_control)
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Retest {
    version: u8,
    turn_ids: Option<Vec<String>>,
    repair_id: Option<String>,
    #[serde(default)]
    heads: Vec<String>,
    p95_ms: u32,
}

fn io_error(e: std::io::Error) -> Check {
    if e.kind() == std::io::ErrorKind::NotFound {
        Check::Pending
    } else {
        Check::Unavailable
    }
}

fn read_report(
    file: &WorkflowReportFile,
    turns: &[TurnId],
    heads: &[String],
    repair_id: Option<&str>,
) -> Result<(u32, String), Check> {
    if !valid_path(file) {
        return Err(Check::Invalid);
    }
    let mut dir = Dir::open_ambient_dir(&file.root, cap_std::ambient_authority())
        .map_err(|_| Check::Unavailable)?;
    let mut parts = file.path.split('/');
    let name = parts.next_back().ok_or(Check::Invalid)?;
    for part in parts {
        dir = dir.open_dir_nofollow(part).map_err(io_error)?;
    }
    if !dir.symlink_metadata(name).map_err(io_error)?.is_file() {
        return Err(Check::Invalid);
    }
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
    }
    let stream = dir.open_with(name, &options).map_err(io_error)?;
    let meta = stream.metadata().map_err(io_error)?;
    if !meta.is_file() || meta.len() > MAX_REPORT {
        return Err(Check::Invalid);
    }
    let mut bytes = Vec::new();
    stream
        .take(MAX_REPORT + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() as u64 > MAX_REPORT {
        return Err(Check::Invalid);
    }
    let report: Retest = serde_json::from_slice(&bytes).map_err(|_| Check::Invalid)?;
    // An in-turn producer knows its repair receipt before the execution owner
    // publishes a result. Only the host can map that receipt to a finished turn.
    let matches = match (report.version, report.turn_ids, report.repair_id) {
        (1, Some(ids), None) => ids
            .iter()
            .map(String::as_str)
            .eq(turns.iter().map(TurnId::as_str)),
        (2, None, Some(id)) => repair_id == Some(id.as_str()),
        _ => false,
    };
    if !matches || report.heads != heads {
        return Err(Check::Invalid);
    }
    Ok((report.p95_ms, format!("{:x}", Sha256::digest(&bytes))))
}

pub(super) fn passed(obs: &WorkflowObservation) -> bool {
    let checks = &obs.checks;
    obs.actions
        .as_ref()
        .and_then(|a| a.pr.as_ref())
        .is_none_or(|p| p.state == ash_protocol::WorkflowPrState::Ready)
        && checks.ci.is_none_or(|state| state == Check::Passed)
        && checks.report.is_none_or(|state| state == Check::Passed)
}

pub(super) fn signature(observation: &WorkflowObservation) -> String {
    let bytes = serde_json::to_vec(observation).expect("serializable observation");
    format!("{:x}", Sha256::digest(bytes))
}

fn ci_state(checks: &github::PullRequestChecks) -> Check {
    use github::PullRequestChecksStatus::*;
    match checks.status {
        Failure => Check::Failed,
        Success if checks.unreported_required_checks.is_empty() => Check::Passed,
        Pending | Success | Neutral => Check::Pending,
    }
}

#[derive(Debug, PartialEq)]
pub(crate) struct CiReading {
    pub actions: Option<ash_protocol::WorkflowActionsEvidence>,
    pub state: Check,
    pub heads: Vec<String>,
    pub binding: String,
    pub origin: String,
    pub report: Option<Result<(u32, String), Check>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CheckReport {
    version: u8,
    head_sha: String,
    p95_ms: u32,
}

// A Check Run summary is untrusted data. Only a completed, uniquely named
// producer may supply the measurement. Neither annotations nor logs enter a prompt.
async fn check_report(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
    head: &str,
    check: &WorkflowReportCheck,
) -> Result<(u32, String), Check> {
    let mut found = None;
    let mut page = 1;
    loop {
        if page > 10 {
            return Err(Check::Invalid);
        }
        let runs = client
            .checks(repo, head, page)
            .await
            .map_err(|_| Check::Unavailable)?;
        for run in runs.checks.into_iter().filter(|r| r.name == check.name) {
            if found.replace(run).is_some() {
                return Err(Check::Invalid);
            }
        }
        let Some(next) = runs.next_page else { break };
        if next != page + 1 {
            return Err(Check::Invalid);
        }
        page = next;
    }
    let run = found.ok_or(Check::Pending)?;
    if run.status != "completed" {
        return Err(Check::Pending);
    }
    if run.conclusion.as_deref() != Some("success") {
        return Err(Check::Invalid);
    }
    let details = client
        .check_details(repo, number, head, run.id, 1)
        .await
        .map_err(|_| Check::Unavailable)?;
    if details.app_slug.as_ref() != Some(&check.app_slug)
        || details.summary.len() as u64 > MAX_REPORT
    {
        return Err(Check::Invalid);
    }
    let report: CheckReport = serde_json::from_str(&details.summary).map_err(|_| Check::Invalid)?;
    if report.version != 1 || report.head_sha != head {
        return Err(Check::Invalid);
    }
    let mut digest = Sha256::new();
    digest.update(run.id.to_be_bytes());
    digest.update(details.summary.as_bytes());
    Ok((report.p95_ms, format!("{:x}", digest.finalize())))
}

impl AppServer {
    pub(super) async fn report_project_active(
        &self,
        main: &WorkflowRecord,
        file: &WorkflowReportFile,
    ) -> bool {
        let Some(projects) = self.projects.as_ref() else {
            return false;
        };
        main.definition.project_ids.contains(&file.project_id)
            && projects.read_async(&file.project_id).await.is_ok_and(|p| {
                p.is_active()
                    && p.folder_paths()
                        .any(|folder| folder == Path::new(&file.root))
            })
    }

    // There must be exactly one PR per selected root. A closed or detached PR,
    // missing required context, incomplete read or account switch cannot pass.
    #[cfg(test)]
    pub(crate) async fn workflow_ci(
        &self,
        roots: &[ThreadId],
        report_check: Option<&WorkflowReportCheck>,
        actions: Option<&ash_protocol::WorkflowActionsPolicy>,
    ) -> Result<CiReading, Check> {
        self.read_workflow_ci(roots, report_check, actions, None)
            .await
    }

    pub(super) async fn read_workflow_ci(
        &self,
        roots: &[ThreadId],
        report_check: Option<&WorkflowReportCheck>,
        actions: Option<&ash_protocol::WorkflowActionsPolicy>,
        previous: Option<&WorkflowObservation>,
    ) -> Result<CiReading, Check> {
        let source = ash_async_utils::CancellationSource::new();
        let client = self
            .github_client(&source.token())
            .await
            .map_err(|_| Check::Unavailable)?;
        self.workflow_ci_with_client(&client, roots, report_check, actions, previous)
            .await
    }

    pub(super) async fn workflow_ci_with_client(
        &self,
        client: &github::GitHub,
        roots: &[ThreadId],
        report_check: Option<&WorkflowReportCheck>,
        actions: Option<&ash_protocol::WorkflowActionsPolicy>,
        previous: Option<&WorkflowObservation>,
    ) -> Result<CiReading, Check> {
        let store = self.history_store.as_ref().ok_or(Check::Unavailable)?;
        client
            .validate_authorization()
            .await
            .map_err(|_| Check::Unavailable)?;
        let mut overall = Check::Passed;
        let mut binding = Sha256::new();
        binding.update(serde_json::to_vec(client.authorization()).map_err(|_| Check::Unavailable)?);
        let mut origin = binding.clone();
        let mut heads = Vec::new();
        let mut report = None;
        let mut run = None;
        for root in roots {
            let links = store
                .list_pull_requests(root)
                .await
                .map_err(|_| Check::Unavailable)?;
            let [(repo, number, attached, artifact, origin_link)] = links.as_slice() else {
                return Err(Check::Invalid);
            };
            if !repo.host.eq_ignore_ascii_case(&client.authorization().host) {
                return Err(Check::Unavailable);
            }
            let before = client
                .pull_request(repo, *number)
                .await
                .map_err(|_| Check::Unavailable)?;
            if before.number != *number || before.state != "open" || before.merged_at.is_some() {
                return Err(Check::Invalid);
            }
            let head = before.head.sha.clone();
            if head.len() != 40 || !head.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err(Check::Invalid);
            }
            let pr_gate = actions.is_some_and(|a| a.checks_pr());
            let mut state = match client.pull_request_checks(repo, *number, &head).await {
                // The PR snapshot can retain its last event's base long after
                // the branch has advanced. Never authorize against that pair.
                Ok(checks)
                    if pr_gate
                        && checks
                            .base_sha
                            .as_ref()
                            .is_some_and(|sha| sha != &before.base.sha) =>
                {
                    return Err(Check::Changed);
                }
                Ok(checks) if pr_gate && checks.base_sha.is_none() => {
                    return Err(Check::Unavailable);
                }
                Ok(checks) => ci_state(&checks),
                Err(_) if pr_gate => Check::Unavailable,
                Err(_) => return Err(Check::Unavailable),
            };
            if let Some(check) = report_check {
                report = Some(check_report(client, repo, *number, &head, check).await);
            }
            if let Some(config) = actions {
                let full_name = format!("{}/{}", repo.owner, repo.name);
                let same_repo = [&before.head, &before.base].iter().all(|b| {
                    b.repo
                        .as_ref()
                        .is_some_and(|r| r.full_name.eq_ignore_ascii_case(&full_name))
                });
                let mut evidence = ash_protocol::WorkflowActionsEvidence {
                    pr: if pr_gate {
                        Some(pr::read(client, repo, &before, previous, state, same_repo).await?)
                    } else {
                        None
                    },
                    repository: full_name,
                    number: number.to_string(),
                    branch: before.head.name.clone(),
                    base: before.base.name.clone(),
                    base_sha: before.base.sha.clone(),
                    writable: *attached
                        && artifact.is_some()
                        && same_repo
                        && repo.host.eq_ignore_ascii_case("github.com")
                        && before.head.name != before.base.name
                        && !before.head.name.is_empty(),
                    run_id: None,
                    attempt: None,
                    artifact_id: None,
                };
                report = Some(if !same_repo {
                    Err(Check::Invalid)
                } else {
                    match client
                        .actions_retest(
                            repo,
                            *number,
                            &head,
                            &before.head.name,
                            &config.workflow,
                            &config.artifact,
                        )
                        .await
                    {
                        Ok(Some(reading)) => {
                            evidence.run_id = Some(reading.run_id.to_string());
                            evidence.attempt = Some(reading.attempt);
                            evidence.artifact_id = reading.artifact_id.map(|id| id.to_string());
                            match reading.result {
                                github::RetestResult::Measured { p95_ms, digest }
                                    if !(config.workflow == "blocking-ci.yml"
                                        && config.artifact == "ash-workflow-retest") =>
                                {
                                    Ok((p95_ms, digest))
                                }
                                github::RetestResult::Integrated {
                                    run_passed,
                                    p95_ms,
                                    digest,
                                    base_sha,
                                    merge_sha,
                                } if config.workflow == "blocking-ci.yml"
                                    && config.artifact == "ash-workflow-retest"
                                    && base_sha == before.base.sha =>
                                {
                                    if run_passed == Some(false) {
                                        state = Check::Failed;
                                    } else if run_passed.is_none() && state == Check::Passed {
                                        state = Check::Pending;
                                    }
                                    if let Some(pr) = evidence.pr.as_mut() {
                                        pr.tested_merge = Some(merge_sha);
                                    }
                                    Ok((p95_ms, digest))
                                }
                                github::RetestResult::Integrated { .. }
                                | github::RetestResult::Measured { .. } => Err(Check::Invalid),
                                github::RetestResult::Pending => Err(Check::Pending),
                                github::RetestResult::Invalid => Err(Check::Invalid),
                                github::RetestResult::Failed => Err(Check::Failed),
                            }
                        }
                        Ok(None) => Err(Check::Pending),
                        Err(_) => Err(Check::Unavailable),
                    }
                });
                run = Some(evidence);
            }
            let after = client
                .pull_request(repo, *number)
                .await
                .map_err(|_| Check::Unavailable)?;
            if pr_gate
                && (before.draft != after.draft
                    || before.mergeable != after.mergeable
                    || before.mergeable_state != after.mergeable_state
                    || before.auto_merge != after.auto_merge)
            {
                return Err(Check::Unavailable);
            }
            if after.number != *number
                || after.head != before.head
                || after.state != "open"
                || after.merged_at.is_some()
                || before.base != after.base
                || store
                    .list_pull_requests(root)
                    .await
                    .map_err(|_| Check::Unavailable)?
                    != links
            {
                return Err(Check::Changed);
            }
            binding.update(
                serde_json::to_vec(&(
                    root,
                    repo,
                    number,
                    artifact,
                    origin_link,
                    &head,
                    &after.base,
                ))
                .map_err(|_| Check::Invalid)?,
            );
            // PR rework may follow a verified advance of the same base branch.
            // The result binding above always includes the exact base commit.
            let mut target = after.base;
            if pr_gate {
                target.sha.clear();
            }
            origin.update(
                serde_json::to_vec(&(
                    root,
                    repo,
                    number,
                    artifact,
                    origin_link,
                    &after.head.repo,
                    &after.head.name,
                    &target,
                ))
                .map_err(|_| Check::Invalid)?,
            );
            heads.push(head);

            if overall == Check::Passed || state == Check::Failed {
                overall = state;
            }
        }
        client
            .validate_authorization()
            .await
            .map_err(|_| Check::Unavailable)?;
        Ok(CiReading {
            actions: run,
            state: overall,
            heads,
            binding: format!("{:x}", binding.finalize()),
            origin: format!("{:x}", origin.finalize()),
            report,
        })
    }

    pub(super) async fn observe_step(
        &self,
        main: &WorkflowRecord,
        step: &WorkflowStep,
        version: &str,
        turns: &[TurnId],
        roots: &[ThreadId],
    ) -> WorkflowObservation {
        let previous = step.observation.as_ref();
        let mut binding = previous.and_then(|o| o.ci_binding.clone());
        let mut origin = previous.and_then(|o| o.ci_origin.clone());
        let mut checks = WorkflowVerification {
            ci: None,
            report: step.rule.has_report().then_some(Check::Pending),
            heads: Vec::new(),
            p95_ms: None,
        };
        let mut report_digest = None;
        let mut actions = None;
        if !step.rule.ci_tasks().is_empty() {
            checks.ci = Some(
                match tokio::time::timeout(
                    Duration::from_secs(25),
                    self.read_workflow_ci(
                        roots,
                        step.rule.report_check.as_ref(),
                        step.rule.actions.as_ref(),
                        previous,
                    ),
                )
                .await
                {
                    Ok(Ok(reading)) => {
                        checks.heads = reading.heads;
                        actions = reading.actions;
                        let repairing = step.repair.pending.is_some();
                        let base_moved = previous
                            .and_then(|o| o.actions.as_ref())
                            .zip(actions.as_ref())
                            .is_some_and(|(old, new)| {
                                old.base_sha != new.base_sha && new.pr.is_some()
                            });
                        if origin.as_ref().is_some_and(|old| old != &reading.origin)
                            || (repairing && base_moved)
                            || (!repairing
                                && !base_moved
                                && binding.as_ref().is_some_and(|old| old != &reading.binding))
                        {
                            Check::Changed
                        } else {
                            binding = Some(reading.binding);
                            if step.rule.repair.is_some() || step.rule.actions.is_some() {
                                origin = Some(reading.origin);
                            }
                            if let Some(report) = reading.report {
                                checks.report = Some(match report {
                                    Ok((ms, digest)) => {
                                        checks.p95_ms = Some(ms);
                                        report_digest = Some(digest);
                                        if step.rule.max_p95_ms.is_some_and(|limit| ms <= limit) {
                                            Check::Passed
                                        } else {
                                            Check::Failed
                                        }
                                    }
                                    Err(state) => state,
                                });
                            }
                            reading.state
                        }
                    }
                    Ok(Err(state)) => state,
                    Err(_) => Check::Unavailable,
                },
            );
        }
        // A transient outage must not forget the last trusted head or baseline.
        if step.rule.actions.as_ref().is_some_and(|a| a.checks_pr())
            && actions.is_none()
            && let Some(old) = previous
            && checks.ci != Some(Check::Changed)
        {
            actions = old.actions.clone();
            checks.heads = old.checks.heads.clone();
            if let Some(pr) = actions.as_mut().and_then(|a| a.pr.as_mut()) {
                pr.state = ash_protocol::WorkflowPrState::Unavailable;
            }
        }
        if let Some(file) = &step.rule.report_file {
            checks.report = Some(if !self.report_project_active(main, file).await {
                Check::Unavailable
            } else if checks.heads.len() != roots.len() {
                Check::Pending
            } else {
                let file = file.clone();
                let turns = turns.to_vec();
                let heads = checks.heads.clone();
                let receipt = match &step.repair.pending {
                    Some(attempt) if previous.is_some_and(|o| o.version != version) => {
                        Some(attempt.command.clone())
                    }
                    _ => step.repair.report_id.clone(),
                };
                match tokio::task::spawn_blocking(move || {
                    read_report(
                        &file,
                        &turns,
                        &heads,
                        receipt.as_ref().map(|id| id.as_str()),
                    )
                })
                .await
                {
                    Ok(Ok((ms, digest))) => {
                        checks.p95_ms = Some(ms);
                        report_digest = Some(digest);
                        if step.rule.max_p95_ms.is_some_and(|limit| ms <= limit) {
                            Check::Passed
                        } else {
                            Check::Failed
                        }
                    }
                    Ok(Err(state)) => state,
                    Err(_) => Check::Unavailable,
                }
            });
        }
        WorkflowObservation {
            version: version.into(),
            checks,
            ci_binding: binding,
            ci_origin: origin,
            actions,
            report_digest,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_complete_green_ci_is_acceptable() {
        use github::PullRequestChecksStatus::*;
        let mut check = github::PullRequestChecks {
            status: Success,
            base_sha: None,
            latest_check_at_unix_ms: None,
            unreported_required_checks: vec!["lint".into()],
        };
        assert_eq!(ci_state(&check), Check::Pending);
        check.unreported_required_checks.clear();
        for (input, expected) in [
            (Pending, Check::Pending),
            (Neutral, Check::Pending),
            (Failure, Check::Failed),
            (Success, Check::Passed),
        ] {
            check.status = input;
            assert_eq!(ci_state(&check), expected);
        }
    }

    #[test]
    fn workflow_repair_policy_binds_the_only_ci_owner_and_rejects_unbounded_attempts() {
        let source = serde_json::json!({"type":"session","sessionId":"test","threadId":"test"});
        let other = serde_json::json!({"type":"issue","projectId":"p","jobId":"fix"});
        let mut rule:WorkflowStepRule=serde_json::from_value(serde_json::json!({
            "source":source,"additionalSources":[other],"ciSources":[source],
            "repair":{"source":source,"maxAttempts":2},
            "reportCheck":{"appSlug":"bench","name":"startup"},
            "automatic":false,"objective":"ship","maxP95Ms":1200,
            "destination":{"type":"session","projectId":null,"root":null,"team":{"teamId":"docs","revision":1}}
        })).unwrap();
        assert!(valid_rule(&rule));
        for max in [0, 4, 255] {
            rule.repair.as_mut().unwrap().max_attempts = max;
            assert!(!valid_rule(&rule));
        }
        rule.repair.as_mut().unwrap().max_attempts = 1;
        rule.repair.as_mut().unwrap().source = rule.additional_sources.clone().unwrap().remove(0);
        assert!(!valid_rule(&rule));
        rule.ci_sources = None;
        assert!(!valid_rule(&rule));
        rule.report_check = None;
        assert!(!valid_rule(&rule));
    }

    #[test]
    fn report_is_bounded_confined_and_pinned_to_all_turns_and_heads() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = WorkflowReportFile {
            project_id: ash_protocol::ProjectId::new("app").unwrap(),
            root: dir.path().display().to_string(),
            path: "run.json".into(),
        };
        let turns = [TurnId::new("a").unwrap(), TurnId::new("b").unwrap()];
        let heads = ["a".repeat(40)];
        assert_eq!(
            read_report(&file, &turns, &heads, None),
            Err(Check::Pending)
        );
        let path = dir.path().join("run.json");
        let json = serde_json::json!({"version":1,"turnIds":["a","b"],"heads":heads,"p95Ms":1450});
        std::fs::write(&path, json.to_string()).unwrap();
        assert_eq!(read_report(&file, &turns, &heads, None).unwrap().0, 1450);
        assert!(read_report(&file, &turns[..1], &heads, None).is_err());
        assert!(read_report(&file, &turns, &["b".repeat(40)], None).is_err());
        let repaired =
            serde_json::json!({"version":2,"repairId":"second","heads":heads,"p95Ms":1200});
        std::fs::write(&path, repaired.to_string()).unwrap();
        assert_eq!(
            read_report(&file, &turns, &heads, Some("second"))
                .unwrap()
                .0,
            1200
        );
        assert!(read_report(&file, &turns, &heads, Some("first")).is_err());
        assert!(read_report(&file, &turns, &heads, None).is_err());
        assert!(read_report(&file, &turns, &[], Some("second")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&path, dir.path().join("link.json")).unwrap();
            file.path = "link.json".into();
            assert!(read_report(&file, &turns, &heads, None).is_err());
            file.path = "run.json".into();
        }
        for malformed in ["{}", "[]", "not JSON", &" ".repeat(MAX_REPORT as usize + 1)] {
            std::fs::write(&path, malformed).unwrap();
            assert_eq!(
                read_report(&file, &turns, &heads, None),
                Err(Check::Invalid)
            );
        }
        for invalid in [
            "../run.json",
            "/run.json",
            "x/../run.json",
            "run.md",
            "C:/run.json",
        ] {
            file.path = invalid.into();
            assert!(!valid_path(&file));
        }
    }
}
