use super::*;
use ash_async_utils::CancellationSource;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permissions;
use std::cell::Cell;
use std::sync::mpsc;
use std::thread;

const CONCURRENT_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[test]
fn filesystem_authorization_failures_keep_host_details_out_of_the_protocol() {
    use ash_file_system::FileSystemError;

    for (error, expected) in [
        (
            FileSystemError::OsPermissionDenied("private host path".into()),
            ExecError::PermissionDenied,
        ),
        (
            FileSystemError::ElevationDenied,
            ExecError::PermissionDenied,
        ),
        (FileSystemError::ElevationUnavailable, ExecError::Io),
        (FileSystemError::ElevationTimedOut, ExecError::Io),
        (FileSystemError::ElevationFailed, ExecError::Io),
        // This protocol has no cancellation error; a cancelled write did not publish.
        (FileSystemError::Cancelled, ExecError::Conflict),
        (FileSystemError::WriteOutcomeUnknown, ExecError::Io),
    ] {
        assert_eq!(file_error(error), expected);
    }
}

struct Fixture {
    root: tempfile::TempDir,
    files: LocalFileSystem,
    dir: Dir,
    transfers: FileTransfers,
}
impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let dir = Dir::open_local(root.path()).unwrap();
        let files = LocalFileSystem::new(Grant::for_environment(
            dir.clone(),
            GrantSource::HostConfiguration,
            Permissions::new([Permission::ReadFiles, Permission::WriteFiles]),
        ));
        Self {
            root,
            files,
            dir,
            transfers: Default::default(),
        }
    }
    fn request(&self, request: Request) -> Result<Response, Error> {
        match request {
            Request::FileRead {
                path,
                offset,
                expected_revision,
            } => self
                .transfers
                .read(&self.files, &path, offset, expected_revision.as_deref())
                .map(Response::File)
                .map_err(Error::Remote),
            Request::FileReadRelease { path, revision } => self
                .transfers
                .release_read(&path, &revision)
                .map(|()| Response::FileReadReleased)
                .map_err(Error::Remote),
            request => self
                .transfers
                .write(&self.files, request, "fixture")
                .map(Response::FileWrite)
                .map_err(Error::Remote),
        }
    }
    fn begin(&self, id: &str, bytes: &[u8], condition: WriteCondition) {
        assert!(matches!(
            self.request(Request::FileWriteBegin {
                operation_id: id.into(),
                path: "file".into(),
                total_bytes: bytes.len() as u64,
                content_revision: ash_file_system::file_revision(bytes),
                condition,
            })
            .unwrap(),
            Response::FileWrite(FileWriteState::Uploading { next_offset: 0 })
        ));
    }
}
fn payload(size: usize) -> Vec<u8> {
    (0..size).map(|index| (index % 256) as u8).collect()
}

#[test]
fn full_size_binary_file_uses_bounded_frames_and_one_revision() {
    let fixture = Fixture::new();
    let original = payload(MAX_FILE_BYTES);
    std::fs::write(fixture.root.path().join("file"), &original).unwrap();
    let count = Cell::new(0);
    let content = read_file(
        |request| {
            let response = fixture.request(request)?;
            let mut wire = Vec::new();
            crate::transport::write_frame(&mut wire, &response).unwrap();
            assert!(wire.len() <= exec_server_protocol::MAX_FRAME_BYTES);
            count.set(count.get() + 1);
            Ok(response)
        },
        "file",
        &CancellationSource::new().token(),
    )
    .unwrap();
    assert_eq!(count.get(), MAX_FILE_BYTES / MAX_FILE_CHUNK_BYTES);
    assert_eq!(content.bytes, original);
    assert_eq!(content.revision, ash_file_system::file_revision(&original));
}

