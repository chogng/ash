use super::SpeechSpan;

#[test]
fn quiet_audio_flushes_once_speech_stops_and_excludes_idle_time() {
    let mut speech = SpeechSpan::default();
    let quiet = [12; 1600];
    for _ in 0..50 {
        assert!(!speech.observe(&quiet, 100));
    }
    assert!(!speech.observe(&[i16::MIN; 1600], 5100));
    for _ in 0..11 {
        assert!(!speech.observe(&quiet, 5200));
    }
    assert!(!speech.observe(&[200; 1600], 6300));
    for _ in 0..11 {
        assert!(!speech.observe(&quiet, 6400));
    }
    assert!(speech.observe(&quiet, 7500));
    assert_eq!(speech.bounds(100, 7500), (5100, 6300));
}

#[test]
fn below_threshold_recognition_preserves_the_decoder_interval() {
    let mut speech = SpeechSpan::default();
    assert!(!speech.observe(&[1; 1600], 1100));
    assert_eq!(speech.bounds(1000, 1100), (1000, 1100));
}
