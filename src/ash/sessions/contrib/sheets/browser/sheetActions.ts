import { getActiveElement } from '../../../../base/browser/dom.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { Action2, type IAction2Options, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ArtifactDraftEditor } from '../../artifact/browser/artifactDraftEditor.js';
import { cellFormatLabels, colorLabels } from './cellFormats.js';
import { dropdownLabel } from './dropdownOptions.js';
import { askAvailable, canDeleteColumn, canDeleteRow, canRedo, canUndo, dynamicFocus, editing, hasDropdown, sheet, sheetGridActive } from './sheetContextKeys.js';
import { SheetEditorWidget } from './sheetEditorWidget.js';
import { formats, tableDeleteCommands, tableInsertCommands } from './sheetSelectionActions.js';

const rowsMenu = new MenuId('sheet.insertRows');
const columnsMenu = new MenuId('sheet.insertColumns');
const formatMenus = [
	['align', localize({ bundle: 'ash.artifacts', key: 'align' }, 'Align'), Lxicon.alignLeft, 'navigation_3', 0],
	['textColor', colorLabels.text, Lxicon.textColor, 'navigation_4', 0],
	['fillColor', colorLabels.fill, Lxicon.fillColor, 'navigation_4', 1],
	['borders', localize({ bundle: 'ash.artifacts', key: 'cellBorders' }, 'Borders'), Lxicon.unmergeCells, 'navigation_4', 2],
	['conditionalFormat', localize({ bundle: 'ash.artifacts', key: 'conditionalFormat' }, 'Conditional formatting'), Lxicon.conditionalFormat, 'navigation_4', 3],
	['chart', localize({ bundle: 'ash.artifacts', key: 'sheetChart' }, 'Chart'), Lxicon.chartColumn, 'navigation_4', 4],
	['numberFormat', localize({ bundle: 'ash.artifacts', key: 'sheetNumberFormat' }, 'Number format'), Lxicon.numberFormat, 'navigation_4', 5],
] as const;
export const formatItems = formatMenus.map(([name, title, icon, group, order]) => ({
	name, submenu: new MenuId('sheet.' + name), title, icon, group, order,
}));

/** Commands from a menu always target its editor, including in a non-active split. */
export function registerSheetAction(desc: IAction2Options, run: (editor: SheetEditorWidget) => unknown): void {
	registerAction2(class extends Action2 {
		constructor() { super(desc); }
		override run(accessor: ServicesAccessor, editor?: unknown) {
			if (editor === undefined) {
				const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement | null;
				const pane = (focused && ArtifactDraftEditor.getFocused(focused)) ?? accessor.get(IEditorService).activeEditorPane;
				if (pane instanceof ArtifactDraftEditor) editor = pane.editorWidget;
			}
			if (editor instanceof SheetEditorWidget && !editor.isDisposed && editor.scope.contextMatchesRules(desc.precondition)) {
				return run(editor);
			}
			return undefined;
		}
	});
}

export function registerSheetActions(): void {
	for (const { submenu, title, icon, group, order } of formatItems) {
		MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, { submenu, title, icon, group, order, when: editing });
	}
	MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, {
		submenu: rowsMenu, title: localize({ bundle: 'ash.artifacts', key: 'insertRows' }, 'Insert rows'), icon: Lxicon.splitVertical, group: 'more_1', order: 0, when: editing,
	});
	MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, {
		submenu: columnsMenu, title: localize({ bundle: 'ash.artifacts', key: 'insertColumns' }, 'Insert columns'), icon: Lxicon.splitHorizontal, group: 'more_1', order: 1, when: editing,
	});
	for (const [axis, id] of [['rows', rowsMenu], ['columns', columnsMenu]] as const) {
		for (const [order, command] of tableInsertCommands[axis].entries()) {
			registerSheetAction({
				...command, menu: { id, group: 'navigation', order },
				precondition: ContextKeyExpr.and(sheetGridActive, ContextKeyExpr.equals('sessions.' + command.id + '.enabled', true)),
			}, editor => editor.lines[axis].actions[order].run());
		}
	}
	const menu = (group: string, order: number, when = editing) => ({ id: Menus.ArtifactFloatingToolbar, group, order, when });
	registerSheetAction({
		id: 'sheet.undo', title: localize({ bundle: 'ash.artifacts', key: 'undoSheet' }, 'Undo'), icon: Lxicon.redo,
		menu: menu('navigation_1', 0, sheet), precondition: ContextKeyExpr.and(sheetGridActive, canUndo.isEqualTo(true)),
		keybinding: { primary: Keybinding.single(logicalKey('z', { primaryKey: true })), when: dynamicFocus.isEqualTo(true), priority: 1000 },
	}, editor => editor.undo());
	registerSheetAction({
		id: 'sheet.redo', title: localize({ bundle: 'ash.artifacts', key: 'redoSheet' }, 'Redo'), icon: Lxicon.redo,
		menu: menu('navigation_1', 1, sheet), precondition: ContextKeyExpr.and(sheetGridActive, canRedo.isEqualTo(true)),
		keybinding: {
			primary: Keybinding.single(logicalKey('z', { primaryKey: true, shiftKey: true })),
			secondary: [Keybinding.single(logicalKey('y', { primaryKey: true }))], when: dynamicFocus.isEqualTo(true), priority: 1000
		},
	}, editor => editor.redo());
	for (const [order, [name, icon, flag]] of formats.entries()) {
		registerSheetAction({
			id: 'sheet.' + name, title: cellFormatLabels.get(flag)!, icon, menu: menu('navigation_2', order),
			precondition: editing, toggled: ContextKeyExpr.equals('sessions.sheet.' + name, true)
		}, editor => editor.format(flag));
	}
	registerSheetAction({
		id: 'sheet.dropdown', title: dropdownLabel, icon: Lxicon.dropdown, menu: menu('navigation_4', 6),
		precondition: editing, toggled: hasDropdown.isEqualTo(true)
	}, editor => editor.openDropdown());
	registerSheetAction({
		id: 'sheet.ask', title: localize({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), icon: Lxicon.chatSession,
		menu: menu('navigation_4', 7, ContextKeyExpr.and(sheet, askAvailable.isEqualTo(true))), precondition: ContextKeyExpr.and(sheetGridActive, askAvailable.isEqualTo(true))
	}, editor => editor.ask());
	registerSheetAction({
		...tableDeleteCommands.row,
		menu: menu('more_2', 0), precondition: ContextKeyExpr.and(sheetGridActive, canDeleteRow.isEqualTo(true)), destructive: true
	}, editor => editor.lines.deleteRow.run());
	registerSheetAction({
		...tableDeleteCommands.column,
		menu: menu('more_2', 1), precondition: ContextKeyExpr.and(sheetGridActive, canDeleteColumn.isEqualTo(true)), destructive: true
	}, editor => editor.lines.deleteColumn.run());
	registerSheetAction({
		id: 'sheet.insertFunction', title: localize({ bundle: 'ash.artifacts', key: 'insertFunction' }, 'Insert function'),
		precondition: editing, f1: true,
	}, editor => editor.formulaBar.insertFunction());
}