#[test]
fn changing_a_file_between_ranges_fails_the_whole_read() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.root.path().join("file"),
        payload(MAX_FILE_CHUNK_BYTES + 1),
    )
    .unwrap();
    let calls = Cell::new(0);
    let result = read_file(
        |request| {
            let is_range = matches!(request, Request::FileRead { .. });
            let response = fixture.request(request)?;
            if is_range && calls.get() == 0 {
                std::fs::write(
                    fixture.root.path().join("file"),
                    payload(MAX_FILE_CHUNK_BYTES + 2),
                )
                .unwrap();
            }
            if is_range {
                calls.set(calls.get() + 1);
            }
            Ok(response)
        },
        "file",
        &CancellationSource::new().token(),
    );
    assert!(matches!(result, Err(Error::Remote(ExecError::Conflict))));
    assert_eq!(
        calls.get(),
        1,
        "a conflicting range does not return partial contents"
    );
}

#[test]
fn read_snapshot_is_reused_even_when_an_external_writer_restores_timestamps() {
    let fixture = Fixture::new();
    let path = fixture.root.path().join("file");
    let original = payload(MAX_FILE_CHUNK_BYTES * 3);
    std::fs::write(&path, &original).unwrap();
    let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
    let changed = Cell::new(false);
    let content = read_file(
        |request| {
            let response = fixture.request(request)?;
            if !changed.replace(true) {
                std::fs::write(&path, vec![0; original.len()]).unwrap();
                std::fs::File::options()
                    .write(true)
                    .open(&path)
                    .unwrap()
                    .set_times(std::fs::FileTimes::new().set_modified(modified))
                    .unwrap();
            }
            Ok(response)
        },
        "file",
        &CancellationSource::new().token(),
    )
    .unwrap();
    assert_eq!(content.bytes, original);
    assert!(fixture.transfers.reads.lock().unwrap().is_empty());
}

#[test]
fn cancellation_releases_a_read_snapshot_before_the_next_range() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.root.path().join("file"),
        payload(MAX_FILE_CHUNK_BYTES + 1),
    )
    .unwrap();
    let cancellation = CancellationSource::new();
    let releases = Cell::new(0);
    let result = read_file(
        |request| {
            if matches!(request, Request::FileReadRelease { .. }) {
                releases.set(releases.get() + 1);
            }
            let response = fixture.request(request)?;
            cancellation.cancel();
            Ok(response)
        },
        "file",
        &cancellation.token(),
    );
    assert!(matches!(result, Err(Error::Cancelled(_))));
    assert_eq!(releases.get(), 1);
    assert!(fixture.transfers.reads.lock().unwrap().is_empty());
}

#[test]
fn abandoned_read_snapshots_have_a_bounded_capacity_and_expire() {
    let fixture = Fixture::new();
    let bytes = payload(MAX_FILE_BYTES);
    for index in 0..7 {
        let path = format!("file-{index}");
        std::fs::write(fixture.root.path().join(&path), &bytes).unwrap();
        let result = fixture.transfers.read(&fixture.files, &path, 0, None);
        if index < 6 {
            assert!(result.is_ok());
        } else {
            assert_eq!(result.unwrap_err(), ExecError::Busy);
        }
    }
    let mut reads = fixture.transfers.reads.lock().unwrap();
    expire_reads(&mut reads, Instant::now() + READ_LIFETIME);
    assert!(reads.is_empty());
    drop(reads);
    assert!(
        fixture
            .transfers
            .read(&fixture.files, "file-6", 0, None)
            .is_ok()
    );
}

