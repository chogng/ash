use std::io;
use std::io::Read;
use std::io::Write;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use std::time::Instant;

use ash_uds::IpcListener;
use ash_uds::IpcStream;

use crate::LocalConnections;
use crate::LocalSocketAccept;
use crate::PollingLocalListener;

#[test]
fn slow_reader_receives_large_frames_without_repeated_bytes() -> io::Result<()> {
    let (server, mut peer) = IpcStream::pair()?;
    peer.set_read_timeout(Some(Duration::from_secs(5)))?;
    let (reader, mut writer) = crate::LocalStream::pair(server)?;
    drop(reader);
    let payload = vec![b'x'; 8 * 1024 * 1024];
    let expected = [payload.as_slice(), b"\nnext frame\n"].concat();
    let sending = thread::spawn(move || -> io::Result<()> {
        writer.write_all(&payload)?;
        writer.write_all(b"\n")?;
        writer.write_all(b"next frame\n")?;
        writer.flush()
    });
    // Desktop pauses its carrier while awaiting Renderer acknowledgements. Hold
    // the reader beyond the Windows socket timeout to reproduce that backpressure.
    thread::sleep(Duration::from_millis(200));
    let mut received = Vec::new();
    peer.read_to_end(&mut received)?;
    sending.join().expect("socket writer thread panicked")?;
    assert_eq!(received.len(), expected.len());
    assert!(received == expected, "backpressure changed the frame bytes");
    Ok(())
}

#[test]
fn input_eof_wakes_a_writer_when_the_peer_retains_its_read_half() -> io::Result<()> {
    let (server, peer) = IpcStream::pair()?;
    let (reader, mut server) = crate::LocalStream::pair(server)?;
    let mut reader = std::io::BufReader::new(reader);
    let (ended, completion) = std::sync::mpsc::channel();
    let writer = thread::spawn(move || {
        ended
            .send(server.write_all(&vec![0; 8 * 1024 * 1024]))
            .unwrap();
    });
    // An initial WouldBlock may only mean the async driver has not published readiness.
    // Exceed the pipe/socket capacity so output is still pending when input EOF arrives.
    assert!(completion.recv_timeout(Duration::from_millis(20)).is_err());
    peer.shutdown(std::net::Shutdown::Write)?;
    assert!(std::io::BufRead::fill_buf(&mut reader)?.is_empty());
    let error = completion
        .recv_timeout(Duration::from_secs(1))
        .unwrap()
        .unwrap_err();
    assert!(matches!(
        error.kind(),
        io::ErrorKind::BrokenPipe
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::NotConnected
            | io::ErrorKind::ConnectionReset
    ));
    writer.join().unwrap();
    Ok(())
}

#[test]
fn connection_close_interrupts_an_idle_reader() -> io::Result<()> {
    let (stream, _peer) = IpcStream::pair()?;
    let (mut reader, writer) = crate::LocalStream::pair(stream)?;
    let (finished, result) = std::sync::mpsc::channel();
    let worker = thread::spawn(move || {
        finished.send(reader.read(&mut [0])).unwrap();
    });
    assert!(result.recv_timeout(Duration::from_millis(50)).is_err());
    writer.shutdown_handle().close();
    let read = result
        .recv_timeout(Duration::from_secs(1))
        .expect("shutdown must wake reader");
    assert!(matches!(read, Ok(0) | Err(_)));
    worker.join().unwrap();
    Ok(())
}

#[test]
fn connection_close_interrupts_a_backpressured_writer() -> io::Result<()> {
    let (stream, _peer) = IpcStream::pair()?;
    let (reader, mut writer) = crate::LocalStream::pair(stream)?;
    let (finished, result) = std::sync::mpsc::channel();
    let worker = thread::spawn(move || {
        finished
            .send(writer.write_all(&vec![0; 8 * 1024 * 1024]))
            .unwrap();
    });
    assert!(result.recv_timeout(Duration::from_millis(20)).is_err());
    reader.shutdown_handle().close();
    assert!(
        result
            .recv_timeout(Duration::from_secs(1))
            .unwrap()
            .is_err()
    );
    worker.join().unwrap();
    Ok(())
}

