use ash_livekit_host::backend::MediaRoom;
use ash_secrets::SecretValue;
use livekit_api::MediaPermissions;
use livekit_api::MediaService;
use livekit_client::AudioPublication;
use std::net::TcpListener;
use std::net::TcpStream;
use std::net::UdpSocket;
use std::process::Child;
use std::process::Command;
use std::process::Stdio;
use std::time::Duration;
use std::time::Instant;
use tokio::time::timeout;

struct Server {
    child: Child,
    _directory: tempfile::TempDir,
    service: MediaService,
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Server {
    fn start() -> Self {
        let executable = std::env::var_os("ASH_TEST_LIVEKIT_SERVER")
            .expect("set ASH_TEST_LIVEKIT_SERVER to the verified LiveKit executable");
        let directory = tempfile::tempdir().unwrap();
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let udp = UdpSocket::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let secret = "ash-test-livekit-secret-thirty-two-bytes";
        let config = directory.path().join("livekit.yaml");
        std::fs::write(&config, format!("port: {port}\nbind_addresses: [127.0.0.1]\nrtc:\n  udp_port: {udp}\n  tcp_port: 0\n  node_ip: 127.0.0.1\n  use_external_ip: false\n  enable_loopback_candidate: true\n  ips:\n    includes: [127.0.0.1/32]\nkeys:\n  ash-test: {secret}\nlogging:\n  level: error\n")).unwrap();
        let child = Command::new(executable)
            .arg("--config")
            .arg(&config)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let service = MediaService::new(
            &format!("ws://127.0.0.1:{port}"),
            &format!("http://127.0.0.1:{port}"),
            "ash-test".into(),
            SecretValue::new(secret.as_bytes().to_vec()),
        )
        .unwrap();
        let mut server = Self {
            child,
            _directory: directory,
            service,
        };
        let start = Instant::now();
        loop {
            assert!(
                server.child.try_wait().unwrap().is_none(),
                "LiveKit exited before listening"
            );
            if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "LiveKit startup timed out"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        server
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the pinned LiveKit Server executable"]
async fn real_room_transmits_audio_both_ways_and_enforces_listener_permissions() {
    let server = Server::start();
    server.service.create_room("audio-test").await.unwrap();
    let permissions = MediaPermissions {
        microphone: true,
        subscribe: true,
        screen: false,
    };
    let a_token = server
        .service
        .issue_join("audio-test", "alice", permissions)
        .unwrap();
    let b_token = server
        .service
        .issue_join("audio-test", "bob", permissions)
        .unwrap();
    let listener = server
        .service
        .issue_join(
            "audio-test",
            "listener",
            MediaPermissions {
                subscribe: true,
                ..Default::default()
            },
        )
        .unwrap();
    let mut alice = MediaRoom::connect(
        &a_token.server_url,
        a_token.token(),
        AudioPublication::Microphone,
    )
    .await
    .unwrap();
    let mut bob = MediaRoom::connect(
        &b_token.server_url,
        b_token.token(),
        AudioPublication::Agent,
    )
    .await
    .unwrap();
    let stats = alice.stats().await.unwrap();
    assert!(stats.publisher_reports > 0 || stats.subscriber_reports > 0);
    let observer = MediaRoom::connect(
        &listener.server_url,
        listener.token(),
        AudioPublication::SubscribeOnly,
    )
    .await
    .unwrap();
    assert!(observer.send_audio(&[0; 480]).await.is_err());
    assert!(alice.send_audio(&[0; 1]).await.is_err());
    let mut a_heard = 0;
    let mut b_heard = 0;
    let mut tick = tokio::time::interval(Duration::from_millis(10));
    for frame in 0..500 {
        tick.tick().await;
        let tone = |frequency: f64| -> Vec<i16> {
            (0..480)
                .map(|i| {
                    (((frame * 480 + i) as f64 * frequency * std::f64::consts::TAU / 48000.).sin()
                        * 6000.) as i16
                })
                .collect()
        };
        alice.send_audio(&tone(440.)).await.unwrap();
        bob.send_audio(&tone(880.)).await.unwrap();
        let (a, b) = tokio::join!(
            timeout(Duration::from_millis(2), alice.next_audio()),
            timeout(Duration::from_millis(2), bob.next_audio())
        );
        if let Ok(Some(audio)) = a {
            assert_eq!(audio.participant_id, "bob");
            if audio
                .samples
                .iter()
                .any(|sample| sample.unsigned_abs() > 500)
            {
                a_heard += 1;
            }
        }
        if let Ok(Some(audio)) = b {
            assert_eq!(audio.participant_id, "alice");
            if audio
                .samples
                .iter()
                .any(|sample| sample.unsigned_abs() > 500)
            {
                b_heard += 1;
            }
        }
        if a_heard >= 20 && b_heard >= 20 {
            break;
        }
    }
    assert!(
        a_heard >= 20,
        "Alice did not receive sustained decoded Bob audio: {a_heard}"
    );
    assert!(
        b_heard >= 20,
        "Bob did not receive sustained decoded Alice audio: {b_heard}"
    );
    alice.mute().unwrap();
    alice.unmute().unwrap();
    timeout(Duration::from_secs(5), async {
        let mut saw_mute = false;
        loop {
            match bob.next_event().await {
                Some(livekit_client::MediaEvent::TrackMuted { .. }) => saw_mute = true,
                Some(livekit_client::MediaEvent::TrackUnmuted { .. }) if saw_mute => break,
                Some(_) => {}
                None => panic!("Bob disconnected before observing Alice's mute sequence"),
            }
        }
    })
    .await
    .expect("Bob did not observe mute then unmute in order");
    alice.close().await.unwrap();
    bob.close().await.unwrap();
    observer.close().await.unwrap();
    server.service.delete_room("audio-test").await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the pinned LiveKit Server executable"]
async fn server_loss_closes_room_media_for_product_rejoin() {
    let mut server = Server::start();
    server.service.create_room("server-loss").await.unwrap();
    let ticket = server
        .service
        .issue_join(
            "server-loss",
            "listener",
            MediaPermissions {
                subscribe: true,
                ..Default::default()
            },
        )
        .unwrap();
    let mut room = MediaRoom::connect(
        &ticket.server_url,
        ticket.token(),
        AudioPublication::SubscribeOnly,
    )
    .await
    .unwrap();
    server.child.kill().unwrap();
    timeout(Duration::from_secs(10), async {
        loop {
            match room.next_event().await {
                Some(livekit_client::MediaEvent::Disconnected) | None => break,
                _ => {}
            }
        }
    })
    .await
    .expect("room media must close when its signaling server exits");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the pinned LiveKit Server executable"]
async fn three_speakers_keep_their_sources_and_muting_stops_only_one_source() {
    let server = Server::start();
    server.service.create_room("three-speakers").await.unwrap();
    let permissions = MediaPermissions {
        microphone: true,
        subscribe: true,
        screen: false,
    };
    let names = ["alice", "bob", "carol"];
    let frequencies = [440., 880., 1320.];
    let mut rooms = Vec::new();
    for name in names {
        let ticket = server
            .service
            .issue_join("three-speakers", name, permissions)
            .unwrap();
        rooms.push(
            MediaRoom::connect(
                &ticket.server_url,
                ticket.token(),
                AudioPublication::Microphone,
            )
            .await
            .unwrap(),
        );
    }
    let mut heard = [[0; 3]; 3];
    let mut after_mute = [[0; 3]; 3];
    let mut clock = tokio::time::interval(Duration::from_millis(10));
    for packet in 0..350 {
        clock.tick().await;
        if packet == 200 {
            rooms[0].mute().unwrap();
        }
        for (index, room) in rooms.iter().enumerate() {
            let samples: Vec<i16> = (0..480)
                .map(|i| {
                    (((packet * 480 + i) as f64 * frequencies[index] * std::f64::consts::TAU
                        / 48_000.)
                        .sin()
                        * 6000.) as i16
                })
                .collect();
            room.send_audio(&samples).await.unwrap();
        }
        for (index, room) in rooms.iter_mut().enumerate() {
            // Drain more than one source each tick, including control events through next_audio.
            for _ in 0..3 {
                if let Ok(Some(frame)) = timeout(Duration::from_millis(1), room.next_audio()).await
                {
                    let source = names
                        .iter()
                        .position(|name| *name == frame.participant_id)
                        .unwrap();
                    assert_ne!(source, index);
                    if tone_energy(&frame.samples, frequencies[source]) > 500. {
                        if packet < 200 {
                            heard[index][source] += 1;
                        }
                        if packet > 250 {
                            after_mute[index][source] += 1;
                        }
                    }
                }
            }
        }
    }
    for listener in 0..3 {
        for source in 0..3 {
            if listener == source {
                continue;
            }
            assert!(
                heard[listener][source] >= 20,
                "missing tone {source} at {listener}: {heard:?}"
            );
            if source == 0 {
                assert_eq!(
                    after_mute[listener][source], 0,
                    "muted source remained audible"
                );
            } else {
                assert!(
                    after_mute[listener][source] >= 10,
                    "muting Alice interrupted another source: {after_mute:?}"
                );
            }
        }
    }
    for room in rooms {
        room.close().await.unwrap();
    }
    server.service.delete_room("three-speakers").await.unwrap();
}

fn tone_energy(samples: &[i16], frequency: f64) -> f64 {
    let (mut real, mut imaginary) = (0., 0.);
    for (index, sample) in samples.iter().enumerate() {
        let phase = index as f64 * frequency * std::f64::consts::TAU / 48_000.;
        real += f64::from(*sample) * phase.cos();
        imaginary += f64::from(*sample) * phase.sin();
    }
    real.hypot(imaginary) / samples.len() as f64
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the pinned LiveKit Server executable"]
async fn static_window_reaches_late_viewer_and_closes_across_cancelled_polls() {
    use futures::FutureExt;
    use livekit_client::MediaEvent;
    use screen_capture::{
        CaptureError, CapturedFrame, DisplayInfo, ScreenCaptureSource, ScreenCaptureStream,
    };
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct Window {
        info: DisplayInfo,
        open: Arc<AtomicBool>,
    }
    struct Stream {
        open: Arc<AtomicBool>,
        _callback: Box<dyn Fn(CapturedFrame) + Send + Sync>,
    }
    impl ScreenCaptureStream for Stream {
        fn stop(&mut self) {
            self.open.store(false, Ordering::SeqCst);
        }
        fn is_active(&self) -> bool {
            self.open.load(Ordering::SeqCst)
        }
        fn error(&self) -> Option<String> {
            None
        }
    }
    impl ScreenCaptureSource for Window {
        fn info(&self) -> &DisplayInfo {
            &self.info
        }
        fn start_stream(
            &self,
            _: u32,
            callback: Box<dyn Fn(CapturedFrame) + Send + Sync>,
        ) -> Result<Box<dyn ScreenCaptureStream>, CaptureError> {
            callback(CapturedFrame::Rgba {
                width: 320,
                height: 180,
                stride: 320 * 4,
                data: vec![124; 320 * 180 * 4].into(),
                timestamp: Duration::ZERO,
            });
            Ok(Box::new(Stream {
                open: self.open.clone(),
                _callback: callback,
            }))
        }
    }

    let server = Server::start();
    server.service.create_room("static").await.unwrap();
    let grant = |name, screen| {
        server
            .service
            .issue_join(
                "static",
                name,
                MediaPermissions {
                    screen,
                    subscribe: true,
                    microphone: false,
                },
            )
            .unwrap()
    };
    let sender = grant("sender", true);
    let mut presenter = MediaRoom::connect(
        &sender.server_url,
        sender.token(),
        AudioPublication::SubscribeOnly,
    )
    .await
    .unwrap();
    let window = Window {
        info: screen_capture::mock::MockCaptureSource::new("static", 320, 180)
            .info()
            .clone(),
        open: Arc::new(AtomicBool::new(true)),
    };
    presenter
        .start_screen_share(&window, livekit_client::protocol::DEFAULT_SCREEN_FPS)
        .await
        .unwrap();
    // Only one capture is delivered. The viewer misses the initial keyframe.
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let receiver = grant("viewer", false);
    let mut viewer = MediaRoom::connect(
        &receiver.server_url,
        receiver.token(),
        AudioPublication::SubscribeOnly,
    )
    .await
    .unwrap();
    let id = timeout(Duration::from_secs(8), async {
        loop {
            if let MediaEvent::Video(frame) = viewer.next_event().await.unwrap() {
                break frame.track_id;
            }
        }
    })
    .await
    .expect("late viewer missed unchanged window");
    // Allow one refresh on the one-second boundary, but no periodic duplicate stream.
    let burst = timeout(Duration::from_millis(250), async {
        let mut count = 0;
        while count < 2 {
            if matches!(viewer.next_event().await.unwrap(), MediaEvent::Video(_)) {
                count += 1;
            }
        }
    })
    .await;
    assert!(
        burst.is_err(),
        "the publisher repeatedly encoded an idle desktop"
    );
    window.open.store(false, Ordering::SeqCst);
    // The host races event polling with audio requests. Drop every pending poll.
    timeout(Duration::from_secs(5), async {
        loop {
            if let Some(Some(MediaEvent::ScreenStopped { error })) =
                presenter.next_event().now_or_never()
            {
                assert_eq!(error, None);
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("window closure was lost when an event poll was cancelled");
    timeout(Duration::from_secs(5), async {
        loop {
            if let MediaEvent::TrackRemoved { track_id } = viewer.next_event().await.unwrap()
                && track_id == id
            {
                break;
            }
        }
    })
    .await
    .expect("closed window was still published");
    presenter.close().await.unwrap();
    viewer.close().await.unwrap();
    server.service.delete_room("static").await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the pinned LiveKit Server executable"]
async fn screen_share_transmits_decoded_frames_and_republishes_after_stop() {
    screen_share_round_trip(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the pinned LiveKit Server executable"]
async fn screen_share_forwards_annex_b_in_decode_order() {
    screen_share_round_trip(true).await;
}

async fn screen_share_round_trip(direct: bool) {
    let server = Server::start();
    server.service.create_room("screen-test").await.unwrap();
    let publisher = server
        .service
        .issue_join(
            "screen-test",
            "presenter",
            MediaPermissions {
                screen: true,
                subscribe: true,
                microphone: true,
            },
        )
        .unwrap();
    let listener = server
        .service
        .issue_join(
            "screen-test",
            "viewer",
            MediaPermissions {
                screen: false,
                subscribe: true,
                microphone: false,
            },
        )
        .unwrap();
    let mut presenter = MediaRoom::connect(
        &publisher.server_url,
        publisher.token(),
        AudioPublication::Microphone,
    )
    .await
    .unwrap();
    let mut viewer = livekit_client::MediaRoom::connect_with_video(
        std::path::Path::new(env!("CARGO_BIN_EXE_ash-livekit-client")),
        &listener.server_url,
        listener.token(),
        AudioPublication::SubscribeOnly,
        livekit_client::protocol::VideoOptions {
            h264: direct,
            binary: false,
        },
    )
    .await
    .unwrap();
    let mut previous_track = String::new();
    let windows = std::env::var("ASH_TEST_SCREEN_WINDOWS").ok();
    // Synthetic sources copy RGBA. Native windows pass surfaces directly to hardware.
    let target = if windows.is_some() {
        std::env::var("ASH_TEST_SCREEN_FPS")
            .map(|s| s.parse::<u32>().unwrap())
            .unwrap_or(livekit_client::protocol::DEFAULT_SCREEN_FPS)
    } else {
        30
    };
    let samples: Vec<i16> = (0..480)
        .map(|i| ((i as f64 * std::f64::consts::TAU / 96.).sin() * 6000.) as i16)
        .collect();
    for (index, (width, height)) in [(1280, 720), (1920, 1080)].into_iter().enumerate() {
        let source: Box<dyn screen_capture::ScreenCaptureSource> = match &windows {
            Some(ids) => {
                screen_capture::create_window_source(ids.split(',').nth(index).unwrap()).unwrap()
            }
            None => Box::new(screen_capture::mock::MockCaptureSource::new(
                "display", width, height,
            )),
        };
        assert_eq!((source.info().width, source.info().height), (width, height));
        presenter
            .start_screen_share(source.as_ref(), target)
            .await
            .unwrap();
        assert!(presenter.is_screen_sharing());
        let track = timeout(Duration::from_secs(15), async {
            let mut received = 0;
            let mut previous_sequence: Option<u32> = None;
            let mut reference = openh264::decoder::Decoder::new().unwrap();
            let mut heard = 0;
            let mut audio = tokio::time::interval(Duration::from_millis(10));
            audio.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            let hasher = std::collections::hash_map::RandomState::new();
            let mut different = std::collections::HashSet::new();
            let mut ages = Vec::new();
            let mut start = Instant::now();
            loop {
                let event = tokio::select! {
                    _ = audio.tick() => {
                        presenter.send_audio(&samples).await.unwrap();
                        continue;
                    }
                    event = viewer.next_event() => event.expect("viewer disconnected"),
                    event = presenter.next_event() => {
                        match event.expect("presenter disconnected") {
                            livekit_client::MediaEvent::ScreenStopped { error } => {
                                panic!("screen publication stopped: {error:?}");
                            }
                            livekit_client::MediaEvent::Disconnected => panic!("presenter disconnected"),
                            _ => continue,
                        }
                    }
                };
                if let livekit_client::MediaEvent::Audio(frame) = &event {
                    if frame.samples.iter().any(|s| s.unsigned_abs() > 500) {
                        heard += 1;
                    }
                }
                if let livekit_client::MediaEvent::Video(frame) = event {
                    assert_eq!(frame.participant_id, "presenter");
                    let arrived = Instant::now();
                    ages.push(arrived.saturating_duration_since(frame.received_at));
                    assert_eq!((frame.width, frame.height), (width, height));
                    if direct {
                        use openh264::formats::YUVSource;
                        let livekit_client::ScreenImage::H264 { data, key, sequence } = &frame.image else {
                            panic!("direct mode received an image")
                        };
                        if let Some(previous) = previous_sequence {
                            assert_eq!(previous.wrapping_add(1), *sequence);
                        } else if !key { continue; }
                        previous_sequence = Some(*sequence);
                        let image = reference.decode(data).unwrap().expect("decodable access unit");
                        assert_eq!(image.dimensions(), (width as usize, height as usize));
                    } else if received == 0 {
                        assert!(frame.image.bytes().starts_with(&[0xff, 0xd8]));
                        let image = image::load_from_memory(frame.image.bytes()).unwrap();
                        assert_eq!((image.width(), image.height()), (width, height));
                    }
                    if received == 0 {
                        start = arrived;
                        heard = 0;
                    }
                    different.insert(std::hash::BuildHasher::hash_one(&hasher, frame.image.bytes()));
                    received += 1;
                    if received == target * 3 + 1 {
                        let fps = f64::from(received - 1) / arrived.duration_since(start).as_secs_f64();
                        ages.sort_unstable();
                        let p95 = ages[ages.len() * 95 / 100];
                        let path = if direct { "Annex B + IPC, before desktop decode" } else { "decode + JPEG + IPC" };
                        eprintln!("Receive to client ({path}), p95 {p95:?}");
                        eprintln!("{width}x{height} received {fps:.2} fps, {} distinct images, {heard} audio packets", different.len());
                        assert!(heard > 180, "microphone stream stalled during screen sharing");
                        assert!(different.len() > target as usize, "screen image stopped changing");
                        assert!(fps >= 0.9 * f64::from(target), "screen playback too slow: {fps:.2} fps");
                        break frame.track_id;
                    }
                }
            }
        })
        .await
        .expect("no decoded screen frames");
        assert_ne!(track, previous_track);
        presenter.stop_screen_share().await.unwrap();
        assert!(!presenter.is_screen_sharing());
        timeout(Duration::from_secs(5), async {
            loop {
                if let Some(livekit_client::MediaEvent::TrackRemoved { track_id }) =
                    viewer.next_event().await
                {
                    if track_id == track {
                        break;
                    }
                }
            }
        })
        .await
        .expect("screen track was not removed");
        assert!(
            timeout(Duration::from_millis(250), async {
                loop {
                    if let Some(livekit_client::MediaEvent::Video(_)) = viewer.next_event().await {
                        break;
                    }
                }
            })
            .await
            .is_err(),
            "video survived unpublication"
        );
        previous_track = track;
    }
    presenter.close().await.unwrap();
    viewer.close().await.unwrap();
    server.service.delete_room("screen-test").await.unwrap();
}
