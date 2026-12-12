use super::*;
use serde_json::json;

#[test]
fn dispatch_carries_only_the_call_and_instance_identifiers() {
    let packet = Packet {
        instance: 3,
        message: HostMessage::Dispatch {
            id: 7,
            export: "render".into(),
            return_mode: ReturnMode::MaybeAsync,
        },
    };
    let wire = serde_json::to_value(packet).unwrap();
    assert_eq!(
        wire,
        json!({
            "instance": 3,
            "message": {"type": "dispatch", "id": 7, "export": "render", "returnMode": "maybeAsync"}
        })
    );
    let mut unknown = wire.clone();
    unknown["threadId"] = json!(3);
    assert!(serde_json::from_value::<Packet<HostMessage>>(unknown).is_err());
    let mut unknown = wire;
    unknown["message"]["authority"] = json!("local");
    assert!(serde_json::from_value::<Packet<HostMessage>>(unknown).is_err());
    for message in [
        json!({"type":"close", "threadId":1}),
        json!({"type":"initialize", "source":false}),
        json!({"type":"dispatch", "id":1, "export":"render", "returnMode":"async"}),
    ] {
        assert!(
            serde_json::from_value::<HostMessage>(message.clone()).is_err(),
            "{message}"
        );
    }
}

#[test]
fn script_diagnostics_round_trip_without_appearing_in_debug_output() {
    let wire = json!({
        "instance": 3,
        "message": {
            "type": "error",
            "code": "execution_failed",
            "scriptError": {"message":"private detail", "line":1, "column":2, "truncated":false}
        }
    });
    let packet: Packet<RuntimeMessage> = serde_json::from_value(wire.clone()).unwrap();
    assert!(!format!("{packet:?}").contains("private detail"));
    assert_eq!(serde_json::to_value(packet).unwrap(), wire);
    for message in [
        json!({"type":"initialized","authority":"local"}),
        json!({"type":"closed","id":9}),
        json!({"type":"reply","id":1,"value":"ok","threadId":23}),
        json!({"type":"error","code":"executionFailed"}),
    ] {
        assert!(
            serde_json::from_value::<RuntimeMessage>(message.clone()).is_err(),
            "{message}"
        );
    }
}

#[test]
fn frame_limit_applies_in_both_directions() {
    use crate::framing;
    use tokio_util::bytes::Bytes;
    use tokio_util::bytes::BytesMut;
    use tokio_util::codec::Decoder;
    use tokio_util::codec::Encoder;

    let mut codec = framing::codec();
    let mut buffer = BytesMut::new();
    let largest = Bytes::from(vec![b'x'; framing::MAX_FRAME]);
    codec.encode(largest.clone(), &mut buffer).unwrap();
    assert_eq!(&buffer[..4], &1_048_576u32.to_le_bytes());
    assert_eq!(codec.decode(&mut buffer).unwrap().unwrap(), largest);
    let oversized = Bytes::from(vec![0; framing::MAX_FRAME + 1]);
    assert!(codec.encode(oversized, &mut buffer).is_err());
    assert!(buffer.is_empty());
    buffer.extend_from_slice(&1_048_577u32.to_le_bytes());
    assert_eq!(
        codec.decode(&mut buffer).unwrap_err().kind(),
        std::io::ErrorKind::InvalidData
    );
}
