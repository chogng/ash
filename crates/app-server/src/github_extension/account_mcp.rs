use super::ID;
use super::SERVER_ID;
use crate::github_authentication;
use crate::github_authentication::GitHubAccountRevision;
use crate::github_authentication::GitHubAuthenticationProvider;
use ash_config::McpServerId;
use ash_connectors::AccountServer;
use ash_core_plugins::EditorExtensionPolicy;
use ash_mcp_extension::BuiltInToolOwner;
use ash_mcp_extension::RuntimeInvocationFence;
use ash_mcp_extension::RuntimeInvocationLease;
use ash_mcp_extension::StandaloneMcpServer;
use github::GitHubAuthorization;
use github::GitHubCredentialProvider;
use std::path::PathBuf;
use std::sync::Arc;

// Pin the additional surface explicitly. Issue mutations, PR creation, checks and
// other native operations keep their account selection and existing decisions.
const TOOLS: &str = concat!(
    "--tools=get_me,search_repositories,search_code,search_commits,search_users,search_orgs,",
    "get_file_contents,get_repository_tree,get_commit,list_branches,list_commits,list_tags,",
    "get_tag,list_releases,get_latest_release,get_release_by_tag,list_repository_collaborators,",
    "get_teams,get_team_members,create_branch,create_repository,fork_repository,",
    "create_or_update_file,push_files,delete_file,actions_get,actions_list,actions_run_trigger,",
    "get_job_logs,search_pull_requests,update_pull_request,merge_pull_request,",
    "pull_request_review_write,add_comment_to_pending_review,add_reply_to_pull_request_comment,",
    "list_issue_types,list_issue_fields,list_discussions,list_discussion_categories,",
    "get_discussion,get_discussion_comments,discussion_comment_write,list_notifications,",
    "get_notification_details,dismiss_notification,manage_notification_subscription,",
    "manage_repository_notification_subscription,mark_all_notifications_read"
);

#[derive(Clone)]
pub(crate) struct GitHubAccountMcp {
    program: PathBuf,
    credentials: Arc<dyn GitHubCredentialProvider>,
    revision: Arc<GitHubAccountRevision>,
    policy: Arc<EditorExtensionPolicy>,
}

impl GitHubAccountMcp {
    pub(crate) fn for_product(
        provider: &Arc<GitHubAuthenticationProvider>,
        policy: Arc<EditorExtensionPolicy>,
    ) -> Option<Self> {
        // Never look up an account-bearing program on PATH or in a plugin package.
        let program = ash_install_context::InstallContext::current()
            .package_layout()?
            .binary_directory()
            .join(format!("github-mcp-server{}", std::env::consts::EXE_SUFFIX));
        Some(Self {
            program,
            credentials: provider.clone(),
            revision: provider.account_revision(),
            policy,
        })
    }

    fn enabled(&self, revision: u64) -> bool {
        revision != 0
            && self.revision() == revision
            && self.policy.is_extension_enabled(ID)
            && self
                .policy
                .is_extension_enabled(github_authentication::EXTENSION_ID)
    }
}

#[async_trait::async_trait]
impl AccountServer for GitHubAccountMcp {
    type Server = StandaloneMcpServer;

    fn app_id(&self) -> &'static str {
        ID
    }

    fn revision(&self) -> u64 {
        self.revision.current()
    }

    async fn materialize(&self, revision: u64) -> Option<StandaloneMcpServer> {
        if !self.enabled(revision) || !self.program.symlink_metadata().ok()?.is_file() {
            return None;
        }
        let grant = self.credentials.authorization().await.ok()?;
        if grant.host != "github.com" {
            return None;
        }
        let token = self.credentials.token(&grant).await.ok()?;
        if !self.enabled(revision) {
            return None;
        }
        StandaloneMcpServer::account_stdio(
            McpServerId::new(SERVER_ID).ok()?,
            "GitHub",
            &self.program,
            &["stdio", TOOLS],
            ("GITHUB_PERSONAL_ACCESS_TOKEN", token),
            Arc::new(AccountFence {
                source: self.clone(),
                grant,
                revision,
            }),
        )
        .ok()
    }
}

struct AccountFence {
    source: GitHubAccountMcp,
    grant: GitHubAuthorization,
    revision: u64,
}

struct AccountLease;
impl RuntimeInvocationLease for AccountLease {}

#[async_trait::async_trait]
impl RuntimeInvocationFence for AccountFence {
    fn built_in_connector(&self) -> Option<BuiltInToolOwner<'_>> {
        Some(BuiltInToolOwner {
            extension_id: ID,
            policy: &self.source.policy,
            revision: include_str!("../../../../third_party/github-mcp-server/runtime-lock.json"),
        })
    }

    fn authorizes(&self) -> bool {
        self.source.enabled(self.revision)
    }

    async fn acquire(&self) -> Option<Box<dyn RuntimeInvocationLease>> {
        if !self.authorizes() {
            return None;
        }
        // Refresh can rotate a grant without an explicit account switch. Retire
        // this process before dispatch and let the watcher discover the new grant.
        if self.source.credentials.authorization().await.as_ref().ok() != Some(&self.grant) {
            self.source.revision.invalidate(self.revision);
            return None;
        }
        self.authorizes()
            .then(|| Box::new(AccountLease) as Box<dyn RuntimeInvocationLease>)
    }
}

#[cfg(test)]
#[path = "account_mcp_tests.rs"]
mod tests;
