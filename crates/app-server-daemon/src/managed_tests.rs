use super::*;
use crate::GrantSource;
use crate::wire::ConnectionPrelude;
use crate::wire::ControlPrelude;
use crate::wire::write_json_line;
use std::net::Shutdown;

#[test]
fn stopping_endpoint_keeps_control_responsive_and_rejects_business_admission() {
    let profile = tempfile::tempdir().unwrap();
    let mut endpoint = ManagedEndpoint::bind(
        profile.path(),
        ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
    )
    .unwrap();
    let mut stop = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    stop.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
    write_json_line(&mut stop, &ControlPrelude::new(ControlCommand::Stop)).unwrap();
    poll_until(&mut endpoint, |endpoint| endpoint.is_stopping());
    let mut response = String::new();
    BufReader::new(stop).read_line(&mut response).unwrap();
    assert_eq!(
        serde_json::from_str::<ControlResponse>(&response)
            .unwrap()
            .state,
        ControlState::Stopping
    );
    let mut business = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    business
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    let options =
        ConnectionOptions::new(profile.path(), None, GrantSource::HostConfiguration, None);
    write_json_line(&mut business, &ConnectionPrelude::from_options(&options)).unwrap();
    drain_prelude(&mut endpoint);
    assert_eq!(business.read(&mut [0_u8; 1]).unwrap(), 0);
    let worker = std::thread::spawn(move || {
        let executable = std::env::current_exe().unwrap();
        for command in [
            crate::LifecycleCommand::Start,
            crate::LifecycleCommand::Version,
        ] {
            assert_eq!(
                crate::run_lifecycle(command, options.clone(), &executable),
                Err(crate::LifecycleError::ServerShuttingDown)
            );
        }
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    while !worker.is_finished() {
        assert!(Instant::now() < deadline);
        assert!(endpoint.poll_connection().unwrap().is_none());
        std::thread::yield_now();
    }
    worker.join().unwrap();
}

#[test]
fn polling_reclaims_oversized_logs_without_restart_and_preserves_the_writer() {
    let profile = tempfile::tempdir().unwrap();
    let mut endpoint = ManagedEndpoint::bind(
        profile.path(),
        ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
    )
    .unwrap();
    let mut writer = endpoint.endpoint.open_log().unwrap();
    writer.write_all(&vec![b'x'; 2 * 1024 * 1024]).unwrap();
    endpoint.last_log_maintenance = Instant::now() - Duration::from_secs(2);
    assert!(endpoint.poll_connection().unwrap().is_none());
    assert_eq!(writer.metadata().unwrap().len(), 0);
    writer.write_all(b"after maintenance\n").unwrap();
    assert_eq!(endpoint.endpoint.log_tail().unwrap(), "after maintenance");
    std::fs::remove_file(&endpoint.endpoint.log).unwrap();
}

#[test]
fn incomplete_prelude_leaves_business_and_stop_connections_available() {
    let profile = tempfile::tempdir().unwrap();
    let mut endpoint = ManagedEndpoint::bind(
        profile.path(),
        ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
    )
    .unwrap();
    let _silent = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    let started = Instant::now();
    poll_until(&mut endpoint, |endpoint| endpoint.has_pending_connections());
    assert!(started.elapsed() < Duration::from_millis(250));
    assert!(endpoint.has_pending_connections());

    let options =
        ConnectionOptions::new(profile.path(), None, GrantSource::HostConfiguration, None);
    let mut business = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    let mut bytes = serde_json::to_vec(&ConnectionPrelude::from_options(&options)).unwrap();
    bytes.extend_from_slice(b"\n{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}\n");
    business.write_all(&bytes).unwrap();
    business.shutdown(Shutdown::Write).unwrap();
    let mut accepted = accept_business(&mut endpoint);
    assert_eq!(accepted.options, options);
    let mut first_rpc = String::new();
    accepted.reader.read_line(&mut first_rpc).unwrap();
    assert_eq!(
        first_rpc,
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}\n"
    );

    let mut stop = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    stop.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
    write_json_line(&mut stop, &ControlPrelude::new(ControlCommand::Stop)).unwrap();
    poll_until(&mut endpoint, |endpoint| endpoint.is_stopping());
    let mut response = String::new();
    BufReader::new(stop).read_line(&mut response).unwrap();
    let response: ControlResponse = serde_json::from_str(&response).unwrap();
    assert_eq!(response.state, ControlState::Stopping);
}

#[test]
fn partial_prelude_is_resumed_without_losing_buffered_rpc_bytes() {
    let profile = tempfile::tempdir().unwrap();
    let mut endpoint = ManagedEndpoint::bind(
        profile.path(),
        ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
    )
    .unwrap();
    let mut peer = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    let options = ConnectionOptions::new(profile.path(), None, GrantSource::UserConfig, None);
    let mut prelude = serde_json::to_vec(&ConnectionPrelude::from_options(&options)).unwrap();
    prelude.extend_from_slice(b"\nfirst RPC\nsecond RPC\n");
    peer.write_all(&prelude[..8]).unwrap();
    poll_until(&mut endpoint, |endpoint| {
        endpoint
            .pending
            .front()
            .is_some_and(|pending| pending.line.len() == 8)
    });
    peer.write_all(&prelude[8..]).unwrap();
    let mut accepted = accept_business(&mut endpoint);
    peer.shutdown(Shutdown::Write).unwrap();
    assert_eq!(accepted.options, options);
    let mut messages = String::new();
    accepted.reader.read_to_string(&mut messages).unwrap();
    assert_eq!(messages, "first RPC\nsecond RPC\n");
}

#[test]
fn pending_handshake_wakes_the_endpoint_and_preserves_its_buffered_prefix() {
    let profile = tempfile::tempdir().unwrap();
    let mut endpoint = ManagedEndpoint::bind(
        profile.path(),
        ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
    )
    .unwrap();
    let mut peer = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    let options = ConnectionOptions::new(profile.path(), None, GrantSource::UserConfig, None);
    let mut prelude = serde_json::to_vec(&ConnectionPrelude::from_options(&options)).unwrap();
    prelude.extend_from_slice(b"\nfirst RPC\n");
    peer.write_all(&prelude[..8]).unwrap();
    poll_until(&mut endpoint, |endpoint| {
        endpoint
            .pending
            .front()
            .is_some_and(|pending| pending.line.len() == 8)
    });
    let (finished, waiting) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        endpoint.wait_for_activity(Duration::from_secs(5)).unwrap();
        let mut connection = endpoint.poll_connection().unwrap().unwrap();
        let mut message = String::new();
        connection.reader.read_line(&mut message).unwrap();
        finished.send((connection.options, message)).unwrap();
    });
    peer.write_all(&prelude[8..]).unwrap();
    let (accepted, message) = waiting
        .recv_timeout(Duration::from_secs(1))
        .expect("handshake must not wait for a timer");
    assert_eq!(accepted, options);
    assert_eq!(message, "first RPC\n");
    worker.join().unwrap();
}

