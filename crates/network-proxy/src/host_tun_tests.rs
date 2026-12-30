use super::*;

#[test]
fn only_running_point_to_point_interfaces_qualify() {
    let active = Flags::RUNNING | Flags::UP | Flags::POINTOPOINT;
    assert!(active_tunnel(active));
    for flags in [
        active - Flags::UP,
        active - Flags::POINTOPOINT,
        active - Flags::RUNNING,
        active | Flags::LOOPBACK,
        active | Flags::BROADCAST,
    ] {
        assert!(!active_tunnel(flags));
    }
    for ip in ["198.18.1.1", "198.19.2.2"] {
        assert!(synthetic(ip.parse().unwrap()));
    }
    for ip in [
        "198.17.1.1",
        "198.20.2.2",
        "10.0.0.1",
        "::ffff:198.18.0.1",
        "64:ff9b::c612:2",
    ] {
        assert!(!synthetic(ip.parse().unwrap()));
    }
}
