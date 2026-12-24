use super::*;
use crate::model_package::BUILTIN_MODELS;
use std::sync::Arc;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

type EventSink = Box<dyn Fn(DictationEvent) + Send + Sync>;

#[tokio::test]
async fn stopping_a_stalled_model_download_closes_the_connection_and_cleans_staging() {
    use std::time::Duration;
    use tokio::io::AsyncReadExt;

    let root = tempfile::tempdir().unwrap();
    // Hold the HTTPS proxy handshake open: cancellation must work without a response or body.
    let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let network = http_client::OutboundNetworkSnapshot::new(
        http_client::HttpClientConfig::new()
            .with_proxy_policy(http_client::ProxyPolicy::Explicit(format!(
                "http://{}",
                proxy.local_addr().unwrap()
            )))
            .with_timeouts(http_client::TransportTimeouts::new(
                http_client::Timeout::After(Duration::from_secs(5)),
                http_client::Timeout::Disabled,
                http_client::Timeout::Disabled,
                http_client::Timeout::After(Duration::from_secs(5)),
            )),
    )
    .unwrap();
    let manager = Arc::new(DictationManager::default());
    let (send, receive) = std::sync::mpsc::channel();
    manager
        .start(
            1,
            "downloading".into(),
            DictationRequest::Local(LocalDictationRequest {
                home: root.path().into(),
                media_network: test_media_network(),
                input_device: None,
                model_id: BUILTIN_MODELS[0].id.clone(),
                model_root: root.path().into(),
                audio_host: root.path().join("must-not-start-audio"),
                network,
            }),
            move |event| {
                send.send(event).unwrap();
            },
        )
        .await
        .unwrap();
    let (mut connection, _) = tokio::time::timeout(Duration::from_secs(5), proxy.accept())
        .await
        .unwrap()
        .unwrap();
    let mut headers = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !headers.ends_with(b"\r\n\r\n") {
            headers.push(connection.read_u8().await.unwrap());
        }
    })
    .await
    .unwrap();
    assert!(headers.starts_with(b"CONNECT modelscope.cn:443 "));
    let staging = root
        .path()
        .join(format!(".{}.installing", BUILTIN_MODELS[0].id));
    assert!(staging.join("encoder.onnx.download").is_file());

    let stopping = Arc::clone(&manager);
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), stopping.stop(1, "downloading"),)
            .await
            .expect("stop must not wait for the download timeout")
            .unwrap(),
        None
    );
    assert!(!manager.is_active());
    assert!(!staging.exists());
    assert!(!root.path().join(&BUILTIN_MODELS[0].id).exists());
    let events: Vec<_> = receive.try_iter().collect();
    assert_eq!(events.last(), Some(&DictationEvent::Ended { error: None }));
    assert!(
        !events
            .iter()
            .any(|event| matches!(event, DictationEvent::Transcript { .. }))
    );
    let mut remaining = Vec::new();
    tokio::time::timeout(
        Duration::from_secs(2),
        connection.read_to_end(&mut remaining),
    )
    .await
    .expect("the cancelled download must close its socket")
    .unwrap();
    assert!(remaining.is_empty());
    // The small lock file is retained, but its lock is released before stop acknowledges.
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(root.path().join(format!(".{}.lock", BUILTIN_MODELS[0].id)))
        .unwrap();
    lock.try_lock().unwrap();
    assert_eq!(lock.metadata().unwrap().len(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires ASH_TEST_DICTATION_MODEL_DIR and ASH_TEST_VOICE_HOST_PATH and a microphone"]
async fn real_microphone_capture_and_local_session_release_the_device() {
    use std::time::Duration;
    let directory = PathBuf::from(std::env::var("ASH_TEST_DICTATION_MODEL_DIR").unwrap());
    let executable = PathBuf::from(std::env::var("ASH_TEST_VOICE_HOST_PATH").unwrap())
        .canonicalize()
        .unwrap();
    // Inspect one real frame before running the production recognizer, without persisting audio.
    let mut audio = voice_host::AudioHost::spawn(&executable).await.unwrap();
    audio
        .start(voice_host::AudioConfig {
            rate: voice_host::SampleRate::Hz16000,
            direction: voice_host::Direction::Capture,
            processing: voice_host::Processing::Speech,
        })
        .await
        .unwrap();
    let capture = tokio::time::timeout(Duration::from_secs(10), audio.next_capture())
        .await
        .unwrap()
        .unwrap();
    assert!(!capture.samples.is_empty());
    audio.stop().await.unwrap();
    audio.close().await.unwrap();
    let (send, receive) = std::sync::mpsc::channel();
    let mut session = LocalSpeechSession::start(
        LocalDictationRequest {
            home: directory.parent().unwrap().into(),
            media_network: test_media_network(),
            input_device: None,
            model_id: directory.file_name().unwrap().to_str().unwrap().into(),
            model_root: directory.parent().unwrap().into(),
            audio_host: executable,
            network:
                http_client::OutboundNetworkSnapshot::new(http_client::HttpClientConfig::new())
                    .unwrap(),
        },
        LocalSpeechMode::Dictation,
        move |event| {
            send.send(event).unwrap();
        },
    )
    .unwrap();
    loop {
        let event = receive.recv_timeout(Duration::from_secs(30)).unwrap();
        assert!(
            !matches!(event, LocalSpeechEvent::Ended { .. }),
            "{event:?}"
        );
        if event == LocalSpeechEvent::Ready {
            break;
        }
    }
    session.stop().await.unwrap();
    let events = receive.try_iter().collect::<Vec<_>>();
    assert!(
        events
            .iter()
            .any(|event| matches!(event, LocalSpeechEvent::Utterance { .. }))
    );
    assert_eq!(
        events.last(),
        Some(&LocalSpeechEvent::Ended { error: None })
    );
}

struct TestRecognizer {
    sink: Arc<Mutex<Option<EventSink>>>,
    stops: Arc<AtomicUsize>,
}

struct TestSession(Arc<AtomicUsize>);

impl Recognizer for TestRecognizer {
    fn start(
        &self,
        _request: DictationRequest,
        _audio: Option<audio_input::AudioReceiver>,
        _cancellation: async_utils::CancellationToken,
        on_event: EventSink,
    ) -> Result<Box<dyn RecognitionSession>, String> {
        *self.sink.lock().unwrap() = Some(on_event);
        Ok(Box::new(TestSession(Arc::clone(&self.stops))))
    }
}

#[async_trait::async_trait]
impl RecognitionSession for TestSession {
    async fn stop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

fn manager() -> (
    DictationManager,
    Arc<Mutex<Option<EventSink>>>,
    Arc<AtomicUsize>,
) {
    let sink = Arc::new(Mutex::new(None));
    let stops = Arc::new(AtomicUsize::new(0));
    let recognizer = TestRecognizer {
        sink: Arc::clone(&sink),
        stops: Arc::clone(&stops),
    };
    (
        DictationManager {
            recognizer: Box::new(recognizer),
            active: Mutex::new(None),
        },
        sink,
        stops,
    )
}

fn request() -> DictationRequest {
    DictationRequest::Local(LocalDictationRequest {
        home: PathBuf::new(),
        media_network: test_media_network(),
        input_device: None,
        model_id: BUILTIN_MODELS[0].id.clone(),
        model_root: PathBuf::new(),
        audio_host: PathBuf::new(),
        network: http_client::OutboundNetworkSnapshot::new(http_client::HttpClientConfig::new())
            .unwrap(),
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_discards_late_transcripts_and_releases_only_the_owner() {
    let (manager, sink, stops) = manager();
    let events = Arc::new(Mutex::new(Vec::new()));
    let received = Arc::clone(&events);
    manager
        .start(1, "cancelled".into(), request(), move |event| {
            received.lock().unwrap().push(event)
        })
        .await
        .unwrap();
    assert!(manager.cancel(2, "cancelled").await.is_err());
    manager.cancel(1, "cancelled").await.unwrap();
    sink.lock().unwrap().as_ref().unwrap()(DictationEvent::Transcript {
        text: "discarded".into(),
        is_final: true,
    });
    assert!(events.lock().unwrap().is_empty());
    assert_eq!(stops.load(Ordering::SeqCst), 1);
    manager
        .start(2, "next".into(), request(), |_| {})
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_can_interrupt_a_worker_already_owned_by_stop() {
    struct BlockingRecognizer(tokio::sync::mpsc::UnboundedSender<()>);
    struct BlockingSession(
        async_utils::CancellationToken,
        tokio::sync::mpsc::UnboundedSender<()>,
    );
    impl Recognizer for BlockingRecognizer {
        fn start(
            &self,
            _request: DictationRequest,
            _audio: Option<audio_input::AudioReceiver>,
            token: async_utils::CancellationToken,
            _sink: EventSink,
        ) -> Result<Box<dyn RecognitionSession>, String> {
            Ok(Box::new(BlockingSession(token, self.0.clone())))
        }
    }
    #[async_trait::async_trait]
    impl RecognitionSession for BlockingSession {
        async fn stop(&mut self) {
            self.1.send(()).unwrap();
            tokio::time::timeout(std::time::Duration::from_secs(3), self.0.cancelled())
                .await
                .expect("cancel did not reach upload");
        }
    }
    let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
    let manager = Arc::new(DictationManager {
        recognizer: Box::new(BlockingRecognizer(send)),
        active: Mutex::new(None),
    });
    manager
        .start(1, "upload".into(), request(), |_| {})
        .await
        .unwrap();
    let stopping = Arc::clone(&manager);
    let stop = tokio::spawn(async move { stopping.stop(1, "upload").await });
    tokio::time::timeout(std::time::Duration::from_secs(3), receive.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(manager.cancel(2, "upload").await.is_err());
    manager.cancel(1, "upload").await.unwrap();
    assert_eq!(stop.await.unwrap().unwrap(), None);
    assert!(!manager.is_active());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_events_reach_the_owner_and_stop_releases_the_microphone() {
    let (manager, sink, stops) = manager();
    let received = Arc::new(Mutex::new(Vec::new()));
    let owner_events = Arc::clone(&received);
    manager
        .start(1, "first".into(), request(), move |event| {
            owner_events.lock().unwrap().push(event);
        })
        .await
        .unwrap();
    sink.lock().unwrap().as_ref().unwrap()(DictationEvent::Transcript {
        text: "hello".into(),
        is_final: false,
    });
    assert_eq!(
        *received.lock().unwrap(),
        vec![DictationEvent::Transcript {
            text: "hello".into(),
            is_final: false
        }]
    );
    assert_eq!(
        manager
            .start(2, "second".into(), request(), |_| {})
            .await
            .unwrap_err(),
        "The microphone is already in use for dictation"
    );
    assert_eq!(
        manager.stop(2, "first").await.unwrap_err(),
        "Dictation session not found"
    );
    manager.stop(1, "first").await.unwrap();
    assert_eq!(stops.load(Ordering::SeqCst), 1);
    manager
        .start(2, "second".into(), request(), |_| {})
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_a_connection_releases_only_its_own_session() {
    let (manager, _, stops) = manager();
    manager
        .start(1, "recording".into(), request(), |_| {})
        .await
        .unwrap();
    manager.close(2).await;
    assert_eq!(stops.load(Ordering::SeqCst), 0);
    manager.close(1).await;
    assert_eq!(stops.load(Ordering::SeqCst), 1);
    manager
        .start(2, "recording".into(), request(), |_| {})
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invalid_resource_id_never_starts_a_recognizer() {
    let (manager, sink, _) = manager();
    assert_eq!(
        manager
            .start(1, "bad/id".into(), request(), |_| {})
            .await
            .unwrap_err(),
        "Invalid dictation resource ID"
    );
    assert!(sink.lock().unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ended_recognition_releases_the_device_before_the_next_owner_starts() {
    let (manager, sink, stops) = manager();
    manager
        .start(1, "first".into(), request(), |_| {})
        .await
        .unwrap();
    sink.lock().unwrap().as_ref().unwrap()(DictationEvent::Ended { error: None });
    manager
        .start(2, "second".into(), request(), |_| {})
        .await
        .unwrap();
    assert_eq!(stops.load(Ordering::SeqCst), 1);
    assert_eq!(
        manager.stop(1, "first").await.unwrap_err(),
        "Dictation session not found"
    );
    manager.stop(2, "second").await.unwrap();
    assert_eq!(stops.load(Ordering::SeqCst), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_preserves_a_worker_failure_and_releases_the_session() {
    let (manager, sink, stops) = manager();
    manager
        .start(1, "first".into(), request(), |_| {})
        .await
        .unwrap();
    sink.lock().unwrap().as_ref().unwrap()(DictationEvent::Ended {
        error: Some("model download disconnected".into()),
    });
    assert_eq!(
        manager.stop(1, "first").await,
        Err("model download disconnected".into())
    );
    assert_eq!(stops.load(Ordering::SeqCst), 1);
    manager
        .start(1, "second".into(), request(), |_| {})
        .await
        .unwrap();
    manager.stop(1, "second").await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streamed_audio_is_private_bounded_and_drained_before_stop_returns() {
    struct StreamRecognizer;
    struct StreamSession(Option<tokio::task::JoinHandle<()>>);
    impl Recognizer for StreamRecognizer {
        fn start(
            &self,
            _request: DictationRequest,
            audio: Option<audio_input::AudioReceiver>,
            _cancellation: async_utils::CancellationToken,
            on_event: EventSink,
        ) -> Result<Box<dyn RecognitionSession>, String> {
            let mut audio = audio.expect("stream input");
            Ok(Box::new(StreamSession(Some(tokio::spawn(async move {
                let mut samples = Vec::new();
                while let Some(chunk) = audio.recv().await {
                    samples.extend(chunk);
                }
                on_event(DictationEvent::Transcript {
                    text: format!("{samples:?}"),
                    is_final: true,
                });
                on_event(DictationEvent::Ended { error: None });
            })))))
        }
    }
    #[async_trait::async_trait]
    impl RecognitionSession for StreamSession {
        async fn stop(&mut self) {
            self.0.take().unwrap().await.unwrap();
        }
    }
    let manager = DictationManager {
        recognizer: Box::new(StreamRecognizer),
        active: Mutex::new(None),
    };
    manager
        .start_stream(7, "pcm".into(), request(), |_| {})
        .await
        .unwrap();
    assert!(manager.push_audio(8, "pcm", vec![9]).is_err());
    manager.push_audio(7, "pcm", vec![1, 2]).unwrap();
    manager.push_audio(7, "pcm", vec![3]).unwrap();
    assert_eq!(
        manager.stop(7, "pcm").await.unwrap(),
        Some("[1, 2, 3]".into())
    );
    assert!(manager.push_audio(7, "pcm", vec![4]).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stalled_pcm_consumer_has_a_bounded_queue() {
    struct StalledRecognizer(Arc<Mutex<Option<audio_input::AudioReceiver>>>);
    impl Recognizer for StalledRecognizer {
        fn start(
            &self,
            _request: DictationRequest,
            audio: Option<audio_input::AudioReceiver>,
            _cancellation: async_utils::CancellationToken,
            _on_event: EventSink,
        ) -> Result<Box<dyn RecognitionSession>, String> {
            *self.0.lock().unwrap() = audio;
            Ok(Box::new(TestSession(Arc::new(AtomicUsize::new(0)))))
        }
    }
    let input = Arc::new(Mutex::new(None));
    let manager = DictationManager {
        recognizer: Box::new(StalledRecognizer(Arc::clone(&input))),
        active: Mutex::new(None),
    };
    manager
        .start_stream(7, "pcm".into(), request(), |_| {})
        .await
        .unwrap();
    for _ in 0..2048 {
        manager.push_audio(7, "pcm", vec![1]).unwrap();
    }
    assert!(manager.push_audio(7, "pcm", vec![2]).is_err());
    manager.cancel(7, "pcm").await.unwrap();
    assert!(!manager.is_active());
}

fn test_media_network() -> http_client::OutboundNetworkSnapshot {
    http_client::OutboundNetworkSnapshot::with_policy(
        http_client::HttpClientConfig::default(),
        http_client::OutboundNetworkPolicy::default(),
    )
    .unwrap()
}
