use super::*;
const HEAD_SHA: &str = "0123456789012345678901234567890123456789";
#[test]
fn details_are_projected_and_bounded_on_utf8_boundaries() {
    let arguments = serde_json::from_value(json!({"owner":"ash","repository":"app","account_id":"active-account","number":12,"head_sha":HEAD_SHA,"check_id":34,"page":1})).unwrap();
    assert!(
        matches!(request(Operation::CheckDetails,&arguments).unwrap(),GitHubRequest::CheckDetails{number:12, check_id:34, commit, page:1,..} if commit==HEAD_SHA)
    );
    let output = project(
        Operation::CheckDetails,
        &arguments,
        "active-account",
        GitHubResponse::CheckDetails(github::CheckDetails {
            title: "Build failure".into(),
            summary: "failed".into(),
            text: "\u{1f680}".repeat(CHECK_TEXT_BYTES),
            annotations: vec![],
            next_page: Some(2),
            app_slug: None,
            actions_job: true,
        }),
    )
    .unwrap();
    assert_eq!(output["next_page"], 2);
    assert_eq!(output["head_sha"], HEAD_SHA);
    assert!(output["text"].as_str().unwrap().len() <= CHECK_TEXT_BYTES);
}
#[test]
fn github_tool_signatures_dispatch_only_the_declared_provider_operations() {
    let fields = json!({
        "number": 12, "page": 1, "head_sha": HEAD_SHA, "check_id": 34,
        "state": "open", "query": null, "title": "Title", "body": "Body",
        "labels": ["bug"], "assignees": ["tester"], "head": "team:fix",
        "base": "main", "draft": true,
    });
    for operation in Operation::ALL {
        let (name, parameters) = operation.binding();
        let mut input =
            json!({"owner": "ash", "repository": "app", "account_id": "active-account"});
        for &parameter in parameters {
            input[parameter] = fields.get(parameter).unwrap().clone();
        }
        let dispatch = |input: &Value| {
            let arguments = serde_json::from_value(input.clone()).unwrap();
            let request = request(operation, &arguments).unwrap();
            assert_eq!(request.is_write(), operation.writes());
            let value = serde_json::to_value(request).unwrap();
            assert_eq!(
                value["params"]["repository"],
                json!({"host":"github.com","owner":"ash","name":"app"})
            );
            value["operation"].clone()
        };
        let expected = match name {
            "github_repository_read" => "repository",
            "github_issue_list" => "issues",
            "github_issue_read" => "issueMetadata",
            "github_issue_comments" => "comments",
            "github_issue_labels" => "issueLabels",
            "github_issue_assignees" => "issueAssignees",
            "github_issue_create" => "createIssue",
            "github_issue_update" => "updateIssue",
            "github_issue_comment" => "createComment",
            "github_pr_list" => "pullRequests",
            "github_pr_read" => "pullRequest",
            "github_pr_files" => "pullRequestFiles",
            "github_pr_reviews" => "pullRequestReviews",
            "github_pr_create" => "createPullRequest",
            "github_pr_checks" => "checks",
            "github_pr_check_details" => "checkDetails",
            _ => panic!("unexpected GitHub tool {name}"),
        };
        assert_eq!(dispatch(&input), expected, "{name}");
        if operation == Operation::Issues {
            input["query"] = json!("login");
            assert_eq!(dispatch(&input), "searchIssues");
        }
    }
}