#[test]
fn slow_snapshot_open_leaves_other_reads_available_and_reserves_capacity() {
    let fixture = Fixture::new();
    std::fs::write(fixture.root.path().join("slow"), b"slow file").unwrap();
    std::fs::write(fixture.root.path().join("fast"), b"fast file").unwrap();
    thread::scope(|scope| {
        let (entered, opening) = mpsc::sync_channel(0);
        let (resume, unblocked) = mpsc::channel();
        let fixture = &fixture;
        let slow = scope.spawn(move || {
            fixture.transfers.read_chunk(
                "slow",
                0,
                None,
                || {
                    entered.send(()).unwrap();
                    unblocked.recv().unwrap();
                    fixture
                        .files
                        .read_file_snapshot(Path::new("slow"), MAX_FILE_BYTES)
                        .map_err(file_error)
                },
                |_| unreachable!("new read must load a snapshot"),
            )
        });
        opening.recv_timeout(CONCURRENT_REQUEST_TIMEOUT).unwrap();
        assert_eq!(
            fixture.transfers.read_budget.try_lock().unwrap().bytes,
            MAX_FILE_BYTES
        );
        let reservations = (1..MAX_READ_BYTES / MAX_FILE_BYTES)
            .map(|_| ReadReservation::reserve(&fixture.transfers.read_budget).unwrap())
            .collect::<Vec<_>>();
        assert!(matches!(
            ReadReservation::reserve(&fixture.transfers.read_budget),
            Err(ExecError::Busy)
        ));
        drop(reservations);
        let (finished, result) = mpsc::channel();
        scope.spawn(move || {
            finished
                .send(fixture.transfers.read(&fixture.files, "fast", 0, None))
                .unwrap();
        });
        let fast = result.recv_timeout(CONCURRENT_REQUEST_TIMEOUT);
        resume.send(()).unwrap();
        assert_eq!(fast.unwrap().unwrap().bytes, b"fast file");
        assert_eq!(slow.join().unwrap().unwrap().bytes, b"slow file");
        assert_eq!(fixture.transfers.read_budget.lock().unwrap().records, 0);
    });
}

#[test]
fn released_snapshot_is_not_restored_by_an_in_flight_range() {
    let fixture = Fixture::new();
    let bytes = payload(MAX_FILE_CHUNK_BYTES * 3);
    std::fs::write(fixture.root.path().join("file"), &bytes).unwrap();
    let first = fixture
        .transfers
        .read(&fixture.files, "file", 0, None)
        .unwrap();
    thread::scope(|scope| {
        let (entered, validating) = mpsc::sync_channel(0);
        let (resume, unblocked) = mpsc::channel();
        let fixture = &fixture;
        let revision = first.revision.as_str();
        let continuation = scope.spawn(move || {
            fixture.transfers.read_chunk(
                "file",
                MAX_FILE_CHUNK_BYTES as u64,
                Some(revision),
                || unreachable!("range must use its cached snapshot"),
                |snapshot| {
                    entered.send(()).unwrap();
                    unblocked.recv().unwrap();
                    fixture
                        .files
                        .validate_file_snapshot(Path::new("file"), snapshot)
                        .map_err(file_error)
                },
            )
        });
        validating.recv_timeout(CONCURRENT_REQUEST_TIMEOUT).unwrap();
        let (finished, result) = mpsc::channel();
        scope.spawn(move || {
            finished
                .send(fixture.transfers.release_read("file", revision))
                .unwrap();
        });
        let released = result.recv_timeout(CONCURRENT_REQUEST_TIMEOUT);
        let reserved = fixture.transfers.read_budget.try_lock().unwrap().bytes;
        resume.send(()).unwrap();
        released.unwrap().unwrap();
        assert_eq!(reserved, bytes.len());
        assert_eq!(
            continuation.join().unwrap().unwrap().bytes,
            bytes[MAX_FILE_CHUNK_BYTES..MAX_FILE_CHUNK_BYTES * 2]
        );
        assert!(fixture.transfers.reads.lock().unwrap().is_empty());
        assert_eq!(fixture.transfers.read_budget.lock().unwrap().records, 0);
    });
}

