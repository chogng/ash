import { safeIntl } from '../../../../base/common/date.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { SymphonyConversation, SymphonyDisplayOptions, SymphonyGrouping, SymphonyOrdering, SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';
import { symphonyIcon } from './symphonyDisplay.js';
import { issueColumn, type SymphonyProject } from './symphonyService.js';

export interface SymphonyIssueView {
	readonly scope: 'active' | 'backlog' | 'all';
	/** Explicit choices take precedence over automatic hiding of empty status columns. */
	readonly visibility: ReadonlyMap<string, boolean>;
}

export const allIssues: SymphonyIssueView = { scope: 'all', visibility: new Map() };

export function inScope(stage: string, scope: SymphonyIssueView['scope']): boolean {
	switch (scope) {
		case 'all': return true;
		case 'active': return stage !== 'backlog' && stage !== 'done';
		case 'backlog': return stage === 'backlog';
	}
}

const stages = [
	{ id: 'backlog', label: localize('symphony.board.backlog', 'Backlog'), icon: Lxicon.issueDraft },
	{ id: 'todo', label: localize('symphony.board.todo', 'To do'), icon: Lxicon.circleLarge },
	{ id: 'inProgress', label: localize('symphony.board.inProgress', 'In progress'), icon: Lxicon.inProgress },
	{ id: 'attention', label: localize('symphony.board.attention', 'Needs attention'), icon: Lxicon.warning },
	{ id: 'humanReview', label: localize('symphony.board.humanReview', 'Human review'), icon: Lxicon.humanReview },
	{ id: 'inReview', label: localize('symphony.board.inReview', 'In review'), icon: Lxicon.inReview },
	{ id: 'done', label: localize('symphony.board.done', 'Done'), icon: Lxicon.passFilled },
] as const;
const collator = safeIntl.Collator(getNLSLanguage(), { numeric: true, sensitivity: 'base' });

export function workflowLabel(workflow: SymphonyWorkflow, item?: SymphonyConversation): string {
	return (item?.planFirst ?? workflow.planFirst) ? localize('symphony.development', 'Feature development') : localize('symphony.maintenance', 'Project maintenance');
}

export function sourceLabel(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined): string {
	if (item.issueState === undefined) return localize('symphony.localIssue', 'Local issue');
	return workflow?.tracker === 'github' ? 'GitHub' : '';
}

function matchesIssue(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined, filter: string): boolean {
	return !filter || [item.title, item.identifier, item.issueState, sourceLabel(item, workflow), workflow && workflowLabel(workflow, item),
	workflow?.repository, item.creator, item.milestone, ...(item.assignees ?? []), ...item.labels].some(value => value?.toLocaleLowerCase().includes(filter));
}

function orderingValue(item: SymphonyConversation, ordering: SymphonyOrdering): number | string | undefined {
	switch (ordering) {
		case 'priority': return item.priority;
		case 'status': return stages.findIndex(stage => stage.id === issueColumn(item));
		case 'title': return item.title;
		case 'assignee': return item.assignees?.[0];
		case 'created': return item.createdAtMs === undefined ? undefined : -item.createdAtMs;
		case 'updated': return item.updatedAtMs === undefined ? undefined : -item.updatedAtMs;
		case 'dueDate': return item.dueAtMs;
		case 'identifier': return item.identifier;
	}
}

function orderIssues(items: SymphonyConversation[], display: SymphonyDisplayOptions): void {
	const compare = collator.value.compare;
	items.sort((a, b) => {
		const left = orderingValue(a, display.ordering);
		const right = orderingValue(b, display.ordering);
		// Missing values stay at the end in either direction.
		if (left === undefined || right === undefined) return Number(left === undefined) - Number(right === undefined);
		const result = typeof left === 'number' && typeof right === 'number' ? left - right : compare(String(left), String(right));
		return display.reverseOrdering ? -result : result;
	});
	if (display.completedByRecency) {
		// Reorder only the Done slots. Mixing two comparators in sort would be non-transitive.
		const done = items.filter(item => issueColumn(item) === 'done');
		done.sort((a, b) => (b.completedAtMs ?? b.statusChangedAtMs ?? 0) - (a.completedAtMs ?? a.statusChangedAtMs ?? 0));
		let index = 0;
		for (let i = 0; i < items.length; i++) {
			if (issueColumn(items[i]) === 'done') items[i] = done[index++];
		}
	}
}

