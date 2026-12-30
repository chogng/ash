#[path = "web_read/live_tests.rs"]
mod live;
#[path = "web_read/research_tests.rs"]
mod research;
#[path = "web_read/verification_tests.rs"]
mod verification_tests;

use super::*;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_core::TurnExecutor;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientError;
use ash_http_client::HttpConnectionFailure;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::HttpResponse;
use ash_protocol::ActionApprovalDecision;
use ash_protocol::CommandId;
use ash_protocol::ContentPart;
use ash_protocol::InputItem;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ResponseItem;
use ash_protocol::ToolCallId;
use ash_protocol::TurnStatus;
use core_api::SequenceExpectation;
use serde_json::Value;
use serde_json::json;
use std::time::Duration;

const GUIDE: &str = "https://docs.example.org/guide";
const LINK: &str = "https://api.example.org/next";
const FINAL: &str = "https://cdn.example.org/reference";

#[derive(Default)]
struct Pages(Mutex<Vec<String>>);

impl HttpClient for Pages {
    fn send_async<'a>(
        &'a self,
        request: &'a HttpRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            assert_eq!(request.method(), HttpMethod::Get);
            assert!(request.rejects_redirects());
            assert!(request.headers().iter().all(|header| matches!(
                header.name(),
                "accept" | "accept-encoding" | "user-agent"
            )));
            self.0.lock().unwrap().push(request.url().into());
            let body = match request.url() {
                GUIDE => format!(
                    "<title>Guide</title><main><h1>Welcome</h1><p><a href='{LINK}'>Details</a></p></main>"
                ),
                LINK => {
                    return Ok(HttpResponse::new(
                        302,
                        vec![HttpHeader::new("location", FINAL)],
                        vec![],
                    ));
                }
                FINAL => "<title>Reference</title><p>Read this passage.</p>".into(),
                other => return Ok(research::reply(other)),
            };
            Ok(HttpResponse::new(
                200,
                vec![HttpHeader::new("content-type", "text/html")],
                body.into_bytes(),
            ))
        })
    }
}

struct ReadModel;