#[test]
fn slow_commit_does_not_block_other_uploads_and_shares_one_receipt() {
    let fixture = Fixture::new();
    fixture.begin("slow", b"once", WriteCondition::MissingOrEmpty);
    fixture
        .request(Request::FileWriteChunk {
            operation_id: "slow".into(),
            offset: 0,
            bytes: b"once".to_vec(),
        })
        .unwrap();
    let upload = Arc::clone(&fixture.transfers.uploads.lock().unwrap()["slow"]);
    thread::scope(|scope| {
        let filesystem = fixture.dir.directory().lock_writes().unwrap();
        let fixture = &fixture;
        let commit = scope.spawn(move || {
            fixture.request(Request::FileWriteCommit {
                operation_id: "slow".into(),
            })
        });
        let started = Instant::now();
        {
            // Expiry briefly locks progress under the table lock. Only publication
            // holds progress while another request can access the table.
            let mut uploads = loop {
                if let Ok(uploads) = fixture.transfers.uploads.try_lock()
                    && matches!(upload.progress.try_lock(), Err(TryLockError::WouldBlock))
                {
                    break uploads;
                }
                assert!(
                    started.elapsed() < CONCURRENT_REQUEST_TIMEOUT,
                    "commit did not reach publication with the upload table unlocked"
                );
                thread::yield_now();
            };
            assert_eq!(
                expire_uploads(&mut uploads, Instant::now() + UPLOAD_LIFETIME),
                4
            );
        }
        let duplicate = scope.spawn(move || {
            fixture.request(Request::FileWriteCommit {
                operation_id: "slow".into(),
            })
        });
        let status = scope.spawn(move || {
            fixture.request(Request::FileWriteStatus {
                operation_id: "slow".into(),
            })
        });
        let (finished, result) = mpsc::channel();
        scope.spawn(move || {
            fixture.begin("fast", b"unrelated", WriteCondition::MissingOrEmpty);
            finished
                .send(fixture.request(Request::FileWriteChunk {
                    operation_id: "fast".into(),
                    offset: 0,
                    bytes: b"unrelated".to_vec(),
                }))
                .unwrap();
        });
        let fast = result.recv_timeout(CONCURRENT_REQUEST_TIMEOUT);
        drop(filesystem);
        assert!(matches!(
            fast.unwrap().unwrap(),
            Response::FileWrite(FileWriteState::Uploading { next_offset: 9 })
        ));
        for request in [commit, duplicate, status] {
            assert!(matches!(
                request.join().unwrap().unwrap(),
                Response::FileWrite(FileWriteState::Committed { revision })
                    if revision == ash_file_system::file_revision(b"once")
            ));
        }
        assert_eq!(
            std::fs::read(fixture.root.path().join("file")).unwrap(),
            b"once"
        );
    });
}

#[test]
fn chunks_do_not_publish_and_two_writers_cannot_commit_the_same_revision() {
    let fixture = Fixture::new();
    std::fs::write(fixture.root.path().join("file"), b"old").unwrap();
    let revision = ash_file_system::file_revision(b"old");
    for id in ["first", "second"] {
        fixture.begin(
            id,
            b"new",
            WriteCondition::ExpectedRevision(revision.clone()),
        );
        fixture
            .request(Request::FileWriteChunk {
                operation_id: id.into(),
                offset: 0,
                bytes: b"new".to_vec(),
            })
            .unwrap();
        assert_eq!(
            std::fs::read(fixture.root.path().join("file")).unwrap(),
            b"old"
        );
    }
    let first = fixture
        .request(Request::FileWriteCommit {
            operation_id: "first".into(),
        })
        .unwrap();
    assert!(matches!(
        first,
        Response::FileWrite(FileWriteState::Committed { .. })
    ));
    assert!(matches!(
        fixture
            .request(Request::FileWriteCommit {
                operation_id: "second".into()
            })
            .unwrap(),
        Response::FileWrite(FileWriteState::Rejected {
            error: ExecError::Conflict
        })
    ));
    std::fs::write(fixture.root.path().join("file"), b"later edit").unwrap();
    assert_eq!(
        serde_json::to_value(
            fixture
                .request(Request::FileWriteCommit {
                    operation_id: "first".into()
                })
                .unwrap()
        )
        .unwrap(),
        serde_json::to_value(first).unwrap()
    );
    assert_eq!(
        std::fs::read(fixture.root.path().join("file")).unwrap(),
        b"later edit",
        "a repeated commit returns its receipt without writing again"
    );
}

