import { localize } from '../../../../../nls.js';
import type { ILanguageModelToolCatalog, IToolData, IToolSet, ToolSource } from '../../common/tools/languageModelToolsService.js';

function isAppSet(set: IToolSet): boolean {
	return set.kind === 'capability' && (set.id === 'core.github' || set.id.startsWith('ash_apps.'));
}

export function toolSetLabel(set: IToolSet): string {
	if (isAppSet(set)) {
		if (set.id === 'core.github') return 'GitHub';
		// Membership comes from the catalog. Use provenance only to label the package,
		// retaining its publisher or marketplace rather than displaying the scope digest.
		for (const tool of set.getTools()) {
			for (const detail of tool.sourceDetails) {
				const match = /^(?:marketplace:marketplace\.|plugin:)([^:]+):mcp:[^:]+$/.exec(detail);
				if (match) return match[1];
			}
		}
	}
	if (set.kind === 'capability') {
		return set.id === 'core.browser' ? localize('chat.tools.browser', 'Browser tools') : set.referenceName;
	}
	return toolSourceLabel(set.source, set.sourceId);
}

export function toolSourceLabel(source: ToolSource, sourceId?: string): string {
	const labels: Record<ToolSource, string> = {
		environment: localize('chat.tools.environment', 'Environment tools'),
		dynamic: localize('chat.tools.dynamic', 'Client tools'),
		extension: localize('chat.tools.extension', 'Extension tools'),
		host: localize('chat.tools.host', 'Host tools'),
		local: localize('chat.tools.local', 'Built-in tools'),
		mcp: localize('chat.tools.mcp', 'MCP tools'),
	};
	return sourceId ? localize('chat.tools.sourceGroup', '{0}: {1}', labels[source], sourceId) : labels[source];
}

interface ToolGroup {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly tools: IToolData[];
}

interface ToolSection {
	readonly id: ToolSource;
	readonly label: string;
	readonly groups: ToolGroup[];
}

/** One parent per tool. External tools stay under their provider even if they share a built-in category. */
export function groupChatTools(catalog: ILanguageModelToolCatalog, includeHidden: boolean): ToolSection[] {
	const categories: Record<NonNullable<IToolData['category']>, string> = {
		read: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.read' }, 'Read files'),
		edit: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.edit' }, 'Edit files'),
		search: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.search' }, 'Search'),
		execute: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.execute' }, 'Commands'),
		browser: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.browser' }, 'Browser'),
		web: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.web' }, 'Web'),
		agent: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.agent' }, 'Agents'),
		plan: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.plan' }, 'Planning'),
		workbench: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.workbench' }, 'Workbench'),
		sessions: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.sessions' }, 'Sessions'),
		projects: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.projects' }, 'Projects'),
		automations: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.automations' }, 'Automations'),
		app: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.app' }, 'Application'),
		memory: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.memory' }, 'Memory'),
		skills: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.skills' }, 'Skills'),
		image: localize({ bundle: 'ash.settings', key: 'toolCatalog.category.image' }, 'Images'),
	};
	const descriptions: typeof categories = {
		read: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.read' }, 'Browse folders and read files in the workspace.'),
		edit: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.edit' }, 'Create files, edit content and apply patches.'),
		search: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.search' }, 'Find files, symbols and matching text.'),
		execute: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.execute' }, 'Run commands and inspect their output.'),
		browser: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.browser' }, 'Open, inspect and interact with browser pages.'),
		web: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.web' }, 'Search the web and retrieve online content.'),
		agent: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.agent' }, 'Delegate work and coordinate agents.'),
		plan: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.plan' }, 'Track goals and update task plans.'),
		workbench: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.workbench' }, 'Navigate Ash and work with the current window.'),
		sessions: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.sessions' }, 'Find, read and manage sessions.'),
		projects: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.projects' }, 'Find projects and inspect their workspaces.'),
		automations: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.automations' }, 'Create, run and manage scheduled tasks.'),
		app: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.app' }, 'Work with application features and shared artifacts.'),
		memory: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.memory' }, 'Read and update saved context.'),
		skills: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.skills' }, 'Discover and use available skills.'),
		image: localize({ bundle: 'ash.settings', key: 'toolCatalog.summary.image' }, 'Create, view and process images.'),
	};
	const extensionSets = new Map([
		['agent.collaboration', localize({ bundle: 'ash.settings', key: 'toolCatalog.collaboration' }, 'Agent collaboration')],
		['agent.control', localize({ bundle: 'ash.settings', key: 'toolCatalog.control' }, 'Agent control')],
		['core.memory', categories.memory],
		['core.skills', categories.skills],
	]);
	const owners = new Map<string, IToolSet>();
	const capabilities = new Map<string, IToolSet>();
	for (const set of catalog.toolSets.get()) {
		const index = set.kind === 'capability' ? capabilities : owners;
		for (const tool of set.getTools()) {
			if (isAppSet(set) || !index.has(tool.id)) index.set(tool.id, set);
		}
	}
	const sections = new Map<ToolSource, Map<string, ToolGroup>>();
	for (const tool of catalog.getAllToolsIncludingDisabled()) {
		if (!includeHidden && tool.exposure === 'hidden') continue;
		const set = capabilities.get(tool.id);
		const app = set && isAppSet(set) ? set : undefined;
		const source = app ? 'extension' : tool.source === 'host' ? 'local' : tool.source;
		const groups = sections.get(source) ?? new Map<string, ToolGroup>();
		sections.set(source, groups);
		const external = source === 'mcp' || source === 'extension' || source === 'dynamic';
		const owner = owners.get(tool.id)?.sourceId;
		// Bundled extensions can identify each action as its own source. Prefer
		// their declared capability in that case, keeping real providers distinct.
		const useCapability = app || (source === 'extension' && owner === tool.id && set);
		const provider = external && !useCapability ? owner || tool.sourceDetails.find(id => id !== tool.id) : undefined;
		const category = external ? undefined : tool.category;
		const key = provider ?? category ?? set?.id ?? owner;
		const id = app ? 'app.' + app.id : source + '.' + encodeURIComponent(key || 'other');
		let group = groups.get(id);
		if (!group) {
			const fallback = owner && owner !== tool.id && owner !== 'ash-app-server' ? owner : localize({ bundle: 'ash.settings', key: 'toolCatalog.other' }, 'Other tools');
			const label = category ? categories[category] : set ? extensionSets.get(set.id) ?? toolSetLabel(set) : fallback;
			group = { id, label: provider ?? label, description: category ? descriptions[category] : '', tools: [] };
			groups.set(id, group);
		}
		group.tools.push(tool);
	}
	const order = Object.keys(categories);
	const sources: ToolSource[] = ['local', 'environment', 'extension', 'mcp', 'dynamic'];
	return sources.flatMap(id => {
		const groups = [...sections.get(id)?.values() ?? []];
		if (!groups.length) return [];
		const rank = (group: ToolGroup) => group.tools[0].category ? order.indexOf(group.tools[0].category) : order.length;
		groups.sort((a, b) => (id === 'local' ? rank(a) - rank(b) : 0) || a.label.localeCompare(b.label));
		for (const group of groups) group.tools.sort((a, b) => a.displayName.localeCompare(b.displayName));
		return [{ id, label: toolSourceLabel(id), groups }];
	});
}
