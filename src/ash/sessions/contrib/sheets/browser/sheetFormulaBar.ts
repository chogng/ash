import './sheetFormulaBar.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import type { CellAddress } from '../common/worksheet.js';
import { SheetFormulaEditor } from './sheetFormulaEditor.js';
import { SheetFunctionPicker } from './sheetFunctionPicker.js';
import type { SheetGrid } from './sheetGrid.js';
import { SheetNamedRanges, type RangeHost } from './sheetNamedRanges.js';

export interface FormulaBarHost extends RangeHost {
	focusGrid(): void;
	cancelEdit(): void;
}

/** The address and formula inputs keep their drafts and selection across toolbar updates. */
export class SheetFormulaBar extends Disposable {
	readonly element: HTMLElement;
	readonly input: HTMLInputElement;
	readonly editor: SheetFormulaEditor;
	private readonly names: SheetNamedRanges;
	private readonly functions: SheetFunctionPicker;
	private readonly address: HTMLInputElement;
	private addressLabel = '';

	constructor(
		document: Document, private readonly source: WorkbookModel, grid: SheetGrid, host: FormulaBarHost,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
	) {
		super();
		const bar = this.element = h(document, 'div', { className: 'ash-sheet-formula-bar' });
		this._register(toDisposable(() => bar.remove()));
		const address = this.address = h(document, 'input', {
			className: 'ash-sheet-address', attributes: {
				'aria-label': localize({ bundle: 'ash.artifacts', key: 'address' }, 'Go to cell'), spellcheck: 'false',
			}
		});
		bar.append(address);
		this.names = this._register(new SheetNamedRanges(bar, address, menus, source, host));
		this._register(addDisposableListener(address, 'focus', () => address.select()));
		this._register(addDisposableListener(address, 'blur', () => address.value = this.addressLabel));
		this._register(addDisposableListener(address, 'keydown', event => {
			if (!event.isComposing && event.key === 'Escape') host.focusGrid();
		}));

		this.input = h(document, 'input', {
			className: 'ash-sheet-formula', attributes: {
				'aria-label': localize({ bundle: 'ash.artifacts', key: 'formulaBar' }, 'Formula bar'),
				placeholder: localize({ bundle: 'ash.artifacts', key: 'formulaPlaceholder' }, 'Type a value or start a formula with ='), spellcheck: 'false',
			}
		});
		const names = () => source.sheet.namedRanges ?? [];
		this.functions = this._register(instantiation.createInstance(SheetFunctionPicker, bar, this.input, names));
		bar.append(this.input);
		this.editor = this._register(new SheetFormulaEditor(this.input, grid, this.functions, names, host.cancelEdit));
	}

	get namesPanel(): HTMLElement { return this.names.element; }
	manageNames(): void { this.names.show(); }
	insertFunction(): void { this.functions.toggle(); }

	focusAddress(): void {
		this.address.focus();
		this.address.select();
	}

	keyDown(event: KeyboardEvent, active: CellAddress): boolean {
		return this.functions.keyDown(event) || this.editor.keyDown(event, active);
	}

	update(address: string, value: string): void {
		this.addressLabel = address;
		if (this.address.ownerDocument.activeElement !== this.address) this.address.value = address;
		if (this.input.value !== value) this.input.value = value;
	}

	refresh(): void {
		this.names.refresh();
		this.input.readOnly = !!this.source.sheet.protected;
		this.functions.enabled = !this.element.hidden && !this.input.readOnly;
	}

	setVisible(visible: boolean): void {
		this.element.hidden = !visible;
		this.functions.enabled = visible && !this.input.readOnly;
	}

	hideMenus(): void {
		this.editor.clear();
		this.names.hide();
	}
}
