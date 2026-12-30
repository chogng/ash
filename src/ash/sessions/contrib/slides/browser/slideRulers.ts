import { svg } from '../../../../base/browser/dom.js';
import { canvasBounds, type CanvasBounds, type CanvasFrame, type CanvasPoint } from '../../canvasEditor/common/canvasGeometry.js';

export const rulerInset = 24;

/** Both axes use the projected slide origin, even when the visible scale starts partway across the slide. */
export class SlideRulers {
	readonly element: SVGSVGElement;
	private lastLayout = '';

	constructor(owner: Document) {
		this.element = svg(owner, 'svg', { className: 'ash-slide-rulers', attributes: { 'aria-hidden': 'true' } });
	}

	clear(): void {
		if (!this.lastLayout) return;
		this.lastLayout = '';
		this.element.replaceChildren();
	}

	render(frame: CanvasBounds, origin: CanvasPoint, scale: number, area: CanvasBounds, rail: number, selected: readonly CanvasFrame[]): void {
		const bounds = selected.length ? canvasBounds(selected) : undefined;
		const left = Math.max(origin.x, area.x + rail + rulerInset);
		const top = Math.max(origin.y, area.y + rulerInset);
		const right = Math.min(origin.x + frame.width * scale, area.x + area.width);
		const bottom = Math.min(origin.y + frame.height * scale, area.y + area.height);
		const key = [left, top, right, bottom, origin.x, origin.y, scale, bounds && bounds.x - frame.x, bounds && bounds.y - frame.y, bounds?.width, bounds?.height].join(',');
		if (key === this.lastLayout) return;
		this.lastLayout = key;
		this.element.replaceChildren();

		// When zoomed in, keep the ticks legible over the portion of the page behind them.
		const owner = this.element.ownerDocument;
		if (left > origin.x + 0.5) this.element.append(svg(owner, 'rect', { attributes: { width: String(left), height: '100%', fill: 'var(--ash-fade-surface)' } }));
		if (top > origin.y + 0.5) this.element.append(svg(owner, 'rect', { attributes: { height: String(top), width: '100%', fill: 'var(--ash-fade-surface)' } }));

		// Use 1, 2 or 5 times a power of ten, with at least 56 screen pixels between labels.
		const minimum = Math.max(1, 56 / scale);
		const unit = 10 ** Math.floor(Math.log10(minimum));
		const factor = [1, 2, 5, 10].find(n => n * unit >= minimum) ?? 10;
		const step = factor * unit;
		const divisions = step <= 2 ? step : factor === 2 ? 4 : 5;
		const interval = step / divisions;
		for (const axis of ['x', 'y'] as const) {
			const horizontal = axis === 'x';
			const start = horizontal ? left : top;
			const size = (horizontal ? right : bottom) - start;
			if (size <= 0) continue;
			const offset = origin[axis] - start;
			const line = svg(owner, 'svg', {
				attributes: {
					'data-ruler': axis, x: String(horizontal ? left : left - rulerInset), y: String(horizontal ? top - rulerInset : top),
					width: String(horizontal ? size : 20), height: String(horizontal ? 20 : size),
				}
			});
			const marks = bounds ? [bounds[axis] - frame[axis], bounds[axis] - frame[axis] + (horizontal ? bounds.width : bounds.height)] : [];
			const position = (value: number) => offset + value * scale;
			const edges = marks.filter(value => position(value) >= 0 && position(value) <= size);
			const label = (value: number, group: SVGElement) => {
				const pos = position(value);
				const transform = horizontal ? `translate(${pos} 10)` : `translate(10 ${pos}) rotate(-90)`;
				const text = svg(owner, 'text', { attributes: { transform, 'text-anchor': 'middle', fill: 'currentColor' } });
				text.textContent = String(Math.round(value));
				group.append(text);
			};
			let ticks = '';
			for (let i = Math.ceil(-offset / (interval * scale)); position(i * interval) <= size; i++) {
				const value = i * interval;
				const pos = Math.round(position(value)) + 0.5;
				const major = i % divisions === 0;
				const length = major ? 6 : 3;
				ticks += horizontal ? `M${pos} 20v-${length}` : `M20 ${pos}h-${length}`;
				if (major && edges.every(edge => Math.abs(edge - value) * scale > 30)) label(value, line);
			}
			line.append(svg(owner, 'path', { attributes: { d: ticks, stroke: 'currentColor' } }));
			if (marks.length) {
				const group = svg(owner, 'g', { className: 'ash-slide-ruler-selection' });
				const from = Math.max(0, position(marks[0]));
				const length = Math.min(size, position(marks[1])) - from;
				if (length > 0) group.append(svg(owner, 'rect', {
					attributes: {
						x: String(horizontal ? from : 14), y: String(horizontal ? 14 : from), width: String(horizontal ? length : 6),
						height: String(horizontal ? 6 : length), fill: 'currentColor', opacity: '0.25',
					}
				}));
				for (const [i, edge] of edges.entries()) {
					const pos = position(edge);
					const d = horizontal ? `M${pos} 20v-6` : `M20 ${pos}h-6`;
					group.append(svg(owner, 'path', { attributes: { d, stroke: 'currentColor' } }));
					if (!i || (edge - edges[i - 1]) * scale >= 24) label(edge, group);
				}
				line.append(group);
			}
			this.element.append(line);
		}
	}
}
