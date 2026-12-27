import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { registerSheetAction } from './sheetActions.js';
import { filterViewActive, sheet, sheetGridActive } from './sheetContextKeys.js';
import { filterViewsCommand, sheetNavigationToolbar } from './sheetToolbar.js';

export function registerSheetViewActions(): void {
	registerSheetAction({
		id: filterViewsCommand, title: localize({ bundle: 'ash.artifacts', key: 'filterViews' }, 'Filter views'), icon: Lxicon.layers,
		precondition: sheet, toggled: filterViewActive.isEqualTo(true),
		menu: { id: sheetNavigationToolbar, group: 'navigation', when: sheet },
	}, editor => editor.filterViews.showMenu());
	registerSheetAction({
		id: 'sheet.goToCell', title: localize({ bundle: 'ash.artifacts', key: 'address' }, 'Go to cell'),
		precondition: sheetGridActive, f1: true,
	}, editor => editor.formulaBar.focusAddress());
	registerSheetAction({
		id: 'sheet.focusFormulaBar', title: localize({ bundle: 'ash.artifacts', key: 'focusFormulaBar' }, 'Focus formula bar'),
		precondition: sheetGridActive, f1: true,
	}, editor => editor.formulaBar.input.focus());
	registerSheetAction({
		id: 'sheet.manageNames', title: localize({ bundle: 'ash.artifacts', key: 'manageNames' }, 'Manage named ranges'),
		precondition: sheetGridActive, f1: true,
	}, editor => editor.formulaBar.manageNames());
}
