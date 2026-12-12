import type { Icon } from '../../../../../base/common/icon.js';
import { localize } from '../../../../../nls.js';
import type { ConnectorCatalogView, ConnectorView, IConnectorService } from '../../../../../platform/connectors/common/connectorService.js';
import type { ExtensionsBuiltInProvider, ExtensionsCapabilityDescriptor, ExtensionsInstalledPackage, IExtensionManagementService } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { getMarketplaceConnectorId, getMarketplaceMcpServerId } from '../extensionsActions.js';
import { type BuiltInPluginConnector, getRegistryPluginIcon, githubPluginIds, isPublicConnectorUrl } from './agentPluginItems.js';
import { GitHubPluginAccount } from './gitHubPluginAccount.js';
import type { PluginConnector } from './pluginConnectors.js';

export async function builtInPluginConnector(
	declaration: BuiltInPluginConnector, provider: ExtensionsBuiltInProvider, name: string, icon: Icon,
	connectors: IConnectorService, instantiation: IInstantiationService,
): Promise<PluginConnector | undefined> {
	const { id, enabled, connectorId } = provider;
	const tools = declaration.toolSet ? { kind: 'capability' as const, id: declaration.toolSet } : undefined;
	const mcp = declaration.mcp;
	if (connectorId === undefined) {
		if (id !== githubPluginIds.builtIn || declaration.accountProvider !== 'github') { return undefined; }
		return {
			name, icon, enabled, tools, url: declaration.url,
			mcpUrl: mcp?.connectorId === githubPluginIds.connector ? mcp.url : undefined,
			mcpHint: localize({ bundle: 'ash.extensions', key: 'pluginRemoteMcpUrl' }, 'Public GitHub MCP address for other clients. Ash runs GitHub MCP locally.'),
			account: { kind: 'provider', bind: update => instantiation.createInstance(GitHubPluginAccount, update).watch() },
		};
	}
	if (!mcp || connectorId !== mcp.connectorId || !connectorId.startsWith(`builtin:${id}:connector:`)) {
		return { name, icon, enabled: false };
	}
	const catalog = enabled ? await connectors.list().catch(() => undefined) : undefined;
	const entry = catalog?.connectors.find(item => item.id === connectorId && item.mcpDeclarationId?.startsWith(`builtin:${id}:mcp:`));
	return {
		name: entry?.displayName ?? name, icon, enabled, mcpUrl: mcp.url,
		url: declaration.accountProvider ? undefined : declaration.url,
		tools: tools ?? mcpTools(entry),
		account: entry && catalog ? { kind: 'catalog', connector: entry, generation: catalog.generation } : undefined,
	};
}

function mcpTools(entry: ConnectorView | undefined): PluginConnector['tools'] {
	return entry?.mcpServerId ? { kind: 'mcp', id: entry.mcpServerId } : undefined;
}

// Read the static HTTPS declaration for this installation only. Runtime configuration never supplies copyable URLs.
async function publicMcpUrl(extensions: IExtensionManagementService, installation: ExtensionsInstalledPackage, capability: ExtensionsCapabilityDescriptor): Promise<string | undefined> {
	const { lease, spec } = await extensions.acquireCapability(capability.reference.id);
	try {
		if (lease.installationId === installation.installationId && lease.capability.id === capability.reference.id
			&& spec.kind === 'mcp' && spec.contractVersion === '1' && spec.transport.type === 'streamableHttp'
			&& isPublicConnectorUrl(spec.transport.url)) {
			return spec.transport.url;
		}
	} finally {
		await extensions.releaseCapability(lease.id);
	}
	return undefined;
}

export async function marketplacePluginConnectors(
	installation: ExtensionsInstalledPackage, catalog: ConnectorCatalogView, extensions: IExtensionManagementService,
): Promise<PluginConnector[]> {
	const id = installation.package.id;
	if (installation.state !== 'installed' || catalog.packageIssues.has(id)) { return []; }
	const declarations = new Map(installation.capabilities.filter(item => item.kind === 'mcp')
		.map(item => [getMarketplaceMcpServerId(id, item.id), item]));
	const accounts = new Set(installation.capabilities.filter(item => item.kind === 'connector')
		.map(item => getMarketplaceConnectorId(id, item.id)));
	const entries = catalog.connectors.filter(entry => accounts.has(entry.id)
		&& (!entry.mcpDeclarationId || declarations.has(entry.mcpDeclarationId)));
	const urls = new Map<string, Promise<string | undefined>>();
	return Promise.all(entries.map(async (entry): Promise<PluginConnector> => {
		const declaration = entry.mcpDeclarationId && declarations.get(entry.mcpDeclarationId);
		if (declaration && !urls.has(declaration.id)) {
			urls.set(declaration.id, publicMcpUrl(extensions, installation, declaration).catch(() => undefined));
		}
		return {
			name: entry.displayName, icon: getRegistryPluginIcon(id), enabled: true,
			mcpUrl: declaration ? await urls.get(declaration.id) : undefined,
			tools: mcpTools(entry),
			account: { kind: 'catalog', connector: entry, generation: catalog.generation },
		};
	}));
}
