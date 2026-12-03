use ash_protocol::ImageMediaType;
use std::time::Duration;
use std::time::Instant;

use super::AttachmentUploadContent;
use super::AttachmentUploadError;
use super::AttachmentUploads;
use super::MAX_ATTACHMENT_UPLOADS_PER_CONNECTION;

#[test]
fn uploads_are_sequential_connection_owned_and_exact_length() {
    let uploads = AttachmentUploads::default();
    let upload_id = uploads
        .start(
            7,
            AttachmentUploadContent::Image {
                media_type: ImageMediaType::Png,
            },
            4,
        )
        .unwrap();

    assert_eq!(
        uploads.write(8, &upload_id, 0, b"ab").unwrap_err(),
        AttachmentUploadError::NotOwner
    );
    assert_eq!(uploads.write(7, &upload_id, 0, b"ab").unwrap(), 2);
    assert_eq!(
        uploads.write(7, &upload_id, 0, b"cd").unwrap_err(),
        AttachmentUploadError::InvalidChunk
    );
    assert_eq!(uploads.write(7, &upload_id, 2, b"cd").unwrap(), 4);
    assert_eq!(uploads.take_complete(7, &upload_id).unwrap().bytes, b"abcd");
}

#[test]
fn closing_an_owner_discards_partial_uploads() {
    let uploads = AttachmentUploads::default();
    let content = AttachmentUploadContent::Image {
        media_type: ImageMediaType::Png,
    };
    let closed = uploads.start(7, content, 4).unwrap();
    let open = uploads.start(8, content, 4).unwrap();
    uploads.write(7, &closed, 0, b"ab").unwrap();
    uploads.write(8, &open, 0, b"ab").unwrap();
    uploads.release_owner(7);
    uploads.release_owner(7);

    assert_eq!(
        uploads.write(7, &closed, 2, b"cd").unwrap_err(),
        AttachmentUploadError::NotFound
    );
    assert_eq!(uploads.write(8, &open, 2, b"cd").unwrap(), 4);
    assert_eq!(uploads.take_complete(8, &open).unwrap().bytes, b"abcd");
}

#[test]
fn one_connection_cannot_create_unbounded_upload_sessions() {
    let uploads = AttachmentUploads::default();
    for _ in 0..MAX_ATTACHMENT_UPLOADS_PER_CONNECTION {
        uploads
            .start(
                7,
                AttachmentUploadContent::Image {
                    media_type: ImageMediaType::Png,
                },
                16 * 1024 * 1024,
            )
            .unwrap();
    }
    assert!(
        uploads
            .state
            .lock()
            .unwrap()
            .uploads
            .values()
            .all(|upload| upload.bytes.capacity() == 0)
    );

    assert_eq!(
        uploads
            .start(
                7,
                AttachmentUploadContent::Image {
                    media_type: ImageMediaType::Png,
                },
                1
            )
            .unwrap_err(),
        AttachmentUploadError::ResourceLimit
    );
}

#[test]
fn idle_uploads_expire_before_the_next_operation() {
    let uploads = AttachmentUploads::default();
    let upload_id = uploads
        .start(
            7,
            AttachmentUploadContent::Image {
                media_type: ImageMediaType::Png,
            },
            1,
        )
        .unwrap();
    uploads
        .state
        .lock()
        .unwrap()
        .uploads
        .get_mut(&upload_id)
        .unwrap()
        .last_activity = Instant::now() - Duration::from_secs(11 * 60);

    assert_eq!(
        uploads.take_complete(7, &upload_id).unwrap_err(),
        AttachmentUploadError::NotFound
    );
}
