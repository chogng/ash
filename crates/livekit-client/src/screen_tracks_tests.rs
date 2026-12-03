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
        rgba: vec![value; 32 * 16 * 4],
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
    assert_eq!(frames.pop().unwrap().rgba[0], 2);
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
