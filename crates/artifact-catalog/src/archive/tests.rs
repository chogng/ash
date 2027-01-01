use super::*;
use std::io::Cursor;

fn part(path: &str, size: u64) -> Part {
    Part {
        path: path.to_string(),
        size,
    }
}

fn encode(data: &[u8], method: CompressionMethod) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(
        "payload",
        SimpleFileOptions::default().compression_method(method),
    )
    .unwrap();
    zip.write_all(data).unwrap();
    zip.finish().unwrap().into_inner()
}

#[test]
fn stored_and_external_deflate_payloads_preserve_order_and_lengths() {
    let parts = [
        part("artifact.json", 3),
        part("blocks/empty", 0),
        part("assets/photo", 5),
    ];
    let mut bytes = Cursor::new(Vec::new());
    pack(b"ashphoto".as_slice(), 8, &parts, &mut bytes).unwrap();
    let mut decoded = vec![];
    assert_eq!(unpack(bytes, &mut decoded).unwrap(), parts);
    assert_eq!(decoded, b"ashphoto");
    let external = encode(b"external", CompressionMethod::Deflated);
    assert_eq!(
        unpack(Cursor::new(external), io::sink()).unwrap(),
        [part("payload", 8)]
    );
}

#[test]
fn malformed_entries_and_expanding_payloads_are_rejected() {
    for path in [
        "", "../a", "a/..", "a//b", "C:/test", "/test", "a\\test", "a\0b", "a/./b",
    ] {
        assert!(validate(&[part(path, 0)], 0).is_err());
    }
    assert!(validate(&[part("image", 1), part("IMAGE", 1)], 2).is_err());
    assert!(validate(&[part("huge", MAX_BYTES + 1)], MAX_BYTES + 1).is_err());
    for actual in ["a", "abcd"] {
        assert!(
            pack(
                actual.as_bytes(),
                2,
                &[part("entry", 2)],
                Cursor::new(Vec::new())
            )
            .is_err()
        );
    }
    let original = encode(b"original", CompressionMethod::Stored);
    let offset = original.windows(8).position(|w| w == b"original").unwrap();
    for at in [30, offset] {
        let mut broken = original.clone();
        broken[at] ^= 1;
        assert!(unpack(Cursor::new(broken), io::sink()).is_err());
    }
    let amplified = encode(&vec![1; 1024 * 1024], CompressionMethod::Deflated);
    assert!(unpack(Cursor::new(amplified), io::sink()).is_err());
}
