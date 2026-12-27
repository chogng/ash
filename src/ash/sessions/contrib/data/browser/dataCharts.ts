import { h } from '../../../../base/browser/dom.js';
import type { DataModel } from '../common/dataModel.js';
import type { DataProfile, DataQuery, DataWidget, QueryResult } from '../common/dataQuery.js';
import { labels } from './dataLabels.js';

const numberFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 12 });
const percentFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, style: 'percent' });
const colors = ['blue', 'orange', 'green', 'purple', 'red', 'yellow'];
export const seriesPageSize = colors.length;
const color = (i: number) => 'var(--ash-charts-' + colors[i % colors.length] + ')';
const symbols = { add: '+', subtract: '−', multiply: '×', divide: '÷' };
const format = (value: number | undefined, query: DataQuery) => value === undefined ? '—'
	: query.comparison ? percentFormat.format(value / 100) : numberFormat.format(value);

function measure(profile: DataProfile, query: DataQuery): string {
	const { aggregate, field, calculation } = query;
	if (aggregate === 'count') return labels.count;
	const name = profile.columns[field - 1].name;
	return calculation ? name + ' ' + symbols[calculation.operator] + ' ' + profile.columns[calculation.operand - 1].name
		: name;
}

export function visualTitle(model: DataModel, widget: DataWidget): string {
	if (widget.type === 'text') return labels.text;
	if (widget.title) return widget.title;
	if (widget.type === 'table') return labels.table;
	const query = model.queryFor(widget)!;
	const profile = model.profileFor(query.sourceId);
	const field = measure(profile, query);
	if (query.group === null) return query.aggregate === 'count' ? field : field + ' · ' + labels[query.aggregate];
	return field + ' · ' + profile.columns[query.group - 1].name;
}

