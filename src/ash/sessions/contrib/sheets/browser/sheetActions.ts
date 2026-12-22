import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Keybinding, logicalKey, resolveKeybinding } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { ArtifactMenuAction } from '../../artifact/browser/widget/artifactContextMenu.js';
import { ArtifactToolbarMenu } from '../../artifact/browser/widget/artifactToolbar.js';
import type { CellAddress } from '../common/sheetCells.js';

export type TableClipboardAction = 'cut' | 'copy' | 'paste';

export const tableShortcut = (key: string, shiftKey = false) => resolveKeybinding(Keybinding.single(logicalKey(key, { primaryKey: true, shiftKey })));

const cutKey = tableShortcut('x');
const copyKey = tableShortcut('c');
const pasteKey = tableShortcut('v');

export function tableClipboardActions(editable: boolean, run: (operation: TableClipboardAction) => Promise<void>): ArtifactMenuAction[] {
	return [
		{ id: 'sheet.cut', label: localize({ bundle: 'ash.artifacts', key: 'sheetCut' }, 'Cut'), icon: Lxicon.cut, keybinding: cutKey, tooltip: '', enabled: editable, run: () => run('cut') },
		{ id: 'sheet.copy', label: localize({ bundle: 'ash.artifacts', key: 'sheetCopy' }, 'Copy'), icon: Lxicon.copy, keybinding: copyKey, tooltip: '', enabled: true, run: () => run('copy') },
		{ id: 'sheet.paste', label: localize({ bundle: 'ash.artifacts', key: 'sheetPaste' }, 'Paste'), icon: Lxicon.paste, keybinding: pasteKey, tooltip: '', enabled: editable, run: () => run('paste') },
	];
}

export interface TableInsertActions {
	readonly rows: SubmenuAction;
	readonly columns: SubmenuAction;
}

export function tableInsertActions(
	source: { canInsertLine(axis: keyof CellAddress, index: number, active?: CellAddress): boolean; },
	active: () => CellAddress,
	apply: (axis: keyof CellAddress, index: number) => void,
	range?: () => { top: number; left: number; bottom: number; right: number; },
): TableInsertActions {
	// Retained toolbar actions must resolve the current selection at invocation time.
	const insert = (id: string, axis: keyof CellAddress, position: () => number, label: string, icon: Icon): IAction => ({
		id, label, icon, tooltip: '',
		get enabled() { return source.canInsertLine(axis, position(), active()); },
		run: () => {
			const index = position();
			if (source.canInsertLine(axis, index, active())) apply(axis, index);
		},
	});
	return {
		rows: new ArtifactToolbarMenu('sheet.insertRows', localize({ bundle: 'ash.artifacts', key: 'insertRows' }, 'Insert rows'), [
			insert('sheet.insertRowAbove', 'row', () => range?.().top ?? active().row, localize({ bundle: 'ash.artifacts', key: 'insertRowAbove' }, 'Row above'), Lxicon.insertRowAbove),
			insert('sheet.insertRowBelow', 'row', () => (range?.().bottom ?? active().row) + 1, localize({ bundle: 'ash.artifacts', key: 'insertRowBelow' }, 'Row below'), Lxicon.insertRowBelow),
		], Lxicon.splitVertical),
		columns: new ArtifactToolbarMenu('sheet.insertColumns', localize({ bundle: 'ash.artifacts', key: 'insertColumns' }, 'Insert columns'), [
			insert('sheet.insertColumnLeft', 'column', () => range?.().left ?? active().column, localize({ bundle: 'ash.artifacts', key: 'insertColumnLeft' }, 'Column left'), Lxicon.insertColumnLeft),
			insert('sheet.insertColumnRight', 'column', () => (range?.().right ?? active().column) + 1, localize({ bundle: 'ash.artifacts', key: 'insertColumnRight' }, 'Column right'), Lxicon.insertColumnRight),
		], Lxicon.splitHorizontal),
	};
}

export function tableInsertMenu(lines: TableInsertActions, target: 'cell' | 'row' | 'column'): IAction[] {
	if (target !== 'cell') return [...(target === 'row' ? lines.rows : lines.columns).actions];
	return [new SubmenuAction('sheet.insertLines', localize({ bundle: 'ash.artifacts', key: 'insertLines' }, 'Insert rows or columns'),
		Separator.join([...lines.rows.actions], [...lines.columns.actions]), Lxicon.add)];
}
