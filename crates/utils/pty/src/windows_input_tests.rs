use crate::WindowsTtyInputNormalizer;

#[test]
fn console_keys_are_independent_of_input_chunk_boundaries() {
    let input = "a\r\nb\n\n\r\r\n中é\x08\x03\x1b[D".as_bytes();
    for split in 0..=input.len() {
        let mut keys = WindowsTtyInputNormalizer::default();
        let mut wire = keys.normalize(&input[..split]);
        wire.extend(keys.normalize(&[]));
        wire.extend(keys.normalize(&input[split..]));
        assert_eq!(
            wire,
            "a\rb\r\r\r\r中é\x7f\x03\x1b[D".as_bytes(),
            "split {split}"
        );
    }
}