#[test]
fn incomplete_out_of_order_duplicate_and_aborted_uploads_never_publish() {
    let fixture = Fixture::new();
    fixture.begin("upload", &[1, 2, 3], WriteCondition::MissingOrEmpty);
    for request in [
        Request::FileWriteCommit {
            operation_id: "upload".into(),
        },
        Request::FileWriteChunk {
            operation_id: "upload".into(),
            offset: 1,
            bytes: vec![1],
        },
        Request::FileWriteChunk {
            operation_id: "upload".into(),
            offset: 0,
            bytes: vec![1; 4],
        },
    ] {
        assert!(matches!(
            fixture.request(request),
            Err(Error::Remote(ExecError::Conflict))
        ));
    }
    fixture
        .request(Request::FileWriteChunk {
            operation_id: "upload".into(),
            offset: 0,
            bytes: vec![1],
        })
        .unwrap();
    assert!(matches!(
        fixture.request(Request::FileWriteChunk {
            operation_id: "upload".into(),
            offset: 0,
            bytes: vec![1]
        }),
        Err(Error::Remote(ExecError::Conflict))
    ));
    assert!(matches!(
        fixture
            .request(Request::FileWriteAbort {
                operation_id: "upload".into()
            })
            .unwrap(),
        Response::FileWrite(FileWriteState::Aborted)
    ));
    assert!(matches!(
        fixture
            .request(Request::FileWriteCommit {
                operation_id: "upload".into()
            })
            .unwrap(),
        Response::FileWrite(FileWriteState::Aborted)
    ));
    assert!(!fixture.root.path().join("file").exists());
}

#[test]
fn lost_commit_response_queries_the_receipt_without_repeating_a_mutation() {
    let fixture = Fixture::new();
    let commits = Cell::new(0);
    let statuses = Cell::new(0);
    write_file(
        |request| {
            let commit = matches!(request, Request::FileWriteCommit { .. });
            if matches!(request, Request::FileWriteStatus { .. }) {
                statuses.set(statuses.get() + 1);
            }
            let response = fixture.request(request)?;
            if commit {
                commits.set(commits.get() + 1);
                std::fs::write(fixture.root.path().join("file"), b"later edit").unwrap();
                return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof).into());
            }
            Ok(response)
        },
        "upload",
        "file",
        b"committed",
        WriteCondition::MissingOrEmpty,
        &CancellationSource::new().token(),
    )
    .unwrap();
    assert_eq!((commits.get(), statuses.get()), (1, 1));
    assert_eq!(
        std::fs::read(fixture.root.path().join("file")).unwrap(),
        b"later edit"
    );
}

#[test]
fn a_lost_chunk_response_does_not_repeat_or_commit() {
    let fixture = Fixture::new();
    let chunks = Cell::new(0);
    let commits = Cell::new(0);
    let result = write_file(
        |request| {
            let chunk = matches!(request, Request::FileWriteChunk { .. });
            if matches!(request, Request::FileWriteCommit { .. }) {
                commits.set(commits.get() + 1);
            }
            let response = fixture.request(request)?;
            if chunk {
                chunks.set(chunks.get() + 1);
                return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof).into());
            }
            Ok(response)
        },
        "upload",
        "file",
        &payload(MAX_FILE_CHUNK_BYTES + 1),
        WriteCondition::MissingOrEmpty,
        &CancellationSource::new().token(),
    );
    assert!(matches!(result, Err(Error::FileNotPublished(_))));
    assert_eq!((chunks.get(), commits.get()), (1, 0));
    assert!(!fixture.root.path().join("file").exists());
}

