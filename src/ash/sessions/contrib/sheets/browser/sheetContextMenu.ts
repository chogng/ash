import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { cellName, getColumnName } from '../common/worksheet.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { getNumberMenuItem } from './sheetNumberMenu.js';
import { getSheetMenuItem, SheetValueMenu } from './sheetTextMenu.js';
import { commentKey, tableClipboardActions, tableInsertMenu } from './sheetSelectionActions.js';

export const sheetMenuOptions = { menuClassName: 'ash-sheet-menu', submenuClassName: 'ash-sheet-menu' } as const;

export interface SheetContextActions {
	readonly ask?: IAction;
	readonly editing?: {
		readonly cellType: IAction;
		readonly formatting: readonly IAction[];
		readonly conditional: IAction;
		readonly clearFormatting: IAction;
	};
}

export const addLinkLabel = localize({ bundle: 'ash.artifacts', key: 'sheetAddLink' }, 'Add link');
export const editLinkLabel = localize({ bundle: 'ash.artifacts', key: 'sheetEditLink' }, 'Edit link');

function linkActions(editor: SheetEditorWidget, editable: boolean): IAction[] {
	const url = editor.source.sheet.links?.[cellName(editor.activeCell.get())];
	if (!url) return editable ? [{
		id: 'sheet.addLink', label: addLinkLabel, icon: Lxicon.link, tooltip: '', enabled: true, run: () => editor.editLink(),
	}] : [];
	const open: IAction = {
		id: 'sheet.openLink', label: localize({ bundle: 'ash.artifacts', key: 'sheetOpenLink' }, 'Open link'),
		icon: Lxicon.linkExternal, tooltip: url, enabled: true, run: () => editor.openLink(),
	};
	if (!editable) return [open];
	return [new SubmenuAction('sheet.link', localize({ bundle: 'ash.artifacts', key: 'sheetLink' }, 'Link'), [
		open,
		{ id: 'sheet.editLink', label: editLinkLabel, icon: Lxicon.edit, tooltip: '', enabled: true, run: () => editor.editLink() },
		{ id: 'sheet.removeLink', label: localize({ bundle: 'ash.artifacts', key: 'sheetRemoveLink' }, 'Remove link'), icon: Lxicon.eraser, tooltip: '', enabled: true, run: () => editor.removeLink() },
	], Lxicon.link)];
}

function viewActions(editor: SheetEditorWidget): IAction[] {
	const { source, filterViews } = editor;
	const { column, row } = editor.activeCell.get();
	const sort = (descending: boolean): IAction => ({
		id: descending ? 'sheet.sortDescending' : 'sheet.sortAscending',
		label: descending ? localize({ bundle: 'ash.artifacts', key: 'viewDescending' }, 'Descending')
			: localize({ bundle: 'ash.artifacts', key: 'viewAscending' }, 'Ascending'),
		labelDescription: getColumnName(column), icon: descending ? Lxicon.arrowDown : Lxicon.arrowUp,
		tooltip: '', enabled: column < source.columnCount && source.rows.length > 1, run: () => filterViews.sort(column, descending),
	});
	const actions: IAction[] = [
		new SubmenuAction('sheet.sort', localize({ bundle: 'ash.artifacts', key: 'viewSort' }, 'Sort'), [sort(false), sort(true)], Lxicon.sort),
		{ id: 'sheet.filter', label: localize({ bundle: 'ash.artifacts', key: 'sheetFilter' }, 'Filter'), icon: Lxicon.listFilter, tooltip: '', enabled: true, run: () => filterViews.newView() },
	];
	if (!source.sheet.protected) {
		const { rows = 0, columns = 0 } = source.sheet.frozen ?? {};
		const freeze = (id: string, label: string, r: number, c: number): IAction => ({
			id: 'sheet.freeze.' + id, label, tooltip: '', enabled: (r !== rows || c !== columns) && editor.canFreeze(r, c),
			run: () => editor.freeze(r, c),
		});
		actions.push(new SubmenuAction('sheet.freeze', localize({ bundle: 'ash.artifacts', key: 'sheetFreeze' }, 'Freeze'), Separator.join([
			freeze('freezeFirstRow', localize({ bundle: 'ash.artifacts', key: 'freezeFirstRow' }, 'First row'), 1, columns),
			...row ? [freeze('freezeRows', localize({ bundle: 'ash.artifacts', key: 'freezeRows' }, 'Through row {0}', row + 1), row + 1, columns)] : [],
			freeze('freezeFirstColumn', localize({ bundle: 'ash.artifacts', key: 'freezeFirstColumn' }, 'First column'), rows, 1),
			...column ? [freeze('freezeColumns', localize({ bundle: 'ash.artifacts', key: 'freezeColumns' }, 'Through column {0}', getColumnName(column)), rows, column + 1)] : [],
		], [
			freeze('unfreezeAll', localize({ bundle: 'ash.artifacts', key: 'unfreezeAll' }, 'Unfreeze all'), 0, 0),
		]), Lxicon.pin));
		actions.push({
			id: 'sheet.protectCells', label: editor.selectionProtected
				? localize({ bundle: 'ash.artifacts', key: 'unprotectCells' }, 'Unprotect cells')
				: localize({ bundle: 'ash.artifacts', key: 'protectCells' }, 'Protect cells'),
			icon: Lxicon.lock, tooltip: '', enabled: true, run: () => editor.toggleCellProtection(),
		});
	}
	return actions;
}

