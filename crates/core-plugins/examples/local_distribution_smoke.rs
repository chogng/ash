use std::env;
use std::error::Error;
use std::io;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ash_core_plugins::CapabilityKind;
use ash_core_plugins::ExtensionPackageManager;
use ash_core_plugins::ExtensionPackageService;
use ash_core_plugins::ExtensionsRemoteClient;
use ash_core_plugins::GetPackageRequest;
use ash_core_plugins::InstallPackageRequest;
use ash_core_plugins::McpInterpreter;
use ash_core_plugins::RemoteExtensionsConfig;
use ash_core_plugins::RuntimeKind;
use ash_core_plugins::SearchPackagesRequest;
use ash_http_client::OutboundNetworkPolicy;
use ash_http_client::ReqwestHttpClient;
use ash_http_client::Timeout;
use ash_http_client::TransportTimeouts;
use ash_package_store::tools;

// The standalone example has no desktop bundle. Provision only missing tools
// in its own profile, keeping resolution local and respecting disabled tools.
async fn prepare_interpreter(home: &Path, name: &str) -> Result<tools::Tool, Box<dyn Error>> {
    let tool = tools::Tool::for_host(home, name)
        .ok_or_else(|| io::Error::other(format!("unsupported managed runtime: {name}")))?;
    if tool.status(false).state == tools::State::Missing {
        let network = tool.download_network(
            OutboundNetworkPolicy::default(),
            TransportTimeouts::new(
                Timeout::After(Duration::from_secs(30)),
                Timeout::Disabled,
                Timeout::Disabled,
                Timeout::After(Duration::from_secs(300)),
            ),
        )?;
        tool.reinstall(&ReqwestHttpClient::with_network(network)?)
            .await?;
    }
    tools::resolve(home, name)?;
    Ok(tool)
}

fn check_cli(manager: &ExtensionPackageManager) -> Result<(), Box<dyn Error>> {
    let result = manager.search(SearchPackagesRequest {
        query: "playwright".into(),
        ..Default::default()
    })?;
    for retired in ["ash.playwright@local", "ash.playwright-interactive@local"] {
        assert!(!result.packages.iter().any(|p| p.id == retired));
    }
    let cli = manager.search(SearchPackagesRequest {
        query: "playwright-cli".into(),
        package_type: Some("plugin".into()),
        capability_kind: Some(CapabilityKind::Cli),
        ..Default::default()
    })?;
    let package = cli
        .packages
        .iter()
        .find(|p| p.id == "ash.playwright-cli@local")
        .ok_or_else(|| io::Error::other("CLI plugin missing"))?;
    let installed = manager.install(InstallPackageRequest {
        package_id: package.id.clone(),
        version: Some(package.version.clone()),
    })?;
    let commands = manager.local_capability_sources(CapabilityKind::Cli)?;
    let command = commands
        .iter()
        .find(|c| c.package() == &installed.package)
        .unwrap();
    assert_eq!(command.runtime(), Some("node"));
    assert_eq!(command.id(), "playwright-cli");
    let skills = manager.local_capability_sources(CapabilityKind::Skill)?;
    assert!(
        skills
            .iter()
            .any(|s| s.package() == command.package() && s.id() == "playwright")
    );
    let activation = manager.acquire_capability(ash_core_plugins::AcquireCapabilityRequest {
        capability: command.capability().clone(),
    })?;
    let ash_core_plugins::ActivationSpec::Cli(spec) = activation.spec else {
        return Err(io::Error::other("expected a CLI activation").into());
    };
    assert_eq!(spec.runtime, ash_core_plugins::ExecutableRuntime::Node);
    let request = ash_core_plugins::OpenResourceRequest {
        lease_id: activation.lease.id.clone(),
        resource: spec.entrypoint,
    };
    manager.open_resource(request.clone())?;
    manager.release_capability(ash_core_plugins::ReleaseCapabilityRequest {
        lease_id: activation.lease.id,
    })?;
    assert!(manager.open_resource(request).is_err());
    println!(
        "Verified CLI discovery, installation, Skill and lease for {}",
        package.id
    );
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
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
    if env::var_os("ASH_SMOKE_CLI_ONLY").is_some() {
        return check_cli(&manager);
    }
    for (name, kind) in [
        ("css", CapabilityKind::Language),
        ("aurora-theme", CapabilityKind::Theme),
        ("ash-language-fr", CapabilityKind::Localization),
        ("keymap-sublime", CapabilityKind::EditorExtension),
    ] {
        let found = manager.search(SearchPackagesRequest {
            query: name.into(),
            package_type: Some("plugin".into()),
            capability_kind: Some(kind),
            ..Default::default()
        })?;
        let id = format!("ash.{name}@local");
        let package = found
            .packages
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| io::Error::other(format!("missing {id}")))?;
        let installed = manager.install(InstallPackageRequest {
            package_id: id.clone(),
            version: Some(package.version.clone()),
        })?;
        assert!(
            manager
                .local_capability_sources(kind)?
                .iter()
                .any(|source| source.package() == &installed.package)
        );
        println!("Verified {kind:?} plugin {id}");
    }
    if env::var_os("ASH_SMOKE_ASSETS_ONLY").is_some() {
        return Ok(());
    }
    check_cli(&manager)?;
    let home = state_root.canonicalize()?;
    let python = prepare_interpreter(&home, "python").await?;
    let node = prepare_interpreter(&home, "node").await?;
    let manager = manager.with_mcp_interpreters(move |kind| {
        let (name, tool) = match kind {
            RuntimeKind::Python => ("python", &python),
            RuntimeKind::Node => ("node", &node),
        };
        let interpreter = tools::resolve(&home, name).ok()?;
        Some(McpInterpreter {
            package_root: interpreter.package_root,
            path: interpreter.path,
            version: tool.release().version.clone(),
            lease: Box::new(interpreter.lease),
        })
    });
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
        ("skill", "ash/plugin-starter"),
        ("skill", "ash/xai-cloudflare-workers"),
        ("plugin", "marketplace/playwright-browser"),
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
        if package_id.starts_with("ash/") {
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
            || icon.is_none()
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
        .find(|source| source.package().id == "ash.css@local")
        .ok_or_else(|| io::Error::other("CSS executable capability was not projected"))?;
    if css_server.language_ids() != ["css", "less", "scss"] {
        return Err(io::Error::other("CSS executable lost its signed language route").into());
    }
    Ok(())
}
