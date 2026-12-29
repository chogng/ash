import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { artifactMenuPresentation } from '../../artifact/browser/widget/artifactContextMenu.js';
import type { SheetRange } from '../common/sheetRanges.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { fitsSheet, parseSheetRange, rangeLabel, validRangeName, type NamedRange, type Worksheet } from '../common/worksheet.js';
import { sheetMenuOptions } from './sheetContextMenu.js';

const title = localize({ bundle: 'ash.artifacts', key: 'namedRanges' }, 'Named ranges');
const small = { ...defaultButtonStyles, size: 'small' } as const;

function splitAddress(value: string) {
	const separator = value.lastIndexOf('!');
	return {
		sheet: separator < 0 ? undefined : value.slice(0, separator).trim().toUpperCase(),
		address: value.slice(separator + 1).trim().toUpperCase(),
	};
}

export interface RangeHost {
	focusGrid(): void;
	selection(): SheetRange;
	select(range: SheetRange): void;
	activate(index: number): void;
	change(run: () => void): void;
}

/** The menu can navigate to any visible sheet. Names and formulas belong to the active sheet. */
export class SheetNamedRanges extends Disposable {
	readonly element: HTMLElement;
	readonly address: InputBox;
	private menu?: DropdownMenuActionViewItem;
	private addressLabel = '';
	private readonly controls = this._register(new DisposableStore());
	private names?: Worksheet['namedRanges'];
	private readOnly = false;
	private sheetName = '';

