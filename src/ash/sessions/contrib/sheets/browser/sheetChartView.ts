import { ArtifactMenuInput } from '../../artifact/browser/artifactActionViewItems.js';
import { svg, h, addDisposableListener } from '../../../../base/browser/dom.js';
import type { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MenuActionViewItem, SubmenuMenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { chartLabels, chartErrors, invalidRange } from './sheetLabels.js';
import { chartTypes, type ChartType, type SheetChart, type ChartData, type ChartError, chartSize } from '../common/sheetCharts.js';
import { chartColor, plotChart } from './sheetChartPlot.js';
import { DisposableStore, Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { rangeLabel, parseSheetRange } from '../common/sheetCells.js';
import { sheetInput, sheetSelect, showSheetDialog } from './sheetForm.js';
import { GlobalPointerMoveMonitor, isPointerRelease } from '../../../../base/browser/globalPointerMoveMonitor.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import type { Icon } from '../../../../base/common/icon.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';

export class SheetChartView extends Disposable {
	readonly element: HTMLElement;
	private readonly body: HTMLElement;
	private readonly header: HTMLElement;
	private readonly handle: HTMLElement;
	private readonly grip: HTMLElement;
	private previous?: ChartData | ChartError;

	constructor(host: HTMLElement, private readonly chart: SheetChart, editor: SheetEditorWidget) {
		super();
		const doc = host.ownerDocument;
		const name = chart.title || chartLabels[chart.type];
		const handle = this.handle = h(doc, 'div', {
			className: 'ash-sheet-chart-handle', attributes: {
				tabindex: 0, role: 'group', 'aria-label': name, 'aria-description': localize({ bundle: 'ash.artifacts', key: 'chartMove' }, 'Drag or use the arrow keys to move the chart.'),
			}
		}, h(doc, 'strong', name), h(doc, 'span', rangeLabel(chart.range)));
		const header = this.header = h(doc, 'div', { className: 'ash-sheet-chart-header' }, handle);
		const edit = () => { void editor.openChart(chart.type, chart); };
		const remove = () => editor.saveChart(chart);
		const button = (label: string, icon: Icon, onClick: () => void) => {
			this._register(new Button(header, {
				...defaultButtonStyles, label, ariaLabel: label, title: label,
				iconOnly: true, icon, size: 'small', onClick
			}));
		};
		button(localize({ bundle: 'ash.artifacts', key: 'chartEdit' }, 'Edit chart'), Lxicon.edit, edit);
		button(localize({ bundle: 'ash.artifacts', key: 'chartRemove' }, 'Delete chart'), Lxicon.trash, remove);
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
		this._register(addDisposableListener(handle, 'dblclick', edit));
		this._register(addDisposableListener(element, 'keydown', event => {
			if (event.key === 'Escape') editor.grid.focus();
			else if (event.target !== handle && event.target !== grip) return;
			else if (event.key === 'Delete' || event.key === 'Backspace') remove();
			else if (event.key === 'Enter') edit();
			else {
				const dx = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
				const dy = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
				if (!dx && !dy) return;
				const step = event.shiftKey ? 1 : 10;
				editor.saveChart(chart, this.adjust(event.target === grip, dx * step, dy * step));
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
					else editor.saveChart(chart, next);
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

// Miniature chart previews use the same series colors as the sheet.
const previews: Record<ChartType, string[]> = {
	bar: ['M2 17V9h2v8zm5 0V4h2v13zm5 0V7h2v10zm5 0V2h2v15z', 'M4 17v-5h2v5zm5 0V9h2v8zm5 0V5h2v12z'],
	line: ['M2 15l4-6 4 3 4-8 4 3', 'M2 18l4-3 4-7 4 4 4-2'],
	horizontal: ['M2 2h16v3H2zm0 5h12v3H2zm0 5h9v3H2zm0 5h5v2H2z'],
	stacked: ['M2 18v-5h3v5zm6 0v-8h3v8zm6 0v-6h3v6z', 'M2 13V9h3v4zm6-3V6h3v4zm6 2V5h3v7z', 'M2 9V6h3v3zm6-3V3h3v3zm6-1V2h3v3z'],
	normalized: ['M2 18v-8h3v8zm6 0v-5h3v5zm6 0V8h3v10z', 'M2 10V6h3v4zm6 3V7h3v6zm6-5V4h3v4z', 'M2 6V2h3v4zm6 1V2h3v5zm6-3V2h3v2z'],
	area: ['M2 13l4-5 4 1 4-6 4 2v13H2z', 'M2 16l4-4 4 1 4-4 4-1v10H2z'],
	pie: ['M10 3a7 7 0 0 1 0 14', 'M10 17a7 7 0 0 1-7-7', 'M3 10a7 7 0 0 1 7-7'],
	timeline: ['M5 9h9v3H5z', 'M11 14h7v3h-7z', 'M2 4h7v3H2z'],
	board: ['M2 3h4v4H2zm0 5h4v4H2zm0 5h4v4H2z', 'M8 3h4v4H8z', 'M14 3h4v4h-4zm0 5h4v4h-4z'],
	kpi: ['M2 4h7v12H2zm9 0h7v12h-7z', 'M12 9h5l-2.5 4z', 'M3 12l2.5-4L8 12z'],
	funnel: ['M2 3h16v4H2zm3 5.5h10v4H5zm3 5.5h4v4H8z'],
	progress: ['M2 3h16v3H2zm0 5.5h16v3H2zM2 14h16v3H2z', 'M2 3h13v3H2zm0 5.5h6v3H2zM2 14h10v3H2z'],
	waterfall: ['M2 18v-7h3v7zm13 0V7h3v11z', 'M10.5 3h3v4h-3z', 'M6.25 3h3v8h-3z'],
	heatmap: ['M2 2h7.5v7.5H2z', 'M10.5 2H18v7.5h-7.5zM2 10.5h7.5V18H2z', 'M10.5 10.5H18V18h-7.5z'],
	sparklines: ['M2 8l5-4 5 2 6-4', 'M2 12l5 3 5-2 6 4'],
};

class ChartOption implements IAction {
	readonly enabled = true;
	readonly tooltip = '';
	readonly id: string;
	readonly label: string;
	constructor(readonly type: ChartType, readonly run: () => void) {
		this.id = 'sheet.chart.' + type;
		this.label = chartLabels[type];
	}
}

class ChartOptionItem extends MenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		if (!(this.action instanceof ChartOption) || !this.iconSlot) return;
		const { type } = this.action;
		const doc = container.ownerDocument;
		const preview = svg(doc, 'svg', { attributes: { viewBox: '0 0 20 20', width: 20, height: 20, 'aria-hidden': 'true' } });
		const stroke = type === 'pie' ? 3 : type === 'line' || type === 'sparklines' ? 1.6 : 0;
		previews[type].forEach((d, i) => {
			const shade = type === 'heatmap' || type === 'progress';
			const color = chartColor(shade ? 0 : i);
			preview.append(svg(doc, 'path', {
				attributes: {
					d, fill: stroke ? 'none' : color, stroke: stroke ? color : 'none', 'stroke-width': stroke,
					'stroke-linecap': type === 'pie' ? 'butt' : 'round', 'stroke-linejoin': 'round',
					opacity: type === 'heatmap' ? [0.22, 0.5, 1][i] : !i && (type === 'progress' || type === 'kpi') ? 0.22 : 1,
				}
			}));
		});
		this.iconSlot.append(preview);
	}
}

export function getChartMenuItem(action: IAction, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	if (action instanceof ChartOption) return new ChartOptionItem(action, options);
	if (action instanceof SubmenuAction && action.id === 'sheet.chart.more') return new SubmenuMenuActionViewItem(action, { ...options, expandInline: true });
	return undefined;
}

export function sheetChartMenu(insert: (type?: ChartType) => void, ask?: (value: string) => void): ToolBarMenu {
	const [bar, line, ...more] = chartTypes.map(type => new ChartOption(type, () => insert(type)));
	return new ToolBarMenu('sheet.chart', localize({ bundle: 'ash.artifacts', key: 'sheetChart' }, 'Chart'), [
		...(ask ? [new ArtifactMenuInput('sheet.chart.ask', localize({ bundle: 'ash.artifacts', key: 'chartAsk' }, 'Ask Ash for a chart or any visual'), undefined, ask)] : []),
		bar, line, new SubmenuAction('sheet.chart.more', localize({ bundle: 'ash.artifacts', key: 'chartMore' }, 'More types'), more, Lxicon.ellipsisLarge),
		new Separator(),
		{ id: 'sheet.chart.quick', label: localize({ bundle: 'ash.artifacts', key: 'chartQuick' }, 'Quick chart'), enabled: true, tooltip: '', icon: Lxicon.chartColumn, run: () => insert() },
	], Lxicon.chartColumn, { indicator: 'automatic' });
}

export async function editChart(accessor: ServicesAccessor, owner: HTMLElement, chart: SheetChart, creating: boolean,
	read: (chart: SheetChart) => ChartData | ChartError,
): Promise<SheetChart | undefined> {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const type = sheetSelect(store, form, localize({ bundle: 'ash.artifacts', key: 'chartType' }, 'Chart type'),
		chartTypes.map(value => ({ value, label: chartLabels[value] })), chart.type);
	const range = sheetInput(store, form, localize({ bundle: 'ash.artifacts', key: 'chartRange' }, 'Data range'), rangeLabel(chart.range)).box;
	const title = sheetInput(store, form, localize({ bundle: 'ash.artifacts', key: 'chartTitle' }, 'Chart title'), chart.title).box;
	title.inputElement.maxLength = 200;
	const preview = h(doc, 'div', { className: 'ash-sheet-chart-preview' });
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	form.append(preview, error);
	const insert = localize({ bundle: 'ash.artifacts', key: 'chartInsert' }, 'Insert chart');
	const update = () => {
		const kind = type.value as ChartType;
		title.placeholder = chartLabels[kind];
		const area = parseSheetRange(range.value);
		const next = area && { ...chart, range: area, title: title.value.trim(), type: kind };
		const data = next && read(next);
		error.textContent = !data ? invalidRange
			: typeof data === 'string' ? chartErrors[data] : '';
		preview.hidden = !!error.textContent;
		if (!data || typeof data === 'string') return undefined;
		preview.replaceChildren(plotChart(doc, data, preview.clientWidth || 370, 154));
		return next;
	};
	store.add(type.onDidSelect(update));
	store.add(range.onDidChange(update));
	return await showSheetDialog(accessor, form, {
		title: creating ? insert : localize({ bundle: 'ash.artifacts', key: 'chartEdit' }, 'Edit chart'),
		apply: creating ? insert : undefined,
		onShow: () => {
			update();
			(creating ? range : title).focus();
		},
		read: () => {
			const result = update();
			if (!result) range.focus();
			return result;
		},
	});
}
