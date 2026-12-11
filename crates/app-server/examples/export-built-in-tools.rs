use ash_app_server_runtime::AppServerOptions;
use ash_app_server_runtime::open_app_server;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if let Some(result) = arg0::dispatch(std::env::args_os().skip(1)) {
        return result.map_err(Into::into);
    }
    let fixture = tempfile::tempdir()?;
    let workspace = fixture.path().join("workspace");
    std::fs::create_dir(&workspace)?;
    let options = AppServerOptions::new(fixture.path().join("profile"))
        .with_codex_home(fixture.path().join("codex"))
        .with_dir_root(workspace);
    let server = open_app_server(options, |_| unreachable!("export does not request diffs"))?;
    let definitions = server.tool_catalog_for_export();
    print!("{}", serde_saphyr::to_string(&definitions)?);
    Ok(())
}
