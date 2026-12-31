import { artifactChatInputCommand } from '../../artifact/browser/artifactChatInput.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { CellFormat } from '../common/sheetFormats.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { showDropdown } from './sheetDropdownActions.js';
import type { RegisterDraftAction } from '../../artifact/browser/artifactDraftEditor.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { MenuId, MenusRegistry, type SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { registerArtifactAskActions, registerArtifactClipboardActions, registerArtifactCommentActions } from '../../artifact/browser/artifactContextActions.js';
import { registerTextMarks } from '../../artifact/browser/artifactTextActions.js';
import { colorLabels, sheetMarkFlags, dropdownLabel } from './sheetLabels.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { artifactEmailLinkProvider, ArtifactLinkTargetRegistry, type ArtifactLinkTarget } from '../../artifact/common/artifactLinkTargets.js';
import { fitsSheet, isMultiCell, rangeLabel, type SheetRange } from '../common/sheetCells.js';
import { lookupSheetAddress, resolveSheetLocation, sheetHref, sheetLocationLabel, type SheetLocation } from '../common/sheetLinks.js';
import { registerDraftLinkActions } from '../../artifact/browser/artifactLinkCommands.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { getColumnName } from '../../../common/delimitedText.js';

export const printPreviewActive = new RawContextKey<boolean>('sessions.sheet.printPreviewActive', false);
const sheet = ContextKeyExpr.and(ArtifactKindContext.isEqualTo('sheet'), ContextKeyExpr.not(printPreviewActive.key))!;
export const editable = new RawContextKey<boolean>('sessions.sheet.editable', false);
export const askAvailable = new RawContextKey<boolean>('sessions.sheet.canAsk', false);
export const historyFocus = new RawContextKey<boolean>('sessions.sheet.historyFocus', false);
export const formattingFocus = new RawContextKey<boolean>('sessions.sheet.formattingFocus', false);
const canDeleteRow = new RawContextKey<boolean>('sessions.sheet.canDeleteRow', false);
const canDeleteColumn = new RawContextKey<boolean>('sessions.sheet.canDeleteColumn', false);
export const hasDropdown = new RawContextKey<boolean>('sessions.sheet.hasDropdown', false);
export const filterViewActive = new RawContextKey<boolean>('sessions.sheet.filterViewActive', false);
const sheetGridActive = ContextKeyExpr.and(sheet, ContextKeyExpr.not(filterViewActive.key));
const editing = ContextKeyExpr.and(sheetGridActive, editable.isEqualTo(true))!;

export const sheetLinkProperties = new MenuId('sheet.linkProperties');
export const sheetCellLinked = new RawContextKey<boolean>('sessions.sheet.linked', false);
export const sheetSingleCell = new RawContextKey<boolean>('sessions.sheet.singleCell', false);
export const sheetLinkFocus = new RawContextKey<boolean>('sessions.sheet.linkFocus', false);

const registry = new ArtifactLinkTargetRegistry<SheetEditorWidget>();

function destination(editor: SheetEditorWidget, location: SheetLocation): ArtifactLinkTarget {
	const { sheet, range, named } = location;
	const href = sheetHref(location);
	return {
		href, label: named?.name ?? sheetLocationLabel(location),
		description: named && sheet.name + '!' + rangeLabel(named.range),
		aliases: named && [sheetLocationLabel(location)],
		icon: named ? Lxicon.tag : range ? Lxicon.highlightCells : Lxicon.sheets,
		open: () => editor.revealLocation(href),
	};
}

function addressTarget(editor: SheetEditorWidget, value: string, multiple: boolean): ArtifactLinkTarget | undefined {
	const { sheets, sheet } = editor.source;
	const target = value.startsWith('#') ? resolveSheetLocation(sheets, value) : lookupSheetAddress(sheets, sheet, value);
	if (!target?.range || target.named) return;
	if (multiple !== isMultiCell(target.range) || !fitsSheet(target.sheet, target.range.bottom, target.range.right)) return;
	return destination(editor, target);
}

