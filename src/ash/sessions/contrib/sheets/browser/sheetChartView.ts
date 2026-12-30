import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { GlobalPointerMoveMonitor, isPointerRelease } from '../../../../base/browser/globalPointerMoveMonitor.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { chartLabels, chartErrors } from './sheetLabels.js';
import { rangeLabel } from '../common/sheetRanges.js';
import { chartSize, type SheetChart, type ChartData, type ChartError } from '../common/sheetCharts.js';
import { plotChart } from './sheetChartPlot.js';

export type ChartAction = (chart: SheetChart, action: SheetChart | 'edit' | 'remove') => void;

export class SheetChartView extends Disposable {
	readonly element: HTMLElement;
	private readonly body: HTMLElement;
	private readonly header: HTMLElement;
	private readonly handle: HTMLElement;
	private readonly grip: HTMLElement;
	private previous?: ChartData | ChartError;

	constructor(host: HTMLElement, private readonly chart: SheetChart, change: ChartAction, exit: () => void) {
		super();
		const doc = host.ownerDocument;
		const name = chart.title || chartLabels[chart.type];
		const handle = this.handle = h(doc, 'div', {
			className: 'ash-sheet-chart-handle', attributes: {
				tabindex: 0, role: 'group', 'aria-label': name, 'aria-description': localize({ bundle: 'ash.artifacts', key: 'chartMove' }, 'Drag or use the arrow keys to move the chart.'),
			}
		}, h(doc, 'strong', name), h(doc, 'span', rangeLabel(chart.range)));
		const header = this.header = h(doc, 'div', { className: 'ash-sheet-chart-header' }, handle);
		const button = (label: string, icon: Icon, action: 'edit' | 'remove') => {
			this._register(new Button(header, {
				...defaultButtonStyles, label, ariaLabel: label, title: label,
				iconOnly: true, icon, size: 'small', onClick: () => change(chart, action)
			}));
		};
		button(localize({ bundle: 'ash.artifacts', key: 'chartEdit' }, 'Edit chart'), Lxicon.edit, 'edit');
		button(localize({ bundle: 'ash.artifacts', key: 'chartRemove' }, 'Delete chart'), Lxicon.trash, 'remove');
		this.body = h(doc, 'div', { className: 'ash-sheet-chart-plot' });
		const grip = this.grip = h(doc, 'span', {
			className: 'ash-sheet-chart-resize', attributes: {
				tabindex: 0, role: 'group', 'aria-label': localize({ bundle: 'ash.artifacts', key: 'chartResize' }, 'Resize chart'),
			}
		});
		const element = this.element = h(doc, 'section', {
			className: 'ash-sheet-chart',
			attributes: { 'aria-label': name + ' · ' + rangeLabel(chart.range) }
		}, header, this.body, grip);
		host.append(element);
		this._register(toDisposable(() => element.remove()));
		this.place(chart);
		this._register(addDisposableListener(handle, 'dblclick', () => change(chart, 'edit')));
		this._register(addDisposableListener(element, 'keydown', event => {
			if (event.key === 'Escape') exit();
			else if (event.target !== handle && event.target !== grip) return;
			else if (event.key === 'Delete' || event.key === 'Backspace') change(chart, 'remove');
			else if (event.key === 'Enter') change(chart, 'edit');
			else {
				const dx = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
				const dy = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
				if (!dx && !dy) return;
				const step = event.shiftKey ? 1 : 10;
				change(chart, this.adjust(event.target === grip, dx * step, dy * step));
			}
			event.preventDefault();
			event.stopPropagation();
		}));
		const monitor = this._register(new GlobalPointerMoveMonitor());
		for (const target of [handle, grip]) {
			this._register(addDisposableListener(target, 'pointerdown', event => {
				if (event.button !== 0 || monitor.isMonitoring()) return;
				target.focus({ preventScroll: true });
				const adjust = (point: MouseEvent) => this.adjust(target === grip, point.clientX - event.clientX, point.clientY - event.clientY);
				// Preview without saving. A full drag is a single undo step.
				monitor.startMonitoring(target, event.pointerId, event.buttons, move => this.place(adjust(move)), end => {
					const next = isPointerRelease(end) ? adjust(end) : chart;
					if (structuralEquals(next, chart)) this.place(chart);
					else change(chart, next);
				}, event.pointerType);
			}));
		}
	}

	focus(resize = false): void { (resize ? this.grip : this.handle).focus({ preventScroll: true }); }

	private adjust(resize: boolean, dx: number, dy: number): SheetChart {
		const { x, y, width, height } = this.chart;
		return resize ? {
			...this.chart,
			width: Math.min(chartSize.maxWidth, Math.max(chartSize.minWidth, Math.round(width + dx))),
			height: Math.min(chartSize.maxHeight, Math.max(chartSize.minHeight, Math.round(height + dy))),
		} : { ...this.chart, x: Math.max(0, Math.round(x + dx)), y: Math.max(0, Math.round(y + dy)) };
	}

	private place({ x, y, width, height }: SheetChart): void {
		const style = this.element.style;
		style.left = x + 'px';
		style.top = y + 'px';
		style.width = width + 'px';
		style.height = height + 'px';
	}

	render(data: ChartData | ChartError, readOnly: boolean): void {
		this.header.inert = readOnly;
		this.grip.hidden = readOnly;
		// Keep the existing SVG and scroll position when unrelated cells change.
		if (structuralEquals(this.previous, data)) return;
		this.previous = data;
		const { width, height } = this.chart;
		this.body.replaceChildren(typeof data === 'string' ? chartErrors[data] : plotChart(this.body.ownerDocument, data, width - 34, height - 56));
	}
}
