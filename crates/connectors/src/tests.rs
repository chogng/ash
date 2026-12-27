use super::*;
use ash_protocol::ToolScope;
use std::sync::Arc;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;

const APPS: AppCatalog = AppCatalog(&[
    App {
        id: "ash.notes",
        packages: &["marketplace.notes@ash"],
        tool_set: "core.notes",
        native_tools: || Some(Vec::new()),
        owns_native: |_, _| false,
    },
    App {
        id: "ash.docs",
        packages: &["ash.docs@ash"],
        tool_set: "core.docs",
        native_tools: || None,
        owns_native: |_, _| false,
    },
]);

#[test]
fn permission_catalog_distinguishes_unavailable_from_empty() {
    let root = tempfile::tempdir().unwrap();
    let policy = EditorExtensionPolicy::open(root.path().join("policy.json")).unwrap();
    let registry = APPS
        .register::<()>([
            ("ash.notes", SignIn::ProductAccount),
            ("ash.docs", SignIn::ProductAccount),
        ])
        .unwrap();
    let tools = |id| registry.get(id).unwrap().tools(&policy, std::iter::empty());
    assert!(tools("ash.notes").unwrap().is_empty());
    assert!(tools("ash.docs").is_none());
}

#[test]
fn registration_is_unique_and_bound_to_the_host_route() {
    let registry = APPS
        .register([
            ("ash.notes", SignIn::ProductAccount),
            ("ash.docs", SignIn::RemoteMcp("docs")),
        ])
        .unwrap();
    assert_eq!(registry.remotes().copied().collect::<Vec<_>>(), ["docs"]);
    assert!(!registry.accepts_package("marketplace.notes@ash"));
    assert!(registry.accepts_package("marketplace.notes@other"));
    assert!(
        APPS.register([("unknown", SignIn::RemoteMcp("remote"))])
            .is_err()
    );
    assert!(
        APPS.register([
            ("ash.notes", SignIn::ProductAccount),
            ("ash.notes", SignIn::RemoteMcp("notes"))
        ])
        .is_err()
    );
    assert!(APPS.reserved_tool_set("core.docs"));
    assert!(APPS.reserved_tool_set("ash_apps.plugin.notes"));
    assert!(!APPS.reserved_tool_set("core.other"));
}

