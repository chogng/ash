use std::net::IpAddr;
use std::net::Ipv4Addr;

/// Restrictions on an IPv4 address must also cover the mapped and well-known NAT64 forms.
/// Only compare aliases here. An allow rule never changes which address gets dialed.
pub(crate) fn restriction_ip(ip: IpAddr) -> IpAddr {
    if let IpAddr::V6(ip) = ip
        && let [0x64, 0xff9b, 0, 0, 0, 0, hi, lo] = ip.segments()
    {
        return IpAddr::V4(Ipv4Addr::from(u32::from(hi) << 16 | u32::from(lo)));
    }
    ip.to_canonical()
}

/// Includes reserved and documentation ranges as well as local networks.
pub fn is_non_public_ip(ip: IpAddr) -> bool {
    !public_ip(ip)
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !matches!(
                (a, b, c),
                (0 | 10 | 127, _, _)
                    | (100, 64..=127, _)
                    | (169, 254, _)
                    | (172, 16..=31, _)
                    | (192, 0, 0..=2)
                    | (192, 88, 99)
                    | (192, 168, _)
                    | (198, 18..=19, _)
                    | (198, 51, 100)
                    | (203, 0, 113)
                    | (224..=255, _, _)
            )
        }
        IpAddr::V6(ip) => {
            if let Some(ip) = ip.to_ipv4_mapped() {
                return public_ip(IpAddr::V4(ip));
            }
            let s = ip.segments();
            s[0] & 0xe000 == 0x2000
                && !(s[0] == 0x2001 && (s[1] <= 0x1ff || s[1] == 0xdb8))
                && s[0] != 0x2002
                && s[0] & 0xfff0 != 0x3ff0
        }
    }
}
