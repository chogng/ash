import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceService } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IExtensionManagementService, type ExtensionsPackageSummary } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IPluginManagementService } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { IExtensionApi } from '../../../../platform/extensions/common/extensionApi.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { MainThreadLocalization } from '../../../../workbench/api/browser/mainThreadLocalization.js';
import { getBuiltInAgentPlugin, getRegistryPluginIcon } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/agentPluginItems.js';
import { builtInSkillOwner, localSkillOwner, registrySkillOwner, type PluginSkillOwner } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginSkills.js';
import { builtInPluginRegistry } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/builtInPluginRegistry.js';
import { ashPackageVerification } from '../../../../workbench/contrib/extensions/browser/extensionReleaseFacts.js';
import { AgentPluginEditorInput } from '../../../../workbench/contrib/extensions/common/agentPluginEditorInput.js';
import { ExtensionsInput, ExtensionsInputSource, getPackageDisplayIdentity, getPackageIcon } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { installedPackageInput, type CustomizeItem } from './customizeItems.js';
import { marketplaceItem, readMarketplace } from './customizeMarketplace.js';
import { mountPluginUpload } from './customizePluginUpload.js';
import type { CustomizeAddAction, CustomizeCatalog, CustomizeDiscoveryQuery, CustomizeSection, CustomizeSectionContribution, CustomizeSectionHost } from './customizeSectionRegistry.js';

// Editor packages explicitly offered in the Agent Window use the same refreshed index as plugins.
interface EditorPlugin {
	readonly id: string;
	readonly source: string;
	matches(packageId: string): boolean;
}

const editorPlugins: EditorPlugin[] = [];
const pluginBrowseOptions = { packageType: 'plugin', limit: 200 };

export function registerEditorPlugin(plugin: EditorPlugin): void {
	if (editorPlugins.some(item => item.id === plugin.id)) { throw new Error(`Duplicate editor plugin: ${plugin.id}`); }
	editorPlugins.push(plugin);
}

function isEditorPlugin(id: string): boolean {
	return editorPlugins.some(plugin => plugin.matches(id));
}

export const pluginsSection: CustomizeSectionContribution = {
	id: 'plugins',
	label: localize('customize.plugins', 'Plugins'),
	icon: Lxicon.extensions,
	title: localize('customize.pluginsTitle', 'Make Ash your own'),
	description: localize('customize.pluginsDescription', 'Explore plugins and MCP servers that add tools and connect services to your workspace.'),
	cacheDiscovery: true,
	supportsSourceFilter: true,
	create: (service, host) => service.createInstance(CustomizePluginsSection, host),
};

function skillOwners(...owners: (PluginSkillOwner | undefined)[]): PluginSkillOwner[] {
	return owners.filter(owner => owner !== undefined);
}

class CustomizePluginsSection extends Disposable implements CustomizeSection {
	constructor(
		private readonly host: CustomizeSectionHost,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@ICustomizationMarketplaceService private readonly marketplace: ICustomizationMarketplaceService,
		@IExtensionApi private readonly extensionCatalog: IExtensionApi,
		@IPluginManagementService private readonly plugins: IPluginManagementService,
		@ICommandService private readonly commands: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this._register(extensions.onDidChangeInstalled(host.refresh));
		this._register(plugins.onDidChange(host.refresh));
	}

	public getAddActions(): readonly CustomizeAddAction[] {
		return [
			{
				id: 'uploadPlugin', label: localize('customize.uploadPlugin', 'Upload plugin'), icon: Lxicon.exportTray,
				run: () => this.host.openAddPage((container, signal) => mountPluginUpload(container, signal, this.plugins, this.host)),
			},
			{
				id: 'local', label: localize('customize.installLocal', 'Install from workspace'), icon: Lxicon.folder,
				run: async () => { await this.commands.executeCommand('ash.extensions.installLocal'); },
			},
			{
				id: 'git', label: localize('customize.installGit', 'Install from Git repository'), icon: Lxicon.sourceControl,
				run: async () => { await this.commands.executeCommand('ash.extensions.installFromGit'); },
			},
		];
	}

