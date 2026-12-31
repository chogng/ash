use super::*;
use crate::tests::FakeHttp;
use crate::tests::github;
use crate::tests::repository;
use serde_json::Value;
use std::sync::Arc;

const HEAD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BASE: &str = "release/stable";
const MERGE: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

fn rollup(head: &str, checks: Vec<Value>, cursor: Option<&str>) -> Value {
    json!({
        "data": {"repository": {"pullRequest": {
            "baseRefName": BASE, "headRefOid": head,
            "commits": {"nodes": [{"commit": commit(head, checks, cursor)}]}
        }}}
    })
}

fn commit(oid: &str, checks: Vec<Value>, cursor: Option<&str>) -> Value {
    json!({"oid": oid, "statusCheckRollup": {
        "contexts": {"nodes": checks, "pageInfo": {"hasNextPage": cursor.is_some(), "endCursor": cursor}}
    }})
}

fn with_merge(mut pr: Value, merge: Value) -> Value {
    pr["data"]["repository"]["pullRequest"]["potentialMergeCommit"] = merge;
    pr
}

fn check(name: &str, conclusion: &str, required: bool) -> Value {
    json!({"__typename":"CheckRun", "name":name, "status":"COMPLETED", "conclusion":conclusion, "isRequired":required})
}

#[tokio::test(flavor = "current_thread")]
async fn combines_classic_protection_with_rulesets_and_waits_for_an_unreported_required_check() {
    let http = Arc::new(FakeHttp::default());
    http.push(
        200,
        rollup(
            HEAD,
            vec![
                check("build", "SUCCESS", true),
                check("gate", "SUCCESS", false),
            ],
            None,
        ),
    );
    http.push(200, json!({"name":BASE,"commit":{"sha":MERGE},"protection":{"required_status_checks":{"enforcement_level":"everyone","contexts":["build"]}}}));
    http.push(200, json!([{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"gate"}]}}]));
    let status = github(http.clone())
        .await
        .pull_request_checks(&repository(), 7, HEAD)
        .await
        .unwrap();
    assert_eq!(status.status, PullRequestChecksStatus::Pending);
    assert_eq!(status.base_sha.as_deref(), Some(MERGE));
    assert_eq!(status.unreported_required_checks, ["gate"]);
    let requests = http.requests.lock().unwrap();
    assert!(requests[1].url().ends_with("branches/release%2Fstable"));
    assert!(
        requests[2]
            .url()
            .ends_with("rules/branches/release%2Fstable?per_page=100&page=1")
    );
}

#[tokio::test(flavor = "current_thread")]
async fn passing_required_checks_ignore_optional_failures_across_rollup_pages() {
    let http = Arc::new(FakeHttp::default());
    let mut optional = check("lint", "FAILURE", false);
    optional["completedAt"] = json!("1970-01-01T00:01:00Z");
    let mut required = check("build", "SUCCESS", true);
    required["completedAt"] = json!("1970-01-01T01:00:30+01:00");
    required["startedAt"] = json!("1970-01-01T00:00:40Z");
    http.push(
        200,
        rollup(
            HEAD,
            vec![check("build", "FAILURE", false), optional],
            Some("next"),
        ),
    );
    http.push(200, rollup(HEAD, vec![
        required,
        json!({"__typename":"StatusContext", "context":"gate", "state":"SUCCESS", "isRequired":true}),
    ], None));
    http.push(200, json!({"name":BASE,"protection":{"required_status_checks":{"checks":[{"context":"build"}]}}}));
    http.push(200, json!([{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"gate"}]}}]));
    let status = github(http.clone())
        .await
        .pull_request_checks(&repository(), 7, HEAD)
        .await
        .unwrap();
    assert_eq!(status.status, PullRequestChecksStatus::Success);
    assert_eq!(status.latest_check_at_unix_ms, Some(30_000));
    let requests = http.requests.lock().unwrap();
    let query: Value = serde_json::from_slice(requests[1].body()).unwrap();
    assert_eq!(query["variables"]["headCursor"], "next");
    assert!(query["variables"]["mergeCursor"].is_null());
    assert_eq!(query["variables"]["number"], 7);
    let query = query["query"].as_str().unwrap();
    assert!(query.contains("completedAt startedAt"));
}

