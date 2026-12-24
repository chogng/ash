import { localize } from '../../../../nls.js';
import type { ArtifactDataEdit, ArtifactInitialContent } from '../../../../platform/agentHost/common/appServerApi.js';
import { isTableRows, maxTableCells } from '../../../common/delimitedText.js';
import { DataModel } from '../common/dataModel.js';
import { isDataContent, newData, type DataContent } from '../common/dataDocument.js';
import { labels } from './dataLabels.js';

function invalidEdit(): Error {
	return new Error(localize({ bundle: 'ash.artifacts', key: 'dashboard.invalidEdit' }, 'Check the source, queries, widget references and data range.'));
}

function snapshot(rows: string[][], name: string) {
	if (!isTableRows(rows) || rows.length * rows[0].length > maxTableCells || !rows.some(row => row.some(value => value.trim())) || !name.trim()) throw invalidEdit();
	return { rows: structuredClone(rows), source: { kind: 'agent' as const, name: name.trim(), updatedAt: Date.now() } };
}

export function initialData(content: Extract<ArtifactInitialContent, { type: 'data'; }>, name: string): DataContent {
	const { rows, header, queries, widgets } = content;
	const data = newData({ ...snapshot(rows, name), header });
	if (queries === null && widgets === null) return data;
	const next = { ...data, sources: data.sources.map(s => ({ ...s, automatic: false })), queries, dashboard: { ...data.dashboard, widgets } };
	if (!isDataContent(next)) throw invalidEdit();
	return next;
}

/** Stage the entire tool request before the history checkpoint and version check. */
export function dataEdits(source: DataModel, edits: readonly ArtifactDataEdit[]): DataContent {
	const next = new DataModel(source.id, structuredClone(source.content), undefined, () => { });
	if (!edits.length) throw invalidEdit();
	for (const edit of edits) {
		switch (edit.type) {
			case 'setHeader': next.setHeader(edit.header); break;
			case 'setFilters': next.setFilters(edit.filters); break;
			case 'setDashboard': next.setDashboard(edit.queries, edit.widgets); break;
			case 'selectSource':
				if (!next.selectSource(edit.id)) throw invalidEdit();
				break;
			case 'addSource': next.replaceSource(snapshot(edit.rows, edit.name), true, edit.id); break;
			default: throw invalidEdit();
		}
		if (!isDataContent(next.content)) throw invalidEdit();
	}
	return next.content;
}

/** Page original rows separately from filtered query results. File locations stay host-side. */
export function dataPage(source: DataModel, offset: number) {
	if (!Number.isSafeInteger(offset) || offset < 0 || offset >= source.rows.length) throw invalidEdit();
	const { header, records, filtered } = source.analysis;
	const rows = [];
	let bytes = 0;
	const encoder = new TextEncoder();
	for (let i = offset; i < source.rows.length && rows.length < 200; i++) {
		const row = source.rows[i];
		bytes += encoder.encode(JSON.stringify(row)).length;
		if (rows.length && bytes > 64000) break;
		rows.push(row);
	}
	const end = offset + rows.length;
	return {
		sources: source.datasets.map(({ source: link, rows, id, automatic }) => {
			const profile = source.profileFor(id);
			return {
				id, automatic, name: link?.name ?? labels.manual, kind: link?.kind ?? 'manual', rows: rows.length,
				updatedAt: link?.updatedAt, refreshable: !!link?.uri,
				header: profile.header, columns: profile.columns, matching: profile.filtered.length
			};
		}),
		activeSourceId: source.current.id, header, records: records.length, matching: filtered.length,
		queries: source.content.queries, ...source.dashboard, selectedWidgetId: source.selectedWidgetId ?? null,
		results: source.content.queries.map(query => {
			const result = source.result(query);
			return {
				queryId: query.id, matching: result.matching, groups: result.labels.length, seriesCount: result.series.length,
				series: result.series.slice(0, 10).map(series => ({ name: series.name, preview: series.points.slice(0, 10) }))
			};
		}),
		rows, offset, nextOffset: end < source.rows.length ? end : null,
	};
}
