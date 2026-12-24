fn main() {
    if let Err(error) = process_hardening::initialize() {
        eprintln!("process hardening failed: {error}");
        std::process::exit(1);
    }
    #[cfg(windows)]
    if let Some(code) = ash_cli::run_managed_launcher() {
        std::process::exit(code);
    }
    if let Some(result) = arg0::dispatch_hook() {
        if let Err(error) = result {
            eprintln!("Ash Hook: {error}");
            std::process::exit(1);
        }
        return;
    }
    let _package_lease = match std::env::current_exe()
        .and_then(ash_package_store::acquire_package_lease_for_executable)
    {
        Ok(lease) => lease,
        Err(error) => {
            eprintln!("ash: could not lease its package: {error}");
            std::process::exit(1);
        }
    };
    if let Some(result) = arg0::dispatch(std::env::args_os().skip(1)) {
        if let Err(error) = result {
            eprintln!("ash: {error}");
            std::process::exit(1);
        }
        return;
    }
    std::process::exit(run_cli());
}

// Process hardening and hook dispatch must run before Tokio starts workers.
#[tokio::main]
async fn run_cli() -> i32 {
    ash_cli::run(std::env::args_os()).await
}
