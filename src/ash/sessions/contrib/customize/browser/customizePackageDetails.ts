import { documentConnectorAction } from '../../docs/browser/documentConnection.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConnectorService } from '../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IGlobalExtensionEnablementService } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { ExtensionUiTarget, IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IPluginManagementService } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { toExtensionResourceURI } from '../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { IExtensionApi, type ExtensionDescriptor } from '../../../../platform/extensions/common/extensionApi.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMcpServerManagementService } from '../../../../platform/mcp/common/mcpServerManagementService.js';
import { IMcpServerStatusService } from '../../../../platform/mcp/common/mcpServerStatusService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { MainThreadLocalization } from '../../../../workbench/api/browser/mainThreadLocalization.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AgentPluginEditorInput } from '../../../../workbench/contrib/extensions/common/agentPluginEditorInput.js';
import { getExtensionAttribution } from '../../../../workbench/contrib/extensions/common/extensionAttribution.js';
import { ExtensionsInput, ExtensionsInputSource, type ExtensionsCapabilityInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { changeExtensionPackage, describeExtensionCapabilities } from '../../../../workbench/contrib/extensions/browser/extensionEditor.js';
import { describePluginPermission, reviewLocalExtensionPermissions, uninstallAgentPlugin } from '../../../../workbench/contrib/extensions/browser/agentPluginActions.js';
import { findInstalledPlugin, getBuiltInAgentPlugin, getRegistryPluginIcon } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/agentPluginItems.js';
import { type PluginConnector, PluginConnectors } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginConnectors.js';
import { builtInPluginConnector, marketplacePluginConnectors } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginConnectorSources.js';
import { builtInSkillOwner, localSkillOwner, PluginSkills, registrySkillOwner, type PluginSkillOwner } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginSkills.js';
import { PluginToolPermissions } from '../../../../workbench/contrib/extensions/browser/agentPluginEditor/pluginToolPermissions.js';
import {
	customizeDetailRegistry, type ExtensionDetailAction, type ExtensionDetailContext, type ExtensionDetailDocument,
	type ExtensionDetailEnablement, type ExtensionDetailFacts, type ExtensionDetailIcon, type ExtensionDetailProvider,
	type ExtensionDetailResource, type ExtensionDetailSection, type ExtensionDetails, type ExtensionDetailTab, type ExtensionDetailWidget,
} from './customizeDetails.js';
import {
	changeExtensionEnablement, describeConnectorPackageIssue,
	describeMcpServerState, getMarketplaceMcpServerId, reviewExtensionExecution,
} from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';

interface LocalizedPackage {
	readonly descriptor: ExtensionDescriptor;
	readonly generation: number;
	readonly manifest: Record<string, unknown>;
}

class PackageDetailsProviders {
	private readonly localization: MainThreadLocalization;

	constructor(
		private readonly input: ExtensionsInput,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IGlobalExtensionEnablementService private readonly enablement: IGlobalExtensionEnablementService,
		@IPluginManagementService private readonly plugins: IPluginManagementService,
		@IMcpServerStatusService private readonly mcpStatus: IMcpServerStatusService,
		@IMcpServerManagementService private readonly mcpManagement: IMcpServerManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
		@IEditorService private readonly editors: IEditorService,
		@IExtensionApi private readonly editorExtensions: IExtensionApi,
		@IOpenerService private readonly opener: IOpenerService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		this.localization = instantiation.createInstance(MainThreadLocalization);
	}

	public builtIn(): ExtensionDetailProvider {
		return {
			onDidChange: Event.any(this.extensions.onDidChangeInstalled, this.enablement.onDidChangeEnablement, this.connectors.onDidChange),
			preview: () => this.preview(),
			resolve: context => this.resolveBuiltIn(context),
		};
	}

	public local(): ExtensionDetailProvider {
		return {
			onDidChange: this.plugins.onDidChange,
			preview: () => this.preview(),
			resolve: context => this.resolveLocal(context),
		};
	}

	public registry(): ExtensionDetailProvider {
		return {
			onDidChange: Event.any(this.extensions.onDidChangeInstalled, this.enablement.onDidChangeEnablement, this.mcpManagement.onDidChange, this.connectors.onDidChange),
			preview: () => ({
				...this.preview(),
				icon: {
					glyph: this.input.summary.packageType === 'skill' ? Lxicon.skill : getRegistryPluginIcon(this.input.summary.id),
					loadRegistryIcon: () => this.extensions.getPackageIcon(this.input.summary.id, this.input.summary.version),
				},
			}),
			resolve: context => this.resolveRegistry(context),
		};
	}

	private preview(): ExtensionDetails {
		const { summary } = this.input;
		const icon = this.input.getIcon();
		return {
			title: summary.displayName, description: summary.description,
			facts: { identifier: summary.id, version: summary.version, windows: summary.uiTargets },
			icon: { glyph: Lxicon.extensions, uri: icon instanceof URI ? icon : undefined },
		};
	}

	private async resolveBuiltIn(context: ExtensionDetailContext): Promise<void> {
		const catalog = await this.editorExtensions.list('cached', { includeDisabled: true });
		if (!context.isCurrent()) { return; }
		const extension = catalog.extensions.find(value => value.sourceKind === 'builtIn' && value.id === this.input.summary.id);
		if (!extension) { throw new Error(localize({ bundle: 'ash.extensions', key: 'extensionMissing' }, 'This extension is no longer installed. Refresh Extensions.')); }
		const manifest = JSON.parse(await this.localization.localizeManifest(extension.id, extension.manifestJson, catalog.generation));
		if (!context.isCurrent()) { return; }
		const plugin = getBuiltInAgentPlugin(manifest, context.document, ExtensionUiTarget.Agents);
		const name = getExtensionAttribution(manifest);
		const facts: ExtensionDetailFacts = {
			identifier: extension.id, version: extension.version, windows: manifest.ashUiTargets, updated: plugin?.updatedAt,
			developer: name ? { name, verified: !!plugin && name === 'Ash' && extension.id.startsWith('ash.') } : undefined,
		};
		context.update({
			facts, status: '', overview: plugin?.overview,
			...(plugin ? { icon: { glyph: plugin.icon } } : {}),
		});
		void this.loadPackageDocument(context, facts, { descriptor: extension, generation: catalog.generation, manifest });
		const featuresLabel = localize({ bundle: 'ash.extensions', key: 'detailFeatures' }, 'Features');
		const skills = this.skillsTab(builtInSkillOwner(plugin), context);
		const tabs: ExtensionDetailTab[] = [];
		if ((manifest.ashRuntime?.kind === 'rust' && !manifest.browser) || !!manifest.ashLanguageServers) {
			const catalog = await this.extensions.listBuiltInProviders();
			if (!context.isCurrent()) { return; }
			const provider = catalog.providers.find(value => value.id === extension.id);
			if (!provider) {
				context.update({ status: localize({ bundle: 'ash.extensions', key: 'backendUnavailable' }, 'This provider is unavailable on the connected backend.') });
				return;
			}
			const capabilities: string[] = manifest.ashRuntime?.capabilities ?? manifest.ashLanguageServers?.servers?.map((server: { id: string; }) => server.id) ?? [];
			if (capabilities.length) { tabs.push({ id: 'features', label: featuresLabel, content: { kind: 'text', text: capabilities.join('\n') } }); }
			let overviewWidget: ExtensionDetailWidget | undefined;
			if (plugin?.connector) {
				const item = await builtInPluginConnector(plugin.connector, provider, this.input.summary.displayName, plugin.icon, this.connectors, this.instantiation);
				if (!context.isCurrent()) { return; }
				if (item) { overviewWidget = this.connectorWidget([item]); }
			}
			if (plugin && provider.tools?.length) {
				tabs.push({
					id: 'permissions', label: localize({ bundle: 'ash.extensions', key: 'pluginPermissionsHeading' }, 'Permissions'), wide: true,
					content: { kind: 'widget', mount: container => this.instantiation.createInstance(PluginToolPermissions, container, provider.id, catalog, plugin) },
				});
			}
			if (skills) { tabs.push(skills); }
			context.update({
				tabs, overviewWidget,
				status: catalog.canChangeEnablement ? '' : localize({ bundle: 'ash.extensions', key: 'providerEnablementReadOnly' }, 'This connection cannot enable or disable backend providers. Use an authorized desktop or remote host to manage this provider.'),
				enablement: this.switchEnablement(provider.enabled, catalog.canChangeEnablement === true),
			});
			return;
		}
		const enabled = !this.enablement.getDisabledExtensions().some(value => value.id === extension.id.toLowerCase());
		const features = Object.keys(manifest.contributes ?? {});
		const languagePack = !!manifest.contributes?.localizations?.length;
		if (features.length) { tabs.push({ id: 'features', label: featuresLabel, content: { kind: 'text', text: features.join('\n') } }); }
		if (skills) { tabs.push(skills); }
		context.update({
			tabs, enablement: this.switchEnablement(enabled, !languagePack),
			status: languagePack ? localize({ bundle: 'ash.extensions', key: 'languagePackEnablement' }, 'Language packs are managed through the display language setting and cannot be disabled.') : '',
		});
	}

	private async resolveLocal(context: ExtensionDetailContext): Promise<void> {
		const { packages } = await this.plugins.list();
		if (!context.isCurrent()) { return; }
		const plugin = findInstalledPlugin(packages, this.input);
		if (!plugin) { throw new Error(localize({ bundle: 'ash.extensions', key: 'extensionMissing' }, 'This extension is no longer installed. Refresh Extensions.')); }
		const permissions = localize({ bundle: 'ash.extensions', key: 'pluginPermissionsHeading' }, 'Permissions');
		const skills = this.skillsTab(localSkillOwner(plugin), context);
		context.update({
			title: plugin.displayName,
			description: this.input.summary.description || localize({ bundle: 'ash.extensions', key: 'localPlugin' }, 'Local plugin'),
			facts: {
				identifier: plugin.id, version: plugin.version, windows: plugin.uiTargets,
			},
			sections: [{ rows: [{ label: localize({ bundle: 'ash.extensions', key: 'detailDigest' }, 'Package digest'), value: plugin.digest }] }],
			tabs: [{
				id: 'permissions', label: permissions, content: {
					kind: 'text', heading: permissions, text: [
						localize({ bundle: 'ash.extensions', key: 'localExtensionDigest' }, 'Package digest: {0}', plugin.digest),
						...plugin.permissions.map(describePluginPermission),
					].join('\n\n')
				},
			}, ...(skills ? [skills] : [])],
			enablement: {
				...this.switchEnablement(plugin.enabled, plugin.enabled || !plugin.revoked),
				change: async checked => {
					using target = new AgentPluginEditorInput(this.input.summary, plugin.digest);
					await this.setEnabled(target, checked);
				},
			},
			actions: [{
				label: plugin.granted ? localize({ bundle: 'ash.extensions', key: 'revokeLocalExtension' }, 'Revoke permissions') : localize({ bundle: 'ash.extensions', key: 'grantLocalExtension' }, 'Grant permissions'),
				enabled: plugin.granted || !plugin.revoked,
				run: async () => { await reviewLocalExtensionPermissions(plugin, this.plugins, this.dialogs); await context.refresh(); },
			}, {
				label: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'), enabled: !plugin.enabled && !plugin.granted,
				run: async () => { if (await uninstallAgentPlugin(plugin, this.plugins, this.dialogs)) { context.dismiss(localize({ bundle: 'ash.extensions', key: 'uninstalled' }, 'Uninstalled')); } },
			}],
			status: '',
		});
	}

	private async resolveRegistry(context: ExtensionDetailContext): Promise<void> {
		const { input } = this;
		const installed = await this.extensions.listInstalled();
		if (!context.isCurrent()) { return; }
		const installation = installed.find(entry => input.installationId ? entry.installationId === input.installationId : entry.package.id === input.summary.id && entry.package.version === input.summary.version);
		// An installation remains manageable when its registry cannot be reached.
		const details = await this.extensions.get(input.summary.id, input.summary.version).catch(error => {
			if (!installation) { throw error; }
			return undefined;
		});
		if (!context.isCurrent()) { return; }
		const facts: ExtensionDetailFacts = {
			identifier: input.summary.id, version: input.summary.version, windows: details ? details.uiTargets : input.summary.uiTargets,
		};
		const sections: ExtensionDetailSection[] = [{ rows: [{ label: localize({ bundle: 'ash.extensions', key: 'detailDigest' }, 'Package digest'), value: installation?.package.digest ?? '' }] }];
		const description = details?.description ?? input.summary.description;
		const packageType = details?.packageType ?? input.summary.packageType;
		const skills = this.skillsTab(packageType === 'skill' ? undefined : registrySkillOwner(installation), context);
		const features = details ? describeExtensionCapabilities(details) : installation?.capabilities.map(capability => `${capability.kind}: ${capability.id}`).join('\n') ?? '';
		const tabs: ExtensionDetailTab[] = [];
		if (features) {
			tabs.push({ id: 'features', label: localize({ bundle: 'ash.extensions', key: 'detailFeatures' }, 'Features'), content: { kind: 'text', text: features } });
		}
		if (skills) { tabs.push(skills); }
		const hasInstalled = installed.some(entry => entry.package.id === input.summary.id);
		const actions: ExtensionDetailAction[] = [];
		const mutate = async (operation: 'install' | 'update' | 'uninstall') => {
			const result = await changeExtensionPackage(this.extensions, this.dialogs, this.notifications, operation, details, installation);
			if (result !== undefined && context.isCurrent()) {
				if (result) {
					await context.refresh(new ExtensionsInput({ ...input.summary, version: result.package.version }, result.installationId));
				} else {
					await context.refresh();
				}
			}
		};
		const local = installation && await this.instantiation.invokeFunction(documentConnectorAction, installation);
		if (!context.isCurrent()) { return; }
		if (installation) {
			actions.push(
				{ label: localize({ bundle: 'ash.extensions', key: 'update' }, 'Update'), run: () => mutate('update'), enabled: installation.state === 'installed', primary: true },
				{ label: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'), run: () => mutate('uninstall'), enabled: installation.state === 'installed' },
			);
		} else if (!hasInstalled) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'install' }, 'Install'), run: () => mutate('install'), enabled: !!details, primary: true });
		}
		const status = installation?.state === 'pendingRemoval'
			? localize({ bundle: 'ash.extensions', key: 'removalPending' }, 'Removal pending')
			: hasInstalled ? localize({ bundle: 'ash.extensions', key: 'installed' }, 'Installed · activation is separate') : '';
		context.update({
			title: details?.displayName ?? input.summary.displayName, description, overview: details?.overview,
			facts, sections, tabs, status, actions: [...actions],
		});
		if (packageType === 'editorExtension' || packageType === 'editor') { void this.loadPackageDocument(context, facts); }
		const cards: PluginConnector[] = [];
		const packageConnections = installation?.state === 'installed' ? this.readPackageConnections(installation, local) : undefined;
		if (installation?.state === 'installed') {
			const catalog = await this.extensions.listEditorExtensions();
			if (!context.isCurrent()) { return; }
			const policy = catalog.extensions.find(value => value.installationId === installation.installationId);
			if (local && policy?.enabled !== false) {
				cards.push({
					name: local.name, icon: Lxicon.connectors, enabled: local.available,
					account: {
						kind: 'local', status: local.status, label: local.label,
						run: async () => {
							await local.run(() => context.isCurrent());
							if (context.isCurrent()) { await context.refresh(); }
						},
					},
				});
			}
			if (policy) {
				context.update({
					status: '', enablement: {
						...this.switchEnablement(policy.enabled),
						change: async checked => {
							using target = new ExtensionsInput(input.summary, installation.installationId);
							await this.setEnabled(target, checked);
						},
					}
				});
				if (policy.entrypoint !== null || policy.granted) {
					actions.push({
						label: policy.granted ? localize({ bundle: 'ash.extensions', key: 'revokeExtensionsExecution' }, 'Revoke execution authorization')
							: localize({ bundle: 'ash.extensions', key: 'grantExtensionsExecution' }, 'Authorize execution'),
						run: async () => { await reviewExtensionExecution(policy, this.extensions, this.dialogs); await context.refresh(); },
					});
				}
			}
		}
		if (hasInstalled) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'showInstalled' }, 'Show installed versions'), run: () => context.openInstalledVersions(input.summary.id) });
			context.update({ actions });
		}
		const connections = await packageConnections;
		if (!context.isCurrent()) { return; }
		if (connections) {
			cards.push(...connections.cards);
			if (connections.section) { sections.push(connections.section); }
		}
		context.update({ sections: [...sections], overviewWidget: cards.length ? this.connectorWidget(cards) : undefined });
	}

	private setEnabled(input: ExtensionsInput, enabled: boolean): Promise<void> {
		return changeExtensionEnablement(input, this.enablement, this.extensions, this.plugins, this.editorExtensions, { enabled });
	}

	private switchEnablement(checked: boolean, enabled = true): ExtensionDetailEnablement {
		return { label: localize({ bundle: 'ash.extensions', key: 'enableExtension' }, 'Enable extension'), checked, enabled, change: checked => this.setEnabled(this.input, checked) };
	}

	private skillsTab(owner: PluginSkillOwner | undefined, context: ExtensionDetailContext): ExtensionDetailTab | undefined {
		if (!owner) { return undefined; }
		return {
			id: 'skills', label: localize({ bundle: 'ash.extensions', key: 'filterSkills' }, 'Skills'), wide: true,
			content: {
				kind: 'widget', initiallyHidden: true,
				mount: (container, visible) => {
					const skills = this.instantiation.createInstance(PluginSkills, container, owner, context.sessionId, (input: ExtensionsCapabilityInput) => context.open(input), visible);
					void skills.refresh();
					return toDisposable(() => skills.dispose());
				},
			},
		};
	}

	private async loadPackageDocument(context: ExtensionDetailContext, facts: ExtensionDetailFacts, loaded?: LocalizedPackage): Promise<void> {
		const { input, editorExtensions: api } = this;
		if (!loaded) {
			try {
				const catalog = await api.list('cached', { includeDisabled: input.source === ExtensionsInputSource.BuiltIn });
				const id = input.summary.id.replace(/@[^@]+$/u, '');
				const descriptor = catalog.extensions.find(extension => extension.id === id && extension.version === input.summary.version);
				if (!descriptor || !context.isCurrent()) { return; }
				const manifest: unknown = JSON.parse(await this.localization.localizeManifest(descriptor.id, descriptor.manifestJson, catalog.generation));
				if (!isRecord(manifest)) { return; }
				loaded = { descriptor, generation: catalog.generation, manifest };
			} catch { return; }
		}
		if (!context.isCurrent()) { return; }
		const { descriptor, generation, manifest } = loaded;
		const title = manifestString(manifest.displayName);
		const description = manifestString(manifest.description);
		const attribution = getExtensionAttribution(manifest);
		const categories = Array.isArray(manifest.categories) && manifest.categories.every(category => typeof category === 'string') ? manifest.categories : undefined;
		context.update({
			...(title ? { title } : {}),
			...(description ? { description } : {}),
			facts: attribution && !facts.developer ? { ...facts, developer: { name: attribution } } : facts,
			categories,
		});
		const resourceFor = (path: string) => toExtensionResourceURI({ generation, extensionId: descriptor.id, path });
		const readDocument = async (paths: readonly string[]): Promise<ExtensionDetailDocument | undefined> => {
			for (const path of paths) {
				try {
					const resource = await resourceFor(path);
					if (!context.isCurrent()) { return undefined; }
					if (resource) { return { markdown: await api.resources.readExtensionResource(resource), source: { resource, api } }; }
				} catch { /* An optional document may be absent. */ }
			}
			return undefined;
		};
		const homepage = typeof manifest.homepage === 'string' && /^https?:\/\//iu.test(manifest.homepage) ? manifest.homepage : undefined;
		const resources: ExtensionDetailResource[] = [];
		if (homepage) {
			resources.push({ label: localize({ bundle: 'ash.extensions', key: 'detailHomepage' }, 'Homepage'), open: () => this.opener.open(homepage, { openExternal: true, allowCommands: false, fromUserGesture: true }) });
		}
		const assetIcon = async () => {
			const icon = manifest.icon;
			if (typeof icon !== 'string' || !/\.(?:png|jpe?g|gif|webp|svg)$/iu.test(icon)) { return; }
			try {
				const resource = await resourceFor(icon);
				if (!resource || !context.isCurrent()) { return; }
				const bytes = await api.resources.readExtensionResourceBytes(resource);
				if (!context.isCurrent() || input.isDisposed) { return; }
				const mime = icon.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : `image/${icon.split('.').at(-1)!.toLowerCase().replace('jpg', 'jpeg')}`;
				const object = createObjectUrl(context.document.defaultView!, new Blob([new Uint8Array(bytes)], { type: mime }));
				context.own(object.registration);
				const uri = URI.parse(object.url.toString());
				input.setIcon(uri);
				context.own(toDisposable(() => input.setIcon(undefined)));
				const decorated: ExtensionDetailIcon = { glyph: Lxicon.extensions, uri };
				context.update({ icon: decorated });
			} catch { /* Keep the same fallback as the package list and tab. */ }
		};
		void assetIcon();
		const notice = await readDocument(['NOTICE.md']);
		if (!context.isCurrent()) { return; }
		if (notice && 'resource' in notice.source) {
			const resource = notice.source.resource;
			resources.push({
				label: 'NOTICE.md', open: () => this.editors.openEditor({
					resource, initialText: notice.markdown, languageId: 'markdown', label: `${input.summary.displayName}/NOTICE.md`, readOnly: true, showBreadcrumbs: false,
				}, { pinned: true })
			});
		}
		context.update({ resources });
	}


	private connectorWidget(cards: readonly PluginConnector[]): ExtensionDetailWidget {
		return { mount: container => this.instantiation.createInstance(PluginConnectors).mount(container, cards) };
	}

	private async readPackageConnections(
		installation: ExtensionsInstalledPackage, local: Awaited<ReturnType<typeof documentConnectorAction>>,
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
		const servers = runtime.status === 'fulfilled' ? runtime.value?.servers ?? [] : [];
		const missingStatus = runtime.status === 'fulfilled' && runtime.value
			? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
			: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
		const rows: { label: string; value: string; }[] = [];
		for (const capability of capabilities) {
			const id = getMarketplaceMcpServerId(installation.package.id, capability.id);
			if (local?.serverId === id || linked.has(id)) { continue; }
			const server = servers.find(entry => entry.id === id);
			rows.push({
				label: server?.displayName || capability.id,
				value: server ? describeMcpServerState(server.state) : missingStatus,
			});
		}
		return { cards, section: rows.length ? { label, rows } : undefined };
	}

}

function manifestString(value: unknown): string | undefined {
	return typeof value === 'string' && !value.startsWith('%') ? value : undefined;
}

export function registerCustomizePackageDetails(): void {
	customizeDetailRegistry.registerPackage(ExtensionsInputSource.BuiltIn, (input, service) => service.createInstance(PackageDetailsProviders, input).builtIn());
	customizeDetailRegistry.registerPackage(ExtensionsInputSource.Local, (input, service) => service.createInstance(PackageDetailsProviders, input).local());
	customizeDetailRegistry.registerPackage(ExtensionsInputSource.Registry, (input, service) => service.createInstance(PackageDetailsProviders, input).registry());
}
