use super::*;

#[test]
fn validates_each_supported_container_and_measures_audio_duration() {
    for (format, bytes) in [
        (
            AudioFormat::Wav,
            include_bytes!("../tests/fixtures/tone.wav").as_slice(),
        ),
        (
            AudioFormat::Mp3,
            include_bytes!("../tests/fixtures/tone.mp3").as_slice(),
        ),
        (
            AudioFormat::M4a,
            include_bytes!("../tests/fixtures/tone.m4a").as_slice(),
        ),
        (
            AudioFormat::WebM,
            include_bytes!("../tests/fixtures/tone.webm").as_slice(),
        ),
        (
            AudioFormat::Ogg,
            include_bytes!("../tests/fixtures/tone.ogg").as_slice(),
        ),
    ] {
        let audio =
            load_bytes(bytes.into(), format).unwrap_or_else(|error| panic!("{format:?}: {error}"));
        assert!(
            (950..=1200).contains(&audio.duration_ms()),
            "{format:?}: {}",
            audio.duration_ms()
        );
        assert_eq!(audio.bytes().as_ref(), bytes);
        assert_eq!(
            load_data_url(&audio.data_url()).unwrap().duration_ms(),
            audio.duration_ms()
        );
    }
}

#[test]
fn rejects_empty_oversized_corrupt_and_mislabelled_uploads() {
    assert!(matches!(
        load_bytes(Arc::from([]), AudioFormat::Wav),
        Err(AudioError::Size)
    ));
    assert!(matches!(
        load_bytes(vec![0; MAX_AUDIO_BYTES + 1].into(), AudioFormat::Wav),
        Err(AudioError::Size)
    ));
    assert!(load_bytes(Arc::from(b"not audio".as_slice()), AudioFormat::Wav).is_err());
    let wav = include_bytes!("../tests/fixtures/tone.wav");
    assert!(matches!(
        load_bytes(wav.as_slice().into(), AudioFormat::Mp3),
        Err(AudioError::Format)
    ));
    assert!(load_bytes(wav[..40].into(), AudioFormat::Wav).is_err());
}

#[test]
fn accepts_mime_aliases_and_rejects_non_inline_or_malformed_audio() {
    let audio = load_bytes(
        include_bytes!("../tests/fixtures/tone.wav")
            .as_slice()
            .into(),
        AudioFormat::Wav,
    )
    .unwrap();
    let alias = audio.data_url().replace("audio/wav", "audio/x-wav");
    assert_eq!(load_data_url(&alias).unwrap().data_url(), audio.data_url());
    for url in [
        "https://example.test/audio.wav",
        "data:audio/wav;base64,%%%",
        "data:audio/wav,raw",
        "data:audio/flac;base64,AA==",
        "data:audio/wav;charset=utf-8;base64,AA==",
    ] {
        assert!(load_data_url(url).is_err(), "{url}");
    }
}

#[test]
fn rejects_a_truncated_payload_and_excessive_playback_duration() {
    let wav = include_bytes!("../tests/fixtures/tone.wav");
    assert!(load_bytes(wav[..wav.len() / 2].into(), AudioFormat::Wav).is_err());
    let mut long = wav.to_vec();
    long[24..28].copy_from_slice(&1u32.to_le_bytes());
    long[28..32].copy_from_slice(&2u32.to_le_bytes());
    assert!(matches!(
        load_bytes(long.into(), AudioFormat::Wav),
        Err(AudioError::Duration)
    ));
}

#[test]
fn counts_all_aac_frames_and_rejects_incomplete_fragments() {
    // Remuxed tone.m4a with FFmpeg (-c copy -movflags empty_moov+default_base_moof
    // -frag_duration 400000). The 17 AAC frames each carry 1024 samples at 16 kHz.
    let file = include_bytes!("../tests/fixtures/fragmented.m4a");
    let audio = load_bytes(file.as_slice().into(), AudioFormat::M4a).unwrap();
    assert_eq!(audio.duration_ms(), 1088);
    for end in [
        file.len() - 1,
        file.windows(4).rposition(|w| w == b"mdat").unwrap() - 4,
    ] {
        assert!(load_bytes(file[..end].into(), AudioFormat::M4a).is_err());
    }
}

#[test]
fn measures_opus_from_frames_and_checks_packet_limits() {
    let file = include_bytes!("../tests/fixtures/tone.webm");
    assert_eq!(
        load_bytes(file.as_slice().into(), AudioFormat::WebM)
            .unwrap()
            .duration_ms(),
        1020
    );
    assert_eq!(duration::opus_packet_samples(&[0x19]).unwrap(), 5760);
    assert_eq!(duration::opus_packet_samples(&[0x83, 48]).unwrap(), 5760);
    assert_eq!(duration::opus_packet_samples(&[0x62]).unwrap(), 960);
    for data in [&[][..], &[3], &[3, 0], &[0x83, 49]] {
        assert!(duration::opus_packet_samples(data).is_err());
    }
}

#[test]
fn measures_streamed_pcm_without_changing_bytes() {
    let mut file = include_bytes!("../tests/fixtures/tone.wav").to_vec();
    file[4..8].fill(255);
    file[40..44].fill(255);
    let audio = load_bytes(file.clone().into(), AudioFormat::Wav).unwrap();
    assert_eq!(audio.duration_ms(), 1000);
    assert_eq!(audio.bytes().as_ref(), file);
    file.pop();
    assert!(load_bytes(file.clone().into(), AudioFormat::Wav).is_err());
    file.push(0);
    file[28] ^= 1;
    assert!(load_bytes(file.into(), AudioFormat::Wav).is_err());
}

#[test]
fn accepts_twenty_minutes_but_rejects_one_extra_pcm_frame() {
    let mut wav = include_bytes!("../tests/fixtures/tone.wav").to_vec();
    wav[24..28].copy_from_slice(&10u32.to_le_bytes());
    wav[28..32].copy_from_slice(&20u32.to_le_bytes());
    for frames in [12001u32, 12000] {
        wav.truncate(44 + frames as usize * 2);
        wav[4..8].copy_from_slice(&(36 + frames * 2).to_le_bytes());
        wav[40..44].copy_from_slice(&(frames * 2).to_le_bytes());
        let result = load_bytes(wav.clone().into(), AudioFormat::Wav);
        if frames == 12000 {
            assert_eq!(result.unwrap().duration_ms(), 1_200_000);
        } else {
            assert!(matches!(result, Err(AudioError::Duration)));
        }
    }
}