export function renderVisual(container: HTMLElement, model: DataModel, widget: DataWidget, start: number, size: number, seriesStart: number | 'all' = 0): number {
	const doc = container.ownerDocument;
	const query = model.queryFor(widget);
	if (!query) {
		container.append(h(doc, 'p', { className: 'ash-data-text' }, widget.title ?? ''));
		return 0;
	}
	const profile = model.profileFor(query.sourceId);
	const result = model.result(query);
	const field = measure(profile, query);
	const aggregate = query.aggregate === 'count' ? field : field + ' · ' + labels[query.aggregate];
	const dataset = model.datasets.find(item => item.id === query.sourceId)!;
	const caption = [
		seriesStart !== 'all' && model.datasets.length > 1 && (dataset.source?.name ?? labels.manual),
		widget.title ? aggregate : widget.type !== 'metric' && query.aggregate !== 'count' && labels[query.aggregate],
		query.grain && labels[query.grain], query.comparison && labels[query.comparison],
		query.limit && 'N = ' + query.limit, (query.filters.length || profile.filters.length) && labels.filterCount + ' · ' + (query.filters.length + profile.filters.length),
	].filter(Boolean).join(' · ');
	if (widget.type === 'metric') container.append(h(doc, 'strong', { className: 'ash-data-value' }, format(result.series[0]?.points[0]?.value, query)));
	if (caption) container.append(h(doc, 'small', {}, caption));
	if (widget.type === 'metric') return 0;
	if (!result.labels.length) {
		container.append(h(doc, 'p', {}, labels.none));
		return 0;
	}

	const categories = result.labels.slice(start, start + size);
	const keys = new Set(categories);
	// Keep the DOM bounded even when every record belongs to a different series.
	const available = result.series.filter(line => line.points.some(point => keys.has(point.label)));
	const series = (seriesStart === 'all' ? available : available.slice(seriesStart, seriesStart + seriesPageSize)).map((line, index) => ({
		index: result.series.length <= seriesPageSize ? result.series.indexOf(line) : index, name: line.name === null ? '' : line.name || labels.blank,
		values: new Map(line.points.filter(p => keys.has(p.label)).map(p => [p.label, p.value])),
	}));
	if (widget.type === 'table') {
		const table = h(doc, 'table');
		const head = table.createTHead().insertRow();
		head.append(h(doc, 'th', {}, profile.columns[query.group! - 1].name));
		if (query.series) head.append(h(doc, 'th', {}, profile.columns[query.series - 1].name));
		head.append(h(doc, 'th', {}, aggregate));
		const body = table.createTBody();
		for (const key of categories) for (const line of series) {
			if (!line.values.has(key)) continue;
			const row = body.insertRow();
			row.insertCell().textContent = key || labels.blank;
			if (query.series) row.insertCell().textContent = line.name;
			row.insertCell().textContent = format(line.values.get(key), query);
		}
		container.append(table);
		return available.length;
	}

	if (series.every(line => [...line.values.values()].every(value => value === undefined))) {
		container.append(h(doc, 'p', {}, labels.noValues));
		return available.length;
	}
	const description = series.map(line => line.name + ' ' + Array.from(line.values, ([key, value]) => (key || labels.blank) + ' ' + format(value, query)).join(', ')).join('\n');
	const plot = h(doc, 'div', { className: 'ash-data-plot', attributes: { role: 'img', 'aria-label': description } });
	container.append(plot);
	const { min, ratio } = scaleFor(result);
	if (widget.type === 'bar') {
		for (const key of categories) for (const line of series) {
			if (!line.values.has(key)) continue;
			const value = line.values.get(key);
			const track = h(doc, 'div', { className: 'ash-data-track' });
			if (min < 0) {
				const zero = h(doc, 'span', { className: 'ash-data-zero' });
				zero.style.left = ratio(0) * 100 + '%';
				track.append(zero);
			}
			const bar = h(doc, 'div');
			bar.style.backgroundColor = color(line.index);
			bar.style.marginInlineStart = ratio(Math.min(0, value ?? 0)) * 100 + '%';
			bar.style.width = Math.abs(ratio(value ?? 0) - ratio(0)) * 100 + '%';
			track.append(bar);
			const name = h(doc, 'span', {}, [key || labels.blank, line.name].filter(Boolean).join(' · '));
			name.title = name.textContent ?? '';
			plot.append(h(doc, 'div', { className: 'ash-data-bar' }, name, track, h(doc, 'span', {}, format(value, query))));
		}
		return available.length;
	}
	const chart = h(doc, 'div', { className: 'ash-data-line' });
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 100 100');
	svg.setAttribute('preserveAspectRatio', 'none');
	const xAt = (i: number) => categories.length === 1 ? 50 : 100 * i / (categories.length - 1);
	const labeled = (i: number) => categories.length <= 4 || i === 0 || i === categories.length - 1 || i === Math.floor(categories.length / 2);
	for (const [index, label] of categories.entries()) {
		if (!labeled(index)) continue;
		const tick = h(doc, 'span', { className: 'ash-data-tick' }, label || labels.blank);
		tick.title = label;
		tick.style.left = xAt(index) + '%';
		tick.style.width = Math.min(90, 94 / Math.max(1, categories.length > 4 ? 2.5 : categories.length - 1)) + '%';
		chart.append(tick);
	}
	const legend = h(doc, 'div', { className: 'ash-data-legend' });
	const positions = new Map(categories.map((key, index) => [key, index]));
	for (const line of series) {
		const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
		const stroke = color(line.index);
		path.style.stroke = stroke;
		let d = '', last = -2;
		for (const [key, value] of line.values) {
			if (value === undefined) continue;
			const index = positions.get(key)!;
			const x = xAt(index);
			const y = 100 * (1 - ratio(value));
			const gap = index !== last + 1;
			d += (gap ? 'M' : 'L') + x + ' ' + y;
			last = index;
			if (!labeled(index) && !gap && categories.length > 64) continue;
			const dot = h(doc, 'span', { className: 'ash-data-dot' });
			if (labeled(index) && series.length === 1) dot.append(h(doc, 'span', {}, format(value, query)));
			dot.style.left = x + '%';
			dot.style.top = y + '%';
			dot.style.backgroundColor = stroke;
			dot.title = [key || labels.blank, line.name, format(value, query)].filter(Boolean).join(' · ');
			chart.append(dot);
		}
		path.setAttribute('d', d);
		svg.append(path);
		if (line.name) {
			const entry = h(doc, 'span', {}, line.name);
			entry.style.borderColor = stroke;
			legend.append(entry);
		}
	}
	chart.prepend(svg);
	plot.append(chart);
	if (legend.childElementCount) plot.append(legend);
	return available.length;
}

function scaleFor(result: QueryResult) {
	let max = 0, min = 0;
	for (const line of result.series) for (const point of line.points) {
		if (point.value === undefined) continue;
		max = Math.max(max, point.value);
		min = Math.min(min, point.value);
	}
	const scale = Math.max(max, -min) || 1;
	return { min, ratio: (value: number) => (value / scale - min / scale) / ((max / scale - min / scale) || 1) };
}

export function previewDashboard(doc: Document, model: DataModel): HTMLElement {
	const preview = h(doc, 'span', { className: 'ash-data-preview' });
	const metrics = h(doc, 'span', { className: 'ash-data-preview-metrics' });
	for (const item of model.dashboard.widgets.filter(item => item.type === 'metric').slice(0, 3)) {
		const query = model.queryFor(item)!;
		const value = model.result(query).series[0]?.points[0]?.value;
		metrics.append(h(doc, 'span', {}, h(doc, 'span', {}, visualTitle(model, item)), h(doc, 'strong', {}, format(value, query))));
	}
	if (metrics.childElementCount) preview.append(metrics);
	const chart = model.dashboard.widgets.find(item => item.type !== 'metric');
	if (chart) {
		preview.append(h(doc, 'strong', {}, visualTitle(model, chart)));
		renderVisual(preview, model, chart, 0, 5);
	}
	return preview;
}
