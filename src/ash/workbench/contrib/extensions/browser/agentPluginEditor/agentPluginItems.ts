import { getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { type IObservable, observableValue } from '../../../../../base/common/observable.js';
import { isRecord } from '../../../../../base/common/types.js';
import { localize } from '../../../../../nls.js';
import { ExtensionUiTarget, type ExtensionsBuiltInProvider, type ExtensionsBuiltInProviders, type PluginTool } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginPackageView } from '../../../../../platform/extensionManagement/common/pluginManagementService.js';
import { AgentPluginEditorInput } from '../../common/agentPluginEditorInput.js';
import { ExtensionsInput, ExtensionsInputSource } from '../../common/extensionsInput.js';
import { builtInPluginRegistry } from './builtInPluginRegistry.js';

type ToolProvider = Pick<ExtensionsBuiltInProvider, 'id' | 'tools'>;

/** The header, connectors and permissions share one revision for the lifetime of the mounted details. */
export class PluginToolModel<T extends ToolProvider = ToolProvider> {
	private readonly current;
	public readonly provider: IObservable<T>;
	public readonly canChangeEnablement: boolean;

	constructor(provider: T, catalog: ExtensionsBuiltInProviders, private readonly lookup: (next: ExtensionsBuiltInProviders) => T | undefined) {
		this.current = observableValue(this, { provider, revision: catalog.revision });
		this.provider = this.current.map(value => value.provider);
		this.canChangeEnablement = catalog.canChangeEnablement;
	}

	public get revision(): number { return this.current.get().revision; }

	/** Older notifications are harmless. A changed binding or layout requires resolving the page again. */
	public update(catalog: ExtensionsBuiltInProviders): boolean {
		if (catalog.revision < this.revision) { return true; }
		const previous = this.provider.get();
		const provider = this.lookup(catalog);
		if (!provider || catalog.canChangeEnablement !== this.canChangeEnablement
			|| !hasSameToolDefinitions(previous.tools, provider.tools)) { return false; }
		this.current.set({ provider, revision: catalog.revision });
		return true;
	}
}

export class BuiltInProviderModel extends PluginToolModel<ExtensionsBuiltInProvider> {
	constructor(provider: ExtensionsBuiltInProvider, catalog: ExtensionsBuiltInProviders) {
		super(provider, catalog, next => next.providers.find(item => item.id === provider.id && item.connectorId === provider.connectorId));
	}
}

export function installedToolModel(id: string, catalog: ExtensionsBuiltInProviders): PluginToolModel | undefined {
	const lookup = (snapshot: ExtensionsBuiltInProviders) => {
		const tools = snapshot.installedTools?.[id];
		return tools?.length ? { id, tools } : undefined;
	};
	const provider = lookup(catalog);
	return provider && new PluginToolModel(provider, catalog, lookup);
}

/** A missing catalog and a successfully loaded empty one have different permission views. */
function hasSameToolDefinitions(previous: readonly PluginTool[] | undefined, next: readonly PluginTool[] | undefined): boolean {
	if (!previous || !next) { return previous === next; }
	return previous.length === next.length && previous.every((tool, index) => {
		const other = next[index]!;
		return tool.name === other.name && tool.definitionDigest === other.definitionDigest && tool.readOnly === other.readOnly;
	});
}

export interface BuiltInPluginConnector {
	readonly accountProvider?: string;
	readonly url?: string;
	readonly apiUrl?: string;
	readonly toolSet?: string;
	readonly mcp?: { readonly connectorId: string; readonly url: string; };
}

interface PluginToolLabel {
	readonly label: string;
	readonly description: string;
}

export interface BuiltInAgentPlugin {
	readonly skills: readonly string[];
	readonly tools: ReadonlyMap<string, PluginToolLabel>;
	readonly inputDescriptions: ReadonlyMap<string, string>;
	readonly icon: Icon;
	readonly updatedAt?: string;
	readonly overview?: string;
	readonly connector?: BuiltInPluginConnector;
}

export function declaresToolPermissions(plugin: BuiltInAgentPlugin): boolean {
	return !!(plugin.tools.size || plugin.connector?.toolSet || plugin.connector?.mcp);
}

// Only packages backed by a built-in integration have a branded fallback.
export function getRegistryPluginIcon(id: string): Icon {
	return builtInPluginRegistry.forRegistryId(id)?.icon ?? Lxicon.extensions;
}

