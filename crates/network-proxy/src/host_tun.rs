//! Recognize the host's active point-to-point route without sending a probe packet.

use getifs::Flags;
use getifs::InterfaceSnapshot;
use std::io;
use std::net::IpAddr;
use std::net::Ipv4Addr;
use std::net::SocketAddr;
use tokio::net::TcpSocket;
use tokio::net::TcpStream;
use tokio::net::UdpSocket;

pub(super) fn synthetic(ip: IpAddr) -> bool {
    matches!(ip, IpAddr::V4(v4) if matches!(v4.octets(), [198, 18..=19, _, _]))
}

pub(crate) struct Tunnel {
    socket: TcpSocket,
    source: IpAddr,
    target: SocketAddr,
}

fn active_tunnel(flags: Flags) -> bool {
    flags.contains(Flags::UP | Flags::RUNNING | Flags::POINTOPOINT)
        && !flags.intersects(Flags::LOOPBACK | Flags::BROADCAST)
}

impl Tunnel {
    pub(super) async fn verify(addresses: &[SocketAddr]) -> Option<Self> {
        let target = *addresses.first()?;
        let interfaces = tokio::task::spawn_blocking(InterfaceSnapshot::capture)
            .await
            .ok()?
            .ok()?;
        let mut selected = None;
        for address in addresses {
            let ip = address.ip();
            if !synthetic(ip) || interfaces.networks().iter().any(|net| net.addr() == ip) {
                return None;
            }
            // UDP connect selects a route without transmitting data. Only accept
            // a synthetic source owned by a running point-to-point interface.
            let probe = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await.ok()?;
            probe.connect(*address).await.ok()?;
            let source = probe.local_addr().ok()?.ip();
            let interface = interfaces.iter().find(|entry| entry.addr() == source)?;
            if !synthetic(source)
                || !active_tunnel(interface.interface().flags())
                || (interface.network().prefix_len() >= 30
                    && interface.network().net().contains(&ip))
            {
                return None;
            }
            let route = (source, interface.index());
            if selected
                .replace(route)
                .is_some_and(|current| current != route)
            {
                return None;
            }
        }
        let (source, index) = selected?;
        let socket = TcpSocket::new_v4().ok()?;
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        socket2::SockRef::from(&socket)
            .bind_device_by_index_v4(Some(std::num::NonZeroU32::new(index)?))
            .ok()?;
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let _ = index;
        socket.bind(SocketAddr::new(source, 0)).ok()?;
        Some(Self {
            socket,
            source,
            target,
        })
    }

    pub(super) async fn connect(self) -> io::Result<TcpStream> {
        let stream = self.socket.connect(self.target).await?;
        if stream.local_addr()?.ip() != self.source || stream.peer_addr()? != self.target {
            return Err(io::Error::other("system tunnel route changed"));
        }
        Ok(stream)
    }
}

#[cfg(test)]
#[path = "host_tun_tests.rs"]
mod tests;
