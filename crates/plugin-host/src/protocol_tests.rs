use super::*;
use serde_json::json;

#[test]
fn requests_round_trip_with_strict_payloads() {
    let request = Packet {
        instance: u64::MAX,
        message: HostMessage::Dispatch {
            id: 0,
            export: "paint".into(),
            return_mode: ReturnMode::MaybeAsync,
        },
    };
    let wire = json!({
        "instance": u64::MAX, "message": {"type":"dispatch", "returnMode":"maybeAsync", "export":"paint", "id":0}
    });
    assert_eq!(serde_json::to_value(&request).unwrap(), wire);
    assert_eq!(
        serde_json::from_value::<Packet<HostMessage>>(wire).unwrap(),
        request
    );

    for bad in [
        json!({"type":"close","threadId":false}),
        json!({"type":"initialize","source":9}),
        json!({"type":"initialize","source":"","authority":"trusted"}),
        json!({"type":"dispatch","id":0,"returnMode":"async","export":"paint"}),
        json!({"type":"dispatch","id":0,"returnMode":"sync","export":"paint","authority":"trusted"}),
    ] {
        assert!(
            serde_json::from_value::<HostMessage>(bad.clone()).is_err(),
            "{bad}"
        );
    }
    assert!(
        serde_json::from_str::<Packet<HostMessage>>(
            r#"{"instance":1,"message":{"type":"close"},"threadId":3}"#
        )
        .is_err()
    );
}

#[test]
fn replies_reject_extra_fields_and_log_only_the_location_of_a_failure() {
    let raw = json!({"instance":0,"message":{
        "type":"error", "code":"execution_failed",
        "scriptError":{"message":"restricted name","line":12,"column":34,"truncated":true}
    }});
    let reply: Packet<RuntimeMessage> = serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(serde_json::to_value(&reply).unwrap(), raw);
    assert!(!format!("{reply:#?}").contains("restricted name"));

    for bad in [
        json!({"type":"initialized","id":0}),
        json!({"type":"closed","reason":"done"}),
        json!({"type":"pending","id":0,"value":1}),
        json!({"type":"reply","id":0,"value":"null","threadId":1}),
        json!({"type":"error","code":"executionFailed"}),
        json!({"type":"error","code":"invalid_program","scriptError":{"message":"oops","truncated":false,"path":"file"}}),
    ] {
        assert!(
            serde_json::from_value::<RuntimeMessage>(bad.clone()).is_err(),
            "{bad}"
        );
    }
}
