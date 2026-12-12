fn main() {
    println!("cargo:rustc-check-cfg=cfg(ash_export_chatgpt_web)");
    // The exporter derives its identity from Rust, so it can bootstrap without artifacts.
    if std::env::var_os("CARGO_FEATURE_EXPORT").is_some() {
        println!("cargo:rerun-if-changed=../chatgpt/src");
        if std::env::var_os("ASH_BAZEL_CHATGPT_WEB_SOURCE").map_or_else(
            || std::path::Path::new("../chatgpt/src/web/mod.rs").is_file(),
            |source| std::path::Path::new(&source).ends_with("src/web/mod.rs"),
        ) {
            println!("cargo:rustc-cfg=ash_export_chatgpt_web");
        }
        return;
    }
    // Shared Cargo caches can reuse the build-script executable across source roots.
    // Read Cargo's invocation directory at runtime instead of embedding the compiling root.
    let path = std::path::PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR").expect("Cargo must provide the manifest directory"),
    )
    .join("../../.build/protocol/metadata.json");
    println!("cargo:rerun-if-changed={}", path.display());
    let source = std::fs::read_to_string(path).expect(
        "protocol metadata is missing; run just generate-protocol before direct Cargo builds",
    );
    let metadata: serde_json::Value =
        serde_json::from_str(&source).expect("generated protocol metadata must be valid JSON");
    let hash = metadata["schemaHash"]
        .as_str()
        .expect("protocol metadata must contain a schema hash");
    println!("cargo:rustc-env=ASH_APP_SERVER_SCHEMA_HASH={hash}");
}
