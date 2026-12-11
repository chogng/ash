fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let domain = args.next();
    if args.next().is_some() {
        return Err("usage: export-app-tools [domain]".into());
    }
    let domain = domain.as_deref();
    let catalog = ash_app_tools::app_tool_catalog(domain)
        .ok_or_else(|| format!("unknown app tool domain: {}", domain.unwrap_or_default()))?;
    print!("{}", serde_saphyr::to_string(&catalog)?);
    Ok(())
}
