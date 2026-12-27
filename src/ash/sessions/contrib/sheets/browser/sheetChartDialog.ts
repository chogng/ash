import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { chartLabels } from './chartLabels.js';
import { rangeLabel } from './ruleLabels.js';
import { chartTypes, type ChartType, type SheetChart } from '../common/sheetCharts.js';
import { parseSheetRange } from '../common/worksheet.js';
import type { ChartData, ChartError } from '../common/chartData.js';
import { plotChart } from './sheetChartPlot.js';

export const chartErrors: Record<ChartError, string> = {
	numeric: localize({ bundle: 'ash.artifacts', key: 'chartInvalid' }, 'Select a range with numeric values.'),
	positive: localize({ bundle: 'ash.artifacts', key: 'chartPositive' }, 'Select a column of nonnegative numbers with at least one positive value.'),
	dates: localize({ bundle: 'ash.artifacts', key: 'chartDates' }, 'Select labels, start dates and end dates in three columns. Use YYYY-MM-DD or numbers.'),
	groups: localize({ bundle: 'ash.artifacts', key: 'chartGroups' }, 'Select two columns containing item names and statuses.'),
	large: localize({ bundle: 'ash.artifacts', key: 'chartLarge' }, 'Select a smaller range for this chart.'),
};

export async function editChart(accessor: ServicesAccessor, owner: HTMLElement, chart: SheetChart, creating: boolean,
	read: (chart: SheetChart) => ChartData | ChartError,
): Promise<SheetChart | undefined> {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const container = accessor.get(ILayoutService).getContainer(getWindow(owner));
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const field = (caption: string) => {
		const label = h(doc, 'label', caption);
		const row = h(doc, 'div', { className: 'ash-sheet-format-field' }, label);
		form.append(row);
		return { row, label };
	};
	const input = (label: string, value: string) => {
		const host = field(label);
		const box = store.add(new InputBox(host.row, { inputBoxStyles: defaultInputBoxStyles, presentation: 'field' }));
		host.label.htmlFor = box.inputElement.id = generateUuid();
		box.value = value;
		return box;
	};
	const chartType = localize({ bundle: 'ash.artifacts', key: 'chartType' }, 'Chart type');
	const type = store.add(new SelectBox(field(chartType).row, {
		ariaLabel: chartType, presentation: 'field', selectedValue: chart.type,
		options: chartTypes.map(value => ({ value, label: chartLabels[value] })),
	}, defaultSelectBoxStyles));
	const range = input(localize({ bundle: 'ash.artifacts', key: 'chartRange' }, 'Data range'), rangeLabel(chart.range));
	const title = input(localize({ bundle: 'ash.artifacts', key: 'chartTitle' }, 'Chart title'), chart.title);
	title.inputElement.maxLength = 200;
	const preview = h(doc, 'div', { className: 'ash-sheet-chart-preview' });
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	form.append(preview, error);
	const insert = localize({ bundle: 'ash.artifacts', key: 'chartInsert' }, 'Insert chart');
	const dialog = store.add(new Dialog(container, creating ? insert : localize({ bundle: 'ash.artifacts', key: 'chartEdit' }, 'Edit chart'),
		[creating ? insert : localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'), localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
		}, accessor.get(IHostService))));
	const update = () => {
		const kind = type.value as ChartType;
		title.placeholder = chartLabels[kind];
		const area = parseSheetRange(range.value);
		const next = area && { ...chart, range: area, title: title.value.trim(), type: kind };
		const data = next && read(next);
		error.textContent = !data ? localize({ bundle: 'ash.artifacts', key: 'ruleInvalidRange' }, 'Enter a cell or range such as C2:C10.')
			: typeof data === 'string' ? chartErrors[data] : '';
		preview.hidden = !!error.textContent;
		if (!data || typeof data === 'string') return undefined;
		preview.replaceChildren(plotChart(doc, data, preview.clientWidth || 370, 154));
		return next;
	};
	store.add(type.onDidSelect(update));
	store.add(range.onDidChange(update));
	let result: SheetChart | undefined;
	store.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		result = update();
		if (result) dialog.dispose();
		else range.focus();
	}));
	const shown = dialog.show();
	update();
	(creating ? range : title).focus();
	await shown;
	return result;
}