#[test]
fn pending_preludes_are_bounded_and_expired_without_waiting() {
    let profile = tempfile::tempdir().unwrap();
    let mut endpoint = ManagedEndpoint::bind(
        profile.path(),
        ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
    )
    .unwrap();
    let peers = (0..MAX_PENDING_PRELUDES)
        .map(|index| {
            let peer = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
            poll_until(&mut endpoint, |endpoint| {
                endpoint.pending.len() == index + 1
            });
            peer
        })
        .collect::<Vec<_>>();
    let mut rejected = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    rejected
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    endpoint
        .listener
        .wait_for_activity(&[], &[], Duration::from_secs(1))
        .unwrap();
    assert!(endpoint.poll_connection().unwrap().is_none());
    assert_eq!(endpoint.pending.len(), MAX_PENDING_PRELUDES);
    assert_eq!(rejected.read(&mut [0]).unwrap(), 0);
    for pending in &mut endpoint.pending {
        pending.deadline = Instant::now();
    }
    assert!(endpoint.poll_connection().unwrap().is_none());
    assert!(endpoint.pending.is_empty());
    assert!(!endpoint.has_pending_connections());
    drop(peers);
}

#[test]
fn control_handshake_advertises_the_owner_contract_without_business_admission() {
    for contract in [
        ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
        ManagedConnectionContract::Execution,
    ] {
        let root = tempfile::tempdir().unwrap();
        let mut endpoint = ManagedEndpoint::bind(root.path(), contract.clone()).unwrap();
        let mut peer = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        write_json_line(&mut peer, &ControlPrelude::new(ControlCommand::Status)).unwrap();
        drain_prelude(&mut endpoint);
        let mut response = String::new();
        BufReader::new(peer).read_line(&mut response).unwrap();
        let control: ControlResponse = serde_json::from_str(&response).unwrap();
        assert_eq!(control.connection_contract, Some(contract));
        assert_eq!(control.state, ControlState::Running);
        assert_eq!(control.pid, endpoint.record.pid);
        assert_eq!(control.instance_id, endpoint.record.instance_id);
        assert!(!endpoint.has_pending_connections());
    }
}

#[test]
fn bind_prepared_reuses_precomputed_identity_and_serves_control_status() {
    let root = tempfile::tempdir().unwrap();
    let contract = ManagedConnectionContract::Agent {
        protocol_version: ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
    };
    let identity = ManagedEndpoint::prepare_identity(root.path()).unwrap();
    let mut endpoint = ManagedEndpoint::bind_prepared(identity, contract.clone()).unwrap();
    let mut peer = IpcStream::connect(&endpoint.endpoint.socket).unwrap();
    peer.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
    write_json_line(&mut peer, &ControlPrelude::new(ControlCommand::Status)).unwrap();
    drain_prelude(&mut endpoint);
    let mut response = String::new();
    BufReader::new(peer).read_line(&mut response).unwrap();
    let control: ControlResponse = serde_json::from_str(&response).unwrap();
    assert_eq!(control.connection_contract, Some(contract));
    assert_eq!(control.state, ControlState::Running);
    assert_eq!(control.pid, endpoint.record.pid);
    assert_eq!(control.instance_id, endpoint.record.instance_id);
}

fn poll_until(endpoint: &mut ManagedEndpoint, ready: impl Fn(&ManagedEndpoint) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(1);
    while !ready(endpoint) {
        assert!(endpoint.poll_connection().unwrap().is_none());
        if ready(endpoint) {
            break;
        }
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .expect("prelude progress must not wait for a maintenance timer");
        endpoint.wait_for_activity(remaining).unwrap();
    }
}

fn drain_prelude(endpoint: &mut ManagedEndpoint) {
    endpoint
        .listener
        .wait_for_activity(&[], &[], Duration::from_secs(1))
        .unwrap();
    assert!(endpoint.poll_connection().unwrap().is_none());
    poll_until(endpoint, |endpoint| !endpoint.has_pending_connections());
}

fn accept_business(endpoint: &mut ManagedEndpoint) -> ManagedConnection {
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        if let Some(connection) = endpoint.poll_connection().unwrap() {
            return connection;
        }
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .expect("ready peer must bypass incomplete peers");
        endpoint.wait_for_activity(remaining).unwrap();
    }
}
