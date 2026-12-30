import './sheetFormulaBar.css';
import { h, addDisposableListener, getWindow, stopEvent } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Disposable, toDisposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import type { CellAddress } from '../common/sheetCells.js';
import { SheetFunctionPicker } from './sheetFunctionPicker.js';
import { SheetNamedRanges, type RangeHost } from './sheetNamedRanges.js';
import type { SheetGrid } from './sheetGrid.js';
import { cellRange, rangeLabel } from '../common/sheetRanges.js';
import { ContextView } from '../../../../base/browser/ui/contextview/contextview.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { formulaHelp, type FormulaGuide } from '../common/sheetFormulaHelp.js';

type Editor = HTMLInputElement | HTMLTextAreaElement;
const palette = ['blue', 'orange', 'green', 'purple', 'red', 'yellow'].map(name => 'var(--ash-charts-' + name + ')');

interface Pointed {
	readonly start: number;
	readonly end: number;
	readonly anchor: CellAddress;
	readonly to: CellAddress;
}

let guideId = 0;

export interface FormulaBarHost extends RangeHost {
	cancelEdit(): void;
}

/** The address and formula inputs keep their drafts and selection across toolbar updates. */
export class SheetFormulaBar extends Disposable {
	readonly element: HTMLElement;
	private readonly formula: InputBox;
	readonly names: SheetNamedRanges;
	private readonly functions: SheetFunctionPicker;

	private readonly listeners = this._register(new DisposableStore());
	private readonly popup: ContextView;
	private readonly hint: HTMLElement;
	private readonly mirror: HTMLElement;
	private activeInput?: Editor;
	private pointed?: Pointed;
	private writing = false;
	private caret = -1;
	private end = -1;
	private canPoint = false;

	constructor(
		document: Document, private readonly source: WorkbookModel, private readonly grid: SheetGrid, private readonly host: FormulaBarHost,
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
		this.functions = this._register(instantiation.createInstance(SheetFunctionPicker, bar, this.input, () => source.sheet.namedRanges ?? []));
		bar.append(this.formula.element);
		this.popup = this._register(new ContextView(document.body));
		this.hint = h(document, 'div', { className: 'ash-sheet-argument-guide', attributes: { id: 'ash-sheet-argument-' + ++guideId, role: 'status', 'aria-atomic': 'true' } });
		this.mirror = h(document, 'div', { className: 'ash-sheet-formula-mirror', attributes: { 'aria-hidden': 'true' } });
		this._register(addDisposableListener(this.input, 'focus', () => this.updateReferences(this.input)));
	}

	get input(): HTMLInputElement { return this.formula.inputElement; }
	insertFunction(): void { this.functions.toggle(); }

	focusAddress(): void {
		this.names.address.focus();
		this.names.address.select();
	}

	update(address: string, value: string, readOnly: boolean): void {
		this.names.updateAddress(address);
		this.formula.value = value;
		this.formula.readOnly = readOnly;
		this.functions.enabled = !this.element.hidden && !readOnly;
	}

	setVisible(visible: boolean): void {
		this.element.hidden = !visible;
		this.functions.enabled = visible && !this.formula.readOnly;
	}

	hideMenus(): void {
		this.clearReferences();
		this.names.hide();
	}

	updateReferences(input: Editor, typed = false): void {
		if (input.readOnly || !input.value.startsWith('=') || input.value.length > 4097 || input.ownerDocument.activeElement !== input) {
			this.clearReferences();
			return;
		}
		if (this.activeInput !== input) {
			if (this.activeInput) this.clearReferences();
			this.activeInput = input;
			this.listeners.add(addDisposableListener(input, 'blur', () => this.clearReferences()));
			this.listeners.add(addDisposableListener(input, 'scroll', () => this.align()));
			this.listeners.add(addDisposableListener(input.ownerDocument, 'selectionchange', () => {
				if (input.selectionStart !== this.caret || input.selectionEnd !== this.end) this.updateReferences(input);
			}));
			const layout = this.listeners.add(new AnimationFrameScheduler(getWindow(input), () => this.align()));
			this.listeners.add(observeElementSize(input, () => layout.schedule()));
		}
		this.caret = input.selectionStart ?? input.value.length;
		this.end = input.selectionEnd ?? this.caret;
		if (!this.writing) this.pointed = undefined;
		const state = formulaHelp(input.value, this.caret, this.source.sheet.namedRanges ?? []);
		this.canPoint = state.canPoint || state.references.some(ref => ref.start === this.caret && ref.end === this.end);
		if (typed && !this.writing && this.caret === this.end) this.functions.suggest(input, state.prefix);
		else this.functions.hide();

		const colors = new Map(state.references.map(ref => [ref.color, { range: ref.range, color: palette[ref.color % palette.length] }]));
		this.grid.setFormulaReferences([...colors.values()]);
		const guide = this.functions.visible ? undefined : state.guide;
		const marks = state.references.map(ref => ({ start: ref.start, end: ref.end, color: palette[ref.color % palette.length] }));
		if (this.caret === this.end && state.brackets) {
			for (const start of state.brackets) marks.push({ start, end: start + 1, color: '' });
		}
		this.mirror.replaceChildren();
		let offset = 0;
		for (const { start, end, color } of marks.sort((a, b) => a.start - b.start)) {
			const mark = h(input.ownerDocument, 'span', {}, input.value.slice(start, end));
			if (color) mark.style.color = color;
			else mark.className = 'bracket';
			this.mirror.append(input.value.slice(offset, start), mark);
			offset = end;
		}
		this.mirror.append(input.value.slice(offset));
		// Native input selection and IME composition take precedence over syntax coloring.
		const colored = marks.length > 0 && this.caret === this.end;
		input.classList.toggle('formula-colored', colored);
		if (colored) input.parentElement!.append(this.mirror);
		else this.mirror.remove();
		this.align();
		if (guide) this.showGuide(input, guide);
		else this.popup.hide();
	}

