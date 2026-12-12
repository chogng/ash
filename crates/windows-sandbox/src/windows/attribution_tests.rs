use super::*;
use std::net::TcpListener;
use std::net::TcpStream;

fn sample() -> Connection {
    Connection {
        proxy: SocketAddrV4::new(Ipv4Addr::LOCALHOST, 8173),
        client: SocketAddrV4::new(Ipv4Addr::LOCALHOST, 51234),
    }
}

fn snapshot(rows: &[(SocketAddrV4, SocketAddrV4, u32)]) -> Vec<u32> {
    let mut data = vec![rows.len() as u32];
    for &(from, to, pid) in rows {
        data.extend([
            5,
            u32::from_ne_bytes(from.ip().octets()),
            u32::from(from.port().to_be()),
            u32::from_ne_bytes(to.ip().octets()),
            u32::from(to.port().to_be()),
            pid,
        ]);
    }
    data
}

#[test]
fn client_direction_is_unique_even_when_server_has_a_row() {
    let flow = sample();
    let mut rows = vec![(flow.proxy, flow.client, 11)];
    let find = |items: &[_]| {
        let words = snapshot(items);
        flow.find(&words, size_of_val(words.as_slice()))
    };
    assert_eq!(find(&rows).unwrap_err().kind(), io::ErrorKind::NotFound);
    rows.push((flow.client, flow.proxy, 45));
    assert_eq!(find(&rows).unwrap(), 45);
    rows.push((flow.client, flow.proxy, 65));
    assert_eq!(find(&rows).unwrap_err().kind(), io::ErrorKind::InvalidData);
}

#[test]
fn require_the_entire_table_and_nonzero_pid() {
    let flow = sample();
    let words = snapshot(&[(flow.client, flow.proxy, 0)]);
    let len = size_of_val(words.as_slice());
    for size in [0, 1, 4, len - 1, len + 1] {
        assert_eq!(
            flow.find(&words, size).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }
    assert_eq!(
        flow.find(&words, len).unwrap_err().kind(),
        io::ErrorKind::NotFound
    );
}

#[test]
fn accepted_socket_identifies_the_open_client() -> io::Result<()> {
    let endpoint = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let initiator = TcpStream::connect(endpoint.local_addr()?)?;
    let (stream, remote) = endpoint.accept()?;
    let local = stream.local_addr()?;
    assert_eq!(initiator.local_addr()?, remote);
    let (SocketAddr::V4(client), SocketAddr::V4(proxy)) = (remote, local) else {
        unreachable!()
    };
    assert_eq!(Connection { client, proxy }.owner()?, std::process::id());
    let facts = connection_identity_for_tcp_connection(local, remote)?;
    assert_eq!(facts.user_sid, win::current_user().unwrap());
    assert!(facts.restricting_sids.iter().all(|id| id.starts_with("S-")));
    Ok(())
}
