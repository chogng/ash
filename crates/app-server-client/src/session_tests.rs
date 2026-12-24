use super::*;

#[tokio::test]
async fn closing_session_does_not_block_on_a_full_event_channel() {
    let (sender, _receiver) = mpsc::channel(1);
    sender
        .send(AppServerEvent::ConnectionClosed(
            ConnectionCloseReason::DriverStopped,
        ))
        .await
        .unwrap();
    let closing = CancellationToken::new();
    closing.cancel();

    assert!(
        !send_event(
            &sender,
            AppServerEvent::ConnectionClosed(ConnectionCloseReason::Shutdown),
            &closing,
        )
        .await
    );
}
