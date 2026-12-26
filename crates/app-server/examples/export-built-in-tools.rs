use ash_app_server_runtime::AppServerOptions;
use ash_app_server_runtime::open_app_server;

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if let Some(result) = arg0::dispatch(std::env::args_os().skip(1)) {
        return result.map_err(Into::into);
    }
    let mut args = std::env::args().skip(1);
    let markdown = match (args.next().as_deref(), args.next()) {
        (None, None) => false,
        (Some("--markdown"), None) => true,
        _ => return Err("usage: export-built-in-tools [--markdown]".into()),
    };
    let fixture = tempfile::tempdir()?;
    let workspace = fixture.path().join("workspace");
    std::fs::create_dir(&workspace)?;
    let options = AppServerOptions::new(fixture.path().join("profile"))
        .with_codex_home(fixture.path().join("codex"))
        .with_dir_root(workspace);
    let server = open_app_server(
        options,
        ash_app_server_runtime::HostAdapters {
            diff: |_| unreachable!("export does not request diffs"),
            install_item_tools: sleep::install,
        },
    )
    .await?;
    let definitions = server.tool_catalog_for_export_from(
        &std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../extensions/github/agent/tools.yaml"),
    )?;
    server.shutdown().await;
    if markdown {
        println!(
            "# Ash 内置工具目录\n\n共 {} 个工具，包含按宿主或模式启用的定义。\n",
            definitions.len()
        );
        for tool in definitions {
            println!("## `{}`\n\n{}\n", tool.name, tool.description.trim());
        }
    } else {
        print!("{}", serde_saphyr::to_string(&definitions)?);
    }
    Ok(())
}
