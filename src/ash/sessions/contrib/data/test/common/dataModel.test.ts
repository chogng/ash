import assert from 'node:assert/strict';
import { test } from 'mocha';
import { parseTableText } from '../../../../common/delimitedText.js';
import { dataEdits, dataPage, initialData } from '../../browser/dataEdits.js';
import { baseQuery, isDataContent, newData, dashboardHref, dataHref } from '../../common/dataDocument.js';
import { refreshContent } from '../../common/dataSources.js';
import { DataModel } from '../../common/dataModel.js';
import { executeQuery, type DataQuery } from '../../common/dataQuery.js';

function make(rows: string[][], save = () => { }) {
	return new DataModel('data', newData({ rows }), undefined, save);
}

function base(data: DataModel): DataQuery {
	return baseQuery(data.current.id, data.analysis);
}

function points(data: DataModel, options: Partial<DataQuery> = {}) {
	return executeQuery(data.analysis, { ...base(data), ...options }).series[0]?.points ?? [];
}

test('Dashboard edits cannot mutate source cells or remove rows and columns', () => {
	const data = make([['id', 'text'], ['1', '=B2'], ['2', '=SUM(A1:B3)']]);
	const original = structuredClone(data.content);
	for (const edit of [{ type: 'cells', row: 2, column: 1, rows: [['changed']] },
	{ type: 'deleteRows', row: 2, count: 1 }, { type: 'deleteColumns', column: 2, count: 1 }]) {
		assert.throws(() => dataEdits(data, [{ type: 'setHeader', header: true }, JSON.parse(JSON.stringify(edit))]));
	}
	assert.deepEqual(data.content, original);
	assert.equal(data.version.get(), 0);
});

test('Grouping observes the global filter and ignores missing measurements but counts records', () => {
	const data = make([['Region', 'Revenue', 'Team'], ['East', '1,200', 'A'], ['West', '-3.5', 'A'], ['East', '', 'B'], ['East', '0', 'A'], ['', '', '']]);
	const report = (aggregate: DataQuery['aggregate']) => points(data, { aggregate }).map(point => point.value);
	assert.equal(data.analysis.header, true);
	assert.deepEqual(report('sum'), [1200, -3.5]);
	assert.deepEqual(report('average'), [600, -3.5]);
	assert.deepEqual(report('count'), [3, 1]);
	assert.deepEqual(report('min'), [0, -3.5]);
	assert.deepEqual(report('max'), [1200, -3.5]);
	data.setFilters([{ type: 'in', column: 3, values: ['B'] }]);
	assert.deepEqual(report('sum'), [undefined]);
	assert.deepEqual(report('count'), [1]);
	data.restore(refreshContent(data.content, data.current, true, { rows: data.current.rows.map((row, index) => index === 3 ? ['East', '30', 'B'] : row) }));
	assert.deepEqual(report('sum'), [30]);
	data.setFilters([]);
	assert.deepEqual(report('sum'), [1230, -3.5]);
});

test('Custom visuals and filters follow source fields across edits and survive serialization', () => {
	const data = make([['Date', 'Sales', 'Name'], ['2026-03-02', '12', 'Lee']]);
	const query = base(data);
	const widgets = [{ type: 'line' as const, id: 'chart', queryId: query.id, title: 'Sales by day' }];
	data.setDashboard([query], widgets);
	data.setFilters([{ type: 'in', column: 3, values: ['Lee'] }]);
	const snapshot = JSON.stringify(data.content);
	data.restore(refreshContent(data.content, data.current, true, { rows: [['Name', 'Date', 'Sales'], ['Lee', '2026-03-02', '12']] }));
	assert.deepEqual(data.content.queries, [{ ...query, field: 3, group: 2 }]);
	assert.equal(data.analysis.filters[0].column, 1);
	const saved: unknown = JSON.parse(snapshot);
	assert.ok(isDataContent(saved));
	data.restore(saved);
	assert.deepEqual(data.dashboard.widgets, widgets);
	assert.equal(data.analysis.filtered.length, 1);
	assert.ok(!isDataContent(data.rows));
	assert.ok(!isDataContent({ rows: data.rows, dashboard: { visuals: [] } }));
});

test('Text-only data retains the first record until a header is explicitly selected', () => {
	const data = make([['East', 'Paid'], ['West', 'Open'], ['East', 'Paid']]);
	assert.deepEqual(data.analysis.records, data.rows);
	assert.deepEqual(points(data), [{ label: 'East', value: 2 }, { label: 'West', value: 1 }]);
	data.setHeader(true);
	assert.equal(data.analysis.records.length, 2);
	assert.equal(data.analysis.columns[0].name, 'East');
});

