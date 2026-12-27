use super::*;
use ash_core_plugins::EditorExtensionPolicyAction;
use ash_login::LoginError;
use ash_secrets::SecretValue;
use std::sync::Mutex;

struct Account(Mutex<GitHubAuthorization>);

#[async_trait::async_trait]
impl GitHubCredentialProvider for Account {
    async fn authorization(&self) -> Result<GitHubAuthorization, LoginError> {
        Ok(self.0.lock().unwrap().clone())
    }

    async fn token(&self, grant: &GitHubAuthorization) -> Result<SecretValue, LoginError> {
        assert_eq!(grant.host, "github.com");
        assert_eq!(grant, &*self.0.lock().unwrap());
        Ok(SecretValue::new(b"fixture-account".to_vec()))
    }
}

fn fixture(dir: &std::path::Path) -> (GitHubAccountMcp, Arc<Account>) {
    let account = Arc::new(Account(Mutex::new(GitHubAuthorization {
        host: "github.com".into(),
        account_id: "primary".into(),
        grant_id: "first".into(),
    })));
    let source = GitHubAccountMcp {
        program: dir.join("github-mcp-server"),
        credentials: account.clone(),
        revision: Arc::default(),
        policy: Arc::new(EditorExtensionPolicy::open(dir.join("policy.json")).unwrap()),
    };
    (source, account)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_mcp_only_uses_a_current_github_com_grant() {
    let dir = tempfile::tempdir().unwrap();
    let (source, account) = fixture(dir.path());
    assert!(source.materialize(0).await.is_none());
    source.revision.invalidate(0);
    assert!(source.materialize(1).await.is_none());
    std::fs::write(&source.program, b"fixture").unwrap();
    account.0.lock().unwrap().host = "enterprise.example".into();
    assert!(source.materialize(1).await.is_none());
    account.0.lock().unwrap().host = "github.com".into();
    let fence = AccountFence {
        source: source.clone(),
        grant: account.authorization().await.unwrap(),
        revision: 1,
    };
    assert!(fence.acquire().await.is_some());
    account.0.lock().unwrap().grant_id = "rotated".into();
    assert!(fence.acquire().await.is_none());
    assert!(!fence.authorizes());
    assert_eq!(source.revision(), 2);
    assert!(source.materialize(1).await.is_none());
    assert!(source.materialize(2).await.is_some());
    source
        .policy
        .set_built_in_enablement(
            ID,
            EditorExtensionPolicyAction::Disable,
            source.policy.generation(),
        )
        .unwrap();
    assert!(source.materialize(2).await.is_none());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_mcp_shares_the_native_tool_set_and_retires_on_logout() {
    use ash_core::ToolService;
    use ash_core_plugins::BuiltInToolPermission;
    use ash_extension_api::ExtensionRegistryBuilder;
    use ash_mcp_extension::McpAuthentication;
    use ash_mcp_extension::McpOAuthService;
    use ash_mcp_extension::PluginConnectorMcpRuntimeProvider;
    use ash_mcp_extension::compose_mcp_tools_with_connectors_and_runtime_intents_and_updates;
    use ash_secrets::MemorySecretStore;
    use std::os::unix::fs::PermissionsExt;

    struct Native;
    #[async_trait::async_trait]
    impl github::GitHubProvider for Native {
        async fn call(
            &self,
            _: Option<GitHubAuthorization>,
            _: github::GitHubRequest,
            _: &ash_async_utils::CancellationToken,
        ) -> github::Result<github::GitHubResponse> {
            panic!("tool discovery must not issue GitHub API calls")
        }
    }

    let dir = tempfile::tempdir().unwrap();
    let (source, account) = fixture(dir.path());
    std::fs::write(&source.program, r#"#!/usr/bin/env python3
import json, os, sys
assert os.environ["GITHUB_PERSONAL_ACCESS_TOKEN"] == "fixture-account"
assert "HOME" not in os.environ and "GITHUB_HOST" not in os.environ
assert sys.argv[1] == "stdio" and sys.argv[2].startswith("--tools=")
names = sys.argv[2][8:].split(",")
assert "search_code" in names and "issue_write" not in names and "create_pull_request" not in names
for line in sys.stdin:
    request = json.loads(line)
    if "id" not in request:
        continue
    if request["method"] == "initialize":
        result = {"protocolVersion":request["params"]["protocolVersion"], "capabilities":{"tools":{}}, "serverInfo":{"name":"github", "version":"test"}}
    elif request["method"] == "tools/list":
        result = {"tools":[{"name":name, "description":name, "inputSchema":{"type":"object","properties":{}}} for name in names]}
    else:
        raise AssertionError(request["method"])
    print(json.dumps({"jsonrpc":"2.0","id":request["id"],"result":result}), flush=True)
"#).unwrap();
    std::fs::set_permissions(&source.program, std::fs::Permissions::from_mode(0o700)).unwrap();
    source.revision.invalidate(0);
    if let Some(program) = std::env::var_os("ASH_TEST_GITHUB_MCP_BINARY") {
        std::fs::copy(program, &source.program).unwrap();
    }
    let registry = crate::ash_apps::register(Some(ash_connectors::SignIn::ProductAccount)).unwrap();
    let accounts = registry.accounts([
        Box::new(source.clone()) as Box<dyn AccountServer<Server = StandaloneMcpServer>>
    ]);
    let revisions = accounts.revisions();
    assert_eq!(revisions, [1]);
    let server = accounts.servers(&revisions).await.pop().unwrap();
    assert!(!format!("{:?}", server.definition()).contains("fixture-account"));
    let config = ash_config::ConfigStore::open(dir.path().join("config.sqlite3")).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let mcp = compose_mcp_tools_with_connectors_and_runtime_intents_and_updates(
        &config.read_snapshot().unwrap().values,
        1,
        &Default::default(),
        connectors::ConnectorAuthority::in_memory([]).unwrap(),
        McpAuthentication {
            secrets: secrets.clone(),
            oauth: Arc::new(McpOAuthService::new(secrets, [])),
            account_servers: vec![server],
        },
        Arc::new(
            PluginConnectorMcpRuntimeProvider::from_activation(
                &ash_core_plugins::PluginActivationSnapshot::empty(1).unwrap(),
            )
            .unwrap(),
        ),
        Default::default(),
    )
    .await
    .unwrap()
    .unwrap();
    let mcp = Arc::new(mcp);
    assert_eq!(mcp.plugin_tools.len(), 48);
    let tool = mcp
        .plugin_tools
        .get("mcp_ash_github_search_code")
        .expect("GitHub account MCP must expose search_code");
    assert_eq!(tool.binding.app_id, ID);
    assert!(tool.is_current());
    let mut builder = ExtensionRegistryBuilder::new();
    super::super::agent_tools::install(&mut builder, account, Arc::new(Native));
    let native =
        crate::extension_tools::compose_extension_tools(&builder.build(), Some(&source.policy))
            .unwrap()
            .unwrap();
    let combined = crate::tool_composition::compose_test_tools(vec![
        native,
        crate::tool_composition::ToolSource::from_mcp(mcp.clone()).unwrap(),
    ])
    .unwrap()
    .unwrap();
    let sets = combined.tools.tool_sets();
    let set = sets.iter().find(|set| set.id == "core.github").unwrap();
    assert_eq!(set.tools.len(), 64);
    assert!(set.tools.contains(&tool.definition.name));
    assert!(
        set.tools
            .iter()
            .any(|name| name.as_str() == "github_issue_read")
    );
    let app = registry.get(ID).unwrap();
    let connected = || {
        mcp.plugin_tools
            .values()
            .filter_map(ash_mcp_extension::PluginTool::connected_tool)
    };
    let tools = app.tools(&source.policy, connected()).unwrap();
    assert_eq!(tools.len(), set.tools.len());
    assert!(
        set.tools
            .iter()
            .all(|name| { tools.iter().any(|entry| entry.name == name.as_str()) })
    );
    let selection = tools
        .iter()
        .filter(|entry| {
            entry.name == "github_issue_read" || entry.name == tool.definition.name.as_str()
        })
        .map(|entry| (entry.name.clone(), entry.digest.clone()))
        .collect::<std::collections::BTreeMap<_, _>>();
    assert_eq!(selection.len(), 2);
    app.set_tool_permission(
        &source.policy,
        connected(),
        &selection,
        BuiltInToolPermission::Deny,
        source.policy.generation(),
    )
    .unwrap();
    assert_eq!(
        app.tools(&source.policy, connected())
            .unwrap()
            .iter()
            .filter(|entry| entry.permission == BuiltInToolPermission::Deny)
            .count(),
        2
    );
    assert_eq!(mcp.tools.definitions().len(), 47);
    source.revision.invalidate(1);
    assert!(!accounts.is_current(&revisions));
    assert!(accounts.servers(&revisions).await.is_empty());
    assert!(!tool.is_current());
    assert!(mcp.tools.definitions().is_empty());
    assert_eq!(app.tools(&source.policy, connected()).unwrap().len(), 16);
}
