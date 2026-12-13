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
import { getRegistryPluginIcon } from './agentPluginItems.js';
import { type PluginConnector, PluginConnectors } from './pluginConnectors.js';
import { builtInPluginConnector, marketplacePluginConnectors } from './pluginConnectorSources.js';

interface LocalPluginConnection {
	readonly name: string;
	readonly status: 'connected' | 'disconnected' | 'unavailable';
	readonly serverId: string;
	run(isCurrent: () => boolean): Promise<void>;
}

type LocalConnectionProvider = (accessor: ServicesAccessor, installation: ExtensionsInstalledPackage) => Promise<LocalPluginConnection | undefined>;
const localConnections = new Map<string, LocalConnectionProvider>();

interface ToolPreview {
	readonly version: string;
	readonly connector: string;
	readonly servers: ReadonlyMap<string, readonly string[]>;
}

const toolPreviews = new Map<string, ToolPreview[]>();

/** Static release metadata only. Previewing a package must never acquire or run it. */
export function registerPluginToolPreview(packageId: string, preview: ToolPreview): void {
	const releases = toolPreviews.get(packageId) ?? [];
	releases.push(preview);
	toolPreviews.set(packageId, releases);
}

/** The provider owns the connector contract and verifies its binding to the installed package. */
export function registerLocalPluginConnection(capabilityId: string, create: LocalConnectionProvider): void {
	if (localConnections.has(capabilityId)) { throw new Error(`Duplicate local connection: ${capabilityId}`); }
	localConnections.set(capabilityId, create);
}

function previewStatus(installation: ExtensionsInstalledPackage | undefined, enabled: boolean): string {
	if (!installation) { return localize({ bundle: 'ash.extensions', key: 'pluginInstallToConnect' }, 'Install the plugin to connect.'); }
	if (installation.state === 'pendingRemoval') { return localize({ bundle: 'ash.extensions', key: 'removalPending' }, 'Removal pending'); }
	if (!enabled) { return localize({ bundle: 'ash.extensions', key: 'mcpDisabled' }, 'Disabled'); }
	return localize({ bundle: 'ash.extensions', key: 'mcpUnavailable' }, 'Unavailable');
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
		const live = installation?.state === 'installed' && pkg.enabled
			? await this.readPackageConnections(installation, ids, context) : undefined;
		if (!context.isCurrent()) { return undefined; }
		if (!ids.length && !live?.section) { return undefined; }
		const previews = toolPreviews.get(source.package.id);
		const cards = ids.map((id): PluginConnector => {
			const preview = previews?.find(entry => entry.version === source.package.version && entry.connector === id);
			const names = preview && source.capabilities.flatMap(item => item.kind === 'mcp' ? preview.servers.get(item.id) ?? [] : []);
			const card = live?.cards.get(getMarketplaceConnectorId(source.package.id, id)) ?? {
				name: ids.length === 1 ? details?.displayName ?? input.summary.displayName : id,
				icon: getRegistryPluginIcon(source.package.id),
				account: { kind: 'preview' as const, status: previewStatus(installation, pkg.enabled) },
			};
			return names?.length && !card.tools && card.account?.kind !== 'local' ? { ...card, tools: { kind: 'preview', names } } : card;
		});
		return { section: live?.section, overview: cards.length ? this.connectorWidget(cards, source.package) : undefined };
	}

	private localCard(local: LocalPluginConnection, context: ExtensionFeatureContext): PluginConnector {
		return {
			name: local.name, icon: Lxicon.connectors,
			account: {
				kind: 'local',
				connected: local.status === 'connected',
				run: local.status !== 'unavailable' ? async () => {
					await local.run(context.isCurrent);
					if (context.isCurrent()) { await context.refresh(); }
				} : undefined,
			},
		};
	}

	private connectorWidget(cards: readonly PluginConnector[], pkg?: ExtensionsPackageRef): ExtensionOverviewWidget {
		return {
			mount: container => this.instantiation.createInstance(PluginConnectors).mount(
				container, cards, pkg ? this.extensions.getPackageIcon(pkg.id, pkg.version) : undefined,
			),
		};
	}

	private async readPackageConnections(
		installation: ExtensionsInstalledPackage, ids: readonly string[], context: ExtensionFeatureContext,
	): Promise<{ cards: Map<string, PluginConnector>; section?: ExtensionDetailSection; } | undefined> {
		const capabilities = installation.capabilities.filter(capability => capability.kind === 'mcp');
		if (!capabilities.length && !ids.length) { return undefined; }
		const locals = await Promise.allSettled(ids.map(async id => {
			const create = localConnections.get(id);
			return create ? { id, local: await this.instantiation.invokeFunction(create, installation) } : undefined;
		}));
		if (!context.isCurrent()) { return undefined; }
		const localCards = new Map<string, PluginConnector>();
		const linked = new Set<string>();
		for (const result of locals) {
			if (result.status !== 'fulfilled' || !result.value?.local) { continue; }
			const { id, local } = result.value;
			localCards.set(getMarketplaceConnectorId(installation.package.id, id), this.localCard(local, context));
			linked.add(local.serverId);
		}
		// A local application's connection is independent of the package's MCP processes.
		if (context.target === ExtensionUiTarget.Agents && localCards.size && localCards.size === ids.length) {
			return { cards: localCards };
		}
		const [accounts, runtime] = await Promise.allSettled([
			this.connectors.list(),
			capabilities.length && this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined),
		]);
		if (!context.isCurrent()) { return undefined; }
		const label = localize({ bundle: 'ash.extensions', key: 'packageConnections' }, 'Plugin connections');
		const cards = new Map<string, PluginConnector>();
		const catalog = accounts.status === 'fulfilled' ? accounts.value : undefined;
		const issue = catalog?.packageIssues.get(installation.package.id);
		if (issue) {
			const rows = [{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: describeConnectorPackageIssue(issue) }];
			return { cards, section: { label, rows } };
		}
		for (const card of catalog ? await marketplacePluginConnectors(installation, catalog, this.extensions) : []) {
			if (card.account?.kind !== 'catalog') { continue; }
			const { id, mcpDeclarationId } = card.account.connector;
			cards.set(id, card);
			if (mcpDeclarationId) { linked.add(mcpDeclarationId); }
		}
		for (const [id, card] of localCards) { cards.set(id, card); }
		const servers = runtime.status === 'fulfilled' ? runtime.value?.servers ?? [] : [];
		const missingStatus = runtime.status === 'fulfilled' && runtime.value
			? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
			: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
		const rows: { label: string; value: string; }[] = [];
		for (const capability of capabilities) {
			const id = getMarketplaceMcpServerId(installation.package.id, capability.id);
			if (linked.has(id)) { continue; }
			const server = servers.find(entry => entry.id === id);
			rows.push({
				label: server?.displayName || capability.id,
				value: server ? describeMcpServerState(server.state) : missingStatus,
			});
		}
		return { cards, section: rows.length ? { label, rows } : undefined };
	}
}