test('Data preserves small contributions when large positive and negative values cancel', () => {
	const data = make([['Team', 'Delta'], ['A', '1e16'], ['A', '1'], ['A', '-1e16']]);
	assert.equal(points(data)[0].value, 1);
	assert.equal(points(data, { aggregate: 'average' })[0].value, 1 / 3);
});

test('Clipboard detection ignores tabs inside CSV quotes and honors unquoted TSV delimiters', () => {
	assert.deepEqual(parseTableText('Team,Cost\n"North\t""A""",12', 'auto'), [['Team', 'Cost'], ['North\t"A"', '12']]);
	assert.deepEqual(parseTableText('Team\tCost\n"North, A"\t1,200', 'auto'), [['Team', 'Cost'], ['North, A', '1,200']]);
	assert.deepEqual(parseTableText('A\nB\t2', '\t', false), [['A'], ['B', '2']]);
});

test('Data pages describe the layout, controls and bounded results without leaking file locations', () => {
	const rows = [['Team', 'Cost'], ...Array.from({ length: 415 }, (_, i) => [i % 2 ? 'East' : 'West', '2'])];
	const query = base(make(rows));
	const widgets = [{ type: 'bar' as const, id: 'cost', queryId: query.id, title: 'Cost by team' }];
	const content = initialData({ type: 'data', rows, header: true, queries: [query], widgets }, 'Costs');
	const data = new DataModel('report', content, undefined, () => { });
	data.updateSource({ kind: 'file', name: 'cost.csv', uri: 'file:///private/cost.csv' });
	data.setFilters([{ type: 'in', column: 1, values: ['West'] }]);
	data.selectedWidgetId = 'cost';
	const page = dataPage(data, 0);
	assert.equal(page.selectedWidgetId, 'cost');
	assert.equal(page.nextOffset, 200);
	assert.deepEqual(page.results[0].series[0].preview, [{ label: 'West', value: 416 }]);
	assert.deepEqual(page.controls[0].filters, data.analysis.filters);
	assert.equal(page.queries[0].group, 1);
	assert.equal(page.queries[0].field, 2);
	assert.ok(!JSON.stringify(page).includes('/private/'));
	assert.equal(dataPage(data, 400).nextOffset, null);
	assert.throws(() => dataPage(data, 416));
	assert.throws(() => dataEdits(data, [{ type: 'refresh' }, { type: 'setFilters', filters: [] }]));
});

test('Switching the active source leaves both sources on one dashboard through edits, reload and removal', () => {
	const data = make([['Team', 'Cost'], ['A', '1'], ['B', '5']]);
	data.setFilters([{ type: 'in', column: 1, values: ['A'] }]);
	const q = baseQuery('source', data.analysis, true);
	const queries = [q, { ...q, id: 'sales', sourceId: 'orders' }];
	const widgets = queries.map(query => ({ type: 'metric' as const, id: query.id, queryId: query.id, title: null }));
	const note = { id: 'note', type: 'text' as const, title: 'Q1', queryId: null };
	const next = dataEdits(data, [
		{ type: 'addSource', id: 'orders', name: 'Sales', rows: [['Item', 'Sales'], ['B', '12']] },
		{ type: 'setDashboard', queries, widgets: [note, ...widgets] },
	]);
	assert.ok(isDataContent(next));
	assert.equal(data.datasets.length, 1);
	data.restore(JSON.parse(JSON.stringify(next)));
	assert.equal(dataPage(data, 0).activeSourceId, 'orders');
	const totals = () => dataPage(data, 0).results.map(item => item.series[0].preview[0].value);
	assert.deepEqual(totals(), [1, 12]);
	data.restore(refreshContent(data.content, data.current, true, { rows: [['Item', 'Sales'], ['B', '14']] }));
	data.restore(dataEdits(data, [{ type: 'selectSource', id: 'source' }]));
	assert.deepEqual(totals(), [1, 14]);
	assert.throws(() => dataEdits(data, [{ type: 'selectSource', id: 'missing' }]));
	assert.throws(() => dataEdits(data, [{ type: 'addSource', id: 'source', name: 'Duplicate', rows: [['1']] }]));
	assert.ok(!isDataContent({ ...next, activeSourceId: 'missing' }));
	data.removeSource();
	assert.equal(data.current.id, 'orders');
	assert.deepEqual(data.dashboard.widgets, [note, widgets[1]]);
	assert.equal(data.current.source?.name, 'Sales');
});

