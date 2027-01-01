use super::*;
use ash_async_utils::CancellationSource;

fn opened(uploads: &Uploads, owner: u64) {
    let fields = vec![Part {
        path: "artifact.json".into(),
        size: 2,
    }];
    uploads
        .start(owner, "transfer".into(), 2, Some(fields))
        .unwrap();
}

#[test]
fn connection_scopes_and_offsets_guard_private_transfers() {
    let uploads = Uploads::default();
    opened(&uploads, 1);
    assert!(uploads.start(1, "transfer".into(), 2, None).is_err());
    let add = |owner, offset, data| {
        uploads.append(owner, "transfer".into(), offset, STANDARD.encode(data))
    };
    assert!(add(2, 0, b"{}").is_err());
    assert!(add(1, 2, b"{}").is_err());
    assert!(add(1, 0, b"{}").is_ok());
    assert!(add(1, 0, b"{}").is_err());
    opened(&uploads, 2);
    uploads.disconnect(2);
    assert!(add(2, 0, b"{}").is_err());
    let token = CancellationSource::new().token();
    let output = uploads.finish(1, "transfer".into(), &token).unwrap();
    assert!(uploads.finish(1, "transfer".into(), &token).is_err());
    let mut unpacked = vec![];
    archive::unpack(output.file, &mut unpacked).unwrap();
    assert_eq!(unpacked, b"{}");
    assert!(uploads.jobs.lock().unwrap().is_empty());
}

#[test]
fn a_cancelled_or_truncated_upload_never_publishes_an_output() {
    let uploads = Uploads::default();
    let cancellation = CancellationSource::new();
    opened(&uploads, 1);
    assert!(
        uploads
            .finish(1, "transfer".into(), &cancellation.token())
            .is_err()
    );
    opened(&uploads, 1);
    uploads
        .append(1, "transfer".into(), 0, STANDARD.encode(b"{}"))
        .unwrap();
    let _ = cancellation.cancel();
    assert!(
        uploads
            .finish(1, "transfer".into(), &cancellation.token())
            .is_err()
    );
    assert!(uploads.jobs.lock().unwrap().is_empty());
}