	constructor(bar: HTMLElement, menus: IContextMenuProvider,
		private readonly book: WorkbookModel, private readonly host: RangeHost) {
		super();
		const address = this.address = this._register(new InputBox(bar, {
			presentation: 'inline-action', inputBoxStyles: defaultInputBoxStyles,
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'address' }, 'Go to cell'),
			tooltip: localize({ bundle: 'ash.artifacts', key: 'addressTooltip' }, 'Go to cell or range'),
			hoverAnchorPosition: AnchorPosition.Below,
			selectOnFocus: true,
			actions: [{
				id: 'sheet.namedRanges', label: title, tooltip: title,
				enabled: true, run: () => this.menu?.show(true),
			}],
			actionViewItemProvider: (action, options) => {
				this.menu = new DropdownMenuActionViewItem(action, () => this.actions(), {
					showContextMenu: request => menus.showContextMenu({
						...request, ...artifactMenuPresentation(sheetMenuOptions, request),
						getAnchor: () => this.address.element, focusRestore: request.dropdownTrigger, iconPlacement: 'none', ariaLabel: title,
					}),
				}, { ...options, compactIndicator: true });
				return this.menu;
			},
		}));
		address.element.classList.add('ash-sheet-address');
		this._register(address.onDidBlur(() => address.value = this.addressLabel));
		this._register(address.onKeyDown(event => {
			if (event.isComposing) return;
			if (event.key === 'Escape') {
				host.focusGrid();
			} else if (event.key === 'ArrowDown') {
				stopEvent(event);
				this.menu?.show(true);
			} else if (event.key === 'Enter') {
				stopEvent(event);
				const target = splitAddress(address.value);
				const sheet = target.sheet === undefined ? book.sheet : book.sheets.find(item => !item.hidden && item.name.toUpperCase() === target.sheet);
				const range = parseSheetRange(target.address) ?? sheet?.namedRanges?.find(entry => entry.name.toUpperCase() === target.address)?.range;
				if (sheet && range) this.navigate(sheet, range);
				else {
					address.select();
					status(localize({ bundle: 'ash.artifacts', key: 'invalidAddress' }, 'Enter a cell, a range or a name on a visible sheet.'));
				}
			}
		}));
		this.element = h(bar.ownerDocument, 'section', { className: 'ash-sheet-names', attributes: { 'aria-label': title } });
		this.element.hidden = true;
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key !== 'Escape' || event.isComposing) return;
			stopEvent(event);
			if (this.element.querySelector('form')) this.show();
			else this.close();
		}));
	}

	updateAddress(label: string): void {
		this.addressLabel = label;
		if (!this.address.hasFocus()) this.address.value = label;
	}

	private navigate(sheet: Worksheet, range: SheetRange): void {
		if (!fitsSheet(sheet, range.bottom, range.right)) {
			status(localize({ bundle: 'ash.artifacts', key: 'sheetLimit' }, 'This range exceeds the worksheet size limit.'));
			return;
		}
		if (this.book.sheet !== sheet) this.host.activate(this.book.sheets.indexOf(sheet));
		if (this.book.sheet === sheet) this.host.select(range);
	}

	actions(): IAction[] {
		const entries = this.book.sheets.flatMap((sheet, index) => sheet.hidden ? [] : (sheet.namedRanges ?? []).map((entry, i) => ({
			id: 'sheet.name.' + index + '.' + i, label: entry.name, labelDescription: sheet.name + '!' + rangeLabel(entry.range),
			enabled: true, tooltip: '', run: () => {
				if (!sheet.namedRanges?.includes(entry) || sheet.hidden) return;
				this.navigate(sheet, entry.range);
			},
		})));
		return Separator.join(entries, [
			{ id: 'sheet.nameRange', label: localize({ bundle: 'ash.artifacts', key: 'nameRange' }, 'Name this range'), enabled: !this.book.sheet.protected, tooltip: '', run: () => this.show('new') },
			{ id: 'sheet.manageNames', label: localize({ bundle: 'ash.artifacts', key: 'manageNames' }, 'Manage named ranges'), enabled: true, tooltip: '', run: () => this.show() },
		]);
	}

	hide(): void {
		this.menu?.hide();
		this.controls.clear();
		this.element.hidden = true;
		this.element.replaceChildren();
		this.names = undefined;
	}

	private close(): void {
		this.hide();
		this.menu?.focus();
	}

	refresh(): void {
		if (this.element.hidden) return;
		const sheet = this.book.sheet;
		if (this.names !== sheet.namedRanges || this.readOnly !== !!sheet.protected || this.sheetName !== sheet.name) {
			this.show(undefined, this.element.contains(this.element.ownerDocument.activeElement));
		}
	}

	show(edit?: NamedRange | 'new', focus = true): void {
		this.controls.clear();
		const panel = this.element;
		const doc = panel.ownerDocument;
		const sheet = this.book.sheet;
		this.readOnly = !!sheet.protected;
		this.names = sheet.namedRanges;
		this.sheetName = sheet.name;
		const header = h(doc, 'header', {}, h(doc, 'strong', title));
		const close = this.controls.add(new Button(header, {
			...small, label: localize({ bundle: 'ash.artifacts', key: 'closeNames' }, 'Close named ranges'),
			iconOnly: true, icon: Lxicon.closeLarge, onClick: () => this.close(),
		}));
		const body = h(doc, 'div', { className: 'ash-sheet-names-body' });
		panel.replaceChildren(header, body);
		panel.hidden = false;
		let target: Button | InputBox = close;
		if (this.readOnly) {
			body.append(h(doc, 'span', localize({ bundle: 'ash.artifacts', key: 'sheetProtected' }, 'Protected sheet')));
		} else if (edit) {
			target = this.form(body, edit === 'new' ? undefined : edit);
		} else {
			target = this.controls.add(new Button(body, {
				...small, presentation: 'secondary', label: localize({ bundle: 'ash.artifacts', key: 'addName' }, 'Add named range'), onClick: () => this.show('new'),
			}));
		}
		if (!this.names?.length && !this.readOnly) {
			body.append(h(doc, 'span', localize({ bundle: 'ash.artifacts', key: 'namedRangeHint' }, 'Use a name to jump to a range or reference it in a formula on this sheet, such as =SUM(Sales).')));
		}
		for (const item of this.names ?? []) {
			const row = h(doc, 'div', { className: 'ash-sheet-name-row' });
			const jump = this.controls.add(new Button(row, { ...small, label: item.name, onClick: () => this.host.select(item.range) }));
			jump.element.append(h(doc, 'small', sheet.name + '!' + rangeLabel(item.range)));
			if (!this.readOnly && !edit) {
				this.controls.add(new Button(row, {
					...small, icon: Lxicon.edit, iconOnly: true, onClick: () => this.show(item),
					label: localize({ bundle: 'ash.artifacts', key: 'editName' }, 'Edit {0}', item.name),
				}));
				this.controls.add(new Button(row, {
					...small, icon: Lxicon.trash, iconOnly: true, onClick: () => this.host.change(() => this.book.editNamedRange(item)),
					label: localize({ bundle: 'ash.artifacts', key: 'removeName' }, 'Delete name {0}', item.name),
				}));
			}
			body.append(row);
		}
		if (focus) target.focus();
	}

	private form(parent: HTMLElement, current?: NamedRange): InputBox {
		const doc = parent.ownerDocument;
		const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
		parent.append(form);
		const field = (label: string, value: string) => {
			const caption = h(doc, 'label', label);
			const row = h(doc, 'div', { className: 'ash-sheet-format-field' }, caption);
			form.append(row);
			const box = this.controls.add(new InputBox(row, { presentation: 'field', inputBoxStyles: defaultInputBoxStyles }));
			box.inputElement.id = caption.htmlFor = generateUuid();
			box.value = value;
			return { box, row };
		};
		const name = field(localize({ bundle: 'ash.artifacts', key: 'rangeName' }, 'Name'), current?.name ?? '').box;
		const qualified = (range: SheetRange) => this.book.sheet.name + '!' + rangeLabel(range);
		const cells = field(localize({ bundle: 'ash.artifacts', key: 'rangeAddress' }, 'Range'), qualified(current?.range ?? this.host.selection()));
		cells.row.classList.add('range');
		const use = localize({ bundle: 'ash.artifacts', key: 'ruleSelection' }, 'Use selection');
		this.controls.add(new Button(cells.row, {
			...small, label: use, title: use, icon: Lxicon.sheets, iconOnly: true,
			onClick: () => { cells.box.value = qualified(this.host.selection()); cells.box.focus(); },
		}));
		const error = h(doc, 'div', { attributes: { role: 'alert' } });
		const actions = h(doc, 'footer');
		form.append(error, actions);
		this.controls.add(new Button(actions, { ...small, label: localize('dialog.cancel', 'Cancel'), onClick: () => this.show() }));
		const save = this.controls.add(new Button(actions, {
			...small, type: 'submit', presentation: 'primary', label: localize({ bundle: 'ash.artifacts', key: 'saveName' }, 'Save'),
		}));
		const validate = () => {
			const label = name.value.trim();
			const target = splitAddress(cells.box.value);
			const range = parseSheetRange(target.address);
			let message = '';
			if (label && !validRangeName(label)) message = localize({ bundle: 'ash.artifacts', key: 'invalidRangeName' }, 'Use up to 100 letters, digits or underscores. A name cannot start with a digit or be a cell address.');
			else if (this.names?.some(entry => entry !== current && entry.name.toUpperCase() === label.toUpperCase())) message = localize({ bundle: 'ash.artifacts', key: 'duplicateRangeName' }, 'This name is already used on this sheet.');
			else if (target.sheet !== undefined && target.sheet !== this.book.sheet.name.toUpperCase()) message = localize({ bundle: 'ash.artifacts', key: 'wrongRangeSheet' }, 'Choose a range on {0}.', this.book.sheet.name);
			else if (!range) message = localize({ bundle: 'ash.artifacts', key: 'ruleInvalidRange' }, 'Enter a cell or range such as C2:C10.');
			else if (!fitsSheet(this.book.sheet, range.bottom, range.right)) message = localize({ bundle: 'ash.artifacts', key: 'sheetLimit' }, 'This range exceeds the worksheet size limit.');
			error.textContent = message;
			save.enabled = !!label && !message;
			return save.enabled && range ? { name: label, range } : undefined;
		};
		this.controls.add(name.onDidChange(validate));
		this.controls.add(cells.box.onDidChange(validate));
		this.controls.add(addDisposableListener(form, 'submit', event => {
			event.preventDefault();
			const next = validate();
			if (next) this.host.change(() => this.book.editNamedRange(current, next));
		}));
		validate();
		return name;
	}
}
