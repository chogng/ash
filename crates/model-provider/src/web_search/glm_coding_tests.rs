use super::*;
use ash_async_utils::CancellationSource;
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[tokio::test]
async fn web_search_uses_only_the_advertised_prime_tool_over_mcp() {
    let (server, transport) = tokio::io::duplex(8192);
    let peer = tokio::spawn(async move {
        let (reader, mut writer) = tokio::io::split(server);
        let mut lines = BufReader::new(reader).lines();
        let mut calls = 0;
        while let Some(line) = lines.next_line().await.unwrap() {
            let request: Value = serde_json::from_str(&line).unwrap();
            let result = match request["method"].as_str().unwrap() {
                "initialize" => json!({
                    "protocolVersion":request["params"]["protocolVersion"],
                    "capabilities":{"tools":{}},
                    "serverInfo":{"name":"coding","version":"1"}
                }),
                "notifications/initialized" => continue,
                "tools/list" => json!({"tools":[
                    {"name":"other","inputSchema":{"type":"object","properties":{}}},
                    {"name":"webSearchPrime","inputSchema":{"type":"object","properties":{"search_query":{"type":"string"},"irrelevant":{"type":"string"}},"required":["search_query"]}}
                ]}),
                "tools/call" => {
                    assert_eq!(request["params"]["name"], "webSearchPrime");
                    assert_eq!(
                        request["params"]["arguments"],
                        json!({"search_query":"release notes"})
                    );
                    calls += 1;
                    let sources = json!([{"title":"News","link":"https://example.org/news","content":"Details"}]);
                    json!({"content":[{"type":"text","text":sources.to_string()}]})
                }
                method => panic!("unexpected MCP request {method}"),
            };
            let response = json!({"jsonrpc":"2.0","id":request["id"],"result":result});
            writer
                .write_all(format!("{response}\n").as_bytes())
                .await
                .unwrap();
        }
        calls
    });
    let client = RmcpClient::connect(transport, RmcpClientOptions::new("Ash", "test"))
        .await
        .unwrap();
    let request: WebSearchRequest =
        serde_json::from_value(json!({"search_query":[{"q":"release notes"}]})).unwrap();
    let operations = vec![
        SearchApi::Zai
            .operation(&request.search_query[0], 5, Utc::now().date_naive())
            .unwrap()
            .1,
    ];
    let result = run(
        &client,
        &request,
        SearchApi::Zai,
        operations,
        &CancellationSource::new().token(),
    )
    .await
    .unwrap();
    assert_eq!(result.results.len(), 1);
    assert_eq!(result.results[0].snippet, "Details");
    assert_eq!(result.results[0].url, "https://example.org/news");
    client.shutdown().await.unwrap();
    assert_eq!(peer.await.unwrap(), 1);
}

#[test]
fn rejects_unknown_schema_and_remote_errors() {
    let schema = json!({"properties":{"query":{"type":"string"}},"required":["query","token"]});
    assert!(arguments(schema.as_object().unwrap(), &json!({"search_query":"test"})).is_err());
    let remote: CallToolResult = serde_json::from_value(
        json!({"isError":true,"content":[{"type":"text","text":"sensitive details"}]}),
    )
    .unwrap();
    assert!(
        !entries(remote)
            .unwrap_err()
            .to_string()
            .contains("sensitive")
    );
    let result: CallToolResult = serde_json::from_value(json!({"content":[],"structuredContent":{"search_result":[{"url":"https://example.org","summary":"data"}]}})).unwrap();
    assert_eq!(entries(result).unwrap()[0]["summary"], "data");
}
