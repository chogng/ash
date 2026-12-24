//! Cross-repository acceptance test. Run the test executable beside ash-pdf-worker
//! with ASH_TEST_PDF_PLUGIN pointing at the unpacked marketplace release and
//! ASH_TEST_NODE pointing at Node.js. For 0.2.0 also supply ASH_TEST_PYTHON (3.13).

use super::*;
use ash_core_plugins::EditorExtensionPolicy;
use ash_core_plugins::EditorExtensionPolicyAction;
use ash_core_plugins::ExtensionPackageCapability;
use ash_core_plugins::ExtensionPackageManager;
use ash_core_plugins::ExtensionPackagePayload;
use ash_core_plugins::ExtensionPackageService;
use ash_core_plugins::ExtensionSource;
use ash_core_plugins::ExtensionsClientError;
use ash_core_plugins::PackageRef;
use ash_protocol::ContentPart;
use ash_protocol::ResponseItem;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;

#[path = "../../../pdf-worker/tests/support/mod.rs"]
mod support;

const PACKAGE: &str = "ash.pdf@ash";
const READ: &str = "mcp_ash_pdf_read";
const WRITE: &str = "mcp_ash_pdf_annotate";

#[derive(Clone)]
struct Release {
    package: PackageRef,
    capabilities: Vec<ExtensionPackageCapability>,
    files: BTreeMap<String, Vec<u8>>,
}

impl Release {
    fn load(root: &Path) -> Self {
        let mut digest = Sha256::new();
        digest.update(b"marketplace-package-v1\0");
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("plugin.json")).unwrap()).unwrap();
        let version = manifest["version"].as_str().unwrap();
        let mut paths = vec![
            "LICENSE",
            "README.md",
            "mcp.json",
            "plugin.json",
            "server/pdf.mjs",
            "skills/pdf/SKILL.md",
        ];
        let mut servers = vec!["pdf"];
        if version == "0.2.0" {
            paths.extend(["server/files.py", "server/tables.py", "server/ocr.cjs"]);
            servers.push("pdf-files");
        }
        paths.sort_unstable();
        let files = paths
            .into_iter()
            .map(|path| {
                let bytes = fs::read(root.join(path)).unwrap();
                digest.update((path.len() as u64).to_be_bytes());
                digest.update(path.as_bytes());
                digest.update((bytes.len() as u64).to_be_bytes());
                digest.update(&bytes);
                (path.to_owned(), bytes)
            })
            .collect();
        Self {
            package: PackageRef {
                id: "ash.pdf".into(),
                version: version.into(),
                digest: format!("sha256:{:x}", digest.finalize()),
            },
            capabilities: servers
                .into_iter()
                .map(|id| ExtensionPackageCapability {
                    kind: ash_core_plugins::CapabilityKind::Mcp,
                    id: id.into(),
                    path: "mcp.json".into(),
                    runtime: None,
                    language_ids: Vec::new(),
                })
                .collect(),
            files,
        }
    }
}

impl ExtensionSource for Release {
    fn product_runtime_authority(&self, _: &str) -> Option<String> {
        Some("pinned-root:ash".into())
    }

    fn search(
        &self,
        _: ash_core_plugins::SearchPackagesRequest,
    ) -> Result<ash_core_plugins::SearchPackagesResult, ExtensionsClientError> {
        unreachable!("install by exact package")
    }
    fn get(
        &self,
        _: ash_core_plugins::GetPackageRequest,
    ) -> Result<ash_core_plugins::PackageDetails, ExtensionsClientError> {
        unreachable!("install by exact version")
    }
    fn download(
        &self,
        request: ash_core_plugins::DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        assert_eq!(request.package_id, self.package.id);
        Ok(Box::new(self.clone()))
    }
}

impl ExtensionPackagePayload for Release {
    fn package(&self) -> &PackageRef {
        &self.package
    }
    fn capabilities(&self) -> &[ExtensionPackageCapability] {
        &self.capabilities
    }
    fn expected_file_count(&self) -> u64 {
        self.files.len() as u64
    }
    fn expected_size_bytes(&self) -> u64 {
        self.files.values().map(|bytes| bytes.len() as u64).sum()
    }
    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        use std::os::unix::fs::PermissionsExt;
        for (name, bytes) in &self.files {
            let path = destination.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            if name.starts_with("server/") {
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            }
        }
        Ok(())
    }
}

