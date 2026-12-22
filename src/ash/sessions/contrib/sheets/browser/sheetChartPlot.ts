import { svg } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { chartLabels } from '../../table/browser/chartLabels.js';
import type { ChartData, ChartSeries } from '../common/chartData.js';

const colors = [
	'var(--ash-sheet-series-blue, var(--ash-charts-blue))',
	'var(--ash-sheet-series-orange, var(--ash-charts-orange))',
	'var(--ash-sheet-series-green, var(--ash-charts-green))',
	'var(--ash-charts-purple)', 'var(--ash-charts-red)', 'var(--ash-charts-yellow)',
];
const ink = 'var(--ash-charts-foreground)';
const guide = 'var(--ash-charts-lines)';
const surface = 'var(--ash-sheet-surface, var(--ash-editor-background))';
export const chartColor = (index: number) => colors[index % colors.length];
const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 });
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
const valueLabel = (s: ChartSeries, v: number) => (s.percent ? percent : compact).format(v);
const numbers = (series: ChartSeries) => series.values.filter((v): v is number => v !== undefined);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function fit(label: string, width: number, size: number): string {
	let remaining = width;
	let result = '';
	for (const c of label) {
		remaining -= c.charCodeAt(0) > 255 ? size : size * 0.59;
		if (remaining < 0) return result.slice(0, -1) + '…';
		result += c;
	}
	return result;
}