#[test]
fn cancellation_aborts_an_upload_before_publication() {
    let fixture = Fixture::new();
    let cancellation = CancellationSource::new();
    let result = write_file(
        |request| {
            let chunk = matches!(request, Request::FileWriteChunk { .. });
            let response = fixture.request(request)?;
            if chunk {
                cancellation.cancel();
            }
            Ok(response)
        },
        "upload",
        "file",
        &payload(MAX_FILE_CHUNK_BYTES + 1),
        WriteCondition::MissingOrEmpty,
        &cancellation.token(),
    );
    assert!(matches!(result, Err(Error::Cancelled(_))));
    assert!(!fixture.root.path().join("file").exists());
    assert!(matches!(
        fixture
            .request(Request::FileWriteStatus {
                operation_id: "upload".into()
            })
            .unwrap(),
        Response::FileWrite(FileWriteState::Aborted)
    ));
}

#[test]
fn capacity_is_reserved_before_upload_and_expiry_releases_it() {
    let fixture = Fixture::new();
    for index in 0..6 {
        fixture.begin(
            &format!("upload-{index}"),
            &payload(MAX_FILE_BYTES),
            WriteCondition::MissingOrEmpty,
        );
    }
    assert!(matches!(
        fixture.request(Request::FileWriteBegin {
            operation_id: "seventh".into(),
            path: "file".into(),
            total_bytes: MAX_FILE_BYTES as u64,
            content_revision: ash_file_system::file_revision(&payload(MAX_FILE_BYTES)),
            condition: WriteCondition::MissingOrEmpty
        }),
        Err(Error::Remote(ExecError::Busy))
    ));
    {
        let mut uploads = fixture.transfers.uploads.lock().unwrap();
        assert_eq!(
            expire_uploads(&mut uploads, Instant::now() + UPLOAD_LIFETIME),
            0
        );
        assert!(
            uploads.values().all(|upload| matches!(
                upload.progress.lock().unwrap().state,
                UploadState::Aborted
            ))
        );
    }
    fixture.begin(
        "seventh",
        &payload(MAX_FILE_BYTES),
        WriteCondition::MissingOrEmpty,
    );
}

#[test]
fn empty_files_and_the_size_boundary_follow_the_same_contract() {
    let fixture = Fixture::new();
    let cancellation = CancellationSource::new().token();
    write_file(
        |request| fixture.request(request),
        "empty",
        "file",
        b"",
        WriteCondition::MissingOrEmpty,
        &cancellation,
    )
    .unwrap();
    let empty = read_file(|request| fixture.request(request), "file", &cancellation).unwrap();
    assert!(empty.bytes.is_empty());
    assert_eq!(empty.revision, ash_file_system::file_revision(b""));
    assert!(matches!(
        write_file(
            |request| fixture.request(request),
            "oversized",
            "file",
            &payload(MAX_FILE_BYTES + 1),
            WriteCondition::MissingOrEmpty,
            &cancellation
        ),
        Err(Error::Remote(ExecError::InvalidInput))
    ));
}

#[test]
fn upload_content_and_identity_are_fixed_before_any_publication() {
    let fixture = Fixture::new();
    fixture.begin("upload", b"expected", WriteCondition::MissingOrEmpty);
    assert!(matches!(
        fixture.request(Request::FileWriteBegin {
            operation_id: "upload".into(),
            path: "file".into(),
            total_bytes: 8,
            content_revision: ash_file_system::file_revision(b"changed!"),
            condition: WriteCondition::MissingOrEmpty,
        }),
        Err(Error::Remote(ExecError::Conflict))
    ));
    fixture
        .request(Request::FileWriteChunk {
            operation_id: "upload".into(),
            offset: 0,
            bytes: b"changed!".to_vec(),
        })
        .unwrap();
    assert!(matches!(
        fixture
            .request(Request::FileWriteCommit {
                operation_id: "upload".into()
            })
            .unwrap(),
        Response::FileWrite(FileWriteState::Rejected {
            error: ExecError::Conflict
        })
    ));
    assert!(!fixture.root.path().join("file").exists());
}

