import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { getSheetMenuItem, SheetValueMenu } from './sheetTextMenu.js';
import { tableClipboardActions, tableInsertMenu, type TableClipboardAction, type TableInsertActions } from './sheetActions.js';

export interface SheetLineActions extends TableInsertActions {
	readonly deleteRow: IAction;
	readonly deleteColumn: IAction;
}

export interface SheetContextActions {
	readonly ask?: IAction;
	readonly editing?: {
		readonly formatting: readonly IAction[];
		readonly conditional: IAction;
		readonly clearFormatting: IAction;
	};
}

interface SheetMenuOptions {
	readonly target: 'cell' | 'row' | 'column';
	readonly lines: SheetLineActions;
	readonly actions: SheetContextActions;
	clipboard(operation: TableClipboardAction): Promise<void>;
	clear(): void;
}

export function sheetContextActions(options: SheetMenuOptions): IAction[] {
	const { target, lines, actions } = options;
	const { editing } = actions;
	const ask = actions.ask ? [actions.ask] : [];
	const clipboard = tableClipboardActions(!!editing, options.clipboard);
	if (!editing) return Separator.join(ask, clipboard);

	const insert = tableInsertMenu(lines, target);
	const format = new SubmenuAction('sheet.cellFormatting',
		localize({ bundle: 'ash.artifacts', key: 'cellFormatting' }, 'Cell formatting'), editing.formatting, Lxicon.font);
	const clear = new SubmenuAction('sheet.clear', localize({ bundle: 'ash.artifacts', key: 'sheetClear' }, 'Clear'), [
		{ id: 'sheet.clearContents', label: localize({ bundle: 'ash.artifacts', key: 'clearContents' }, 'Clear contents'), icon: Lxicon.clearAll, tooltip: '', enabled: true, run: options.clear },
		editing.clearFormatting,
	], Lxicon.eraser);
	const remove = target === 'cell' ? new SubmenuAction('sheet.deleteLines',
		localize({ bundle: 'ash.artifacts', key: 'deleteLines' }, 'Delete rows or columns'),
		[lines.deleteRow, lines.deleteColumn], Lxicon.trash)
		: target === 'row' ? lines.deleteRow : lines.deleteColumn;
	return Separator.join(ask, clipboard, insert, [format, editing.conditional], [clear, remove]);
}

export const getSheetContextMenuItem: typeof getSheetMenuItem = (action, view) =>
	action instanceof SubmenuAction && !(action instanceof SheetValueMenu) ? undefined : getSheetMenuItem(action, view);
