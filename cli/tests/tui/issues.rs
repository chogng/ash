use crate::issue_server::IssueServer;
use crate::scenario_http::HttpResponse;
use crate::scenario_http::ScenarioServer;
use crate::tui_process::Fixture;
use std::fs;
use std::process::Command;

fn prepare_repository(fixture: &Fixture) {
    fixture.install_issue_provider();
    for args in [
        vec!["init", "--quiet", "--initial-branch=main"],
        vec!["config", "user.name", "Issue Test"],
        vec!["config", "user.email", "issue@example.invalid"],
        vec!["config", "commit.gpgsign", "false"],
        vec!["config", "core.hooksPath", "/dev/null"],
        vec![
            "remote",
            "add",
            "origin",
            "https://github.com/team/repo.git",
        ],
    ] {
        assert!(
            Command::new("git")
                .args(args)
                .current_dir(fixture.workspace())
                .status()
                .unwrap()
                .success()
        );
    }
    fs::write(fixture.workspace().join("tracked.txt"), "base\n").unwrap();
    assert!(
        Command::new("git")
            .args(["add", "tracked.txt"])
            .current_dir(fixture.workspace())
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("git")
            .args(["commit", "--quiet", "-m", "base"])
            .current_dir(fixture.workspace())
            .status()
            .unwrap()
            .success()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_tui_issue_browser_searches_refreshes_and_restores_cached_results() {
    let fixture = Fixture::new();
    let server = ScenarioServer::start([]);
    fixture.write_config(&server.base_url());
    prepare_repository(&fixture);
    let issue_server = IssueServer::start(&fixture).await;
    let mut process = issue_server.connect(&fixture);
    process.wait_for_screen("Ash Code v");
    process.submit("/issue");
    process.wait_for_screen("Repair first issue");
    process.space();
    process.wait_for_screen("1 selected");
    process.tab();
    process.wait_for_screen("Previously resolved issue");
    assert!(process.screen().contains("1 selected"));
    process.back_tab();
    process.wait_for_screen("Repair first issue");
    process.down();
    process.wait_for_screen("Type keywords/#number");
    process.type_text("#5001");
    process.enter();
    process.wait_for_screen("Repair issue outside loaded pages");
    let bin = fixture
        .find_file("issues.json")
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    fs::write(bin.join("issue-offline"), "offline").unwrap();
    process.type_text("r");
    process.wait_for_screen("GitHubUnavailable");
    assert!(
        process
            .screen()
            .contains("Repair issue outside loaded pages")
    );
    fs::remove_file(bin.join("issue-offline")).unwrap();
    let mut rows: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(bin.join("issues.json")).unwrap()).unwrap();
    rows[0]["title"] = "Recovered first issue".into();
    fs::write(bin.join("issues.json"), serde_json::to_vec(&rows).unwrap()).unwrap();
    process.type_text("/");
    process.send(b"\x15");
    process.enter();
    process.wait_for_screen("Recovered first issue");
    process.escape();
    process.quit();
    fs::write(bin.join("issue-offline"), "offline").unwrap();
    let mut reopened = issue_server.connect(&fixture);
    reopened.wait_for_screen("Ash Code v");
    reopened.submit("/issue");
    reopened.wait_for_screen("Recovered first issue");
    assert!(reopened.screen().contains("Cached"));
    reopened.escape();
    reopened.quit();
    assert!(server.request_bodies().is_empty());
    issue_server.shutdown().await;
}

#[tokio::test]
async fn actual_tui_issue_start_uses_the_selected_github_provider_without_a_marketplace_plugin() {
    let fixture = Fixture::new();
    let server = ScenarioServer::start([
        HttpResponse::tool_call(
            "find-issue",
            "tool_search",
            serde_json::json!({
                "query": "^github_issue_read$", "strategy": "regex", "limit": 1,
            }),
        ),
        HttpResponse::tool_call(
            "read-issue",
            "github_issue_read",
            serde_json::json!({
                "owner":"team", "repository":"repo", "number":3, "account_id":null,
            }),
        ),
        HttpResponse::streaming(["Received both selected issues."], None),
    ]);
    fixture.write_config(&server.base_url());
    prepare_repository(&fixture);
    fs::write(fixture.workspace().join("tracked.txt"), "keep my changes\n").unwrap();
    let issue_server = IssueServer::start(&fixture).await;
    let mut process = issue_server.connect(&fixture);
    process.wait_for_screen("Ash Code v");
    assert!(issue_server.sessions().await.is_empty());
    process.submit("/issue");
    process.wait_for_screen("Repair first issue");
    process.space();
    process.down();
    process.space();
    process.wait_for_screen("2 selected");
    process.type_text("d");
    process.wait_for_stable_screen("> Allow once");
    process.enter();
    process.wait_for_screen("Received both selected issues.");
    assert_eq!(issue_server.sessions().await.len(), 1);
    let requests = server.request_bodies();
    assert_eq!(requests.len(), 3);
    let rendered = &requests[0];
    assert!(rendered.contains("Issue coordinator"));
    assert!(rendered.contains(
        r#"<skill-instructions source=\"builtin:skill-source:ash-release\" name=\"github-workflow\""#,
    ));
    assert!(rendered.contains("team/repo/issues/3"));
    assert!(rendered.contains("team/repo/issues/5"));
    assert!(requests[1].contains("github_issue_read"));
    assert!(requests[2].contains("First requirement"));
    assert!(
        requests
            .iter()
            .all(|body| !body.contains("fixture-only-token"))
    );
    assert_eq!(
        fs::read_to_string(fixture.workspace().join("tracked.txt")).unwrap(),
        "keep my changes\n"
    );

    process.quit();
    issue_server.shutdown().await;
}