interface Group {
	readonly id: string;
	readonly label: string;
	readonly icon?: Icon;
	readonly rank?: number;
}

function priorityGroup(value: number | undefined): Group {
	return value === undefined ? { id: '', label: localize('symphony.display.noPriority', 'No priority') }
		: { id: String(value), label: localize('symphony.priority', 'P{0}', value), rank: value };
}

export function issueIcon(item: SymphonyConversation): Icon {
	return stages.find(stage => stage.id === issueColumn(item))!.icon;
}

function groupsFor(grouping: SymphonyGrouping, item: SymphonyConversation, project: SymphonyProject, workflow: SymphonyWorkflow | undefined): readonly Group[] {
	switch (grouping) {
		case 'none': return [{ id: '', label: localize('symphony.display.issues', 'Issues') }];
		case 'status': return [stages.find(stage => stage.id === issueColumn(item))!];
		case 'priority': return [priorityGroup(item.priority)];
		case 'project': return [{ id: project.id, label: project.projectRecord.name, icon: symphonyIcon }];
		case 'workflow': {
			const id = item.planFirst && !workflow?.planFirst ? item.workflowId + ':development' : item.workflowId;
			return [{ id, label: workflow ? workflowLabel(workflow, item) : item.workflowId, icon: Lxicon.layers }];
		}
		case 'assignee': return item.assignees?.length ? [...new Set(item.assignees)].map(name => ({ id: name, label: name, icon: Lxicon.account }))
			: [{ id: '', label: localize('symphony.display.unassigned', 'No assignee') }];
		case 'label': return item.labels.length ? [...new Set(item.labels)].map(label => ({ id: label, label, icon: Lxicon.tag }))
			: [{ id: '', label: localize('symphony.display.noLabel', 'No label') }];
		case 'creator': return [{ id: item.creator ?? '', label: item.creator ?? localize('symphony.display.noCreator', 'No creator'), icon: Lxicon.account }];
		case 'milestone': return [{ id: item.milestone ?? '', label: item.milestone ?? localize('symphony.display.noMilestone', 'No milestone'), icon: Lxicon.target }];
	}
}

interface IssueGroup extends Group {
	count: number;
	readonly cells: Map<string, SymphonyConversation[]>;
}

function addGroup(groups: Map<string, IssueGroup>, group: Group): IssueGroup {
	let entry = groups.get(group.id);
	if (!entry) {
		entry = { ...group, count: 0, cells: new Map() };
		groups.set(group.id, entry);
	}
	return entry;
}

function sortedGroups(groups: Map<string, IssueGroup>, grouping: SymphonyGrouping): IssueGroup[] {
	return [...groups.values()].sort((a, b) => {
		if (grouping === 'status') return stages.findIndex(stage => stage.id === a.id) - stages.findIndex(stage => stage.id === b.id);
		if (!a.id || !b.id) return Number(!a.id) - Number(!b.id);
		return grouping === 'priority' ? a.rank! - b.rank! : collator.value.compare(a.label, b.label);
	});
}

