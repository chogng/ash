import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { MenuActionViewItem, SubmenuMenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { cellFormatLabels, lineLabels, colorLabels, wrappingLabels } from './sheetLabels.js';
import { borderLines, CellFormat, type BorderStroke, type BorderMode, type CellColors, cellFontSize, cellFontSizes, fontSizeFormat } from '../common/sheetFormats.js';
import { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';
import { Color } from '../../../../base/common/color.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { showSheetDialog } from './sheetForm.js';
import { Event } from '../../../../base/common/event.js';
import type { IObservable } from '../../../../base/common/observable.js';

export const sheetMenuOptions = { menuClassName: 'ash-sheet-menu', submenuClassName: 'ash-sheet-menu' } as const;

export class SheetValueMenu extends SubmenuAction {
	readonly onDidChange?: Event<void>;

	constructor(id: string, label: string, icon: Icon, private readonly value: string | IObservable<string>, actions: IAction[]) {
		super(id, label, actions, icon);
		if (typeof value !== 'string') this.onDidChange = Event.map(value.onDidChange, () => undefined);
	}

	get menuHint(): string { return typeof this.value === 'string' ? this.value : this.value.get(); }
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

// Store the chosen color itself so document colors survive theme and palette changes.
export const sheetAccentColors = [
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetRed' }, 'Red'), text: '#c43d38', fill: '#fbdad7' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetOrange' }, 'Orange'), text: '#bd5714', fill: '#ffe1c6' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetYellow' }, 'Yellow'), text: '#a57600', fill: '#fff0b5' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetGreen' }, 'Green'), text: '#20834b', fill: '#d5efda' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetTeal' }, 'Teal'), text: '#087d80', fill: '#ccefed' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetBlue' }, 'Blue'), text: '#2563c4', fill: '#d8e8ff' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetPurple' }, 'Purple'), text: '#8051b5', fill: '#e9defb' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetPink' }, 'Pink'), text: '#bf4279', fill: '#fbd9eb' },
];

const sheetPalette = [
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetBlack' }, 'Black'), text: '#000000', fill: '#000000' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetGray' }, 'Gray'), text: '#737373', fill: '#e5e5e5' },
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetWhite' }, 'White'), text: '#ffffff', fill: '#ffffff' },
	...sheetAccentColors,
];

class SheetColorChoice implements IAction {
	readonly enabled = true;
	readonly tooltip = '';
	get class(): string | undefined { return this.iconColor ? 'ash-sheet-swatch' : undefined; }
	get checked(): boolean { return this.current() === this.iconColor; }
	readonly id: string;

	constructor(menu: string, readonly label: string, readonly icon: Icon, readonly iconColor: string | undefined,
		private readonly current: () => string | undefined, private readonly apply: (color?: string) => void) {
		this.id = menu + '.' + (iconColor ?? 'reset');
	}

	run(): void { this.apply(this.iconColor); }
}

type ColorChannel = keyof CellColors | 'border' | 'dropdown' | 'tab';

export function sheetColorActions(channel: ColorChannel, current: () => string | undefined, apply: (color?: string) => void, customize: () => void): IAction[] {
	const id = 'sheet.' + channel + 'Color';
	const reset = channel === 'fill' ? localize({ bundle: 'ash.artifacts', key: 'sheetNoFill' }, 'No fill')
		: localize({ bundle: 'ash.artifacts', key: 'sheetAutomaticColor' }, 'Automatic');
	const icon = channel === 'fill' ? Lxicon.fillColor : channel === 'border' || channel === 'tab' ? Lxicon.alignAutomatic : Lxicon.textColor;
	const swatch = (label: string, hex: string) => new SheetColorChoice(id, label, Lxicon.primitiveSquareFilled, hex, current, apply);
	const colors = sheetPalette.map(color => swatch(color.label, channel === 'fill' ? color.fill : color.text));
	const selected = current();
	if (selected && !colors.some(color => color.checked)) colors.push(swatch(selected.toUpperCase(), selected));
	return [
		new SheetColorChoice(id, reset, icon, undefined, current, apply),
		new Separator(),
		...colors,
		new Separator(),
		{ id: id + '.custom', label: localize({ bundle: 'ash.artifacts', key: 'sheetCustomColor' }, 'Custom color…'), icon: Lxicon.symbolColor, tooltip: '', enabled: true, run: customize },
	];
}

export async function pickSheetColor(accessor: ServicesAccessor, owner: HTMLElement, channel: ColorChannel, current: string | undefined): Promise<string | undefined> {
	using picker = new ColorPicker(owner.ownerDocument, 'embedded');
	picker.setColor(current ? Color.Format.CSS.parseHex(current)! : channel === 'fill' ? Color.white : Color.black);
	const form = h(owner.ownerDocument, 'form', { className: 'ash-sheet-color-form' }, picker.domNode);
	const title = channel === 'border' ? localize({ bundle: 'ash.artifacts', key: 'borderColorTitle' }, 'Border color')
		: channel === 'tab' ? localize({ bundle: 'ash.artifacts', key: 'sheetTabColor' }, 'Tab Color')
			: channel === 'dropdown' ? localize({ bundle: 'ash.artifacts', key: 'sheetDropdownColor' }, 'Option color') : colorLabels[channel];
	return await showSheetDialog(accessor, form, {
		title, onShow: () => picker.focus(),
		read: () => Color.Format.CSS.formatHexA(picker.color, true),
	});
}

const label = localize({ bundle: 'ash.artifacts', key: 'cellBorders' }, 'Borders');
const bordersIcon = registerIcon('sheet-borders', Lxicon.unmergeCells, label);
const columns = 5;

export interface BorderTool {
	stroke: BorderStroke;
}

class BorderSetting extends SubmenuAction {
	constructor(private readonly setting: 'color' | 'line', private readonly tool: BorderTool, label: string, actions: IAction[]) {
		super('sheet.borders.' + setting, label, actions, setting === 'color' ? Lxicon.primitiveSquareFilled : Lxicon.remove);
	}

	get class(): string { return this.setting === 'color' ? 'ash-sheet-swatch' : 'ash-sheet-line-preview ash-sheet-line-' + this.tool.stroke.line; }
	get iconColor(): string | undefined { return this.setting === 'color' ? this.tool.stroke.color ?? 'var(--ash-foreground)' : undefined; }
}

// Presets change only the drawing tool. Leave the parent open for edge selection.
class BorderPresetItem extends MenuActionViewItem {
	constructor(action: IAction, options: MenuActionViewItemOptions, private readonly done: () => void) {
		super(action, { ...options, checkedActionRepresentation: 'radio' });
	}

	override runAction(): void {
		this.action.run();
		this.done();
	}
}

class BorderSettingItem extends SubmenuMenuActionViewItem {
	constructor(action: BorderSetting, options: MenuActionViewItemOptions) {
		super(action, {
			...options,
			submenuOptions: {
				...options.submenuOptions,
				submenuClassName: options.submenuOptions?.className,
				submenuVerticalAlignment: 'bottom',
				actionViewItemProvider: (child, opts) => child.checked === undefined ? undefined : new BorderPresetItem(child, opts, () => {
					this.update();
					this.close();
					this.focus();
				}),
			},
		});
	}

	override update(): boolean {
		const lostFocus = super.update();
		const current = this.action instanceof BorderSetting && this.action.actions.find(action => action.checked);
		if (current) this.button.element.setAttribute('aria-description', current.label);
		return lostFocus;
	}
}

class BorderPositionItem extends MenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-sheet-border-position');
		this._register(getHoverDelegate().setupHover({
			target: this.button.element, content: this.action.label, groupId: 'sheet.borders', allowInMenu: true,
		}));
		this._register(addDisposableListener(this.button.element, 'keydown', event => {
			if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
			const menu = container.parentElement!;
			const buttons = [...menu.querySelectorAll<HTMLButtonElement>(':scope > .ash-sheet-border-position > button')];
			const index = buttons.indexOf(this.button.element);
			const start = index < columns ? 0 : columns;
			let target: HTMLButtonElement | undefined;
			if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
				const step = event.key === 'ArrowLeft' ? -1 : 1;
				for (let i = index + step; i >= start && i < start + columns; i += step) {
					if (!buttons[i].disabled) { target = buttons[i]; break; }
				}
			} else if (event.key === 'ArrowDown' && start === 0) {
				target = buttons[index + columns];
			} else if (event.key === 'ArrowUp' && start === columns) {
				// A single cell or merged selection can disable interior edges.
				const column = index - columns;
				const row = buttons.slice(0, columns);
				for (let offset = 0; !target && offset < columns; offset++) {
					target = [row[column - offset], row[column + offset]].find(button => button && !button.disabled);
				}
			} else {
				const settings = [...menu.querySelectorAll<HTMLButtonElement>(':scope > :not(.ash-sheet-border-position) > button')];
				target = event.key === 'ArrowUp' ? settings.at(-1) : settings[0];
			}
			if (!target) return;
			event.preventDefault();
			event.stopPropagation();
			menu.classList.remove('pointer-navigation');
			target.focus();
		}));
	}
}

