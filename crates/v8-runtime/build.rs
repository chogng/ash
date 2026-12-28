use std::path::Path;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=src/bounded_allocator.cc");
    println!("cargo:rerun-if-env-changed=ASH_V8_EMBEDDED_ICU");
    println!("cargo:rerun-if-env-changed=ASH_V8_ELECTRON_ICU");
    println!("cargo:rustc-check-cfg=cfg(ash_v8_embedded_icu)");
    println!("cargo:rustc-check-cfg=cfg(ash_v8_electron_icu)");
    if matches!(std::env::var("ASH_V8_EMBEDDED_ICU").as_deref(), Ok("1")) {
        println!("cargo:rustc-cfg=ash_v8_embedded_icu");
    }
    if std::env::var("ASH_V8_ELECTRON_ICU").as_deref() == Ok("1") {
        assert!(matches!(
            std::env::var("TARGET").as_deref(),
            Ok("x86_64-pc-windows-msvc" | "aarch64-apple-darwin")
        ));
        assert_eq!(std::env::var("ASH_V8_EMBEDDED_ICU").as_deref(), Ok("1"));
        println!("cargo:rustc-cfg=ash_v8_electron_icu");
    }
    // Cargo owns source selection. Resolve headers from its locked graph so this shim and
    // the linked engine cannot silently use different V8 allocator interfaces.
    // Metadata resolves the workspace, whose other members may have uncached sources
    // on a fresh runner. Let Cargo fetch them rather than requiring a prewarmed cache.
    let metadata = Command::new(std::env::var_os("CARGO").expect("Cargo executable"))
        .args(["metadata", "--locked", "--format-version=1"])
        // A host shim does not need sources for Android or other inactive targets.
        .args([
            "--filter-platform",
            &std::env::var("TARGET").expect("Cargo target"),
        ])
        .output()
        .expect("resolve locked V8 headers");
    assert!(
        metadata.status.success(),
        "{}",
        String::from_utf8_lossy(&metadata.stderr)
    );
    let metadata: serde_json::Value =
        serde_json::from_slice(&metadata.stdout).expect("Cargo metadata");
    let packages = metadata["packages"].as_array().expect("Cargo packages");
    let v8 = packages
        .iter()
        .find(|package| package["name"] == "v8")
        .expect("V8 dependency");
    let manifest = Path::new(v8["manifest_path"].as_str().expect("V8 manifest"));
    let include = manifest.parent().expect("V8 source").join("v8/include");
    let mut compiler = cc::Build::new();
    compiler.cpp(true).std("c++20");
    // V8's public headers contain intentionally unused virtual parameters. Mark the
    // dependency as a system include; warnings in our shim remain enabled.
    if compiler.get_compiler().is_like_msvc() {
        compiler
            .flag("/Zc:__cplusplus")
            .flag("/external:W0")
            .flag(format!("/external:I{}", include.display()));
    } else {
        compiler
            .flag("-isystem")
            .flag(include.to_str().expect("V8 include path"));
    }
    compiler
        .define("V8_COMPRESS_POINTERS", None)
        .define("V8_COMPRESS_POINTERS_IN_SHARED_CAGE", None)
        .define("V8_ENABLE_SANDBOX", None)
        .file("src/bounded_allocator.cc")
        .compile("ash_bounded_array_buffer_allocator");
}
