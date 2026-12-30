import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { GroupsOrder, preferredSideBySideGroupDirection, type IEditorGroup, type IEditorGroupsView } from './editorGroupsService.js';
import type { GroupIdentifier } from '../../../common/editor.js';

/** Zero-based grid position. Extension commands expose one-based view columns. */
export type EditorGroupColumn = number;

export function columnToEditorGroup(groups: IEditorGroupsView, configuration: IConfigurationService, column: EditorGroupColumn): GroupIdentifier | 'sideGroup' {
	if (!Number.isInteger(column) || column < 0) return 'sideGroup';

	let ordered = groups.getGroups(GroupsOrder.GRID_APPEARANCE);
	// ViewColumn supports creating up to nine groups. Existing groups beyond that remain addressable.
	if (column < 9 && !ordered[column]) {
		const direction = preferredSideBySideGroupDirection(configuration);
		while (ordered.length <= column) {
			const last = ordered.at(-1);
			if (!last) break;
			groups.addGroup(last, direction);
			const updated = groups.getGroups(GroupsOrder.GRID_APPEARANCE);
			if (updated.length <= ordered.length) break; // Single-group parts can refuse a split.
			ordered = updated;
		}
	}
	return ordered[column]?.id ?? 'sideGroup';
}

export function editorGroupToColumn(groups: IEditorGroupsView, group: IEditorGroup | GroupIdentifier): EditorGroupColumn {
	const target = typeof group === 'number' ? groups.getGroup(group) ?? groups.activeGroup : group;
	return groups.getGroups(GroupsOrder.GRID_APPEARANCE).indexOf(target);
}