export function sheetBorderMenu(editor: SheetEditorWidget, { horizontal, vertical }: { horizontal: boolean; vertical: boolean; }): ToolBarMenu {
	const tool = editor.toolbar.borderTool;
	const item = (mode: BorderMode, label: string, icon: Icon, enabled = true): IAction => ({
		id: 'sheet.borders.' + mode, label, icon, class: 'ash-sheet-border-choice', tooltip: label, enabled, run: () => editor.setBorders(mode),
	});
	const colors = sheetColorActions('border', () => tool.stroke.color, color => { tool.stroke = color ? { ...tool.stroke, color } : { line: tool.stroke.line }; }, () => editor.customizeBorderColor());
	const lines = borderLines.map((line): IAction => ({
		id: 'sheet.borders.' + line, label: lineLabels[line], icon: Lxicon.remove, class: 'ash-sheet-line-preview ash-sheet-line-' + line,
		enabled: true, tooltip: '', get checked() { return tool.stroke.line === line; },
		run: () => { tool.stroke = { ...tool.stroke, line }; },
	}));
	return new ToolBarMenu('sheet.borders', label, [
		{ id: 'sheet.gridlines', label: localize({ bundle: 'ash.artifacts', key: 'showGridlines' }, 'Show gridlines'), checked: editor.source.sheet.gridlines !== false, enabled: true, tooltip: '', run: () => editor.toggleGridlines() },
		new Separator(),
		new BorderSetting('color', tool, localize({ bundle: 'ash.artifacts', key: 'borderColor' }, 'Color'), colors),
		new BorderSetting('line', tool, localize({ bundle: 'ash.artifacts', key: 'borderLineStyle' }, 'Line style'), lines),
		new Separator(),
		item('all', localize({ bundle: 'ash.artifacts', key: 'bordersAll' }, 'All borders'), bordersIcon),
		item('inner', localize({ bundle: 'ash.artifacts', key: 'bordersInner' }, 'Inner borders'), Lxicon.borderInner, horizontal || vertical),
		item('horizontal', localize({ bundle: 'ash.artifacts', key: 'bordersHorizontal' }, 'Horizontal borders'), Lxicon.borderHorizontal, horizontal),
		item('vertical', localize({ bundle: 'ash.artifacts', key: 'bordersVertical' }, 'Vertical borders'), Lxicon.borderVertical, vertical),
		item('outer', localize({ bundle: 'ash.artifacts', key: 'bordersOuter' }, 'Outer borders'), Lxicon.borderOuter),
		item('left', cellFormatLabels.get(CellFormat.BorderLeft)!, Lxicon.borderLeft),
		item('top', cellFormatLabels.get(CellFormat.BorderTop)!, Lxicon.borderTop),
		item('right', cellFormatLabels.get(CellFormat.BorderRight)!, Lxicon.borderRight),
		item('bottom', cellFormatLabels.get(CellFormat.BorderBottom)!, Lxicon.borderBottom),
		item('clear', localize({ bundle: 'ash.artifacts', key: 'bordersClear' }, 'Clear borders'), Lxicon.borderClear),
	], bordersIcon, { indicator: 'automatic' });
}

export function getFormatMenuItem(action: IAction, options: MenuActionViewItemOptions) {
	if (action instanceof BorderSetting) return new BorderSettingItem(action, options);
	if (action.class === 'ash-sheet-border-choice') return new BorderPositionItem(action, { ...options, checkmark: 'hidden' });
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
