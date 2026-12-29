//! Exercise the complete model -> reviewed tool -> frozen provider -> model path without live credentials.

use super::*;
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Default)]
struct SearchTransport {
    chat: AtomicUsize,
    searches: Mutex<Vec<String>>,
}

impl OperationClient for SearchTransport {
    fn execute_async<'a>(
        &'a self,
        request: &'a ClientRequest,
        _: &'a ash_client::CancellationToken,
        sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
    ) -> ash_client::OperationFuture<'a> {
        Box::pin(async move {
            let url = request.url();
            let payload: Value = serde_json::from_slice(request.body()).unwrap_or_default();
            if let Some(sink) = sink {
                assert!(url.ends_with("/chat/completions"), "{url}");
                let tools = payload["tools"].as_array().unwrap();
                assert_eq!(
                    tools
                        .iter()
                        .filter(|t| t["function"]["name"] == "web_search")
                        .count(),
                    1
                );
                let chunk = if self.chat.fetch_add(1, Ordering::SeqCst) == 0 {
                    json!({"choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"search","tool_calls":[{
                        "index":0,"id":"search-one","type":"function","function":{
                            "name":"web_search","arguments":json!({"search_query":[{"q":"release notes"}]}).to_string()
                        }
                    }]},"finish_reason":"tool_calls"}]})
                } else {
                    let messages = payload["messages"].to_string();
                    assert!(messages.contains("search-one"));
                    if url.contains("googleapis.com") {
                        assert!(messages.contains("direct display"));
                        assert!(
                            !messages.contains("private-widget")
                                && !messages.contains("private-answer")
                        );
                    } else {
                        assert!(messages.contains("provider-summary"), "{messages}");
                    }
                    json!({"choices":[{"index":0,"delta":{"content":"finished"},"finish_reason":"stop"}]})
                };
                sink.emit(format!("data: {chunk}\n\ndata: [DONE]\n\n").as_bytes())?;
                return Ok(ClientResponse::new(200, Vec::new(), Vec::new()));
            }
            let result = if url.ends_with(":countTokens") {
                json!({"totalTokens":42})
            } else if url.ends_with("/tokenizers/estimate-token-count") {
                json!({"data":{"total_tokens":42}})
            } else if url.ends_with("/tokenizer") {
                json!({"usage":{"total_tokens":42}})
            } else if url.ends_with("/models") {
                json!({"data":[]})
            } else if url.ends_with("/v1/tools/search")
                || url.ends_with(":generateContent")
                || url.ends_with("/web_search")
            {
                assert!(!payload.to_string().contains("private-context"));
                assert!(payload.to_string().contains("release notes"));
                self.searches.lock().unwrap().push(url.to_owned());
                if url.ends_with(":generateContent") {
                    json!({"candidates":[{
                        "content":{"parts":[{"text":"private-answer"}]},"finishReason":"STOP",
                        "groundingMetadata":{
                            "searchEntryPoint":{"renderedContent":"<a href=\"https://www.google.com/search?q=test\">private-widget</a>"},
                            "groundingChunks":[{"web":{"uri":"https://example.org/read","title":"Source"}}]
                        }
                    }]})
                } else if url.ends_with("/web_search") {
                    json!({"search_result":[{"title":"Source","link":"https://example.org/read","content":"provider-summary"}]})
                } else if url.starts_with("https://api.moonshot.ai/") {
                    json!({"search_results":[{"title":"Source","url":"https://example.org/read","snippet":"provider-summary"}]})
                } else {
                    json!({"results":[{"title":"Source","url":"https://example.org/read","summary":"provider-summary"}]})
                }
            } else {
                return Err(ClientError::InvalidRequest(format!(
                    "unexpected test request {url}"
                )));
            };
            Ok(ClientResponse::new(
                200,
                Vec::new(),
                result.to_string().into_bytes(),
            ))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_search_is_reviewed_before_dispatch_and_returns_only_the_expected_data() {
    for (provider, model, host, endpoint) in [
        (
            "deepseek",
            "deepseek-flash",
            "api.deepseek.com",
            "/v1/tools/search",
        ),
        (
            "google",
            "gemini-3.8-flash",
            "generativelanguage.googleapis.com",
            "/v1beta/models/gemini-3.8-flash:generateContent",
        ),
        ("kimi", "kimi-k3", "api.moonshot.ai", "/v1/tools/search"),
        ("zai", "glm-5.3", "api.z.ai", "/api/paas/v4/web_search"),
        (
            "bigmodel",
            "glm-5.3",
            "open.bigmodel.cn",
            "/api/paas/v4/web_search",
        ),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let mut runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
        runtime.secrets = Arc::new(
            ash_secrets::ProfileSecretStore::open(
                profile.path().join("secrets"),
                Arc::new(ash_secrets::UnavailableSecretStore),
            )
            .unwrap(),
        );
        let transport = Arc::new(SearchTransport::default());
        let server = open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(Arc::new(runtime))
                .with_codex_home(profile.path().join("codex"))
                .with_model_operation_client(transport.clone())
                .with_web_search_backend(Arc::new(UnusedSearchBackend))
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap();
        let mut connection = server.product_host_connection();
        let ids = std::cell::Cell::new(0);
        let rpc = async |connection: &mut ConnectionState, method: &str, params: Value| {
            ids.set(ids.get() + 1);
            let response = local_call(
                &server,
                connection,
                json!({"jsonrpc":"2.0","id":ids.get(),"method":method,"params":params}),
            )
            .await;
            assert!(response.get("error").is_none(), "{method}: {response}");
            response["result"].clone()
        };
        rpc(&mut connection,"initialize",json!({
            "clientInfo":{"name":"search-test","version":"1"},
            "capabilities":{"window":"agentWindow","agentInteractions":{"version":1,"kinds":["approval"]}}
        })).await;
        rpc(
            &mut connection,
            "secrets/storageMode/set",
            json!({"mode":"file"}),
        )
        .await;
        rpc(
            &mut connection,
            "provider/apiKey/set",
            json!({"connection":provider,"apiKey":"fixture-secret"}),
        )
        .await;
        let created = rpc(&mut connection,"session/create", json!({"commandId":"search-create","title":"Search test","access":"workspace","executionTarget":null})).await;
        let session = &created["session"]["sessionId"];
        let thread = &created["session"]["threads"][0]["threadId"];
        let id = ash_protocol::ThreadId::new(thread.as_str().unwrap()).unwrap();
        rpc(
            &mut connection,
            "session/thread/subscribe",
            json!({"sessionId":session,"threadId":thread,"afterSequence":0}),
        )
        .await;
        let sequence = server.threads().read_thread(&id).await.unwrap().sequence;
        rpc(&mut connection, "session/request",json!({"commandId":"search-turn","sessionId":session,"request":{
            "type":"startTurn","threadId":thread,"expectedSequence":sequence,
            "model":{"provider":provider,"model":model},"input":[{"type":"text","text":"Search for release notes. private-context"}]
        }})).await;
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        let mut approved = false;
        let mut offers = Vec::new();
        loop {
            let snapshot = server.threads().read_thread(&id).await.unwrap();
            let turn = snapshot.turns.last().unwrap();
            offers.extend(server.drain_notifications(&mut connection));
            if let Some(interaction) = &turn.pending_interaction
                && !approved
                && offers.iter().any(|notice| {
                    let notice: Value = serde_json::from_str(notice).unwrap();
                    notice["method"] == "agent/request"
                        && notice["params"]["interaction"]["requestId"]
                            == interaction.request_id.as_str()
                })
            {
                assert!(transport.searches.lock().unwrap().is_empty());
                let review = serde_json::to_string(&interaction.request).unwrap();
                assert!(
                    review.contains(host) && !review.contains("fixture-secret"),
                    "{review}"
                );
                rpc(&mut connection,"session/request",json!({"commandId":"search-approve","sessionId":session,"request":{
                    "type":"resolveInteraction","threadId":thread,"turnId":turn.turn_id,"expectedSequence":snapshot.sequence,
                    "requestId":interaction.request_id,"response":{"type":"approval","response":{"decision":"approveOnce"}}
                }})).await;
                approved = true;
            }
            if turn.status == ash_protocol::TurnStatus::Completed {
                assert!(approved, "missing approval for {provider}");
                assert_eq!(transport.chat.load(Ordering::SeqCst), 2);
                assert_eq!(
                    *transport.searches.lock().unwrap(),
                    [format!("https://{host}{endpoint}")]
                );
                let history = serde_json::to_string(&snapshot.items).unwrap();
                assert!(!history.contains("private-answer") && !history.contains("private-widget"));
                let source = json!({"sessionId":session,"threadId":thread,"turnId":turn.turn_id,"toolCallId":"search-one"});
                if provider == "google" {
                    // Neither a window without the subscription nor a wire client
                    // declaring a window can consume the live result.
                    for (mut other, subscribe) in [
                        (server.product_host_connection(), false),
                        (server.connection(), true),
                    ] {
                        rpc(
                            &mut other,
                            "initialize",
                            json!({
                                "clientInfo":{"name":"other","version":"1"},
                                "capabilities":{"window":"agentWindow"}
                            }),
                        )
                        .await;
                        if subscribe {
                            rpc(
                                &mut other,
                                "session/thread/subscribe",
                                json!({
                                    "sessionId":session,"threadId":thread,"afterSequence":0
                                }),
                            )
                            .await;
                        }
                        let denied =
                            rpc(&mut other, "extension/webSearch/take", source.clone()).await;
                        assert!(denied["answer"].is_null());
                        server.close_connection(other).await;
                    }
                }
                let result = rpc(&mut connection, "extension/webSearch/take", source.clone()).await;
                if provider == "google" {
                    assert!(history.contains("application/vnd.ash.google-search"));
                    assert_eq!(result["answer"]["text"], "private-answer");
                    assert!(
                        result["answer"]["suggestionsHtml"]
                            .as_str()
                            .unwrap()
                            .contains("private-widget")
                    );
                    assert!(
                        rpc(&mut connection, "extension/webSearch/take", source).await["answer"]
                            .is_null()
                    );
                } else {
                    assert!(result["answer"].is_null());
                    assert!(history.contains("provider-summary"));
                }
                break;
            }
            assert!(
                turn.status != ash_protocol::TurnStatus::Failed
                    && std::time::Instant::now() < deadline,
                "{provider} status {:?} failure {:?}, items {:?}",
                turn.status,
                turn.failure,
                snapshot.items
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        server.close_connection(connection).await;
    }
}
