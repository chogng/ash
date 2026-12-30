import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { isCommentThread, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import { isRecord } from '../../../../base/common/types.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { isTableRows, maxTableCells } from '../../../common/delimitedText.js';
import { aggregations, calendarDate, comparisons, grains, operators, profile, sorts, type DataFilter, type DataProfile, type DataQuery, type DataWidget } from './dataQuery.js';
import { isSource, type DataSet, type SourceInput } from './dataSources.js';

/** Agent-authored IDs are arbitrary strings. Only the target kind and an opaque ID enter a link. */
export function dataHref(kind: 'widget' | 'source', id: string): string {
	return '#data-' + kind + '-' + encodeBase64(VSBuffer.fromString(id), false, true);
}

export const dashboardHref = '#data-dashboard';

export function dataDestinations(widgets: Iterable<string>, sources: Iterable<string>): ReadonlySet<string> {
	const destinations = new Set([dashboardHref]);
	for (const id of widgets) destinations.add(dataHref('widget', id));
	for (const id of sources) destinations.add(dataHref('source', id));
	return destinations;
}

export function validDataLink(href: unknown, destinations: ReadonlySet<string>): href is string {
	return typeof href === 'string' && (destinations.has(href) || isArtifactWebLink(href));
}

export const visualTypes = ['metric', 'bar', 'line', 'table', 'text'] as const;
export interface DataContent {
	readonly schema: 'data-v1';
	/** Threads follow a dashboard, source or widget across layout changes. */
	readonly comments?: Readonly<Record<string, ResourceCommentThread>>;
	/** Card links survive replacements of the query list and never become part of the source rows. */
	readonly links?: Readonly<Record<string, string>>;
	readonly sources: readonly DataSet[];
	readonly activeSourceId: string;
	readonly queries: readonly DataQuery[];
	readonly dashboard: {
		readonly controls: readonly { sourceId: string; filters: DataFilter[]; }[];
		/** Array order defines the layout, independent of the active source. */
		readonly widgets: readonly DataWidget[];
	};
}

function identifier(value: unknown): value is string {
	return typeof value === 'string' && !!value.trim();
}

function validFilters(items: unknown, width: number): items is DataFilter[] {
	return Array.isArray(items) && items.every(item => isRecord(item) && column(item.column, width)
		&& (item.type === 'in' ? Array.isArray(item.values) && item.values.length > 0 && item.values.every(value => typeof value === 'string')
			: item.type === 'dateRange' && typeof item.from === 'string' && typeof item.to === 'string'
			&& calendarDate(item.from) && calendarDate(item.to) && item.from <= item.to));
}

function column(value: unknown, width: number): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= width;
}

function validQuery(query: Record<string, unknown>, width: number): boolean {
	const { group, series, field, grain, calculation, aggregate, limit, sort, comparison } = query;
	if (!column(field, width) || !aggregations.some(a => a === aggregate) || !validFilters(query.filters, width)) return false;
	if (calculation !== null && (!isRecord(calculation) || !operators.some(op => op === calculation.operator)
		|| !column(calculation.operand, width) || aggregate === 'count' || aggregate === 'distinct')) return false;
	if (group === null) return [grain, series, limit, sort, comparison].every(x => x === null);
	return column(group, width) && (series === null || column(series, width) && series !== group)
		&& (grain === null || grains.some(g => g === grain))
		&& (limit === null || typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0)
		&& (sort === null || sorts.some(s => s === sort))
		&& (comparison === null || comparisons.some(c => c === comparison) && (comparison === 'share' || grain !== null));
}

export function hasDataTarget(id: string, widgets: ReadonlySet<string>, sources: ReadonlySet<string> | ReadonlyMap<string, number>): boolean {
	return id === 'dashboard' || id.startsWith('widget:') && widgets.has(id.slice(7)) || id.startsWith('source:') && sources.has(id.slice(7));
}

