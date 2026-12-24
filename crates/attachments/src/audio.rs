use crate::AttachmentError;
use crate::Attachments;
use ::audio::AudioFormat;
use ::audio::EncodedAudio;
use ash_protocol::AudioAttachmentRef;
use ash_protocol::AudioMediaType;

impl Attachments {
    /// Validates and encodes inline audio for a request without accessing attachment storage.
    pub fn prepare_audio_data_url(&self, url: &str) -> Result<String, AttachmentError> {
        ::audio::load_data_url(url)
            .map(|audio| audio.data_url())
            .map_err(|error| AttachmentError::InvalidAudio(error.to_string()))
    }

    /// Validates an inline audio upload and commits bytes before returning its reference.
    pub fn import_audio_data_url(&self, url: &str) -> Result<AudioAttachmentRef, AttachmentError> {
        let audio = ::audio::load_data_url(url)
            .map_err(|error| AttachmentError::InvalidAudio(error.to_string()))?;
        self.commit_audio(audio)
    }

    pub fn import_audio_bytes(
        &self,
        bytes: Vec<u8>,
        media_type: AudioMediaType,
    ) -> Result<AudioAttachmentRef, AttachmentError> {
        let audio = ::audio::load_bytes(bytes.into(), format_for_media_type(media_type))
            .map_err(|error| AttachmentError::InvalidAudio(error.to_string()))?;
        self.commit_audio(audio)
    }

    pub fn verify_audio(&self, reference: &AudioAttachmentRef) -> Result<(), AttachmentError> {
        self.read_audio(reference).map(|_| ())
    }

    /// Resolves a verified audio reference only for the outgoing model request.
    pub fn materialize_audio_data_url(
        &self,
        reference: &AudioAttachmentRef,
    ) -> Result<String, AttachmentError> {
        Ok(self.read_audio(reference)?.data_url())
    }

    fn commit_audio(&self, audio: EncodedAudio) -> Result<AudioAttachmentRef, AttachmentError> {
        let content_digest = self.store.put(audio.bytes().clone())?;
        Ok(AudioAttachmentRef {
            content_digest,
            media_type: match audio.format() {
                AudioFormat::Wav => AudioMediaType::Wav,
                AudioFormat::Mp3 => AudioMediaType::Mp3,
                AudioFormat::M4a => AudioMediaType::M4a,
                AudioFormat::WebM => AudioMediaType::WebM,
                AudioFormat::Ogg => AudioMediaType::Ogg,
            },
            encoded_bytes: audio.bytes().len() as u64,
            duration_ms: audio.duration_ms(),
        })
    }

    /// Reads stored audio and verifies its format, length, digest and duration.
    pub fn read_audio(
        &self,
        reference: &AudioAttachmentRef,
    ) -> Result<EncodedAudio, AttachmentError> {
        if reference.duration_ms == 0 || reference.duration_ms > ::audio::MAX_AUDIO_DURATION_MS {
            return Err(AttachmentError::Corrupt);
        }
        let bytes = self
            .store
            .read(&reference.content_digest, reference.encoded_bytes)?;
        Self::decode_audio(reference, bytes)
    }
    pub async fn materialize_audio_data_url_async(
        &self,
        reference: &AudioAttachmentRef,
    ) -> Result<String, AttachmentError> {
        if reference.duration_ms == 0 || reference.duration_ms > ::audio::MAX_AUDIO_DURATION_MS {
            return Err(AttachmentError::Corrupt);
        }
        let bytes = self
            .store
            .read_async(&reference.content_digest, reference.encoded_bytes)
            .await?;
        let reference = reference.clone();
        crate::service::process_media(move || {
            Self::decode_audio(&reference, bytes).map(|a| a.data_url())
        })
        .await
    }
    fn decode_audio(
        reference: &AudioAttachmentRef,
        bytes: std::sync::Arc<[u8]>,
    ) -> Result<EncodedAudio, AttachmentError> {
        let audio = ::audio::load_bytes(bytes, format_for_media_type(reference.media_type))
            .map_err(|_| AttachmentError::Corrupt)?;
        if audio.duration_ms() != reference.duration_ms {
            return Err(AttachmentError::Corrupt);
        }
        Ok(audio)
    }
}

fn format_for_media_type(media_type: AudioMediaType) -> AudioFormat {
    match media_type {
        AudioMediaType::Wav => AudioFormat::Wav,
        AudioMediaType::Mp3 => AudioFormat::Mp3,
        AudioMediaType::M4a => AudioFormat::M4a,
        AudioMediaType::WebM => AudioFormat::WebM,
        AudioMediaType::Ogg => AudioFormat::Ogg,
    }
}
