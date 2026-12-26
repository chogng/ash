#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> Result<(), external_ext_sdk::RuntimeError> {
    // The development publisher freezes the catalog from the exact binary it built.
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--export-agent-catalog")
    {
        print!("{}", include_str!("../agent/tools.yaml"));
        return Ok(());
    }
    external_ext_sdk::run_stdio_with_options(
        github_extension::GitHubExtension,
        external_ext_sdk::RuntimeOptions {
            protocol: external_ext_sdk::ProtocolLimits {
                maximum_frame_bytes: 32 * 1024 * 1024,
                maximum_payload_bytes: 24 * 1024 * 1024,
                ..Default::default()
            },
            ..Default::default()
        },
    )
    .await
}
