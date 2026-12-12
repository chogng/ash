//! Backend-owned assembly of render-neutral Thread transcript entries.

mod accumulator;
mod live;
mod model;

pub use accumulator::TranscriptRevision;
pub use live::LiveThreadTranscripts;
pub use model::ThreadTranscriptChange;
pub use model::ThreadTranscriptEntry;
pub use model::ThreadTranscriptSnapshot;
pub use model::ThreadTranscriptTextAppend;
pub use model::ThreadTranscriptUpdateEnvelope;

#[cfg(test)]
#[path = "transcript_tests.rs"]
mod tests;
