import { getSessionGroupSectionId } from '../sessionGroupsService.js';
import { attentionSection, recentRowKey, type SessionGroupingContext, type SessionListEntry, type SessionListPlacement } from './sessionsListCommon.js';

interface ISessionsListModelInput {
	readonly entries: Iterable<SessionListEntry>;
	readonly projects: Iterable<readonly [string, readonly string[]]>;
	readonly groups: Iterable<readonly [string, readonly string[]]>;
	readonly attention: ReadonlyMap<string, unknown>;
	readonly showProjects: boolean;
	readonly includeShortcutsInRecents: boolean;
}

/** Membership stays independent of where the sidebar displays a shortcut. */
export function buildSessionsListModel(input: ISessionsListModelInput): ReadonlyMap<string, SessionListPlacement> {
	const sections = new Map<string, string>();
	if (input.showProjects) {
		for (const [project, ids] of input.projects) {
			for (const id of ids) if (!sections.has(id)) sections.set(id, `project:${project}`);
		}
	}
	for (const [group, ids] of input.groups) {
		for (const id of ids) if (!sections.has(id)) sections.set(id, getSessionGroupSectionId(group));
	}
	const placements = new Map<string, SessionListPlacement>();
	for (const entry of input.entries) {
		if (placements.has(entry.id)) continue;
		const alert = !entry.disabled && entry.sessionId && input.attention.has(entry.sessionId);
		const section = entry.pinned ? 'pinned' : alert ? attentionSection : sections.get(entry.id) ?? 'recent';
		const recentId = input.includeShortcutsInRecents && section !== 'recent' && section !== 'pinned' ? recentRowKey(entry.id) : undefined;
		placements.set(entry.id, { id: entry.id, section, recentId });
	}
	return placements;
}

export function createSessionListRows<T>(placements: ReadonlyMap<string, SessionListPlacement>) {
	const pinned: T[] = [];
	const attentionRows: T[] = [];
	const sectionRows = new Map<string, T[]>();
	const contributedRecent: [T, SessionGroupingContext | undefined][] = [];
	const place = (id: string, context: SessionGroupingContext | undefined, render: (key: string, section: string) => T) => {
		const placement = placements.get(id)!;
		const node = render(id, placement.section);
		switch (placement.section) {
			case 'pinned': pinned.push(node); break;
			case attentionSection: attentionRows.push(node); break;
			case 'recent': contributedRecent.push([node, context]); break;
			default: {
				const members = sectionRows.get(placement.section) ?? [];
				members.push(node);
				sectionRows.set(placement.section, members);
			}
		}
		if (placement.recentId) contributedRecent.push([render(placement.recentId, 'recent'), context]);
	};
	return { pinned, attentionRows, sectionRows, contributedRecent, place };
}
