import { IArtifactDraftService } from '../../artifact/common/artifactDraftService.js';
import { cellRange, type MergeMode, type SheetRange, rangeLabel, cellName, fitsSheet, parseAddress } from '../common/sheetRanges.js';
import { sheetShareSource } from './sheetShare.js';
import './sheetEditorWidget.css';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { matchesResolvedChord } from '../../../../base/common/keybindings.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { ArtifactLinkSelection, ArtifactLocation } from '../../artifact/browser/artifactLinkCommands.js';
import { isArtifactEmailLink, isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { resolveSheetLocation, sheetHref, type SheetLocation } from '../common/sheetLinks.js';
import { sheetCellLinked, sheetLinkFocus, sheetSingleCell, historyFocus, filterViewActive, formattingFocus, resolveSheetSubmenu, setSheetMenuTarget, filterViewsCommand, sheetNavigationToolbar } from './sheetActions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { EditorFooterControl } from '../../../../workbench/browser/parts/editor/editorFooterControl.js';
import type { CommentTarget } from '../../../../workbench/contrib/comments/common/resourceComments.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { ArtifactDraftWidget } from '../../artifact/browser/artifactDraftEditor.js';
import { appendArtifactToChatDraft } from '../../artifact/browser/artifactConversationActions.js';
import { ArtifactComments } from '../../artifact/browser/artifactComments.js';
import type { ArtifactEditorToolbar } from '../../artifact/browser/artifactEditorToolbar.js';
import { ArtifactContextMenu } from '../../artifact/browser/artifactContextMenu.js';
import { chartRange, type ChartType, type SheetChart } from '../common/sheetCharts.js';
import type { ConditionalFormat } from '../common/conditionalFormats.js';
import { createDropdown, editDropdown, dropdownAt, type SheetDropdown } from '../common/sheetDropdowns.js';
import { sameNumberFormat, type CellNumberFormat, CellFormat, type CellColors, withBorders, type BorderMode } from '../common/sheetFormats.js';
import { selectionText, setTableCells, type CellAddress } from '../common/sheetCells.js';
import { SheetBlock, SheetPaste } from '../common/sheetFill.js';
import type { SheetCellSnapshot, WorkbookModel } from '../common/workbookModel.js';
import { cellProtected, isProtected, type Worksheet } from '../common/worksheet.js';
import { getColumnName } from '../../../common/delimitedText.js';
import { dropdownErrors, dropdownPresets, editDropdownOptions, showDropdown, type DropdownActions } from './sheetDropdownActions.js';
import { createDynamicSheet, DynamicSheetPanel } from './dynamicSheetPanel.js';
import { editChart } from './sheetChartActions.js';
import { pickSheetColor } from './sheetColorMenu.js';
import { getSheetContextMenuItem, SheetToolbar } from './sheetToolbar.js';
import { sheetMenuOptions } from './sheetMenu.js';
import { SheetFilterViews } from './sheetFilterViews.js';
import { SheetFormulaBar, type FormulaBarHost } from './sheetFormulaBar.js';
import { SheetGrid, cellAddress, headerAxis } from './sheetGrid.js';
import type { SheetWorkerStartup } from './sheetWorkerClient.js';
import { excelImportNotice, pickWorksheets, type SheetImportSource } from './sheetImport.js';
import { editSheetNumber, type NumberDialog } from './sheetNumberActions.js';
import { editSheetRule } from './sheetRuleActions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { commentKey, type ArtifactClipboardOperation } from '../../artifact/browser/artifactContextActions.js';
import { SheetTabs } from './sheetTabs.js';

const origin = { row: 0, column: 0 };

export class SheetEditorWidget extends Disposable implements ArtifactDraftWidget {
	readonly shareSource;
	readonly domNode: HTMLElement;
	readonly linkLabel = observableValue<string | undefined>(this, undefined);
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
	readonly formulaBar: SheetFormulaBar;
	readonly filterViews: SheetFilterViews;
	readonly scope: IContextKeyService;
	readonly toolbar: SheetToolbar;
	readonly comments: ArtifactComments;
	private readonly contextMenu: ArtifactContextMenu;
	private readonly undoStack: (string | SheetCellSnapshot)[] = [];
	private readonly redoStack: (string | SheetCellSnapshot)[] = [];
	private localEdit = false;

	constructor(
		document: Document, title: string, readonly source: WorkbookModel, header: ArtifactEditorToolbar,
		worker: SheetWorkerStartup, readonly showVersions: () => Promise<void>,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IConfigurationService private readonly config: IConfigurationService,
	) {
		super();
		this.shareSource = sheetShareSource(instantiation, source, () => !this.isDisposed);
		this.domNode = h(document, 'section', { className: 'ash-sheets-editor', attributes: { 'data-artifact-mode': 'sheet' } });
		this._register(toDisposable(() => this.domNode.remove()));
		const bar = h(document, 'div', { className: 'ash-sheet-bar' });
		const scope = this.scope = this._register(contextKeys.createScoped(this.domNode));
		ArtifactKindContext.bindTo(scope).set('sheet');
		const scoped = this._register(instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
		this._register(scope.createScoped(bar));
		const navigation = h(document, 'div', { className: 'ash-sheet-navigation' });
		bar.append(navigation);
		const filtering = filterViewActive.bindTo(scope);
		const headerFiltering = filterViewActive.bindTo(header.scope);
		this._register(toDisposable(() => headerFiltering.reset()));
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
				this.formulaBar.setVisible(!active);
				this.comments.setVisible(!active);
				filtering.set(active);
				headerFiltering.set(active);
				tabs.setReadOnly(active);
			},
			focus: () => this.grid.activeInput?.focus({ preventScroll: true }),
		}));
		this._register(scoped.createInstance(MenuWorkbenchToolBar, navigation, sheetNavigationToolbar, {
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'sheetNavigation' }, 'Sheet navigation'),
			contextKeyService: scope, actionContext: this, menuOptions: { shouldForwardArgs: true },
			highlightToggledItems: true, iconOnly: true,
			actionViewItemProvider: (action, options) => action.id === filterViewsCommand ? this.filterViews.createMenuItem(action, options) : undefined,
		} satisfies IMenuWorkbenchToolBarOptions));
		this.grid = this._register(new SheetGrid(document, source, config, {
			worker,
			createCommentPin: (parent, key) => this.comments.createPin(parent, anchor => {
				if (this.select(parseAddress(key)!)) this.comments.open(this.commentTarget(this.source.activeSheet, key), anchor);
			}),
			calculated: () => this.updateToolbar(),
			resizeColumn: (column, width) => this.change(() => source.setColumnWidth(column, width)),
			resizeRow: (row, height) => this.change(() => source.setRowHeight(row, height)),
			changeChart: (chart, action) => {
				if (action === 'edit') void this.openChart(chart.type, chart);
				else this.saveChart(chart, action === 'remove' ? undefined : action);
			},
		}));
		this.formulaBar = this._register(scoped.createInstance(SheetFormulaBar, document, source, this.grid, {
			selection: () => this.range,
			navigate: target => this.navigate(target),
			change: run => this.change(run),
			focusGrid: () => this.grid.activeInput?.focus({ preventScroll: true }),
			cancelEdit: () => this.cancelEdit(),
		} satisfies FormulaBarHost));
		bar.append(this.formulaBar.element);
		this.setTitle(title);
		const tabRow = h(document, 'div', { className: 'ash-sheet-footer' });
		const tabs = this._register(instantiation.createInstance(SheetTabs, tabRow, source, {
			activate: (index: number) => this.activateSheet(index),
			change: (run: () => void) => this.changeWorkbook(run),
			focusGrid: () => this.focus(),
			importSheet: (source: SheetImportSource) => this.importSheet(source),
			addDynamic: () => this.addDynamic(),
			copyLocation: (sheet: Worksheet) => this.instantiation.get(ICommandService).executeCommand('sheet.copyLocationLink', this, sheet),
		}));
		const tools = h(document, 'div', { className: 'ash-sheet-tools' });
		this.toolbar = this._register(scoped.createInstance(SheetToolbar, tools, this));
		this.contextMenu = this._register(scoped.createInstance(ArtifactContextMenu, {
			...sheetMenuOptions,
			getActionsContext: () => this,
			getMenuActionViewItem: getSheetContextMenuItem,
		}));
		this._register(toDisposable(() => this.imports.abort()));
		this.dynamic = this._register(new DynamicSheetPanel(document, source, {
			display: (at, calculation) => this.grid.displayCell(at, calculation),
			select: at => this.select(at),
			change: (run, adjusting) => this.change(run, adjusting),
			finish: () => this.finishEdit(),
		}));
		this.domNode.append(this.grid.element, tools, this.formulaBar.names.element, this.dynamic.element);
		this._register(new EditorFooterControl(this.domNode, tabRow));
		for (const target of [this.dynamic.element, this.formulaBar.input, tools]) {
			const targetScope = this._register(scope.createScoped(target));
			historyFocus.bindTo(targetScope).set(true);
			if (target === this.formulaBar.input) formattingFocus.bindTo(targetScope).set(true);
		}
		this.comments = this._register(new ArtifactComments(this.domNode, {
			title: () => this.domNode.getAttribute('aria-label') ?? '',
			list: () => source.sheets.flatMap((sheet, index) => sheet.hidden ? [] :
				Object.keys(sheet.comments ?? {}).map(key => this.commentTarget(index, key))),
			surface: () => this.grid.element,
			onReviewChange: active => { if (active) this.finishEdit(); },
			commentAt: event => {
				if (event) {
					const cell = cellAddress((event.target as Element).closest('.ash-sheet-cell')?.querySelector('textarea') ?? null);
					if (!cell || !this.select(cell)) return;
				}
				this.comment();
			},
			reveal: target => {
				const [index, key] = target.id.split(':');
				this.activateSheet(Number(index));
				this.select(parseAddress(key)!);
				return this.grid.activeInput;
			},
			write: (target, thread) => {
				const [index, key] = target.id.split(':');
				if (source.activeSheet !== Number(index) || cellProtected(source.sheet, parseAddress(key)!)) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
				const comments = { ...source.sheet.comments };
				if (thread) comments[key] = thread;
				else delete comments[key];
				this.change(() => source.setComments(comments));
			},
			togglePins: visible => this.grid.element.classList.toggle('hide-comment-pins', !visible),
			focus: () => this.focus(),
		}, instantiation));
		header.domNode.prepend(bar);
		this.comments.bindToolbar(header);
		this._register(toDisposable(() => bar.remove()));
		for (const element of [this.domNode, header.domNode]) {
			this._register(addDisposableListener(element, 'keydown', event => {
				if (event.isComposing || event.defaultPrevented || !matchesResolvedChord(SheetTabs.addKey.chords[0], event)) return;
				if (element === header.domNode && !bar.contains(event.target as Node) && !this.comments.element.contains(event.target as Node)) return;
				stopEvent(event);
				if (!event.repeat && !this.filterViews.active) tabs.addBlank();
			}));
		}
		this.listen();
		this._register(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) this.updateToolbar(); }));
		this._register(autorun(reader => {
			source.version.read(reader);
			this.paste.modelChanged();
			this.filterViews.refresh();
			this.comments.hide();
			const reset = this.current !== source.sheet;
			if (!this.localEdit) {
				this.formulaBar.clearReferences();
				this.undoStack.length = this.redoStack.length = 0;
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
			this.formulaBar.names.refresh();
			tabs.update();
			this.update();
		}));
	}

	get canComment(): boolean {
		return !this.selectionProtected || !!this.source.sheet.comments?.[cellName(this.active)];
	}

	comment(): void {
		if (!this.canComment) return;
		const target = this.commentTarget(this.source.activeSheet, cellName(this.active));
		this.comments.open(target, this.grid.activeInput ?? this.comments.element);
	}

	private captureLinkSelection() {
		const { source, active, end, selectedLine } = this;
		const version = source.version.get();
		return {
			identity: { type: source.kind, id: source.id },
			anchor: this.grid.activeInput,
			isCurrent: () => !this.isDisposed && this.domNode.isConnected && !this.filterViews.active &&
				version === source.version.get() && this.active === active && this.end === end && this.selectedLine === selectedLine,
			focus: () => this.grid.activeInput?.focus({ preventScroll: true }),
		};
	}

	linkSelection(): ArtifactLinkSelection {
		const at = this.active;
		const raw = this.raw;
		return {
			...this.captureLinkSelection(),
			href: this.source.sheet.links?.[cellName(at)],
			suggestedHref: isArtifactWebLink(raw) || isArtifactEmailLink(raw) ? raw : undefined,
			setLink: href => this.change(() => this.source.setLink(at, href)),
		};
	}

	location(tab?: unknown): ArtifactLocation | undefined {
		const sheet = tab === undefined ? this.source.sheet : this.source.sheets.find(item => item === tab);
		if (!sheet || sheet.hidden) return;
		const range = tab === undefined ? this.range : undefined;
		const named = range && sheet.namedRanges?.find(item => rangeLabel(item.range) === rangeLabel(range));
		const current = sheetHref({ sheet, range, named });
		return {
			...this.captureLinkSelection(), current,
			placeholder: localize('sessions.artifacts.links.goToCells', 'Enter a sheet, cell, range or name'),
			prepareCopy: () => {
				this.localEdit = true;
				try { this.source.saveLocation(current); } finally { this.localEdit = false; }
			},
		};
	}

	revealLocation(href: string): boolean {
		const location = resolveSheetLocation(this.source.sheets, href);
		if (!location || this.isDisposed) return false;
		this.navigate(location);
		return true;
	}

	private navigate({ sheet, range }: SheetLocation): void {
		if (range && !fitsSheet(sheet, range.bottom, range.right)) {
			status(localize({ bundle: 'ash.artifacts', key: 'sheetLimit' }, 'This range exceeds the worksheet size limit.'));
			return;
		}
		if (sheet.hidden || !this.source.sheets.includes(sheet)) return;
		if (this.filterViews.active) this.filterViews.exit(false);
		this.finishEdit();
		if (sheet !== this.source.sheet) this.activateSheet(this.source.sheets.indexOf(sheet));
		if (range) this.selectRange(range);
		else this.select(origin);
	}

	toggleCellProtection(): void {
		this.change(() => this.source.toggleCellProtection(this.range));
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	canFreeze(rows: number, columns: number): boolean {
		return this.grid.canFreeze(rows, columns);
	}

	freeze(rows: number, columns: number): void {
		if (!this.canFreeze(rows, columns)) return;
		this.change(() => this.source.setFrozen(rows, columns));
		this.update(this.active);
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private commentTarget(index: number, key: string): CommentTarget {
		const sheet = this.source.sheets[index];
		const { row, column } = parseAddress(key)!;
		return {
			id: index + ':' + key, label: sheet.name + '!' + key, detail: sheet.rows[row]?.[column],
			thread: sheet.comments?.[key], readOnly: cellProtected(sheet, { row, column }),
		};
	}

	hideMenus(): void {
		this.filterViews.hide();
		this.formulaBar.hideMenus();
		this.comments.hide();
		this.contextMenu.hide();
		this.toolbar.hide();
	}

	private activateSheet(index: number): void {
		this.localEdit = true;
		try { this.source.selectSheet(index); } finally { this.localEdit = false; }
	}

	get range(): SheetRange {
		// A header selects the whole line visually. Data operations use only its stored extent.
		if (this.selectedLine === 'row') return { top: this.active.row, bottom: this.active.row, left: 0, right: this.source.columnCount - 1 };
		if (this.selectedLine === 'column') return { top: 0, bottom: this.source.rows.length - 1, left: this.active.column, right: this.active.column };
		return this.source.merges.expand(cellRange(this.active, this.end));
	}
	get selectionProtected(): boolean { return isProtected(this.source.sheet, this.range); }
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
		this.contextMenu.hide();
		const formulaDraft = this.typing && this.formulaBar.input.ownerDocument.activeElement === this.formulaBar.input && this.raw.startsWith('=');
		this.grid.update(this.active, this.range, this.editing || formulaDraft, reveal, this.selectedLine);
		this.dynamic.update(this.active);
		this.formulaBar.update(this.addressLabel, this.raw, this.selectionProtected);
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
		this.finishEdit();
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

	private finishEdit(): void {
		if (this.typing) this.source.finishEdit();
		this.editing = this.typing = false;
	}

	private changeWorkbook(run: () => void, typing = false, cells?: SheetRange): void {
		if (this.filterViews.active) return;
		if (!typing || !this.typing) {
			// Links can be removed by a blank paste. Dynamic inputs also change
			// metadata outside the rectangle. Keep full snapshots for those edits.
			this.undoStack.push(cells && !this.source.sheet.links && !this.source.sheet.dynamic
				? this.source.captureCells(cells) : JSON.stringify(this.source.content));
			// Bound retained snapshots for larger imported sheets.
			let retained = 0;
			for (let i = this.undoStack.length - 1; i >= 0; i--) {
				retained += this.undoStack[i].length;
				if (i < this.undoStack.length - 40 || retained > 8_000_000 && i < this.undoStack.length - 1) {
					this.undoStack.splice(0, i + 1);
					break;
				}
			}
		}
		this.typing = typing;
		this.redoStack.length = 0;
		this.localEdit = true;
		try { run(); } finally { this.localEdit = false; }
		const input = this.grid.activeInput;
		if (!typing && !this.editing && input && input === this.domNode.ownerDocument.activeElement) {
			// The focused cell is already visible. select() also scrolls it
			// into view, forcing synchronous layout after the grid update.
			input.setSelectionRange(0, input.value.length);
		}
	}

	undo(): void { this.restore(this.undoStack, this.redoStack); }
	redo(): void { this.restore(this.redoStack, this.undoStack); }

	private restore(from: (string | SheetCellSnapshot)[], to: (string | SheetCellSnapshot)[]): void {
		const previous = from.pop();
		if (!previous) return;
		to.push(typeof previous === 'string' ? JSON.stringify(this.source.content)
			: this.source.captureCells(previous.range, previous.sheet));
		const active = this.active;
		// The model notification can also collapse a focused, in-place
		// selection. A tab or size change still needs normal reveal and focus.
		const input = this.grid.activeInput;
		const inPlace = typeof previous !== 'string' && previous.sheet === this.source.activeSheet
			&& previous.active === previous.sheet && previous.height === this.source.rows.length && previous.width === this.source.columnCount
			&& !this.typing && !this.editing && !this.selectedLine && input && input === this.domNode.ownerDocument.activeElement;
		if (inPlace) this.end = active;
		this.localEdit = true;
		try {
			if (typeof previous === 'string') this.source.restore(JSON.parse(previous));
			else this.source.restoreCells(previous);
		} finally { this.localEdit = false; }
		if (inPlace && input === this.grid.activeInput) input.setSelectionRange(0, input.value.length);
		else this.select(active);
	}

	private listen(): void {
		const grid = this.grid.element;
		const gridScope = this._register(this.scope.createScoped(grid));
		historyFocus.bindTo(gridScope).set(true);
		const linkFocus = sheetLinkFocus.bindTo(gridScope);
		const formatCells = formattingFocus.bindTo(gridScope);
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
				const address = cellAddress(input)!;
				if (input.parentElement?.getAttribute('aria-selected') === 'true') {
					this.grid.activeInput?.focus({ preventScroll: true });
				} else if (!this.select(address, false, false)) return;
			}
			const focusTarget = axis ? target : this.grid.activeInput;
			setSheetMenuTarget(this, axis ?? 'cell');
			this.contextMenu.show({
				anchor: 'clientX' in event ? { x: event.clientX, y: event.clientY, targetWindow: grid.ownerDocument.defaultView! } : target,
				autoSelectFirstItem: event.type === 'keydown',
				menuId: Menus.SheetGridContext,
				resolveSubmenu: item => resolveSheetSubmenu(this, item),
				restoreFocus: () => focusTarget?.focus({ preventScroll: true }),
			});
		};
		this._register(addDisposableListener(grid, 'contextmenu', openMenu));
		this._register(addDisposableListener(grid, 'focusin', event => {
			const address = cellAddress(event.target);
			// Charts share the grid's history but never format the underlying cells.
			formatCells.set(!!address || !!headerAxis(event.target as HTMLElement));
			linkFocus.set(!!address);
			if (!address) return;
			if (address.row !== this.active.row || address.column !== this.active.column) this.select(address);
			else if (!this.editing) this.grid.activeInput?.select();
		}));
		this.grid.bindSelection((cell, extend) => this.select(cell, extend), (target, axis) => this.selectHeader(target, axis), {
			isEditing: () => this.editing,
			point: (cell, extend) => this.formulaBar.point(cell, extend),
			fill: () => { if (this.multiple) this.fill('anchor'); },
		});
		this._register(addDisposableListener(grid, 'click', event => {
			if (this.multiple || this.editing || event.shiftKey || event.target !== this.grid.activeInput) return;
			if ((event.metaKey || event.ctrlKey) && this.source.sheet.links?.[cellName(this.active)]) this.runGridCommand('sheet.openLink');
			else if (dropdownAt(this.source.sheet.dropdowns, this.active)) this.runGridCommand('sheet.dropdown');
		}));
		this._register(addDisposableListener(grid, 'dblclick', event => {
			if (event.target === this.grid.activeInput) this.beginEdit();
		}));
		this._register(addDisposableListener(grid, 'focusout', () => {
			if (this.editing) {
				this.finishEdit();
				this.update();
			}
		}));
		for (const element of [grid, this.formulaBar.input]) {
			this._register(addDisposableListener(element, 'input', event => {
				if (this.selectionProtected || event.target !== this.formulaBar.input && event.target !== this.grid.activeInput) return;
				const input = event.target as HTMLInputElement | HTMLTextAreaElement;
				const value = input.value;
				this.selectedLine = undefined;
				this.end = this.active;
				this.editing = event.target !== this.formulaBar.input;
				this.changeWorkbook(() => this.source.setCell(this.active.row, this.active.column, value), true, this.range);
				if ((event as InputEvent).isComposing) this.formulaBar.clearReferences();
				else this.formulaBar.updateReferences(input, true);
			}));
			this._register(addDisposableListener(element, 'keydown', event => {
				if (element === grid && !event.isComposing && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
					openMenu(event);
					return;
				}
				this.keyDown(event);
			}));
		}
		this._register(addDisposableListener(this.formulaBar.input, 'blur', () => {
			const draft = this.typing && this.raw.startsWith('=');
			this.finishEdit();
			if (draft) this.update();
		}));
		for (const operation of ['copy', 'cut', 'paste'] as const) {
			this._register(addDisposableListener(grid, operation, event => {
				if (!event.clipboardData || !isClipboardTarget(event.target)) return;
				event.preventDefault();
				void this.useClipboard(operation, event.clipboardData);
			}));
		}
	}

	private selectHeader(target: HTMLElement, axis: keyof CellAddress): boolean {
		const next = axis === 'row' ? { row: Number(target.dataset.sheetRow), column: 0 } : { row: 0, column: Number(target.dataset.sheetColumn) };
		if (!this.fits(next.row, next.column)) return false;
		this.finishEdit();
		this.selectedLine = axis;
		this.activeCell.set(next);
		this.end = next;
		this.update();
		target.focus({ preventScroll: true });
		return true;
	}

	async useClipboard(operation: ArtifactClipboardOperation, transfer?: DataTransfer): Promise<void> {
		if (this.editing || this.filterViews.active || operation !== 'copy' && this.selectionProtected) return;
		const version = this.source.version.get();
		const sheet = this.source.sheet;
		const selection = this.selectionName;
		const valid = () => !this.isDisposed && !this.editing && !this.filterViews.active && this.domNode.isConnected
			&& this.source.sheet === sheet && this.source.version.get() === version && this.selectionName === selection && !this.selectionProtected;
		if (operation === 'paste') {
			const text = transfer ? transfer.getData('text/plain') : await this.clipboard.readText();
			if (text && valid()) this.pasteText(text);
		} else {
			if (transfer) transfer.setData('text/plain', this.selectionText());
			else await this.clipboard.writeText(this.selectionText());
			if (operation === 'cut' && valid()) this.clear();
		}
	}

	canInsertAssetText(): boolean { return !this.filterViews.active && !this.selectionProtected; }

	insertAssetText(text: string): void {
		if (!this.canInsertAssetText()) return;
		this.pasteText(text);
		this.focus();
	}

	private canEditRange(range: SheetRange): boolean {
		if (!isProtected(this.source.sheet, range)) return true;
		this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'protectedCells' }, 'Unprotect the selected cells before editing them.'));
		return false;
	}

	private readonly paste = new SheetPaste();

	private pasteText(text: string): void {
		// The original spare may have expired while the sheet was open.
		if (text.length >= 1024 && text.includes('=')) this.grid.prepareCalculation();
		const block = this.paste.read(text);
		if (!block) {
			status(localize({ bundle: 'ash.artifacts', key: 'invalidPaste' }, 'The pasted range is invalid or too large.'));
			return;
		}
		const { top, left } = this.range;
		const end = { row: top + block.height - 1, column: left + block.width - 1 };
		if (!this.fits(end.row, end.column)) return;
		const range = { top, left, bottom: end.row, right: end.column };
		if (!this.canEditRange(range)) return;
		if ((end.row > top || end.column > left || this.covered(top, left)) && !this.canFill(range)) return;
		// The model notification updates the new selection. Avoid an extra
		// grid and toolbar layout for an already focused paste destination.
		const focused = this.grid.activeInput;
		if (this.selectedLine || top !== this.active.row || left !== this.active.column || this.editing
			|| !focused || focused !== this.domNode.ownerDocument.activeElement) this.select({ row: top, column: left });
		this.typing = false;
		this.end = end;
		const version = this.source.version.get();
		this.changeWorkbook(() => this.source.setCells(top, left, block), false, range);
		if (version === this.source.version.get()) this.update();
	}

	private beginEdit(): void {
		if (this.selectionProtected) return;
		this.selectedLine = undefined;
		this.end = this.active;
		this.editing = true;
		this.update();
		const input = this.grid.activeInput;
		input?.setSelectionRange(input.value.length, input.value.length);
		if (input) this.formulaBar.updateReferences(input);
	}

	private cancelEdit(): void {
		if (this.typing) this.undo();
		else this.focus();
	}

	runGridCommand(id: 'sheet.comment' | 'sheet.openLink' | 'sheet.dropdown' | 'sheet.clearContents'): void {
		void this.instantiation.get(ICommandService).executeCommand(id, this);
	}

	private keyDown(event: KeyboardEvent): void {
		if (event.isComposing || this.formulaBar.keyDown(event, this.active)) return;
		if (!this.editing && event.target === this.grid.activeInput && matchesResolvedChord(commentKey.chords[0], event) && this.canComment) {
			stopEvent(event);
			if (!event.repeat) this.runGridCommand('sheet.comment');
			return;
		}
		if (!this.selectionProtected && event.target === this.grid.activeInput && !this.editing && !event.ctrlKey && !event.metaKey
			&& (event.altKey ? event.key === 'ArrowDown' : event.key === ' ' || event.key === 'Enter' && !event.shiftKey)
			&& dropdownAt(this.source.sheet.dropdowns, this.active)) {
			event.preventDefault();
			event.stopPropagation();
			this.runGridCommand('sheet.dropdown');
			return;
		}
		if (event.altKey) return;
		const key = event.key;
		if (event.target !== this.formulaBar.input && event.target !== this.grid.activeInput
			&& !(this.selectedLine && headerAxis(event.target as HTMLElement))
			&& !((event.metaKey || event.ctrlKey) && /^[zy]$/iu.test(key) && (event.target as Element).closest('.ash-sheet-chart'))) return;
		if (event.metaKey || event.ctrlKey) {
			if (this.selectionProtected && !/^[zy]$/iu.test(key)) return;
			switch (key.toLowerCase()) {
				case 'z': event.shiftKey ? this.redo() : this.undo(); break;
				case 'y': this.redo(); break;
				case 'd': case 'r':
					if (!this.multiple || this.editing || event.target === this.formulaBar.input) return;
					this.fill(key.toLowerCase() === 'd' ? 'down' : 'right');
					break;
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
		if (event.target === this.formulaBar.input && key !== 'Enter') return;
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
				if (event.shiftKey && column === 0) { event.preventDefault(); this.formulaBar.input.focus(); return; }
				if ((merge?.right ?? column) === this.grid.columnCount - 1 && !event.shiftKey) return;
				column = event.shiftKey ? column - 1 : (merge?.right ?? column) + 1;
				break;
			case 'F2': event.preventDefault(); this.beginEdit(); return;
			case 'Delete': case 'Backspace': event.preventDefault(); this.runGridCommand('sheet.clearContents'); return;
			default: return;
		}
		event.preventDefault();
		this.select({ row, column }, extend);
	}

	private selectionText(): string {
		if (!this.multiple && !/[\t\n\r]/u.test(this.raw)) return this.raw;
		const text = selectionText(this.range, (row, column) => this.covered(row, column) ? '' : this.source.rows[row]?.[column] ?? '');
		this.paste.copied(text, this.source.version.get(), this.range);
		return text;
	}

	clear(): void {
		if (this.selectionProtected) return;
		if (!this.multiple) {
			if (this.raw) this.changeWorkbook(() => this.source.setCell(this.active.row, this.active.column, ''), false, this.range);
			return;
		}
		const { top, left, bottom, right } = this.range;
		const width = Math.min(right + 1, this.source.columnCount) - left;
		const height = Math.min(bottom + 1, this.source.rows.length) - top;
		if (width > 0 && height > 0) this.changeWorkbook(() => this.source.setCells(top, left, Array.from({ length: height }, (_, r) =>
			Array.from({ length: width }, (_, c) => this.covered(top + r, left + c) ? this.source.rows[top + r][left + c] : ''))), false, this.range);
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
		if (this.selectionProtected || !this.fits(bottom, right) || !this.canFill(this.range)) return;
		const range = this.range;
		const block = SheetBlock.fill(this.source.rows, range, this.active, direction);
		const version = this.source.version.get();
		this.changeWorkbook(() => this.source.setCells(top, left, block), false, range);
		if (!this.source.sheet.dynamic && this.source.version.get() === version + 1) this.paste.filled(block, version + 1, range);
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private formatSelection(update: (key: string) => boolean, commit: () => void, keepOpen = false): void {
		const { top, bottom, left, right } = this.range;
		if (this.selectionProtected || !this.fits(bottom, right)) return;
		let changed = false;
		for (let row = top; row <= bottom; row++) {
			for (let column = left; column <= right; column++) {
				if (update(cellName({ row, column }))) changed = true;
			}
		}
		if (changed) this.change(commit);
		if (!keepOpen) this.grid.activeInput?.focus({ preventScroll: true });
	}

	format(flag: number, mask?: CellFormat): void {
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

	setNumberFormat(spec?: CellNumberFormat, keepOpen = false): void {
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

	get currentDropdown(): SheetDropdown | undefined {
		return dropdownAt(this.source.sheet.dropdowns, this.active, true);
	}

	dropdownActions(): DropdownActions {
		return {
			edit: add => {
				const list = this.currentDropdown;
				if (list) return this.editDropdownList(list, add);
			},
			remove: () => {
				const list = this.currentDropdown;
				if (!list || !this.canEditRange(list.range)) return;
				this.change(() => this.source.replaceSheet(editDropdown(this.source.sheet, list)));
				this.grid.activeInput?.focus({ preventScroll: true });
			},
		};
	}

	private async editDropdownList(list: SheetDropdown, add: boolean): Promise<void> {
		if (!this.canEditRange(list.range)) return;
		const version = this.source.version.get();
		const result = await this.instantiation.invokeFunction(editDropdownOptions, this.domNode, this.source.sheet, this.range, list, add);
		if (this.isDisposed) return;
		if (result) {
			if (this.source.version.get() !== version) {
				this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'sheetDropdownChanged' }, 'The sheet changed. Reopen the dropdown to edit it.'));
				return;
			}
			if (!this.canEditRange(result.list.range)) return;
			this.change(() => this.source.replaceSheet(editDropdown(this.source.sheet, list, result.list, result.renamed)));
		}
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	openDropdown(): void {
		if (this.selectionProtected) return;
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
					if (!this.canEditRange(current.range)) return;
					const next = { ...current, options: [...current.options, option] };
					this.change(() => this.source.replaceSheet(editDropdown(sheet, current, next, undefined, { cell, value })));
				} else if (value !== this.raw) this.change(() => this.source.setCell(cell.row, cell.column, value));
				if (!current.multiple || option) anchor.focus({ preventScroll: true });
			},
			preset: options => {
				if (this.currentDropdown !== current || !this.canEditRange(current.range)) return;
				this.change(() => this.source.replaceSheet(editDropdown(sheet, current, { ...current, options })));
				this.openDropdown();
			},
		});
	}

	async editNumber(type: NumberDialog): Promise<void> {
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

	mixedNumbers(range: SheetRange, active: CellNumberFormat | undefined, percent: boolean): boolean {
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

	async openChart(type?: ChartType, current?: SheetChart): Promise<void> {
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

	saveRules(rules: readonly ConditionalFormat[]): void {
		this.change(() => this.source.setConditionalFormats(rules));
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	async editRule(kind: ConditionalFormat['kind'], index?: number): Promise<void> {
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

	setBorders(mode: BorderMode): void {
		const range = this.range;
		if (this.selectionProtected || !this.fits(range.bottom, range.right)) return;
		const sheet = this.source.sheet;
		const next = withBorders(sheet, this.source.merges, range, mode, this.toolbar.borderTool.stroke);
		if (next !== sheet) this.change(() => this.source.setFormats(next.formats, sheet.colors, next.borderStyles));
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	async customizeBorderColor(): Promise<void> {
		const color = await this.instantiation.invokeFunction(pickSheetColor, this.domNode, 'border', this.toolbar.borderTool.stroke.color);
		if (!color || this.isDisposed) return;
		this.toolbar.borderTool.stroke = { ...this.toolbar.borderTool.stroke, color };
		this.updateToolbar();
	}

	setColor(channel: keyof CellColors, color?: string): void {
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

	async customizeColor(channel: keyof CellColors): Promise<void> {
		const sheet = this.source.sheet;
		const selection = this.selectionName;
		const color = await this.instantiation.invokeFunction(pickSheetColor, this.domNode, channel, sheet.colors?.[cellName(this.active)]?.[channel]);
		if (color && !this.isDisposed && this.source.sheet === sheet && selection === this.selectionName) this.setColor(channel, color);
	}

	merge(mode: MergeMode): void {
		const range = this.range;
		if (this.selectionProtected || !this.fits(range.bottom, range.right)) return;
		const start = { row: range.top, column: range.left };
		this.selectedLine = undefined;
		this.activeCell.set(start);
		this.end = mode === 'all' ? start : { row: range.bottom, column: range.right };
		this.change(() => this.source.merge(range, mode));
		this.end = this.source.merges.anchor(this.end);
		this.update(start);
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	private updateToolbar(): void {
		const href = this.multiple ? undefined : this.source.sheet.links?.[cellName(this.active)];
		this.scope.bufferChangeEvents(() => {
			this.scope.setContext(sheetSingleCell.key, !this.multiple);
			this.scope.setContext(sheetCellLinked.key, !!href);
		});
		this.linkLabel.set(href ? this.source.linkLabel(href) : undefined, undefined);
		this.toolbar.update({
			canAsk: this.config.getValue<boolean>(ChatAIDisabledSettingId) !== true,
			undo: !!this.undoStack.length, redo: !!this.redoStack.length,
		});
	}

	toggleGridlines(): void {
		this.change(() => this.source.toggleGridlines());
		this.grid.activeInput?.focus({ preventScroll: true });
	}

	numberSample(): string { return this.grid.numberSample(); }

	ask(request = ''): Promise<void> {
		const selection = this.source.sheet.name + '!' + this.selectionName;
		const text = this.selectionText();
		return this.appendToChat(selection + '\n' + (text ? text + '\n' : '') + request);
	}

	private appendToChat(text: string): Promise<void> {
		const { source } = this;
		const { sheet, kind, id } = source;
		const resource = this.instantiation.get(IArtifactDraftService).resource(source);
		return this.instantiation.invokeFunction(appendArtifactToChatDraft, text,
			() => !this.isDisposed && source.sheet === sheet, { resource, kind, documentId: id });
	}

	insertLine(axis: keyof CellAddress, index: number): void {
		if (!this.source.canInsertLine(axis, index, this.active)) return;
		const next = { ...this.active, [axis]: index };
		this.change(() => this.source.insertLine(axis, index));
		this.select(next);
	}

	deleteLine(axis: keyof CellAddress): void {
		if (!this.source.canDeleteLine(axis, this.active[axis])) return;
		this.change(() => this.source.deleteLine(axis, this.active[axis]));
		this.focus();
	}

	private async importSheet(source: SheetImportSource): Promise<void> {
		const sheet = this.source.sheet;
		this.grid.prepareCalculation();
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
			const rows = this.source.exportText();
			await this.appendToChat(prompt + (rows.length <= 8192 ? '\n' + rows : '') + '\n');
		}
	}

	layout(): void { this.grid.layoutViewport(); }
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
		return localize({ bundle: 'ash.artifacts', key: 'sheetHelp' }, 'Use the arrow keys, Enter and Tab to move between cells. Shift with an arrow extends the selection. Shift+Tab in the first column moves to the formula bar. Type to replace a cell or press F2 to edit it. Escape cancels typing. In Go to cell, enter an address, range or name and press Enter. Press Down Arrow to open Named ranges. Formulas start with = and can use A1 references and names on this sheet. Choose Functions to browse by category, or type a function or range name and use the arrow keys and Enter to insert it. The current argument is highlighted. Click a cell or drag across a range to insert a reference. Leave space for functions that return multiple cells. Paste tab-separated rows to fill a range. Drag the fill handle or use Ctrl or Command with D to fill down or R to fill right. Use the arrow beside Underline to toggle underline or strikethrough, or to clear formatting without changing cell contents. Text color and Fill color apply to the selection. Choose Automatic or No fill to reset each color. In Borders, choose a color and line style, then select the edges to draw. Show gridlines controls the current sheet without affecting borders. Conditional formatting highlights cells or draws color scales and data bars based on values. Use Show rules to edit, reorder or remove rules. The first matching rule wins. Choose Chart to plot a range. Use the arrow keys on the chart title to move it or on the resize handle to resize it. Press Enter to edit or Delete to remove the chart. Number format changes how selected values are displayed. Search by name, currency code or format pattern. Pick a date replaces the active cell value. Use Dropdown to add a list to the selection. Space or Alt+Down opens the options. In Edit options, Alt+Up or Alt+Down moves an option. Removing a dropdown keeps its values. Use Align to set horizontal and vertical alignment, font size and text wrapping. Its Merge submenu combines cells across a selection, by row, or by column. Unmerge restores the hidden values. Drag the bottom edge of a row number to set the row height, or use the Up and Down arrow keys on the row separator. Double-click the separator to restore automatic height. Right-click a cell, row number or column heading, or press Shift+F10 for selection actions. Use Ctrl or Command with Alt+M to comment on the active cell. Hold Ctrl or Command and click to open a link. Sorting and filtering open a read-only view. Press Escape to return to the sheet. Use Ctrl or Command with Z to undo and Shift+Z to redo. In More Actions, insert a row above or below the selection, insert a column to the left or right, or delete the active row or column. Use Add sheet or Shift+F11 to create a blank sheet. The arrow next to Add sheet imports Excel or CSV, creates a dynamic sheet or restores hidden sheets. On a dynamic sheet, adjust numeric inputs with the arrow keys on a slider. Choose the result to inspect its formula or reset inputs to restore their original values. Select a worksheet tab to switch sheets. Double-click the tab or choose Rename Sheet from its menu to edit the name in place. Press Enter to save or Escape to cancel. Right-click a tab or press Shift+F10 to duplicate, protect, hide, rename, color or delete the sheet. Protected sheets are read-only until unprotected. Export CSV in the artifact menu exports the current sheet. Changes save automatically.') +
			'\n' + localize('sessions.artifacts.links.sheetHelp', 'In the grid, use <keybinding:sheet.goToLocation> to go to a sheet, cell, range or name. Use <keybinding:sheet.copyLocationLink> to copy a link to the selection. Use <keybinding:sheet.link> to add or edit a link on one editable cell. Press Enter to choose a destination or Escape to cancel.');
	}
	getAccessibleContent(): string {
		const text = this.filterViews.active ? this.filterViews.text() : this.source.rows.map(row => row.join('\t')).join('\n');
		return this.source.sheet.name + '\n' + text;
	}
}
