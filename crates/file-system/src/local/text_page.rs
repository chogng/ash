//! Bounded text reads through the same confined handle used for file snapshots.
use super::FileReadStamp;
use super::LocalFileSystem;
use crate::FileSystemError;
use crate::error::io_error;
use ash_async_utils::CancellationToken;
use ash_file_access::Permission;
use std::fs::File;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::path::Path;

/// A byte position for this version only. Never confers permission or replaces a write revision.
#[derive(Clone, Debug)]
pub struct TextPageCursor {
    stamp: FileReadStamp,
    changed: (i64, i64),
    next_line: u64,
    next_byte: u64,
    // While inside a skipped or truncated line, next_line names the line after it.
    skip_tail: bool,
    // A consumer may display fewer rows than it requested. Retain sparse line
    // starts for this page only, so its continuation need not scan from byte 0.
    checkpoints: Vec<(u64, u64)>,
    #[cfg(test)]
    pub(super) bytes_read: u64,
}

impl TextPageCursor {
    pub fn file_size(&self) -> u64 {
        self.stamp.length
    }
}

pub struct TextPageRequest {
    pub offset: u64,
    pub limit: u64,
    /// Includes skipped bytes and buffer read-ahead.
    pub scan_bytes: usize,
    /// The consumer needs at most this many bytes of each line, including its separator.
    pub line_bytes: usize,
}

pub struct TextPage {
    pub end: TextPageEnd,
    pub cursor: TextPageCursor,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum TextPageEnd {
    Eof,
    More,
    /// The requested prefix was returned. Another line may or may not follow.
    LineTail,
    /// The next call resumes at this byte position, possibly inside a skipped line.
    ScanLimit {
        position: u64,
    },
}

impl LocalFileSystem {
    /// Offer bounded UTF-8 line prefixes to an in-memory formatter. Returning false
    /// leaves that line for the next page. Discard all output if validation fails.
    pub fn read_text_page(
        &self,
        path: &Path,
        request: TextPageRequest,
        previous: Option<&TextPageCursor>,
        cancellation: &CancellationToken,
        mut emit: impl FnMut(&str) -> bool,
    ) -> Result<TextPage, FileSystemError> {
        let TextPageRequest {
            offset,
            limit,
            scan_bytes,
            line_bytes,
        } = request;
        if offset == 0 || limit == 0 || line_bytes < 8 || line_bytes > scan_bytes {
            return Err(FileSystemError::Io("invalid text page bounds".into()));
        }
        self.execute(Permission::ReadFiles, |files| {
            if cancellation.is_cancelled() {
                return Err(FileSystemError::Cancelled);
            }
            let (mut file, stamp) = Self::open_regular_file(files, path)?;
            let changed = change_time(&file)?;
            let mut position = 0;
            let mut line = 1;
            let mut skip_tail = false;
            if let Some(cursor) = previous.filter(|c| c.stamp == stamp && c.changed == changed) {
                if cursor.next_line <= offset {
                    line = cursor.next_line;
                    position = cursor.next_byte;
                    skip_tail = cursor.skip_tail;
                } else if let Some(&(row, byte)) = cursor
                    .checkpoints
                    .iter()
                    .rev()
                    .find(|(row, _)| *row <= offset)
                {
                    line = row;
                    position = byte;
                }
                if position != 0 {
                    file.seek(SeekFrom::Start(position)).map_err(io_error)?;
                }
            }
            let start = position;
            let end = stamp.length.min(start.saturating_add(scan_bytes as u64));
            let mut reader = BufReader::with_capacity(8192, (&mut file).take(end - start));
            let mut bytes = Vec::new();
            let mut shown = 0u64;
            let mut checkpoints = Vec::new();
            let mut scan_limited = false;
            while position < end && shown < limit {
                if cancellation.is_cancelled() {
                    return Err(FileSystemError::Cancelled);
                }
                if skip_tail || line < offset {
                    // Skip whole buffers without allocating skipped lines. A scan
                    // can stop halfway through one, even before the requested offset.
                    let buffer = reader.fill_buf().map_err(io_error)?;
                    if buffer.is_empty() {
                        return Err(FileSystemError::RevisionConflict(path.to_owned()));
                    }
                    let mut n = buffer.len();
                    for (i, &byte) in buffer.iter().enumerate() {
                        if !skip_tail {
                            line += 1;
                            skip_tail = true;
                        }
                        if byte == b'\n' {
                            skip_tail = false;
                            if line >= offset {
                                n = i + 1;
                                break;
                            }
                        }
                    }
                    reader.consume(n);
                    position += n as u64;
                    continue;
                }
                bytes.clear();
                let n = reader
                    .by_ref()
                    .take(line_bytes as u64)
                    .read_until(b'\n', &mut bytes)
                    .map_err(io_error)?;
                if n == 0 {
                    return Err(FileSystemError::RevisionConflict(path.to_owned()));
                }
                let complete = bytes.ends_with(b"\n") || position + n as u64 == stamp.length;
                if !complete && n < line_bytes {
                    // The scan ran out before this line's prefix was complete.
                    // Replay only this bounded prefix, never the preceding scan.
                    scan_limited = true;
                    break;
                }
                let prefix = if line == 1 {
                    bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes)
                } else {
                    &bytes
                };
                let text = match std::str::from_utf8(prefix) {
                    Ok(text) => text,
                    Err(error) if !complete && error.error_len().is_none() => {
                        // A prefix boundary may bisect a multibyte character.
                        std::str::from_utf8(&prefix[..error.valid_up_to()])
                            .expect("validated UTF-8 prefix")
                    }
                    Err(error) => return Err(FileSystemError::Io(error.to_string())),
                };
                if text.contains('\0') {
                    return Err(FileSystemError::Io(
                        "binary document cannot be read as text".into(),
                    ));
                }
                if !text.is_empty() && !emit(text) {
                    break;
                }
                if shown > 0 && shown.is_multiple_of(1000) {
                    checkpoints.push((line, position));
                }
                position += n as u64;
                line += 1;
                shown += 1;
                skip_tail = !complete;
            }
            #[cfg(test)]
            let bytes_read = file.stream_position().map_err(io_error)? - start;
            if stamp != FileReadStamp::observe(&file)? || changed != change_time(&file)? {
                return Err(FileSystemError::RevisionConflict(path.to_owned()));
            }
            if cancellation.is_cancelled() {
                return Err(FileSystemError::Cancelled);
            }
            let end = if position == stamp.length {
                TextPageEnd::Eof
            } else if scan_limited || (position == end && shown < limit) {
                TextPageEnd::ScanLimit { position }
            } else if skip_tail {
                TextPageEnd::LineTail
            } else {
                TextPageEnd::More
            };
            Ok(TextPage {
                end,
                cursor: TextPageCursor {
                    stamp,
                    changed,
                    next_line: line,
                    next_byte: position,
                    skip_tail,
                    checkpoints,
                    #[cfg(test)]
                    bytes_read,
                },
            })
        })
    }

