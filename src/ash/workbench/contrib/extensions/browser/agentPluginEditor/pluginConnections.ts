import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { IConnectorService } from '../../../../../platform/connectors/common/connectorService.js';
import { IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerStatusService } from '../../../../../platform/mcp/common/mcpServerStatusService.js';
import { ExtensionsInputSource, type ExtensionsInput } from '../../common/extensionsInput.js';
import type { ExtensionDetailSection, ExtensionOverviewWidget } from '../extensionDetails.js';
import type { ExtensionFeature, ExtensionFeatureContext, ExtensionPackage } from '../extensionFeatures.js';
import { describeConnectorPackageIssue, describeMcpServerState, getMarketplaceMcpServerId } from '../extensionsActions.js';
import { type PluginConnector, PluginConnectors } from './pluginConnectors.js';
import { builtInPluginConnector, marketplacePluginConnectors } from './pluginConnectorSources.js';

interface LocalPluginConnection {
	readonly name: string;
	readonly label: string;
	readonly status: string;
	readonly available: boolean;
	readonly serverId: string;
	run(isCurrent: () => boolean): Promise<void>;
}

type LocalConnectionProvider = (accessor: ServicesAccessor, installation: ExtensionsInstalledPackage) => Promise<LocalPluginConnection | undefined>;
const localConnections = new Map<string, LocalConnectionProvider>();

/** The provider owns the connector contract and verifies its binding to the installed package. */
export function registerLocalPluginConnection(capabilityId: string, create: LocalConnectionProvider): void {
	if (localConnections.has(capabilityId)) { throw new Error(`Duplicate local connection: ${capabilityId}`); }
	localConnections.set(capabilityId, create);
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
		if (pkg.source !== ExtensionsInputSource.Registry || pkg.installation?.state !== 'installed') { return undefined; }
		const { installation } = pkg;
		const providers = new Set(installation.capabilities.flatMap(capability => {
			const create = capability.kind === 'connector' && localConnections.get(capability.id);
			return create ? [create] : [];
		}));
		const resolved = await Promise.all([...providers].map(create => this.instantiation.invokeFunction(create, installation)));
		if (!context.isCurrent()) { return undefined; }
		const locals = resolved.filter(local => local !== undefined);
		const connections = await this.readPackageConnections(installation, locals);
		if (!connections || !context.isCurrent()) { return undefined; }
		const { cards, section } = connections;
		const localCards = pkg.enabled ? locals.map((local): PluginConnector => ({
			name: local.name, icon: Lxicon.connectors, enabled: local.available,
			account: {
				kind: 'local', status: local.status, label: local.label,
				run: async () => {
					await local.run(context.isCurrent);
					if (context.isCurrent()) { await context.refresh(); }
				},
			},
		})) : [];
		const all = [...localCards, ...cards];
		return { section, overview: all.length ? this.connectorWidget(all) : undefined };
	}

	private connectorWidget(cards: readonly PluginConnector[]): ExtensionOverviewWidget {
		return { mount: container => this.instantiation.createInstance(PluginConnectors).mount(container, cards) };
	}

	private async readPackageConnections(
		installation: ExtensionsInstalledPackage, locals: readonly LocalPluginConnection[],
	): Promise<{ cards: PluginConnector[]; section?: ExtensionDetailSection; } | undefined> {
		const capabilities = installation.capabilities.filter(capability => capability.kind === 'mcp');
		if (!capabilities.length && !installation.capabilities.some(item => item.kind === 'connector')) { return undefined; }
		const [accounts, runtime] = await Promise.allSettled([
			this.connectors.list(),
			capabilities.length && this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined),
		]);
		const label = localize({ bundle: 'ash.extensions', key: 'packageConnections' }, 'Plugin connections');
		const catalog = accounts.status === 'fulfilled' ? accounts.value : undefined;
		const issue = catalog?.packageIssues.get(installation.package.id);
		if (issue) {
			const rows = [{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: describeConnectorPackageIssue(issue) }];
			return { cards: [], section: { label, rows } };
		}
		const cards = catalog ? await marketplacePluginConnectors(installation, catalog, this.extensions) : [];
		const linked = new Set(cards.map(card => card.account?.kind === 'catalog' ? card.account.connector.mcpDeclarationId : undefined));
		for (const local of locals) { linked.add(local.serverId); }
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