export function sheetContextActions(editor: SheetEditorWidget, target: 'cell' | 'row' | 'column'): IAction[] {
	const { lines } = editor;
	const { ask, editing } = editor.toolbar.contextActions;
	const cell = target === 'cell';
	const navigation: IAction[] = [];
	if (cell && editor.canComment) navigation.push({
		id: 'sheet.comment', label: localize({ bundle: 'ash.artifacts', key: 'sheetComment' }, 'Comment'),
		icon: Lxicon.shapeComment, keybinding: commentKey, tooltip: '', enabled: true, run: () => editor.comment(),
	});
	if (ask) navigation.push(ask);
	const clipboard = tableClipboardActions(!!editing, operation => editor.useClipboard(operation));
	const views = cell ? viewActions(editor) : [];
	const history: IAction[] = cell ? [
		new SubmenuAction('sheet.namedRanges', localize({ bundle: 'ash.artifacts', key: 'namedRanges' }, 'Named ranges'), editor.formulaBar.names.actions(), Lxicon.tag),
		{ id: 'sheet.history', label: localize({ bundle: 'ash.artifacts', key: 'sheetViewHistory' }, 'View history'), icon: Lxicon.history, tooltip: '', enabled: true, run: editor.showVersions },
	] : [];
	const links = cell ? linkActions(editor, !!editing) : [];
	if (!editing) return Separator.join(navigation, clipboard, links, views, history);

	const insert = tableInsertMenu(lines, target);
	const format = new SubmenuAction('sheet.cellFormatting',
		localize({ bundle: 'ash.artifacts', key: 'cellFormatting' }, 'Formatting'), editing.formatting, Lxicon.font);
	const clear = new SubmenuAction('sheet.clear', localize({ bundle: 'ash.artifacts', key: 'sheetClear' }, 'Clear'), [
		{ id: 'sheet.clearContents', label: localize({ bundle: 'ash.artifacts', key: 'clearContents' }, 'Clear contents'), icon: Lxicon.clearAll, tooltip: '', enabled: true, run: () => editor.clear() },
		editing.clearFormatting,
	], Lxicon.eraser);
	const remove = cell ? new SubmenuAction('sheet.deleteLines',
		localize({ bundle: 'ash.artifacts', key: 'deleteLines' }, 'Delete rows or columns'),
		[lines.deleteRow, lines.deleteColumn], Lxicon.trash)
		: target === 'row' ? lines.deleteRow : lines.deleteColumn;
	return Separator.join(navigation, clipboard, [...insert, ...links], views, [editing.cellType, format, editing.conditional, ...history], [clear, remove]);
}

export const getSheetContextMenuItem: typeof getSheetMenuItem = (action, view) =>
	action instanceof SubmenuAction && !(action instanceof SheetValueMenu) ? undefined : getNumberMenuItem(action, view) ?? getSheetMenuItem(action, view);
