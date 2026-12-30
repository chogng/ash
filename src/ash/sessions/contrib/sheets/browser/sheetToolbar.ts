import { structuralEquals } from '../../../../base/common/equals.js';
import { sheetMenuOptions, SheetMenuInput, SheetMenuInputItem, SheetValueMenu, sheetTextMenus } from './sheetMenu.js';
import { MenuActionViewItem, SubmenuMenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import type { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { getBorderMenuItem, sheetBorderMenu, type BorderTool } from './sheetBorderMenu.js';
import { getChartMenuItem, sheetChartMenu } from './sheetChartActions.js';
import { SheetColorChoice, SheetColorMenu } from './sheetColorMenu.js';
import { getNumberMenuItem, sheetNumberMenu } from './sheetNumberActions.js';

import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { getWindow, getWindowId } from '../../../../base/browser/dom.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { createActionViewItem, MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { ToolBarMenu, type IToolBarAction } from '../../../../platform/actions/browser/toolbar.js';
import { MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { updateTextMarks } from '../../artifact/browser/artifactTextActions.js';
import { artifactFloatingToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import { artifactDropdownProvider } from '../../artifact/browser/artifactContextMenu.js';
import type { ConditionalFormat } from '../common/conditionalFormats.js';
import { innerBorders, CellFormat, type CellColors } from '../common/sheetFormats.js';
import { decimalFormat } from '../common/sheetNumbers.js';
import { cellName } from '../common/sheetRanges.js';
import { cellAlignments, cellFormatLabels, sheetMarkFlags, dropdownLabel, numberLabels } from './sheetLabels.js';
import { askAvailable, canRedo, canUndo, editable, hasDropdown, type formatItems, updateLineContext } from './sheetActions.js';
import { dropdownCommands } from './sheetDropdownActions.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { sheetRuleMenu } from './sheetRuleActions.js';


type FormatMenu = typeof formatItems[number]['name'];

/** Renders the same selection-dependent menus on the toolbar and in overflow. */
export class SheetToolbar extends Disposable {
	private readonly toolbar: FloatingToolbar;
	private readonly dropdown: IContextMenuProvider;
	private formatting?: Record<FormatMenu, ToolBarMenu>;
	private rules?: readonly ConditionalFormat[];
	private state?: readonly unknown[];
	readonly borderTool: BorderTool = { stroke: { line: 'thin' } };
	contextControls?: { readonly cellType: IAction; readonly conditional: IAction; readonly formatting: readonly IAction[]; };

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
			return getSheetMenuItem(action, options);
		};
		this.dropdown = artifactDropdownProvider(menus, { ...sheetMenuOptions, getMenuActionViewItem: menuItem });
		this.toolbar = this._register(scoped.createInstance(FloatingToolbar, host, {
			menuId: Menus.ArtifactFloatingToolbar,
			toolbarOptions: artifactFloatingToolbarOptions,
			menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
			moreActionsPlacement: { beforeActionId: 'sheet.ask' },
			responsiveBehavior: {
				stableActionWidths: true,
				overflowsLast: item => item.id === 'sheet.ask',
			},
			actionViewItemProvider: (item, options) => {
				if (item instanceof SubmenuItemAction && item.item.submenu === Menus.ArtifactTextDecoration) {
					return createActionViewItem(item, this.dropdown, { ...options, iconOnly: true });
				}
				if (!(item instanceof MenuItemAction)) return undefined;
				if (item.id === 'sheet.ask') return new MenuEntryActionViewItem(item, { ...options, iconOnly: false, buttonPresentation: 'secondary' });
				return item.id.startsWith('sheet.') ? createActionViewItem(item, this.dropdown, { ...options, iconOnly: true }) : undefined;
			},
			horizontalInset: 16,
			actionContext: editor,
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'sheetActions' }, 'Sheet actions'),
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

	update({ canAsk, undo, redo }: { canAsk: boolean; undo: boolean; redo: boolean; }): void {
		const { editor } = this;
		const { source, scope, range } = editor;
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
		const state = [flags, colors, canAsk, locked, across, down, merged,
			inner.horizontal, inner.vertical, source.sheet.gridlines, this.borderTool.stroke, current, precision, !!sample, mixed, locale, timeZone, !!dropdown];
		const rules = source.sheet.conditionalFormats;
		scope.bufferChangeEvents(() => {
			updateLineContext(editor, range);
			scope.setContext(canUndo.key, undo);
			scope.setContext(canRedo.key, redo);
		});
		if (this.rules === rules && structuralEquals(this.state, state)) return;
		this.rules = rules;
		this.state = state;
		const action = (id: string, label: string, icon: Icon | undefined, run: () => unknown, enabled = true): IToolBarAction =>
			({ id: 'sheet.' + id, label, tooltip: label, icon, enabled, run });
		const updateContext = () => scope.bufferChangeEvents(() => {
			scope.setContext(editable.key, !locked);
			scope.setContext(askAvailable.key, canAsk);
			scope.setContext(hasDropdown.key, !!dropdown);
			updateTextMarks(scope, mark => !!(flags & sheetMarkFlags[mark]));
		});
		if (locked) {
			this.contextControls = undefined;
			this.formatting = undefined;
			updateContext();
			return;
		}
		const horizontal = flags & CellFormat.Alignment;
		const vertical = (flags & CellFormat.VerticalAlignment) || CellFormat.Top;
		const align = (id: string, icon: Icon, flag: CellFormat): IToolBarAction => {
			const isVertical = !!(flag & CellFormat.VerticalAlignment);
			const axis = isVertical ? CellFormat.VerticalAlignment : CellFormat.Alignment;
			return { ...action(id, cellFormatLabels.get(flag)!, icon, () => editor.format(flag, axis)), checked: (isVertical ? vertical : horizontal) === flag };
		};
		const alignment = new ToolBarMenu('sheet.align', localize({ bundle: 'ash.artifacts', key: 'align' }, 'Align'), [
			...cellAlignments.map(({ name, icon, flag }) => align(name, icon, flag)),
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
		const tools = this.toolbar.element;
		tools.style.setProperty('--ash-sheet-current-text', colors?.text ?? '');
		tools.style.setProperty('--ash-sheet-current-fill', colors?.fill ?? '');
		tools.classList.toggle('has-fill', !!colors?.fill);
		const colorMenu = (channel: keyof CellColors) => new SheetColorMenu(channel, colors?.[channel]?.toLowerCase(),
			color => editor.setColor(channel, color), () => editor.customizeColor(channel));
		const dropdownItems = dropdown ? dropdownCommands(editor.dropdownActions()) : undefined;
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
				dropdown: dropdownItems,
				apply: (spec, keepOpen) => editor.setNumberFormat(spec, keepOpen), edit: type => editor.editNumber(type),
				ask: canAsk ? request => editor.ask(request) : undefined,
			}),
		};
		const automatic = cellFormatLabels.get(CellFormat.Automatic)!;
		const typeLabel = dropdown ? dropdownLabel : mixed ? '' : current ? numberLabels[current.kind] : automatic;
		const cellType = new SheetValueMenu('sheet.cellType', localize({ bundle: 'ash.artifacts', key: 'sheetCellType' }, 'Cell type'), Lxicon.dropdown, typeLabel,
			dropdownItems ?? [
				{ ...action('auto', automatic, Lxicon.alignAutomatic, () => editor.setNumberFormat()), checked: !mixed && !current },
				{ ...action('text', numberLabels.text, Lxicon.text, () => editor.setNumberFormat({ kind: 'text' })), checked: current?.kind === 'text' },
				{ ...action('number', numberLabels.number, Lxicon.numberFormat, () => editor.setNumberFormat({ kind: 'number', decimals: 2 })), checked: current?.kind === 'number' },
				{ ...action('date', numberLabels.date, Lxicon.calendarLarge, () => editor.setNumberFormat({ kind: 'date' })), checked: current?.kind === 'date' },
				action('dropdown', dropdownLabel, Lxicon.dropdown, () => editor.runGridCommand('sheet.dropdown')),
			]);
		const { textColor, fillColor, borders, numberFormat } = this.formatting;
		this.contextControls = { cellType, conditional, formatting: [alignment, textColor, fillColor, borders, numberFormat] };
		updateContext();
		this.toolbar.actions.refresh();
	}
}

function getSheetMenuItem(action: IAction & { readonly inlineActions?: readonly IAction[]; }, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	if (action.inlineActions) return new MenuActionViewItem(action, { ...options, inlineActions: action.inlineActions });
	if (action instanceof SheetMenuInput) return new SheetMenuInputItem(action, options);
	const item = getNumberMenuItem(action, options) ?? getChartMenuItem(action, options) ?? getBorderMenuItem(action, options);
	if (item) return item;
	if (action instanceof SheetColorChoice) return new MenuActionViewItem(action, { ...options, checkedActionRepresentation: 'radio' });
	if (!(action instanceof SubmenuAction)) return undefined;
	const choices = action instanceof SheetValueMenu;
	return new SubmenuMenuActionViewItem(action, {
		...options,
		submenuOptions: {
			...options.submenuOptions,
			submenuClassName: options.submenuOptions?.className,
			submenuVerticalAlignment: 'bottom',
			getCheckedActionsRepresentation: choices ? () => 'radio' : options.submenuOptions?.getCheckedActionsRepresentation,
		},
	});
}

export const getSheetContextMenuItem: typeof getSheetMenuItem = (action, view) =>
	action instanceof SubmenuAction && !(action instanceof SheetValueMenu) ? undefined : getSheetMenuItem(action, view);
