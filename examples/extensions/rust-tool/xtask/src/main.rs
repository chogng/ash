use std::env::consts::EXE_SUFFIX;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::process::ExitCode;

fn main() -> std::io::Result<ExitCode> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let status = Command::new(env!("CARGO"))
        .current_dir(root)
        .args(["build", "--bin", "ash-tools", "--target-dir", "target"])
        .status()?;
    if !status.success() {
        return Ok(ExitCode::FAILURE);
    }

    // The development window watches extension/. Publish only complete builds.
    let name = format!("ash-tools{EXE_SUFFIX}");
    let bin = root.join("extension/bin");
    fs::create_dir_all(&bin)?;
    let temporary = root.join(format!(".ash-tools-{}", std::process::id()));
    fs::copy(root.join("target/debug").join(&name), &temporary)?;
    if let Err(error) = fs::rename(&temporary, bin.join(name)) {
        let _ = fs::remove_file(temporary);
        return Err(error);
    }
    Ok(ExitCode::SUCCESS)
}