registry.register(artifactEmailLinkProvider);
for (const [id, label, multiple] of [
	['sheet.cells', localize('sessions.artifacts.links.cell', 'Cell'), false],
	['sheet.ranges', localize('sessions.artifacts.links.range', 'Range'), true],
] as const) {
	registry.register({
		id, label, order: 10,
		resolve: (editor, href) => addressTarget(editor, href, multiple),
		search: (editor, query) => {
			const match = addressTarget(editor, query, multiple);
			return match ? [match] : [];
		},
	});
}
registry.register({
	id: 'sheet.worksheets', order: 20, label: localize({ bundle: 'ash.artifacts', key: 'worksheets' }, 'Worksheets'),
	provide: editor => editor.source.sheets.filter(sheet => !sheet.hidden).map(sheet => destination(editor, { sheet })),
});
registry.register({
	id: 'sheet.namedRanges', order: 30, label: localize({ bundle: 'ash.artifacts', key: 'namedRanges' }, 'Named ranges'),
	search: (editor, query) => {
		const { source } = editor;
		const match = lookupSheetAddress(source.sheets, source.sheet, query);
		if (!match?.named || !fitsSheet(match.sheet, match.named.range.bottom, match.named.range.right)) return [];
		return [destination(editor, match)];
	},
	provide: editor => editor.source.sheets.flatMap(sheet => sheet.hidden ? [] : (sheet.namedRanges ?? [])
		.filter(named => fitsSheet(sheet, named.range.bottom, named.range.right))
		.map(named => destination(editor, { sheet, named, range: named.range }))),
});

const grid = Menus.SheetGridContext;
const target = new RawContextKey<string>('sessions.sheet.menuTarget', '');
const canComment = new RawContextKey<boolean>('sessions.sheet.canComment', false);
const protectedSheet = new RawContextKey<boolean>('sessions.sheet.protected', false);
const cell = ContextKeyExpr.and(sheetGridActive, target.isEqualTo('cell'))!;
const insert = new MenuId('sheet.insertLines');
const remove = new MenuId('sheet.deleteLines');
const names = new MenuId('sheet.namedRanges');
const sort = new MenuId('sheet.sort');
const freeze = new MenuId('sheet.freeze');
const cellType = new MenuId('sheet.cellType');
const conditional = new MenuId('sheet.contextConditionalFormat');
const sheetClearMenu = new MenuId('sheet.clear');

export function setSheetMenuTarget(editor: SheetEditorWidget, kind: 'cell' | 'row' | 'column'): void {
	const { scope, source } = editor;
	scope.bufferChangeEvents(() => {
		scope.setContext(target.key, kind);
		scope.setContext(canComment.key, editor.canComment);
		scope.setContext(protectedSheet.key, !!source.sheet.protected);
	});
}

function sheetLinePlacements(axis: 'row' | 'column', order: number, deleting = false) {
	return [
		{ id: deleting ? remove : insert, group: axis === 'row' ? 'navigation' : '2_organize', order, when: editing },
		{ id: grid, group: deleting ? '4_manage' : '2_organize', order: deleting ? 10 : order, when: ContextKeyExpr.and(editing, target.isEqualTo(axis)) },
	];
}

