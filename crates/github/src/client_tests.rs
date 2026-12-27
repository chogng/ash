use super::*;
use ash_async_utils::CancellationSource;
use ash_login::LoginError;
use ash_secrets::SecretValue;
struct Credentials;
#[async_trait::async_trait]
impl GitHubCredentialProvider for Credentials {
    async fn authorization(&self) -> std::result::Result<GitHubAuthorization, LoginError> {
        Ok(GitHubAuthorization {
            host: "github.com".into(),
            account_id: "42".into(),
            grant_id: "grant".into(),
        })
    }
    async fn token(&self, _: &GitHubAuthorization) -> std::result::Result<SecretValue, LoginError> {
        Ok(SecretValue::new(b"token".to_vec()))
    }
}
struct WrongReply;
#[async_trait::async_trait]
impl GitHubProvider for WrongReply {
    async fn call(
        &self,
        _: Option<GitHubAuthorization>,
        _: GitHubRequest,
        _: &CancellationToken,
    ) -> Result<GitHubResponse> {
        Ok(GitHubResponse::ManagedSettings(ManagedSettingsSnapshot {
            settings: None,
            refresh: ManagedSettingsRefresh::Ready {
                last_attempt_at: 1,
                last_success_at: 2,
            },
        }))
    }
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_operation_replies_preserve_uncertainty_for_writes() {
    let client = GitHub::for_account(
        Arc::new(Credentials),
        Arc::new(WrongReply),
        CancellationSource::new().token(),
    )
    .await
    .unwrap();
    let repository = Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    assert!(matches!(
        client.comments(&repository, 7, 1).await,
        Err(Error::InvalidResponse(_))
    ));
    assert_eq!(
        client.create_comment(&repository, 7, "body").await,
        Err(Error::SubmissionUncertain)
    );
    assert!(matches!(
        client
            .check_details(&repository, 7, &"a".repeat(40), 9, 1)
            .await,
        Err(Error::InvalidResponse(_))
    ));
    assert!(matches!(
        client.check_log(&repository, 7, &"a".repeat(40), 9).await,
        Err(Error::InvalidResponse(_))
    ));
    assert_eq!(
        client.rerun_check(&repository, 7, &"a".repeat(40), 9).await,
        Err(Error::SubmissionUncertain)
    );
}

struct FollowUpProvider {
    calls: std::sync::atomic::AtomicUsize,
    moving: bool,
    pending: bool,
    repeated_page: bool,
}

#[async_trait::async_trait]
impl GitHubProvider for FollowUpProvider {
    async fn call(
        &self,
        authorization: Option<GitHubAuthorization>,
        request: GitHubRequest,
        _: &CancellationToken,
    ) -> Result<GitHubResponse> {
        assert_eq!(authorization.unwrap().account_id, "42");
        match request {
            GitHubRequest::PullRequest { .. } => {
                let count = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let sha = if self.moving && count > 0 { "b" } else { "a" }.repeat(40);
                Ok(GitHubResponse::PullRequest(serde_json::from_value(serde_json::json!({
                    "number":7,"node_id":"node","title":"PR","body":null,"html_url":"https://github.com/team/repo/pull/7",
                    "state":"open","draft":false,"merged_at":null,"mergeable":true,
                    "head":{"sha":sha,"ref":"topic","repo":null},
                    "base":{"sha":"base","ref":"main","repo":null}
                })).unwrap()))
            }
            GitHubRequest::Checks { page, .. } => Ok(GitHubResponse::Checks(CheckStatus {
                state: "failure".into(),
                statuses: vec![],
                checks: vec![CheckRun {
                    id: u64::from(page),
                    name: format!("check-{page}"),
                    status: if self.pending {
                        "in_progress"
                    } else {
                        "completed"
                    }
                    .into(),
                    conclusion: Some("failure".into()),
                    details_url: None,
                }],
                next_page: if self.repeated_page {
                    Some(1)
                } else if page == 1 {
                    Some(2)
                } else {
                    None
                },
            })),
            GitHubRequest::CheckDetails { .. } => Ok(GitHubResponse::CheckDetails(CheckDetails {
                title: "Build failed".into(),
                summary: "Compiler diagnostics".into(),
                text: "src/main.rs:3: missing value".into(),
                annotations: vec![],
                next_page: None,
                app_slug: None,
                actions_job: true,
            })),
            _ => panic!("unexpected follow-up operation"),
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn follow_up_requires_complete_settled_checks_at_one_head_and_an_exact_account() {
    for (moving, pending, repeated_page) in [
        (false, false, false),
        (true, false, false),
        (false, true, false),
        (false, false, true),
    ] {
        let client = GitHub::for_selected_account(
            Arc::new(Credentials),
            Arc::new(FollowUpProvider {
                calls: Default::default(),
                moving,
                pending,
                repeated_page,
            }),
            CancellationSource::new().token(),
            "42",
        )
        .await
        .unwrap();
        let repository =
            Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
        let result = client.pull_request_follow_up(&repository, 7).await;
        if repeated_page {
            assert!(matches!(result, Err(Error::InvalidResponse(_))));
        } else if moving || pending {
            assert_eq!(result.unwrap(), PullRequestFollowUp::Waiting);
        } else {
            let PullRequestFollowUp::Failed { head, context } = result.unwrap() else {
                panic!("missing failure");
            };
            assert_eq!(head, "a".repeat(40));
            let context: serde_json::Value = serde_json::from_str(&context).unwrap();
            assert!(
                context["diagnostics"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains("src/main.rs:3")
            );
            assert_eq!(
                context["failedChecks"],
                serde_json::json!(["check-1: ", "check-2: "])
            );
        }
    }
    assert!(
        GitHub::for_selected_account(
            Arc::new(Credentials),
            Arc::new(WrongReply),
            CancellationSource::new().token(),
            "other-account"
        )
        .await
        .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_merge_checks_review_decisions_conflicts_and_the_captured_base() {
    struct ReviewProvider {
        conflicted: bool,
        approved: bool,
    }
    #[async_trait::async_trait]
    impl GitHubProvider for ReviewProvider {
        async fn call(
            &self,
            _: Option<GitHubAuthorization>,
            request: GitHubRequest,
            _: &CancellationToken,
        ) -> Result<GitHubResponse> {
            use serde_json::json;
            Ok(match request {
                GitHubRequest::PullRequest { .. } => GitHubResponse::PullRequest(serde_json::from_value(json!({
                    "number":7,"node_id":"node","title":"PR","html_url":"https://github.com/team/repo/pull/7","state":"open",
                    "draft":false,"mergeable":!self.conflicted,"mergeable_state":if self.conflicted {"dirty"} else {"clean"},
                    "head":{"sha":"a".repeat(40),"ref":"topic","repo":{"full_name":"team/repo"}},
                    "base":{"sha":"b".repeat(40),"ref":"main","repo":{"full_name":"team/repo"}}
                })).unwrap()),
                GitHubRequest::PullRequestChecks { .. } => GitHubResponse::PullRequestChecks(PullRequestChecks {
                    status:PullRequestChecksStatus::Success, base_sha: None, latest_check_at_unix_ms:None,unreported_required_checks:vec![],
                }),
                GitHubRequest::ReviewThreads { .. } => GitHubResponse::ReviewThreads(ReviewThreadPage {
                    nodes:vec![],page_info:PageInfo{has_next_page:false,end_cursor:None},
                }),
                GitHubRequest::PullRequestReviews { page, .. } => {
                    let state=if page == 1 {"CHANGES_REQUESTED"} else {"APPROVED"};
                    GitHubResponse::PullRequestReviews(Page { items:vec![serde_json::from_value(json!({
                        "id":page,"user":{"login":"reviewer"},"state":state,"body":"cover error recovery","html_url":"https://github.com/team/repo/pull/7#review","commit_id":"a".repeat(40)
                    })).unwrap()],next_page:(self.approved && page==1).then_some(2) })
                }
                GitHubRequest::MergeOptions { .. } => GitHubResponse::MergeOptions(MergeOptions {allow_squash_merge:false,allow_merge_commit:false,allow_rebase_merge:true,allow_auto_merge:false}),
                _ => panic!("Unexpected observation request"),
            })
        }
    }
    let repo = Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    for (conflicted, approved) in [(false, false), (true, true), (false, true)] {
        let client = GitHub::for_account(
            Arc::new(Credentials),
            Arc::new(ReviewProvider {
                conflicted,
                approved,
            }),
            CancellationSource::new().token(),
        )
        .await
        .unwrap();
        assert_eq!(
            client
                .agent_merge_follow_up(&repo, 7, "team/repo", "topic", "release")
                .await
                .unwrap(),
            PullRequestFollowUp::Closed
        );
        let feedback = client.pull_request_feedback(&repo, 7).await.unwrap();
        if approved {
            assert_eq!(feedback, PullRequestFollowUp::Waiting);
        } else {
            assert!(matches!(feedback, PullRequestFollowUp::Failed { .. }));
        }
        let outcome = client
            .agent_merge_follow_up(&repo, 7, "team/repo", "topic", "main")
            .await
            .unwrap();
        if approved && !conflicted {
            assert_eq!(
                outcome,
                PullRequestFollowUp::MergeReady {
                    head: "a".repeat(40),
                    method: MergeMethod::Rebase
                }
            );
        } else {
            let PullRequestFollowUp::Failed { context, .. } = outcome else {
                panic!("{outcome:?}")
            };
            let context: serde_json::Value = serde_json::from_str(&context).unwrap();
            assert_eq!(context["mergeConflicts"], conflicted);
            assert_eq!(
                context["changesRequested"].as_array().unwrap().is_empty(),
                approved
            );
        }
    }
}

#[tokio::test(flavor = "current_thread")]
async fn reviewed_merge_selects_the_provider_once_and_never_retries_a_possible_write() {
    struct Provider {
        reviewed: bool,
        preflight: bool,
        calls: std::sync::atomic::AtomicUsize,
    }
    #[async_trait::async_trait]
    impl GitHubProvider for Provider {
        async fn supports_reviewed_actions(&self) -> Result<bool> {
            Ok(self.reviewed)
        }
        async fn call(
            &self,
            grant: Option<GitHubAuthorization>,
            request: GitHubRequest,
            _: &CancellationToken,
        ) -> Result<GitHubResponse> {
            assert_eq!(grant.unwrap().grant_id, "grant");
            assert!(request.is_write());
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self.reviewed {
                assert!(matches!(request, GitHubRequest::ApplyPullRequest { .. }));
                if self.preflight {
                    return Ok(GitHubResponse::PreflightFailed(Error::TimedOut));
                }
            } else {
                assert!(matches!(request, GitHubRequest::MergePullRequest { .. }));
            }
            Err(Error::TimedOut)
        }
    }
    let repo = Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    for (reviewed, preflight, expected) in [
        (false, false, Error::SubmissionUncertain),
        (true, false, Error::SubmissionUncertain),
        (true, true, Error::TimedOut),
    ] {
        let provider = Arc::new(Provider {
            reviewed,
            preflight,
            calls: Default::default(),
        });
        let client = GitHub::for_account(
            Arc::new(Credentials),
            provider.clone(),
            CancellationSource::new().token(),
        )
        .await
        .unwrap();
        assert_eq!(
            client
                .merge_reviewed_pull_request(&repo, 7, &"a".repeat(40), MergeMethod::Squash, None)
                .await
                .unwrap_err(),
            expected
        );
        assert_eq!(provider.calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}