export function isDataContent(value: unknown): value is DataContent {
	if (!isRecord(value) || value.schema !== 'data-v1' || !Array.isArray(value.sources)
		|| !Array.isArray(value.queries) || !isRecord(value.dashboard) || !Array.isArray(value.dashboard.controls)
		|| !Array.isArray(value.dashboard.widgets)) return false;
	const widths = new Map<string, number>();
	for (const source of value.sources) {
		if (!isRecord(source) || !identifier(source.id) || widths.has(source.id) || !isTableRows(source.rows)
			|| source.rows.length * source.rows[0].length > maxTableCells || typeof source.automatic !== 'boolean'
			|| source.header !== null && typeof source.header !== 'boolean' || source.source !== undefined && !isSource(source.source)) return false;
		widths.set(source.id, source.rows[0].length);
	}
	if (!identifier(value.activeSourceId) || !widths.has(value.activeSourceId)) return false;
	const controls = new Set<string>();
	for (const control of value.dashboard.controls) {
		if (!isRecord(control) || !identifier(control.sourceId) || !widths.has(control.sourceId) || controls.has(control.sourceId)
			|| !validFilters(control.filters, widths.get(control.sourceId)!)) return false;
		controls.add(control.sourceId);
	}
	const scalar = new Map<string, boolean>();
	for (const query of value.queries) {
		if (!isRecord(query) || !identifier(query.id) || scalar.has(query.id) || !identifier(query.sourceId)
			|| !validQuery(query, widths.get(query.sourceId) ?? 0)) return false;
		scalar.set(query.id, query.group === null);
	}
	const ids = new Set<string>();
	for (const widget of value.dashboard.widgets) {
		if (!isRecord(widget) || !identifier(widget.id) || ids.has(widget.id) || !visualTypes.some(t => t === widget.type)
			|| widget.title !== null && typeof widget.title !== 'string') return false;
		if (widget.type === 'text' ? widget.queryId !== null || !identifier(widget.title)
			: !identifier(widget.queryId) || scalar.get(widget.queryId) !== (widget.type === 'metric')) return false;
		ids.add(widget.id);
	}
	if (value.links !== undefined) {
		if (!isRecord(value.links) || Array.isArray(value.links)) return false;
		const destinations = dataDestinations(ids, widths.keys());
		if (!Object.entries(value.links).every(([id, href]) => ids.has(id) && validDataLink(href, destinations))) return false;
	}
	return value.comments === undefined || isRecord(value.comments) && !Array.isArray(value.comments)
		&& Object.entries(value.comments).every(([id, thread]) => hasDataTarget(id, ids, widths) && isCommentThread(thread));
}

export function baseQuery(sourceId: string, profile: DataProfile, metric = false): DataQuery {
	const { field, group, measures } = profile;
	return {
		id: generateUuid(), sourceId, group: metric ? null : group.column, field: field.column, aggregate: measures.length ? 'sum' : 'count',
		grain: !metric && group.type === 'date' ? 'day' : null, series: null, calculation: null, filters: [], sort: null, limit: null, comparison: null,
	};
}

export function withoutSourceItems(content: DataContent, id: string, clearFilters: boolean): DataContent {
	const remove = new Set(content.queries.filter(q => q.sourceId === id).map(q => q.id));
	return {
		...content, queries: content.queries.filter(q => !remove.has(q.id)), dashboard: {
			controls: content.dashboard.controls.filter(control => !clearFilters || control.sourceId !== id),
			widgets: content.dashboard.widgets.filter(widget => !widget.queryId || !remove.has(widget.queryId)),
		}
	};
}

/** Materialize automatic items as ordinary queries and widgets, retaining IDs when their role is unchanged. */
export function automaticLayout(content: DataContent, source: DataSet): DataContent {
	const analysis = profile(source.rows, source.header, []);
	const { group, measures } = analysis;
	const prior = content.queries.filter(q => q.sourceId === source.id);
	const previous = new Map(content.dashboard.widgets.map(widget => [widget.queryId, widget]));
	const first = content.dashboard.widgets.findIndex(widget => prior.some(q => q.id === widget.queryId));
	const next = withoutSourceItems(content, source.id, false);
	const sources = next.sources.map(item => item.id === source.id ? { ...source, automatic: true } : item);
	const queries: DataQuery[] = [], widgets: DataWidget[] = [];
	function add(type: DataWidget['type'], query: DataQuery) {
		const match = prior.findIndex(q => q.aggregate === query.aggregate && (q.field === query.field || q.aggregate === 'count')
			&& previous.get(q.id)?.type === type);
		const id = match < 0 ? query.id : prior.splice(match, 1)[0].id;
		queries.push({ ...query, id });
		widgets.push({ type, id: previous.get(id)?.id ?? generateUuid(), queryId: id, title: null });
	}
	if (!analysis.records.length && (!analysis.header || source.rows[0].every(cell => !cell.trim()))) return { ...next, sources };
	const metric = () => baseQuery(source.id, analysis, true);
	add('metric', { ...metric(), aggregate: 'count' });
	for (const measure of measures.filter(c => c !== group || measures.length === 1).slice(0, 2)) {
		add('metric', { ...metric(), field: measure.column });
	}
	add(group.type === 'date' ? 'line' : 'bar', baseQuery(source.id, analysis));
	add('table', baseQuery(source.id, analysis));
	const ordered = [...next.dashboard.widgets];
	ordered.splice(first < 0 ? ordered.length : first, 0, ...widgets);
	return {
		...next, sources,
		queries: [...next.queries, ...queries], dashboard: { ...next.dashboard, widgets: ordered }
	};
}

export function newData(input: SourceInput = { rows: [['']] }): DataContent {
	const source = { ...input, id: 'source', header: input.header ?? null, automatic: true };
	return automaticLayout({ schema: 'data-v1', activeSourceId: source.id, sources: [source], queries: [], dashboard: { widgets: [], controls: [] } }, source);
}