#[tokio::test(flavor = "current_thread")]
async fn uses_the_test_merge_checks_and_paginates_them_independently() {
    let http = Arc::new(FakeHttp::default());
    http.push(
        200,
        with_merge(
            rollup(HEAD, vec![check("build", "SUCCESS", true)], Some("head")),
            commit(MERGE, vec![check("build", "FAILURE", true)], Some("merge")),
        ),
    );
    let mut required = check("gate", "SUCCESS", true);
    required["completedAt"] = json!("1970-01-01T00:00:10Z");
    http.push(
        200,
        with_merge(
            rollup(HEAD, vec![check("build", "SUCCESS", true)], Some("head")),
            commit(MERGE, vec![required], None),
        ),
    );
    http.push(200, json!({"name": BASE}));
    http.push(200, json!([]));
    let status = github(http.clone())
        .await
        .pull_request_checks(&repository(), 7, HEAD)
        .await
        .unwrap();
    assert_eq!(status.status, PullRequestChecksStatus::Failure);
    assert_eq!(status.latest_check_at_unix_ms, Some(10_000));
    let requests = http.requests.lock().unwrap();
    let query: Value = serde_json::from_slice(requests[1].body()).unwrap();
    assert!(
        query["query"]
            .as_str()
            .unwrap()
            .contains("potentialMergeCommit")
    );
    assert_eq!(query["variables"]["mergeCursor"], "merge");
    assert!(query["variables"]["headCursor"].is_null());
}

#[tokio::test(flavor = "current_thread")]
async fn an_empty_test_merge_rollup_uses_the_head_checks() {
    let http = Arc::new(FakeHttp::default());
    http.push(
        200,
        with_merge(
            rollup(HEAD, vec![check("build", "SUCCESS", true)], None),
            commit(MERGE, Vec::new(), None),
        ),
    );
    http.push(200, json!({"name": BASE}));
    http.push(200, json!([]));
    let status = github(http)
        .await
        .pull_request_checks(&repository(), 7, HEAD)
        .await
        .unwrap();
    assert_eq!(status.status, PullRequestChecksStatus::Success);
}

#[tokio::test(flavor = "current_thread")]
async fn drops_partial_checks_when_the_test_merge_commit_changes() {
    let http = Arc::new(FakeHttp::default());
    http.push(
        200,
        with_merge(
            rollup(HEAD, Vec::new(), None),
            commit(MERGE, vec![check("build", "FAILURE", true)], Some("next")),
        ),
    );
    http.push(
        200,
        with_merge(
            rollup(HEAD, Vec::new(), None),
            commit(&"c".repeat(40), vec![check("gate", "SUCCESS", true)], None),
        ),
    );
    let status = github(http.clone())
        .await
        .pull_request_checks(&repository(), 7, HEAD)
        .await
        .unwrap();
    assert_eq!(status.status, PullRequestChecksStatus::Pending);
    assert_eq!(status.latest_check_at_unix_ms, None);
    assert_eq!(http.requests.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "current_thread")]
async fn drops_a_rollup_when_the_pr_head_changes_during_pagination() {
    let http = Arc::new(FakeHttp::default());
    http.push(
        200,
        rollup(HEAD, vec![check("build", "SUCCESS", true)], Some("next")),
    );
    http.push(200, rollup(&"b".repeat(40), Vec::new(), None));
    let status = github(http.clone())
        .await
        .pull_request_checks(&repository(), 7, HEAD)
        .await
        .unwrap();
    assert_eq!(status.status, PullRequestChecksStatus::Pending);
    assert_eq!(status.latest_check_at_unix_ms, None);
    assert_eq!(http.requests.lock().unwrap().len(), 2);
}

#[test]
fn no_branch_requirements_use_all_reported_checks_and_an_empty_rollup_is_neutral() {
    let optional: Check = serde_json::from_value(check("lint", "FAILURE", false)).unwrap();
    assert_eq!(
        summarize_checks(&[optional], HashSet::new()).status,
        PullRequestChecksStatus::Failure
    );
    assert_eq!(
        summarize_checks(&[], HashSet::new()),
        PullRequestChecks {
            status: PullRequestChecksStatus::Neutral,
            base_sha: None,
            latest_check_at_unix_ms: None,
            unreported_required_checks: Vec::new(),
        },
    );
}

