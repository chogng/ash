use super::*;
use ash_plugin_host::protocol::ErrorCode;
use ash_plugin_host::protocol::HostMessage;

#[test]
fn incomplete_and_oversized_frames_never_reach_the_dispatcher() {
    let (events, input) = mpsc::sync_channel(1);
    for fragment in [vec![0], vec![5, 0, 0, 0], vec![5, 0, 0, 0, b'{']] {
        assert_eq!(
            read(fragment.as_slice(), &events).unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
    }
    let header = (1 + MAX_FRAME as u32).to_le_bytes();
    assert_eq!(
        read(&header[..], &events).unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
    assert!(matches!(input.try_recv(), Err(mpsc::TryRecvError::Empty)));
}

#[test]
fn frames_can_share_a_buffer_and_carry_escaped_data() -> io::Result<()> {
    let (events, input) = mpsc::sync_channel(2);
    let mut stream = Vec::new();
    let payload = br#"{"instance":5,"message":{"type":"close"}}"#;
    for _ in 0..2 {
        stream.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        stream.extend_from_slice(payload);
    }
    read(&stream[..], &events)?;
    for _ in 0..2 {
        let event = input.try_recv().unwrap();
        assert!(matches!(
            event,
            Event::Request(Packet {
                instance: 5,
                message: HostMessage::Close {}
            })
        ));
    }

    let (tx, rx) = mpsc::sync_channel(1);
    let expected = RuntimeMessage::Reply {
        id: 3,
        value: "λ\0\n".into(),
    };
    let actual = Packet {
        instance: 5,
        message: expected,
    };
    let json = serde_json::to_vec(&actual)?;
    Output(tx).send(5, &Allowance::default(), vec![actual.message])?;
    let mut bytes = Vec::new();
    write(&mut bytes, rx)?;
    let mut expected = (READY.len() as u32).to_le_bytes().to_vec();
    expected.extend_from_slice(READY);
    expected.extend_from_slice(&(json.len() as u32).to_le_bytes());
    expected.extend_from_slice(&json);
    assert_eq!(bytes, expected);
    Ok(())
}

#[test]
fn stalled_consumer_reserves_space_for_the_peer_and_both_close_notifications() -> io::Result<()> {
    let (tx, rx) = mpsc::sync_channel(MAX_IN_FLIGHT_TURNS + 3);
    let output = Output(tx);
    let slow = Allowance::default();
    for _ in 0..MAX_IN_FLIGHT_TURNS {
        assert!(output.send(0, &slow, vec![RuntimeMessage::Initialized {}])?);
    }
    assert!(!output.send(0, &slow, vec![])?);
    assert!(output.send(
        1,
        &Allowance::default(),
        vec![RuntimeMessage::Initialized {}]
    )?);
    output.closed(0, Some(ErrorCode::QuotaExceeded.into()))?;
    output.closed(1, None)?;
    drop(rx.recv().unwrap());
    assert!(output.send(0, &slow, vec![])?);
    Ok(())
}

pub(in crate::ui) fn capture_output() -> (Output, impl Fn() -> (u64, Vec<RuntimeMessage>)) {
    let (tx, replies) = mpsc::sync_channel(3);
    (Output(tx), move || {
        let batch = replies.try_recv().unwrap();
        (batch.instance, batch.messages)
    })
}
