use super::codec;
use crate::protocol::HostMessage;
use crate::protocol::MAX_SOURCE;
use crate::protocol::Packet;
use tokio_util::bytes::Bytes;
use tokio_util::bytes::BytesMut;
use tokio_util::codec::Decoder;
use tokio_util::codec::Encoder;

#[test]
fn fully_escaped_source_fits_even_at_the_maximum_instance_number() {
    let bytes = serde_json::to_vec(&Packet {
        instance: u64::MAX,
        message: HostMessage::Initialize {
            source: "\0".repeat(MAX_SOURCE),
        },
    })
    .unwrap();
    let mut output = BytesMut::new();
    codec().encode(Bytes::from(bytes), &mut output).unwrap();
}

#[test]
fn frame_boundaries_are_checked_before_reading_the_body() {
    let mut decoder = codec();
    let mut encoded = BytesMut::new();
    let body = Bytes::from(vec![0x81; 1 << 20]);
    codec().encode(body.clone(), &mut encoded).unwrap();
    assert_eq!(&encoded[..4], &[0, 0, 16, 0]);
    let mut prefix = encoded.split_to(3);
    assert!(decoder.decode(&mut prefix).unwrap().is_none());
    prefix.unsplit(encoded);
    assert_eq!(decoder.decode(&mut prefix).unwrap(), Some(body.into()));
    assert!(prefix.is_empty());
    assert!(
        decoder
            .encode(Bytes::from(vec![0; (1 << 20) + 1]), &mut prefix)
            .is_err()
    );
    assert!(prefix.is_empty());
    prefix.extend_from_slice(&[1, 0, 16, 0]);
    assert_eq!(
        decoder.decode(&mut prefix).unwrap_err().kind(),
        std::io::ErrorKind::InvalidData
    );
}
