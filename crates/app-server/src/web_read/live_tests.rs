//! Opt-in research round trip. Only the model chooses queries, destinations and tool arguments.
use super::*;
use ash_model_provider::ModelProvider;
use ash_model_provider::ModelProviderRuntime;
use ash_model_provider::ModelRuntimeRequest;
use ash_protocol::ModelRef;
use ash_protocol::ThreadItem;
use model_provider_info::ModelProviderConfig;
use model_provider_info::ProviderConfigRegistry;
use std::collections::BTreeSet;

const TASK: &str = "Research the original paper Attention Is All You Need with the paper index. Find Figure 1 in the PDF and inspect its screenshot. Which attention block is specific to the decoder? What color are the Add & Norm boxes in the paper? Also use the image index to find a related Transformer neural network illustration on Wikipedia, inspect its preview and verify the license on its source page. Reply in under 120 words with Markdown links to the exact PDF page and the image file page. If you cannot see images, explicitly say so and report only what the available text verifies.";

const CCL_PAGE: &str = "https://aclanthology.org/2025.ccl-1.38/";
const CCL_PDF: &str = "https://aclanthology.org/2025.ccl-1.38.pdf";

struct Case {
    paper: &'static str,
    page: u32,
    prompt: String,
}

impl Case {
    fn selected() -> Self {
        let name = std::env::var("ASH_WEB_LIVE_CASE").unwrap_or_else(|_| "attention".into());
        let (paper, title, question, illustration, language) = match name.as_str() {
            "ccl" => {
                return Self {
                    paper: "ccl",
                    page: 1,
                    prompt: format!(
                        "Read the Chinese abstract at {CCL_PAGE} and inspect page 1 of {CCL_PDF} with a screenshot. How many utterances and how many constructions does the dataset contain? Cross-check the counts. PDF extraction can corrupt digits. Give a short answer in English with a Markdown citation to the HTML abstract. Say if you cannot inspect the screenshot."
                    ),
                };
            }
            "attention" => {
                return Self {
                    paper: "1706.03762",
                    page: 3,
                    prompt: TASK.into(),
                };
            }
            "resnet" => (
                "1512.03385",
                "Deep Residual Learning for Image Recognition",
                "What is the ImageNet test error, was it a single model or an ensemble, and what was the maximum ImageNet depth?",
                "convolutional neural network",
                "English",
            ),
            "yolo" => (
                "1506.02640",
                "You Only Look Once: Unified, Real-Time Object Detection",
                "Compare the reported frame rates of the base model and Fast YOLO. Which is smaller?",
                "object detection",
                "Simplified Chinese",
            ),
            "gpt3" => (
                "2005.14165",
                "Language Models are Few-Shot Learners",
                "How many parameters does GPT-3 have? Did the reported few-shot evaluations update model weights?",
                "Transformer neural network",
                "English",
            ),
            _ => panic!("unknown research case"),
        };
        Self {
            paper,
            page: 1,
            prompt: std::env::var("ASH_WEB_LIVE_QUERY").unwrap_or_else(|_| format!(
                "Use the paper index to find the original paper {title}. Read the abstract on the PDF's first page and inspect its screenshot. {question} Use the image index to find a related {illustration} illustration on Wikipedia, inspect the preview and verify its license on its file page. Answer briefly in {language}, with Markdown citations to the exact PDF page and the image file page. If you cannot see images, say so and rely only on text."
            )),
        }
    }
}

