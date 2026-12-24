#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    if external_ext_sdk::run_stdio(ash_markdown_math::MathExtension)
        .await
        .is_err()
    {
        std::process::exit(1);
    }
}