	public async readDiscover(request: CustomizeDiscoveryQuery): Promise<CustomizeCatalog> {
		// Only standalone servers need a second feed. Bundled MCP capabilities already belong to their plugin.
		const servers = readMarketplace(this.marketplace, this.extensions, CustomizationMarketplaceMediaType.McpServer, request);
		if (request.cursor) return servers;
		const [plugins, mcp] = await Promise.all([this.readPluginPackages(request), servers]);
		return {
			items: [...plugins.items, ...mcp.items],
			cursor: mcp.cursor,
			sourceFailed: !!plugins.note || mcp.sourceFailed,
			note: [plugins.note, plugins.items.length && !this.marketplace.sources.length ? undefined : mcp.note].filter(Boolean).join(' · '),
		};
	}

	private async readPluginPackages({ query, forceRefresh, sourceId }: CustomizeDiscoveryQuery): Promise<CustomizeCatalog> {
		const [snapshot, builtIn] = await Promise.all([
			forceRefresh ? this.extensions.refreshBrowse(query, pluginBrowseOptions) : this.extensions.browse(query, pluginBrowseOptions),
			this.readBuiltInPlugins().catch(() => []),
		]);
		const extras = await Promise.all(editorPlugins
			.filter(plugin => (!sourceId || plugin.source === sourceId) && !snapshot.unavailableSources.includes(plugin.source))
			.map(plugin => this.extensions.get(plugin.id).catch(() => undefined)));
		const packages = snapshot.packages.filter(summary => !isEditorPlugin(summary.id)
			&& (!sourceId || (getPackageDisplayIdentity(summary.id).registry ?? this.marketplace.sources[0]?.id) === sourceId));
		const normalizedQuery = query.toLowerCase();
		for (const extra of extras) {
			if (!extra || ![extra.package.id, extra.displayName, extra.description].some(value => value.toLowerCase().includes(normalizedQuery))) { continue; }
			packages.push({
				id: extra.package.id, version: extra.package.version, packageType: extra.packageType,
				displayName: extra.displayName, description: extra.description, uiTargets: extra.uiTargets, updatedAt: extra.updatedAt,
			});
		}
		return {
			items: packages.map(summary => marketplaceItem(this.extensions, summary, snapshot.installed,
				builtIn.find(item => item.registryIds?.includes(summary.id)), getRegistryPluginIcon(summary.id))),
			note: snapshot.unavailableSources.filter(id => !sourceId || id === sourceId).join(' · '),
		};
	}

