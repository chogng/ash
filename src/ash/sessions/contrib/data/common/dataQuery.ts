import { getColumnName } from '../../../common/delimitedText.js';
import type { ArtifactDataQuery as DataQuery, ArtifactDataFilter as DataFilter } from '../../../../platform/agentHost/common/appServerApi.js';
export type { ArtifactDataQuery as DataQuery, ArtifactDataFilter as DataFilter, ArtifactDataWidget as DataWidget } from '../../../../platform/agentHost/common/appServerApi.js';

export const aggregations = ['sum', 'average', 'min', 'max', 'count', 'distinct'] as const;
export const grains = ['day', 'week', 'month', 'quarter', 'year'] as const;
export const operators = ['add', 'subtract', 'multiply', 'divide'] as const;
export const comparisons = ['share', 'previous', 'yearAgo'] as const;
export const sorts = ['ascending', 'descending', 'label'] as const;
type Grain = NonNullable<DataQuery['grain']>;
type ColumnType = 'number' | 'text' | 'boolean' | 'date';

export function numeric(text: string): number | undefined {
	const value = text.trim();
	if (!/^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value)) return undefined;
	const number = Number(value.replaceAll(',', ''));
	return Number.isFinite(number) ? number : undefined;
}

/** Calendar dates have no local timezone. Reject values that Date would silently roll into the next month. */
export function calendarDate(value: string): boolean {
	return /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

function cellType(value: string): ColumnType {
	if (numeric(value) !== undefined) return 'number';
	if (calendarDate(value)) return 'date';
	if (/^(true|false)$/iu.test(value)) return 'boolean';
	return 'text';
}

export function filterRows(records: string[][], filters: readonly DataFilter[]): string[][] {
	if (!filters.length) return records;
	const tests = filters.map(filter => {
		const index = filter.column - 1;
		if (filter.type === 'dateRange') return (row: string[]) => {
			const date = row[index].trim();
			return calendarDate(date) && date >= filter.from && date <= filter.to;
		};
		const values = new Set(filter.values);
		return (row: string[]) => values.has(row[index]);
	});
	return records.filter(row => tests.every(test => test(row)));
}

export function profile(rows: string[][], headerSetting: boolean | null, filters: readonly DataFilter[]) {
	const header = headerSetting ?? (rows.length > 1 && rows[0].every(value => cellType(value.trim()) === 'text')
		&& rows.some((row, i) => i > 0 && row.some((value, j) => rows[0][j].trim() && cellType(value.trim()) !== 'text')));
	const records = rows.slice(header ? 1 : 0).filter(row => row.some(value => value.trim()));
	const columns = rows[0].map((name, index) => {
		let kind: ColumnType | undefined;
		for (const row of records) {
			const value = row[index].trim();
			if (!value) continue;
			const type = cellType(value);
			if (kind && kind !== type) { kind = 'text'; break; }
			kind = type;
			if (kind === 'text') break;
		}
		return { name: header && name.trim() || getColumnName(index), column: index + 1, populated: !!kind, type: kind ?? 'text' };
	});
	const measures = columns.filter(c => c.type === 'number');
	const group = columns.find(c => c.populated && c.type !== 'number') ?? measures[0] ?? columns[0];
	const field = measures.find(c => c !== group) ?? measures[0] ?? group;
	return { records, filtered: filterRows(records, filters), filters, header, columns, measures, group, field };
}
export type DataProfile = ReturnType<typeof profile>;

function bucket(iso: string, grain: Grain): string {
	const date = new Date(iso);
	switch (grain) {
		case 'day': return iso;
		case 'week':
			date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
			return date.toISOString().slice(0, 10);
		case 'month': return iso.slice(0, 7);
		case 'quarter': return iso.slice(0, 4) + '-Q' + (1 + Math.floor(date.getUTCMonth() / 3));
		case 'year': return iso.slice(0, 4);
	}
}

/** Compare calendar neighbors, never the preceding visible point. Weeks use their ISO week year. */
function prior(label: string, grain: Grain, yearly: boolean): string | undefined {
	const start = grain === 'quarter' ? label.slice(0, 4) + '-' + String(Number(label[6]) * 3 - 2).padStart(2, '0') + '-01'
		: grain === 'month' ? label + '-01' : grain === 'year' ? label + '-01-01' : label;
	const date = new Date(start);
	if (yearly && grain === 'week') {
		const thursday = new Date(date.getTime() + 3 * 86400000);
		const year = thursday.getUTCFullYear();
		const first = (y: number) => Date.parse(bucket(String(y).padStart(4, '0') + '-01-04', 'week'));
		date.setTime(first(year - 1) + (date.getTime() - first(year)));
		if (date.getTime() >= first(year)) return undefined;
	} else if (yearly || grain === 'year') {
		date.setUTCFullYear(date.getUTCFullYear() - 1);
		if (grain === 'day' && date.toISOString().slice(5, 10) !== start.slice(5)) return undefined;
	} else if (grain === 'week' || grain === 'day') date.setUTCDate(date.getUTCDate() - (grain === 'day' ? 1 : 7));
	else date.setUTCMonth(date.getUTCMonth() - (grain === 'quarter' ? 3 : 1));
	return bucket(date.toISOString().slice(0, 10), grain);
}

function measurement(row: string[], query: DataQuery): number | undefined {
	const left = numeric(row[query.field - 1]);
	const calc = query.calculation;
	if (!calc || left === undefined) return left;
	const right = numeric(row[calc.operand - 1]);
	if (right === undefined) return undefined;
	switch (calc.operator) {
		case 'add': return left + right;
		case 'subtract': return left - right;
		case 'multiply': return left * right;
		case 'divide': return right === 0 ? undefined : left / right;
	}
}

class Stats {
	private sum = 0;
	private correction = 0;
	private count = 0;
	private min = Infinity;
	private max = -Infinity;
	private distinct?: Set<string>;

	add(row: string[], query: DataQuery): void {
		if (query.aggregate === 'count') { this.count++; return; }
		if (query.aggregate === 'distinct') {
			const value = row[query.field - 1];
			if (value.trim()) (this.distinct ??= new Set()).add(value);
			return;
		}
		const value = measurement(row, query);
		if (value === undefined || !Number.isFinite(value)) return;
		this.count++;
		// Neumaier summation preserves small contributions when larger terms cancel.
		const sum = this.sum + value;
		this.correction += Math.abs(this.sum) >= Math.abs(value) ? (this.sum - sum) + value : (value - sum) + this.sum;
		this.sum = sum;
		this.min = Math.min(this.min, value);
		this.max = Math.max(this.max, value);
	}

	value(aggregate: DataQuery['aggregate']): number | undefined {
		if (aggregate === 'count') return this.count;
		if (aggregate === 'distinct') return this.distinct?.size ?? 0;
		if (!this.count) return undefined;
		const sum = this.sum + this.correction;
		const value = aggregate === 'average' ? sum / this.count : aggregate === 'sum' ? sum : this[aggregate];
		return Number.isFinite(value) ? value : undefined;
	}
}

export interface DataPoint { readonly label: string; readonly value: number | undefined; }
export interface QueryResult {
	readonly matching: number;
	readonly labels: string[];
	/** Sparse series keep high-cardinality dimensions linear in the number of input records. */
	readonly series: { name: string | null; points: DataPoint[]; }[];
}

function compare(a: number | undefined, b: number | undefined, ascending: boolean): number {
	if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined);
	return ascending ? a - b : b - a;
}

