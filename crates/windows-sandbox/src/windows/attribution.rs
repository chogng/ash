//! Match a loopback proxy connection to its initiating process. Keep that
//! process open across the token read and recheck ownership before returning.

use super::win;
use std::io;
use std::mem::offset_of;
use std::net::Ipv4Addr;
use std::net::SocketAddr;
use std::net::SocketAddrV4;
use std::ptr;
use windows_sys::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::NetworkManagement::IpHelper::GetExtendedTcpTable;
use windows_sys::Win32::NetworkManagement::IpHelper::MIB_TCPROW_OWNER_PID;
use windows_sys::Win32::NetworkManagement::IpHelper::MIB_TCPTABLE_OWNER_PID;
use windows_sys::Win32::NetworkManagement::IpHelper::TCP_TABLE_OWNER_PID_CONNECTIONS;
use windows_sys::Win32::Networking::WinSock::AF_INET;
use windows_sys::Win32::Security::GetTokenInformation;
use windows_sys::Win32::Security::SID_AND_ATTRIBUTES;
use windows_sys::Win32::Security::TOKEN_GROUPS;
use windows_sys::Win32::Security::TOKEN_QUERY;
use windows_sys::Win32::Security::TokenRestrictedSids;
use windows_sys::Win32::System::Threading::OpenProcess;
use windows_sys::Win32::System::Threading::OpenProcessToken;
use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;

pub(crate) struct ConnectionIdentity {
    pub(crate) user_sid: String,
    pub(crate) restricting_sids: Vec<String>,
}

struct Connection {
    client: SocketAddrV4,
    proxy: SocketAddrV4,
}

impl Connection {
    fn owner(&self) -> io::Result<u32> {
        // The table may grow between calls. Bound retries so high connection
        // churn cannot occupy the listener indefinitely.
        let mut table = vec![0_u32; 1024];
        for _ in 0..5 {
            let mut size = size_of_val(table.as_slice()) as u32;
            let status = unsafe {
                GetExtendedTcpTable(
                    table.as_mut_ptr().cast(),
                    &mut size,
                    0,
                    u32::from(AF_INET),
                    TCP_TABLE_OWNER_PID_CONNECTIONS,
                    0,
                )
            };
            match status {
                0 => return self.find(&table, size as usize),
                ERROR_INSUFFICIENT_BUFFER => table.resize((size as usize).div_ceil(4), 0),
                code => return Err(io::Error::from_raw_os_error(code as i32)),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "TCP snapshot kept growing",
        ))
    }

    fn find(&self, table: &[u32], bytes: usize) -> io::Result<u32> {
        const START: usize = offset_of!(MIB_TCPTABLE_OWNER_PID, table);
        const ROW: usize = size_of::<MIB_TCPROW_OWNER_PID>();
        if bytes > size_of_val(table) || bytes < START || table[0] as usize > (bytes - START) / ROW
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "incomplete TCP snapshot",
            ));
        }
        let endpoint = |address: u32, port: u32| {
            SocketAddrV4::new(
                Ipv4Addr::from(address.to_ne_bytes()),
                u16::from_be(port as u16),
            )
        };
        let mut found = None;
        for index in 0..table[0] as usize {
            // START and ROW come from the platform ABI. A row is integer
            // fields only, and the count check above bounds every read.
            let row = unsafe {
                table
                    .as_ptr()
                    .cast::<u8>()
                    .add(START + index * ROW)
                    .cast::<MIB_TCPROW_OWNER_PID>()
                    .read_unaligned()
            };
            if endpoint(row.dwLocalAddr, row.dwLocalPort) == self.client
                && endpoint(row.dwRemoteAddr, row.dwRemotePort) == self.proxy
                && found.replace(row.dwOwningPid).is_some()
            {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "ambiguous TCP owner",
                ));
            }
        }
        found
            .filter(|pid| *pid != 0)
            .ok_or_else(|| io::ErrorKind::NotFound.into())
    }
}

fn restrictions(token: HANDLE) -> io::Result<Vec<String>> {
    let mut storage = vec![0_usize; 64];
    let mut used = 0;
    loop {
        let capacity = u32::try_from(size_of_val(storage.as_slice())).map_err(io::Error::other)?;
        if unsafe {
            GetTokenInformation(
                token,
                TokenRestrictedSids,
                storage.as_mut_ptr().cast(),
                capacity,
                &mut used,
            )
        } != 0
        {
            break;
        }
        let cause = io::Error::last_os_error();
        if cause.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) || used <= capacity {
            return Err(cause);
        }
        storage.resize((used as usize).div_ceil(size_of::<usize>()), 0);
    }
    // An empty TOKEN_GROUPS may contain only GroupCount. Do not construct a
    // reference to the flexible array member until we have checked its length.
    let used = used as usize;
    let raw = storage.as_ptr().cast::<u8>();
    if used < size_of::<u32>() || used > size_of_val(storage.as_slice()) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let count = unsafe { raw.cast::<u32>().read() } as usize;
    if count == 0 {
        return Ok(Vec::new());
    }
    let start = offset_of!(TOKEN_GROUPS, Groups);
    if count > used.saturating_sub(start) / size_of::<SID_AND_ATTRIBUTES>() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let groups =
        unsafe { std::slice::from_raw_parts(raw.add(start).cast::<SID_AND_ATTRIBUTES>(), count) };
    groups
        .iter()
        .map(|g| win::sid_text(g.Sid).map_err(io::Error::other))
        .collect()
}

pub(crate) fn connection_identity_for_tcp_connection(
    local: SocketAddr,
    peer: SocketAddr,
) -> io::Result<ConnectionIdentity> {
    let (SocketAddr::V4(proxy), SocketAddr::V4(client)) = (local, peer) else {
        return Err(io::ErrorKind::Unsupported.into());
    };
    if !client.ip().is_loopback() || !proxy.ip().is_loopback() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let connection = Connection { client, proxy };
    let pid = connection.owner()?;
    let process = win::Handle::new(
        unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) },
        "open proxy client",
    )
    .map_err(io::Error::other)?;
    let mut raw = ptr::null_mut();
    if unsafe { OpenProcessToken(process.0, TOKEN_QUERY, &mut raw) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let token = win::Handle::new(raw, "query proxy identity").map_err(io::Error::other)?;
    let identity = ConnectionIdentity {
        user_sid: win::token_user(token.0).map_err(io::Error::other)?,
        restricting_sids: restrictions(token.0)?,
    };
    if connection.owner()? != pid {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "proxy client changed during authentication",
        ));
    }
    Ok(identity)
}

#[cfg(test)]
#[path = "attribution_tests.rs"]
mod tests;