impl core_api::ModelService for ReadModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            assert!(request.tools.iter().any(|t| t.name.as_str() == read::NAME));
            let results = request
                .input
                .iter()
                .filter_map(|item| match item {
                    InputItem::ToolResult(result) => Some(result),
                    _ => None,
                })
                .collect::<Vec<_>>();
            let call = |id, arguments| {
                ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new(id).unwrap(),
                    name: ToolName::new(read::NAME).unwrap(),
                    arguments,
                })
            };
            let output = if let Some(last) = results.last() {
                let ContentPart::Text(text) = &last.content[0] else {
                    panic!("missing excerpt")
                };
                if last.is_error {
                    ResponseItem::Text("Access denied".into())
                } else {
                    let result: Value = serde_json::from_str(text).unwrap();
                    match last.call_id.as_str() {
                        "open" => {
                            assert_eq!(result["lines"], json!(["L1: # Welcome"]));
                            assert_eq!(result["citation"]["url"], GUIDE);
                            call(
                                "find",
                                json!({"ref_id":result["ref_id"],"find":"details","start_line":result["next_start_line"]}),
                            )
                        }
                        "find" => {
                            assert!(result["lines"].to_string().contains("link:1"));
                            call("follow", json!({"ref_id":result["ref_id"], "link_id":1}))
                        }
                        "follow" => {
                            assert_eq!(result["citation"]["url"], FINAL);
                            assert_eq!(result["citation"]["title"], "Reference");
                            assert_eq!(result["lines"][0], "L1: Read this passage.");
                            ResponseItem::Text(format!("[Reference]({FINAL})"))
                        }
                        id => panic!("unexpected result {id}"),
                    }
                }
            } else {
                call("open", json!({"url":GUIDE, "max_lines":1}))
            };
            Ok(ModelResponse {
                output: vec![output],
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_read_reviews_every_destination_then_releases_turn_snapshots() {
    for allow in [false, true] {
        let client = Arc::new(Pages::default());
        let reader = Arc::new(Reader::new(client.clone()));
        let expected = if allow {
            &["docs.example.org", "api.example.org", "cdn.example.org"][..]
        } else {
            &["docs.example.org"][..]
        };
        let result = run_turn(reader, &client, Arc::new(ReadModel), expected, allow).await;
        if allow {
            assert!(result.contains(&format!("[Reference]({FINAL})")));
            assert_eq!(*client.0.lock().unwrap(), [GUIDE, LINK, FINAL]);
        } else {
            assert!(client.0.lock().unwrap().is_empty());
        }
    }
}

async fn run_turn(
    reader: Arc<Reader>,
    client: &Pages,
    model: Arc<dyn core_api::ModelService>,
    destinations: &[&str],
    allow_last: bool,
) -> String {
    let mut approvals = 0;
    let state = drive_turn(
        reader,
        model,
        "Read the guide",
        SearchMode::Standard,
        Arc::new(ash_core::NoThreadUpdates),
        Duration::from_secs(10),
        |request| {
            let expected = destinations[approvals];
            assert!(serde_json::to_string(request).unwrap().contains(expected));
            assert_eq!(client.0.lock().unwrap().len(), approvals);
            approvals += 1;
            allow_last || approvals < destinations.len()
        },
    )
    .await;
    assert_eq!(approvals, destinations.len());
    serde_json::to_string(&state.items).unwrap()
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum SearchMode {
    Standard,
    Deep,
}

async fn drive_turn(
    reader: Arc<Reader>,
    model: Arc<dyn core_api::ModelService>,
    prompt: &str,
    mode: SearchMode,
    updates: Arc<dyn core_api::ThreadUpdateSink>,
    timeout: Duration,
    mut approve: impl FnMut(&ash_protocol::ActionApprovalRequest) -> bool,
) -> ash_core::ThreadSnapshot {
    let source = ToolSource::host(reader.clone(), Arc::new(policy::Policy)).unwrap();
    let registry = crate::tool_composition::ReloadableTools::new(
        crate::tool_composition::compose_test_tools(vec![source]).unwrap(),
    );
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let thread = ThreadId::new("read-thread").unwrap();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: ash_protocol::SessionId::new("read-session").unwrap(),
            thread_id: thread.clone(),
            title: "page test".into(),
        })
        .await
        .unwrap();
    let executor = TurnExecutor::new(threads.clone(), model, registry.tools(), registry.policy())
        .with_thread_updates(updates);
    let mut input = vec![ash_protocol::UserInput::Text {
        text: prompt.into(),
    }];
    if mode == SearchMode::Deep {
        input.push(ash_protocol::UserInput::ToolSelection {
            deep_search: true,
            disabled: vec![],
            allowed: None,
            artifact: None,
        });
    }
    let id = threads
        .start_turn(
            &thread,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("read").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: Some(ash_protocol::ReasoningEffort::Low),
                policy_revision: registry.policy().revision(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: Some(executor.tool_profile_snapshot().unwrap()),
                activated_skills: Vec::new(),
                input,
            },
        )
        .await
        .unwrap()
        .turn_id;
    executor.start(&thread, &id).await.unwrap();
    let deadline = std::time::Instant::now() + timeout;
    let mut approvals = 0;
    loop {
        let state = threads.read_thread(&thread).await.unwrap();
        let turn = &state.turns[0];
        if let Some(pending) = &turn.pending_interaction {
            let ash_protocol::AgentRequest::Approval { request } = &pending.request else {
                panic!("unexpected interaction");
            };
            let allow = approve(request);
            approvals += 1;
            let resolved = threads
                .resolve_turn_interaction(
                    &thread,
                    core_api::ResolveTurnInteractionRequest {
                        command_id: CommandId::new(format!("decide-{approvals}")).unwrap(),
                        expected_sequence: SequenceExpectation::Any,
                        turn_id: id.clone(),
                        request_id: pending.request_id.clone(),
                        response: ash_protocol::AgentResponse::Approval {
                            response: ash_protocol::ActionApprovalResponse {
                                decision: if allow {
                                    ActionApprovalDecision::ApproveOnce
                                } else {
                                    ActionApprovalDecision::Decline
                                },
                            },
                        },
                    },
                )
                .await
                .unwrap();
            if !resolved.live_execution_woken {
                executor.resume(&thread, &id).await.unwrap();
            }
        }
        if turn.status == TurnStatus::Completed && reader.turns.lock().unwrap().is_empty() {
            return state;
        }
        assert!(
            turn.status != TurnStatus::Failed && std::time::Instant::now() < deadline,
            "web turn ended with {:?}, failure: {:?}",
            turn.status,
            turn.failure.as_ref().map(|e| &e.code)
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn expired_and_foreign_references_never_become_network_targets() {
    let client = Arc::new(Pages::default());
    let reader = Reader::new(client.clone());
    let facts = ToolExecutionFacts::test_turn();
    let key = turn(&facts).unwrap();
    let other = (key.0.clone(), TurnId::new("other-turn").unwrap());
    let url = Url::parse(GUIDE).unwrap();
    let page = || {
        Document::Web(
            Snapshot::extract(
                url.clone(),
                &HttpResponse::new(
                    200,
                    vec![HttpHeader::new("content-type", "text/html")],
                    b"<a href='/next'>details</a>".to_vec(),
                ),
            )
            .unwrap(),
        )
    };
    let mut call = ToolCall {
        id: ToolCallId::new("call").unwrap(),
        name: ToolName::new(read::NAME).unwrap(),
        arguments: json!({"url":GUIDE}),
    };
    reader.prepare_with_facts(&call, &facts).await.unwrap();
    let saved = reader.remember(&key, url.clone(), page()).unwrap();
    let cached = reader.prepare_with_facts(&call, &facts).await.unwrap();
    assert!(cached.action().required_capabilities().is_empty());
    let section = Target::Url(Url::parse(&format!("{GUIDE}#details")).unwrap());
    let (action, fragment) = resolve(&[], &section).unwrap();
    assert!(matches!(action, Action::Fetch(ref target) if target == &url));
    assert_eq!(fragment.as_deref(), Some("details"));
    let (action, fragment) = resolve(std::slice::from_ref(&saved), &section).unwrap();
    assert!(matches!(action, Action::Cached(ref page) if Arc::ptr_eq(page, &saved)));
    assert_eq!(fragment.as_deref(), Some("details"));

    reader
        .turns
        .lock()
        .unwrap()
        .insert(other.clone(), Snapshots::default());
    let foreign = reader.remember(&other, url.clone(), page()).unwrap();
    call.arguments = json!({"ref_id":foreign.id, "link_id":1});
    assert!(reader.prepare_with_facts(&call, &facts).await.is_err());
    call.arguments = json!({"ref_id":saved.id, "link_id":2});
    assert!(reader.prepare_with_facts(&call, &facts).await.is_err());
    call.arguments = json!({"ref_id":saved.id, "link_id":1});
    let linked = reader.prepare_with_facts(&call, &facts).await.unwrap();
    assert_eq!(
        linked.action().network_target().unwrap().host(),
        "docs.example.org"
    );

    reader.finish_turn(&key.0, &key.1);
    assert!(reader.remember(&key, url.clone(), page()).is_err());
    assert!(reader.prepare_with_facts(&call, &facts).await.is_err());
    assert!(client.0.lock().unwrap().is_empty());
    reader.finish_turn(&key.0, &key.1);
    reader.finish_turn(&other.0, &other.1);
    assert!(reader.turns.lock().unwrap().is_empty());
}

#[tokio::test]
async fn production_transport_rejects_private_targets_and_live_policy_revocation() {
    let policy = OutboundNetworkPolicy::default();
    let client = public_client(policy.clone());
    let cancel = ash_async_utils::CancellationSource::new();
    let request = |url: &str| HttpRequest::new(HttpMethod::Get, url, vec![], vec![]).unwrap();
    for target in [
        "http://127.0.0.1/",
        "http://[::1]/",
        "http://169.254.169.254/",
    ] {
        let error = client
            .send_async(&request(target), &cancel.token(), None)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("non-public"), "{error}");
    }
    policy.update(ash_http_client::NetworkAccess::Hosts(Default::default()));
    let error = client
        .send_async(&request(GUIDE), &cancel.token(), None)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("blocked"), "{error}");
}

impl PageClient for Pages {
    fn pin(&self, _: &str, _: &[std::net::IpAddr]) -> Result<Arc<dyn HttpClient>, HttpClientError> {
        panic!("ordinary page reads must never use external DNS")
    }
}

struct SyntheticDns {
    lookups: Mutex<Vec<String>>,
    pinned: Arc<Pages>,
}
impl HttpClient for SyntheticDns {
    fn send_async<'a>(
        &'a self,
        request: &'a HttpRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if request.url() == GUIDE {
                return Err(HttpClientError::Connection(
                    HttpConnectionFailure::SyntheticDns,
                ));
            }
            assert_eq!(
                request.url(),
                "https://1.1.1.1/dns-query?name=docs.example.org&type=A"
            );
            assert_eq!(
                request.headers(),
                &[HttpHeader::new("accept", "application/dns-json")]
            );
            assert!(request.rejects_redirects() && request.body().is_empty());
            self.lookups.lock().unwrap().push(request.url().into());
            Ok(HttpResponse::new(
                200,
                vec![],
                serde_json::to_vec(&json!({
                    "Status":0, "TC":false, "Question":[{"name":"docs.example.org.", "type":1}],
                    "Answer":[{"type":5, "data":"cdn.example.org."}, {"type":1,"data":"1.0.0.1"}],
                }))
                .unwrap(),
            ))
        })
    }
}
impl PageClient for SyntheticDns {
    fn pin(
        &self,
        host: &str,
        addresses: &[std::net::IpAddr],
    ) -> Result<Arc<dyn HttpClient>, HttpClientError> {
        assert_eq!(host, "docs.example.org");
        assert_eq!(addresses, &["1.0.0.1".parse::<std::net::IpAddr>().unwrap()]);
        Ok(self.pinned.clone())
    }
}

