import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Keybinding, logicalKey, resolveKeybinding } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { canDeleteLines, CellFormat, type CellAddress } from '../common/worksheet.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';

export type TableClipboardAction = 'cut' | 'copy' | 'paste';

export const tableShortcut = (key: string, shiftKey = false) => resolveKeybinding(Keybinding.single(logicalKey(key, { primaryKey: true, shiftKey })));

export const commentKey = resolveKeybinding(Keybinding.single(logicalKey('m', { primaryKey: true, altKey: true })));
export const boldKey = tableShortcut('b');
export const italicKey = tableShortcut('i');

export const formats = [
	['bold', Lxicon.bold, CellFormat.Bold, boldKey],
	['italic', Lxicon.italic, CellFormat.Italic, italicKey],
	['underline', Lxicon.underline, CellFormat.Underline, tableShortcut('u')],
] as const;

const cutKey = tableShortcut('x');
const copyKey = tableShortcut('c');
const pasteKey = tableShortcut('v');

export function tableClipboardActions(editable: boolean, run: (operation: TableClipboardAction) => Promise<void>): IAction[] {
	return [
		{ id: 'sheet.cut', label: localize({ bundle: 'ash.artifacts', key: 'sheetCut' }, 'Cut'), icon: Lxicon.cut, keybinding: cutKey, tooltip: '', enabled: editable, run: () => run('cut') },
		{ id: 'sheet.copy', label: localize({ bundle: 'ash.artifacts', key: 'sheetCopy' }, 'Copy'), icon: Lxicon.copyLarge, keybinding: copyKey, tooltip: '', enabled: true, run: () => run('copy') },
		{ id: 'sheet.paste', label: localize({ bundle: 'ash.artifacts', key: 'sheetPaste' }, 'Paste'), icon: Lxicon.paste, keybinding: pasteKey, tooltip: '', enabled: editable, run: () => run('paste') },
	];
}

export interface SheetLineActions {
	readonly rows: SubmenuAction;
	readonly columns: SubmenuAction;
	readonly deleteRow: IAction;
	readonly deleteColumn: IAction;
}

export const tableInsertCommands = {
	rows: [
		{ id: 'sheet.insertRowAbove', title: localize({ bundle: 'ash.artifacts', key: 'insertRowAbove' }, 'Row above'), icon: Lxicon.insertRowAbove },
		{ id: 'sheet.insertRowBelow', title: localize({ bundle: 'ash.artifacts', key: 'insertRowBelow' }, 'Row below'), icon: Lxicon.insertRowBelow },
	],
	columns: [
		{ id: 'sheet.insertColumnLeft', title: localize({ bundle: 'ash.artifacts', key: 'insertColumnLeft' }, 'Column left'), icon: Lxicon.insertColumnLeft },
		{ id: 'sheet.insertColumnRight', title: localize({ bundle: 'ash.artifacts', key: 'insertColumnRight' }, 'Column right'), icon: Lxicon.insertColumnRight },
	],
} as const;

export const tableDeleteCommands = {
	row: { id: 'sheet.deleteRow', title: localize({ bundle: 'ash.artifacts', key: 'deleteRow' }, 'Delete row'), icon: Lxicon.deleteRow },
	column: { id: 'sheet.deleteColumn', title: localize({ bundle: 'ash.artifacts', key: 'deleteColumn' }, 'Delete column'), icon: Lxicon.deleteColumn },
} as const;

export function sheetLineActions(editor: SheetEditorWidget): SheetLineActions {
	const { source, activeCell } = editor;
	// The selection can change without recreating the toolbar.
	type InsertCommand = typeof tableInsertCommands[keyof typeof tableInsertCommands][number];
	const insert = ({ id, title: label, icon }: InsertCommand, axis: keyof CellAddress, position: () => number): IAction => ({
		id, label, icon, tooltip: '',
		get enabled() { return source.canInsertLine(axis, position(), activeCell.get()); },
		run: () => {
			const index = position();
			if (source.canInsertLine(axis, index, activeCell.get())) editor.insertLine(axis, index);
		},
	});
	const remove = (axis: keyof CellAddress): IAction => {
		const { id, title: label, icon } = tableDeleteCommands[axis];
		const enabled = () => {
			const length = axis === 'row' ? source.rows.length : source.columnCount;
			return length > 1 && activeCell.get()[axis] < length && canDeleteLines(source.sheet, axis, activeCell.get()[axis], 1);
		};
		return {
			id, label, icon, tooltip: '', destructive: true,
			get enabled() { return enabled(); },
			run: () => { if (enabled()) editor.deleteLine(axis); },
		};
	};
	return {
		rows: new ToolBarMenu('sheet.insertRows', localize({ bundle: 'ash.artifacts', key: 'insertRows' }, 'Insert rows'), [
			insert(tableInsertCommands.rows[0], 'row', () => editor.range.top),
			insert(tableInsertCommands.rows[1], 'row', () => editor.range.bottom + 1),
		], Lxicon.splitVertical),
		columns: new ToolBarMenu('sheet.insertColumns', localize({ bundle: 'ash.artifacts', key: 'insertColumns' }, 'Insert columns'), [
			insert(tableInsertCommands.columns[0], 'column', () => editor.range.left),
			insert(tableInsertCommands.columns[1], 'column', () => editor.range.right + 1),
		], Lxicon.splitHorizontal),
		deleteRow: remove('row'),
		deleteColumn: remove('column'),
	};
}

export function tableInsertMenu(lines: SheetLineActions, target: 'cell' | 'row' | 'column'): IAction[] {
	if (target !== 'cell') return [...(target === 'row' ? lines.rows : lines.columns).actions];
	return [new SubmenuAction('sheet.insertLines', localize({ bundle: 'ash.artifacts', key: 'insertLines' }, 'Insert rows or columns'),
		Separator.join([...lines.rows.actions], [...lines.columns.actions]), Lxicon.addLarge)];
}