function registerSheetContextActions(register: RegisterDraftAction<SheetEditorWidget>): void {
	const comment = {
		id: 'sheet.comment', title: localize({ bundle: 'ash.artifacts', key: 'sheetComment' }, 'Comment'), icon: Lxicon.shapeComment,
		precondition: sheetGridActive,
	};
	registerArtifactCommentActions({ menu: grid, when: ContextKeyExpr.and(cell, canComment.isEqualTo(true))! }, comment);
	register(comment, editor => editor.comment());
	registerArtifactClipboardActions({ menu: grid, when: sheetGridActive! }, {
		cut: { id: 'sheet.cut', precondition: editing },
		copy: { id: 'sheet.copy', precondition: sheetGridActive },
		paste: { id: 'sheet.paste', precondition: editing },
	}, (desc, operation) => register(desc, editor => editor.useClipboard(operation)));

	const available = ContextKeyExpr.and(sheetGridActive, sheetSingleCell.isEqualTo(true))!;
	const writable = ContextKeyExpr.and(available, editable.isEqualTo(true))!;
	registerDraftLinkActions(register, editor => registry.getTargets(editor, localize('sessions.artifacts.links.searchCells', 'Paste a link or enter a sheet, cell, range or name')), {
		prefix: 'sheet', context: Menus.SheetGridContext, properties: sheetLinkProperties, contextWhen: cell,
		available: sheetGridActive!, shortcutWhen: sheetLinkFocus.isEqualTo(true),
		link: {
			available, editable: writable, linked: sheetCellLinked,
			toolbarPlacement: { group: 'navigation_4', order: 7 },
			addTitle: localize({ bundle: 'ash.artifacts', key: 'sheetAddLink' }, 'Add link'),
		},
	});

	const unlocked = ContextKeyExpr.and(cell, protectedSheet.isEqualTo(false));
	MenusRegistry.appendMenuItems([
		{ submenu: cellType, title: localize({ bundle: 'ash.artifacts', key: 'sheetCellType' }, 'Cell type'), icon: Lxicon.dropdown, group: '1_state', order: 1, when: editing },
		{ submenu: Menus.SheetTextFormatting, title: localize({ bundle: 'ash.artifacts', key: 'cellFormatting' }, 'Formatting'), icon: Lxicon.font, group: '1_state', order: 2, when: editing },
		{ submenu: conditional, title: localize({ bundle: 'ash.artifacts', key: 'conditionalFormat' }, 'Conditional formatting'), icon: Lxicon.conditionalFormat, group: '1_state', order: 3, when: editing },
		{ submenu: insert, title: localize({ bundle: 'ash.artifacts', key: 'insertLines' }, 'Insert rows or columns'), icon: Lxicon.addLarge, group: '2_organize', order: 0, when: ContextKeyExpr.and(cell, editing) },
		{ submenu: sort, title: localize({ bundle: 'ash.artifacts', key: 'viewSort' }, 'Sort'), icon: Lxicon.sort, group: '2_organize', order: 1, when: cell },
		{ submenu: freeze, title: localize({ bundle: 'ash.artifacts', key: 'sheetFreeze' }, 'Freeze'), icon: Lxicon.pin, group: '2_organize', order: 3, when: unlocked },
		{ submenu: names, title: localize({ bundle: 'ash.artifacts', key: 'namedRanges' }, 'Named ranges'), icon: Lxicon.tag, group: '2_organize', order: 4, when: cell },
		{ submenu: sheetClearMenu, title: localize({ bundle: 'ash.artifacts', key: 'sheetClear' }, 'Clear'), icon: Lxicon.eraser, group: '4_manage', order: 2, when: editing },
		{ submenu: remove, title: localize({ bundle: 'ash.artifacts', key: 'deleteLines' }, 'Delete rows or columns'), icon: Lxicon.trash, group: '4_manage', order: 3, when: ContextKeyExpr.and(cell, editing) },
	].map(item => ({ id: grid, item })));
	register({
		id: 'sheet.filter', title: localize({ bundle: 'ash.artifacts', key: 'sheetFilter' }, 'Filter'), icon: Lxicon.listFilter,
		precondition: sheetGridActive, menu: { id: grid, group: '2_organize', order: 2, when: cell },
	}, editor => editor.filterViews.newView());
	register({
		id: 'sheet.history', title: localize({ bundle: 'ash.artifacts', key: 'sheetViewHistory' }, 'View history'), icon: Lxicon.history,
		precondition: sheetGridActive, menu: { id: grid, group: '4_manage', order: 0, when: cell },
	}, editor => editor.showVersions());
	const protect = { id: 'sheet.protectCells', title: localize({ bundle: 'ash.artifacts', key: 'protectCells' }, 'Protect cells'), icon: Lxicon.lock, precondition: unlocked };
	register(protect, editor => editor.toggleCellProtection());
	for (const enabled of [true, false]) {
		MenusRegistry.appendMenuItem(grid, {
			command: enabled ? protect : { ...protect, title: localize({ bundle: 'ash.artifacts', key: 'unprotectCells' }, 'Unprotect cells') },
			group: '4_manage', order: 1, when: ContextKeyExpr.and(unlocked, editable.isEqualTo(enabled)),
		});
	}
	register({
		id: 'sheet.clearContents', title: localize({ bundle: 'ash.artifacts', key: 'clearContents' }, 'Clear contents'), icon: Lxicon.clearAll,
		precondition: editing, menu: { id: sheetClearMenu, group: 'navigation', order: 0 },
	}, editor => editor.clear());
}