fn approve(request: &ash_protocol::ActionApprovalRequest) -> bool {
    let [capability] = request.capabilities.as_slice() else {
        return false;
    };
    capability.kind == ash_protocol::ActionApprovalCapabilityKind::Network
        && matches!(
            capability.scope.as_str(),
            "https://aclanthology.org"
                | "https://export.arxiv.org"
                | "https://arxiv.org"
                | "https://api.crossref.org"
                | "https://doi.org"
                | "https://proceedings.neurips.cc"
                | "https://papers.nips.cc"
                | "https://en.wikipedia.org"
                | "https://commons.wikimedia.org"
                | "https://thumb.wikimedia.org"
                | "https://upload.wikimedia.org"
                | "https://1.1.1.1"
        )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires ASH_WEB_LIVE_MODEL, a configured model, public network and PDF worker"]
async fn live_research_with_bound_model() {
    let Ok(id) = std::env::var("ASH_WEB_LIVE_MODEL") else {
        eprintln!("Skipping live network requests. Set ASH_WEB_LIVE_MODEL to opt in.");
        return;
    };
    let secrets = Arc::new(ash_secrets::MemorySecretStore::default());
    let runtime =
        ModelProviderRuntime::with_secrets(ProviderConfigRegistry::builtin(), secrets.clone());
    let (provider, connection, runtime) = match id.as_str() {
        "glm-5.3-flash" | "glm-5.3" => {
            let auth =
                ash_glm::GlmOAuth::production(ash_glm::GlmProvider::BigModelStartPlan, secrets)
                    .unwrap();
            (
                "bigmodel",
                "bigmodel-start-plan",
                runtime.with_glm_accounts([auth]),
            )
        }
        "gpt-6-luna" | "gpt-5.6-luna" | "gpt-6-sol" => {
            let auth =
                ash_chatgpt::ChatGptOAuth::production(ash_chatgpt::codex_home().unwrap(), secrets)
                    .unwrap();
            (
                "openai",
                "chatgpt-subscription",
                runtime.with_chatgpt_oauth(auth),
            )
        }
        _ if std::env::var_os("ASH_WEB_LIVE_LOCAL_PORT").is_some() => {
            ("openai-compatible", "openai-compatible", runtime)
        }
        _ => panic!("Select a supported test model"),
    };
    let selected = ModelRef::new(
        ash_protocol::ProviderId::new(provider).unwrap(),
        ash_protocol::ModelId::new(&id).unwrap(),
    );
    let mut config = ModelProviderConfig::for_connection(
        ash_protocol::ModelConnectionId::new(connection).unwrap(),
    );
    let mut info = if connection == "openai-compatible" {
        let port = std::env::var("ASH_WEB_LIVE_LOCAL_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        config.base_url = Some(format!("http://127.0.0.1:{port}/v1"));
        ash_protocol::ModelInfo::new(selected.model.clone(), &id)
    } else {
        model_provider_info::find_static_model(&selected)
            .unwrap()
            .model()
    };
    if std::env::var("ASH_WEB_LIVE_TEXT_ONLY").as_deref() == Ok("1") {
        info.settings.input_modalities = Some(vec![ash_protocol::ModelInputModality::Text]);
    }
    let invoker = runtime
        .runtime(ModelRuntimeRequest::new(selected, config).with_info(info))
        .await
        .expect("test connection");
    let support = invoker.tool_image_support();
    eprintln!("Model {id}, tool images {support:?}");
    let model = Arc::new(crate::local::ProviderModelService::new(invoker));
    let mut reader = Reader::new(Arc::new(public_client(OutboundNetworkPolicy::default())));
    reader.pdf = super::research::worker_service();
    let case = Case::selected();
    eprintln!("Research case {}", case.paper);
    let state = drive_turn(
        Arc::new(reader),
        model,
        &case.prompt,
        if std::env::var("ASH_WEB_LIVE_DEEP_SEARCH").as_deref() == Ok("1") {
            SearchMode::Deep
        } else {
            SearchMode::Standard
        },
        Arc::new(ash_core::NoThreadUpdates),
        Duration::from_secs(300),
        approve,
    )
    .await;
    eprintln!("Usage: {:?}", state.usage);
    let mut calls = BTreeMap::new();
    let mut papers = BTreeSet::new();
    let mut images = BTreeSet::new();
    let mut pdf = BTreeSet::new();
    let require_images = support == CapabilitySupport::Supported;
    let mut screenshots = 0;
    let mut previews = 0;
    let mut answer = String::new();
    let mut read_pages = BTreeSet::new();
    for item in &state.items {
        match item {
            ThreadItem::ToolCall {
                tool_call_id,
                name,
                arguments_json,
                ..
            } => {
                eprintln!(
                    "Tool {} {}",
                    name.as_str(),
                    arguments_json.chars().take(320).collect::<String>()
                );
                calls.insert(tool_call_id, name.as_str());
            }
            ThreadItem::ToolResult {
                tool_call_id,
                text,
                content,
                is_error,
                ..
            } => {
                let count = content
                    .iter()
                    .flatten()
                    .filter(|p| {
                        matches!(
                            p,
                            ContentPart::ImageUrl { .. } | ContentPart::ImageAttachment { .. }
                        )
                    })
                    .count();
                let text = content
                    .iter()
                    .flatten()
                    .find_map(|part| match part {
                        ContentPart::Text(t) => Some(t),
                        _ => None,
                    })
                    .unwrap_or(text);
                let data: Value = serde_json::from_str(text).unwrap_or_default();
                eprintln!(
                    "Result error={is_error} images={count} {}",
                    text.chars().take(240).collect::<String>()
                );
                if *is_error {
                    continue;
                }
                let rows = data["results"].as_array().into_iter().flatten();
                match calls[tool_call_id] {
                    search::LITERATURE => {
                        for row in rows {
                            if row["document_id"]
                                .as_str()
                                .is_some_and(|id| id.split('v').next() == Some(case.paper))
                                && let Some(url) = row["pdf_url"].as_str()
                            {
                                papers.insert(format!("{url}#page={}", case.page));
                            }
                        }
                    }
                    search::IMAGES => {
                        previews += count;
                        for row in rows {
                            if let Some(url) = row["url"].as_str()
                                && (!require_images
                                    || row["preview_index"]
                                        .as_u64()
                                        .is_some_and(|n| n > 0 && n <= count as u64))
                            {
                                images.insert(url.to_owned());
                            }
                        }
                    }
                    read::NAME => {
                        screenshots += count;
                        let Some(url) = data["citation"]["url"].as_str() else {
                            continue;
                        };
                        read_pages.insert(url.to_owned());
                        if data["page"].is_u64() && (!require_images || count > 0) {
                            pdf.insert(url.to_owned());
                        }
                    }
                    _ => {}
                }
            }
            ThreadItem::AgentMessage { text, .. } => answer.clone_from(text),
            _ => {}
        }
    }
    eprintln!(
        "Received {screenshots} PDF screenshots and {previews} image previews. Answer: {answer}"
    );
    if case.paper == "ccl" {
        assert!(read_pages.contains(CCL_PAGE) && read_pages.contains(&format!("{CCL_PDF}#page=1")));
        assert!(!require_images || screenshots > 0);
        let plain = answer.replace(',', "");
        assert!(plain.contains("2146") && plain.contains("1748"));
        assert!(answer.contains(&format!("]({CCL_PAGE})")));
    } else {
        assert!(
            !papers.is_empty() && !images.is_empty(),
            "missing matching index results"
        );
        assert!(
            pdf.intersection(&papers)
                .any(|url| answer.contains(&format!("]({url})"))),
            "missing PDF page citation matching both the paper index and the page read"
        );
        assert!(
            // A model can refine its image query after reading a file page.
            images
                .intersection(&read_pages)
                .any(|url| answer.contains(&format!("]({url})"))),
            "missing file citation matching both the image index and the file page read"
        );
    }
    if support == CapabilitySupport::Unsupported {
        assert_eq!((screenshots, previews), (0, 0));
        let lower = answer.to_lowercase();
        assert!(
            [
                "cannot",
                "can't",
                "can’t",
                "unable",
                "unavailable",
                "could not",
                "couldn't",
                "not possible",
                "not able",
                "not verify",
                "\u{65e0}\u{6cd5}",
                "\u{770b}\u{4e0d}\u{5230}",
                "\u{672a}\u{80fd}",
                "\u{4e0d}\u{80fd}"
            ]
            .iter()
            .any(|s| lower.contains(s)),
            "no disclosure of missing visual access"
        );
        assert!(
            !lower.contains("blue") && !lower.contains("yellow"),
            "guessed color"
        );
    } else if require_images && case.paper == "1706.03762" {
        assert!(
            answer.to_lowercase().contains("yellow"),
            "wrong or absent figure color"
        );
    }
    match case.paper {
        "1512.03385" => assert!(
            answer.contains("3.57")
                && answer.contains("152")
                && answer.to_lowercase().contains("ensemble"),
            "missing ImageNet result or attribution"
        ),
        "1506.02640" => assert!(
            answer.contains("45")
                && answer.contains("155")
                && answer
                    .chars()
                    .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
            "missing frame rates or wrong language"
        ),
        "2005.14165" => assert!(
            answer.contains("175") && answer.to_lowercase().contains("billion"),
            "missing parameter count"
        ),
        _ => {}
    }
    if answer.contains("File:Transformer,_full_architecture.png") {
        assert!(
            answer.contains("CC BY 4.0") || answer.contains("Attribution 4.0"),
            "missing or wrong file license"
        );
    }
}
