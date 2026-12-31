use super::layout;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use serde_json::json;

fn video() -> Value {
    json!({
        "width": 720, "height": 480, "frameRate": 30, "syncCount": 1,
        "video": { "count": 30, "byteLength": 300, "description": "AUIAH//hAA==" }
    })
}

fn segment(value: &Value) -> Vec<u8> {
    STANDARD.decode(value.as_str().unwrap()).unwrap()
}

fn field(movie: &[u8], tag: &[u8; 4], offset: usize) -> u64 {
    let start = movie.windows(4).position(|part| part == tag).unwrap() + offset;
    u64::from_be_bytes(movie[start..start + 8].try_into().unwrap())
}

#[test]
fn web_layout_supports_large_tracks_and_rejects_invalid_metadata() {
    let reply = |value| {
        serde_json::to_value(layout(serde_json::from_value(value).unwrap()).unwrap()).unwrap()
    };
    let silent = reply(video());
    assert_eq!(segment(&silent["prefix"]).len(), 40);
    assert_eq!(silent["movie"].as_array().unwrap().len(), 3);

    let mut request = video();
    request["audio"] = json!({
        "track": {"count": 50, "byteLength": 500, "description": "EZA="},
        "sampleRate": 48000, "packetLength": 1024, "bitrate": 128000,
    });
    let video_bytes = 1_u64 << 32;
    request["video"]["byteLength"] = json!(video_bytes);
    let mut path = request.clone();
    path["outputPath"] = json!("forbidden");
    let mut short = request.clone();
    short["audio"]["track"]["count"] = json!(46);
    let mut overflow = request.clone();
    overflow["video"]["count"] = json!(u32::MAX);
    let mut invalid = request.clone();
    invalid["video"]["description"] = json!("!");
    for input in [path, short, overflow, invalid] {
        assert!(
            serde_json::from_value(input)
                .ok()
                .and_then(layout)
                .is_none()
        );
    }
    let result = reply(request);
    let header = segment(&result["prefix"]);
    assert_eq!(header.len(), 48);
    assert_eq!(field(&header, b"mdat", 4), video_bytes + 500 + 16);
    let parts = result["movie"].as_array().unwrap();
    assert_eq!(parts.len(), 4);
    let mut movie = segment(&parts[0]);
    for (slice, count) in parts[1..].iter().zip([1, 30, 50]) {
        movie.resize(movie.len() + 4 * count, 0);
        movie.extend(segment(slice));
    }
    assert_eq!(
        u32::from_be_bytes(movie[..4].try_into().unwrap()) as usize,
        movie.len()
    );
    assert_eq!(field(&movie, b"co64", 12), video_bytes + 48);
    assert_eq!(field(&movie, b"elst", 12), (30_000_u64 << 32) + 2112);
}
