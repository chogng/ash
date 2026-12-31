use super::compress_comparison;
use super::working_file_resource;
use base64::Engine;
use flate2::read::ZlibDecoder;
use serde_json::json;
use std::io::Read;

#[test]
fn multi_diff_compresses_read_only_pairs_without_losing_utf8_boundaries() {
    let original = "λ😀\r\n".repeat(8192);
    let modified = "x\n".repeat(4096);
    let mut item = json!({
        "original":{"initialText":original,"readOnly":true,"encoding":"utf8bom"},
        "modified":{"initialText":modified,"readOnly":true}
    });
    compress_comparison(&mut item);
    assert!(item["original"].get("initialText").is_none());
    assert!(item["modified"].get("initialText").is_none());
    assert_eq!(item["original"]["encoding"], "utf8bom");
    let pair = &item["compressedTexts"];
    assert_eq!(pair["originalBytes"], original.len());
    assert_eq!(pair["modifiedBytes"], modified.len());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(pair["data"].as_str().unwrap())
        .unwrap();
    let mut text = String::new();
    ZlibDecoder::new(bytes.as_slice())
        .read_to_string(&mut text)
        .unwrap();
    assert_eq!(text, original + &modified);
}

#[test]
fn small_or_binary_comparisons_keep_their_original_inputs() {
    for value in [
        json!({"original":{"initialText":"a"},"modified":{"initialText":"b"}}),
        json!({"original":{"initialBytes":[0]},"modified":{"initialText":"x".repeat(65536)}}),
    ] {
        let mut item = value.clone();
        compress_comparison(&mut item);
        assert_eq!(item, value);
    }
}

#[test]
fn diff_open_file_retains_live_and_snapshot_working_resource_identity() {
    for resource in [
        "file:///work/main.ts",
        "file:///C:/work/space%20name.ts",
        "ash-remote://host/work/main.ts",
    ] {
        assert_eq!(
            working_file_resource(&json!({"resource": resource})).as_deref(),
            Some(resource)
        );
        let mut snapshot = url::Url::parse("git-change:/staged/main.ts").unwrap();
        snapshot.query_pairs_mut().append_pair("resource", resource);
        assert_eq!(
            working_file_resource(&json!({"resource": snapshot.as_str()})).as_deref(),
            Some(resource)
        );
    }
    assert_eq!(
        working_file_resource(&json!({"resource": "git-change:/missing"})),
        None
    );
    assert_eq!(
        working_file_resource(&json!({"resource": "not a URI"})),
        None
    );
}
