import { structuralEquals } from '../../../../base/common/equals.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import type { SymphonyDisplayOptions, SymphonyDisplayProperty, SymphonyGrouping, SymphonyOrdering } from '../../../../platform/symphony/common/symphonyService.js';

export const symphonyIcon = Lxicon.kanban;

export const displayPropertyLabels: Record<SymphonyDisplayProperty, ILocalizedString> = {
	id: localize2('symphony.display.id', 'ID'),
	status: localize2('symphony.display.status', 'Status'),
	assignee: localize2('symphony.display.assignee', 'Assignee'),
	creator: localize2('symphony.display.creator', 'Creator'),
	priority: localize2('symphony.display.priority', 'Priority'),
	project: localize2('symphony.display.project', 'Project'),
	dueDate: localize2('symphony.display.dueDate', 'Due date'),
	milestone: localize2('symphony.display.milestone', 'Milestone'),
	labels: localize2('symphony.display.labels', 'Labels'),
	links: localize2('symphony.display.links', 'Links'),
	timeInStatus: localize2('symphony.display.timeInStatus', 'Time in status'),
	created: localize2('symphony.display.created', 'Created'),
	updated: localize2('symphony.display.updated', 'Updated'),
	pullRequests: localize2('symphony.pullRequests', 'Pull requests'),
};

export const groupingLabels: Record<SymphonyGrouping, ILocalizedString> = {
	none: localize2('symphony.display.none', 'No grouping'),
	status: displayPropertyLabels.status,
	priority: displayPropertyLabels.priority,
	assignee: displayPropertyLabels.assignee,
	creator: displayPropertyLabels.creator,
	project: displayPropertyLabels.project,
	milestone: displayPropertyLabels.milestone,
	label: localize2('symphony.display.label', 'Label'),
	workflow: localize2('symphony.workflow', 'Workflow'),
};

export const orderingLabels: Record<SymphonyOrdering, ILocalizedString> = {
	priority: displayPropertyLabels.priority,
	status: displayPropertyLabels.status,
	title: localize2('symphony.display.title', 'Title'),
	assignee: displayPropertyLabels.assignee,
	created: displayPropertyLabels.created,
	updated: displayPropertyLabels.updated,
	dueDate: displayPropertyLabels.dueDate,
	identifier: displayPropertyLabels.id,
};

export const defaultDisplay: SymphonyDisplayOptions = {
	layout: 'board', columns: 'status', rows: 'none', ordering: 'priority',
	reverseColumns: false, reverseOrdering: false, completedByRecency: false,
	showSubIssues: true, showEmptyColumns: false,
	properties: ['id', 'status', 'assignee', 'priority', 'project', 'dueDate', 'labels', 'created', 'pullRequests'],
};

export function sameDisplay(a: SymphonyDisplayOptions, b: SymphonyDisplayOptions): boolean {
	// Toggling a chip off and on must not count as a change of the project default.
	return a === b || structuralEquals({ ...a, properties: [...a.properties].sort() }, { ...b, properties: [...b.properties].sort() });
}

function hasLabel<T extends string>(labels: Record<T, ILocalizedString>, key: unknown): key is T {
	return typeof key === 'string' && Object.hasOwn(labels, key);
}

/** Only locally stored overrides bypass the App Server's typed decoder. */
export function readDisplay(raw: string | undefined): SymphonyDisplayOptions | undefined {
	if (!raw) return undefined;
	let value: unknown;
	try { value = JSON.parse(raw); } catch { return undefined; }
	if (!isRecord(value)) return undefined;
	const { layout, columns, rows, ordering, reverseColumns, reverseOrdering, completedByRecency, showSubIssues, showEmptyColumns, properties } = value;
	if ((layout !== 'board' && layout !== 'list') || !hasLabel(groupingLabels, columns) || !hasLabel(groupingLabels, rows)
		|| (columns !== 'none' && columns === rows) || !hasLabel(orderingLabels, ordering)
		|| typeof reverseColumns !== 'boolean' || typeof reverseOrdering !== 'boolean' || typeof completedByRecency !== 'boolean'
		|| typeof showSubIssues !== 'boolean' || typeof showEmptyColumns !== 'boolean' || !Array.isArray(properties)
		|| !properties.every(property => hasLabel(displayPropertyLabels, property)) || new Set(properties).size !== properties.length) return undefined;
	return { layout, columns, rows, ordering, reverseColumns, reverseOrdering, completedByRecency, showSubIssues, showEmptyColumns, properties };
}