test('Refresh remaps only used fields, including series, operands, item and dashboard filters', () => {
	const data = make([['Region', 'Cost', 'Unused', 'Team', 'Tax'], ['East', '1', '', 'A', '2']]);
	const query = {
		...base(data), series: 4, calculation: { operator: 'add' as const, operand: 5 },
		filters: [{ type: 'in' as const, column: 4, values: ['A'] }]
	};
	data.setDashboard([query], [{ id: 'sales', queryId: query.id, type: 'bar', title: null }]);
	data.setFilters([{ type: 'in', column: 1, values: ['East'] }]);
	const refresh = (columns: string[], header = true) => refreshContent(data.content, data.current, header, { rows: [columns, ['2', 'A', 'East', '3']] });
	const next = refresh(['Tax', 'Team', 'Region', 'Cost']);
	assert.equal(next.queries[0].field, 4);
	assert.equal(next.queries[0].group, 3);
	assert.equal(next.queries[0].series, 2);
	assert.equal(next.queries[0].calculation?.operand, 1);
	assert.equal(next.queries[0].filters[0].column, 2);
	assert.equal(next.dashboard.controls[0].filters[0].column, 3);
	assert.throws(() => refresh(['Tax', 'Cost', 'Team', 'Region', 'Cost']));
	assert.throws(() => refresh(['ID', 'Team', 'Region', 'Cost']));
	assert.throws(() => refresh(['1'], false));
	assert.equal(data.analysis.filters[0].column, 1);
	data.restore(next);
	assert.equal(data.result(next.queries[0]).series[0].points[0].value, 5);
});

test('Multiple filters intersect, with inclusive dates, multiselect and per-query restrictions', () => {
	const data = make([['Date', 'Region', 'Order', 'Revenue', 'Paid'],
	['2026-04-03', 'East', 'T1', '40', 'true'], ['2026-04-01', 'East', 'T1', '60', 'TRUE'],
	['2026-04-02', 'West', 'T2', '30', 'false'], ['2026-04-02', 'East', 'T3', '15', 'true']]);
	assert.deepEqual(data.analysis.columns.map(c => c.type), ['date', 'text', 'text', 'number', 'boolean']);
	const query = baseQuery('source', data.analysis, true);
	assert.equal(data.result({ ...query, aggregate: 'distinct', field: 3 }).series[0].points[0].value, 3);
	assert.deepEqual(points(data).map(p => p.value), [60, 45, 40]);
	data.setFilters([{ type: 'dateRange', column: 1, from: '2026-04-02', to: '2026-04-02' },
	{ type: 'in', column: 3, values: ['T2', 'T3'] }]);
	assert.equal(data.result(query).series[0].points[0].value, 45);
	assert.equal(data.result({ ...query, filters: [{ type: 'in', column: 2, values: ['East'] }] }).series[0].points[0].value, 15);
	assert.equal(data.result(query).matching, 2);
	assert.equal(data.analysis.records.length, 4);
});

test('Arithmetic precedes aggregation and share is computed before sorting and Top N', () => {
	const data = make([['Group', 'Sales', 'Cost'], ['A', '30', '10'], ['B', '60', '0'], ['A', '40', '20'], ['C', '', '5']]);
	const options = { calculation: { operator: 'subtract' as const, operand: 3 } };
	assert.deepEqual(points(data, { ...options, comparison: 'share', limit: 1 }), [{ label: 'B', value: 60 }]);
	assert.deepEqual(points(data, { ...options, sort: 'ascending' }).map(p => p.value), [40, 60, undefined]);
	assert.deepEqual(points(data, { calculation: { operator: 'divide', operand: 3 } }).map(p => p.value), [5, undefined, undefined]);
	assert.equal(points(data, { calculation: { operator: 'multiply', operand: 3 } })[0].value, 1100);
});