	public async readInstalled(): Promise<CustomizeCatalog> {
		// Built-in providers, registry installations and local packages have independent owners.
		const [builtIn, registry, local] = await Promise.allSettled([
			this.readBuiltInPlugins(),
			this.extensions.listInstalled(),
			this.plugins.list(),
		]);
		// Installation IDs include the version and digest. Keep timestamp ties stable across upgrades.
		const installed = registry.status === 'fulfilled' ? [...registry.value].sort((left, right) =>
			(left.successorId ?? left.package.id).localeCompare(right.successorId ?? right.package.id)) : [];
		const localPlugins = local.status === 'fulfilled' ? local.value.packages : [];
		const nativePlugins = builtIn.status === 'fulfilled' ? builtIn.value : [];
		const registryPlugins = installed.filter(({ package: { id }, summary, capabilities }) => {
			if (nativePlugins.some(item => item.registryIds?.includes(id))) return false;
			if (isEditorPlugin(id)) return true;
			if (summary?.packageType === 'skill') return false;
			if (capabilities.some(capability => capability.kind === 'editorExtension')) return summary?.packageType === 'plugin';
			// Older installs can lack a saved summary. A plugin bundling skills also exposes MCP or a connector.
			return !!summary || !capabilities.some(capability => capability.kind === 'skill')
				|| capabilities.some(capability => capability.kind === 'mcp' || capability.kind === 'connector');
		});
		return {
			note: [builtIn, registry, local]
				.flatMap(result => result.status === 'rejected' ? [String(result.reason)] : [])
				.join('\n'),
			items: [
				...nativePlugins.map(item => {
					const companions = installed.filter(entry => item.registryIds?.includes(entry.package.id));
					return companions.length ? {
						...item,
						firstInstalledAt: companions.reduce<number | undefined>((first, entry) =>
							entry.firstInstalledAt === undefined ? first : Math.min(first ?? Infinity, entry.firstInstalledAt), undefined),
						skillOwners: [...item.skillOwners ?? [], ...skillOwners(...companions.map(registrySkillOwner))],
					} : item;
				}),
				...registryPlugins.map(installation => {
					const { id, version } = installation.package;
					const { identifier, registry: source } = getPackageDisplayIdentity(id);
					const name = installation.summary?.displayName.trim() || id;
					return {
						id: installation.installationId, registryIds: [installation.successorId ?? id],
						loadIcon: () => this.extensions.getPackageIcon(id, version),
						firstInstalledAt: installation.firstInstalledAt,
						verified: ashPackageVerification(this.extensions, installation.package),
						icon: getRegistryPluginIcon(id),
						skillOwners: skillOwners(registrySkillOwner(installation)),
						name,
						description: installation.summary?.description || (name === id
							? installation.capabilities.map(capability => capability.kind).join(' · ')
							: `${identifier} · ${version}`),
						metadata: [
							// Keep independent registries distinguishable when their display names match.
							source && source !== 'ash' ? id : undefined,
							installation.state === 'pendingRemoval' ? localize('customize.removing', 'Removal pending') : undefined,
						].filter(Boolean).join(' · ') || undefined,
						getInput: () => installedPackageInput(installation, name),
					};
				}),
				...localPlugins.map(plugin => ({
					id: `local/${plugin.id}/${plugin.digest}`,
					firstInstalledAt: plugin.firstInstalledAt,
					name: plugin.displayName,
					icon: getPackageIcon(plugin.iconSlug),
					skillOwners: skillOwners(localSkillOwner(plugin)),
					description: plugin.description ?? localize('customize.localPlugin', 'Local plugin'),
					getInput: () => new AgentPluginEditorInput(
						{
							id: plugin.id,
							version: plugin.version,
							displayName: plugin.displayName,
							iconSlug: plugin.iconSlug,
							description: plugin.description ?? '',
							packageType: 'editorExtension',
						},
						plugin.digest,
					),
				})),
			],
		};
	}

	private async readBuiltInPlugins(): Promise<CustomizeItem[]> {
		const catalog = await this.extensionCatalog.list('cached', { includeDisabled: true });
		const candidates = catalog.extensions.flatMap(extension => {
			if (extension.sourceKind !== 'builtIn') {
				return [];
			}
			const plugin = getBuiltInAgentPlugin(JSON.parse(extension.manifestJson), this.host.document);
			return plugin ? [{ extension, plugin }] : [];
		});
		if (!candidates.length) {
			return [];
		}
		const { providers } = await this.extensions.listBuiltInProviders();
		const localization = this.instantiationService.createInstance(MainThreadLocalization);
		const items: CustomizeItem[] = [];
		for (const { extension, plugin } of candidates) {
			if (!providers.some(item => item.id === extension.id)) {
				continue;
			}
			const manifest = JSON.parse(await localization.localizeManifest(extension.id, extension.manifestJson, catalog.generation));
			const summary: ExtensionsPackageSummary = {
				id: extension.id,
				version: extension.version,
				packageType: 'editorExtension',
				displayName: typeof manifest.displayName === 'string' && !manifest.displayName.startsWith('%') ? manifest.displayName : extension.name,
				description: typeof manifest.description === 'string' && !manifest.description.startsWith('%') ? manifest.description : '',
				uiTargets: manifest.ashUiTargets,
			};
			items.push({
				id: `builtIn/${extension.id}`,
				icon: plugin.icon,
				verified: extension.id.startsWith('ash.'),
				// Only the full official identity is superseded by the bundled integration.
				registryIds: builtInPluginRegistry.get(extension.id)?.registryIds,
				skillOwners: skillOwners(builtInSkillOwner(plugin)),
				name: summary.displayName,
				description: summary.description,
				getInput: () => new ExtensionsInput(summary, undefined, ExtensionsInputSource.BuiltIn),
			});
		}
		return items;
	}
}
