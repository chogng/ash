#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    if external_ext_sdk::run_stdio(github_authentication::GitHubAuthenticationExtension::default())
        .await
        .is_err()
    {
        eprintln!("GitHub authentication extension stopped");
        std::process::exit(1);
    }
}