/** Render in CSS pixels. Dense plots scroll inside the frame rather than shrinking labels. */
export function plotChart(doc: Document, data: ChartData, width: number, height: number): SVGSVGElement {
	const { type, labels, series, rows } = data;
	const count = labels.length;
	const titles = series.map(s => s.name);
	const description = [chartLabels[type], ...titles].join(' · ');
	const root = svg(doc, 'svg', { attributes: { role: 'img', 'aria-label': description, fill: ink, 'font-size': 12 } });
	const mark = (node: SVGElement, title?: string) => {
		if (title) node.append(svg(doc, 'title', title));
		root.append(node);
	};
	const rect = (x: number, y: number, w: number, h: number, fill: string, title?: string, rx = 2, opacity = 1) =>
		mark(svg(doc, 'rect', { attributes: { x, y, width: w, height: h, rx, fill, opacity } }), title);
	const line = (d: string, stroke = guide, thickness = 1, opacity = 1, fill = 'none') =>
		mark(svg(doc, 'path', { attributes: { d, stroke, 'stroke-width': thickness, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity, fill } }));
	const text = (label: string, x: number, y: number, w: number, anchor = 'start', size = 12, fill = ink, weight = 400) => {
		const shortened = fit(label, w, size);
		mark(svg(doc, 'text', { attributes: { x, y, 'text-anchor': anchor, 'dominant-baseline': 'central', 'font-size': size, 'font-weight': weight, fill } }, shortened),
			shortened !== label ? label : undefined);
	};
	const point = (x: number, y: number, fill: string, title: string, radius = 3) =>
		mark(svg(doc, 'circle', { attributes: { cx: x, cy: y, r: radius, fill, stroke: surface, 'stroke-width': 1 } }), title);
	const first = series[0];
	const caption = (i: number, j: number, value: number) => [labels[i], titles[j], (series[j].percent ? percent : format).format(value)].join(' · ');
	const legend = () => {
		const columns = Math.min(series.length, Math.max(1, Math.floor(width / 100)));
		const span = width / columns;
		titles.forEach((label, j) => {
			const x = j % columns * span, y = 10 + 20 * Math.floor(j / columns);
			rect(x, y - 4, 9, 9, chartColor(j));
			text(label, x + 15, y, span - 20);
		});
		return 20 * Math.ceil(series.length / columns) + 10;
	};
	const spark = (s: ChartSeries, j: number, x: number, y: number, w: number, h: number, area = false) => {
		const values = numbers(s);
		const min = Math.min(...values), max = Math.max(...values);
		let path = '';
		let startX = 0, lastX = 0;
		const finish = () => {
			if (!path) return;
			if (area) line(path + 'V' + (y + h) + 'H' + startX + 'Z', 'none', 0, 0.14, chartColor(j));
			line(path, chartColor(j), 2);
			path = '';
		};
		s.values.forEach((v, i) => {
			if (v === undefined) return finish();
			lastX = x + (count > 1 ? i / (count - 1) : 0.5) * w;
			if (!path) startX = lastX;
			const py = y + (max === min ? 0.5 : (max - v) / (max - min)) * h;
			path += (path ? 'L' : 'M') + lastX + ' ' + py;
			if (count === 1 || i === count - 1 || s.values[i - 1] === undefined && s.values[i + 1] === undefined) point(lastX, py, chartColor(j), caption(i, j, v));
		});
		finish();
	};
	switch (type) {
		case 'board': {
			const groups = new Map<string, string[]>();
			rows.forEach(([label, status]) => {
				if (!groups.has(status)) groups.set(status, []);
				groups.get(status)!.push(label);
			});
			width = Math.max(width, groups.size * 116);
			const span = width / groups.size;
			Array.from(groups).forEach(([name, cards], j) => {
				const x = j * span;
				rect(x + 1, 8, 8, 8, chartColor(j), undefined, 4);
				text(name, x + 14, 12, span - 49, 'start', 12, ink, 600);
				text(String(cards.length), x + span - 10, 12, 32, 'end');
				cards.forEach((card, i) => {
					rect(x, 30 + i * 36, span - 7, 31, chartColor(j), undefined, 6, 0.12);
					text(card, x + 8, 45 + i * 36, span - 23);
				});
				height = Math.max(height, 30 + cards.length * 36);
			});
			break;
		}
		case 'kpi': {
			const columns = Math.min(series.length, Math.max(1, Math.floor(width / 135)));
			const span = width / columns;
			const levels = Math.ceil(series.length / columns);
			height = Math.max(height, levels * 110);
			const block = height / levels;
			series.forEach((s, j) => {
				const x = j % columns * span, y = Math.floor(j / columns) * block;
				const values = numbers(s), last = values.at(-1)!;
				rect(x, y, span - 6, block - 6, chartColor(j), undefined, 8, 0.08);
				text(s.name, x + 12, y + 17, span - 30);
				text(valueLabel(s, last), x + 12, y + 43, span - 30, 'start', 23, ink, 600);
				if (values.length > 1) {
					const diff = last - values[values.length - 2];
					text((diff > 0 ? '+' : '') + valueLabel(s, diff), x + 12, y + 65, span - 30, 'start', 12, chartColor(j));
					spark(s, j, x + 12, y + 80, span - 32, block - 96, true);
				}
			});
			break;
		}
		case 'sparklines': {
			height = Math.max(height, series.length * 50);
			const step = height / series.length;
			series.forEach((s, j) => {
				const y = (j + 0.5) * step;
				text(s.name, 0, y, width * 0.25);
				spark(s, j, width * 0.27, y - step * 0.26, width * 0.51, step * 0.52, true);
				text(valueLabel(s, numbers(s).at(-1)!), width - 2, y, width * 0.2, 'end', 13, ink, 600);
			});
			break;
		}
		case 'pie': {
			const slices = numbers(first);
			const total = sum(slices);
			const radius = Math.min(width * 0.21, height * 0.42);
			const cx = width * 0.23, cy = height / 2;
			let angle = -Math.PI / 2;
			let row = 0;
			first.values.forEach((v, i) => {
				if (!v) return;
				const next = angle + 2 * Math.PI * v / total;
				const r = radius * 0.8;
				const title = caption(i, 0, v);
				const node = v === total ? svg(doc, 'circle', { attributes: { cx, cy, r } }) : svg(doc, 'path', {
					attributes: {
						d: 'M' + (cx + r * Math.cos(angle)) + ' ' + (cy + r * Math.sin(angle)) + 'A' + r + ' ' + r + ' 0 ' + (v > total / 2 ? 1 : 0) + ' 1 ' + (cx + r * Math.cos(next)) + ' ' + (cy + r * Math.sin(next)),
					}
				});
				node.setAttribute('fill', 'none');
				node.setAttribute('stroke', chartColor(i));
				node.setAttribute('stroke-width', String(radius * 0.4));
				mark(node, title);
				angle = next;
				const y = Math.max(14, cy - (slices.length - 1) * 12) + row++ * 24;
				rect(width * 0.5, y - 4, 9, 9, chartColor(i), title);
				text(labels[i], width * 0.5 + 15, y, width * 0.5 - 68);
				text(Math.round(v / total * 1000) / 10 + '%', width - 2, y, 52, 'end');
				height = Math.max(height, y + 12);
			});
			text(valueLabel(first, total), cx, cy, radius * 1.15, 'middle', 17, ink, 600);
			break;
		}
		case 'heatmap': {
			width = Math.max(width, 80 + series.length * 56);
			height = Math.max(height, 26 + count * 26);
			const dx = (width - 80) / series.length, dy = (height - 26) / count;
			const all = series.flatMap(numbers), min = Math.min(...all), max = Math.max(...all);
			labels.forEach((label, i) => text(label, 0, 26 + dy * (i + 0.5), 72));
			series.forEach((s, j) => {
				const x = 80 + dx * j;
				text(s.name, x + dx / 2, 10, dx - 4, 'middle');
				s.values.forEach((v, i) => {
					if (v === undefined) return;
					const t = min === max ? 0.5 : (v - min) / (max - min);
					const fill = 'color-mix(in srgb, ' + chartColor(0) + ' ' + (12 + 88 * t) + '%, ' + surface + ')';
					rect(x, 26 + dy * i, dx - 2, dy - 2, fill, caption(i, j, v), 3);
					text(valueLabel(s, v), x + dx / 2, 25 + dy * (i + 0.5), dx - 4, 'middle', 12, 'contrast-color(' + fill + ')');
				});
			});
			break;
		}
		case 'timeline':
		case 'progress':
		case 'funnel': {
			const timeline = type === 'timeline';
			const top = timeline ? 25 : 0;
			const low = timeline ? Math.min(...numbers(first)) : 0;
			const high = Math.max(type === 'progress' && first.percent ? 1 : -Infinity, ...numbers(timeline ? series[1] : first));
			const span = high - low || 1;
			const left = width * 0.27, room = width - left - (timeline ? 4 : 55);
			if (timeline) {
				text(rows[first.values.indexOf(low)][1], left, 10, room / 2);
				text(rows[series[1].values.indexOf(high)][2], width - 2, 10, room / 2, 'end');
			}
			height = Math.max(height, count * 30 + top);
			const step = (height - top) / count;
			first.values.forEach((v, i) => {
				const y = top + (i + 0.5) * step;
				text(labels[i], 0, y, left - 10);
				if (v === undefined) return;
				const w = room * v / span;
				if (timeline) {
					const start = left + (v - low) / span * room;
					const end = left + (series[1].values[i]! - low) / span * room;
					rect(left, y - 1, room, 2, guide, undefined, 1, 0.25);
					rect(start, y - 7, Math.max(3, end - start), 14, chartColor(i), rows[i].slice(0, 3).join(' · '), 4);
				} else {
					if (type === 'progress') {
						rect(left, y - 6, room, 12, chartColor(0), undefined, 6, 0.13);
						rect(left, y - 6, w, 12, chartColor(0), caption(i, 0, v), 6);
					} else {
						rect(left + (room - w) / 2, y - step * 0.43, w, step * 0.86, chartColor(0), caption(i, 0, v), 3, 1 - 0.58 * i / count);
					}
					text(valueLabel(first, v), width - 2, y, 50, 'end');
				}
			});
			break;
		}
		default: {
			const horizontal = type === 'horizontal';
			const waterfall = type === 'waterfall';
			const continuous = type === 'area' || type === 'line';
			const stacked = type === 'stacked' || type === 'normalized';
			const categoryNames = waterfall ? [...labels, localize({ bundle: 'ash.artifacts', key: 'chartTotal' }, 'Total')] : labels;
			const n = categoryNames.length;
			const left = horizontal ? Math.min(width * 0.25, 108) : 49;
			const top = legend();
			const group = stacked || waterfall || continuous ? 1 : series.length;
			width = Math.max(width, left + (horizontal ? 150 : n * (continuous ? 2 : group * 6 + 4)) + 12);
			height = Math.max(height, top + (horizontal ? n * Math.max(28, group * 9 + 6) : 90) + 32);
			const bottom = height - 27, right = width - (horizontal ? 24 : 10);
			const step = (horizontal ? bottom - top : right - left) / n;
			const mid = (i: number) => (horizontal ? top : left) + (i + 0.5) * step;
			const bars: { i: number; j: number; from: number; to: number; v: number; }[] = [];
			let min = 0, max = 0, running = 0;
			for (let i = 0; i < n; i++) {
				let positive = 0, negative = 0;
				const total = type === 'normalized' ? sum(series.map(s => Math.abs(s.values[i] ?? 0))) : 0;
				series.forEach((s, j) => {
					const final = waterfall && i === count;
					const v = final ? running : s.values[i];
					if (v === undefined) return;
					const from = waterfall && !final ? running : stacked ? (v < 0 ? negative : positive) : 0;
					const to = from + (total ? v / total * 100 : v);
					if (waterfall) running = to;
					if (v < 0) negative = to;
					else positive = to;
					min = Math.min(min, to);
					max = Math.max(max, to);
					bars.push({ i, j, from, to, v });
				});
			}
			if (!max && !min) max = 1;
			const axis = (v: number) => {
				const ratio = (v - min) / (max - min);
				return horizontal ? left + (right - left) * ratio : bottom - (bottom - top) * ratio;
			};
			const ticks = horizontal ? Math.min(4, Math.floor((right - left) / 52)) : 4;
			for (let i = 0; i <= ticks; i++) {
				const v = min + (max - min) * i / ticks;
				const p = axis(v);
				const label = type === 'normalized' ? compact.format(v) + '%' : series.every(s => s.percent) ? percent.format(v) : compact.format(v);
				if (horizontal) {
					line('M' + p + ' ' + top + 'V' + bottom, guide, 1, 0.32);
					text(label, p, bottom + 15, 48, 'middle', 11);
				} else {
					line('M' + left + ' ' + p + 'H' + right, guide, 1, 0.32);
					text(label, left - 8, p, left - 9, 'end', 11);
				}
			}
			if (min < 0 && max > 0) line(horizontal ? 'M' + axis(0) + ' ' + top + 'V' + bottom : 'M' + left + ' ' + axis(0) + 'H' + right);
			const skip = Math.max(1, Math.ceil(55 / step));
			categoryNames.forEach((label, i) => {
				if (horizontal) text(label, left - 8, mid(i), left - 10, 'end');
				else if (!(i % skip)) text(label, mid(i), bottom + 15, Math.min(step * skip, 2 * (width - mid(i)), mid(i) * 2) - 4, 'middle', 11);
			});
			if (continuous) {
				series.forEach((s, j) => {
					let path = '', start = 0;
					for (let i = 0; i <= count; i++) {
						const v = s.values[i];
						if (v !== undefined) {
							if (!path) start = i;
							path += (path ? 'L' : 'M') + mid(i) + ' ' + axis(v);
						} else if (path) {
							if (type === 'area') line(path + 'V' + axis(0) + 'H' + mid(start) + 'Z', 'none', 0, 0.22, chartColor(j));
							line(path, chartColor(j), 2.25);
							path = '';
						}
					}
				});
				for (const { i, j, v } of bars) point(mid(i), axis(v), chartColor(j), caption(i, j, v), step > 12 ? 3.5 : 1.5);
			} else {
				const thickness = Math.min(46, step * 0.72 / group);
				for (const { i, j, from, to, v } of bars) {
					const pos = mid(i) - group * thickness / 2 + (stacked ? 0 : j * thickness);
					const a = Math.min(axis(from), axis(to)), size = Math.abs(axis(from) - axis(to));
					const title = waterfall ? categoryNames[i] + ' · ' + valueLabel(first, v) : caption(i, j, v);
					const fill = waterfall && i !== count ? chartColor(v < 0 ? 1 : 2) : chartColor(j);
					if (waterfall && i < count) line('M' + (pos + thickness) + ' ' + axis(to) + 'h' + (step - thickness));
					if (horizontal) rect(a, pos + 1, size, thickness - 2, fill, title);
					else rect(pos + 1, a, thickness - 2, size, fill, title, stacked ? 0 : 2);
				}
			}
		}
	}
	root.setAttribute('width', String(width));
	root.setAttribute('height', String(height));
	return root;
}
