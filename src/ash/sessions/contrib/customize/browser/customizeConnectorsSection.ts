import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IConnectorService } from '../../../../platform/connectors/common/connectorService.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IMcpServerManagementService } from '../../../../platform/mcp/common/mcpServerManagementService.js';
import { IMcpServerStatusService } from '../../../../platform/mcp/common/mcpServerStatusService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { getConnectorStatusLabel } from '../../../../workbench/contrib/chat/browser/aiCustomization/connectorPresentation.js';
import {
	addConnection,
	describeConnectorPackageIssue,
	describeMcpServerState,
	getHiddenMcpServerIds,
	getMarketplaceConnectorId,
	getMarketplaceMcpServerId,
} from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';
import { builtInPluginRegistry } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/builtInPluginRegistry.js';
import { ashPackageVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import { ExtensionsCapabilityInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import type { CustomizeItem } from './customizeItems.js';
import { readMarketplace } from './customizeMarketplace.js';
import type { CustomizeAddAction, CustomizeCatalog, CustomizeDiscoveryQuery, CustomizeSection, CustomizeSectionContribution, CustomizeSectionHost } from './customizeSectionRegistry.js';

export const connectorsSection: CustomizeSectionContribution = {
	id: 'connectors',
	label: localize('customize.connectors', 'Connectors'),
	installedLabel: localize('customize.connections', 'Connections'),
	icon: Lxicon.connectors,
	title: localize('customize.connectorsTitle', 'Bring your tools into the chat'),
	description: localize('customize.connectorsDescription', 'Connect your services and MCP servers to work with the context you need.'),
	sidebarOrder: 30,
	cacheDiscovery: true,
	showInstalledInSidebar: false,
	supportsSourceFilter: true,
	create: (service, host) => service.createInstance(CustomizeConnectorsSection, host),
};

class CustomizeConnectorsSection extends Disposable implements CustomizeSection {
	private readonly actions = new AbortController();

	constructor(
		private readonly host: CustomizeSectionHost,
		@ICustomizationMarketplaceService private readonly marketplace: ICustomizationMarketplaceService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
		@IMcpServerManagementService private readonly mcp: IMcpServerManagementService,
		@IMcpServerStatusService private readonly mcpStatus: IMcpServerStatusService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this._register(toDisposable(() => this.actions.abort()));
		this._register(connectors.onDidChange(host.refresh));
		this._register(mcp.onDidChange(host.refresh));
	}

	public getAddActions(): readonly CustomizeAddAction[] {
		return [
			this.host.browse,
			{
				id: 'connect', label: localize('customize.addConnection', 'Add connection'), icon: Lxicon.connectors,
				run: async () => {
					const target = await addConnection(this.connectors, this.mcp, this.quickInput, this.dialogs, this.actions.signal);
					if (target && this.host.isVisible()) {
						await this.host.openInput(new ExtensionsCapabilityInput(target));
					}
				},
			},
		];
	}

	public readDiscover(query: CustomizeDiscoveryQuery): Promise<CustomizeCatalog> {
		return readMarketplace(this.marketplace, this.extensions, CustomizationMarketplaceMediaType.McpServer, query);
	}

	public async readInstalled(): Promise<CustomizeCatalog> {
		// Independent owners can fail separately; keep usable accounts and servers visible.
		const [accounts, configuration, runtime, packages] = await Promise.allSettled([
			this.connectors.list(),
			this.mcp.isAvailable ? this.mcp.readConfiguration() : Promise.resolve(undefined),
			this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined),
			this.extensions.listInstalled(),
		]);
		const catalog = accounts.status === 'fulfilled' ? accounts.value : undefined;
		const connectors = catalog?.connectors ?? [];
		const installations = packages.status === 'fulfilled' ? packages.value : [];
		const packageServers = new Map(installations.flatMap(installation => installation.capabilities
			.filter(capability => capability.kind === 'mcp')
			.map(capability => [getMarketplaceMcpServerId(installation.package.id, capability.id), { installation, capability }] as const)));
		const linked = getHiddenMcpServerIds(installations, catalog);
		const items = new Map<string, CustomizeItem>();
		for (const connector of connectors) {
			const owner = connector.mcpDeclarationId
				? packageServers.get(connector.mcpDeclarationId)?.installation
				?? (connector.mcpServerId ? packageServers.get(connector.mcpServerId)?.installation : undefined)
				: installations.find(installation => installation.capabilities.some(capability => capability.kind === 'connector'
					&& getMarketplaceConnectorId(installation.package.id, capability.id) === connector.id));
			items.set(`connector/${connector.id}`, {
				id: `connector/${connector.id}`,
				name: connector.displayName,
				verified: owner ? ashPackageVerification(this.extensions, owner.package)
					: Array.from(builtInPluginRegistry.all).some(plugin => plugin.id.startsWith('ash.') && plugin.account?.connectorId === connector.id),
				loadIcon: owner?.summary?.hasIcon ? () => this.extensions.getPackageIcon(owner.package.id, owner.package.version) : undefined,
				description: connector.description,
				metadata: [
					getConnectorStatusLabel(connector),
					owner && localize('customize.connectionFromPlugin', 'From {0}', owner.summary?.displayName ?? owner.package.id),
				].filter(Boolean).join(' · '),
				getInput: () => new ExtensionsCapabilityInput({ kind: 'connector', connectorId: connector.id }),
			});
		}
		for (const [id, { installation, capability }] of packageServers) {
			if (linked.has(id)) {
				continue;
			}
			items.set(id, {
				id,
				name: capability.id,
				verified: ashPackageVerification(this.extensions, installation.package),
				loadIcon: installation.summary?.hasIcon ? () => this.extensions.getPackageIcon(installation.package.id, installation.package.version) : undefined,
				description: localize('customize.connectionFromPlugin', 'From {0}', installation.summary?.displayName ?? installation.package.id),
				getInput: () => new ExtensionsCapabilityInput({
					kind: 'mcp',
					serverId: id,
					installationId: installation.installationId,
					capabilityId: capability.reference.id,
				}),
			});
		}
		for (const server of configuration.status === 'fulfilled' ? (configuration.value?.servers ?? []) : []) {
			if (linked.has(server.id) || items.has(server.id)) {
				continue;
			}
			items.set(server.id, {
				id: server.id,
				name: server.displayName,
				description: localize('customize.standaloneMcp', 'Standalone MCP server · {0}', server.id),
				metadata:
					server.enablement === 'enabled'
						? localize('customize.enabled', 'Enabled')
						: localize('customize.disabled', 'Disabled'),
				getInput: () => new ExtensionsCapabilityInput({ kind: 'mcp', serverId: server.id }),
			});
		}
		for (const server of runtime.status === 'fulfilled' ? (runtime.value?.servers ?? []) : []) {
			if (linked.has(server.id)) {
				continue;
			}
			const existing = items.get(server.id);
			items.set(server.id, {
				...existing,
				id: server.id,
				name: server.displayName || existing?.name || server.id,
				description: existing?.description ?? server.id,
				metadata: describeMcpServerState(server.state),
				getInput: existing?.getInput ?? (() => new ExtensionsCapabilityInput({ kind: 'mcp', serverId: server.id })),
			});
		}
		return {
			items: [...items.values()],
			note: [accounts, configuration, runtime, packages]
				.flatMap(result => (result.status === 'rejected' ? [String(result.reason)] : []))
				.concat(Array.from(catalog?.packageIssues ?? [], ([id, issue]) => `${id} · ${describeConnectorPackageIssue(issue)}`))
				.join('\n'),
		};
	}
}
