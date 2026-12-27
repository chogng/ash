import { ArtifactComments } from '../../artifact/browser/artifactComments.js';
import type { ArtifactEditorToolbar } from '../../artifact/browser/artifactEditorToolbar.js';
import type { CommentTarget } from '../../../../workbench/contrib/comments/common/resourceComments.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { artifactFloatingToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import './sheetEditorWidget.css';
import { addDisposableListener, getActiveElement, getWindow, getWindowId, h, stopEvent } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Keybinding, logicalKey, matchesResolvedChord } from '../../../../base/common/keybindings.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { type MenuActionViewItemOptions, SubmenuMenuActionViewItem } from '../../../../base/browser/ui/menu/menu.js';
import { Action2, type IAction2Options, MenuId, MenuItemAction, MenusRegistry, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactContextMenu, artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import { MenuWorkbenchToolBar, ToolBarMenu, type IToolBarAction } from '../../../../platform/actions/browser/toolbar.js';
import { cellFormatLabels, colorLabels } from './cellFormats.js';
import { ArtifactDraftEditor, type ArtifactDraftWidget } from '../../artifact/browser/artifactDraftEditor.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import type { ConditionalFormat } from '../common/conditionalFormats.js';
import { sameNumberFormat, type CellNumberFormat } from '../common/numberFormats.js';
import { decimalFormat } from '../common/sheetNumbers.js';
import type { ChartType, SheetChart } from '../common/sheetCharts.js';
import { dropdownAt, type SheetDropdown } from '../common/sheetDropdowns.js';
import { createDropdown, editDropdown } from '../common/dropdownValues.js';
import { dropdownErrors, dropdownLabel, dropdownPresets } from './dropdownOptions.js';
import { editDropdownOptions } from './sheetDropdownDialog.js';
import { dropdownCommands, showDropdown, type DropdownActions } from './sheetDropdownMenu.js';
import { chartRange } from '../common/chartData.js';
import { editChart } from './sheetChartDialog.js';
import { sheetChartMenu } from './sheetChartMenu.js';
import { editSheetNumber, type NumberDialog } from './sheetNumberDialog.js';
import { getNumberMenuItem, sheetNumberMenu } from './sheetNumberMenu.js';
import type { MergeMode, SheetRange } from '../common/sheetRanges.js';
import { CellFormat, cellName, fitsSheet, getColumnName, parseAddress, type CellAddress, type CellColors, type Worksheet } from '../common/worksheet.js';
import { innerBorders, withBorders, type BorderMode } from '../common/sheetBorders.js';
import { translateFormula } from '../common/sheetFormula.js';
import { maxImportSize, parseTableText } from '../../../common/delimitedText.js';
import { selectionText, setTableCells } from '../common/sheetCells.js';
import { sheetBorderMenu, type BorderTool } from './sheetBorderMenu.js';
import { pickSheetColor, SheetColorMenu } from './sheetColorMenu.js';
import { DynamicSheetPanel } from './dynamicSheetPanel.js';
import { createDynamicSheet } from './dynamicSheetDialog.js';
import { excelImportNotice, pickWorksheets, type SheetImportSource } from './sheetImport.js';
import { rangeLabel } from './ruleLabels.js';
import { SheetTabs } from './sheetTabs.js';
import { SheetNamedRanges } from './sheetNamedRanges.js';
import { SheetFilterViews } from './sheetFilterViews.js';
import { SheetFormulaEditor } from './sheetFormulaEditor.js';
import { SheetFunctionPicker } from './sheetFunctionPicker.js';
import { tableInsertActions, tableInsertCommands, tableShortcut, type TableClipboardAction } from './sheetActions.js';
import { getSheetContextMenuItem, sheetContextActions, type SheetContextActions, type SheetLineActions } from './sheetContextMenu.js';
import { SheetGrid } from './sheetGrid.js';
import { editSheetRule } from './sheetRuleDialog.js';
import { sheetRuleMenu } from './sheetRuleMenu.js';
import { getSheetMenuItem, sheetTextActions, sheetTextMenus, type SheetTextAction } from './sheetTextMenu.js';

const origin = { row: 0, column: 0 };
const boldKey = tableShortcut('b');
const italicKey = tableShortcut('i');

function headerAxis(target: HTMLElement): keyof CellAddress | undefined {
	if (target.dataset.sheetRow !== undefined) return 'row';
	if (target.dataset.sheetColumn !== undefined) return 'column';
	return undefined;
}

const sheet = ArtifactKindContext.isEqualTo('sheet');
const editable = new RawContextKey<boolean>('sessions.sheet.editable', false);
const askAvailable = new RawContextKey<boolean>('sessions.sheet.canAsk', false);
const dynamicFocus = new RawContextKey<boolean>('sessions.sheet.dynamicFocus', false);
const canUndo = new RawContextKey<boolean>('sessions.sheet.canUndo', false);
const canRedo = new RawContextKey<boolean>('sessions.sheet.canRedo', false);
const canDeleteRow = new RawContextKey<boolean>('sessions.sheet.canDeleteRow', false);
const canDeleteColumn = new RawContextKey<boolean>('sessions.sheet.canDeleteColumn', false);
const hasDropdown = new RawContextKey<boolean>('sessions.sheet.hasDropdown', false);
const editing = ContextKeyExpr.and(sheet, editable.isEqualTo(true));
const formats = [
	['bold', Lxicon.bold, CellFormat.Bold, boldKey],
	['italic', Lxicon.italic, CellFormat.Italic, italicKey],
	['underline', Lxicon.underline, CellFormat.Underline, tableShortcut('u')],
] as const;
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
const formatItems = formatMenus.map(([name, title, icon, group, order]) => {
	const submenu = new MenuId('sheet.' + name);
	MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, { submenu, title, icon, group, order, when: editing });
	return { name, submenu };
});
MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, {
	submenu: rowsMenu, title: localize({ bundle: 'ash.artifacts', key: 'insertRows' }, 'Insert rows'), icon: Lxicon.splitVertical, group: 'more_1', order: 0, when: editing,
});
MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, {
	submenu: columnsMenu, title: localize({ bundle: 'ash.artifacts', key: 'insertColumns' }, 'Insert columns'), icon: Lxicon.splitHorizontal, group: 'more_1', order: 1, when: editing,
});

export class SheetEditorWidget extends Disposable implements ArtifactDraftWidget {
	readonly domNode: HTMLElement;
	readonly activeCell = observableValue<CellAddress>(this, origin);
	readonly viewCell = observableValue<CellAddress | undefined>(this, undefined);
	private get active(): CellAddress { return this.activeCell.get(); }
	private end: CellAddress = origin;
	private selectedLine?: keyof CellAddress;
	private editing = false;
	private typing = false;
	private current: Worksheet | undefined;
	private readonly grid: SheetGrid;
	private readonly dynamic: DynamicSheetPanel;
	private readonly imports = new AbortController();
	private readonly address: HTMLInputElement;
	private readonly names: SheetNamedRanges;
	private readonly filterViews: SheetFilterViews;
	private readonly formula: HTMLInputElement;
	private readonly functions: SheetFunctionPicker;
	private readonly formulaEditor: SheetFormulaEditor;
	readonly comments: ArtifactComments;
	private readonly lines: SheetLineActions;
	private readonly scope: IContextKeyService;
	private contextActions: SheetContextActions = {};
	private textActions: readonly SheetTextAction[] = [];
	private readonly toolbar: FloatingToolbar;
	private readonly dropdown: IContextMenuProvider;
	private formatting?: Record<typeof formatMenus[number][0], ToolBarMenu>;
	private readonly contextMenu: ArtifactContextMenu;
	private readonly undo: string[] = [];
	private readonly redo: string[] = [];
	private localEdit = false;
	private readonly borderTool: BorderTool = { stroke: { line: 'thin' } };
	private toolbarRules?: readonly ConditionalFormat[];
	private toolbarState = '';

