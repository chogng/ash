import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { getWindow, getWindowId } from '../../../../base/browser/dom.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { type MenuActionViewItemOptions, SubmenuMenuActionViewItem } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, ToolBarMenu, type IToolBarAction } from '../../../../platform/actions/browser/toolbar.js';
import { MenuId, MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { artifactFloatingToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import type { ConditionalFormat } from '../common/conditionalFormats.js';
import { innerBorders } from '../common/sheetBorders.js';
import { decimalFormat } from '../common/sheetNumbers.js';
import { CellFormat, cellName, type CellColors } from '../common/worksheet.js';
import { cellFormatLabels } from './cellFormats.js';
import { dropdownLabel } from './dropdownOptions.js';
import { numberLabels } from './numberLabels.js';
import type { formatItems } from './sheetActions.js';
import { sheetBorderMenu, type BorderTool } from './sheetBorderMenu.js';
import { sheetChartMenu } from './sheetChartMenu.js';
import { SheetColorMenu } from './sheetColorMenu.js';
import { askAvailable, canDeleteColumn, canDeleteRow, canRedo, canUndo, editable, hasDropdown } from './sheetContextKeys.js';
import type { SheetContextActions } from './sheetContextMenu.js';
import { dropdownCommands } from './sheetDropdownMenu.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { getNumberMenuItem, sheetNumberMenu } from './sheetNumberMenu.js';
import { sheetRuleMenu } from './sheetRuleMenu.js';
import { boldKey, formats, italicKey } from './sheetSelectionActions.js';
import { getSheetMenuItem, sheetTextActions, sheetTextMenus, SheetValueMenu, type SheetTextAction } from './sheetTextMenu.js';

export const sheetNavigationToolbar = new MenuId('sheet.navigation');
export const filterViewsCommand = 'sheet.filterViews';

type FormatMenu = typeof formatItems[number]['name'];

/** Renders the same selection-dependent menus on the toolbar and in overflow. */
export class SheetToolbar extends Disposable {
	private readonly toolbar: FloatingToolbar;
	private readonly dropdown: IContextMenuProvider;
	private formatting?: Record<FormatMenu, ToolBarMenu>;
	private rules?: readonly ConditionalFormat[];
	private state = '';
	readonly borderTool: BorderTool = { stroke: { line: 'thin' } };
	textActions: readonly SheetTextAction[] = [];
	contextActions: SheetContextActions = {};

	constructor(
		host: HTMLElement, private readonly editor: SheetEditorWidget,
		@IInstantiationService scoped: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
		@IActionViewItemService views: IActionViewItemService,
	) {
		super();
		const menuItem: typeof getSheetMenuItem = (action, options) => {
			// The short insertion submenus use the default first-row alignment.
			if (action instanceof SubmenuItemAction) {
				if (action.actions.length) return new SubmenuMenuActionViewItem(action, options);
				return views.lookUp(Menus.ArtifactFloatingToolbar, action.item.submenu)?.(action, { ...options, actionContext: editor }, scoped, getWindowId(getWindow(host)) ?? 0);
			}
			return getNumberMenuItem(action, options) ?? getSheetMenuItem(action, options);
		};
		const menuClassName = 'ash-sheet-menu';
		this.dropdown = artifactDropdownProvider(menus, { menuClassName, getMenuActionViewItem: menuItem });
		this.toolbar = this._register(scoped.createInstance(FloatingToolbar, host, {
			menuId: Menus.ArtifactFloatingToolbar,
			toolbarOptions: artifactFloatingToolbarOptions,
			menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
			moreActionsPlacement: { beforeActionId: 'sheet.ask' },
			responsiveBehavior: {
				stableActionWidths: true,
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
			actionContext: editor,
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'sheetActions' }, 'Sheet actions'),
			compact: true,
			contextMenuProvider: this.dropdown,
		} satisfies IFloatingToolbarOptions));
		host.append(this.toolbar.element);
	}

	hide(): void { this.toolbar.actions.hideDropdown(); }

	createMenuItem(name: FormatMenu, options: MenuActionViewItemOptions) {
		const menu = this.formatting?.[name];
		if (!menu) return undefined;
		if (options.submenuOptions) return getSheetMenuItem(menu, options);
		return new DropdownMenuActionViewItem(menu, menu.actions, this.dropdown, {
			...options, iconOnly: true, indicator: menu.options.indicator ?? 'visible', compactIndicator: true, buttonClassName: menu.options.buttonClassName,
		});
	}

	private textMenu(icon?: Icon): ToolBarMenu {
		return new ToolBarMenu('sheet.underline.menu', localize({ bundle: 'ash.artifacts', key: 'sheetTextFormatting' }, 'Text formatting'), this.textActions, icon);
	}

	update({ canAsk, undo, redo }: { canAsk: boolean; undo: boolean; redo: boolean; }): void {
		const { editor } = this;
		const { source, scope, range, lines } = editor;
		const key = cellName(editor.activeCell.get());
		const flags = source.sheet.formats[key] ?? 0;
		const colors = source.sheet.colors?.[key];
		const across = range.left !== range.right, down = range.top !== range.bottom;
		const merged = source.merges.intersects(range);
		const inner = innerBorders(source.merges, range);
		const dropdown = editor.currentDropdown;
		const spec = source.sheet.numberFormats?.[key];
		const percent = !!(flags & CellFormat.Percent);
		const mixed = editor.mixedNumbers(range, spec, percent);
		const sample = mixed || spec && !('decimals' in spec) ? '' : editor.numberSample();
		const precision = mixed ? undefined : decimalFormat(spec, sample, percent);
		const current = mixed ? undefined : spec ?? (percent ? precision ?? { kind: 'percent' as const, decimals: 0 } : undefined);
		const { locale, timeZone } = source;
		const locked = editor.selectionProtected;
		const state = JSON.stringify([flags, colors, canAsk, locked, across, down, merged,
			inner.horizontal, inner.vertical, source.sheet.gridlines, this.borderTool.stroke, current, precision, !!sample, mixed, locale, timeZone, !!dropdown]);
		const rules = source.sheet.conditionalFormats;
		scope.bufferChangeEvents(() => {
			for (const action of [...lines.rows.actions, ...lines.columns.actions]) {
				scope.setContext('sessions.' + action.id + '.enabled', action.enabled);
			}
			scope.setContext(canUndo.key, undo);
			scope.setContext(canRedo.key, redo);
			scope.setContext(canDeleteRow.key, lines.deleteRow.enabled);
			scope.setContext(canDeleteColumn.key, lines.deleteColumn.enabled);
		});
		if (state === this.state && this.rules === rules) return;
		this.rules = rules;
		this.state = state;
		const action = (id: string, label: string, icon: Icon | undefined, run: () => unknown, enabled = true): IToolBarAction =>
			({ id: 'sheet.' + id, label, tooltip: label, icon, enabled, run });
		const ask = canAsk ? action('ask', localize({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), Lxicon.chatSession, () => editor.ask()) : undefined;
		const updateContext = () => scope.bufferChangeEvents(() => {
			scope.setContext(editable.key, !locked);
			scope.setContext(askAvailable.key, canAsk);
			scope.setContext(hasDropdown.key, !!dropdown);
			for (const [name, , flag] of formats) scope.setContext('sessions.sheet.' + name, !!(flags & flag));
		});
		if (locked) {
			this.textActions = [];
			this.contextActions = { ask };
			this.formatting = undefined;
			updateContext();
			return;
		}
		const format = (id: string, icon: Icon | undefined, flag: CellFormat): IToolBarAction =>
			({ ...action(id, cellFormatLabels.get(flag)!, icon, () => editor.format(flag)), checked: !!(flags & flag) });
		const horizontal = flags & CellFormat.Alignment;
		const vertical = (flags & CellFormat.VerticalAlignment) || CellFormat.Top;
		const align = (id: string, icon: Icon, flag: CellFormat): IToolBarAction => {
			const isVertical = !!(flag & CellFormat.VerticalAlignment);
			const axis = isVertical ? CellFormat.VerticalAlignment : CellFormat.Alignment;
			return { ...action(id, cellFormatLabels.get(flag)!, icon, () => editor.format(flag, axis)), checked: (isVertical ? vertical : horizontal) === flag };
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
			...sheetTextMenus(flags, (value, mask) => editor.format(value, mask)),
			new SubmenuAction('sheet.merge', localize({ bundle: 'ash.artifacts', key: 'merge' }, 'Merge'), [
				action('mergeAll', localize({ bundle: 'ash.artifacts', key: 'mergeAll' }, 'All'), Lxicon.square, () => editor.merge('all'), across || down),
				action('mergeHorizontal', localize({ bundle: 'ash.artifacts', key: 'mergeHorizontal' }, 'Horizontally'), Lxicon.splitVertical, () => editor.merge('horizontal'), across),
				action('mergeVertical', localize({ bundle: 'ash.artifacts', key: 'mergeVertical' }, 'Vertically'), Lxicon.splitHorizontal, () => editor.merge('vertical'), down),
				action('unmerge', localize({ bundle: 'ash.artifacts', key: 'unmerge' }, 'Unmerge'), Lxicon.unmergeCells, () => editor.merge('unmerge'), merged),
			], Lxicon.mergeCells),
		], horizontal === CellFormat.Center ? Lxicon.alignCenter : horizontal === CellFormat.Right ? Lxicon.alignRight : Lxicon.alignLeft);
		this.textActions = sheetTextActions(flags, (value, mask) => editor.format(value, mask));
		const [underline, strikethrough, clearFormatting] = this.textActions;
		const tools = this.toolbar.element;
		tools.style.setProperty('--ash-sheet-current-text', colors?.text ?? '');
		tools.style.setProperty('--ash-sheet-current-fill', colors?.fill ?? '');
		tools.classList.toggle('has-fill', !!colors?.fill);
		const colorMenu = (channel: keyof CellColors) => new SheetColorMenu(channel, colors?.[channel]?.toLowerCase(),
			color => editor.setColor(channel, color), () => editor.customizeColor(channel));
		const bold = { ...format('bold', Lxicon.bold, CellFormat.Bold), keybinding: boldKey };
		const italic = { ...format('italic', Lxicon.italic, CellFormat.Italic), keybinding: italicKey };
		const conditional = sheetRuleMenu(rules ?? [], (kind, index) => editor.editRule(kind, index), next => editor.saveRules(next));
		this.formatting = {
			align: alignment,
			textColor: colorMenu('text'),
			fillColor: colorMenu('fill'),
			borders: sheetBorderMenu({
				...inner, tool: this.borderTool, gridlines: source.sheet.gridlines !== false,
				toggleGridlines: () => editor.toggleGridlines(),
				customize: () => editor.customizeBorderColor(),
				apply: mode => editor.setBorders(mode),
			}),
			conditionalFormat: conditional,
			chart: sheetChartMenu(type => editor.openChart(type), canAsk ? request => editor.ask(request) : undefined),
			numberFormat: sheetNumberMenu({
				current, mixed, precision, hasNumbers: !!sample && !dropdown, locale, timeZone, sample: () => editor.numberSample(),
				dropdown: dropdown ? dropdownCommands(editor.dropdownActions()) : undefined,
				apply: (spec, keepOpen) => editor.setNumberFormat(spec, keepOpen), edit: type => editor.editNumber(type),
				ask: canAsk ? request => editor.ask(request) : undefined,
			}),
		};
		const automatic = cellFormatLabels.get(CellFormat.Automatic)!;
		const typeLabel = dropdown ? dropdownLabel : mixed ? '' : current ? numberLabels[current.kind] : automatic;
		const cellType = new SheetValueMenu('sheet.cellType', localize({ bundle: 'ash.artifacts', key: 'sheetCellType' }, 'Cell type'), Lxicon.dropdown, typeLabel,
			dropdown ? dropdownCommands(editor.dropdownActions()) : [
				{ ...action('auto', automatic, Lxicon.alignAutomatic, () => editor.setNumberFormat()), checked: !mixed && !current },
				{ ...action('text', numberLabels.text, Lxicon.text, () => editor.setNumberFormat({ kind: 'text' })), checked: current?.kind === 'text' },
				{ ...action('number', numberLabels.number, Lxicon.numberFormat, () => editor.setNumberFormat({ kind: 'number', decimals: 2 })), checked: current?.kind === 'number' },
				{ ...action('date', numberLabels.date, Lxicon.calendarLarge, () => editor.setNumberFormat({ kind: 'date' })), checked: current?.kind === 'date' },
				action('dropdown', dropdownLabel, Lxicon.dropdown, () => editor.openDropdown()),
			]);
		const { textColor, fillColor, borders, numberFormat } = this.formatting;
		this.contextActions = {
			ask, editing: {
				cellType, conditional, clearFormatting,
				formatting: Separator.join([bold, italic, underline, strikethrough], [alignment, textColor, fillColor, borders, numberFormat]),
			},
		};
		updateContext();
		if (this.toolbar.actions instanceof MenuWorkbenchToolBar) this.toolbar.actions.refresh();
	}
}
