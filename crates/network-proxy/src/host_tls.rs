//! A system proxy may route by TLS server name. Check it before releasing any
//! plugin bytes. The plugin and the service still negotiate their own TLS session.

use rustls::server::Acceptor;
use std::io;
use tokio::io::AsyncRead;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWrite;
use tokio::io::AsyncWriteExt;

const MAX_HELLO: usize = 64 * 1024;

pub(crate) async fn check_client_hello(
    client: &mut (impl AsyncRead + Unpin),
    upstream: &mut (impl AsyncWrite + Unpin),
    host: &str,
) -> io::Result<()> {
    let denied = || {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "expected TLS for approved host",
        )
    };
    let mut acceptor = Acceptor::default();
    let mut hello = Vec::new();
    let mut buf = [0; 4096];
    while hello.len() < MAX_HELLO {
        let size = client.read(&mut buf).await?;
        if size == 0 || hello.len() + size > MAX_HELLO {
            break;
        }
        hello.extend_from_slice(&buf[..size]);
        let mut bytes = &buf[..size];
        while !bytes.is_empty() {
            if acceptor.read_tls(&mut bytes)? == 0 {
                return Err(denied());
            }
            if let Some(accepted) = acceptor.accept().map_err(|_| denied())? {
                if !accepted
                    .client_hello()
                    .server_name()
                    .is_some_and(|sni| sni.eq_ignore_ascii_case(host))
                {
                    return Err(denied());
                }
                return upstream.write_all(&hello).await;
            }
        }
    }
    Err(denied())
}
