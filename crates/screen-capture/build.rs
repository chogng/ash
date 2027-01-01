use std::env;
use std::path::Path;
use std::process::Command;

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos")
        || env::var_os("CARGO_FEATURE_H264").is_none()
    {
        return;
    }

    println!("cargo::rerun-if-env-changed=DEVELOPER_DIR");
    println!("cargo::rerun-if-env-changed=TOOLCHAINS");

    // The Swift bridge dependencies assume the full Xcode directory layout.
    // Resolve swiftc to locate the runtime libraries with Command Line Tools too.
    let output = Command::new("xcrun")
        .args(["--sdk", "macosx", "--find", "swiftc"])
        .output()
        .expect("failed to run xcrun to locate swiftc");
    assert!(
        output.status.success(),
        "xcrun failed to locate swiftc: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    let swiftc = String::from_utf8(output.stdout).expect("swiftc path must be UTF-8");
    let swiftc = Path::new(swiftc.trim());
    let runtime = swiftc
        .parent()
        .and_then(Path::parent)
        .expect("swiftc path must be inside a toolchain's bin directory")
        .join("lib/swift/macosx");
    println!("cargo::rerun-if-changed={}", swiftc.display());
    println!("cargo::rustc-link-search=native={}", runtime.display());
}