#[test]
fn local_endpoint_rejects_other_users_and_elevation_contexts() {
    for peer in [
        ash_uds::PeerIdentity {
            same_user: false,
            same_elevation: true,
        },
        ash_uds::PeerIdentity {
            same_user: true,
            same_elevation: false,
        },
        ash_uds::PeerIdentity {
            same_user: false,
            same_elevation: false,
        },
    ] {
        assert_eq!(
            crate::local_socket::validate_local_identity(peer)
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
    }
}

#[test]
fn polling_listener_returns_blocking_connections() -> io::Result<()> {
    let socket_directory = tempfile::tempdir()?;
    let socket_path = socket_directory.path().join("polling-listener.sock");
    let listener = PollingLocalListener::new(IpcListener::bind(&socket_path)?)?;
    assert!(matches!(
        listener.poll_accept()?,
        LocalSocketAccept::Pending
    ));

    let mut client = IpcStream::connect(&socket_path)?;
    let mut server = wait_for_connection(&listener)?;
    let sender = thread::spawn(move || -> io::Result<()> {
        thread::sleep(Duration::from_millis(50));
        client.write_all(b"ping")
    });

    let mut request = [0; 4];
    server.read_exact(&mut request)?;
    assert_eq!(&request, b"ping");
    sender.join().expect("socket sender thread panicked")?;
    Ok(())
}

#[test]
fn listener_activity_wakes_before_the_maintenance_timeout() -> io::Result<()> {
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("ready.sock");
    let listener = PollingLocalListener::new(IpcListener::bind(&path)?)?;
    let (finished, waiting) = std::sync::mpsc::channel();
    let worker = thread::spawn(move || {
        finished
            .send(listener.wait_for_activity(&[], &[], Duration::from_secs(5)))
            .unwrap();
    });
    let _peer = IpcStream::connect(&path)?;
    waiting
        .recv_timeout(Duration::from_secs(1))
        .expect("listener readiness must wake the wait")?;
    worker.join().unwrap();
    Ok(())
}

#[test]
fn pending_peer_activity_wakes_without_a_new_listener_connection() -> io::Result<()> {
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("pending.sock");
    let listener = PollingLocalListener::new(IpcListener::bind(&path)?)?;
    let mut peer = IpcStream::connect(&path)?;
    let stream = wait_for_connection(&listener)?;
    let (finished, waiting) = std::sync::mpsc::channel();
    let worker = thread::spawn(move || {
        finished
            .send(listener.wait_for_activity(&[&stream], &[], Duration::from_secs(5)))
            .unwrap();
    });
    peer.write_all(b"rest of prelude")?;
    waiting
        .recv_timeout(Duration::from_secs(1))
        .expect("pending peer readiness must wake the wait")?;
    worker.join().unwrap();
    Ok(())
}

#[test]
fn connection_guard_tracks_and_removes_connection() -> io::Result<()> {
    let (stream, _peer) = IpcStream::pair()?;
    let (reader, _writer) = crate::LocalStream::pair(stream)?;
    let connections = Arc::new(LocalConnections::new());
    let guard = connections.register(reader.shutdown_handle())?;
    assert_eq!(connections.len(), 1);

    drop(guard);
    assert!(connections.is_empty());
    Ok(())
}

fn wait_for_connection(listener: &PollingLocalListener) -> io::Result<IpcStream> {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match listener.poll_accept()? {
            LocalSocketAccept::Accepted(stream) => return Ok(stream),
            LocalSocketAccept::Pending if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(10));
            }
            LocalSocketAccept::Pending => {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "listener did not accept a connection",
                ));
            }
            LocalSocketAccept::Rejected(error) => return Err(error),
        }
    }
}
