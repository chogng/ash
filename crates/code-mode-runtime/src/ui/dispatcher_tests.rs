use super::*;
use ash_plugin_host::protocol::ReturnMode;
use ash_plugin_host::protocol::RuntimeMessage;

#[test]
fn input_overload_discards_queued_calls_without_affecting_other_instances() -> io::Result<()> {
    let (events, _inbox) = mpsc::sync_channel(1);
    let (output, next_reply) = stdio::tests::capture_output();
    let mut dispatcher = Dispatcher::new(events, output);
    for instance in [1, 2] {
        dispatcher.accept(Packet {
            instance,
            message: HostMessage::Initialize {
                source: String::new(),
            },
        })?;
    }
    let dispatch = |instance| Packet {
        instance,
        message: HostMessage::Dispatch {
            id: 4,
            export: "run".into(),
            return_mode: ReturnMode::Sync,
        },
    };
    for _ in 0..MAX_IN_FLIGHT_TURNS {
        dispatcher.accept(dispatch(1))?;
    }
    assert_eq!(dispatcher.waiting.len(), 1);
    assert_eq!(dispatcher.waiting.front().unwrap().instance, 2);
    let (instance, rejected) = next_reply();
    assert_eq!(instance, 1);
    assert!(matches!(
        rejected.as_slice(),
        [
            RuntimeMessage::Error {
                code: ErrorCode::QuotaExceeded,
                ..
            },
            RuntimeMessage::Closed {}
        ]
    ));
    dispatcher.accept(dispatch(3))?;
    let (instance, closed) = next_reply();
    assert_eq!(instance, 3);
    assert!(matches!(
        closed.as_slice(),
        [
            RuntimeMessage::Error {
                code: ErrorCode::InstanceClosed,
                ..
            },
            RuntimeMessage::Closed {}
        ]
    ));
    assert_eq!(
        dispatcher
            .accept(Packet {
                instance: 1,
                message: HostMessage::Initialize {
                    source: String::new()
                }
            })
            .unwrap_err()
            .kind(),
        io::ErrorKind::InvalidData
    );
    Ok(())
}
