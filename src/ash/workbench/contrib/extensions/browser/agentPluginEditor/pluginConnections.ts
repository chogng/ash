import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { IConnectorService } from '../../../../../platform/connectors/common/connectorService.js';
import { ExtensionUiTarget, IExtensionManagementService, type ExtensionsInstalledPackage, type ExtensionsPackageRef } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerStatusService } from '../../../../../platform/mcp/common/mcpServerStatusService.js';
import { ExtensionsInputSource, type ExtensionsInput } from '../../common/extensionsInput.js';
import type { ExtensionDetailSection, ExtensionOverviewWidget } from '../extensionDetails.js';
import type { ExtensionFeature, ExtensionFeatureContext, ExtensionPackage } from '../extensionFeatures.js';
import { describeConnectorPackageIssue, describeMcpServerState, getMarketplaceConnectorId, getMarketplaceMcpServerId } from '../extensionsActions.js';
import { getPluginToolPreviews } from './pluginToolPreview.js';
import { getRegistryPluginIcon, isPublicConnectorUrl } from './agentPluginItems.js';
import { type LocalConnectionStatus, type PluginConnector, PluginConnectors, type PluginMcpServer } from './pluginConnectors.js';
import { builtInPluginConnector, marketplacePluginConnectors } from './pluginConnectorSources.js';

interface LocalPluginConnection {
	readonly name: string;
	readonly status: LocalConnectionStatus;
	readonly serverId: string;
	run(isCurrent: () => boolean): Promise<void>;
}

type LocalConnectionProvider = (accessor: ServicesAccessor, installation: ExtensionsInstalledPackage, connectorId: string) => Promise<LocalPluginConnection | undefined>;
const localConnections = new Map<string, LocalConnectionProvider>();

/** The provider owns the connector contract and verifies its binding to the installed package. */
export function registerLocalPluginConnection(capabilityId: string, create: LocalConnectionProvider): void {
	if (localConnections.has(capabilityId)) { throw new Error(`Duplicate local connection: ${capabilityId}`); }
	localConnections.set(capabilityId, create);
}

function previewStatus(installation: ExtensionsInstalledPackage | undefined, enabled: boolean | undefined): string {
	if (!installation) { return localize({ bundle: 'ash.extensions', key: 'pluginInstallToConnect' }, 'Install the plugin to connect.'); }
	if (installation.state === 'pendingRemoval') { return localize({ bundle: 'ash.extensions', key: 'removalPending' }, 'Removal pending'); }
	if (enabled === false) { return localize({ bundle: 'ash.extensions', key: 'mcpDisabled' }, 'Disabled'); }
	return localize({ bundle: 'ash.extensions', key: 'mcpUnavailable' }, 'Unavailable');
}

// Older signed previews can contain both addresses. Prefer the selected transport.
function previewAddress(mcp: unknown, api: unknown): Pick<PluginConnector, 'url' | 'urlType'> {
	if (isPublicConnectorUrl(mcp)) { return { url: mcp, urlType: 'mcp' }; }
	return isPublicConnectorUrl(api) ? { url: api, urlType: 'api' } : {};
}

