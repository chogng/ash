use super::*;

#[test]
fn processing_snapshot_tracks_owner_upload_limit_and_reused_id() {
    let service = PdfService::new(std::path::PathBuf::from("unused"));
    service.open(1, "doc", 4).unwrap();
    assert!(matches!(
        service.snapshot(1, "doc", 0, 4),
        Err(PdfError::Invalid)
    ));
    service.append(1, "doc", 0, b"data").unwrap();
    assert!(matches!(
        service.snapshot(2, "doc", 0, 4),
        Err(PdfError::NotFound)
    ));
    assert!(matches!(
        service.snapshot(1, "doc", 1, 4),
        Err(PdfError::Conflict)
    ));
    assert!(matches!(
        service.snapshot(1, "doc", 0, 3),
        Err(PdfError::Capacity)
    ));
    let (revision, bytes) = service.snapshot(1, "doc", 0, 4).unwrap();
    assert_eq!(bytes, b"data");
    revision.check().unwrap();
    service.close(1, "doc");
    service
        .open_from_reader(1, "doc", 4, b"more".as_slice())
        .unwrap();
    assert!(matches!(revision.check(), Err(PdfError::Cancelled)));
}

#[test]
fn imports_are_bounded_and_connection_owned() {
    let service = PdfService::new(std::path::PathBuf::from("unused"));
    service.open(1, "document", 4).unwrap();
    assert!(matches!(
        service.append(2, "document", 0, b"data"),
        Err(PdfError::NotFound)
    ));
    assert!(matches!(
        service.append(1, "document", 1, b"data"),
        Err(PdfError::Invalid)
    ));
    assert_eq!(service.append(1, "document", 0, b"data").unwrap(), 4);
    assert!(matches!(
        service.open(1, "document", 4),
        Err(PdfError::Conflict)
    ));
    assert!(matches!(
        service.read(1, "document", 1, false, None, 0, 4),
        Err(PdfError::Conflict)
    ));
    service.close_owner(1);
    assert!(matches!(
        service.read(1, "document", 0, false, None, 0, 4),
        Err(PdfError::NotFound)
    ));
}

#[test]
fn snapshot_import_checks_exact_size_and_discards_failed_uploads() {
    let service = PdfService::new(std::path::PathBuf::from("unused"));
    for bytes in [b"abc".as_slice(), b"abcde".as_slice()] {
        assert!(matches!(
            service.open_from_reader(1, "document", 4, bytes),
            Err(PdfError::Invalid)
        ));
    }
    service
        .open_from_reader(1, "document", 4, b"abcd".as_slice())
        .unwrap();
    assert!(matches!(
        service.read_page(2, "document", 0, 1, PdfOutput::Text, &|| false),
        Err(PdfError::NotFound)
    ));
    assert!(matches!(
        service.read_page(1, "document", 1, 1, PdfOutput::Image, &|| false),
        Err(PdfError::Conflict)
    ));
    assert!(matches!(
        service.read_page(1, "document", 0, 0, PdfOutput::Image, &|| false),
        Err(PdfError::Invalid)
    ));
    assert!(matches!(
        service.read_page(1, "document", 0, 1, PdfOutput::Text, &|| true),
        Err(PdfError::Cancelled)
    ));
    assert_eq!(
        service.read(1, "document", 0, false, None, 0, 4).unwrap(),
        (b"abcd".to_vec(), true)
    );
}