/** Built-in providers opt into Customize separately from window support. Enablement stays with the host. */
export function getBuiltInAgentPlugin(manifest: unknown, document: Document, target = ExtensionUiTarget.Agents): BuiltInAgentPlugin | undefined {
	if (!isRecord(manifest) || !isRecord(manifest.ashAgentPlugin)
		|| !Array.isArray(manifest.ashUiTargets) || !manifest.ashUiTargets.includes(target)) {
		return undefined;
	}
	const { icon, updatedAt, overview, connector, skills } = manifest.ashAgentPlugin;
	const tools = new Map<string, PluginToolLabel>();
	if (isRecord(manifest.ashAgentPlugin.tools)) {
		for (const [name, value] of Object.entries(manifest.ashAgentPlugin.tools)) {
			if (isRecord(value) && typeof value.label === 'string' && typeof value.description === 'string'
				&& !value.label.startsWith('%') && !value.description.startsWith('%')) {
				tools.set(name, { label: value.label, description: value.description });
			}
		}
	}
	const inputDescriptions = new Map<string, string>();
	if (isRecord(manifest.ashAgentPlugin.inputDescriptions)) {
		for (const [name, text] of Object.entries(manifest.ashAgentPlugin.inputDescriptions)) {
			if (typeof text === 'string' && text.trim() && !text.startsWith('%')) {
				inputDescriptions.set(name, text.trim());
			}
		}
	}
	return {
		inputDescriptions,
		skills: Array.isArray(skills) ? [...new Set(skills.filter((name): name is string =>
			typeof name === 'string' && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)))] : [],
		tools,
		icon: (typeof icon === 'string' ? getRegisteredIcon(icon, document) : undefined) ?? Lxicon.extensions,
		updatedAt: pluginUpdateDate(updatedAt),
		overview: typeof overview === 'string' && !overview.startsWith('%') ? overview.trim() || undefined : undefined,
		connector: pluginConnector(connector),
	};
}

export function isPublicConnectorUrl(value: unknown): value is string {
	if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('https://') || /[\s\\?#]/u.test(value)) { return false; }
	const url = URL.parse(value);
	return !!url && !!url.hostname && !url.username && !url.password;
}

// Account providers are product adapters. Other built-ins use their host-selected catalog connection.
function pluginConnector(value: unknown): BuiltInPluginConnector | undefined {
	if (!isRecord(value)) { return undefined; }
	const { accountProvider, url, apiUrl, toolSet, mcp } = value;
	if (accountProvider !== undefined && (typeof accountProvider !== 'string' || ![...builtInPluginRegistry.all].some(item => item.account?.id === accountProvider))) { return undefined; }
	if (url !== undefined && !isPublicConnectorUrl(url)) { return undefined; }
	if (apiUrl != null && !isPublicConnectorUrl(apiUrl)) { return undefined; }
	if (accountProvider && !url && !apiUrl) { return undefined; }
	if ((toolSet !== undefined || accountProvider) && (typeof toolSet !== 'string' || !/^core\.[a-z0-9.-]+$/u.test(toolSet))) { return undefined; }
	const result: BuiltInPluginConnector = {
		accountProvider, toolSet: typeof toolSet === 'string' ? toolSet : undefined,
		...(url && { url }), ...(apiUrl && { apiUrl }),
	};
	if (!isRecord(mcp) || typeof mcp.connectorId !== 'string' || !/^builtin:[^:]+:connector:[^:]+$/u.test(mcp.connectorId)
		|| !isPublicConnectorUrl(mcp.url)) { return accountProvider ? result : undefined; }
	return { ...result, mcp: { connectorId: mcp.connectorId, url: mcp.url } };
}

// A release date is a calendar day and must stay the same across time zones.
function pluginUpdateDate(value: unknown): string | undefined {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return undefined;
	const date = new Date(value);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
}

export function localAgentPluginItem(plugin: PluginPackageView) {
	return {
		source: ExtensionsInputSource.Local,
		digest: plugin.digest,
		enabled: plugin.enabled,
		canChangeEnablement: plugin.enabled || !plugin.revoked,
		summary: {
			id: plugin.id,
			version: plugin.version,
			packageType: 'editorExtension',
			displayName: plugin.displayName,
			iconSlug: plugin.iconSlug,
			uiTargets: plugin.uiTargets,
			description: plugin.description ?? localize({ bundle: 'ash.extensions', key: 'localExtension' }, 'Local extension'),
		},
	};
}

/** Older saved tabs have no digest. New inputs must resolve the exact installed package. */
export function findInstalledPlugin(packages: readonly PluginPackageView[], input: ExtensionsInput): PluginPackageView | undefined {
	const { id, version } = input.summary;
	const digest = input instanceof AgentPluginEditorInput ? input.digest : undefined;
	return packages.find(plugin => plugin.id === id && plugin.version === version && (digest === undefined || plugin.digest === digest));
}
