use ash_app_server_protocol::protocol::error::AppServerError;
use ash_dev_build::ReloadableModule;
use serde_json::Value;
use std::sync::OnceLock;

pub(super) fn compute(params: &Value) -> Result<Value, AppServerError> {
    static MODULE: OnceLock<Option<ReloadableModule>> = OnceLock::new();
    let module = MODULE.get_or_init(|| {
        std::env::var_os("ASH_RUST_LIVE_DIRECTORY")
            .filter(|path| !path.is_empty())
            .and_then(|path| {
                let directory = std::path::Path::new(&path);
                let schema = ash_app_server_protocol::schema_hash();
                let coverage = ash_app_server_diff::NATIVE_CALLER_COVERAGE;
                let namespace = ash_dev_build::native_diff_namespace(coverage).ok()?;
                let scoped = ash_dev_build::diff_directory(directory, &schema, Some(&namespace));
                // An independently compiled host can still use a standalone module
                // build. Paired Desktop publications always have a host-specific slot.
                let selected = if coverage.is_some()
                    || scoped.join("current.json").is_file()
                    || directory.join("native-host").exists()
                {
                    scoped
                } else {
                    ash_dev_build::contract_directory(directory, &schema)
                };
                Some(ReloadableModule::new(selected))
            })
    });
    if let Some(module) = module {
        let output = serde_json::to_vec(params)
            .map_err(|error| error.to_string())
            .and_then(|input| module.call(&input))
            .and_then(|bytes| serde_json::from_slice(&bytes).map_err(|error| error.to_string()));
        match output {
            Ok(result) => return result,
            Err(error) => eprintln!("[ash-build] Using compiled diff adapter: {error}"),
        }
    }
    ash_app_server_diff::compute(params)
}
