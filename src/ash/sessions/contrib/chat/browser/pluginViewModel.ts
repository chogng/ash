import { isRecord } from '../../../../base/common/types.js';
import { getNLSLanguage } from '../../../../nls.js';
import type { SkillDescriptor } from '../../../../platform/agentHost/common/appServerApi.js';

export interface PluginViewOwner {
	readonly id: string;
	readonly title: string;
	readonly version: string;
	readonly digest: string;
	readonly local: boolean;
	readonly servers: readonly string[];
}

function text(value: unknown, max: number): string {
	if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]|\$\(/u.test(value)) throw new TypeError('Invalid plugin view text');
	return value.trim();
}

function localized(value: unknown, max: number): string {
	if (!isRecord(value)) return text(value, max);
	const fallback = text(value.en, max);
	const language = getNLSLanguage().toLowerCase();
	const key = Object.keys(value).find(k => k.toLowerCase() === language);
	return key ? text(value[key], max) : fallback;
}

function records(items: unknown, max: number): Record<string, unknown>[] {
	if (!Array.isArray(items) || items.length > max || !items.every(isRecord)) throw new TypeError('Invalid plugin view list');
	return items;
}

function parseTags(value: unknown): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.length > 16) throw new TypeError('Invalid plugin view tags');
	return value.map(tag => text(tag, 32));
}

// The original fixed-layout format used a different marker and filename.
export function pluginViewAsset(skill: SkillDescriptor) {
	const metadata = skill.metadata;
	if (metadata?.['ash-view'] !== undefined) {
		return metadata['ash-view'] === '2' ? { version: 2, file: 'view.json' } as const : undefined;
	}
	return metadata?.['ash-workbench'] === '1' ? { version: 1, file: 'workbench.json' } as const : undefined;
}

/** Only data is accepted. File names, commands, URLs, markup and scripts have no execution surface. */
export function parsePluginView(content: string, id: string, owner: PluginViewOwner, skill: SkillDescriptor) {
	if (content.length > 32768) throw new RangeError('Plugin view is too large');
	const value: unknown = JSON.parse(content);
	if (!isRecord(value) || value.version === undefined || value.version !== pluginViewAsset(skill)?.version) throw new TypeError('Unsupported plugin view');
	text(owner.title, 48);
	// Published v1 packages use a fixed layout. Both formats share the same controls and action validation.
	const blocks = value.version === 1 ? [
		{ type: 'heading', text: value.headline },
		{ type: 'text', text: value.description },
		{ type: 'button', action: 'chat.draft', label: undefined },
		{ type: 'taskGrid', tasks: value.tasks },
		{ type: 'plugins', related: value.related, services: value.services },
	] : records(value.blocks, 16);
	const seen = new Set<string>();
	const sections = blocks.map((block: Record<string, unknown>) => {
		const type = block.type;
		if (type === 'heading' || type === 'text') return { type, text: localized(block.text, type === 'heading' ? 80 : 240) } as const;
		if (typeof type !== 'string' || seen.has(type)) throw new TypeError('Invalid or repeated plugin view control');
		seen.add(type);
		switch (type) {
			case 'button':
				if (block.action !== 'chat.draft') throw new TypeError('Unsupported action');
				return { type, label: value.version === 1 ? undefined : localized(block.label, 48) } as const;
			case 'taskGrid': return { type, tasks: parseTasks(block.tasks) } as const;
			case 'plugins': return { type, ...parsePlugins(block, owner) } as const;
			default: throw new TypeError('Unsupported plugin view control');
		}
	});
	if (!sections.some(block => block.type === 'button' || (block.type === 'taskGrid' && block.tasks.length))) throw new TypeError('Missing draft action');
	return {
		id, owner, skill, sections, icon: text(value.icon, 48),
		tags: parseTags(value.tags),
		badge: value.badge === undefined ? undefined : localized(value.badge, 16),
	};
}

function parseTasks(items: unknown) {
	return records(items, 12).map(task => {
		const prompt = localized(task.prompt, 500);
		if (/(^|\s)\$[a-z0-9]/u.test(prompt)) throw new TypeError('Unexpected skill selector');
		const drawing = task.drawing === undefined ? undefined : text(task.drawing, 1200);
		if (drawing && !/^M[0-9MmLlHhVvCcSsQqTtAaZz., +\-]+$/.test(drawing)) throw new TypeError('Invalid illustration');
		const picks = records(task.picks ?? [], 2).map(pick => {
			const label = localized(pick.label, 48);
			if (label.includes('$')) throw new TypeError('Unexpected picker selector');
			if (pick.kind === 'folder') return { label, extensions: undefined };
			const extensions = pick.extensions;
			if (pick.kind !== 'file' || !Array.isArray(extensions) || !extensions.length || extensions.length > 8
				|| !extensions.every((ext): ext is string => typeof ext === 'string' && /^[a-z0-9]{1,12}$/.test(ext))) throw new TypeError('Invalid file picker');
			return { label, extensions };
		});
		const query = task.query === undefined ? undefined : localized(task.query, 80);
		if (query && picks.length) throw new TypeError('Choose one type of input');
		return { label: localized(task.label, 42), prompt, drawing, picks, query, hint: localized(task.hint, 170) };
	});
}

function parsePlugins(value: Record<string, unknown>, owner: PluginViewOwner) {
	const services = records(value.services ?? [], 8).map(service => ({
		id: text(service.id, 64), label: localized(service.label, 48),
	}));
	const related = records(value.related ?? [], 6).map(item => {
		const packageId = text(item.id, 128);
		if (!/^[a-z0-9-]+\.[a-z0-9.-]+@[a-z0-9.-]+$/.test(packageId)) throw new TypeError('Expected a registry package ID');
		return { id: packageId, name: text(item.name, 48), description: localized(item.description, 140) };
	});
	if (services.some(service => !owner.servers.includes(service.id))) throw new TypeError('Unknown MCP service');
	return { services, related };
}

export type PluginViewSpec = ReturnType<typeof parsePluginView>;
export type Task = ReturnType<typeof parseTasks>[number];
export type PluginSection = ReturnType<typeof parsePlugins>;
