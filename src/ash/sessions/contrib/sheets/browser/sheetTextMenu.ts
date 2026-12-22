import type { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { h } from '../../../../base/browser/dom.js';
import { MenuActionViewItem, SubmenuMenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Keybinding, logicalKey, resolveKeybinding, type ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { ArtifactToolbarAction } from '../../artifact/browser/widget/artifactToolbar.js';
import { cellFormatLabels, wrappingLabels } from '../../table/browser/cellFormats.js';
import { CellFormat, cellFontSize, cellFontSizes, fontSizeFormat } from '../../table/common/worksheet.js';
import { getBorderMenuItem } from './sheetBorderMenu.js';
import { getChartMenuItem } from './sheetChartMenu.js';
import { SheetColorChoice } from './sheetColorMenu.js';

const shortcut = (key: string, shiftKey = false) => resolveKeybinding(Keybinding.single(logicalKey(key, { primaryKey: true, shiftKey })));
const underlineKey = shortcut('u');
const strikeKey = shortcut('x', true);
const clearKey = shortcut('\\');

export interface SheetTextAction extends ArtifactToolbarAction {
	readonly keybinding: ResolvedKeybinding;
}

export function sheetTextActions(flags: number, apply: (value: CellFormat, mask?: CellFormat) => void): SheetTextAction[] {
	const toggle = (id: string, icon: Icon, flag: CellFormat, keybinding: ResolvedKeybinding): SheetTextAction => {
		const label = cellFormatLabels.get(flag)!;
		return { id, icon, label, tooltip: label, keybinding, enabled: true, checked: !!(flags & flag), run: () => apply(flag) };
	};
	const clear = localize({ bundle: 'ash.artifacts', key: 'clearFormatting' }, 'Clear formatting');
	return [
		toggle('sheet.underline', Lxicon.underline, CellFormat.Underline, underlineKey),
		toggle('sheet.strikethrough', Lxicon.strikethrough, CellFormat.Strikethrough, strikeKey),
		{ id: 'sheet.clearFormatting', label: clear, tooltip: clear, icon: Lxicon.eraser, enabled: true, keybinding: clearKey, run: () => apply(0, CellFormat.All) },
	];
}

export class SheetValueMenu extends SubmenuAction {
	constructor(id: string, label: string, icon: Icon, readonly value: string | IObservable<string>, actions: IAction[]) {
		super(id, label, actions, icon);
	}
}

class SheetSubmenuItem extends SubmenuMenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		if (this.action instanceof SheetValueMenu) {
			const value = this.action.value;
			const hint = h(container.ownerDocument, 'span', {
				className: 'ash-sheet-menu-value', attributes: { 'aria-hidden': 'true' },
			});
			this.button.element.append(hint);
			const update = (text: string) => {
				this.button.element.setAttribute('aria-description', text);
				hint.textContent = text;
			};
			if (typeof value === 'string') update(value);
			else {
				update(value.get());
				this._register(value.onDidChange(update));
			}
		}
	}
}

export function getSheetMenuItem(action: ArtifactToolbarAction & { readonly keybinding?: ResolvedKeybinding; readonly inlineActions?: readonly IAction[]; }, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	if (action.inlineActions) return new MenuActionViewItem(action, { ...options, inlineActions: action.inlineActions });
	const chart = getChartMenuItem(action, options);
	if (chart) return chart;
	const border = getBorderMenuItem(action, options);
	if (border) return border;
	// The overflow submenu needs its own ID or Menu filters out its primary action as a cycle.
	if (action.dropdown) action = new SubmenuAction(action.id + '.menu', action.dropdown.label, action.dropdown.actions, action.icon);
	if (action instanceof SheetColorChoice) return new MenuActionViewItem(action, { ...options, checkedActionRepresentation: 'radio' });
	if (action.keybinding) return new MenuActionViewItem(action, { ...options, getKeyBinding: () => action.keybinding });
	if (!(action instanceof SubmenuAction)) return undefined;
	const choices = action instanceof SheetValueMenu;
	return new SheetSubmenuItem(action, {
		...options,
		submenuOptions: {
			...options.submenuOptions,
			submenuClassName: options.submenuOptions?.className,
			submenuVerticalAlignment: 'bottom',
			getCheckedActionsRepresentation: choices ? () => 'radio' : options.submenuOptions?.getCheckedActionsRepresentation,
		},
	});
}

export function sheetTextMenus(flags: number, apply: (value: number, mask: CellFormat) => void): SubmenuAction[] {
	const size = cellFontSize(flags);
	const wrapping = flags & CellFormat.Wrapping;
	return [
		new SheetValueMenu('sheet.fontSize', localize({ bundle: 'ash.artifacts', key: 'cellFontSize' }, 'Font size'), Lxicon.fontSize, String(size),
			cellFontSizes.map(points => ({
				id: 'sheet.fontSize.' + points, label: String(points), tooltip: '', enabled: true, checked: points === size,
				run: () => apply(fontSizeFormat(points), CellFormat.FontSize),
			}))),
		new SheetValueMenu('sheet.textWrap', localize({ bundle: 'ash.artifacts', key: 'cellTextWrap' }, 'Text wrapping'), Lxicon.textWrap, wrappingLabels.get(wrapping)!,
			Array.from(wrappingLabels, ([mode, label]) => ({
				id: 'sheet.textWrap.' + mode, label, tooltip: '', enabled: true, checked: mode === wrapping,
				run: () => apply(mode, CellFormat.Wrapping),
			}))),
	];
}