#[test]
fn read_only_authority_denies_uploads_before_allocating_resources() {
    let fixture = Fixture::new();
    let files = LocalFileSystem::new(Grant::for_environment(
        Dir::open_local(fixture.root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::ReadFiles]),
    ));
    assert_eq!(
        fixture.transfers.write(
            &files,
            Request::FileWriteBegin {
                operation_id: "denied".into(),
                path: "file".into(),
                total_bytes: MAX_FILE_BYTES as u64,
                content_revision: ash_file_system::file_revision(&payload(MAX_FILE_BYTES)),
                condition: WriteCondition::MissingOrEmpty,
            },
            "fixture",
        ),
        Err(ExecError::PermissionDenied)
    );
    assert!(fixture.transfers.uploads.lock().unwrap().is_empty());
}

#[test]
fn malformed_revisions_and_oversized_chunks_do_not_consume_upload_capacity() {
    let fixture = Fixture::new();
    for (content_revision, condition) in [
        ("invalid".into(), WriteCondition::MissingOrEmpty),
        (
            ash_file_system::file_revision(b"x"),
            WriteCondition::ExpectedRevision("invalid".into()),
        ),
    ] {
        assert_eq!(
            fixture.transfers.write(
                &fixture.files,
                Request::FileWriteBegin {
                    operation_id: "invalid".into(),
                    path: "file".into(),
                    total_bytes: 1,
                    content_revision,
                    condition,
                },
                "fixture",
            ),
            Err(ExecError::InvalidInput)
        );
        assert!(fixture.transfers.uploads.lock().unwrap().is_empty());
    }
    fixture.begin(
        "chunk",
        &payload(MAX_FILE_CHUNK_BYTES + 1),
        WriteCondition::MissingOrEmpty,
    );
    assert!(matches!(
        fixture.request(Request::FileWriteChunk {
            operation_id: "chunk".into(),
            offset: 0,
            bytes: payload(MAX_FILE_CHUNK_BYTES + 1),
        }),
        Err(Error::Remote(ExecError::InvalidInput))
    ));
    assert!(matches!(
        fixture
            .request(Request::FileWriteStatus {
                operation_id: "chunk".into()
            })
            .unwrap(),
        Response::FileWrite(FileWriteState::Uploading { next_offset: 0 })
    ));
}

#[test]
fn filesystem_io_failure_keeps_an_unknown_terminal_result_instead_of_claiming_rejection() {
    let fixture = Fixture::new();
    fixture.begin("io", b"x", WriteCondition::MissingOrEmpty);
    fixture
        .request(Request::FileWriteChunk {
            operation_id: "io".into(),
            offset: 0,
            bytes: b"x".to_vec(),
        })
        .unwrap();
    let dir = fixture.dir.clone();
    assert!(
        std::thread::spawn(move || {
            let _lock = dir.directory().lock_writes().unwrap();
            panic!("simulate an interrupted filesystem writer");
        })
        .join()
        .is_err()
    );
    for request in [
        Request::FileWriteCommit {
            operation_id: "io".into(),
        },
        Request::FileWriteStatus {
            operation_id: "io".into(),
        },
        Request::FileWriteCommit {
            operation_id: "io".into(),
        },
    ] {
        assert!(matches!(
            fixture.request(request).unwrap(),
            Response::FileWrite(FileWriteState::OutcomeUnknown)
        ));
    }
    assert!(matches!(
        committed(FileWriteState::OutcomeUnknown, b"x"),
        Err(Error::OutcomeUnknown)
    ));
}
