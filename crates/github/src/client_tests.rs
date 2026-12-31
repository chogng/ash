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
        (
            false,
            false,
            Error::Unavailable("GitHub provider does not support reviewed writes".into()),
        ),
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
        assert_eq!(
            provider.calls.load(std::sync::atomic::Ordering::SeqCst),
            usize::from(reviewed)
        );
    }
}