export function resolveSheetSubmenu(editor: SheetEditorWidget, item: SubmenuItemAction): IAction | undefined {
	const { submenu } = item.item;
	const controls = editor.toolbar.contextControls;
	if (submenu === cellType) return controls?.cellType;
	if (submenu === conditional) return controls?.conditional;
	if (submenu === Menus.SheetTextFormatting && controls) {
		return new SubmenuAction('sheet.cellFormatting', item.label, Separator.join([...item.actions], controls.formatting), item.icon);
	}
	if (submenu === names) return new SubmenuAction(names.id, item.label, editor.formulaBar.names.actions(), item.icon);
	if (submenu === sort) return sortMenu(editor);
	if (submenu === freeze) return freezeMenu(editor);
	return undefined;
}

function sortMenu(editor: SheetEditorWidget): IAction {
	const { source, filterViews } = editor;
	const { column } = editor.activeCell.get();
	const sort = (descending: boolean): IAction => ({
		id: descending ? 'sheet.sortDescending' : 'sheet.sortAscending',
		label: descending ? localize({ bundle: 'ash.artifacts', key: 'viewDescending' }, 'Descending')
			: localize({ bundle: 'ash.artifacts', key: 'viewAscending' }, 'Ascending'),
		labelDescription: getColumnName(column), icon: descending ? Lxicon.arrowDown : Lxicon.arrowUp,
		tooltip: '', enabled: column < source.columnCount && source.rows.length > 1, run: () => filterViews.sort(column, descending),
	});
	return new SubmenuAction('sheet.sort', localize({ bundle: 'ash.artifacts', key: 'viewSort' }, 'Sort'), [sort(false), sort(true)], Lxicon.sort);
}

function freezeMenu(editor: SheetEditorWidget): IAction {
	const { source } = editor;
	const { row, column } = editor.activeCell.get();
	const { rows = 0, columns = 0 } = source.sheet.frozen ?? {};
	const freeze = (id: string, label: string, r: number, c: number): IAction => ({
		id: 'sheet.freeze.' + id, label, tooltip: '', enabled: (r !== rows || c !== columns) && editor.canFreeze(r, c),
		run: () => editor.freeze(r, c),
	});
	return new SubmenuAction('sheet.freeze', localize({ bundle: 'ash.artifacts', key: 'sheetFreeze' }, 'Freeze'), Separator.join([
		freeze('freezeFirstRow', localize({ bundle: 'ash.artifacts', key: 'freezeFirstRow' }, 'First row'), 1, columns),
		...row ? [freeze('freezeRows', localize({ bundle: 'ash.artifacts', key: 'freezeRows' }, 'Through row {0}', row + 1), row + 1, columns)] : [],
		freeze('freezeFirstColumn', localize({ bundle: 'ash.artifacts', key: 'freezeFirstColumn' }, 'First column'), rows, 1),
		...column ? [freeze('freezeColumns', localize({ bundle: 'ash.artifacts', key: 'freezeColumns' }, 'Through column {0}', getColumnName(column)), rows, column + 1)] : [],
	], [
		freeze('unfreezeAll', localize({ bundle: 'ash.artifacts', key: 'unfreezeAll' }, 'Unfreeze all'), 0, 0),
	]), Lxicon.pin);
}