	constructor(
		document: Document, title: string, readonly source: WorkbookModel, header: ArtifactEditorToolbar,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IActionViewItemService views: IActionViewItemService,
		@IConfigurationService private readonly config: IConfigurationService,
		@IAgentWindowService private readonly entries: IAgentWindowService,
		@IChatSessionNavigationService private readonly chats: IChatSessionNavigationService,
	) {
		super();
		this.domNode = h(document, 'section', { className: 'ash-sheets-editor', attributes: { 'data-artifact-mode': 'sheet' } });
		this._register(toDisposable(() => this.domNode.remove()));
		const bar = h(document, 'div', { className: 'ash-sheet-bar' });
		this.address = h(document, 'input', { className: 'ash-sheet-address', attributes: { 'aria-label': localize({ bundle: 'ash.artifacts', key: 'address' }, 'Go to cell'), spellcheck: 'false' } });
		this.formula = h(document, 'input', {
			className: 'ash-sheet-formula', attributes: {
				'aria-label': localize({ bundle: 'ash.artifacts', key: 'formulaBar' }, 'Formula bar'),
				placeholder: localize({ bundle: 'ash.artifacts', key: 'formulaPlaceholder' }, 'Type a value or start a formula with ='), spellcheck: 'false',
			}
		});
		this.filterViews = this._register(instantiation.createInstance(SheetFilterViews, bar, this.domNode, source, {
			column: () => this.viewCell.get()?.column ?? this.active.column,
			calculation: () => this.grid.values,
			inspect: (cell: CellAddress | undefined) => this.viewCell.set(cell),
			changed: (active: boolean) => {
				if (active) {
					this.hideMenus();
					this.typing = this.editing = false;
				}
				this.grid.element.inert = active;
				this.comments.element.hidden = active;
				this.functions.enabled = !active && !source.sheet.protected;
				tabs.setReadOnly(active);
			},
			focus: () => this.grid.activeInput?.focus({ preventScroll: true }),
		}));
		bar.append(this.address);
		this.names = this._register(new SheetNamedRanges(bar, this.address, menus, source, {
			selection: () => this.range,
			select: range => this.selectRange(range),
			activate: index => this.activateSheet(index),
			change: run => this.change(run),
		}));
		this.functions = this._register(instantiation.createInstance(SheetFunctionPicker, bar, this.formula,
			() => source.sheet.namedRanges ?? []));
		bar.append(this.formula);
		this.grid = this._register(new SheetGrid(document, source, config, {
			resizeColumn: (column, width) => this.change(() => source.setColumnWidth(column, width)),
			resizeRow: (row, height) => this.change(() => source.setRowHeight(row, height)),
			changeChart: (chart, action) => {
				if (action === 'edit') void this.openChart(chart.type, chart);
				else this.saveChart(chart, action === 'remove' ? undefined : action);
			},
		}));
		this.formulaEditor = this._register(new SheetFormulaEditor(this.formula, this.grid, this.functions,
			() => source.sheet.namedRanges ?? [], () => this.cancelEdit()));
		this.setTitle(title);
		const footer = h(document, 'div', { className: 'ash-sheet-footer' });
		const tabs = this._register(instantiation.createInstance(SheetTabs, footer, source, {
			activate: (index: number) => this.activateSheet(index),
			change: (run: () => void) => this.changeWorkbook(run),
			focusGrid: () => this.focus(),
			importSheet: (source: SheetImportSource) => this.importSheet(source),
			addDynamic: () => this.addDynamic(),
		}));
		const tools = h(document, 'div', { className: 'ash-sheet-tools' });
		this.lines = this.createLineActions();
		const menuItem: typeof getSheetMenuItem = (action, options) => {
			// The short insertion submenus use the default first-row alignment.
			if (action instanceof SubmenuItemAction) {
				if (action.actions.length) return new SubmenuMenuActionViewItem(action, options);
				return views.lookUp(Menus.ArtifactFloatingToolbar, action.item.submenu)?.(action, { ...options, actionContext: this }, scoped, getWindowId(getWindow(this.domNode)) ?? 0);
			}
			return getNumberMenuItem(action, options) ?? getSheetMenuItem(action, options);
		};
		const scope = this.scope = this._register(contextKeys.createScoped(this.domNode));
		ArtifactKindContext.bindTo(scope).set('sheet');
		const scoped = this._register(instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
		const menuClassName = 'ash-sheet-menu';
		this.dropdown = artifactDropdownProvider(this.menus, { menuClassName, getMenuActionViewItem: menuItem });
		this.toolbar = this._register(scoped.createInstance(FloatingToolbar, tools, {
			menuId: Menus.ArtifactFloatingToolbar,
			toolbarOptions: artifactFloatingToolbarOptions,
			menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
			moreActionsPlacement: { beforeActionId: 'sheet.ask' },
			responsiveBehavior: {
				overflowsLast: item => item.id === 'sheet.ask',
				getOverflowAction: item => item.id === 'sheet.underline' ? this.textMenu(item.icon) : item,
			},
			actionViewItemProvider: (item, options) => {
				if (!(item instanceof MenuItemAction)) return undefined;
				if (item.id === 'sheet.ask') return new MenuEntryActionViewItem(item, { ...options, iconOnly: false, buttonPresentation: 'secondary' });
				const format = formats.find(([name]) => item.id === 'sheet.' + name);
				if (format) {
					const primary = Object.assign(item, { keybinding: format[3] });
					if (item.id === 'sheet.underline') return new DropdownWithPrimaryActionViewItem(primary, this.textMenu(), this.textActions, this.dropdown,
						{ ...options, iconOnly: true, separateButtons: true });
					return new MenuEntryActionViewItem(primary, { ...options, iconOnly: true });
				}
				return item.id.startsWith('sheet.') ? new MenuEntryActionViewItem(item, { ...options, iconOnly: true }) : undefined;
			},
			horizontalInset: 16,
			actionContext: this,
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'sheetActions' }, 'Sheet actions'),
			compact: true,
			contextMenuProvider: this.dropdown,
		} satisfies IFloatingToolbarOptions));
		this.contextMenu = this._register(scoped.createInstance(ArtifactContextMenu, {
			getActionsContext: () => this,
			menuClassName, submenuClassName: menuClassName,
			getMenuActionViewItem: getSheetContextMenuItem,
		}));
		tools.append(this.toolbar.element);
		this._register(toDisposable(() => this.imports.abort()));
		this.dynamic = this._register(new DynamicSheetPanel(document, source, {
			display: (at, calculation) => this.grid.displayCell(at, calculation),
			select: at => this.select(at),
			change: (run, adjusting) => this.change(run, adjusting),
			finish: () => this.typing = false,
		}));
		this.domNode.append(this.grid.element, tools, this.names.element, this.dynamic.element, footer);
		dynamicFocus.bindTo(this._register(scope.createScoped(this.dynamic.element))).set(true);
		this.comments = this._register(new ArtifactComments(this.domNode, {
			title: () => this.domNode.getAttribute('aria-label') ?? '',
			list: () => source.sheets.flatMap((sheet, index) => sheet.hidden ? [] :
				Object.keys(sheet.comments ?? {}).map(key => this.commentTarget(index, key))),
			canAdd: () => !source.sheet.protected,
			add: () => {
				const target = this.commentTarget(source.activeSheet, cellName(this.active));
				this.comments.open(target, this.grid.activeInput ?? this.comments.element);
			},
			reveal: target => {
				const [index, key] = target.id.split(':');
				this.activateSheet(Number(index));
				this.select(parseAddress(key)!);
				return this.grid.activeInput;
			},
			write: (target, thread) => {
				const [index, key] = target.id.split(':');
				if (source.activeSheet !== Number(index) || source.sheet.protected) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
				const comments = { ...source.sheet.comments };
				if (thread) comments[key] = thread;
				else delete comments[key];
				this.change(() => source.setComments(comments));
			},
			togglePins: visible => this.grid.element.classList.toggle('hide-comment-pins', !visible),
			focus: () => this.focus(),
		}, instantiation));
		this._register(scope.createScoped(bar));
		header.domNode.prepend(bar);
		this.comments.bindToolbar(header);
		this._register(toDisposable(() => bar.remove()));
		for (const element of [this.domNode, header.domNode]) {
			this._register(addDisposableListener(element, 'keydown', event => {
				if (event.isComposing || event.defaultPrevented || !matchesResolvedChord(SheetTabs.addKey.chords[0], event)) return;
				stopEvent(event);
				if (!event.repeat && !this.filterViews.active) tabs.addBlank();
			}));
		}
		this.listen();
		this._register(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) this.updateToolbar(); }));
		this._register(autorun(reader => {
			source.version.read(reader);
			this.filterViews.refresh();
			this.comments.hide();
			const reset = this.current !== source.sheet;
			if (!this.localEdit) {
				this.formulaEditor.clear();
				this.undo.length = this.redo.length = 0;
				this.editing = this.typing = false;
			}
			if (reset) {
				this.hideMenus();
				this.current = source.sheet;
				this.activeCell.set(origin);
				this.end = origin;
				this.selectedLine = undefined;
				this.editing = this.typing = false;
			}
			const anchor = source.merges.anchor(this.active);
			if (!this.selectedLine && (anchor.row !== this.active.row || anchor.column !== this.active.column)) this.activeCell.set(anchor);
			this.grid.refresh(reset);
			this.names.refresh();
			tabs.update();
			this.formula.readOnly = !!source.sheet.protected;
			this.functions.enabled = !this.filterViews.active && !source.sheet.protected;
			this.update();
		}));
	}

	private commentTarget(index: number, key: string): CommentTarget {
		const sheet = this.source.sheets[index];
		const { row, column } = parseAddress(key)!;
		return {
			id: index + ':' + key, label: sheet.name + '!' + key, detail: sheet.rows[row]?.[column],
			thread: sheet.comments?.[key], readOnly: !!sheet.protected,
		};
	}

	hideMenus(): void {
		this.filterViews.hide();
		this.formulaEditor.clear();
		this.names.hide();
		this.comments.hide();
		this.contextMenu.hide();
		this.toolbar.actions.hideDropdown();
	}

	private activateSheet(index: number): void {
		this.localEdit = true;
		try { this.source.selectSheet(index); } finally { this.localEdit = false; }
	}

	get range(): SheetRange {
		// A header selects the whole line visually. Data operations use only its stored extent.
		if (this.selectedLine === 'row') return { top: this.active.row, bottom: this.active.row, left: 0, right: this.source.columnCount - 1 };
		if (this.selectedLine === 'column') return { top: 0, bottom: this.source.rows.length - 1, left: this.active.column, right: this.active.column };
		return this.source.merges.expand({
			top: Math.min(this.active.row, this.end.row), bottom: Math.max(this.active.row, this.end.row),
			left: Math.min(this.active.column, this.end.column), right: Math.max(this.active.column, this.end.column),
		});
	}
	private get multiple(): boolean { return !!this.selectedLine || this.active.row !== this.end.row || this.active.column !== this.end.column; }
	private get raw(): string { return this.source.rows[this.active.row]?.[this.active.column] ?? ''; }
	private get selectionName(): string {
		if (this.selectedLine) {
			const name = this.selectedLine === 'row' ? String(this.active.row + 1) : getColumnName(this.active.column);
			return name + ':' + name;
		}
		return rangeLabel(this.range);
	}

	private get addressLabel(): string {
		if (this.selectedLine || !this.source.sheet.namedRanges) return this.selectionName;
		const { top, bottom, left, right } = this.range;
		return this.source.sheet.namedRanges.find(({ range }) => range.top === top && range.bottom === bottom && range.left === left && range.right === right)?.name ?? this.selectionName;
	}

	private update(reveal?: CellAddress): void {
		const formulaDraft = this.typing && this.formula.ownerDocument.activeElement === this.formula && this.raw.startsWith('=');
		this.grid.update(this.active, this.range, this.editing || formulaDraft, reveal, this.selectedLine);
		this.dynamic.update(this.active);
		if (this.address.ownerDocument.activeElement !== this.address) this.address.value = this.addressLabel;
		if (this.formula.value !== this.raw) this.formula.value = this.raw;
		this.updateToolbar();
	}

	private selectRange(range: SheetRange): void {
		const { top, left, bottom, right } = this.source.merges.expand(range);
		const start = { row: top, column: left };
		this.setSelection(start, this.source.merges.anchor({ row: bottom, column: right }), start);
	}

	private select(next: CellAddress, extend = false, reveal = true): boolean {
		if (next.row < 0 || next.column < 0) return false;
		next = this.source.merges.anchor(next);
		return this.setSelection(extend ? undefined : next, next, reveal ? next : undefined);
	}

	private setSelection(start: CellAddress | undefined, end: CellAddress, reveal?: CellAddress): boolean {
		const anchor = start ?? this.active;
		if (!this.fits(Math.max(anchor.row, end.row), Math.max(anchor.column, end.column))) return false;
		this.typing = this.editing = false;
		this.selectedLine = undefined;
		if (start) this.activeCell.set(start);
		this.end = end;
		this.update(reveal);
		const input = this.grid.activeInput;
		if (input && start) {
			input.focus({ preventScroll: true });
			input.select();
		}
		return true;
	}

	private fits(row: number, column: number): boolean {
		if (fitsSheet(this.source.sheet, row, column)) return true;
		status(localize({ bundle: 'ash.artifacts', key: 'sheetLimit' }, 'This range exceeds the worksheet size limit.'));
		return false;
	}

	private change(run: () => void, typing = false): void {
		if (!this.source.sheet.protected) this.changeWorkbook(run, typing);
	}

	private changeWorkbook(run: () => void, typing = false): void {
		if (this.filterViews.active) return;
		if (!typing || !this.typing) {
			this.undo.push(JSON.stringify(this.source.content));
			// Bound retained snapshots for larger imported sheets.
			let retained = 0;
			for (let i = this.undo.length - 1; i >= 0; i--) {
				retained += this.undo[i].length;
				if (i < this.undo.length - 40 || retained > 8_000_000 && i < this.undo.length - 1) {
					this.undo.splice(0, i + 1);
					break;
				}
			}
		}
		this.typing = typing;
		this.redo.length = 0;
		this.localEdit = true;
		try { run(); } finally { this.localEdit = false; }
		if (!typing && !this.editing && this.grid.activeInput === this.domNode.ownerDocument.activeElement) this.grid.activeInput?.select();
	}

	private restore(from: string[], to: string[]): void {
		const previous = from.pop();
		if (!previous) return;
		to.push(JSON.stringify(this.source.content));
		const active = this.active;
		this.localEdit = true;
		try { this.source.restore(JSON.parse(previous)); } finally { this.localEdit = false; }
		this.select(active);
	}

	private listen(): void {
		const grid = this.grid.element;
		const addressOf = (target: EventTarget | null) => {
			const element = target as HTMLElement | null;
			return !element || element.dataset.row === undefined ? undefined : { row: Number(element.dataset.row), column: Number(element.dataset.column) };
		};
		const isClipboardTarget = (target: EventTarget | null) => !this.editing && (target === this.grid.activeInput || !!headerAxis(target as HTMLElement));
		const openMenu = (event: MouseEvent | KeyboardEvent) => {
			const target = event.target as HTMLElement;
			const axis = headerAxis(target);
			const input = target.closest('.ash-sheet-cell')?.querySelector('textarea');
			if (!axis && (!input || this.editing && input === this.grid.activeInput)) return;
			stopEvent(event);
			if (axis) {
				if (!this.selectHeader(target, axis)) return;
			} else if (input) {
				const address = addressOf(input)!;
				if (input.parentElement?.getAttribute('aria-selected') === 'true') {
					this.grid.activeInput?.focus({ preventScroll: true });
				} else if (!this.select(address, false, false)) return;
			}
			const focusTarget = axis ? target : this.grid.activeInput;
			this.contextMenu.show({
				anchor: 'clientX' in event ? { x: event.clientX, y: event.clientY, targetWindow: grid.ownerDocument.defaultView! } : target,
				autoSelectFirstItem: event.type === 'keydown',
				actions: sheetContextActions({
					target: axis ?? 'cell', actions: this.contextActions, lines: this.lines,
					clipboard: operation => this.useClipboard(operation), clear: () => this.clear(),
				}),
				restoreFocus: () => focusTarget?.focus({ preventScroll: true }),
			});
		};
		this._register(addDisposableListener(grid, 'contextmenu', openMenu));
		this._register(addDisposableListener(this.address, 'focus', () => this.address.select()));
		this._register(addDisposableListener(this.address, 'blur', () => this.address.value = this.addressLabel));
		this._register(addDisposableListener(this.address, 'keydown', event => {
			if (!event.isComposing && event.key === 'Escape') this.grid.activeInput?.focus({ preventScroll: true });
		}));
		this._register(addDisposableListener(grid, 'focusin', event => {
			const address = addressOf(event.target);
			if (!address) return;
			if (address.row !== this.active.row || address.column !== this.active.column) this.select(address);
			else if (!this.editing) this.grid.activeInput?.select();
		}));
		let drag: 'select' | 'fill' | 'reference' | undefined;
		this._register(addDisposableListener(grid, 'pointerdown', event => {
			const target = event.target as HTMLElement;
			const axis = headerAxis(target);
			// A secondary click must not focus a different textarea and collapse a range.
			if (event.button === 2 || isMacintosh && event.ctrlKey && event.button === 0) {
				if (axis || target.closest('.ash-sheet-cell:not(.editing)')) event.preventDefault();
				return;
			}
			if (event.button !== 0) return;
			if (axis) {
				event.preventDefault();
				this.selectHeader(target, axis);
				return;
			}
			if (event.target === this.grid.handle) {
				event.preventDefault();
				drag = 'fill';
				return;
			}
			const address = addressOf(event.target);
			if (!address || this.editing && this.grid.activeInput === event.target) return;
			event.preventDefault();
			if (this.formulaEditor.point(address, event.shiftKey)) {
				drag = 'reference';
				return;
			}
			this.select(address, event.shiftKey);
			drag = 'select';
		}));
		this._register(addDisposableListener(grid, 'pointerover', event => {
			if (!drag || event.buttons !== 1) return;
			const address = addressOf(event.target);
			if (!address) return;
			if (drag === 'reference') this.formulaEditor.point(address, true);
			else this.select(address, true);
		}));
		this._register(addDisposableListener(grid.ownerDocument, 'pointerup', () => {
			if (drag === 'fill' && this.multiple) this.fill('anchor');
			drag = undefined;
		}));
		this._register(addDisposableListener(grid.ownerDocument, 'pointercancel', () => drag = undefined));
		this._register(addDisposableListener(grid, 'click', event => {
			const target = event.target as HTMLElement;
			if (target.classList.contains('ash-sheet-comment-pin')) {
				const cell = addressOf(target.parentElement?.querySelector('textarea') ?? null);
				if (cell && this.select(cell)) this.comments.open(this.commentTarget(this.source.activeSheet, cellName(cell)), target);
				return;
			}
			if (this.multiple || this.editing || event.shiftKey || event.target !== this.grid.activeInput) return;
			if (dropdownAt(this.source.sheet.dropdowns, this.active)) this.openDropdown();
		}));
		this._register(addDisposableListener(grid, 'dblclick', event => {
			if (event.target === this.grid.activeInput) this.beginEdit();
		}));
		this._register(addDisposableListener(grid, 'focusout', () => {
			if (this.editing) {
				this.editing = this.typing = false;
				this.update();
			}
		}));
		for (const element of [grid, this.formula]) {
			this._register(addDisposableListener(element, 'input', event => {
				if (this.source.sheet.protected || event.target !== this.formula && event.target !== this.grid.activeInput) return;
				const input = event.target as HTMLInputElement | HTMLTextAreaElement;
				const value = input.value;
				this.selectedLine = undefined;
				this.end = this.active;
				this.editing = event.target !== this.formula;
				this.change(() => this.source.setCell(this.active.row, this.active.column, value), true);
				if ((event as InputEvent).isComposing) this.formulaEditor.clear();
				else this.formulaEditor.refresh(input, true);
			}));
			this._register(addDisposableListener(element, 'keydown', event => {
				if (element === grid && !event.isComposing && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
					openMenu(event);
					return;
				}
				this.keyDown(event);
			}));
		}
		this._register(addDisposableListener(this.formula, 'blur', () => {
			const draft = this.typing && this.raw.startsWith('=');
			this.typing = false;
			if (draft) this.update();
		}));
		this._register(addDisposableListener(grid, 'paste', event => {
			if (this.source.sheet.protected || !isClipboardTarget(event.target)) return;
			const text = event.clipboardData?.getData('text/plain');
			if (!text) return;
			event.preventDefault();
			this.pasteText(text);
		}));
		for (const type of ['copy', 'cut'] as const) {
			this._register(addDisposableListener(grid, type, event => {
				if (!event.clipboardData || !isClipboardTarget(event.target)) return;
				event.preventDefault();
				event.clipboardData.setData('text/plain', this.selectionText());
				if (type === 'cut' && !this.source.sheet.protected) this.clear();
			}));
		}
	}

	private selectHeader(target: HTMLElement, axis: keyof CellAddress): boolean {
		const next = axis === 'row' ? { row: Number(target.dataset.sheetRow), column: 0 } : { row: 0, column: Number(target.dataset.sheetColumn) };
		if (!this.fits(next.row, next.column)) return false;
		this.editing = this.typing = false;
		this.selectedLine = axis;
		this.activeCell.set(next);
		this.end = next;
		this.update();
		target.focus({ preventScroll: true });
		return true;
	}

	private async useClipboard(operation: TableClipboardAction): Promise<void> {
		if (operation !== 'copy' && this.source.sheet.protected) return;
		const version = this.source.version.get();
		const selection = this.selectionName;
		const valid = () => !this.isDisposed && !this.editing && this.source.version.get() === version && this.selectionName === selection;
		if (operation === 'paste') {
			const text = await this.clipboard.readText();
			if (text && valid()) this.pasteText(text);
		} else {
			await this.clipboard.writeText(this.selectionText());
			if (operation === 'cut' && valid()) this.clear();
		}
	}

	canInsertAssetText(): boolean { return !this.filterViews.active && !this.source.sheet.protected; }

	insertAssetText(text: string): void {
		if (!this.canInsertAssetText()) return;
		this.pasteText(text);
		this.focus();
	}

	private pasteText(text: string): void {
		const values = /[\t\n\r]/u.test(text) ? parseTableText(text, '\t') : [[text]];
		if (!values || text.length > maxImportSize) {
			status(localize({ bundle: 'ash.artifacts', key: 'invalidPaste' }, 'The pasted range is invalid or too large.'));
			return;
		}
		const { top, left } = this.range;
		const end = { row: top + values.length - 1, column: left + values[0].length - 1 };
		if (!this.fits(end.row, end.column)) return;
		if ((end.row > top || end.column > left || this.covered(top, left)) && !this.canFill({ top, left, bottom: end.row, right: end.column })) return;
		this.select({ row: top, column: left });
		this.end = end;
		this.change(() => this.source.setCells(top, left, values));
	}

	private beginEdit(): void {
		if (this.source.sheet.protected) return;
		this.selectedLine = undefined;
		this.end = this.active;
		this.editing = true;
		this.update();
		const input = this.grid.activeInput;
		input?.setSelectionRange(input.value.length, input.value.length);
		if (input) this.formulaEditor.refresh(input);
	}

	private cancelEdit(): void {
		if (this.typing) this.restore(this.undo, this.redo);
		else this.focus();
	}

	private keyDown(event: KeyboardEvent): void {
		if (event.isComposing || this.functions.keyDown(event) || this.formulaEditor.keyDown(event, this.active)) return;
		if (!this.source.sheet.protected && event.target === this.grid.activeInput && !this.editing && !event.ctrlKey && !event.metaKey
			&& (event.altKey ? event.key === 'ArrowDown' : event.key === ' ' || event.key === 'Enter' && !event.shiftKey)
			&& dropdownAt(this.source.sheet.dropdowns, this.active)) {
			event.preventDefault();
			event.stopPropagation();
			this.openDropdown();
			return;
		}
		if (event.altKey) return;
		const key = event.key;
		if (event.target !== this.formula && event.target !== this.grid.activeInput
			&& !(this.selectedLine && headerAxis(event.target as HTMLElement))
			&& !((event.metaKey || event.ctrlKey) && /^[zy]$/iu.test(key) && (event.target as Element).closest('.ash-sheet-chart'))) return;
		if (event.metaKey || event.ctrlKey) {
			if (this.source.sheet.protected && !/^[zy]$/iu.test(key)) return;
			const textAction = this.textActions.find(action => matchesResolvedChord(action.keybinding.chords[0], event));
			if (textAction) {
				event.preventDefault();
				event.stopPropagation();
				if (!event.repeat) textAction.run();
				return;
			}
			switch (key.toLowerCase()) {
				case 'z': event.shiftKey ? this.restore(this.redo, this.undo) : this.restore(this.undo, this.redo); break;
				case 'y': this.restore(this.redo, this.undo); break;
				case 'd': case 'r':
					if (!this.multiple || this.editing || event.target === this.formula) return;
					this.fill(key.toLowerCase() === 'd' ? 'down' : 'right');
					break;
				case 'b': this.format(CellFormat.Bold); break;
				case 'i': this.format(CellFormat.Italic); break;
				default: return;
			}
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if (key === 'Escape') {
			event.preventDefault();
			this.cancelEdit();
			return;
		}
		if (event.target === this.formula && key !== 'Enter') return;
		if (this.editing && key !== 'Enter' && key !== 'Tab') return;
		const extend = event.shiftKey && key.startsWith('Arrow');
		let { row, column } = extend ? this.end : this.active;
		const merge = this.source.merges.at(row, column);
		switch (key) {
			case 'ArrowRight': column = (merge?.right ?? column) + 1; break;
			case 'ArrowLeft': column--; break;
			case 'ArrowUp': row--; break;
			case 'ArrowDown': row = (merge?.bottom ?? row) + 1; break;
			case 'Enter': row = event.shiftKey ? Math.max(0, row - 1) : (merge?.bottom ?? row) + 1; break;
			case 'Tab':
				if (event.shiftKey && column === 0) { event.preventDefault(); this.formula.focus(); return; }
				if ((merge?.right ?? column) === this.grid.columnCount - 1 && !event.shiftKey) return;
				column = event.shiftKey ? column - 1 : (merge?.right ?? column) + 1;
				break;
			case 'F2': event.preventDefault(); this.beginEdit(); return;
			case 'Delete': case 'Backspace': event.preventDefault(); if (!this.source.sheet.protected) this.clear(); return;
			default: return;
		}
		event.preventDefault();
		this.select({ row, column }, extend);
	}

	private selectionText(): string {
		if (!this.multiple && !/[\t\n\r]/u.test(this.raw)) return this.raw;
		return selectionText(this.range, (row, column) => this.covered(row, column) ? '' : this.source.rows[row]?.[column] ?? '');
	}

	private clear(): void {
		if (!this.multiple) {
			if (this.raw) this.change(() => this.source.setCell(this.active.row, this.active.column, ''));
			return;
		}
		const { top, left, bottom, right } = this.range;
		const width = Math.min(right + 1, this.source.columnCount) - left;
		const height = Math.min(bottom + 1, this.source.rows.length) - top;
		if (width > 0 && height > 0) this.change(() => this.source.setCells(top, left, Array.from({ length: height }, (_, r) =>
			Array.from({ length: width }, (_, c) => this.covered(top + r, left + c) ? this.source.rows[top + r][left + c] : ''))));
	}

	private covered(row: number, column: number): boolean {
		return this.source.merges.covered(row, column);
	}

	private canFill(range: SheetRange): boolean {
		if (!this.source.merges.intersects(range)) return true;
		this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'mergedRange' }, 'Unmerge cells before pasting or filling a range.'));
		return false;
	}

	private fill(direction: 'anchor' | 'down' | 'right'): void {
		const { top, bottom, left, right } = this.range;
		if (!this.fits(bottom, right) || !this.canFill(this.range)) return;
		const rows: string[][] = [];
		for (let row = top; row <= bottom; row++) {
			const values: string[] = [];
			for (let column = left; column <= right; column++) {
				const r = direction === 'anchor' ? this.active.row : direction === 'down' ? top : row;
				const c = direction === 'anchor' ? this.active.column : direction === 'right' ? left : column;
				values.push(translateFormula(this.source.rows[r]?.[c] ?? '', row - r, column - c));
			}
			rows.push(values);
		}
		this.change(() => this.source.setCells(top, left, rows));
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private formatSelection(update: (key: string) => boolean, commit: () => void, keepOpen = false): void {
		const { top, bottom, left, right } = this.range;
		if (!this.fits(bottom, right)) return;
		let changed = false;
		for (let row = top; row <= bottom; row++) {
			for (let column = left; column <= right; column++) {
				if (update(cellName({ row, column }))) changed = true;
			}
		}
		if (changed) this.change(commit);
		if (!keepOpen) this.grid.activeInput?.focus({ preventScroll: true });
	}

	private format(flag: number, mask?: CellFormat): void {
		const sheet = this.source.sheet;
		const formats = { ...sheet.formats };
		const remove = !!(formats[cellName(this.active)] & flag);
		const borders = mask === CellFormat.All && sheet.borderStyles ? { ...sheet.borderStyles } : undefined;
		const colors = mask === CellFormat.All && sheet.colors ? { ...sheet.colors } : undefined;
		const numbers = mask === CellFormat.All && sheet.numberFormats ? { ...sheet.numberFormats } : undefined;
		this.formatSelection(key => {
			const previous = formats[key] ?? 0;
			const value = mask ? (previous & ~mask) | flag : remove ? previous & ~flag : previous | flag;
			if (value === previous && !colors?.[key] && !numbers?.[key]) return false;
			if (numbers) delete numbers[key];
			if (colors) delete colors[key];
			if (borders) delete borders[key];
			if (value) formats[key] = value;
			else delete formats[key];
			return true;
		}, () => this.source.setFormats(formats, colors, borders, numbers));
	}

	private setNumberFormat(spec?: CellNumberFormat, keepOpen = false): void {
		const { sheet } = this.source;
		const formats = { ...sheet.formats };
		const numbers = { ...sheet.numberFormats };
		const percent = spec?.kind === 'percent' ? CellFormat.Percent : 0;
		this.formatSelection(key => {
			const previous = formats[key] ?? 0;
			const flags = (previous & ~CellFormat.Percent) | percent;
			if (flags === previous && sameNumberFormat(numbers[key], spec)) return false;
			if (flags) formats[key] = flags;
			else delete formats[key];
			if (spec) numbers[key] = spec;
			else delete numbers[key];
			return true;
		}, () => this.source.setFormats(formats, sheet.colors, sheet.borderStyles, numbers), keepOpen);
	}

	private get currentDropdown(): SheetDropdown | undefined {
		return dropdownAt(this.source.sheet.dropdowns, this.active, true);
	}

	private dropdownActions(): DropdownActions {
		return {
			edit: add => {
				const list = this.currentDropdown;
				if (list) return this.editDropdownList(list, add);
			},
			remove: () => {
				const list = this.currentDropdown;
				if (!list) return;
				this.change(() => this.source.replaceSheet(editDropdown(this.source.sheet, list)));
				this.grid.activeInput?.focus({ preventScroll: true });
			},
		};
	}

	private async editDropdownList(list: SheetDropdown, add: boolean): Promise<void> {
		const version = this.source.version.get();
		const result = await this.instantiation.invokeFunction(editDropdownOptions, this.domNode, this.source.sheet, this.range, list, add);
		if (this.isDisposed) return;
		if (result) {
			if (this.source.version.get() !== version) {
				this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'sheetDropdownChanged' }, 'The sheet changed. Reopen the dropdown to edit it.'));
				return;
			}
			this.change(() => this.source.replaceSheet(editDropdown(this.source.sheet, list, result.list, result.renamed)));
		}
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private openDropdown(): void {
		if (this.source.sheet.protected) return;
		const { sheet } = this.source;
		let list = this.currentDropdown;
		if (!list) {
			const next = createDropdown(sheet, this.range, dropdownPresets.map(preset => preset.options));
			if (typeof next === 'string') {
				this.notifications.warn(dropdownErrors[next]);
				return;
			}
			this.change(() => this.source.replaceSheet(editDropdown(sheet, undefined, next)));
			list = next;
		}
		if (list.header && list.range.top === this.active.row) {
			void this.editDropdownList(list, false);
			return;
		}
		const anchor = this.grid.activeInput;
		if (!anchor) return;
		const cell = this.active;
		const current = list;
		showDropdown(this.menus, anchor, cellName(cell), current, this.raw, {
			...this.dropdownActions(),
			choose: (value, option) => {
				if (this.currentDropdown !== current || this.active !== cell) return;
				if (option) {
					const next = { ...current, options: [...current.options, option] };
					this.change(() => this.source.replaceSheet(editDropdown(sheet, current, next, undefined, { cell, value })));
				} else if (value !== this.raw) this.change(() => this.source.setCell(cell.row, cell.column, value));
				if (!current.multiple || option) anchor.focus({ preventScroll: true });
			},
			preset: options => {
				if (this.currentDropdown !== current) return;
				this.change(() => this.source.replaceSheet(editDropdown(sheet, current, { ...current, options })));
				this.openDropdown();
			},
		});
	}

	private async editNumber(type: NumberDialog): Promise<void> {
		const { sheet } = this.source;
		const version = this.source.version.get();
		const key = cellName(this.active);
		const current = sheet.numberFormats?.[key];
		const result = await this.instantiation.invokeFunction(editSheetNumber, this.domNode, type, this.source,
			this.grid.activeValue(), current?.kind === 'custom' ? current.pattern : undefined);
		if (!result || this.isDisposed) return;
		if (this.source.version.get() !== version || cellName(this.active) !== key) {
			this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'sheetNumberChanged' }, 'The sheet changed. Reopen the format menu.'));
			return;
		}
		if ('pattern' in result) this.setNumberFormat({ kind: 'custom', pattern: result.pattern });
		else if ('date' in result) {
			// Picking a date explicitly edits the active cell. Save the value and its style in one undo step.
			const rows = sheet.rows.map(row => row.slice());
			setTableCells(rows, this.active.row, this.active.column, [[result.date]]);
			const formats = { ...sheet.formats };
			formats[key] &= ~CellFormat.Percent;
			if (!formats[key]) delete formats[key];
			this.change(() => this.source.replaceSheet({ ...sheet, rows, formats, numberFormats: { ...sheet.numberFormats, [key]: { kind: 'date' } } }));
		} else if (result.locale !== this.source.locale || result.timeZone !== this.source.timeZone) {
			this.change(() => this.source.setNumberSettings(result));
		}
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private mixedNumbers(range: SheetRange, active: CellNumberFormat | undefined, percent: boolean): boolean {
		const { numberFormats, formats } = this.source.sheet;
		if (!this.multiple || !numberFormats && !Object.keys(formats).length) return false;
		for (let row = range.top; row <= range.bottom; row++) {
			for (let column = range.left; column <= range.right; column++) {
				const key = cellName({ row, column });
				if (!!(formats[key] & CellFormat.Percent) !== percent || !sameNumberFormat(numberFormats?.[key], active)) return true;
			}
		}
		return false;
	}

	private async openChart(type?: ChartType, current?: SheetChart): Promise<void> {
		const range = current?.range ?? chartRange(this.source.rows, this.range);
		const data = this.grid.readChart(range, type);
		const chart = current ?? this.grid.newChart(range, typeof data === 'string' ? type ?? 'bar' : data.type);
		if (!current && typeof data !== 'string') {
			this.saveChart(undefined, chart);
			return;
		}
		const version = this.source.version.get();
		const result = await this.instantiation.invokeFunction(editChart, this.domNode, chart, !current,
			next => this.grid.readChart(next.range, next.type));
		if (!result || this.isDisposed) return;
		if (this.source.version.get() !== version) {
			this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'chartChanged' }, 'The sheet changed. Reopen the chart to edit it.'));
			return;
		}
		this.saveChart(current, result);
	}

	private saveChart(current?: SheetChart, next?: SheetChart): void {
		const charts = [...this.source.sheet.charts ?? []];
		const index = current ? charts.indexOf(current) : charts.length;
		if (index < 0) return;
		if (next) charts[index] = next;
		else charts.splice(index, 1);
		this.change(() => this.source.setCharts(charts));
		if (next) this.grid.focusChart(next, !!current && (current.width !== next.width || current.height !== next.height));
		else this.grid.activeInput?.focus({ preventScroll: true });
	}

	private saveRules(rules: readonly ConditionalFormat[]): void {
		this.change(() => this.source.setConditionalFormats(rules));
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private async editRule(kind: ConditionalFormat['kind'], index?: number): Promise<void> {
		const version = this.source.version.get();
		const rules = [...this.source.sheet.conditionalFormats ?? []];
		const result = await this.instantiation.invokeFunction(editSheetRule, this.domNode, this.range, kind,
			index === undefined ? undefined : rules[index], range => this.grid.hasNumbers(range));
		if (!result || this.isDisposed) return;
		if (this.source.version.get() !== version) {
			this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'ruleChanged' }, 'The sheet changed. Reopen the rule to edit it.'));
			return;
		}
		if (index === undefined) rules.unshift(result);
		else rules[index] = result;
		this.saveRules(rules);
	}

	private setBorders(mode: BorderMode): void {
		const range = this.range;
		if (!this.fits(range.bottom, range.right)) return;
		const sheet = this.source.sheet;
		const next = withBorders(sheet, this.source.merges, range, mode, this.borderTool.stroke);
		if (next !== sheet) this.change(() => this.source.setFormats(next.formats, sheet.colors, next.borderStyles));
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private async customizeBorderColor(): Promise<void> {
		const color = await this.instantiation.invokeFunction(pickSheetColor, this.domNode, 'border', this.borderTool.stroke.color);
		if (!color || this.isDisposed) return;
		this.borderTool.stroke = { ...this.borderTool.stroke, color };
		this.updateToolbar();
	}

	private setColor(channel: keyof CellColors, color?: string): void {
		const sheet = this.source.sheet;
		const colors = { ...sheet.colors };
		this.formatSelection(key => {
			if (colors[key]?.[channel] === color) return false;
			const next = { ...colors[key] };
			if (color) next[channel] = color;
			else delete next[channel];
			if (next.text || next.fill) colors[key] = next;
			else delete colors[key];
			return true;
		}, () => this.source.setFormats(sheet.formats, colors));
	}

	private async customizeColor(channel: keyof CellColors): Promise<void> {
		const sheet = this.source.sheet;
		const selection = this.selectionName;
		const color = await this.instantiation.invokeFunction(pickSheetColor, this.domNode, channel, sheet.colors?.[cellName(this.active)]?.[channel]);
		if (color && !this.isDisposed && this.source.sheet === sheet && selection === this.selectionName) this.setColor(channel, color);
	}

	private merge(mode: MergeMode): void {
		const range = this.range;
		if (!this.fits(range.bottom, range.right)) return;
		const start = { row: range.top, column: range.left };
		this.selectedLine = undefined;
		this.activeCell.set(start);
		this.end = mode === 'all' ? start : { row: range.bottom, column: range.right };
		this.change(() => this.source.merge(range, mode));
		this.end = this.source.merges.anchor(this.end);
		this.update(start);
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	static registerActions(): void {
		registerWorkbenchContribution('sessions.sheets.toolbar', WorkbenchPhase.BlockRestore, accessor => {
			const views = accessor.get(IActionViewItemService);
			const store = new DisposableStore();
			for (const { name, submenu } of formatItems) {
				store.add(views.register(Menus.ArtifactFloatingToolbar, submenu, (_action, options: MenuActionViewItemOptions) => {
					const editor = options.actionContext;
					if (!(editor instanceof SheetEditorWidget)) return undefined;
					const menu = editor.formatting?.[name];
					if (!menu) return undefined;
					if (options.submenuOptions) return getSheetMenuItem(menu, options);
					return new DropdownMenuActionViewItem(menu, menu.actions, editor.dropdown, {
						...options, iconOnly: true, indicator: menu.options.indicator ?? 'visible', compactIndicator: true, buttonClassName: menu.options.buttonClassName,
					});
				}));
			}
			return store;
		});
		function register(desc: IAction2Options, run: (editor: SheetEditorWidget) => unknown): void {
			registerAction2(class extends Action2 {
				constructor() { super(desc); }
				override run(accessor: ServicesAccessor, editor?: unknown) {
					if (!editor && desc.keybinding) {
						const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement | null;
						if (focused) editor = ArtifactDraftEditor.getFocused(focused)?.editorWidget;
					}
					if (editor instanceof SheetEditorWidget && !editor.isDisposed && !editor.filterViews.active && editor.scope.contextMatchesRules(desc.precondition)) return run(editor);
					return undefined;
				}
			});
		}
		for (const [axis, id] of [['rows', rowsMenu], ['columns', columnsMenu]] as const) {
			for (const [order, command] of tableInsertCommands[axis].entries()) {
				register({
					...command, menu: { id, group: 'navigation', order },
					precondition: ContextKeyExpr.equals('sessions.' + command.id + '.enabled', true),
				}, editor => editor.lines[axis].actions[order].run());
			}
		}
		const menu = (group: string, order: number, when = editing) => ({ id: Menus.ArtifactFloatingToolbar, group, order, when });
		register({
			id: 'sheet.undo', title: localize({ bundle: 'ash.artifacts', key: 'undoSheet' }, 'Undo'), icon: Lxicon.redo,
			menu: menu('navigation_1', 0, sheet), precondition: canUndo.isEqualTo(true),
			keybinding: { primary: Keybinding.single(logicalKey('z', { primaryKey: true })), when: dynamicFocus.isEqualTo(true), priority: 1000 },
		}, editor => editor.restore(editor.undo, editor.redo));
		register({
			id: 'sheet.redo', title: localize({ bundle: 'ash.artifacts', key: 'redoSheet' }, 'Redo'), icon: Lxicon.redo,
			menu: menu('navigation_1', 1, sheet), precondition: canRedo.isEqualTo(true),
			keybinding: {
				primary: Keybinding.single(logicalKey('z', { primaryKey: true, shiftKey: true })),
				secondary: [Keybinding.single(logicalKey('y', { primaryKey: true }))], when: dynamicFocus.isEqualTo(true), priority: 1000
			},
		}, editor => editor.restore(editor.redo, editor.undo));
		for (const [order, [name, icon, flag]] of formats.entries()) {
			register({
				id: 'sheet.' + name, title: cellFormatLabels.get(flag)!, icon, menu: menu('navigation_2', order),
				precondition: editing, toggled: ContextKeyExpr.equals('sessions.sheet.' + name, true)
			}, editor => editor.format(flag));
		}
		register({
			id: 'sheet.dropdown', title: dropdownLabel, icon: Lxicon.dropdown, menu: menu('navigation_4', 6),
			precondition: editing, toggled: hasDropdown.isEqualTo(true)
		}, editor => editor.openDropdown());
		register({
			id: 'sheet.ask', title: localize({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), icon: Lxicon.chatSession,
			menu: menu('navigation_4', 7, ContextKeyExpr.and(sheet, askAvailable.isEqualTo(true))), precondition: askAvailable.isEqualTo(true)
		}, editor => editor.ask());
		register({
			id: 'sheet.deleteRow', title: localize({ bundle: 'ash.artifacts', key: 'deleteRow' }, 'Delete row'), icon: Lxicon.deleteRow,
			menu: menu('more_2', 0), precondition: canDeleteRow.isEqualTo(true), destructive: true
		}, editor => editor.lines.deleteRow.run());
		register({
			id: 'sheet.deleteColumn', title: localize({ bundle: 'ash.artifacts', key: 'deleteColumn' }, 'Delete column'), icon: Lxicon.deleteColumn,
			menu: menu('more_2', 1), precondition: canDeleteColumn.isEqualTo(true), destructive: true
		}, editor => editor.lines.deleteColumn.run());
	}

	private textMenu(icon?: Icon): ToolBarMenu {
		return new ToolBarMenu('sheet.underline.menu', localize({ bundle: 'ash.artifacts', key: 'sheetTextFormatting' }, 'Text formatting'), this.textActions, icon);
	}

	private updateToolbar(): void {
		const key = cellName(this.active);
		const flags = this.source.sheet.formats[key] ?? 0;
		const colors = this.source.sheet.colors?.[key];
		const canAsk = this.config.getValue<boolean>(ChatAIDisabledSettingId) !== true;
		const range = this.range;
		const across = range.left !== range.right, down = range.top !== range.bottom;
		const merged = this.source.merges.intersects(range);
		const inner = innerBorders(this.source.merges, range);
		const dropdown = this.currentDropdown;
		const spec = this.source.sheet.numberFormats?.[key];
		const percent = !!(flags & CellFormat.Percent);
		const mixed = this.mixedNumbers(range, spec, percent);
		const sample = mixed || spec && !('decimals' in spec) ? '' : this.grid.numberSample();
		const precision = mixed ? undefined : decimalFormat(spec, sample, percent);
		const current = mixed ? undefined : spec ?? (percent ? precision ?? { kind: 'percent' as const, decimals: 0 } : undefined);
		const { locale, timeZone } = this.source;
		const state = JSON.stringify([flags, colors, canAsk, this.source.sheet.protected, this.undo.length > 0, this.redo.length > 0, across, down, merged,
			inner.horizontal, inner.vertical, this.source.sheet.gridlines, this.borderTool.stroke, current, precision, !!sample, mixed, locale, timeZone, !!dropdown]);
		const rules = this.source.sheet.conditionalFormats;
		this.scope.bufferChangeEvents(() => {
			for (const action of [...this.lines.rows.actions, ...this.lines.columns.actions]) {
				this.scope.setContext('sessions.' + action.id + '.enabled', action.enabled);
			}
			this.scope.setContext(canDeleteRow.key, this.lines.deleteRow.enabled);
			this.scope.setContext(canDeleteColumn.key, this.lines.deleteColumn.enabled);
		});
		if (state === this.toolbarState && this.toolbarRules === rules) return;
		this.toolbarRules = rules;
		this.toolbarState = state;
		const action = (id: string, label: string, icon: Icon | undefined, run: () => unknown, enabled = true): IToolBarAction =>
			({ id: 'sheet.' + id, label, tooltip: label, icon, enabled, run });
		const ask = canAsk ? action('ask', localize({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), Lxicon.chatSession, () => this.ask()) : undefined;
		const updateContext = () => this.scope.bufferChangeEvents(() => {
			this.scope.setContext(editable.key, !this.source.sheet.protected);
			this.scope.setContext(askAvailable.key, canAsk);
			this.scope.setContext(canUndo.key, !!this.undo.length);
			this.scope.setContext(canRedo.key, !!this.redo.length);
			this.scope.setContext(hasDropdown.key, !!dropdown);
			for (const [name, , flag] of formats) this.scope.setContext('sessions.sheet.' + name, !!(flags & flag));
		});
		if (this.source.sheet.protected) {
			this.textActions = [];
			this.contextActions = { ask };
			this.formatting = undefined;
			updateContext();
			return;
		}
		const format = (id: string, icon: Icon | undefined, flag: CellFormat): IToolBarAction =>
			({ ...action(id, cellFormatLabels.get(flag)!, icon, () => this.format(flag)), checked: !!(flags & flag) });
		const horizontal = flags & CellFormat.Alignment;
		const vertical = (flags & CellFormat.VerticalAlignment) || CellFormat.Top;
		const align = (id: string, icon: Icon, flag: CellFormat): IToolBarAction => {
			const isVertical = !!(flag & CellFormat.VerticalAlignment);
			const axis = isVertical ? CellFormat.VerticalAlignment : CellFormat.Alignment;
			return { ...action(id, cellFormatLabels.get(flag)!, icon, () => this.format(flag, axis)), checked: (isVertical ? vertical : horizontal) === flag };
		};
		const alignment = new ToolBarMenu('sheet.align', localize({ bundle: 'ash.artifacts', key: 'align' }, 'Align'), [
			align('left', Lxicon.alignLeft, CellFormat.Left),
			align('center', Lxicon.alignCenter, CellFormat.Center),
			align('right', Lxicon.alignRight, CellFormat.Right),
			align('automatic', Lxicon.alignAutomatic, CellFormat.Automatic),
			new Separator(),
			align('top', Lxicon.alignTop, CellFormat.Top),
			align('middle', Lxicon.alignMiddle, CellFormat.Middle),
			align('bottom', Lxicon.alignBottom, CellFormat.Bottom),
			new Separator(),
			...sheetTextMenus(flags, (value, mask) => this.format(value, mask)),
			new SubmenuAction('sheet.merge', localize({ bundle: 'ash.artifacts', key: 'merge' }, 'Merge'), [
				action('mergeAll', localize({ bundle: 'ash.artifacts', key: 'mergeAll' }, 'All'), Lxicon.square, () => this.merge('all'), across || down),
				action('mergeHorizontal', localize({ bundle: 'ash.artifacts', key: 'mergeHorizontal' }, 'Horizontally'), Lxicon.splitVertical, () => this.merge('horizontal'), across),
				action('mergeVertical', localize({ bundle: 'ash.artifacts', key: 'mergeVertical' }, 'Vertically'), Lxicon.splitHorizontal, () => this.merge('vertical'), down),
				action('unmerge', localize({ bundle: 'ash.artifacts', key: 'unmerge' }, 'Unmerge'), Lxicon.unmergeCells, () => this.merge('unmerge'), merged),
			], Lxicon.mergeCells),
		], horizontal === CellFormat.Center ? Lxicon.alignCenter : horizontal === CellFormat.Right ? Lxicon.alignRight : Lxicon.alignLeft);
		this.textActions = sheetTextActions(flags, (value, mask) => this.format(value, mask));
		const [underline, strikethrough, clearFormatting] = this.textActions;
		const tools = this.toolbar.element;
		tools.style.setProperty('--ash-sheet-current-text', colors?.text ?? '');
		tools.style.setProperty('--ash-sheet-current-fill', colors?.fill ?? '');
		tools.classList.toggle('has-fill', !!colors?.fill);
		const colorMenu = (channel: keyof CellColors) => new SheetColorMenu(channel, colors?.[channel]?.toLowerCase(),
			color => this.setColor(channel, color), () => this.customizeColor(channel));
		const bold = { ...format('bold', Lxicon.bold, CellFormat.Bold), keybinding: boldKey };
		const italic = { ...format('italic', Lxicon.italic, CellFormat.Italic), keybinding: italicKey };
		const conditional = sheetRuleMenu(rules ?? [], (kind, index) => this.editRule(kind, index), next => this.saveRules(next));
		this.contextActions = {
			ask,
			editing: { conditional, formatting: [bold, italic, underline, strikethrough], clearFormatting },
		};
		this.formatting = {
			align: alignment,
			textColor: colorMenu('text'),
			fillColor: colorMenu('fill'),
			borders: sheetBorderMenu({
				...inner, tool: this.borderTool, gridlines: this.source.sheet.gridlines !== false,
				toggleGridlines: () => {
					this.change(() => this.source.toggleGridlines());
					this.grid.activeInput?.focus({ preventScroll: true });
				},
				customize: () => this.customizeBorderColor(),
				apply: mode => this.setBorders(mode),
			}),
			conditionalFormat: conditional,
			chart: sheetChartMenu(type => this.openChart(type), canAsk ? request => this.ask(request) : undefined),
			numberFormat: sheetNumberMenu({
				current, mixed, precision, hasNumbers: !!sample && !dropdown, locale, timeZone, sample: () => this.grid.numberSample(),
				dropdown: dropdown ? dropdownCommands(this.dropdownActions()) : undefined,
				apply: (spec, keepOpen) => this.setNumberFormat(spec, keepOpen), edit: type => this.editNumber(type),
				ask: canAsk ? request => this.ask(request) : undefined,
			}),
		};
		updateContext();
		if (this.toolbar.actions instanceof MenuWorkbenchToolBar) this.toolbar.actions.refresh();
	}

	private async ask(request = ''): Promise<void> {
		const selection = this.source.sheet.name + '!' + this.selectionName;
		const text = this.selectionText();
		await this.entries.setConversationVisible(true);
		if (!this.isDisposed) await this.chats.appendToActiveDraft(selection + '\n' + (text ? text + '\n' : '') + request);
	}

	private createLineActions(): SheetLineActions {
		const { source } = this;
		const insert = tableInsertActions(source, () => this.active, (axis, index) => {
			const next = { ...this.active, [axis]: index };
			this.change(() => source.insertLine(axis, index));
			this.select(next);
		}, () => this.range);
		const remove = (axis: keyof CellAddress, label: string, icon: Icon): IAction => {
			const enabled = () => {
				const length = axis === 'row' ? source.rows.length : source.columnCount;
				return !source.sheet.protected && length > 1 && this.active[axis] < length;
			};
			return {
				id: axis === 'row' ? 'sheet.deleteRow' : 'sheet.deleteColumn', label, icon, tooltip: '', destructive: true,
				get enabled() { return enabled(); },
				run: () => {
					if (!enabled()) return;
					this.change(() => axis === 'row' ? source.deleteRow(this.active.row) : source.deleteColumn(this.active.column));
					this.focus();
				},
			};
		};
		return {
			...insert,
			deleteRow: remove('row', localize({ bundle: 'ash.artifacts', key: 'deleteRow' }, 'Delete row'), Lxicon.deleteRow),
			deleteColumn: remove('column', localize({ bundle: 'ash.artifacts', key: 'deleteColumn' }, 'Delete column'), Lxicon.deleteColumn),
		};
	}

	private async importSheet(source: SheetImportSource): Promise<void> {
		const sheet = this.source.sheet;
		try {
			const result = await this.instantiation.invokeFunction(pickWorksheets, this.domNode.ownerDocument, this.imports.signal, source);
			if (!result || this.isDisposed || this.source.sheet !== sheet) return;
			if (result.worksheets) {
				this.changeWorkbook(() => this.source.appendWorksheets(result.worksheets.map(item => item.sheet)));
				this.notifications.notify(excelImportNotice(result.worksheets, result.extension));
			} else {
				this.changeWorkbook(() => this.source.addSheet(result.rows));
				this.notifications.info(localize({ bundle: 'ash.artifacts', key: 'csvImported' }, 'Imported CSV into “{0}” ({1} × {2}).', this.source.sheet.name, result.rows.length, result.rows[0].length));
			}
			this.select(origin);
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(error instanceof Error ? error : String(error));
		}
	}

	private async addDynamic(): Promise<void> {
		const source = this.source.sheet;
		const version = this.source.version.get();
		const selection = this.multiple ? this.range : { top: 0, left: 0, bottom: source.rows.length - 1, right: this.source.columnCount - 1 };
		const result = await this.instantiation.invokeFunction(createDynamicSheet, this.domNode, source, selection, this.active,
			this.config.getValue<boolean>(ChatAIDisabledSettingId) !== true);
		if (!result || this.isDisposed) return;
		if (version !== this.source.version.get()) {
			this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'dynamicChanged' }, 'The source changed. Select the data again to create a dynamic sheet.'));
			return;
		}
		this.changeWorkbook(() => this.source.appendWorksheet(result.sheet));
		const output = result.sheet.dynamic?.result;
		this.select(output ? parseAddress(output)! : origin);
		if (result.ask) {
			const prompt = localize({ bundle: 'ash.artifacts', key: 'dynamicPrompt' },
				'Build a scenario model in “{0}” using the copy of {1}. Put adjustable numbers in labeled cells and reference them in a formula on this sheet.',
				result.sheet.name, source.name + '!' + rangeLabel(result.range));
			await this.entries.setConversationVisible(true);
			if (this.isDisposed || this.source.sheet !== result.sheet) return;
			const rows = this.source.exportText();
			await this.chats.appendToActiveDraft(prompt + (rows.length <= 8192 ? '\n' + rows : '') + '\n');
		}
	}

	layout(): void { this.grid.render(); }
	setTitle(title: string): void {
		this.domNode.setAttribute('aria-label', title);
		this.grid.element.setAttribute('aria-label', title);
	}
	focus(): void {
		if (this.filterViews.active) this.filterViews.focus();
		else this.select(this.active);
	}
	getAccessibilityHelp(): string {
		if (this.filterViews.active) return localize({ bundle: 'ash.artifacts', key: 'filterViewHelp' }, 'This view is read-only. Use the arrow keys to move and Shift with the arrow keys to select visible cells. Press Escape to return to the worksheet.');
		return localize({ bundle: 'ash.artifacts', key: 'sheetHelp' }, 'Use the arrow keys, Enter and Tab to move between cells. Shift with an arrow extends the selection. Shift+Tab in the first column moves to the formula bar. Type to replace a cell or press F2 to edit it. Escape cancels typing. In Go to cell, enter an address, range or name and press Enter. Press Down Arrow to open Named ranges. Formulas start with = and can use A1 references and names on this sheet. Choose Functions to browse by category, or type a function or range name and use the arrow keys and Enter to insert it. The current argument is highlighted. Click a cell or drag across a range to insert a reference. Leave space for functions that return multiple cells. Paste tab-separated rows to fill a range. Drag the fill handle or use Ctrl or Command with D to fill down or R to fill right. Use the arrow beside Underline to toggle underline or strikethrough, or to clear formatting without changing cell contents. Text color and Fill color apply to the selection. Choose Automatic or No fill to reset each color. In Borders, choose a color and line style, then select the edges to draw. Show gridlines controls the current sheet without affecting borders. Conditional formatting highlights cells or draws color scales and data bars based on values. Use Show rules to edit, reorder or remove rules. The first matching rule wins. Choose Chart to plot a range. Use the arrow keys on the chart title to move it or on the resize handle to resize it. Press Enter to edit or Delete to remove the chart. Number format changes how selected values are displayed. Search by name, currency code or format pattern. Pick a date replaces the active cell value. Use Dropdown to add a list to the selection. Space or Alt+Down opens the options. In Edit options, Alt+Up or Alt+Down moves an option. Removing a dropdown keeps its values. Use Align to set horizontal and vertical alignment, font size and text wrapping. Its Merge submenu combines cells across a selection, by row, or by column. Unmerge restores the hidden values. Drag the bottom edge of a row number to set the row height, or use the Up and Down arrow keys on the row separator. Double-click the separator to restore automatic height. Right-click a cell, row number or column heading, or press Shift+F10 for selection actions. In More Actions, insert a row above or below the selection, insert a column to the left or right, or delete the active row or column. Use Add sheet or Shift+F11 to create a blank sheet. The arrow next to Add sheet imports Excel or CSV, creates a dynamic sheet or restores hidden sheets. On a dynamic sheet, adjust numeric inputs with the arrow keys on a slider. Choose the result to inspect its formula or reset inputs to restore their original values. Select a worksheet tab to switch sheets. Double-click the tab or choose Rename Sheet from its menu to edit the name in place. Press Enter to save or Escape to cancel. Right-click a tab or press Shift+F10 to duplicate, protect, hide, rename, color or delete the sheet. Protected sheets are read-only until unprotected. Export CSV in the artifact menu exports the current sheet. Changes save automatically.');
	}
	getAccessibleContent(): string {
		const text = this.filterViews.active ? this.filterViews.text() : this.source.rows.map(row => row.join('\t')).join('\n');
		return this.source.sheet.name + '\n' + text;
	}
}

SheetEditorWidget.registerActions();
