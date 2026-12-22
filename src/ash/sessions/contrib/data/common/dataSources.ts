import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { DataContent } from './dataDocument.js';
import type { DataFilter, DataQuery } from './dataQuery.js';

export interface DataSource {
	readonly kind: 'file' | 'snapshot' | 'clipboard' | 'agent' | 'manual';
	readonly name: string;
	readonly uri?: string;
	readonly updatedAt?: number;
}

export interface SourceInput {
	readonly rows: string[][];
	readonly source?: DataSource;
	readonly header?: boolean | null;
}

export interface DataSet extends SourceInput {
	readonly id: string;
	readonly header: boolean | null;
	readonly automatic: boolean;
}

export function isSource(value: unknown): value is DataSource {
	if (!isRecord(value) || typeof value.name !== 'string' || !value.name.trim()
		|| value.updatedAt !== undefined && (typeof value.updatedAt !== 'number' || !Number.isFinite(new Date(value.updatedAt).getTime()))) return false;
	if (value.kind !== 'file') return value.uri === undefined && (value.kind === 'agent' || value.kind === 'clipboard' || value.kind === 'manual' || value.kind === 'snapshot');
	if (typeof value.uri !== 'string') return false;
	try {
		const uri = URI.parse(value.uri, true);
		return uri.scheme === 'file' && !uri.authority && !uri.query && !uri.fragment && /\.(csv|tsv)$/iu.test(uri.path);
	} catch { return false; }
}

/** Update every reference to a column in one operation, including both kinds of filters. */
function remapFields(content: DataContent, id: string, map: (column: number) => number): DataContent {
	const filters = (items: DataFilter[]) => items.map(filter => ({ ...filter, column: map(filter.column) }));
	const queries = content.queries.map((query): DataQuery => {
		if (query.sourceId !== id) return query;
		const group = query.group && map(query.group);
		const series = query.series && map(query.series);
		const field = query.aggregate === 'count' ? group ?? 1 : map(query.field);
		return {
			...query, group, series, field, filters: filters(query.filters),
			calculation: query.calculation ? { ...query.calculation, operand: map(query.calculation.operand) } : null
		};
	});
	const controls = content.dashboard.controls.map(control => control.sourceId === id ? { ...control, filters: filters(control.filters) } : control);
	return { ...content, queries, dashboard: { ...content.dashboard, controls } };
}

/** Resolve only referenced fields. An unrelated column may disappear without invalidating a query. */
export function refreshContent(content: DataContent, current: DataSet, header: boolean, input: SourceInput): DataContent {
	const invalid = () => new Error(localize({ bundle: 'ash.artifacts', key: 'dashboard.incompatible' }, 'Source columns changed. Check for missing or duplicate headers, or import the file as a new source.'));
	const rows = input.rows;
	let next = content;
	if (!header) {
		if (current.rows[0].length !== rows[0].length) throw invalid();
	} else {
		const index = (fields: string[]) => {
			const columns = new Map<string, number>();
			for (const [i, field] of fields.entries()) {
				const name = field.trim();
				columns.set(name, !name || columns.has(name) ? 0 : i + 1);
			}
			return columns;
		};
		const previous = index(current.rows[0]);
		const updated = index(rows[0]);
		next = remapFields(content, current.id, column => {
			const name = current.rows[0][column - 1].trim();
			const target = updated.get(name);
			if (!previous.get(name) || !target) throw invalid();
			return target;
		});
	}
	return { ...next, sources: next.sources.map(item => item.id !== current.id ? item : { ...item, ...input, header }) };
}