export class PluginConnections {
	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
		@IMcpServerStatusService private readonly mcpStatus: IMcpServerStatusService,
	) { }

	public async resolve(pkg: ExtensionPackage, input: ExtensionsInput, context: ExtensionFeatureContext): Promise<ExtensionFeature | undefined> {
		if (pkg.source === ExtensionsInputSource.BuiltIn && pkg.backend && pkg.plugin?.connector) {
			const item = await builtInPluginConnector(pkg.plugin.connector, pkg.backend.provider, input.summary.displayName, pkg.plugin.icon, this.connectors, this.instantiation);
			return item ? { overview: this.connectorWidget([item]) } : undefined;
		}
		if (pkg.source !== ExtensionsInputSource.Registry) { return undefined; }
		const { installation, details } = pkg;
		// The displayed release owns the rows. Only its installation can supply actions and runtime data.
		const source = installation ?? details;
		if (!source) { return undefined; }
		const ids = source.capabilities.filter(item => item.kind === 'connector').map(item => item.id);
		const servers = source.capabilities.filter(item => item.kind === 'mcp');
		if (!ids.length && !servers.length) { return undefined; }
		const active = installation?.state === 'installed' && pkg.enabled;
		const live = active && ids.length ? await this.readPackageConnections(installation, ids, context) : undefined;
		if (!context.isCurrent()) { return undefined; }

		const pkgId = source.package.id;
		const previews = getPluginToolPreviews(source, details);
		const linked = new Set<string>();
		const icon = getRegistryPluginIcon(pkgId);
		const displayName = details?.displayName ?? input.summary.displayName;
		const cards = ids.map((id): PluginConnector => {
			const connectorId = getMarketplaceConnectorId(pkgId, id);
			const binding = live?.bindings.get(connectorId);
			const server = servers.find(item => binding !== undefined
				? binding === getMarketplaceMcpServerId(pkgId, item.id)
				: Object.hasOwn(previews.get(item.id)?.connectors ?? {}, id));
			if (server) { linked.add(server.id); }
			const preview = server && previews.get(server.id);
			const card = live?.cards.get(connectorId) ?? {
				name: preview?.connectors[id] ?? (ids.length === 1 ? displayName : id), icon,
				account: { kind: 'preview' as const, status: previewStatus(installation, pkg.enabled) },
			};
			if (!preview) { return card; }
			const names = preview.tools;
			return {
				...card,
				...previewAddress(card.url ?? preview.mcpUrl, preview.apiUrl),
				tools: card.tools?.kind === 'mcp' ? { ...card.tools, preview: names }
					: card.tools ?? (names.length ? { kind: 'preview', names } : undefined),
			};
		});

		const independent = servers.filter(server => !linked.has(server.id));
		const runtime = active && !live?.section && independent.length && this.mcpStatus.isAvailable
			? await this.mcpStatus.read().catch(() => undefined) : undefined;
		if (!context.isCurrent()) { return undefined; }
		const standalone = independent.map((item): PluginMcpServer => {
			const id = getMarketplaceMcpServerId(pkgId, item.id);
			const server = runtime?.servers.find(entry => entry.id === id);
			const preview = previews.get(item.id);
			const names = preview?.tools;
			const serverStatus = !installation ? localize({ bundle: 'ash.extensions', key: 'pluginNotInstalled' }, 'Not installed')
				: !active || live?.section ? previewStatus(installation, pkg.enabled)
					: server ? describeMcpServerState(server.state)
						: runtime ? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
							: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
			return {
				name: preview?.label ?? (servers.length === 1 && !ids.length ? displayName : server?.displayName || item.id),
				icon, serverStatus, description: preview?.description,
				...previewAddress(preview?.mcpUrl, preview?.apiUrl),
				tools: active && !live?.section ? { kind: 'mcp', id, preview: names }
					: names?.length ? { kind: 'preview', names } : undefined,
			};
		});
		if (context.target === ExtensionUiTarget.IDE) {
			const rows = standalone.map(item => ({ label: item.name, value: item.serverStatus }));
			return { section: live?.section ?? (rows.length ? { label: this.sectionLabel(), rows } : undefined) };
		}
		return { section: live?.section, overview: this.connectorWidget(cards, source.package, standalone) };
	}

	private sectionLabel(): string {
		return localize({ bundle: 'ash.extensions', key: 'packageConnections' }, 'Plugin connections');
	}

	private localCard(local: LocalPluginConnection, context: ExtensionFeatureContext): PluginConnector {
		return {
			name: local.name, icon: Lxicon.connectors,
			account: {
				kind: 'local',
				status: local.status,
				run: async () => {
					await local.run(context.isCurrent);
					if (context.isCurrent()) { await context.refresh(); }
				},
			},
		};
	}

	private connectorWidget(cards: readonly PluginConnector[], pkg?: ExtensionsPackageRef, servers?: readonly PluginMcpServer[]): ExtensionOverviewWidget {
		return {
			mount: container => this.instantiation.createInstance(PluginConnectors).mount(
				container, cards, pkg ? this.extensions.getPackageIcon(pkg.id, pkg.version) : undefined, servers,
			),
		};
	}

	private async readPackageConnections(
		installation: ExtensionsInstalledPackage, ids: readonly string[], context: ExtensionFeatureContext,
	): Promise<{ cards: Map<string, PluginConnector>; bindings: Map<string, string | null>; section?: ExtensionDetailSection; } | undefined> {
		const locals = await Promise.allSettled(ids.map(async id => {
			const create = localConnections.get(id);
			return create ? { id, local: await this.instantiation.invokeFunction(create, installation, id) } : undefined;
		}));
		if (!context.isCurrent()) { return undefined; }
		const localCards = new Map<string, PluginConnector>();
		const bindings = new Map<string, string | null>();
		for (const result of locals) {
			if (result.status !== 'fulfilled' || !result.value?.local) { continue; }
			const { id, local } = result.value;
			localCards.set(getMarketplaceConnectorId(installation.package.id, id), this.localCard(local, context));
			bindings.set(getMarketplaceConnectorId(installation.package.id, id), local.serverId);
		}
		// A local application's connection is independent of the package's MCP processes.
		if (context.target === ExtensionUiTarget.Agents && localCards.size && localCards.size === ids.length) {
			return { cards: localCards, bindings };
		}
		const catalog = await this.connectors.list().catch(() => undefined);
		if (!context.isCurrent()) { return undefined; }
		const cards = new Map<string, PluginConnector>();
		const issue = catalog?.packageIssues.get(installation.package.id);
		if (issue) {
			const rows = [{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: describeConnectorPackageIssue(issue) }];
			return { cards, bindings, section: { label: this.sectionLabel(), rows } };
		}
		for (const card of catalog ? await marketplacePluginConnectors(installation, catalog, this.extensions) : []) {
			if (card.account?.kind !== 'catalog') { continue; }
			const { id, mcpDeclarationId } = card.account.connector;
			if (localCards.has(id)) { continue; }
			cards.set(id, card);
			bindings.set(id, mcpDeclarationId);
		}
		for (const [id, card] of localCards) { cards.set(id, card); }
		return { cards, bindings };
	}
}
