import { getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { isRecord } from '../../../../../base/common/types.js';
import { localize } from '../../../../../nls.js';
import { ExtensionUiTarget } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { PluginPackageView } from '../../../../../platform/extensionManagement/common/pluginManagementService.js';
import { AgentPluginEditorInput } from '../../common/agentPluginEditorInput.js';
import { ExtensionsInput, ExtensionsInputSource } from '../../common/extensionsInput.js';

export const githubPluginIds = {
	builtIn: 'ash.github',
	registry: 'marketplace.github@ash',
	connector: 'builtin:ash.github:connector:github',
	mcpServer: 'builtin:ash.github:mcp:github',
} as const;

export interface BuiltInPluginConnector {
	readonly accountProvider: 'github';
	readonly url: string;
	readonly toolSet: string;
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

// Catalog summaries have no artwork. Bind the fallback to the full package ID, including its source.
export function getRegistryPluginIcon(id: string): Icon {
	switch (id) {
		case 'marketplace.chatgpt-web@ash': return Lxicon.openai;
		case githubPluginIds.registry: return Lxicon.github;
		case 'marketplace.linear@ash': return Lxicon.linear;
		default: return Lxicon.extensions;
	}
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

function isPublicConnectorUrl(value: unknown): value is string {
	const url = typeof value === 'string' && URL.parse(value);
	return !!url && url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.search && !url.hash;
}

// A connector describes the public service URL. Login destinations remain owned by the account service.
function pluginConnector(value: unknown): BuiltInPluginConnector | undefined {
	if (!isRecord(value) || value.accountProvider !== 'github' || !isPublicConnectorUrl(value.url)
		|| typeof value.toolSet !== 'string' || !/^core\.[a-z0-9.-]+$/u.test(value.toolSet)) { return undefined; }
	const result = { accountProvider: value.accountProvider, url: value.url, toolSet: value.toolSet } as const;
	const mcp = value.mcp;
	if (!isRecord(mcp) || mcp.connectorId !== githubPluginIds.connector || !isPublicConnectorUrl(mcp.url)) { return result; }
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
			uiTargets: plugin.uiTargets,
			description: localize({ bundle: 'ash.extensions', key: 'localExtension' }, 'Local extension'),
		},
	};
}

/** Older saved tabs have no digest. New inputs must resolve the exact installed package. */
export function findInstalledPlugin(packages: readonly PluginPackageView[], input: ExtensionsInput): PluginPackageView | undefined {
	const { id, version } = input.summary;
	const digest = input instanceof AgentPluginEditorInput ? input.digest : undefined;
	return packages.find(plugin => plugin.id === id && plugin.version === version && (digest === undefined || plugin.digest === digest));
}