/** The board and accessible view share the same sparse grid. Multi-valued fields can put an issue in several cells. */
export function layoutIssues(project: SymphonyProject | undefined, issues: readonly SymphonyConversation[], display: SymphonyDisplayOptions, filter: string, view: SymphonyIssueView = allIssues) {
	const workflows = new Map(project?.workflows.map(workflow => [workflow.id, workflow]));
	const columns = new Map<string, IssueGroup>();
	const rows = new Map<string, IssueGroup>();
	const statusBoard = display.layout === 'board' && display.columns === 'status';
	const scoped = view.scope === 'all' ? issues : issues.filter(item => inScope(issueColumn(item), view.scope));
	const matches = scoped.filter(item => (display.showSubIssues || !item.parentIssueId) && matchesIssue(item, workflows.get(item.workflowId), filter));
	const hidden = new Map<string, IssueGroup>();
	const emptyColumns = display.layout === 'board' && display.showEmptyColumns;
	if (project && statusBoard) {
		const occupied = new Set(matches.map(issueColumn));
		for (const stage of stages) {
			if (!inScope(stage.id, view.scope)) continue;
			const visible = view.visibility.get(stage.id) ?? (!issues.length || emptyColumns || occupied.has(stage.id));
			addGroup(visible ? columns : hidden, stage);
		}
	}
	if (project && emptyColumns) {
		if (display.columns === 'priority') for (const priority of [0, 1, 2, 3, 4, undefined]) addGroup(columns, priorityGroup(priority));
		if (display.columns === 'workflow') for (const workflow of project.workflows) addGroup(columns, { id: workflow.id, label: workflowLabel(workflow), icon: Lxicon.layers });
	}
	const items = !hidden.size ? matches : matches.filter(item => {
		const group = hidden.get(issueColumn(item));
		if (!group) return true;
		group.count++;
		return false;
	});
	orderIssues(items, display);
	if (project) {
		if (!statusBoard && emptyColumns && items.length < scoped.length) {
			for (const item of scoped) {
				for (const group of groupsFor(display.columns, item, project, workflows.get(item.workflowId))) addGroup(columns, group);
			}
		}
		for (const item of items) {
			const workflow = workflows.get(item.workflowId);
			const rowGroups = groupsFor(display.rows, item, project, workflow).map(group => addGroup(rows, group));
			for (const row of rowGroups) row.count++;
			for (const group of groupsFor(display.columns, item, project, workflow)) {
				const column = addGroup(columns, group);
				column.count++;
				for (const row of rowGroups) {
					let cell = column.cells.get(row.id);
					if (!cell) {
						cell = [];
						column.cells.set(row.id, cell);
						row.cells.set(column.id, cell);
					}
					cell.push(item);
				}
			}
		}
	}
	const primary = sortedGroups(columns, display.columns);
	if (display.reverseColumns) primary.reverse();
	const hiddenColumns = [...hidden.values()];
	if (display.reverseColumns) hiddenColumns.reverse();
	// A restored empty column stays visible even when the current scope has no matches.
	const visible = matches.length > 0 || primary.length > 0 || (!issues.length && hiddenColumns.length > 0);
	return { items, hiddenColumns, matched: matches.length, visible, columns: primary, rows: sortedGroups(rows, display.rows), workflows };
}

export type SymphonyIssueLayout = ReturnType<typeof layoutIssues>;

type IssueBlock =
	| { readonly type: 'heading' | 'subheading'; readonly group: IssueGroup; }
	| { readonly type: 'cell'; readonly column: number; readonly row: number; readonly label: string; readonly items: readonly SymphonyConversation[]; };

/** Lists nest secondary groups. Boards align the same secondary group across columns. */
export function issueBlocks({ columns, rows }: SymphonyIssueLayout, display: SymphonyDisplayOptions): IssueBlock[] {
	const blocks: IssueBlock[] = [];
	if (display.layout === 'list') {
		const rowIndex = new Map(rows.map((row, index) => [row.id, index]));
		for (const column of columns) {
			if (display.columns !== 'none') blocks.push({ type: 'heading', group: column });
			const indices = [...column.cells.keys()].map(key => rowIndex.get(key)!).sort((a, b) => a - b);
			for (const index of indices) {
				const row = rows[index];
				const items = column.cells.get(row.id)!;
				if (display.rows !== 'none') blocks.push({ type: 'subheading', group: { ...row, count: items.length } });
				blocks.push({ type: 'cell', column: 0, row: index, label: display.rows === 'none' ? column.label : row.label, items });
			}
		}
		return blocks;
	}
	for (const column of columns) blocks.push({ type: 'heading', group: column });
	if (display.rows === 'none') {
		columns.forEach((column, index) => blocks.push({ type: 'cell', column: index, row: 0, label: column.label, items: column.cells.get('') ?? [] }));
	} else {
		const columnIndex = new Map(columns.map((column, index) => [column.id, index]));
		rows.forEach((row, index) => {
			blocks.push({ type: 'subheading', group: row });
			const indices = [...row.cells.keys()].map(key => columnIndex.get(key)!).sort((a, b) => a - b);
			for (const i of indices) {
				const column = columns[i];
				blocks.push({ type: 'cell', column: i, row: index, label: localize('symphony.display.cell', '{0} · {1}', row.label, column.label), items: row.cells.get(column.id)! });
			}
		});
	}
	return blocks;
}