	private align(): void {
		const input = this.activeInput;
		if (!input) return;
		if (this.mirror.isConnected) {
			const { style } = this.mirror;
			style.left = input.offsetLeft + 'px';
			style.top = input.offsetTop + 'px';
			style.width = input.offsetWidth + 'px';
			style.height = input.offsetHeight + 'px';
			this.mirror.scrollLeft = input.scrollLeft;
			this.mirror.scrollTop = input.scrollTop;
		}
		if (this.popup.visible) this.popup.layout();
	}

	private showGuide(input: Editor, guide: FormulaGuide): void {
		const { item, active, parameters } = guide;
		this.hint.replaceChildren(item.name + '(');
		for (const [i, label] of parameters.entries()) {
			if (i) this.hint.append(', ');
			this.hint.append(i === active ? h(input.ownerDocument, 'strong', { attributes: { 'aria-current': 'true' } }, label) : label);
		}
		this.hint.append(')');
		this.hint.setAttribute('aria-label', item.name + ', ' + (guide.index + 1) + ', ' + (parameters[active] ?? ''));
		if (this.popup.visible) { this.popup.layout(); return; }
		input.setAttribute('aria-describedby', this.hint.id);
		this.popup.show({
			anchor: input, content: this.hint, gap: 3, blockOutsidePointer: false,
			isTargetWithin: node => this.grid.element.contains(node) || node === input,
			onEscape: () => {
				this.popup.hide();
				this.host.cancelEdit();
				return true;
			},
			onHide: () => input.removeAttribute('aria-describedby'),
		});
	}

	point(address: CellAddress, extend: boolean): boolean {
		const input = this.activeInput;
		if (!input || input.readOnly || input.ownerDocument.activeElement !== input || !this.canPoint && !this.pointed) return false;
		const start = this.pointed?.start ?? this.caret;
		const end = this.pointed?.end ?? this.end;
		const anchor = extend && this.pointed ? this.pointed.anchor : address;
		const label = rangeLabel(cellRange(anchor, address));
		this.pointed = { start, end: start + label.length, anchor, to: address };
		this.writing = true;
		try {
			input.setRangeText(label, start, end, 'end');
			input.dispatchEvent(new (getWindow(input).Event)('input', { bubbles: true }));
		} finally { this.writing = false; }
		return true;
	}

	keyDown(event: KeyboardEvent, active: CellAddress): boolean {
		if (this.functions.keyDown(event)) return true;
		if (event.target !== this.activeInput || event.altKey || event.metaKey || event.ctrlKey || this.functions.visible) return false;
		if (!this.pointed && (!this.canPoint || this.caret !== this.activeInput?.value.length)) return false;
		let { row, column } = this.pointed?.to ?? active;
		switch (event.key) {
			case 'ArrowUp': row--; break;
			case 'ArrowDown': row++; break;
			case 'ArrowLeft': column--; break;
			case 'ArrowRight': column++; break;
			default: return false;
		}
		stopEvent(event);
		if (row >= 0 && column >= 0 && row < this.grid.rowCount && column < this.grid.columnCount) {
			this.point({ row, column }, event.shiftKey);
		}
		return true;
	}

	clearReferences(): void {
		this.functions.hide();
		if (!this.activeInput) return;
		this.listeners.clear();
		this.popup.hide();
		this.activeInput.classList.remove('formula-colored');
		this.mirror.remove();
		this.grid.setFormulaReferences([]);
		this.activeInput = undefined;
		this.pointed = undefined;
		this.canPoint = false;
	}

	override dispose(): void {
		this.clearReferences();
		super.dispose();
	}
}
