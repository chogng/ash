import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { baseQuery, visualTypes } from '../common/dataDocument.js';
import { aggregations, calendarDate, comparisons, grains, operators, sorts, type DataFilter, type DataProfile, type DataQuery, type DataWidget } from '../common/dataQuery.js';
import type { DataModel } from '../common/dataModel.js';
import { visualTitle } from './dataCharts.js';
import { labels } from './dataLabels.js';

const icons = { text: Lxicon.text, metric: Lxicon.numberFormat, line: Lxicon.chart, bar: Lxicon.chartColumn, table: Lxicon.layoutGrid };

export function action(id: string, label: string, icon: Icon | undefined, run: () => void, checked?: boolean): IAction {
	return { id: 'data.' + id, label, tooltip: label, icon, enabled: true, run, checked };
}

/** Build filter values lazily. Large fields use nested ranges so only one page of actions is mounted. */
function choices(values: string[], choose: (value: string) => void, selected: Set<string>, start = 0, end = values.length): IAction[] {
	if (end - start <= 40) return values.slice(start, end).map((value, i) =>
		action('value.' + (start + i), value || labels.blank, undefined, () => choose(value), selected.has(value)));
	const actions: IAction[] = [];
	const step = Math.ceil((end - start) / 20);
	for (let i = start; i < end; i += step) {
		const last = Math.min(end, i + step);
		actions.push(new SubmenuAction('data.values.' + i, values[i] + ' … ' + values[last - 1], [], undefined,
			async () => choices(values, choose, selected, i, last)));
	}
	return actions;
}

function filterMenu(profile: DataProfile, filters: readonly DataFilter[], quick: IQuickInputService, save: (next: DataFilter[]) => void): IAction[] {
	const { columns, records } = profile;
	return Separator.join(filters.length ? [action('clear', labels.clear, Lxicon.clearAll, () => save([]))] : [],
		columns.map(({ name, column, type }) => new SubmenuAction('data.filter.' + column, name, [], Lxicon.listFilter, async () => {
			const values = Array.from(new Set(records.map(row => row[column - 1])));
			if (values.length > 40 || type === 'date') values.sort();
			const filter = filters.find(f => f.column === column);
			const rest = filters.filter(f => f.column !== column);
			const selected = new Set(filter?.type === 'in' ? filter.values : []);
			const items: IAction[] = [];
			if (filter) items.push(action('clearField', labels.clearField, Lxicon.clearAll, () => save(rest)));
			if (type === 'date') items.push(action('range', labels.dateRange, Lxicon.calendarLarge, async () => {
				const dates = values.map(v => v.trim()).filter(calendarDate);
				const range = filter?.type === 'dateRange' ? [filter.from, filter.to] : [dates[0], dates.at(-1)];
				const split = (text: string) => text.trim().split(/\s+(?:to|至|–|-)\s+|\s*,\s*/iu);
				const valid = (parts: string[]) => parts.length === 2 && parts.every(calendarDate) && parts[0] <= parts[1];
				const text = await quick.input({
					title: labels.rangePrompt, value: range.join(' – '),
					validateInput: async value => valid(split(value)) ? null : labels.rangeError
				});
				if (text && valid(split(text))) {
					const [from, to] = split(text);
					save([...rest, { type: 'dateRange', column, from, to }]);
				}
			}));
			return Separator.join(items, choices(values, value => {
				if (!selected.delete(value)) selected.add(value);
				save(selected.size ? [...rest, { type: 'in', column, values: [...selected] }] : rest);
			}, selected));
		})));
}

export function filterActions(source: DataModel, quick: IQuickInputService): IAction[] {
	const version = source.version.get();
	return filterMenu(source.analysis, source.analysis.filters, quick, filters => {
		if (source.version.get() === version) source.setFilters(filters);
	});
}

export function filterLabel(profile: DataProfile): string {
	if (!profile.filters.length) return labels.filter;
	return profile.filters.map(filter => {
		const values = filter.type === 'in' ? filter.values.map(v => v || labels.blank).join(', ') : filter.from + ' – ' + filter.to;
		return profile.columns[filter.column - 1].name + ' · ' + values;
	}).join(' / ');
}