export function executeQuery(source: DataProfile, query: DataQuery): QueryResult {
	const rows = filterRows(source.filtered, query.filters);
	const groups = new Map<string, Map<string | null, Stats>>();
	const rank = new Map<string, Stats>();
	const time = query.grain ?? (query.group && source.columns[query.group - 1].type === 'date' ? 'day' : null);
	let matching = 0;
	for (const row of rows) {
		let label = query.group ? row[query.group - 1] : '';
		if (time) {
			if (!calendarDate(label.trim())) continue;
			label = bucket(label.trim(), time);
		}
		matching++;
		const name = query.series ? row[query.series - 1] : null;
		let group = groups.get(label);
		if (!group) groups.set(label, group = new Map());
		let stats = group.get(name);
		if (!stats) group.set(name, stats = new Stats());
		stats.add(row, query);
		if (query.series && (query.sort || query.limit)) {
			let total = rank.get(label);
			if (!total) rank.set(label, total = new Stats());
			total.add(row, query);
		}
	}
	// An empty scalar count is zero. Other measurements remain absent.
	if (query.group === null && !matching) groups.set('', new Map([[null, new Stats()]]));
	const totals = new Map<string | null, number>();
	if (query.comparison === 'share') {
		for (const group of groups.values()) for (const [name, stats] of group) {
			totals.set(name, (totals.get(name) ?? 0) + (stats.value(query.aggregate) ?? 0));
		}
	}
	function result(label: string, name: string | null, stats: Stats | undefined): number | undefined {
		const value = stats?.value(query.aggregate);
		if (value === undefined || !query.comparison) return value;
		const share = query.comparison === 'share';
		const previous = !share && time ? prior(label, time, query.comparison === 'yearAgo') : undefined;
		const denominator = share ? totals.get(name) : previous && (query.series && name === null ? rank.get(previous) : groups.get(previous)?.get(name))?.value(query.aggregate);
		if (!denominator || !Number.isFinite(denominator)) return undefined;
		const percent = (share ? value : value - denominator) / denominator * 100;
		return Number.isFinite(percent) ? percent : undefined;
	}
	let labels = [...groups.keys()];
	if (time) labels.sort();
	else if (query.sort === 'label') labels.sort(new Intl.Collator(undefined, { numeric: true }).compare);
	if (query.sort === 'ascending' || query.sort === 'descending' || query.limit && !query.sort) {
		const scores = new Map(labels.map(label => [label, query.series && query.comparison === 'share'
			? rank.get(label)?.value(query.aggregate) : result(label, null, query.series ? rank.get(label) : groups.get(label)?.get(null))]));
		labels.sort((a, b) => compare(scores.get(a), scores.get(b), query.sort === 'ascending'));
	}
	if (query.limit) labels = labels.slice(0, query.limit);
	const series = new Map<string | null, DataPoint[]>();
	for (const label of labels) for (const [name, stats] of groups.get(label)!) {
		let points = series.get(name);
		if (!points) series.set(name, points = []);
		points.push({ label, value: result(label, name, stats) });
	}
	return { matching, labels, series: Array.from(series, ([name, points]) => ({ name, points })) };
}
