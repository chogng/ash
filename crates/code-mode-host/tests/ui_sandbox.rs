// Adapted for Ash from OpenAI Codex (Apache-2.0). See crates/plugin-host/NOTICE.
#[test]
fn plugin_arguments_are_parsed_before_startup() -> Result<(), Box<dyn std::error::Error>> {
    let program = cargo_bin::cargo_bin!("ash-code-mode-host")?;
    for arguments in [
        ["--help", "--ash-ui-plugin-process"],
        ["--ash-ui-plugin-process", "--help"],
    ] {
        let output = ash_utils_process::background_command(&program)
            .args(arguments)
            .output()?;
        assert!(output.status.success());
        assert!(String::from_utf8(output.stdout)?.contains("Usage:"));
    }
    for arguments in [
        ["--unknown", "--ash-ui-plugin-process"],
        ["--ash-ui-plugin-process", "--unknown"],
        ["--listen=stdio", "--ash-ui-plugin-process"],
        ["--ash-ui-plugin-process", "--listen=stdio"],
    ] {
        let output = ash_utils_process::background_command(&program)
            .args(arguments)
            .output()?;
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8(output.stderr)?.contains("error:"));
    }
    Ok(())
}