struct Workflow(PathBuf, bool);
impl core_api::ModelService for Workflow {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let results = request
                .input
                .iter()
                .filter_map(|item| match item {
                    ash_protocol::InputItem::ToolResult(result) => Some(result),
                    _ => None,
                })
                .collect::<Vec<_>>();
            let step = results.len();
            let (name, args) = match step {
                0 => (
                    READ,
                    json!({"path": self.0, "page": 1, "render": true, "expected_sha256": null}),
                ),
                1 | 2 => {
                    assert!(!results[0].is_error, "{:?}", results[0]);
                    let [ContentPart::Text(text), ContentPart::ImageUrl { url, .. }] =
                        results[0].content.as_slice()
                    else {
                        panic!("missing PDF render")
                    };
                    assert!(url.starts_with("data:image/png;base64,"));
                    let page: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert!(
                        page["text"]
                            .as_str()
                            .unwrap()
                            .contains("aspdf native review")
                    );
                    (
                        WRITE,
                        json!({"path": self.0, "page": 1, "expected_sha256": page["sha256"],
                    "edit": {"kind":"note", "contents":"verified", "bounds":{"x":0.1,"y":0.2,"width":0.1,"height":0.1}}}),
                    )
                }
                3 => {
                    assert!(!results[1].is_error, "{:?}", results[1]);
                    assert!(results[2].is_error, "stale write succeeded");
                    assert!(
                        matches!(&results[2].content[0], ContentPart::Text(message) if message.contains("version changed")),
                        "{:?}",
                        results[2]
                    );
                    if !self.1 {
                        return Ok(command_workflow_response(ResponseItem::Text(
                            "checked".into(),
                        )));
                    }
                    (
                        "mcp_ash_pdf_create",
                        json!({"path":self.0.with_file_name("new.pdf"),"source_files":[],
                    "paper":"A4","title":"Report","blocks":[{"kind":"table","rows":[["Name","Value"],["Ash","42"]]}]}),
                    )
                }
                4 => {
                    assert!(!results[3].is_error, "{:?}", results[3]);
                    let sources = [self.0.with_file_name("new.pdf"), self.0.clone()].map(|path| {
                        let digest = format!("{:x}", Sha256::digest(fs::read(&path).unwrap()));
                        json!({"path":path,"expected_sha256":digest})
                    });
                    (
                        "mcp_ash_pdf_merge",
                        json!({"path":self.0.with_file_name("merged.pdf"),"source_files":sources}),
                    )
                }
                5 => {
                    assert!(!results[4].is_error, "{:?}", results[4]);
                    (
                        "mcp_ash_pdf_extract_tables",
                        json!({"path":self.0.with_file_name("merged.pdf"),"expected_sha256":null,"page":1}),
                    )
                }
                6 => {
                    assert!(!results[5].is_error, "{:?}", results[5]);
                    let ContentPart::Text(text) = &results[5].content[0] else {
                        panic!("expected table")
                    };
                    let value: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert_eq!(value["page_count"], 2);
                    assert_eq!(value["tables"][0]["rows"][1], json!(["Ash", "42"]));
                    (
                        "mcp_ash_pdf_ocr",
                        json!({"path":self.0.with_file_name("merged.pdf"),"expected_sha256":value["sha256"],"page":1,"language":"eng"}),
                    )
                }
                7 => {
                    assert!(!results[6].is_error, "{:?}", results[6]);
                    let ContentPart::Text(text) = &results[6].content[0] else {
                        panic!("expected OCR text")
                    };
                    let value: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert!(
                        value["text"].as_str().unwrap().contains("Report"),
                        "{value}"
                    );
                    return Ok(command_workflow_response(ResponseItem::Text(
                        "checked".into(),
                    )));
                }
                _ => unreachable!(),
            };
            Ok(command_workflow_response(ResponseItem::ToolCall(
                ToolCall {
                    id: ToolCallId::new(format!("pdf-step-{step}")).unwrap(),
                    name: ToolName::new(name).unwrap(),
                    arguments: args,
                },
            )))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the PDF marketplace release, Node and the native PDF worker"]
async fn pdf_marketplace_lifecycle_and_approved_writes() {
    use crate::tool_composition::compose_test_tools;
    use ash_core_plugins::ExtensionSources;
    use ash_core_plugins::InstallPackageRequest;
    use ash_core_plugins::UninstallMode;
    use ash_core_plugins::UninstallPackageRequest;
    use ash_mcp_extension::ExtensionsConnectorCatalog;
    use ash_mcp_extension::compose_mcp_tools_with_connectors;
    let root = tempfile::tempdir().unwrap();
    let dir = TestDir::new();
    let path = dir.root().canonical_path().join("example.pdf");
    fs::write(&path, support::fixture(0)).unwrap();
    let release = Release::load(Path::new(&std::env::var_os("ASH_TEST_PDF_PLUGIN").unwrap()));
    let release_version = release.package.version.clone();
    let extended = release_version == "0.2.0";
    let node = PathBuf::from(std::env::var_os("ASH_TEST_NODE").unwrap())
        .canonicalize()
        .unwrap();
    let version = std::process::Command::new(&node)
        .args(["-p", "process.versions.node"])
        .output()
        .unwrap();
    let version = String::from_utf8(version.stdout).unwrap().trim().to_owned();
    let manager = Arc::new(
        ExtensionPackageManager::open(
            root.path().join("manager"),
            ExtensionSources::new([(
                ash_utils_plugins::ExtensionSourceId::new("ash").unwrap(),
                Arc::new(release) as Arc<dyn ExtensionSource>,
            )])
            .unwrap(),
        )
        .unwrap()
        .with_mcp_interpreters(move |kind| {
            if matches!(kind, ash_core_plugins::RuntimeKind::Python) {
                let path = PathBuf::from(std::env::var_os("ASH_TEST_PYTHON")?)
                    .canonicalize()
                    .unwrap();
                let output = std::process::Command::new(&path)
                    .args([
                        "-IB",
                        "-c",
                        "import platform; print(platform.python_version())",
                    ])
                    .output()
                    .unwrap();
                return Some(ash_core_plugins::McpInterpreter {
                    package_root: path.parent().unwrap().parent().unwrap().to_owned(),
                    path,
                    version: String::from_utf8(output.stdout).unwrap().trim().to_owned(),
                    lease: Box::new(()),
                });
            }
            Some(ash_core_plugins::McpInterpreter {
                package_root: node.parent().unwrap().to_owned(),
                path: node.clone(),
                version: version.clone(),
                lease: Box::new(()),
            })
        }),
    );
    let policy = Arc::new(EditorExtensionPolicy::open(root.path().join("policy.json")).unwrap());
    let config = ash_config::ConfigStore::open(root.path().join("config.sqlite3")).unwrap();
    let local = local_composition(&dir, Arc::default())
        .into_tool_source()
        .unwrap();
    let write_key = std::cell::RefCell::new(BTreeMap::new());
    let compose = async || {
        let catalog = ExtensionsConnectorCatalog::from_manager_with_runtimes(
            manager.clone(),
            Some(policy.clone()),
            || None,
            || None,
            crate::shared_runtimes::resolve,
            |id| policy.is_extension_enabled(id),
            |_| false,
        )
        .unwrap();
        assert!(catalog.issues().is_empty(), "{:?}", catalog.issues());
        let mcp = compose_mcp_tools_with_connectors(
            &config.read_snapshot().unwrap().values,
            1,
            connectors::ConnectorAuthority::in_memory([]).unwrap(),
            Arc::new(ash_secrets::MemorySecretStore::default()),
            catalog.provider(),
        )
        .await
        .unwrap();
        let mut sources = vec![local.clone()];
        if let Some(mcp) = mcp {
            assert_eq!(
                mcp.plugin_tools.len(),
                if extended { 8 } else { 2 },
                "{:?}",
                mcp.status
            );
            write_key.borrow_mut().insert(
                WRITE.to_owned(),
                mcp.plugin_tools[WRITE].binding.digest.clone(),
            );
            let source = ToolSource::from_mcp(mcp).unwrap();
            assert!(
                compose_test_tools(vec![source.clone()])
                    .unwrap()
                    .is_none_or(|generation| generation.tools.definitions().is_empty())
            );
            sources.push(source);
        }
        compose_test_tools(sources).unwrap().unwrap()
    };
    let names = |generation: &crate::tool_composition::ToolGeneration| {
        let mut names = generation
            .tools
            .definitions()
            .into_iter()
            .filter(|d| d.name.as_str().contains("pdf"))
            .map(|d| d.name.to_string())
            .collect::<Vec<_>>();
        names.sort();
        names
    };
    assert!(names(&compose().await).is_empty());
    let installed = manager
        .install(InstallPackageRequest {
            package_id: PACKAGE.into(),
            version: Some(release_version),
        })
        .unwrap();
    let missing_runtime = ExtensionsConnectorCatalog::from_manager_with_runtimes(
        manager.clone(),
        Some(policy.clone()),
        || None,
        || None,
        |_| None,
        |_| true,
        |_| false,
    )
    .unwrap();
    assert!(missing_runtime.issues().is_empty());
    assert!(
        missing_runtime
            .provider()
            .standalone_servers()
            .unwrap()
            .is_empty()
    );
    let set = |action| {
        policy
            .set(
                &installed.package,
                &installed.capabilities[0].reference,
                action,
                policy.generation(),
            )
            .unwrap()
    };
    let active = compose().await;
    let mut expected = vec![WRITE, READ];
    if extended {
        expected.extend([
            "mcp_ash_pdf_create",
            "mcp_ash_pdf_merge",
            "mcp_ash_pdf_extract_tables",
            "mcp_ash_pdf_ocr",
            "mcp_ash_pdf_rotate",
            "mcp_ash_pdf_split",
        ]);
        expected.sort_unstable();
        let target = dir.root().canonical_path().join("target.pdf");
        let merge = |file: &Path| ToolCall {
            id: ToolCallId::new("merge").unwrap(),
            name: ToolName::new("mcp_ash_pdf_merge").unwrap(),
            arguments: json!({"path":target,"source_files":[{"path":file,"expected_sha256":"1".repeat(64)},{"path":path,"expected_sha256":"2".repeat(64)}]}),
        };
        assert!(
            active
                .tools
                .prepare_with_facts(&merge(&path), &ash_core::ToolExecutionFacts::test_turn())
                .await
                .is_ok()
        );
        assert!(
            active
                .tools
                .prepare_with_facts(
                    &merge(&root.path().join("policy.json")),
                    &ash_core::ToolExecutionFacts::test_turn()
                )
                .await
                .is_err()
        );
        fs::write(&target, []).unwrap();
        assert!(
            active
                .tools
                .prepare_with_facts(&merge(&path), &ash_core::ToolExecutionFacts::test_turn())
                .await
                .is_err()
        );
    }
    assert_eq!(names(&active), expected);
    let read = ToolCall {
        id: ToolCallId::new("read").unwrap(),
        name: ToolName::new(READ).unwrap(),
        arguments: json!({"path":path, "page":1, "render":false, "expected_sha256":null}),
    };
    assert!(
        active
            .tools
            .prepare_with_facts(&read, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .is_ok()
    );
    let mut outside = read.clone();
    outside.arguments["path"] = json!(root.path().join("policy.json"));
    assert!(
        active
            .tools
            .prepare_with_facts(&outside, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .is_err()
    );
    let permission = |value| {
        policy
            .set_tool_permission(PACKAGE, &write_key.borrow(), value, policy.generation())
            .unwrap()
    };
    permission(ash_core_plugins::BuiltInToolPermission::Deny);
    expected.retain(|&name| name != WRITE);
    assert_eq!(names(&compose().await), expected);
    // Trusting the tool never approves rewriting a specific file.
    permission(ash_core_plugins::BuiltInToolPermission::Allow);
    set(EditorExtensionPolicyAction::Disable);
    assert!(
        active
            .tools
            .prepare_with_facts(&read, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .is_err()
    );
    assert!(names(&compose().await).is_empty());
    drop(active);
    set(EditorExtensionPolicyAction::Enable);
    let combined = compose().await;
    let threads = Arc::new(ash_core::ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    let thread_id = ash_protocol::ThreadId::new("pdf-thread").unwrap();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("pdf-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("pdf-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "PDF workflow".into(),
        })
        .await
        .unwrap();
    let turn_id = threads
        .start_turn(
            &thread_id,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: ash_protocol::CommandId::new("pdf-start").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: combined.policy.revision(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![ash_protocol::UserInput::Text {
                    text: "read and annotate the PDF".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let executor = ash_core::TurnExecutor::new(
        threads.clone(),
        Arc::new(Workflow(path.clone(), extended)),
        combined.tools.clone(),
        combined.policy,
    );
    executor.start(&thread_id, &turn_id).await.unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    let mut approvals = 0;
    loop {
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        let turn = &snapshot.turns[0];
        if turn.status == ash_protocol::TurnStatus::Completed {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline && turn.failure.is_none(),
            "{:?} {:?}",
            turn.status,
            turn.failure
        );
        if let Some(pending) = &turn.pending_interaction {
            approvals += 1;
            threads
                .resolve_turn_interaction(
                    &thread_id,
                    core_api::ResolveTurnInteractionRequest {
                        command_id: ash_protocol::CommandId::new(format!("approve-{approvals}"))
                            .unwrap(),
                        expected_sequence: core_api::SequenceExpectation::Exact(snapshot.sequence),
                        turn_id: turn_id.clone(),
                        request_id: pending.request_id.clone(),
                        response: ash_protocol::AgentResponse::Approval {
                            response: ash_protocol::ActionApprovalResponse {
                                decision: ash_protocol::ActionApprovalDecision::ApproveOnce,
                            },
                        },
                    },
                )
                .await
                .unwrap();
            executor.resume(&thread_id, &turn_id).await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(approvals, if extended { 7 } else { 3 });
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert!(
        combined
            .tools
            .prepare_with_facts(&read, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .is_err()
    );
    assert!(names(&compose().await).is_empty());
    let (page, _, _) = ash_pdf::PdfService::installed()
        .process(
            &fs::read(path).unwrap(),
            1,
            ash_pdf::PdfOutput::Text,
            None,
            || false,
        )
        .unwrap();
    assert_eq!(page.annotations.len(), 1);
    assert_eq!(page.annotations[0].contents, "verified");
}
