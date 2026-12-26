use super::*;
use ash_http_client::HttpClientConfig;
use ash_http_client::ProxyPolicy;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

#[test]
fn sandbox_target_binds_the_machine_port_and_origin() {
    let machine = "de305d54-75b4-431b-adb2-eb6b9e546014.west";
    let url = "https://de305d54-75b4-431b-adb2-eb6b9e546014--6080.west.adcproxy.io";
    assert!(private_target(url, 6080, machine).is_some());
    assert!(private_target(url, 6081, machine).is_none());
    assert!(private_target(url, 6080, &machine.replace("west", "east")).is_none());
    for suffix in [".invalid", "?q", "/path", "@other.test", "#fragment"] {
        assert!(private_target(&format!("{url}{suffix}"), 6080, machine).is_none());
    }
}

#[tokio::test]
async fn sandbox_relay_is_single_use_and_connection_scoped() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let echo = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
        while let Some(Ok(message)) = socket.next().await {
            if socket.send(message).await.is_err() {
                break;
            }
        }
    });
    let network = OutboundNetworkSnapshot::new(
        HttpClientConfig::new().with_proxy_policy(ProxyPolicy::Direct),
    )
    .unwrap();
    let (upstream, _) = WebSocketConnector::new(network)
        .connect(WebSocketRequest::new(format!("ws://{address}/"), vec![]).unwrap())
        .await
        .unwrap();
    let owner = Arc::new(Relays::default());
    let Reply::Opened { id, url } = owner.attach(upstream).await.unwrap() else {
        panic!()
    };
    let addr = url
        .strip_prefix("ws://")
        .unwrap()
        .split('/')
        .next()
        .unwrap();
    let connect = |path: String| async move {
        let mut request = path.into_client_request().unwrap();
        request
            .headers_mut()
            .insert("sec-websocket-protocol", "binary".parse().unwrap());
        tokio_tungstenite::client_async(request, TcpStream::connect(addr).await.unwrap()).await
    };
    assert!(connect(format!("ws://{addr}/wrong")).await.is_err());
    let (mut local, _) = connect(url.clone()).await.unwrap();
    Relays::default().close(&id);
    let data = Message::Binary(vec![1, 2, 3].into());
    local.send(data.clone()).await.unwrap();
    assert_eq!(
        timeout(Duration::from_secs(3), local.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        data
    );
    assert!(TcpStream::connect(addr).await.is_err());
    owner.close_all();
    timeout(Duration::from_secs(3), echo)
        .await
        .unwrap()
        .unwrap();
}
