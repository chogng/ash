use super::*;
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_list_inclusion_exclusion_and_validation_are_applied_by_the_server() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let first = create_session(&server, &mut connection, 2, "saved-first").await;
    let second = create_session(&server, &mut connection, 3, "saved-second").await;
    let first = first["result"]["session"]["sessionId"].as_str().unwrap();
    let second = second["result"]["session"]["sessionId"].as_str().unwrap();
    for (index, (params, expected)) in [
        (json!({}), 2),
        (json!({"includedSessionIds":null}), 2),
        (
            json!({"search":"TASK","archived":false,"page":{"limit":1}}),
            1,
        ),
        (json!({"search":"no matching title"}), 0),
        (json!({"includedSessionIds":[]}), 0),
        (
            json!({"includedSessionIds":[second, first, "missing"], "excludedSessionIds":[first]}),
            1,
        ),
        (json!({"includedSessionIds":[second], "archived":true}), 0),
    ]
    .into_iter()
    .enumerate()
    {
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":index+10,"method":"session/list","params":params}),
        )
        .await;
        assert_eq!(
            response["result"]["sessions"].as_array().unwrap().len(),
            expected,
            "{response}"
        );
    }
    for (index, params) in [
        json!({"includedSessionIds":vec![first; 101]}),
        json!({"excludedSessionIds":vec![first; 101]}),
        json!({"includedSessionIds":[""]}),
        json!({"search":"  "}),
        json!({"search":"x".repeat(257)}),
        json!({"search":"task","includedSessionIds":[first]}),
    ]
    .into_iter()
    .enumerate()
    {
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":index+20,"method":"session/list","params":params}),
        )
        .await;
        assert_eq!(response["error"]["code"], -32602, "{response}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn voice_history_rpc_reads_acknowledged_records_without_a_live_voice_runtime() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = create_session(&server, &mut connection, 2, "voice-history").await;
    let session = created["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = ash_protocol::ThreadId::new(session).unwrap();
    let receipt = server
        .threads()
        .record_voice_transcript(
            &thread,
            ash_core::RecordVoiceTranscriptRequest {
                voice_session_id: "call".into(),
                media_epoch: 1,
                speaker: ash_protocol::VoiceTranscriptSpeaker::User,
                text: "persisted".into(),
                start_ms: 0,
                end_ms: 100,
            },
        )
        .await
        .unwrap();
    let response = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":3,"method":"session/thread/voice/history","params":{"sessionId":session,"threadId":session,"requiredSequence":receipt.sequence,"limit":10}}),
    ).await;
    assert_eq!(response["result"]["coverage"], "ready", "{response}");
    assert_eq!(
        response["result"]["entries"][0]["transcript"]["text"],
        "persisted"
    );
    let response = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,"method":"session/thread/voice/history","params":{"sessionId":"wrong","threadId":session,"limit":10}}),
    ).await;
    assert!(response.get("error").is_some(), "{response}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_usage_returns_one_summary_per_local_day_and_rejects_bad_windows() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let mut query = async |id: i32, days: Vec<u64>| {
        call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":"session/usage","params":{"dayBoundariesUnixMs": days}}),
        ).await
    };
    let hour = 3_600_000;
    assert_eq!(
        query(2, vec![0, 23 * hour, 48 * hour]).await["result"]["days"],
        json!([[], []])
    );
    for (i, boundaries) in [
        vec![],
        vec![0],
        vec![1, 1],
        vec![2, 1],
        vec![0, 48 * hour],
        (0..368).map(|day| day * 24 * hour).collect(),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(
            query(3 + i as i32, boundaries).await["error"]["code"],
            -32602
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_profile_hosts_can_clear_usage() {
    let server = server().await;
    for (mut connection, name, allowed) in [
        (server.connection(), "test", false),
        (server.product_host_connection(), "ash-cli", false),
        (server.product_host_connection(), "test", true),
    ] {
        let init = call(
            &server,
            &mut connection,
            json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"clientInfo":{"name":name,"version":"1"},"capabilities":{}}
            }),
        )
        .await;
        assert_eq!(init["result"]["capabilities"]["sessions"], true);
        let report = call(
            &server,
            &mut connection,
            json!({
                "jsonrpc":"2.0","id":2,"method":"session/usage/bySession",
                "params":{"dayBoundariesUnixMs":[0,86400000]}
            }),
        )
        .await;
        assert_eq!(
            report["result"],
            json!({"sessions":[],"canClear":allowed}),
            "{report}"
        );
        let response = call(
            &server,
            &mut connection,
            json!({
                "jsonrpc":"2.0","id":3,"method":"session/usage/clear","params":{}
            }),
        )
        .await;
        if allowed {
            assert_eq!(response["result"], json!({"removedCalls":0}), "{response}");
        } else {
            assert_eq!(response["error"]["code"], -32073, "{response}");
        }
    }
}
