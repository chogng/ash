//! Cross-repository acceptance test. Run the test executable beside ash-pdf-worker
//! with ASH_TEST_PDF_PLUGIN pointing at the unpacked marketplace release and
//! ASH_TEST_NODE pointing at Node.js. For the file tools also supply ASH_TEST_PYTHON
//! (3.13). Outside an installed runtime, set ASH_RG_PATH and ASH_TGREP_PATH.

use super::*;
use crate::tool_composition::pdf_editor;
use ash_core_plugins::EditorExtensionPolicy;
use ash_core_plugins::EditorExtensionPolicyAction;
use ash_core_plugins::ExtensionPackageCapability;
use ash_core_plugins::ExtensionPackageManager;
use ash_core_plugins::ExtensionPackagePayload;
use ash_core_plugins::ExtensionPackageService;
use ash_core_plugins::ExtensionSource;
use ash_core_plugins::ExtensionsClientError;
use ash_core_plugins::PackageRef;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permissions;
use ash_protocol::ContentPart;
use ash_protocol::ResponseItem;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::fs;

#[path = "../../../pdf-worker/tests/support/reader.rs"]
mod reader;
#[path = "../../../pdf-worker/tests/support/mod.rs"]
mod support;

const PACKAGE: &str = "ash.pdf@ash";
const READ: &str = "mcp_ash_pdf_read";
const WRITE: &str = "mcp_ash_pdf_annotate";

#[derive(Clone)]
struct Release {
    package: PackageRef,
    summary: ash_core_plugins::PackageSummary,
    authority: Arc<std::sync::RwLock<Option<String>>>,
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
        if root.join("assets/icon.svg").is_file() {
            paths.push("assets/icon.svg");
        }
        if root.join("server/files.py").is_file() {
            paths.extend(["server/files.py", "server/tables.py", "server/ocr.cjs"]);
            servers.push("pdf-files");
        }
        if root.join("server/structure.py").is_file() {
            paths.push("server/structure.py");
        }
        if root.join("server/forms.py").is_file() {
            paths.extend([
                "server/forms.py",
                "server/geometry.py",
                "server/comparison.py",
                "server/native.py",
                "server/searchable.py",
            ]);
        }
        if root.join("server/preparation.py").is_file() {
            paths.extend([
                "server/preparation.py",
                "server/compression.py",
                "server/crop.py",
                "server/redaction.py",
                "server/privacy.py",
            ]);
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
            authority: Arc::new(std::sync::RwLock::new(Some("pinned-root:ash".into()))),
            summary: ash_core_plugins::PackageSummary {
                id: "ash.pdf".into(),
                version: version.into(),
                package_type: "plugin".into(),
                display_name: "PDF".into(),
                description: "PDF".into(),
                has_icon: root.join("assets/icon.svg").is_file(),
                localized_descriptions: None,
                ui_targets: None,
                updated_at: None,
                recommendation_rank: None,
            },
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
        self.authority.read().unwrap().clone()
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
    fn summary(&self) -> Option<&ash_core_plugins::PackageSummary> {
        Some(&self.summary)
    }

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
        for (name, bytes) in &self.files {
            let path = destination.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            #[cfg(unix)]
            if name.starts_with("server/") {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            }
        }
        Ok(())
    }
}

struct Workflow {
    path: PathBuf,
    extended: bool,
    search: bool,
    workflows: bool,
    preparation: bool,
}

