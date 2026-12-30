import { addDisposableListener } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import type { MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { type IAction, SubmenuAction } from '../../../../base/common/actions.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { wrappingLabels } from './sheetLabels.js';
import { CellFormat, cellFontSize, cellFontSizes, fontSizeFormat } from '../common/sheetFormats.js';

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

export class SheetMenuInput implements IAction {
	readonly tooltip = '';
	readonly enabled = true;
	constructor(
		readonly id: string, readonly label: string,
		readonly results?: (query: string) => readonly IAction[],
		readonly run: (value: string) => void = () => { },
	) { }
}

export class SheetMenuInputItem extends ActionViewItem {
	private input!: InputBox;

	declare readonly action: SheetMenuInput;

	constructor(action: SheetMenuInput, private readonly options: MenuActionViewItemOptions) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-sheet-menu-search');
		const { action } = this;
		const { results } = action;
		const input = this.input = this._register(results
			? new SessionsSearchBox(container, action.label, { variant: 'embedded' })
			: new InputBox(container, { presentation: 'inline', inputBoxStyles: defaultInputBoxStyles, placeholder: action.label, ariaLabel: action.label }));
		if (results) this._register(input.onDidChange(() => this.options.setMenuActions?.([action, ...results(input.value.trim())])));
		this._register(addDisposableListener(input.inputElement, 'keydown', event => {
			if (!event.isComposing && ['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) return;
			event.stopPropagation();
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			const value = input.value.trim();
			if (!value) return;
			if (results) {
				const first = results(value)[0];
				if (first?.enabled) this.runActionWithContext(first);
			} else this.runActionWithContext(action, value);
		}));
		// ActionBar attaches the row after render. A native host may focus its menu later.
		queueMicrotask(() => {
			const menu = container.closest<HTMLElement>('[role="menu"]');
			if (this.isDisposed || !menu) return;
			if (menu.matches(':focus')) input.focus();
			else this._register(addDisposableListener(menu, 'focus', () => input.focus(), { once: true }));
		});
	}

	override focus(): void { this.input.focus(); }
	override setTabbable(tabbable: boolean): void { this.input.inputElement.tabIndex = tabbable ? 0 : -1; }
}
