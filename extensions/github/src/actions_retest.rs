//! Read one named Actions artifact for the current PR head. Never extract ZIP paths,
//! return signed URLs, or treat a successful job as a passing measurement.
use crate::{GitHub, endpoint};
use ash_http_client::HttpMethod;
use github::{ActionsRetest, Error, Repository, Result, RetestResult};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read};

const MAX_ZIP: u64 = 1024 * 1024;
const MAX_JSON: u64 = 64 * 1024;

#[derive(Deserialize)]
struct Runs {
    total_count: usize,
    workflow_runs: Vec<Run>,
}
#[derive(Deserialize, PartialEq)]
struct Run {
    id: u64,
    run_attempt: u32,
    path: String,
    head_sha: String,
    head_branch: Option<String>,
    event: String,
    status: String,
    conclusion: Option<String>,
    head_repository: Option<Repo>,
    #[serde(default)]
    pull_requests: Vec<Pull>,
}
#[derive(Deserialize, PartialEq)]
struct Repo {
    full_name: String,
}
#[derive(Deserialize, PartialEq)]
struct Pull {
    number: u64,
    base: Option<Commit>,
    head: Option<Commit>,
}
#[derive(Deserialize, PartialEq)]
struct Commit {
    sha: String,
}
#[derive(Deserialize)]
struct Artifacts {
    total_count: usize,
    artifacts: Vec<Artifact>,
}
#[derive(Deserialize)]
struct Artifact {
    id: u64,
    name: String,
    size_in_bytes: u64,
    expired: bool,
    digest: Option<String>,
    workflow_run: Option<Source>,
}
#[derive(Deserialize)]
struct Source {
    id: u64,
    head_sha: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Report {
    version: u8,
    head_sha: String,
    run_id: String,
    run_attempt: u32,
    p95_ms: u32,
    base_sha: Option<String>,
    merge_sha: Option<String>,
    pull_request: Option<u64>,
    metric: Option<String>,
    samples_ms: Option<[u32; 20]>,
}

fn parse(bytes: &[u8], artifact: &Artifact, run: &Run, number: u64) -> Option<RetestResult> {
    let digest = format!("sha256:{:x}", Sha256::digest(bytes));
    if bytes.len() as u64 != artifact.size_in_bytes
        || artifact.size_in_bytes > MAX_ZIP
        || artifact.digest.as_ref() != Some(&digest)
    {
        return None;
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    if zip.len() != 1 {
        return None;
    }
    let mut file = zip.by_index(0).ok()?;
    if file.name_raw() != b"retest.json"
        || !file.is_file()
        || file.is_symlink()
        || file.size() > MAX_JSON
    {
        return None;
    }
    let mut json = Vec::new();
    (&mut file).take(MAX_JSON + 1).read_to_end(&mut json).ok()?;
    if json.len() as u64 != file.size() {
        return None;
    }
    let report: Report = serde_json::from_slice(&json).ok()?;
    if report.head_sha != run.head_sha
        || report.run_id != run.id.to_string()
        || report.run_attempt != run.run_attempt
    {
        return None;
    }
    if run.path == ".github/workflows/blocking-ci.yml" && artifact.name == "ash-workflow-retest" {
        let base = report.base_sha?;
        let merge = report.merge_sha?;
        let mut samples = report.samples_ms?;
        samples.sort_unstable();
        if report.version != 2
            || run.event != "pull_request"
            || report.pull_request != Some(number)
            || !run.pull_requests.iter().any(|p| {
                p.number == number
                    && p.base.as_ref().is_some_and(|c| c.sha == base)
                    && p.head.as_ref().is_some_and(|c| c.sha == run.head_sha)
            })
            || report.metric.as_deref() != Some("workflow/list")
            || samples[0] == 0
            || samples[18] != report.p95_ms
            || [&base, &merge]
                .iter()
                .any(|s| s.len() != 40 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
            || base == merge
            || merge == run.head_sha
            || base == run.head_sha
        {
            return None;
        }
        return Some(RetestResult::Integrated {
            run_passed: match (run.status.as_str(), run.conclusion.as_deref()) {
                ("completed", Some("success")) => Some(true),
                ("completed", Some("failure")) => Some(false),
                _ => None,
            },
            p95_ms: report.p95_ms,
            digest,
            base_sha: base,
            merge_sha: merge,
        });
    }
    if report.version != 1
        || report.base_sha.is_some()
        || report.merge_sha.is_some()
        || report.pull_request.is_some()
        || report.metric.is_some()
        || report.samples_ms.is_some()
    {
        return None;
    }
    Some(RetestResult::Measured {
        p95_ms: report.p95_ms,
        digest,
    })
}

impl GitHub {
    pub(crate) async fn commit_descends_from(
        &self,
        repo: &Repository,
        base: &str,
        head: &str,
    ) -> Result<bool> {
        use crate::pull_requests::validate_commit;
        validate_commit(base)?;
        validate_commit(head)?;
        let path = endpoint(repo, &format!("compare/{base}...{head}?per_page=1"));
        let result: serde_json::Value = self.api(repo, HttpMethod::Get, &path, None).await?;
        if result.pointer("/base_commit/sha").and_then(|v| v.as_str()) != Some(base) {
            return Err(Error::InvalidResponse("Unexpected comparison base".into()));
        }
        match result["status"].as_str() {
            Some("ahead")
                if result
                    .pointer("/merge_base_commit/sha")
                    .and_then(|v| v.as_str())
                    == Some(base) =>
            {
                Ok(true)
            }
            Some("behind" | "diverged" | "identical") => Ok(false),
            _ => Err(Error::InvalidResponse(
                "Incomplete commit comparison".into(),
            )),
        }
    }

    async fn latest_run(
        &self,
        repo: &Repository,
        number: u64,
        sha: &str,
        branch: &str,
        workflow: &str,
        pr_only: bool,
    ) -> Result<Option<Run>> {
        let path = format!("actions/workflows/{workflow}/runs?head_sha={sha}&per_page=100");
        let page: Runs = self
            .api(repo, HttpMethod::Get, &endpoint(repo, &path), None)
            .await?;
        if page.total_count != page.workflow_runs.len() {
            return Err(Error::InvalidResponse("Incomplete Actions runs".into()));
        }
        let name = format!("{}/{}", repo.owner, repo.name);
        Ok(page
            .workflow_runs
            .into_iter()
            .filter(|r| {
                r.head_sha == sha
                    && r.head_branch.as_deref() == Some(branch)
                    && r.path == format!(".github/workflows/{workflow}")
                    && r.head_repository
                        .as_ref()
                        .is_some_and(|h| h.full_name.eq_ignore_ascii_case(&name))
                    && ((!pr_only && r.event == "push")
                        || (r.event == "pull_request"
                            && r.pull_requests.iter().any(|pr| pr.number == number)))
            })
            .max_by_key(|r| r.id))
    }

    pub(crate) async fn actions_retest(
        &self,
        repo: &Repository,
        number: u64,
        sha: &str,
        branch: &str,
        workflow: &str,
        name: &str,
    ) -> Result<Option<ActionsRetest>> {
        if number == 0
            || sha.len() != 40
            || !sha.bytes().all(|b| b.is_ascii_hexdigit())
            || workflow.len() > 128
            || !(workflow.ends_with(".yml") || workflow.ends_with(".yaml"))
            || !workflow
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            || name.trim().is_empty()
            || name.len() > 128
            || branch.is_empty()
        {
            return Err(Error::InvalidInput(
                "Invalid Actions report selector".into(),
            ));
        }
        let pr_only = workflow == "blocking-ci.yml" && name == "ash-workflow-retest";
        let Some(run) = self
            .latest_run(repo, number, sha, branch, workflow, pr_only)
            .await?
        else {
            return Ok(None);
        };
        let mut reading = ActionsRetest {
            run_id: run.id,
            attempt: run.run_attempt,
            artifact_id: None,
            result: RetestResult::Pending,
        };
        if run.status == "completed" && run.conclusion.as_deref() == Some("failure") {
            reading.result = RetestResult::Failed;
        }
        // The desktop measurement and the aggregate CI decision are separate.
        // A generic v1 artifact has no field carrying the aggregate verdict.
        if !pr_only && (run.status != "completed" || run.conclusion.as_deref() != Some("success")) {
            return Ok(Some(reading));
        }
        let path = format!("actions/runs/{}/artifacts?per_page=100", run.id);
        let page: Artifacts = self
            .api(repo, HttpMethod::Get, &endpoint(repo, &path), None)
            .await?;
        if page.total_count != page.artifacts.len() {
            return Err(Error::InvalidResponse(
                "Incomplete Actions artifacts".into(),
            ));
        }
        let mut matching = page.artifacts.iter().filter(|item| item.name == name);
        let Some(item) = matching.next() else {
            return Ok(Some(reading));
        };
        reading.result = RetestResult::Invalid;
        if matching.next().is_some()
            || item.expired
            || !(1..=MAX_ZIP).contains(&item.size_in_bytes)
            || item.digest.is_none()
            || item
                .workflow_run
                .as_ref()
                .is_none_or(|r| r.id != run.id || r.head_sha != sha)
        {
            return Ok(Some(reading));
        }
        reading.artifact_id = Some(item.id);
        let path = format!("actions/artifacts/{}/zip", item.id);
        let bytes = self.artifact_bytes(repo, &endpoint(repo, &path)).await?;
        reading.result = parse(&bytes, item, &run, number).unwrap_or(RetestResult::Invalid);
        if self
            .latest_run(repo, number, sha, branch, workflow, pr_only)
            .await?
            .as_ref()
            != Some(&run)
        {
            return Ok(None);
        }
        Ok(Some(reading))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{FakeHttp, github, repository};
    use ash_http_client::{HttpHeader, HttpResponse};
    use serde_json::json;
    use std::io::Write;
    use std::sync::Arc;

    fn archive(name: &str, report: &str) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(report.as_bytes()).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[tokio::test(flavor = "current_thread")]
    async fn compare_requires_the_expected_merge_base_and_complete_history() {
        let base = "a".repeat(40);
        let head = "b".repeat(40);
        let http = Arc::new(FakeHttp::default());
        let client = github(http.clone()).await;
        for (status, ancestor, expected) in [
            ("ahead", &base, Some(true)),
            ("diverged", &head, Some(false)),
            ("behind", &head, Some(false)),
            ("ahead", &head, None),
            ("unknown", &base, None),
        ] {
            http.push(200,json!({"status":status,"base_commit":{"sha":base},"merge_base_commit":{"sha":ancestor}}));
            assert_eq!(
                client
                    .commit_descends_from(&repository(), &base, &head)
                    .await
                    .ok(),
                expected
            );
        }
        assert!(
            client
                .commit_descends_from(&repository(), "main", &head)
                .await
                .is_err()
        );
        let requests = http.requests.lock().unwrap();
        assert_eq!(requests.len(), 5);
        assert!(
            requests[0]
                .url()
                .ends_with(&format!("/compare/{base}...{head}?per_page=1"))
        );
    }

    #[test]
    fn ash_retest_requires_the_tested_pr_pair_and_recomputes_the_percentile() {
        let head = "a".repeat(40);
        let base = "b".repeat(40);
        let mut run: Run = serde_json::from_value(json!({
            "id":17,"run_attempt":2,"path":".github/workflows/blocking-ci.yml",
            "head_sha":head,"head_branch":"topic","event":"pull_request","status":"completed",
            "conclusion":"success","head_repository":{"full_name":"team/repo"},
            "pull_requests":[{"number":7,"head":{"sha":head},"base":{"sha":base}}]
        }))
        .unwrap();
        let data = json!({"version":2,"metric":"workflow/list","headSha":head,"baseSha":base,
            "mergeSha":"c".repeat(40),"runId":"17","runAttempt":2,"pullRequest":7,
            "p95Ms":19,"samplesMs":(1..=20).rev().collect::<Vec<_>>()});
        let parse_run = |run: &Run, d: serde_json::Value| {
            let bytes = archive("retest.json", &d.to_string());
            let artifact = Artifact {
                id: 42,
                name: "ash-workflow-retest".into(),
                size_in_bytes: bytes.len() as u64,
                expired: false,
                digest: Some(format!("sha256:{:x}", Sha256::digest(&bytes))),
                workflow_run: None,
            };
            parse(&bytes, &artifact, run, 7)
        };
        for (status, conclusion, expected) in [
            ("in_progress", None, None),
            ("completed", Some("failure"), Some(false)),
            ("completed", Some("cancelled"), None),
        ] {
            run.status = status.into();
            run.conclusion = conclusion.map(str::to_owned);
            assert!(
                matches!(parse_run(&run, data.clone()), Some(RetestResult::Integrated { run_passed, p95_ms: 19, .. }) if run_passed == expected)
            );
        }
        run.conclusion = Some("success".into());
        let read = |data| parse_run(&run, data);
        assert!(matches!(
            read(data.clone()),
            Some(RetestResult::Integrated {
                run_passed: Some(true),
                p95_ms: 19,
                ..
            })
        ));
        for (key, value) in [
            ("version", json!(1)),
            ("metric", json!("other")),
            ("headSha", json!(base)),
            ("baseSha", json!("d".repeat(40))),
            ("mergeSha", json!(head)),
            ("pullRequest", json!(8)),
            ("p95Ms", json!(18)),
            ("samplesMs", json!(vec![19; 19])),
            ("samplesMs", json!(vec![0; 20])),
        ] {
            let mut bad = data.clone();
            bad[key] = value;
            assert!(read(bad).is_none(), "{key}");
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn actions_artifact_pins_run_attempt_and_digest_without_forwarding_credentials() {
        let sha = "a".repeat(40);
        let report = json!({"version":1,"headSha":sha,"runId":"17","runAttempt":2,"p95Ms":1321});
        for case in [
            "ok",
            "digest",
            "attempt",
            "path",
            "rerun",
            "duplicate",
            "expired",
            "oversize",
            "fork",
            "unsafe_redirect",
        ] {
            let http = Arc::new(FakeHttp::default());
            let run = json!({"id":17,"run_attempt":2,"path":".github/workflows/perf.yml","head_sha":sha,"head_branch":"topic","event":"push","status":"completed","conclusion":"success","head_repository":{"full_name":if case=="fork"{"other/repo"}else{"team/repo"}}});
            http.push(200, json!({"total_count":1,"workflow_runs":[run]}));
            let mut data = report.clone();
            if case == "attempt" {
                data["runAttempt"] = json!(1);
            }
            let bytes = archive(
                if case == "path" {
                    "../retest.json"
                } else {
                    "retest.json"
                },
                &data.to_string(),
            );
            let digest = format!("sha256:{:x}", Sha256::digest(&bytes));
            let item = json!({"id":23,"name":"startup","expired":case=="expired","size_in_bytes":if case=="oversize"{MAX_ZIP+1}else{bytes.len() as u64},
              "digest":if case=="digest"{"invalid"}else{&digest},"workflow_run":{"id":17,"head_sha":sha}});
            let items = if case == "duplicate" {
                vec![item.clone(), item]
            } else {
                vec![item]
            };
            http.push(200, json!({"total_count":items.len(),"artifacts":items}));
            let url = if case == "unsafe_redirect" {
                "https://example.com/artifact"
            } else {
                "https://results.blob.core.windows.net/item?sig=private"
            };
            {
                let mut q = http.responses.lock().unwrap();
                q.push_back(Ok(HttpResponse::new(
                    302,
                    vec![HttpHeader::new("Location", url)],
                    vec![],
                )));
                q.push_back(Ok(HttpResponse::new(200, vec![], bytes)));
            }
            let mut latest = run;
            if case == "rerun" {
                latest["run_attempt"] = json!(3);
            }
            http.push(200, json!({"total_count":1,"workflow_runs":[latest]}));
            let result = github(http.clone())
                .await
                .actions_retest(&repository(), 7, &sha, "topic", "perf.yml", "startup")
                .await;
            let requests = http.requests.lock().unwrap();
            match case {
                "unsafe_redirect" => {
                    assert!(result.is_err());
                    assert_eq!(requests.len(), 3);
                }
                "rerun" | "fork" => assert_eq!(result.unwrap(), None),
                "ok" => {
                    assert_eq!(
                        result.unwrap().unwrap().result,
                        RetestResult::Measured {
                            p95_ms: 1321,
                            digest
                        }
                    );
                    assert!(requests[3].rejects_redirects());
                    assert!(
                        !requests[3]
                            .headers()
                            .iter()
                            .any(|h| h.name().eq_ignore_ascii_case("authorization"))
                    );
                }
                _ => assert_eq!(
                    result.unwrap().unwrap().result,
                    RetestResult::Invalid,
                    "{case}"
                ),
            }
        }
    }
}
