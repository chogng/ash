#![deny(unsafe_code)]

#[cfg(windows)]
#[allow(unsafe_code)]
mod native;

#[cfg(windows)]
#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    if external_ext_sdk::run_stdio(native::ComputerUse::default())
        .await
        .is_err()
    {
        eprintln!("Computer Use provider stopped");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Computer Use requires Windows");
    std::process::exit(1);
}
