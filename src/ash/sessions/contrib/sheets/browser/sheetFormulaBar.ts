import './sheetFormulaBar.css';
import { h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import type { CellAddress } from '../common/worksheet.js';
import { SheetFormulaEditor } from './sheetFormulaEditor.js';
import { SheetFunctionPicker } from './sheetFunctionPicker.js';
import type { SheetGrid } from './sheetGrid.js';
import { SheetNamedRanges, type RangeHost } from './sheetNamedRanges.js';

export interface FormulaBarHost extends RangeHost {
	cancelEdit(): void;
}

/** The address and formula inputs keep their drafts and selection across toolbar updates. */
export class SheetFormulaBar extends Disposable {
	readonly element: HTMLElement;
	private readonly formula: InputBox;
	readonly editor: SheetFormulaEditor;
	private readonly names: SheetNamedRanges;
	private readonly functions: SheetFunctionPicker;

	constructor(
		document: Document, private readonly source: WorkbookModel, grid: SheetGrid, host: FormulaBarHost,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
	) {
		super();
		const bar = this.element = h(document, 'div', { className: 'ash-sheet-formula-bar' });
		this._register(toDisposable(() => bar.remove()));
		this.names = this._register(new SheetNamedRanges(bar, menus, source, host));

		this.formula = this._register(new InputBox(bar, {
			presentation: 'inline', inputBoxStyles: defaultInputBoxStyles,
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'formulaBar' }, 'Formula bar'),
			placeholder: localize({ bundle: 'ash.artifacts', key: 'formulaPlaceholder' }, 'Type a value or start a formula with ='),
		}));
		this.formula.element.classList.add('ash-sheet-formula');
		const names = () => source.sheet.namedRanges ?? [];
		this.functions = this._register(instantiation.createInstance(SheetFunctionPicker, bar, this.input, names));
		bar.append(this.formula.element);
		this.editor = this._register(new SheetFormulaEditor(this.input, grid, this.functions, names, host.cancelEdit));
	}

	get input(): HTMLInputElement { return this.formula.inputElement; }
	get namesPanel(): HTMLElement { return this.names.element; }
	manageNames(): void { this.names.show(); }
	insertFunction(): void { this.functions.toggle(); }

	focusAddress(): void {
		this.names.address.focus();
		this.names.address.select();
	}

	keyDown(event: KeyboardEvent, active: CellAddress): boolean {
		return this.functions.keyDown(event) || this.editor.keyDown(event, active);
	}

	update(address: string, value: string): void {
		this.names.updateAddress(address);
		this.formula.value = value;
	}

	refresh(): void {
		this.names.refresh();
		this.formula.readOnly = !!this.source.sheet.protected;
		this.functions.enabled = !this.element.hidden && !this.formula.readOnly;
	}

	setVisible(visible: boolean): void {
		this.element.hidden = !visible;
		this.functions.enabled = visible && !this.formula.readOnly;
	}

	hideMenus(): void {
		this.editor.clear();
		this.names.hide();
	}
}
