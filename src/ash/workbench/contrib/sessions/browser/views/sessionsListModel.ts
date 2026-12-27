import { getSessionGroupSectionId } from '../sessionGroupsService.js';
import { attentionSection, type SessionGroupingContext, type SessionListEntry, type SessionListPlacement } from './sessionsListCommon.js';

interface ISessionsListModelInput {
	readonly entries: Iterable<SessionListEntry>;
	readonly projects: Iterable<readonly [string, readonly string[]]>;
	readonly groups: Iterable<readonly [string, readonly string[]]>;
	readonly attention: ReadonlyMap<string, unknown>;
	readonly showGroups: boolean;
}

/**
 * Explicit filing wins over project placement without changing the project.
 * Other views use the full list, independent of both memberships.
 */
export function buildSessionsListModel(input: ISessionsListModelInput): ReadonlyMap<string, SessionListPlacement> {
	const sections = new Map<string, string>();
	if (input.showGroups) {
		for (const [group, ids] of input.groups) {
			for (const id of ids) sections.set(id, getSessionGroupSectionId(group));
		}
		for (const [project, ids] of input.projects) {
			for (const id of ids) if (!sections.has(id)) sections.set(id, `project:${project}`);
		}
	}
	const placements = new Map<string, SessionListPlacement>();
	for (const entry of input.entries) {
		if (placements.has(entry.id)) continue;
		const alert = !entry.disabled && entry.sessionId && input.attention.has(entry.sessionId);
		const section = entry.pinned ? 'pinned' : alert ? attentionSection : sections.get(entry.id) ?? 'recent';
		placements.set(entry.id, { id: entry.id, section });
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
	};
	return { pinned, attentionRows, sectionRows, contributedRecent, place };
}