function queryOptions(profile: DataProfile, query: DataQuery, quick: IQuickInputService, patch: (change: Partial<DataQuery>) => void) {
	const { columns } = profile;
	let grain: SubmenuAction | undefined, series: SubmenuAction | undefined, comparison: SubmenuAction | undefined;
	let sort: SubmenuAction | undefined, calculated: SubmenuAction | undefined;
	let limit: IAction | undefined;
	const time = query.group !== null && columns[query.group - 1].type === 'date';
	const timeSeries = query.group !== null && (time || !!query.grain);
	if (query.group !== null) {
		if (timeSeries) grain = new SubmenuAction('data.grain', labels.grain, grains.map(grain =>
			action(grain, labels[grain], undefined, () => patch({ grain }), grain === query.grain)), Lxicon.calendarLarge);
		series = new SubmenuAction('data.series', labels.series, [
			action('single', labels.off, undefined, () => patch({ series: null }), query.series === null),
			...columns.filter(c => c.column !== query.group).map(c => action('series.' + c.column, c.name, undefined, () => patch({ series: c.column }), query.series === c.column)),
		], Lxicon.chart);
		comparison = new SubmenuAction('data.comparison', labels.comparison, [
			action('raw', labels.off, undefined, () => patch({ comparison: null }), !query.comparison),
			...comparisons.filter(c => time || query.grain || c === 'share').map(comparison => action(comparison, labels[comparison], undefined,
				() => patch({ comparison, grain: comparison === 'share' ? query.grain : query.grain ?? 'day' }), query.comparison === comparison)),
		], Lxicon.chartColumn);
		sort = new SubmenuAction('data.sort', labels.sort, [
			action('default', labels.sortDefault, undefined, () => patch({ sort: null, limit: null }), !query.sort && !query.limit),
			...sorts.map(sort => action(sort, labels[sort], undefined, () => patch({ sort }), query.sort === sort)),
		], Lxicon.sort);
		limit = action('limit', labels.top, Lxicon.listOrdered, async () => {
			const valid = (text: string) => !text.trim() || Number.isSafeInteger(Number(text)) && Number(text) > 0;
			const value = await quick.input({ title: labels.topHint, value: String(query.limit ?? ''), validateInput: async text => valid(text) ? null : labels.positive });
			if (value !== undefined && valid(value)) patch({ limit: Number(value) || null, sort: Number(value) ? 'descending' : query.sort });
		});
	}
	const canCalculate = query.aggregate !== 'count' && query.aggregate !== 'distinct' && (profile.measures.length > 0 || !!query.calculation);
	if (canCalculate) {
		calculated = new SubmenuAction('data.calculated', labels.calculation, [
			action('identity', labels.off, undefined, () => patch({ calculation: null }), query.calculation === null),
			...operators.map(operator => new SubmenuAction('data.op.' + operator, labels[operator === 'add' ? 'plus' : operator], profile.measures.map(c =>
				action(operator + '.' + c.column, c.name, undefined, () => patch({ calculation: { operator, operand: c.column } }),
					query.calculation?.operator === operator && query.calculation.operand === c.column)))),
		], Lxicon.numberFormat);
	}
	const localFilter = new SubmenuAction('data.localFilter', labels.localFilter, filterMenu(profile, query.filters, quick, filters => patch({ filters })), Lxicon.listFilter);
	return { grain, series, comparison, sort, limit, calculated, localFilter };
}