test('Calendar comparisons stay within a series, respect missing periods, leap days and zero baselines', () => {
	const data = make([['Date', 'Team', 'Sales'], ['2025-12-30', 'A', '10'], ['2025-12-31', 'B', '0'],
	['2026-01-01', 'A', '15'], ['2026-01-10', 'B', '2'], ['2026-03-01', 'A', '30'], ['2026-12-30', 'A', '40']]);
	const result = data.result({ ...base(data), series: 2, grain: 'month', comparison: 'previous' });
	assert.deepEqual(result.labels, ['2025-12', '2026-01', '2026-03', '2026-12']);
	assert.deepEqual(result.series.map(s => [s.name, ...s.points.map(p => p.value)]), [['A', undefined, 50, undefined, undefined], ['B', undefined, undefined]]);
	assert.equal(points(data, { grain: 'quarter', comparison: 'yearAgo' }).at(-1)?.value, 300);
	assert.deepEqual(points(data, { grain: 'year' }).map(p => p.value), [10, 87]);
	assert.equal(points(data, { grain: 'week' })[0].label, '2025-12-29');
	const weeks = make([['Day', 'N'], ['2024-12-30', '2'], ['2026-01-01', '3']]);
	assert.equal(points(weeks, { grain: 'week', comparison: 'yearAgo' })[1].value, 50);
	const leap = make([['Day', 'N'], ['2023-03-01', '2'], ['2024-02-29', '3']]);
	assert.equal(points(leap, { comparison: 'yearAgo' })[1].value, undefined);
});

test('Dashboard validation allows shared queries and rejects broken references, dates and partial changes', () => {
	const data = make([['Day', 'N'], ['2023-03-01', '2']]);
	const query = base(data);
	const widgets = [{ id: 'trend', queryId: query.id, type: 'line' as const, title: null },
	{ id: 'details', queryId: query.id, type: 'table' as const, title: null }];
	const edit = { type: 'setDashboard' as const, queries: [query], widgets };
	assert.ok(isDataContent(dataEdits(data, [edit])));
	for (const invalid of [{ ...edit, queries: [] }, { ...edit, queries: [query, query] }, { ...edit, widgets: [widgets[0], widgets[0]] },
	...[{ sourceId: 'missing' }, { series: 1 }, { limit: -1 }, { field: 3 }, { group: null }].map(change => ({ ...edit, queries: [{ ...query, ...change }] }))]) {
		assert.throws(() => dataEdits(data, [invalid]));
	}
	assert.throws(() => dataEdits(data, [{ type: 'setFilters', filters: [{ type: 'dateRange', column: 1, from: '2023-02-29', to: '2023-03-01' }] }]));
});

test('A blank draft has no items, and filtered counts report zero without fabricating a sum', () => {
	const data = make([['']]);
	assert.deepEqual(data.content.queries, []);
	assert.deepEqual(data.dashboard.widgets, []);
	data.replaceSource({ rows: [['Team', 'Costs'], ['West', '3']] });
	data.setFilters([{ type: 'in', column: 1, values: ['East'] }]);
	const query = baseQuery(data.current.id, data.analysis, true);
	const value = (aggregate: DataQuery['aggregate']) => data.result({ ...query, aggregate }).series[0].points[0].value;
	assert.equal(value('count'), 0);
	assert.equal(value('distinct'), 0);
	assert.equal(value('sum'), undefined);
});

test('Rebinding an item keeps it after source changes on either source', () => {
	const data = make([['Team', 'Cost'], ['East', '3']]);
	const item = data.dashboard.widgets.find(w => w.type === 'bar')!;
	const prior = data.queryFor(item)!;
	data.replaceSource({ rows: [['Department', 'Net'], ['West', '7']] }, true, 'profit');
	const queries = data.content.queries.map(q => q === prior ? { ...prior, sourceId: 'profit' } : q);
	data.setDashboard(queries, data.dashboard.widgets, 'source');
	data.restore(refreshContent(data.content, data.current, true, { rows: [['Department', 'Net'], ['West', '10']] }));
	data.selectSource('source');
	data.restore(refreshContent(data.content, data.current, true, { rows: [['Team', 'Cost'], ['East', '6']] }));
	assert.ok(data.dashboard.widgets.includes(item));
	assert.equal(data.result(data.queryFor(item)!).series[0].points[0].value, 10);
});