#[test]
fn failing_rollup_keeps_the_latest_timestamp_after_the_first_failure() {
    let mut failed = check("build", "FAILURE", true);
    failed["completedAt"] = json!("1970-01-01T00:00:20Z");
    let mut running = check("gate", "SUCCESS", true);
    running["status"] = json!("IN_PROGRESS");
    running["completedAt"] = json!("invalid");
    running["startedAt"] = json!("1970-01-01T00:00:25.125Z");
    let checks = serde_json::from_value::<Vec<Check>>(json!([failed, running])).unwrap();
    assert_eq!(
        summarize_checks(&checks, HashSet::new()),
        PullRequestChecks {
            status: PullRequestChecksStatus::Failure,
            base_sha: None,
            latest_check_at_unix_ms: Some(25_125),
            unreported_required_checks: Vec::new(),
        },
    );
}

#[path = "../../../test/fixtures/workflow_github.rs"]
mod workflow_github;

/// Exercise the production PR, ruleset and Check Run parsers against an open PR.
/// The opt-in test uses gh's own login. No credentials pass through test output.
#[tokio::test(flavor = "current_thread")]
#[ignore = "requires gh and ASH_WORKFLOW_GITHUB_PR=owner/repo#number"]
async fn live_workflow_checks() {
    use workflow_github::LiveRead;
    let input = std::env::var("ASH_WORKFLOW_GITHUB_PR").unwrap();
    let (repo, n) = input.split_once('#').unwrap();
    let (owner, name) = repo.split_once('/').unwrap();
    let repo = Repository::new("github.com".into(), owner.into(), name.into()).unwrap();
    let number = n.parse().unwrap();
    let client = github(Arc::new(LiveRead::default())).await;
    let before = client.pull_request(&repo, number).await.unwrap();
    assert_eq!(before.state, "open");
    let sha = before.head.sha;
    if std::env::var_os("ASH_WORKFLOW_PR_GATE").is_some() {
        let reviews = client.pull_request_reviews(&repo, number, 1).await.unwrap();
        let contains_base = client
            .commit_descends_from(&repo, &before.base.sha, &sha)
            .await
            .unwrap();
        println!(
            "Draft {}, merge status {:?}, {} reviews on page 1, head contains base {contains_base}",
            before.draft,
            before.mergeable_state,
            reviews.items.len()
        );
    }
    if let Ok(file) = std::env::var("ASH_WORKFLOW_ACTIONS_FILE") {
        let artifact = std::env::var("ASH_WORKFLOW_ARTIFACT").expect("set ASH_WORKFLOW_ARTIFACT");
        let report = client
            .actions_retest(&repo, number, &sha, &before.head.name, &file, &artifact)
            .await
            .unwrap()
            .expect("no push or PR run matched the workflow, branch and commit");
        println!(
            "Actions run {}, attempt {}, artifact {:?}, result {:?}",
            report.run_id, report.attempt, report.artifact_id, report.result
        );
    }
    let ci = client
        .pull_request_checks(&repo, number, &sha)
        .await
        .unwrap();
    let runs = client.checks(&repo, &sha, 1).await.unwrap();
    let run = runs
        .checks
        .iter()
        .find(|r| r.status == "completed" && r.conclusion.as_deref() == Some("success"))
        .expect("choose a PR with a successful check");
    let details = client
        .check_details(&repo, number, &sha, run.id, 1)
        .await
        .unwrap();
    assert!(details.app_slug.is_some());
    assert_eq!(
        client.pull_request(&repo, number).await.unwrap().head.sha,
        sha
    );
    println!(
        "Head {sha}, rollup {:?}, {} Check Runs on page 1, publisher {:?}, {} summary bytes",
        ci.status,
        runs.checks.len(),
        details.app_slug,
        details.summary.len()
    );
}

#[test]
fn rest_and_graphql_agree_on_check_and_status_conclusions() {
    for (value, expected) in [
        ("failure", PullRequestChecksStatus::Failure),
        ("timed_out", PullRequestChecksStatus::Failure),
        ("cancelled", PullRequestChecksStatus::Failure),
        ("success", PullRequestChecksStatus::Success),
        ("neutral", PullRequestChecksStatus::Success),
        ("skipped", PullRequestChecksStatus::Success),
    ] {
        assert_eq!(super::check_status("completed", Some(value)), expected);
        assert_eq!(
            super::check_status("COMPLETED", Some(&value.to_ascii_uppercase())),
            expected
        );
    }
    assert_eq!(
        super::check_status("completed", None),
        PullRequestChecksStatus::Pending
    );
    for state in ["error", "failure", "expected", "pending", "success"] {
        assert_eq!(
            super::context_status(state),
            super::context_status(&state.to_ascii_uppercase())
        );
    }
}
