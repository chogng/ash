fn main() -> Result<(), Box<dyn std::error::Error>> {
    let check = match std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [] => false,
        [argument] if argument == "--check" => true,
        _ => return Err("usage: generate-model-catalog-schema [--check]".into()),
    };
    for (file, schema) in [
        (
            "models.schema.json",
            model_provider_info::model_catalog_schema(),
        ),
        (
            "model-messages.schema.json",
            model_provider_info::model_message_profiles_schema(),
        ),
    ] {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
        let contents = format!("{}\n", serde_json::to_string_pretty(&schema)?);
        if check {
            if std::fs::read_to_string(&path)? != contents {
                return Err(
                    format!("{file} is outdated; run just generate-model-catalog-schema").into(),
                );
            }
        } else {
            std::fs::write(path, contents)?;
        }
    }
    Ok(())
}
