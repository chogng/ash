#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let mut arguments = std::env::args_os().skip(1);
    if let Some(command) = arguments.next() {
        if command == "--stdio-adapter" {
            let (Some(message), Some(program)) = (arguments.next(), arguments.next()) else {
                std::process::exit(2);
            };
            if let Err(error) = ash_debug_lldb::run_adapter(program, arguments.collect()).await {
                eprintln!("{}: {error}", message.to_string_lossy());
                std::process::exit(1);
            }
            return;
        }
        if command == "--prepare-runtime"
            && let Some(directory) = arguments.next()
            && arguments.next().is_none()
        {
            match ash_debug_lldb::prepare_runtime(directory.into()).await {
                Ok(path) => println!("{}", serde_json::json!({ "executable": path })),
                Err(error) => {
                    eprintln!("{error}");
                    std::process::exit(1);
                }
            }
            return;
        }
        std::process::exit(2);
    }
    let jobs = tokio_util::task::TaskTracker::new();
    let extension =
        ash_debug_lldb::LldbExtension::new(tokio::runtime::Handle::current(), jobs.clone());
    let result = external_ext_sdk::run_stdio(extension).await;
    jobs.close();
    jobs.wait().await;
    if !matches!(result, Ok(())) {
        std::process::exit(1);
    }
}
