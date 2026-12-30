use super::*;
use std::time::Instant;

fn frame(id: &str, value: u8) -> ScreenFrame {
    ScreenFrame {
        participant_id: "speaker".into(),
        track_id: id.into(),
        received_at: Instant::now(),
        width: 32,
        height: 16,
        rotation: 90,
        image: crate::ScreenImage::Rgba(vec![value; 32 * 16 * 4]),
    }
}

#[test]
fn slow_readers_get_only_latest_frames_and_removed_tracks_release_pixels() {
    let mut screens = ScreenTracks::default();
    screens.push(frame("one", 1));
    screens.push(frame("one", 2));
    screens.push(frame("two", 3));
    screens.remove("two");
    let (tracks, mut frames) = screens.take();
    assert_eq!(tracks, ["one"]);
    assert_eq!(frames.len(), 1);
    assert_eq!(frames.pop().unwrap().image.bytes()[0], 2);
    assert!(screens.take().1.is_empty());
    screens.remove_participant("speaker");
    assert!(screens.take().0.is_empty());
}

#[test]
fn stale_frames_expire_without_removing_their_tracks() {
    let mut screens = ScreenTracks::default();
    let mut stale = frame("stale", 1);
    stale.received_at -= MAX_FRAME_AGE + Duration::from_millis(1);
    screens.push(stale);
    let (tracks, frames) = screens.take();
    assert_eq!(tracks, ["stale"]);
    assert!(frames.is_empty());
    screens.push(frame("stale", 2));
    assert_eq!(screens.take().1.len(), 1);
}

#[test]
fn all_provider_formats_round_trip_through_the_media_channel() {
    let mut frame = frame("video", 80);
    for image in [
        crate::ScreenImage::Rgba(vec![4; 16]),
        crate::ScreenImage::Jpeg(vec![255, 216, 255, 217]),
        crate::ScreenImage::H264 {
            data: vec![0, 0, 1, 5],
            sequence: 5,
            key: true,
        },
    ] {
        frame.image = image;
        let wire = serde_json::to_value(&frame).unwrap();
        assert!(
            wire.get("rgba").is_some() || wire.get("jpeg").is_some() || wire.get("h264").is_some()
        );
        let restored: ScreenFrame = serde_json::from_value(wire).unwrap();
        assert_eq!(restored.image.bytes(), frame.image.bytes());
    }
}

#[test]
fn interdependent_frames_drain_in_order_and_cannot_grow_unbounded() {
    let mut screens = ScreenTracks::default();
    let video = |sequence| {
        let mut frame = frame("one", 0);
        frame.image = ScreenImage::H264 {
            data: vec![sequence as u8],
            key: sequence == 0,
            sequence,
        };
        frame
    };
    for i in 0..3 {
        screens.push(video(i));
    }
    let frames = screens.take().1;
    assert_eq!(
        frames
            .iter()
            .map(|f| f.image.bytes()[0])
            .collect::<Vec<_>>(),
        [0, 1, 2]
    );
    for i in 0..=MAX_ACCESS_UNITS {
        screens.push(video(i as u32));
    }
    let frames = screens.take().1;
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].image.bytes()[0], MAX_ACCESS_UNITS as u8);
    screens.push(video(42));
    screens.remove("one");
    assert!(screens.take().1.is_empty());
}