export function visualActions(model: DataModel, selected: number, quick: IQuickInputService, save: (widgets: DataWidget[], queries: DataQuery[], index: number, sourceId: string) => void) {
	const widgets = [...model.dashboard.widgets];
	const queries = [...model.content.queries];
	const widget = widgets[selected];
	const query = widget && model.queryFor(widget);
	const sourceId = query?.sourceId ?? model.current.id;
	const addText = (title: string) => {
		if (title.trim()) save([...widgets, { id: generateUuid(), type: 'text', title, queryId: null }], queries, widgets.length, model.current.id);
	};
	const add = new ToolBarMenu('data.add', labels.add, visualTypes.map(type =>
		action('add.' + type, labels[type], icons[type], async () => {
			if (type === 'text') return addText((await quick.input({ title: labels.editText }))?.trim() ?? '');
			const next = baseQuery(model.current.id, model.analysis, type === 'metric');
			save([...widgets, { id: generateUuid(), type, title: null, queryId: next.id }], [...queries, next], widgets.length, model.current.id);
		})), Lxicon.addLarge);
	let type: ToolBarMenu | undefined, group: ToolBarMenu | undefined, field: ToolBarMenu | undefined, aggregate: ToolBarMenu | undefined;
	let sourceForItem: SubmenuAction | undefined;
	let queryMenu: ReturnType<typeof queryOptions> | undefined;
	let rename: IAction | undefined, up: IAction | undefined, down: IAction | undefined, remove: IAction | undefined;
	if (widget) {
		const changeWidget = (next: DataWidget, updated = queries) => save(widgets.map(w => w === widget ? next : w), updated, selected, sourceId);
		const shared = widgets.some(other => other !== widget && other.queryId === widget.queryId);
		if (query) {
			const profile = model.profileFor(sourceId);
			const { columns } = profile;
			const patch = (change: Partial<DataQuery>, type = widget.type) => {
				// A direct edit affects only this card, even if a second card reads the same query.
				const next = { ...query, ...change, id: shared ? generateUuid() : query.id };
				changeWidget({ ...widget, type, queryId: next.id }, shared ? [...queries, next] : queries.map(q => q === query ? next : q));
			};
			type = new ToolBarMenu('data.type', labels.type, visualTypes.filter(t => t !== 'text').map(type =>
				action('type.' + type, labels[type], icons[type], () => {
					if (widget.type === type) return;
					if (type === 'metric' || widget.type === 'metric') {
						const defaults = baseQuery(sourceId, profile, type === 'metric');
						patch({ group: defaults.group, series: null, grain: defaults.grain, comparison: null, sort: null, limit: null }, type);
					} else changeWidget({ ...widget, type });
				}, widget.type === type)), icons[widget.type]);
			if (widget.type !== 'metric') group = new ToolBarMenu('data.group', labels.group, columns.map(c =>
				action('group.' + c.column, c.name, undefined, () => patch({
					group: c.column, grain: c.type === 'date' ? 'day' : null,
					series: c.column === query.series ? null : query.series, comparison: query.comparison === 'share' ? 'share' : null
				}), query.group === c.column)), Lxicon.listUnordered);
			field = new ToolBarMenu('data.field', labels.field, columns.map(c =>
				action('field.' + c.column, c.name, undefined, () => patch({
					field: c.column, aggregate: c.type !== 'number' ? 'distinct' : query.aggregate === 'count' ? 'sum' : query.aggregate,
					calculation: c.type === 'number' ? query.calculation : null,
				}),
					query.aggregate !== 'count' && query.field === c.column)), Lxicon.splitHorizontal);
			aggregate = new ToolBarMenu('data.aggregate', labels.aggregate, aggregations.map(aggregate =>
				action(aggregate, labels[aggregate], undefined, () => {
					const counting = aggregate === 'distinct' || aggregate === 'count';
					const field = !counting && columns[query.field - 1].type !== 'number' ? profile.field.column : query.field;
					patch({ aggregate, field, calculation: counting ? null : query.calculation });
				}, query.aggregate === aggregate)), Lxicon.listOrdered);
			if (model.datasets.length > 1) sourceForItem = new SubmenuAction('data.sourceForItem', labels.sourceForItem, model.datasets.map(dataset =>
				action('bind.' + dataset.id, dataset.source?.name ?? labels.manual, undefined, () => {
					if (sourceId !== dataset.id) patch(baseQuery(dataset.id, model.profileFor(dataset.id), widget.type === 'metric'));
				}, sourceId === dataset.id)), Lxicon.database);
			queryMenu = queryOptions(profile, query, quick, patch);
		}
		rename = action('rename', widget.type === 'text' ? labels.editText : labels.rename, Lxicon.edit, async () => {
			const title = await quick.input({ title: widget.type === 'text' ? labels.editText : labels.rename, value: widget.title ?? visualTitle(model, widget) });
			if (title !== undefined && (widget.type !== 'text' || title.trim())) changeWidget({ ...widget, title: title.trim() || null });
		});
		const move = (index: number) => {
			const items = [...widgets];
			items.splice(selected, 1);
			items.splice(index, 0, widget);
			save(items, queries, index, sourceId);
		};
		if (selected > 0) up = action('up', labels.up, Lxicon.arrowUp, () => move(selected - 1));
		if (selected < widgets.length - 1) down = action('down', labels.down, Lxicon.arrowDown, () => move(selected + 1));
		remove = {
			...action('remove', labels.remove, Lxicon.trash, () => save(widgets.filter(w => w !== widget),
				shared ? queries : queries.filter(q => q !== query), Math.max(0, selected - 1), sourceId)), destructive: true
		};
	}
	const reset = model.datasets.find(item => item.id === sourceId)?.automatic ? undefined
		: action('reset', labels.reset, Lxicon.refresh, () => model.resetLayout(sourceId));
	const menu = Separator.join(
		[type, group, field, aggregate].filter(item => !!item),
		[sourceForItem, ...Object.values(queryMenu ?? {})].filter(item => !!item),
		[rename, up, down, remove, reset].filter(item => !!item),
	);
	return { menu, add, addText, type, group, field, aggregate, sourceForItem, ...queryMenu, query, rename, up, down, remove, reset };
}
