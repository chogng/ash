use std::process::ExitCode;

fn main() -> ExitCode {
    if let Err(error) = process_hardening::initialize() {
        eprintln!("process hardening failed: {error}");
        return ExitCode::FAILURE;
    }
    #[cfg(feature = "rust-live")]
    if std::env::args_os()
        .skip(1)
        .eq([std::ffi::OsString::from("--print-diff-caller-coverage")])
    {
        return match ash_dev_build::native_diff_namespace(
            ash_app_server_diff::NATIVE_CALLER_COVERAGE,
        ) {
            Ok(key) => {
                println!("{key}");
                ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("could not identify the native diff host: {error}");
                ExitCode::FAILURE
            }
        };
    }
    if let Some(result) = arg0::dispatch_hook() {
        if let Err(error) = result {
            eprintln!("Ash Hook: {error}");
            return ExitCode::FAILURE;
        }
        return ExitCode::SUCCESS;
    }
    let _package_lease = match std::env::current_exe()
        .and_then(ash_package_store::acquire_package_lease_for_executable)
    {
        Ok(lease) => lease,
        Err(error) => {
            eprintln!("could not lease the running package: {error}");
            return ExitCode::FAILURE;
        }
    };
    let result = match arg0::dispatch(std::env::args_os().skip(1)) {
        Some(result) => result,
        None => ash_app_server::run(std::env::args().skip(1)),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ash-app-server: {error}");
            ExitCode::FAILURE
        }
    }
}
