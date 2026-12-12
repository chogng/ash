//! Both endpoints use the same framing, including the initial non-JSON greeting.

use tokio_util::codec::LengthDelimitedCodec;

pub const MAX_FRAME: usize = 1 << 20;

pub fn codec() -> LengthDelimitedCodec {
    LengthDelimitedCodec::builder()
        .length_field_type::<u32>()
        .little_endian()
        .max_frame_length(MAX_FRAME)
        .new_codec()
}

#[cfg(test)]
#[path = "framing_tests.rs"]
mod tests;
