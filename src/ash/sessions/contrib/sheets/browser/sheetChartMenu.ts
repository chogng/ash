import { addDisposableListener, svg } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { MenuActionViewItem, SubmenuMenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { chartLabels } from './chartLabels.js';
import { chartTypes, type ChartType } from '../common/sheetCharts.js';
import { chartColor } from './sheetChartPlot.js';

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

class ChartPrompt implements IAction {
	readonly id = 'sheet.chart.ask';
	readonly label = localize({ bundle: 'ash.artifacts', key: 'chartAsk' }, 'Ask Ash for a chart or any visual');
	readonly enabled = true;
	readonly tooltip = '';
	constructor(private readonly ask: (value: string) => void) { }
	run(value: string): void { this.ask(value); }
}

class ChartPromptItem extends ActionViewItem {
	private input!: InputBox;

	constructor(action: ChartPrompt, options: MenuActionViewItemOptions) { super(action, options); }

	override render(container: HTMLElement): void {
		container.classList.add('ash-sheet-chart-prompt');
		const box = this.input = this._register(new InputBox(container, {
			presentation: 'inline', inputBoxStyles: defaultInputBoxStyles, placeholder: this.action.label, ariaLabel: this.action.label,
		}));
		this._register(addDisposableListener(box.inputElement, 'keydown', event => {
			if (!event.isComposing && ['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) return;
			event.stopPropagation();
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				const request = box.value.trim();
				if (request) this.runActionWithContext(this.action, request);
			}
		}));
		// ActionBar attaches the row after render. A native host may focus its menu later.
		queueMicrotask(() => {
			const menu = container.closest<HTMLElement>('[role="menu"]');
			if (this.isDisposed || !menu) return;
			if (menu.matches(':focus')) box.focus();
			else this._register(addDisposableListener(menu, 'focus', () => box.focus(), { once: true }));
		});
	}

	override focus(): void { this.input.focus(); }
	override setTabbable(tabbable: boolean): void { this.input.inputElement.tabIndex = tabbable ? 0 : -1; }
}

export function getChartMenuItem(action: IAction, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	if (action instanceof ChartPrompt) return new ChartPromptItem(action, options);
	if (action instanceof ChartOption) return new ChartOptionItem(action, options);
	if (action instanceof SubmenuAction && action.id === 'sheet.chart.more') return new SubmenuMenuActionViewItem(action, { ...options, expandInline: true });
	return undefined;
}

export function sheetChartMenu(insert: (type?: ChartType) => void, ask?: (value: string) => void): ToolBarMenu {
	const [bar, line, ...more] = chartTypes.map(type => new ChartOption(type, () => insert(type)));
	return new ToolBarMenu('sheet.chart', localize({ bundle: 'ash.artifacts', key: 'sheetChart' }, 'Chart'), [
		...(ask ? [new ChartPrompt(ask)] : []),
		bar, line, new SubmenuAction('sheet.chart.more', localize({ bundle: 'ash.artifacts', key: 'chartMore' }, 'More types'), more, Lxicon.ellipsisLarge),
		new Separator(),
		{ id: 'sheet.chart.quick', label: localize({ bundle: 'ash.artifacts', key: 'chartQuick' }, 'Quick chart'), enabled: true, tooltip: '', icon: Lxicon.chartColumn, run: () => insert() },
	], Lxicon.chartColumn, { indicator: 'automatic' });
}
