import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Color } from '../../../../base/common/color.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { colorLabels } from './cellFormats.js';
import type { CellColors } from '../common/worksheet.js';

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

export class SheetColorChoice implements IAction {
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

export class SheetColorMenu extends ToolBarMenu {
	constructor(channel: keyof CellColors, current: string | undefined, apply: (color?: string) => void, customize: () => void) {
		super('sheet.' + channel + 'Color', colorLabels[channel], sheetColorActions(channel, () => current, apply, customize),
			channel === 'text' ? Lxicon.textColor : Lxicon.fillColor, { indicator: 'automatic' });
	}
}

export async function pickSheetColor(accessor: ServicesAccessor, owner: HTMLElement, channel: ColorChannel, current: string | undefined): Promise<string | undefined> {
	using store = new DisposableStore();
	const container = accessor.get(ILayoutService).getContainer(getWindow(owner));
	const picker = store.add(new ColorPicker(owner.ownerDocument, 'embedded'));
	picker.setColor(current ? Color.Format.CSS.parseHex(current)! : channel === 'fill' ? Color.white : Color.black);
	const form = h(owner.ownerDocument, 'form', { className: 'ash-sheet-color-form' }, picker.domNode);
	const title = channel === 'border' ? localize({ bundle: 'ash.artifacts', key: 'borderColorTitle' }, 'Border color')
		: channel === 'tab' ? localize({ bundle: 'ash.artifacts', key: 'sheetTabColor' }, 'Tab Color')
			: channel === 'dropdown' ? localize({ bundle: 'ash.artifacts', key: 'sheetDropdownColor' }, 'Option color') : colorLabels[channel];
	const dialog = store.add(new Dialog(container, title,
		[localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'), localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
		}, accessor.get(IHostService))));
	let color: string | undefined;
	store.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		color = Color.Format.CSS.formatHexA(picker.color, true);
		dialog.dispose();
	}));
	const result = dialog.show();
	picker.focus();
	await result;
	return color;
}
