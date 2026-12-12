//! The flag only selects a runtime once ordinary command-line parsing succeeds.

use ash_utils_process::background_command;
use std::process::Stdio;

#[test]
fn parsing_cannot_accidentally_start_the_plugin_pipe() -> Result<(), Box<dyn std::error::Error>> {
    let host = cargo_bin::cargo_bin!("ash-code-mode-host")?;
    let mode = "--ash-ui-plugin-process";
    for argument in ["--listen=stdio", "--no-such-option", "--help"] {
        for order in [[argument, mode], [mode, argument]] {
            let output = background_command(&host)
                .args(order)
                .stdin(Stdio::null())
                .output()?;
            let stdout = String::from_utf8(output.stdout)?;
            let stderr = String::from_utf8(output.stderr)?;
            if argument == "--help" {
                assert!(output.status.success() && stdout.contains("Usage:"));
                assert!(!stdout.contains(mode), "internal mode was advertised");
            } else {
                assert!(!output.status.success());
                assert!(stdout.is_empty(), "unexpected protocol data");
                assert!(
                    stderr.contains("error:")
                        && stderr.contains(argument.split('=').next().unwrap())
                );
            }
        }
    }
    Ok(())
}
