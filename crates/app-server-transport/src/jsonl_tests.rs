use crate::JsonlReader;
use crate::JsonlWriter;
use std::io::BufReader;
use std::io::Cursor;
use std::io::Read;

#[test]
fn rejects_an_unterminated_frame_before_reading_the_rest_of_the_stream() {
    struct Unending(usize);
    impl Read for Unending {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            self.0 += buffer.len();
            if self.0 > 64 {
                return Err(std::io::Error::other("reader consumed an oversized frame"));
            }
            buffer.fill(b'x');
            Ok(buffer.len())
        }
    }
    let mut reader = JsonlReader::new(BufReader::with_capacity(4, Unending(0)), 16);
    assert_eq!(
        reader.read_message().unwrap_err().kind(),
        std::io::ErrorKind::InvalidData
    );
}

#[test]
fn accepts_the_writers_exact_limit_and_keeps_following_frames() {
    let mut bytes = Vec::new();
    JsonlWriter::new(&mut bytes, 4)
        .write_message("1234")
        .unwrap();
    bytes.extend_from_slice(b"abcd\r\nlast");
    let mut reader = JsonlReader::new(Cursor::new(bytes), 4);
    assert_eq!(reader.read_message().unwrap().as_deref(), Some("1234"));
    assert_eq!(reader.read_message().unwrap().as_deref(), Some("abcd"));
    assert_eq!(reader.read_message().unwrap().as_deref(), Some("last"));
    assert!(reader.read_message().unwrap().is_none());
}

#[test]
fn rejects_oversized_and_invalid_utf8_frames() {
    for bytes in [b"12345\n".as_slice(), b"\xff\n".as_slice()] {
        let mut reader = JsonlReader::new(Cursor::new(bytes), 4);
        assert_eq!(
            reader.read_message().unwrap_err().kind(),
            std::io::ErrorKind::InvalidData
        );
    }
}

#[test]
fn buffered_frames_keep_limits_order_and_partial_input() {
    let mut reader = JsonlReader::new(
        BufReader::with_capacity(8, Cursor::new(b"a\nb\r\ncdef\n12345\n")),
        4,
    );
    assert!(reader.read_buffered_message().unwrap().is_none());
    assert_eq!(reader.read_message().unwrap().as_deref(), Some("a"));
    assert_eq!(
        reader.read_buffered_message().unwrap().as_deref(),
        Some("b")
    );
    assert!(reader.read_buffered_message().unwrap().is_none());
    assert_eq!(reader.read_message().unwrap().as_deref(), Some("cdef"));
    assert_eq!(
        reader.read_buffered_message().unwrap_err().kind(),
        std::io::ErrorKind::InvalidData
    );
}

#[test]
fn writer_keeps_frame_boundaries_across_short_vectored_writes() {
    use std::io::IoSlice;
    use std::io::Write;

    #[derive(Default)]
    struct Sink {
        data: Vec<u8>,
        writes: usize,
        flushes: usize,
    }
    impl Write for Sink {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            panic!("expected a vectored write")
        }

        fn write_vectored(&mut self, parts: &[IoSlice<'_>]) -> std::io::Result<usize> {
            self.writes += 1;
            if self.writes == 1 {
                return Err(std::io::ErrorKind::Interrupted.into());
            }
            let bytes = parts.iter().flat_map(|part| part.iter()).take(3);
            let start = self.data.len();
            self.data.extend(bytes);
            Ok(self.data.len() - start)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            self.flushes += 1;
            Ok(())
        }
    }
    let mut sink = Sink::default();
    let mut writer = JsonlWriter::new(&mut sink, 5);
    writer.write_message("hello").unwrap();
    writer.write_message("").unwrap();
    writer.write_message("{}").unwrap();
    assert!(writer.write_message("oversize").is_err());
    assert_eq!(sink.data, b"hello\n\n{}\n");
    assert_eq!(sink.writes, 5);
    assert_eq!(sink.flushes, 3);
}