test('Review threads persist by target ID, follow reordered cards and disappear with their target', () => {
	const data = make([['Day', 'Views'], ['Monday', '120'], ['Tuesday', '200']]);
	const thread = { messages: [{ id: 'eae69ac6-b52f-4e44-9754-3ea9be77f31b', body: 'Verify this', createdAt: 100 }] };
	const key = 'widget:' + data.dashboard.widgets[0].id;
	data.setComment(key, thread);
	data.setComment('dashboard', thread);
	data.setComment('source:source', thread);
	const saved = JSON.parse(JSON.stringify(data.serializeContent().data));
	assert.ok(isDataContent(saved));
	assert.equal(data.exportText().includes('Verify this'), false);
	assert.ok(!isDataContent({ ...saved, comments: { [key]: { messages: [] } } }));
	assert.ok(!isDataContent({ ...saved, comments: { 'widget:missing': thread } }));
	assert.ok(!isDataContent({ ...saved, comments: { 'source:missing': thread } }));
	data.setDashboard(data.content.queries, [...data.dashboard.widgets].reverse());
	assert.deepEqual(data.content.comments, saved.comments);
	data.setDashboard(data.content.queries, data.dashboard.widgets.slice(0, -1));
	assert.equal(data.content.comments?.[key], undefined);
	assert.throws(() => data.setComment(key, thread));
	data.replaceSource({ rows: [['New']] }, true, 'second');
	data.selectSource('source');
	data.removeSource();
	assert.deepEqual(data.content.comments, { dashboard: thread });
	data.restore(saved);
	assert.deepEqual(data.content.comments, saved.comments);
});

test('A dashboard comment alone keeps a blank draft until the last message is deleted', () => {
	const data = make([['']]);
	assert.equal(data.isBlank, true);
	data.setComment('dashboard', { messages: [{ id: 'eae69ac6-b52f-4e44-9754-3ea9be77f31b', body: 'Start here', createdAt: 100 }] });
	assert.equal(data.isBlank, false);
	data.setComment('dashboard', undefined);
	assert.equal(data.isBlank, true);
});

test('Data card links retain target identity through layout edits and source refresh without replacing query fields', () => {
	const model = make([['Region', 'Amount'], ['North', '10'], ['East', '20']]);
	const [a, b] = model.dashboard.widgets;
	assert.ok(a && b);
	const card = dataHref('widget', b.id);
	const source = dataHref('source', model.current.id);
	const raw = structuredClone(model.rows);
	const query = model.queryFor(a)!;
	const result = model.result(query);
	model.setCardLink(a.id, card);
	assert.equal(model.cardLink(a.id), card);
	model.setCardLink(a.id, source);
	model.restoreLink(false);
	assert.equal(model.cardLink(a.id), card);
	model.restoreLink(true);
	assert.equal(model.cardLink(a.id), source);
	model.setCardLink(a.id, card);
	model.setCardLink(b.id, dashboardHref);
	assert.equal(model.result(query), result);
	const widgets = [...model.dashboard.widgets].reverse().map(item => ({ ...item, title: 'Changed' }));
	const next = dataEdits(model, [{ type: 'setDashboard', widgets, queries: [...model.content.queries] }]);
	model.restore(next);
	assert.equal(model.cardLink(a.id), card);
	assert.equal(model.cardLink(b.id), dashboardHref);
	assert.equal(model.canUndoLink, false);
	assert.deepEqual(model.rows, raw);
	model.restore(refreshContent(model.content, model.current, true, { rows: [['Amount', 'Region'], ['15', 'West']] }));
	const saved: unknown = JSON.parse(JSON.stringify(model.serializeContent().data));
	assert.ok(isDataContent(saved));
	assert.equal(saved.links?.[a.id], card);
	model.setDashboard(model.content.queries, model.dashboard.widgets.filter(item => item.id !== b.id));
	assert.equal(model.cardLink(a.id), undefined);
	assert.equal(model.cardLink(b.id), undefined);
	assert.ok(isDataContent(model.content));
});

test('Data links reject arbitrary commands, private file paths and missing sources including during restore', () => {
	const model = make([['x', 'y'], ['a', '7']]);
	const { id } = model.dashboard.widgets[0];
	for (const href of ['command:run', 'file:///private.csv', 'javascript:alert(1)', 'https://user:pw@example.org', '#data-other', dataHref('source', 'missing')]) {
		model.setCardLink(id, href);
		assert.equal(model.cardLink(id), undefined);
		assert.equal(isDataContent({ ...model.content, links: { [id]: href } }), false);
	}
	model.replaceSource({ rows: [['key', 'amount'], ['a', '80']] }, true, 'dataset/# +?');
	model.setCardLink(id, dataHref('source', model.current.id));
	assert.ok(isDataContent(model.content));
	assert.equal(model.cardLink(id), dataHref('source', 'dataset/# +?'));
	model.removeSource();
	assert.equal(model.cardLink(id), undefined);
	model.setCardLink(id, 'https://example.org');
	assert.ok(isDataContent(model.content));
});