fn command_workflow_response(item: ResponseItem) -> ash_protocol::ModelResponse {
    ash_protocol::ModelResponse {
        output: vec![item],
        usage: None,
        billing: None,
        stop_reason: ash_protocol::StopReason::Completed,
    }
}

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
                    json!({"path": self.path, "page": 1, "render": true, "expected_sha256": null}),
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
                        json!({"path": self.path, "page": 1, "expected_sha256": page["sha256"],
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
                    if !self.extended {
                        return Ok(command_workflow_response(ResponseItem::Text(
                            "checked".into(),
                        )));
                    }
                    (
                        "mcp_ash_pdf_create",
                        json!({"path":self.path.with_file_name("new.pdf"),"source_files":[],
                    "paper":"A4","title":"Report","blocks":[{"kind":"table","rows":[["Name","Value"],["Ash","42"]]}]}),
                    )
                }
                4 => {
                    assert!(!results[3].is_error, "{:?}", results[3]);
                    let sources =
                        [self.path.with_file_name("new.pdf"), self.path.clone()].map(|path| {
                            let digest = format!("{:x}", Sha256::digest(fs::read(&path).unwrap()));
                            json!({"path":path,"expected_sha256":digest})
                        });
                    let mut args = json!({"path":self.path.with_file_name("merged.pdf"),"source_files":sources});
                    if self.search {
                        args["attachments"] = json!("preserve");
                    }
                    ("mcp_ash_pdf_merge", args)
                }
                5 => {
                    assert!(!results[4].is_error, "{:?}", results[4]);
                    (
                        "mcp_ash_pdf_extract_tables",
                        json!({"path":self.path.with_file_name("merged.pdf"),"expected_sha256":null,"page":1}),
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
                        json!({"path":self.path.with_file_name("merged.pdf"),"expected_sha256":value["sha256"],"page":1,"language":"eng"}),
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
                    if !self.search {
                        return Ok(command_workflow_response(ResponseItem::Text(
                            "checked".into(),
                        )));
                    }
                    assert!(
                        value["words"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|word| word["text"] == "Report"
                                && word["bounds"]["width"].as_f64().unwrap() > 0.0)
                    );
                    (
                        "mcp_ash_pdf_inspect",
                        json!({"path":self.path.with_file_name("merged.pdf"),"expected_sha256":value["sha256"]}),
                    )
                }
                8 => {
                    assert!(!results[7].is_error, "{:?}", results[7]);
                    let ContentPart::Text(text) = &results[7].content[0] else {
                        panic!("expected inspection")
                    };
                    let value: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert_eq!(value["page_count"], 2);
                    assert_eq!(value["annotations"], 1);
                    (
                        "mcp_ash_pdf_search",
                        json!({"path":self.path.with_file_name("merged.pdf"),"expected_sha256":value["sha256"],"query":"Native Review","match_case":false,"whole_word":true,"cursor":null}),
                    )
                }
                9 => {
                    assert!(!results[8].is_error, "{:?}", results[8]);
                    let ContentPart::Text(text) = &results[8].content[0] else {
                        panic!("expected matches")
                    };
                    let value: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert_eq!(value["matches"][0]["page"], 2);
                    assert!(
                        value["matches"][0]["citation"]
                            .as_str()
                            .unwrap()
                            .starts_with("#page=2&sha256=")
                    );
                    assert!(!text.contains("ash-file-tool-"));
                    if self.workflows {
                        let original = self.path.with_file_name("merged.pdf");
                        let hash =
                            |file: &Path| format!("{:x}", Sha256::digest(fs::read(file).unwrap()));
                        (
                            "mcp_ash_pdf_compare",
                            json!({
                                "path":original, "expected_sha256":hash(&original),
                                "source_files":[{"path":self.path,"expected_sha256":hash(&self.path)}], "offset":0
                            }),
                        )
                    } else {
                        return Ok(command_workflow_response(ResponseItem::Text(
                            "checked".into(),
                        )));
                    }
                }
                10 => {
                    assert!(!results[9].is_error, "{:?}", results[9]);
                    let ContentPart::Text(text) = &results[9].content[0] else {
                        panic!("expected comparison")
                    };
                    let value: serde_json::Value = serde_json::from_str(text).unwrap();
                    assert_eq!(value["removed"], 1);
                    assert_eq!(value["unchanged"], 1);
                    assert_eq!(value["changes"][0]["before_page"], 1);
                    assert!(!text.contains("ash-file-tool-"));
                    (
                        "mcp_ash_pdf_compare",
                        json!({
                            "path":self.path.with_file_name("merged.pdf"), "expected_sha256":value["sha256"],
                            "source_files":[{"path":self.path,"expected_sha256":"0".repeat(64)}], "offset":0
                        }),
                    )
                }
                11 => {
                    assert!(results[10].is_error, "stale comparison succeeded");
                    let hash = format!("{:x}", Sha256::digest(fs::read(&self.path).unwrap()));
                    (
                        "mcp_ash_pdf_organize",
                        json!({
                            "path":self.path.with_file_name("plan.pdf"), "attachments":"omit",
                            "source_files":[{"path":self.path, "expected_sha256":hash}],
                            "pages":[{"kind":"page","source":1,"page":1,"rotation":90},
                                {"kind":"blank","width":400,"height":300},
                                {"kind":"page","source":1,"page":1,"rotation":0}]
                        }),
                    )
                }
                12..=16 => {
                    let previous = results[step - 1];
                    assert!(!previous.is_error, "{previous:?}");
                    let ContentPart::Text(text) = &previous.content[0] else {
                        panic!("expected saved PDF")
                    };
                    let value: serde_json::Value = serde_json::from_str(text).unwrap();
                    let paths = [
                        "plan.pdf",
                        "smaller.pdf",
                        "trimmed.pdf",
                        "clean.pdf",
                        "redacted.pdf",
                    ];
                    let copy = fs::read(self.path.with_file_name(paths[step - 12])).unwrap();
                    assert_eq!(value["sha256"], format!("{:x}", Sha256::digest(copy)));
                    assert_eq!(value["page_count"], if step == 12 { 3 } else { 1 });
                    assert!(!text.contains("ash-file-tool-"));
                    if !self.preparation || step == 16 {
                        if step == 16 {
                            assert_eq!(value["verification"]["redaction"]["regions"], 1);
                            assert!(!text.contains("aspdf native review"));
                        }
                        return Ok(command_workflow_response(ResponseItem::Text(
                            "checked".into(),
                        )));
                    }
                    let (name, mut params) = match step {
                        12 => (
                            "mcp_ash_pdf_compress",
                            json!({"target_bytes":4096,"allow_lossy":false}),
                        ),
                        13 => (
                            "mcp_ash_pdf_crop",
                            json!({"pages":[1],"bounds":{"x":0.1,"y":0.1,"width":0.8,"height":0.8},"padding":0}),
                        ),
                        14 => (
                            "mcp_ash_pdf_sanitize",
                            json!({"remove":["metadata","actions","annotations","attachments","links"]}),
                        ),
                        _ => (
                            "mcp_ash_pdf_redact",
                            json!({"regions":[{"page":1,"bounds":{"x":0.06,"y":0.34,"width":0.9,"height":0.25}}]}),
                        ),
                    };
                    let hash = format!("{:x}", Sha256::digest(fs::read(&self.path).unwrap()));
                    params["path"] = json!(self.path.with_file_name(paths[step - 11]));
                    params["source_files"] = json!([{"path":self.path,"expected_sha256":hash}]);
                    (name, params)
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

async fn check_reader_operations(
    catalog: Arc<BTreeMap<String, ash_mcp_extension::PluginTool>>,
    refreshed: Arc<BTreeMap<String, ash_mcp_extension::PluginTool>>,
    policy: &EditorExtensionPolicy,
) {
    use ash_app_server_protocol::protocol::pdf::PdfProcessResult;
    let pdf = ash_pdf::PdfService::installed();
    let open = |id: &str, bytes: &[u8]| pdf.open_from_reader(42, id, bytes.len(), bytes).unwrap();
    let original = support::fixture(0);
    open("original", &original);
    open("revision", &support::fixture(90));
    let form = support::pdf_objects(&[
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Annots [4 0 R] >>".into(),
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (Name) /V (Initial) /Rect [20 30 320 52] /P 3 0 R >>".into(),
    ]);
    open("form", &form);
    let scan = PathBuf::from(std::env::var_os("ASH_TEST_PDF_PLUGIN").unwrap());
    let scan = std::env::var_os("ASH_TEST_PDF_SCAN")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            scan.ancestors()
                .nth(4)
                .unwrap()
                .join("tests/plugins/pdf/scan.pdf")
        });
    open("scan", &fs::read(scan).unwrap());

    let token = ash_async_utils::CancellationSource::new().token();
    let permission = |value| {
        let name = "mcp_ash_pdf_form_fields";
        let key = BTreeMap::from([(name.to_owned(), catalog[name].binding.digest.clone())]);
        policy
            .set_tool_permission(PACKAGE, &key, value, policy.generation())
            .unwrap();
    };
    let inspect = || {
        serde_json::from_value(json!({
            "operationId":"inspect", "documentId":"form", "revision":0,
            "additional":[], "operation":{"kind":"formFields","offset":0}
        }))
        .unwrap()
    };
    permission(ash_core_plugins::BuiltInToolPermission::Deny);
    assert!(matches!(
        pdf_editor::process(&pdf, 42, inspect(), || catalog.clone(), &token).await,
        Ok(PdfProcessResult::Unavailable)
    ));
    permission(ash_core_plugins::BuiltInToolPermission::Ask);
    // A background catalog refresh can finish between dispatch and result
    // validation. It must not discard an unchanged, still authorized tool.
    assert!(!Arc::ptr_eq(&catalog, &refreshed));
    let initial = std::cell::Cell::new(true);
    assert!(matches!(
        pdf_editor::process(
            &pdf,
            42,
            inspect(),
            || {
                if initial.replace(false) {
                    catalog.clone()
                } else {
                    refreshed.clone()
                }
            },
            &token
        )
        .await,
        Ok(PdfProcessResult::Fields { .. })
    ));
    let revoke = std::cell::Cell::new(false);
    assert!(matches!(
        pdf_editor::process(
            &pdf,
            42,
            inspect(),
            || {
                if revoke.replace(true) {
                    permission(ash_core_plugins::BuiltInToolPermission::Deny);
                }
                catalog.clone()
            },
            &token
        )
        .await,
        Ok(PdfProcessResult::Unavailable)
    ));
    permission(ash_core_plugins::BuiltInToolPermission::Ask);
    let first = std::cell::Cell::new(true);
    assert!(matches!(
        pdf_editor::process(
            &pdf,
            42,
            inspect(),
            || {
                if first.replace(false) {
                    catalog.clone()
                } else {
                    Arc::default()
                }
            },
            &token
        )
        .await,
        Ok(PdfProcessResult::Unavailable)
    ));
    assert!(
        pdf_editor::process(&pdf, 43, inspect(), || catalog.clone(), &token)
            .await
            .is_err()
    );
    let run = async |id: &str, additional: &[&str], operation: serde_json::Value| {
        let params = serde_json::from_value(json!({
            "operationId":"reader", "documentId":id, "revision":0,
            "additional":additional.iter().map(|id| json!({"documentId":id,"revision":0})).collect::<Vec<_>>(),
            "operation":operation
        })).unwrap();
        let result = pdf_editor::process(&pdf, 42, params, || catalog.clone(), &token)
            .await
            .unwrap();
        assert!(
            !matches!(
                result,
                PdfProcessResult::Rejected { .. } | PdfProcessResult::Unavailable
            ),
            "{operation:?} returned {result:?}"
        );
        result
    };
    if catalog.contains_key("mcp_ash_pdf_redact") {
        let privacy = run("original", &[], json!({"kind":"inspectPrivacy"})).await;
        assert!(
            matches!(privacy, PdfProcessResult::Privacy { blocked_by, .. } if blocked_by.is_empty())
        );
        for operation in [
            json!({"kind":"compress","targetBytes":256,"allowLossy":false}),
            json!({"kind":"crop","bounds":null,"pages":[],"padding":6}),
            json!({"kind":"sanitize","remove":["metadata","attachments","actions","links"]}),
            json!({"kind":"redact","regions":[{"page":1,"bounds":{"x":0.05,"y":0.3,"width":0.9,"height":0.3}}]}),
        ] {
            let PdfProcessResult::Copy {
                document_id,
                page_count,
                verification,
                ..
            } = run("original", &[], operation.clone()).await
            else {
                panic!("expected copy")
            };
            assert_eq!(page_count, 1);
            if operation["kind"] == "redact" {
                assert_eq!(verification.redaction.unwrap().pages, [1]);
                let found = pdf
                    .search(
                        42,
                        &document_id,
                        0,
                        ash_pdf::PdfSearchRequest {
                            query: "aspdf".into(),
                            match_case: false,
                            whole_word: false,
                            is_regex: false,
                            cursor: ash_pdf::PdfSearchCursor { page: 1, offset: 0 },
                        },
                        &|| false,
                    )
                    .unwrap();
                assert!(found.matches.is_empty());
                assert_eq!(found.empty_pages, [1]);
            }
            pdf.close(42, &document_id);
        }
    }
    let compared = run(
        "original",
        &["revision"],
        json!({"kind":"compare","offset":0}),
    )
    .await;
    let PdfProcessResult::Comparison { changes, .. } = compared else {
        panic!("missing comparison")
    };
    assert!(
        changes
            .iter()
            .any(|change| change.visual_changed && !change.regions.is_empty())
    );
    let plan = run(
        "original",
        &["revision"],
        json!({"kind":"organize","attachments":"omit","pages":[
            {"kind":"page","source":2,"page":1,"rotation":180},
            {"kind":"blank","width":300,"height":400},
            {"kind":"page","source":1,"page":1,"rotation":0}
        ]}),
    )
    .await;
    let PdfProcessResult::Copy {
        document_id,
        page_count,
        sha256,
        ..
    } = plan
    else {
        panic!("missing copy")
    };
    assert_eq!(page_count, 3);
    let (copy, eof) = pdf
        .read(
            42,
            &document_id,
            0,
            false,
            None,
            0,
            ash_pdf::MAX_CHUNK_BYTES,
        )
        .unwrap();
    assert!(eof);
    assert_eq!(sha256, format!("{:x}", Sha256::digest(copy)));
    assert!(pdf.read(43, &document_id, 0, false, None, 0, 32).is_err());
    pdf.close(42, &document_id);
    let fields = json!({"kind":"formFields","offset":0});
    let inventory = run("form", &[], fields.clone()).await;
    let PdfProcessResult::Fields { fields: items, .. } = inventory else {
        panic!("missing fields")
    };
    assert_eq!(items[0].value, "Initial");
    assert_eq!(items[0].locations[0].page, 1);
    let filled = run(
        "form",
        &[],
        json!({"kind":"fillForm","fields":[{"name":"Name","value":"Ash"}]}),
    )
    .await;
    let PdfProcessResult::Copy {
        document_id,
        verification,
        ..
    } = filled
    else {
        panic!("missing form copy")
    };
    assert_eq!(verification.filled_fields, ["Name"]);
    let updated = run(&document_id, &[], fields).await;
    let PdfProcessResult::Fields { fields: items, .. } = updated else {
        panic!("missing fields")
    };
    assert_eq!(items[0].value, "Ash");
    pdf.close(42, &document_id);
    let searchable = run(
        "scan",
        &[],
        json!({"kind":"makeSearchable","pages":[], "language":"chi_sim+eng","includeMixed":false}),
    )
    .await;
    let PdfProcessResult::Copy {
        document_id,
        verification,
        ..
    } = searchable
    else {
        panic!("missing OCR copy")
    };
    assert_eq!(verification.ocr_pages[0].page, 1);
    assert_eq!(verification.skipped_pages[0].page, 2);
    for query in ["2026", "\u{4e2d}\u{6587}"] {
        let found = pdf
            .search(
                42,
                &document_id,
                0,
                ash_pdf::PdfSearchRequest {
                    query: query.into(),
                    match_case: false,
                    whole_word: false,
                    is_regex: false,
                    cursor: ash_pdf::PdfSearchCursor { page: 1, offset: 0 },
                },
                &|| false,
            )
            .unwrap();
        assert_eq!(found.matches[0].page, 1);
        assert!(!found.matches[0].bounds.is_empty());
    }
    assert_eq!(
        pdf.snapshot(42, "original", 0, original.len()).unwrap().1,
        original
    );
    assert_eq!(pdf.snapshot(42, "form", 0, form.len()).unwrap().1, form);
    pdf.close_owner(42);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires the PDF marketplace release, Node and the native PDF worker"]
async fn pdf_marketplace_lifecycle_and_approved_writes() {
    marketplace(false).await;
}

/// Browser acceptance uses the identical managed release, private grants and native PDF service.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "stdio fixture for the PDF browser tests with an installed marketplace release"]
async fn pdf_marketplace_reader_fixture() {
    marketplace(true).await;
}

async fn serve_reader(catalog: Arc<BTreeMap<String, ash_mcp_extension::PluginTool>>) {
    use std::io::Write;
    let service = ash_pdf::PdfService::installed();
    let cancellation = ash_async_utils::CancellationSource::new();
    loop {
        let mut line = String::new();
        if std::io::stdin().read_line(&mut line).unwrap() == 0 {
            break;
        }
        let request: serde_json::Value = serde_json::from_str(&line).unwrap();
        let result = if request["method"] == "pdf/process" {
            let params = serde_json::from_value(request["params"].clone()).unwrap();
            pdf_editor::process(
                &service,
                1,
                params,
                || catalog.clone(),
                &cancellation.token(),
            )
            .await
            .map(|reply| json!(reply))
            .map_err(|error| error.to_string())
        } else {
            reader::dispatch(&service, &request)
        };
        let reply = match result {
            Ok(value) => json!({ "id": request["id"], "result": value }),
            Err(message) => json!({ "id": request["id"], "error": message }),
        };
        // Keep the test runner's output separate from the fixture's JSON lines.
        println!("\n{reply}");
        std::io::stdout().flush().unwrap();
    }
}

async fn marketplace(serve: bool) {
    use crate::tool_composition::compose_test_tools;
    use ash_core_plugins::ExtensionSources;
    use ash_core_plugins::InstallPackageRequest;
    use ash_core_plugins::UninstallMode;
    use ash_core_plugins::UninstallPackageRequest;
    use ash_mcp_extension::ExtensionsConnectorCatalog;
    use ash_mcp_extension::compose_mcp_tools_with_connectors;
    let root = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let dir = Dir::open_local(workspace.path()).unwrap();
    let path = dir.canonical_path().join("example.pdf");
    fs::write(&path, support::fixture(0)).unwrap();
    let release = Release::load(Path::new(&std::env::var_os("ASH_TEST_PDF_PLUGIN").unwrap()));
    let release_version = release.package.version.clone();
    let authority = release.authority.clone();
    let extended = release.files.contains_key("server/files.py");
    let search = release.files.contains_key("server/structure.py");
    let workflows = release.files.contains_key("server/forms.py");
    let preparation = release.files.contains_key("server/preparation.py");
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
    let threads = Arc::new(ash_core::ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    // File mediation looks up the caller's thread even during preflight checks.
    let facts = ash_core::ToolExecutionFacts::test_turn();
    let identity = facts.execution_identity().unwrap();
    let thread_id = identity.thread_id().clone();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("pdf-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: identity.session_id().clone(),
            thread_id: thread_id.clone(),
            title: "PDF workflow".into(),
        })
        .await
        .unwrap();
    let grant = Grant::for_environment(
        dir.clone(),
        GrantSource::HostConfiguration,
        Permissions::new([
            DirPermission::ExecuteCommands,
            DirPermission::ReadFiles,
            DirPermission::WriteFiles,
            DirPermission::BrowseFiles,
            DirPermission::SearchFiles,
            DirPermission::InspectRepository,
            DirPermission::MutateRepository,
        ]),
    );
    let rg = resolve_ripgrep(&InstallContext::current()).unwrap();
    let local = compose_local_tools_with_config(
        grant,
        &LocalToolConfig::default(),
        Arc::default(),
        Arc::new(search::Service::new(search::Backend::Tgrep, rg, None).unwrap()),
        None,
        threads.clone(),
        Arc::default(),
    )
    .unwrap()
    .into_tool_source()
    .unwrap();
    let write_key = std::cell::RefCell::new(BTreeMap::new());
    let latest = std::cell::RefCell::new(std::sync::Weak::new());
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
                if preparation {
                    19
                } else if workflows {
                    15
                } else if search {
                    10
                } else if extended {
                    8
                } else {
                    2
                },
                "{:?}",
                mcp.status
            );
            *latest.borrow_mut() = Arc::downgrade(&mcp.plugin_tools);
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
    let sources = manager
        .local_capability_sources(ash_core_plugins::CapabilityKind::Mcp)
        .unwrap();
    assert_eq!(sources.len(), if extended { 2 } else { 1 });
    assert!(sources.iter().all(|source| {
        !source.is_product_runtime()
            && source.allows_file_runtime("pdfium")
            && !source.allows_file_runtime("other")
    }));
    for changed in [None, Some("replacement-root:ash".into())] {
        *authority.write().unwrap() = changed;
        assert!(sources.iter().all(|s| !manager.local_source_is_current(s)));
        assert!(
            sources
                .iter()
                .all(|s| !manager.is_installed_mcp(&s.installation_id(), s))
        );
        assert!(
            manager
                .local_capability_sources(ash_core_plugins::CapabilityKind::Mcp)
                .unwrap()
                .iter()
                .all(|s| !s.allows_file_runtime("pdfium"))
        );
    }
    *authority.write().unwrap() = Some("pinned-root:ash".into());
    assert!(sources.iter().all(|s| manager.local_source_is_current(s)));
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
    if preparation {
        expected.extend([
            "mcp_ash_pdf_compress",
            "mcp_ash_pdf_crop",
            "mcp_ash_pdf_redact",
            "mcp_ash_pdf_sanitize",
        ]);
    }
    if workflows {
        expected.extend([
            "mcp_ash_pdf_organize",
            "mcp_ash_pdf_make_searchable",
            "mcp_ash_pdf_compare",
            "mcp_ash_pdf_form_fields",
            "mcp_ash_pdf_fill_form",
        ]);
        let catalog = latest.borrow().upgrade().unwrap();
        assert_eq!(catalog["mcp_ash_pdf_compare"].binding.app_id, PACKAGE);
        if serve {
            serve_reader(catalog).await;
            return;
        }
        let refreshed = compose().await;
        let next = latest.borrow().upgrade().unwrap();
        check_reader_operations(catalog, next, &policy).await;
        drop(refreshed);
        assert!(
            active
                .tools
                .definitions()
                .iter()
                .any(|t| t.name.as_str() == WRITE)
        );
        let comparison = |second: &Path| ToolCall {
            id: ToolCallId::new("compare").unwrap(),
            name: ToolName::new("mcp_ash_pdf_compare").unwrap(),
            arguments: json!({"path":path,"expected_sha256":"1".repeat(64),"source_files":[{"path":second, "expected_sha256":"2".repeat(64)}],"offset":0}),
        };
        assert!(
            active
                .tools
                .prepare_with_facts(&comparison(&root.path().join("policy.json")), &facts)
                .await
                .is_err()
        );
    }
    if search {
        expected.extend(["mcp_ash_pdf_inspect", "mcp_ash_pdf_search"]);
    }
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
        let target = dir.canonical_path().join("target.pdf");
        let merge = |file: &Path| {
            let mut arguments = json!({"path":target,"source_files":[{"path":file,"expected_sha256":"1".repeat(64)},{"path":path,"expected_sha256":"2".repeat(64)}]});
            if search {
                arguments["attachments"] = json!("preserve");
            }
            ToolCall {
                id: ToolCallId::new("merge").unwrap(),
                name: ToolName::new("mcp_ash_pdf_merge").unwrap(),
                arguments,
            }
        };
        active
            .tools
            .prepare_with_facts(&merge(&path), &facts)
            .await
            .expect("authorized sources and an unused output path");
        assert!(
            active
                .tools
                .prepare_with_facts(&merge(&root.path().join("policy.json")), &facts)
                .await
                .is_err()
        );
        fs::write(&target, []).unwrap();
        assert!(
            active
                .tools
                .prepare_with_facts(&merge(&path), &facts)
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
    active
        .tools
        .prepare_with_facts(&read, &facts)
        .await
        .expect("authorized read");
    let mut outside = read.clone();
    outside.arguments["path"] = json!(root.path().join("policy.json"));
    assert!(
        active
            .tools
            .prepare_with_facts(&outside, &facts)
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
            .prepare_with_facts(&read, &facts)
            .await
            .is_err()
    );
    assert!(names(&compose().await).is_empty());
    drop(active);
    set(EditorExtensionPolicyAction::Enable);
    let combined = compose().await;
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
        Arc::new(Workflow {
            path: path.clone(),
            extended,
            search,
            workflows,
            preparation,
        }),
        combined.tools.clone(),
        combined.policy,
    );
    executor.start(&thread_id, &turn_id).await.unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    let mut approvals = 0;
    loop {
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        let turn = &snapshot.turns[0];
        if turn.status == ash_protocol::TurnStatus::Completed {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline && turn.failure.is_none(),
            "{:?} {:?} after {approvals} approvals",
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
    assert_eq!(
        approvals,
        if preparation {
            16
        } else if workflows {
            12
        } else if search {
            9
        } else if extended {
            7
        } else {
            3
        }
    );
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert!(
        combined
            .tools
            .prepare_with_facts(&read, &facts)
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