    /// Reopen with current authorization. The editing owner still verifies a full byte
    /// revision or model version when publishing the change.
    pub fn validate_text_page(
        &self,
        path: &Path,
        cursor: &TextPageCursor,
    ) -> Result<(), FileSystemError> {
        self.execute(Permission::ReadFiles, |files| {
            let file = files.open_file(path)?.into_std();
            if FileReadStamp::observe(&file)? != cursor.stamp
                || change_time(&file)? != cursor.changed
            {
                return Err(FileSystemError::RevisionConflict(path.to_owned()));
            }
            Ok(())
        })
    }
}

// The change time also advances when a same-size rewrite restores the modification time.
#[cfg(unix)]
fn change_time(file: &File) -> Result<(i64, i64), FileSystemError> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata().map_err(io_error)?;
    Ok((metadata.ctime(), metadata.ctime_nsec()))
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn change_time(file: &File) -> Result<(i64, i64), FileSystemError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::FILE_BASIC_INFO;
    use windows_sys::Win32::Storage::FileSystem::FileBasicInfo;
    use windows_sys::Win32::Storage::FileSystem::GetFileInformationByHandleEx;

    let mut info = FILE_BASIC_INFO {
        CreationTime: 0,
        LastAccessTime: 0,
        LastWriteTime: 0,
        ChangeTime: 0,
        FileAttributes: 0,
    };
    // SAFETY: the handle is borrowed from the live file and the buffer matches FileBasicInfo.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&raw mut info).cast(),
            std::mem::size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
    {
        return Err(io_error(std::io::Error::last_os_error()));
    }
    Ok((info.ChangeTime, 0))
}
