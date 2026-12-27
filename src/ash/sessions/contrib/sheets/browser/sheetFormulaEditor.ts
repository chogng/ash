import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { ContextView } from '../../../../base/browser/ui/contextview/contextview.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { formulaHelp, type FormulaGuide } from '../common/sheetFormulaHelp.js';
import { rangeLabel, type CellAddress, type NamedRange } from '../common/worksheet.js';
import type { SheetFunctionPicker } from './sheetFunctionPicker.js';
import type { SheetGrid } from './sheetGrid.js';

type Editor = HTMLInputElement | HTMLTextAreaElement;
const palette = ['blue', 'orange', 'green', 'purple', 'red', 'yellow'].map(name => 'var(--ash-charts-' + name + ')');

interface Pointed {
	readonly start: number;
	readonly end: number;
	readonly anchor: CellAddress;
	readonly to: CellAddress;
}

let guideId = 0;

/** Keeps the native editor, its selection and the worksheet in sync while a formula is being entered. */
export class SheetFormulaEditor extends Disposable {
	private readonly listeners = this._register(new DisposableStore());
	private readonly popup: ContextView;
	private readonly hint: HTMLElement;
	private readonly mirror: HTMLElement;
	private input?: Editor;
	private pointed?: Pointed;
	private writing = false;
	private caret = -1;
	private end = -1;
	private canPoint = false;

	constructor(private readonly bar: HTMLInputElement, private readonly grid: SheetGrid,
		private readonly picker: SheetFunctionPicker, private readonly names: () => readonly NamedRange[],
		private readonly cancel: () => void) {
		super();
		const doc = bar.ownerDocument;
		this.popup = this._register(new ContextView(doc.body));
		this.hint = h(doc, 'div', { className: 'ash-sheet-argument-guide', attributes: { id: 'ash-sheet-argument-' + ++guideId, role: 'status', 'aria-atomic': 'true' } });
		this.mirror = h(doc, 'div', { className: 'ash-sheet-formula-mirror', attributes: { 'aria-hidden': 'true' } });
		this._register(addDisposableListener(bar, 'focus', () => this.refresh(bar)));
	}

	refresh(input: Editor, typed = false): void {
		if (input.readOnly || !input.value.startsWith('=') || input.value.length > 4097 || input.ownerDocument.activeElement !== input) {
			this.clear();
			return;
		}
		if (this.input !== input) {
			if (this.input) this.clear();
			this.input = input;
			this.listeners.add(addDisposableListener(input, 'blur', () => this.clear()));
			this.listeners.add(addDisposableListener(input, 'scroll', () => this.align()));
			this.listeners.add(addDisposableListener(input.ownerDocument, 'selectionchange', () => {
				if (input.selectionStart !== this.caret || input.selectionEnd !== this.end) this.refresh(input);
			}));
			const layout = this.listeners.add(new AnimationFrameScheduler(getWindow(input), () => this.align()));
			this.listeners.add(observeElementSize(input, () => layout.schedule()));
		}
		this.caret = input.selectionStart ?? input.value.length;
		this.end = input.selectionEnd ?? this.caret;
		if (!this.writing) this.pointed = undefined;
		const state = formulaHelp(input.value, this.caret, this.names());
		this.canPoint = state.canPoint || state.references.some(ref => ref.start === this.caret && ref.end === this.end);
		if (typed && !this.writing && this.caret === this.end) this.picker.suggest(input, state.prefix);
		else this.picker.hide();

		const colors = new Map(state.references.map(ref => [ref.color, { range: ref.range, color: palette[ref.color % palette.length] }]));
		this.grid.setFormulaReferences([...colors.values()]);
		const guide = this.picker.visible ? undefined : state.guide;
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
		const input = this.input;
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
				this.cancel();
				return true;
			},
			onHide: () => input.removeAttribute('aria-describedby'),
		});
	}

	point(address: CellAddress, extend: boolean): boolean {
		const input = this.input;
		if (!input || input.readOnly || input.ownerDocument.activeElement !== input || !this.canPoint && !this.pointed) return false;
		const start = this.pointed?.start ?? this.caret;
		const end = this.pointed?.end ?? this.end;
		const anchor = extend && this.pointed ? this.pointed.anchor : address;
		const label = rangeLabel({
			top: Math.min(anchor.row, address.row), left: Math.min(anchor.column, address.column),
			bottom: Math.max(anchor.row, address.row), right: Math.max(anchor.column, address.column),
		});
		this.pointed = { start, end: start + label.length, anchor, to: address };
		this.writing = true;
		try {
			input.setRangeText(label, start, end, 'end');
			input.dispatchEvent(new (getWindow(input).Event)('input', { bubbles: true }));
		} finally { this.writing = false; }
		return true;
	}

	keyDown(event: KeyboardEvent, active: CellAddress): boolean {
		if (event.target !== this.input || event.altKey || event.metaKey || event.ctrlKey || this.picker.visible) return false;
		if (!this.pointed && (!this.canPoint || this.caret !== this.input?.value.length)) return false;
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

	clear(): void {
		this.picker.hide();
		if (!this.input) return;
		this.listeners.clear();
		this.popup.hide();
		this.input.classList.remove('formula-colored');
		this.mirror.remove();
		this.grid.setFormulaReferences([]);
		this.input = undefined;
		this.pointed = undefined;
		this.canPoint = false;
	}

	override dispose(): void {
		this.clear();
		super.dispose();
	}
}