struct DnsApproval(ActionApprovalDecision);
impl ToolInteractionService for DnsApproval {
    fn approve_network_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> ash_core::ToolInteractionFuture<'a, ActionApprovalDecision> {
        Box::pin(async move {
            assert_eq!(request.action().network_target().unwrap().host(), "1.1.1.1");
            assert!(request.action().summary().contains("docs.example.org"));
            assert!(!request.action().summary().contains("/guide"));
            Ok(self.0)
        })
    }
    fn request_user_input_async<'a>(
        &'a self,
        _: ash_protocol::RequestUserInput,
    ) -> ash_core::ToolInteractionFuture<'a, ash_core::ToolUserInputOutcome> {
        panic!("unexpected question")
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn synthetic_dns_requires_separate_review_and_keeps_the_original_destination() {
    let client = Arc::new(SyntheticDns {
        lookups: Mutex::default(),
        pinned: Arc::new(Pages::default()),
    });
    let reader = Reader::new(client.clone());
    let cancel = ash_async_utils::CancellationSource::new();
    let call = ToolCall {
        id: ToolCallId::new("lookup").unwrap(),
        name: ToolName::new(read::NAME).unwrap(),
        arguments: json!({"url":GUIDE}),
    };
    for decision in [
        ActionApprovalDecision::Decline,
        ActionApprovalDecision::ApproveOnce,
    ] {
        let result = reader
            .fetch(
                &call,
                Url::parse(GUIDE).unwrap(),
                &DnsApproval(decision),
                &cancel.token(),
            )
            .await;
        if decision == ActionApprovalDecision::Decline {
            assert!(matches!(result, Err(CoreError::Policy(_))));
            assert!(client.lookups.lock().unwrap().is_empty());
            assert!(client.pinned.0.lock().unwrap().is_empty());
        } else {
            assert_eq!(result.unwrap().url().as_str(), GUIDE);
            assert_eq!(client.lookups.lock().unwrap().len(), 1);
            assert_eq!(*client.pinned.0.lock().unwrap(), [GUIDE]);
        }
    }
}