struct Account(&'static str, Arc<AtomicU64>);
#[async_trait::async_trait]
impl AccountServer for Account {
    type Server = u64;
    fn app_id(&self) -> &'static str {
        self.0
    }
    fn revision(&self) -> u64 {
        self.1.load(Ordering::Acquire)
    }
    async fn materialize(&self, revision: u64) -> Option<Self::Server> {
        assert_eq!(self.0, "ash.notes");
        Some(revision)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_selected_product_account_can_materialize_a_current_server() {
    let registry = APPS
        .register([
            ("ash.notes", SignIn::ProductAccount),
            ("ash.docs", SignIn::RemoteMcp("docs")),
        ])
        .unwrap();
    let revision = Arc::new(AtomicU64::new(1));
    let accounts =
        registry.accounts(["ash.docs", "ash.notes", "unknown"].map(|id| {
            Box::new(Account(id, revision.clone())) as Box<dyn AccountServer<Server = u64>>
        }));
    let initial = accounts.revisions();
    assert_eq!(initial, [1]);
    assert_eq!(accounts.servers(&initial).await, [1]);
    revision.store(2, Ordering::Release);
    assert!(!accounts.is_current(&initial));
    assert!(accounts.servers(&initial).await.is_empty());
    assert_eq!(accounts.servers(&accounts.revisions()).await, [2]);
}

#[test]
fn package_sets_use_the_full_source_qualified_identity() {
    let id = format!("marketplace.{}@ash", "a".repeat(120));
    let set = PackageSource::Marketplace.tool_set(&id);
    ToolScope {
        sets: vec![set.clone()],
        ..Default::default()
    }
    .validate()
    .unwrap();
    assert_eq!(set, PackageSource::Marketplace.tool_set(&id));
    assert_ne!(set, PackageSource::Plugin.tool_set(&id));
    assert_ne!(
        set,
        PackageSource::Marketplace.tool_set(&id.replace("@ash", "@other"))
    );
    assert_ne!(
        PackageSource::Marketplace.tool_set("docs@ash"),
        PackageSource::Marketplace.tool_set("docs_ash")
    );
}

#[test]
fn discovery_and_live_grants_share_ownership_and_definition_identity() {
    use ash_core_plugins::BuiltInToolPermission;
    use std::collections::BTreeMap;

    let root = tempfile::tempdir().unwrap();
    let policy = Arc::new(EditorExtensionPolicy::open(root.path().join("policy.json")).unwrap());
    let apps = APPS
        .register([
            ("ash.notes", SignIn::ProductAccount),
            ("ash.docs", SignIn::RemoteMcp("docs")),
        ])
        .unwrap();
    let notes = apps.get("ash.notes").unwrap();
    let docs = apps.get("ash.docs").unwrap();
    let definition = ash_protocol::ToolDefinition {
        name: ash_protocol::ToolName::new("read_page").unwrap(),
        description: "Read a page".into(),
        parameters: serde_json::json!({"type": "object"}),
        strict: false,
    };
    let binding = ToolPermissionBinding::new(notes.id(), "a".repeat(64), policy.clone());
    let connected = || ConnectedTool {
        app_id: &binding.app_id,
        definition: &definition,
        digest: &binding.digest,
        read_only: true,
        title: "Read page",
    };
    let name = definition.name.as_str();
    let decision = || {
        notes
            .tools(&policy, std::iter::once(connected()))
            .unwrap()
            .remove(0)
            .permission
    };
    let apply = |requested: &BTreeMap<String, String>, permission| {
        notes.set_tool_permission(
            &policy,
            std::iter::once(connected()),
            requested,
            permission,
            policy.generation(),
        )
    };
    let mut batch = BTreeMap::from([(name.to_owned(), binding.digest.clone())]);
    batch.insert("other_tool".to_owned(), "c".repeat(64));
    assert!(matches!(
        apply(&batch, BuiltInToolPermission::Allow),
        Err(ash_core_plugins::EditorExtensionPolicyError::InvalidBinding)
    ));
    assert!(matches!(
        apply(
            &BTreeMap::from([(name.to_owned(), "b".repeat(64))]),
            BuiltInToolPermission::Allow
        ),
        Err(ash_core_plugins::EditorExtensionPolicyError::RevisionConflict)
    ));
    batch.remove("other_tool");
    let set = |permission| apply(&batch, permission).unwrap();
    assert_eq!(decision(), BuiltInToolPermission::Ask);
    set(BuiltInToolPermission::Allow);
    assert_eq!(decision(), BuiltInToolPermission::Allow);
    assert_eq!(binding.current(name), decision());
    let grant =
        ash_action_policy::GrantId::new(format!("plugin-tool:{}:{}", notes.id(), binding.digest));
    assert!(binding.allows_saved_grant(name, &grant));
    let other =
        ash_action_policy::GrantId::new(format!("plugin-tool:{}:{}", docs.id(), binding.digest));
    assert!(!binding.allows_saved_grant(name, &other));
    assert_eq!(
        ToolPermissionBinding::new(notes.id(), "b".repeat(64), policy.clone()).current(name),
        BuiltInToolPermission::Ask
    );
    assert_eq!(
        ToolPermissionBinding::new(docs.id(), binding.digest.clone(), policy.clone()).current(name),
        BuiltInToolPermission::Ask
    );
    assert!(
        docs.tools(&policy, std::iter::once(connected()))
            .unwrap()
            .is_empty()
    );
    assert!(docs.tool_details(name, Some(connected())).is_none());
    assert!(notes.tool_details("unknown", Some(connected())).is_none());
    set(BuiltInToolPermission::Deny);
    assert!(!binding.allows_saved_grant(name, &grant));
    assert_eq!(binding.current(name), BuiltInToolPermission::Deny);
    assert_eq!(decision(), BuiltInToolPermission::Deny);
    assert_eq!(
        notes
            .tool_details(name, Some(connected()))
            .unwrap()
            .input_schema,
        definition.parameters
    );
}

#[test]
fn host_ownership_takes_precedence_over_package_provenance() {
    use ash_protocol::ToolSourceProvenance;
    use std::collections::BTreeMap;

    let sources = [ToolSourceProvenance::Mcp {
        server_id: "notes".into(),
        remote_name: "read_page".into(),
        catalog_generation: 1,
        connection_generation: 1,
    }];
    let set = PackageSource::Plugin.tool_set("other/notes");
    let packages = BTreeMap::from([("notes".to_owned(), set.clone())]);
    assert_eq!(APPS.mcp_tool_set(None, &BTreeMap::new(), &sources), None);
    assert_eq!(
        APPS.mcp_tool_set(None, &packages, &sources),
        Some(set.as_str())
    );
    assert_eq!(
        APPS.mcp_tool_set(Some("ash.notes"), &packages, &sources),
        Some("core.notes")
    );
    assert_eq!(
        APPS.mcp_tool_set(Some("unknown"), &packages, &sources),
        None
    );
}