const insertCommands = ([
	{ axis: 'row', edge: 'top', id: 'sheet.insertRowAbove', title: localize({ bundle: 'ash.artifacts', key: 'insertRowAbove' }, 'Row above'), icon: Lxicon.insertRowAbove },
	{ axis: 'row', edge: 'bottom', id: 'sheet.insertRowBelow', title: localize({ bundle: 'ash.artifacts', key: 'insertRowBelow' }, 'Row below'), icon: Lxicon.insertRowBelow },
	{ axis: 'column', edge: 'left', id: 'sheet.insertColumnLeft', title: localize({ bundle: 'ash.artifacts', key: 'insertColumnLeft' }, 'Column left'), icon: Lxicon.insertColumnLeft },
	{ axis: 'column', edge: 'right', id: 'sheet.insertColumnRight', title: localize({ bundle: 'ash.artifacts', key: 'insertColumnRight' }, 'Column right'), icon: Lxicon.insertColumnRight },
] as const).map(({ axis, edge, ...command }) => {
	const order = edge === 'bottom' || edge === 'right' ? 1 : 0;
	return {
		axis, order, command, index: (range: SheetRange) => range[edge] + order,
		enabled: new RawContextKey<boolean>('sessions.' + command.id + '.enabled', false),
	};
});

const deleteCommands = [
	{ axis: 'row', enabled: canDeleteRow, id: 'sheet.deleteRow', title: localize({ bundle: 'ash.artifacts', key: 'deleteRow' }, 'Delete row'), icon: Lxicon.deleteRow },
	{ axis: 'column', enabled: canDeleteColumn, id: 'sheet.deleteColumn', title: localize({ bundle: 'ash.artifacts', key: 'deleteColumn' }, 'Delete column'), icon: Lxicon.deleteColumn },
] as const;

export function updateLineContext(editor: SheetEditorWidget, range: SheetRange): void {
	const { scope, source } = editor;
	const active = editor.activeCell.get();
	for (const { axis, index, enabled } of insertCommands) {
		scope.setContext(enabled.key, source.canInsertLine(axis, index(range), active));
	}
	for (const { axis, enabled } of deleteCommands) {
		scope.setContext(enabled.key, source.canDeleteLine(axis, active[axis]));
	}
}

export const sheetNavigationToolbar = new MenuId('sheet.navigation');
export const filterViewsCommand = 'sheet.filterViews';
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

