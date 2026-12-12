use std::env;
use std::error::Error;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;

use ash_core_plugins::CapabilityKind;
use ash_core_plugins::ExtensionPackageManager;
use ash_core_plugins::ExtensionPackageService;
use ash_core_plugins::ExtensionsRemoteClient;
use ash_core_plugins::GetPackageRequest;
use ash_core_plugins::InstallPackageRequest;
use ash_core_plugins::RemoteExtensionsConfig;
use ash_core_plugins::SearchPackagesRequest;

fn main() -> Result<(), Box<dyn Error>> {
    let arguments = env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .collect::<Vec<_>>();
    let [distribution, trusted_root, state_root] = arguments.as_slice() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "usage: local_distribution_smoke <distribution> <trusted-root> <state-root>",
        )
        .into());
    };
    let config = RemoteExtensionsConfig::from_directory(
        distribution,
        std::fs::read(trusted_root)?,
        state_root.join("remote-cache"),
    )?;
    let config = config
        .with_verified_developers(std::collections::BTreeMap::from([(
            "ash".into(),
            "Ash".into(),
        )]))?
        .with_product_runtime_publishers(["ash".into()])?;
    let registry = Arc::new(ExtensionsRemoteClient::new(config));
    let providers = ash_core_plugins::ExtensionSources::new([(
        ash_utils_plugins::ExtensionSourceId::new("local")?,
        registry as Arc<dyn ash_core_plugins::ExtensionSource>,
    )])?;
    let manager = ExtensionPackageManager::open(state_root.join("manager"), providers)?;
    for (package_type, package_id) in [
        ("plugin", "ash/github"),
        ("plugin", "ash/docs"),
        ("plugin", "ash/linear"),
        ("plugin", "ash/chatgpt-web"),
        ("skill", "ash/chronicle"),
        ("skill", "ash/claude-frontend-design"),
        ("skill", "ash/code-review"),
        ("skill", "ash/codex-superpowers-verification"),
        ("skill", "ash/commit"),
        ("skill", "ash/playwright"),
        ("skill", "ash/playwright-interactive"),
        ("skill", "ash/plugin-starter"),
        ("skill", "ash/xai-cloudflare-workers"),
        ("language", "marketplace/css"),
        ("mcp", "marketplace/playwright-mcp"),
        ("theme", "marketplace/aurora-theme"),
    ] {
        let source_id = format!("{}@local", package_id.replace('/', "."));
        let search = manager.search(SearchPackagesRequest {
            query: package_id.rsplit('/').next().unwrap_or_default().to_owned(),
            package_type: Some(package_type.to_owned()),
            limit: Some(10),
            ..SearchPackagesRequest::default()
        })?;
        let package = search
            .packages
            .iter()
            .find(|package| package.id == source_id)
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("{package_id} package was not found"),
                )
            })?;
        if matches!(package_type, "plugin" | "skill") {
            let details = manager.get(GetPackageRequest {
                package_id: package.id.clone(),
                version: Some(package.version.clone()),
                force_refresh: false,
            })?;
            let legacy = package.id.replacen("ash.", "marketplace.", 1);
            assert!(!search.packages.iter().any(|entry| entry.id == legacy));
            assert_eq!(
                manager
                    .get(GetPackageRequest {
                        package_id: legacy.clone(),
                        version: None,
                        force_refresh: false
                    })?
                    .package
                    .id,
                legacy
            );
            let developer = details
                .developer
                .as_ref()
                .expect("signed package developer");
            assert_eq!(developer.name, "Ash");
            assert!(developer.verified && details.updated_at.is_some());
            if package.localized_descriptions != details.localized_descriptions {
                return Err(io::Error::other("catalog and detail descriptions differ").into());
            }
            for locale in ["en", "zh-CN"] {
                let description = package
                    .localized_descriptions
                    .as_ref()
                    .and_then(|t| t.get(locale));
                let overview = details
                    .localized_overviews
                    .as_ref()
                    .and_then(|t| t.get(locale));
                if description.is_none() || overview.is_none() || description == overview {
                    return Err(io::Error::other(format!(
                        "invalid {locale} listing for {package_id}"
                    ))
                    .into());
                }
            }
        }
        let icon = manager.icon(&package.id, &package.version)?;
        if package.has_icon != icon.is_some()
            || (matches!(package_type, "plugin" | "skill") && icon.is_none())
            || icon.as_ref().is_some_and(|image| {
                image.media_type != "image/svg+xml" || image.data_base64.is_empty()
            })
        {
            return Err(
                io::Error::other(format!("unexpected catalog icon for {package_id}")).into(),
            );
        }
        let installed = manager.install(InstallPackageRequest {
            package_id: package.id.clone(),
            version: Some(package.version.clone()),
        })?;
        if icon != manager.icon(&package.id, &package.version)? {
            return Err(io::Error::other("installed icon differs from catalog artwork").into());
        }
        println!(
            "installed {}@{} with {} capabilities as {}",
            installed.package.id,
            installed.package.version,
            installed.capabilities.len(),
            installed.installation_id
        );
    }
    let skill_sources = manager.local_capability_sources(CapabilityKind::Skill)?;
    let mcp_sources = manager.local_capability_sources(CapabilityKind::Mcp)?;
    let connector_sources = manager.local_capability_sources(CapabilityKind::Connector)?;
    assert!(
        !skill_sources
            .iter()
            .any(|source| source.is_product_runtime())
    );
    assert!(!mcp_sources.iter().any(|source| source.is_product_runtime()));
    let theme_sources = manager.local_capability_sources(CapabilityKind::Theme)?;
    let language_sources = manager.local_capability_sources(CapabilityKind::Language)?;
    let executable_sources = manager.local_capability_sources(CapabilityKind::Executable)?;
    if skill_sources.is_empty()
        || mcp_sources.is_empty()
        || connector_sources.is_empty()
        || theme_sources.is_empty()
        || language_sources.is_empty()
    {
        return Err(io::Error::other(
            "installed packages were not projected across every declarative capability kind",
        )
        .into());
    }
    let css_server = executable_sources
        .iter()
        .find(|source| source.package().id == "marketplace.css@local")
        .ok_or_else(|| io::Error::other("CSS executable capability was not projected"))?;
    if css_server.language_ids() != ["css", "less", "scss"] {
        return Err(io::Error::other("CSS executable lost its signed language route").into());
    }
    Ok(())
}