export function registerSheetActions(register: RegisterDraftAction<SheetEditorWidget>): void {
	registerSheetContextActions(register);
	for (const { submenu, title, icon, group, order } of formatItems) {
		MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, { submenu, title, icon, group, order, when: editing });
	}
	MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, {
		submenu: rowsMenu, title: localize({ bundle: 'ash.artifacts', key: 'insertRows' }, 'Insert rows'), icon: Lxicon.splitVertical, group: 'more_1', order: 0, when: editing,
	});
	MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, {
		submenu: columnsMenu, title: localize({ bundle: 'ash.artifacts', key: 'insertColumns' }, 'Insert columns'), icon: Lxicon.splitHorizontal, group: 'more_1', order: 1, when: editing,
	});
	for (const { axis, command, enabled, order, index } of insertCommands) {
		const id = axis === 'row' ? rowsMenu : columnsMenu;
		register({
			...command, menu: [{ id, group: 'navigation', order }, ...sheetLinePlacements(axis, order)],
			precondition: ContextKeyExpr.and(editing, enabled.isEqualTo(true)),
		}, editor => editor.insertLine(axis, index(editor.range)));
	}
	const menu = (group: string, order: number, when = editing) => ({ id: Menus.ArtifactFloatingToolbar, group, order, when });
	// The sheet owns undo even with an empty history. A native textarea undo would bypass the workbook.
	for (const [id, title] of [
		['undo', localize({ bundle: 'ash.artifacts', key: 'undoSheet' }, 'Undo')],
		['redo', localize({ bundle: 'ash.artifacts', key: 'redoSheet' }, 'Redo')],
	] as const) {
		const shiftKey = id === 'redo';
		const secondary = [Keybinding.single(logicalKey('z', { ctrlKey: isMacintosh, metaKey: !isMacintosh, shiftKey }))];
		if (shiftKey) secondary.push(Keybinding.single(logicalKey('y', { ctrlKey: true })), Keybinding.single(logicalKey('y', { metaKey: true })));
		register({
			id: 'sheet.' + id, title, precondition: sheetGridActive,
			keybinding: {
				primary: Keybinding.single(logicalKey('z', { primaryKey: true, shiftKey })),
				secondary, when: historyFocus.isEqualTo(true), priority: 1000,
			},
		}, editor => editor[id]());
	}
	const shortcut = (key: string, shiftKey = false) => ({
		primary: Keybinding.single(logicalKey(key, { primaryKey: true, shiftKey })),
		when: formattingFocus.isEqualTo(true), weight: KeybindingWeight.SessionsContrib,
	});
	const shortcuts = { bold: shortcut('b'), italic: shortcut('i'), underline: shortcut('u'), strikethrough: shortcut('x', true) };
	registerTextMarks({
		menu: Menus.ArtifactFloatingToolbar, when: editing, editable: editing, group: 'navigation_2',
		decorationTitle: localize({ bundle: 'ash.artifacts', key: 'sheetTextFormatting' }, 'Text formatting'),
	}, {
		bold: 'sheet.bold', italic: 'sheet.italic', underline: 'sheet.underline', strikethrough: 'sheet.strikethrough',
	}, (desc, mark, order) => {
		register({ ...desc, keybinding: shortcuts[mark] }, editor => editor.format(sheetMarkFlags[mark]));
		MenusRegistry.appendMenuItem(Menus.SheetTextFormatting, { command: desc, group: 'navigation', order, when: editing });
	});
	register({
		id: 'sheet.clearFormatting', title: localize({ bundle: 'ash.artifacts', key: 'clearFormatting' }, 'Clear formatting'), icon: Lxicon.eraser,
		keybinding: shortcut('\\'),
		precondition: editing, menu: [Menus.ArtifactTextDecoration, sheetClearMenu].map(id => ({ id, group: 'navigation', order: 5, when: editing })),
	}, editor => editor.format(0, CellFormat.All));
	register({
		id: 'sheet.dropdown', title: dropdownLabel, icon: Lxicon.dropdown, menu: menu('navigation_4', 6),
		precondition: editing, toggled: hasDropdown.isEqualTo(true)
	}, showDropdown);
	const ask = {
		id: 'sheet.ask', title: localize({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), icon: Lxicon.chat,
		precondition: ContextKeyExpr.and(sheetGridActive, askAvailable.isEqualTo(true))!,
	};
	MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, {
		command: artifactChatInputCommand, group: 'navigation_4', order: 8, when: ask.precondition,
	});
	registerArtifactAskActions({ menu: Menus.SheetGridContext, when: ask.precondition }, ask);
	register(ask, editor => editor.ask());
	for (const [order, { axis, enabled, ...command }] of deleteCommands.entries()) {
		register({
			...command, menu: [menu('more_2', order), ...sheetLinePlacements(axis, order, true)],
			precondition: ContextKeyExpr.and(editing, enabled.isEqualTo(true)), destructive: true,
		}, editor => editor.deleteLine(axis));
	}
	register({
		id: 'sheet.insertFunction', title: localize({ bundle: 'ash.artifacts', key: 'insertFunction' }, 'Insert function'),
		precondition: editing, f1: true,
	}, editor => editor.formulaBar.insertFunction());
	register({
		id: filterViewsCommand, title: localize({ bundle: 'ash.artifacts', key: 'filterViews' }, 'Filter views'), icon: Lxicon.layers,
		precondition: sheet, toggled: filterViewActive.isEqualTo(true),
		menu: { id: sheetNavigationToolbar, group: 'navigation', when: sheet },
	}, editor => editor.filterViews.showMenu());
	register({
		id: 'sheet.goToCell', title: localize({ bundle: 'ash.artifacts', key: 'address' }, 'Go to cell'),
		precondition: sheetGridActive, f1: true,
	}, editor => editor.formulaBar.focusAddress());
	register({
		id: 'sheet.focusFormulaBar', title: localize({ bundle: 'ash.artifacts', key: 'focusFormulaBar' }, 'Focus formula bar'),
		precondition: sheetGridActive, f1: true,
	}, editor => editor.formulaBar.input.focus());
	register({
		id: 'sheet.manageNames', title: localize({ bundle: 'ash.artifacts', key: 'manageNames' }, 'Manage named ranges'),
		precondition: sheetGridActive, f1: true,
	}, editor => editor.formulaBar.names.show());
}
