import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAxisAlignment, AnchorPosition, ContextViewFocusRestore, ContextView } from '../../../../base/browser/ui/contextview/contextview.js';
import { getHoverDelegate, type IManagedHover } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { SimpleSuggestList } from '../../../../workbench/services/suggest/browser/simpleSuggestWidget.js';
import { Disposable, DisposableMap, toDisposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IContextViewService, IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { localize } from '../../../../nls.js';
import { canCalculate } from '../common/sheetFunctionRuntime.js';
import { formulaHelp, functionGroups, functionsLabel, suggestFunctions, type SheetFunction, type FormulaGuide } from '../common/sheetFunctions.js';
import { rangeLabel, type CellAddress, cellRange } from '../common/sheetCells.js';

import './media/sheetFormulaBar.css';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { SheetNamedRanges } from './sheetNamedRanges.js';
import { numberLabels } from './sheetLabels.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';

type SheetSuggestion = (Omit<SheetFunction, 'parameters'> & { readonly heading?: string; })
	| { readonly name: string; readonly detail: string; readonly insertText: string; };
const allFunctions: SheetSuggestion[] = functionGroups.flatMap(({ label, items }) =>
	items.map((item, index) => index ? item : { ...item, heading: label }));
const insertLabel = localize({ bundle: 'ash.artifacts', key: 'sheetCellInsert' }, 'Insert into cell');

const palette = ['blue', 'orange', 'green', 'purple', 'red', 'yellow'].map(name => 'var(--ash-charts-' + name + ')');

interface Pointed {
	readonly start: number;
	readonly end: number;
	readonly anchor: CellAddress;
	readonly to: CellAddress;
}

let guideId = 0;

/** The address and formula inputs keep their drafts and selection across toolbar updates. */
export class SheetFormulaBar extends Disposable {
	readonly element: HTMLElement;
	private readonly formula: InputBox<true>;
	readonly names: SheetNamedRanges;
	private readonly functionButton: Button;
	private readonly functionMenu: HTMLElement;
	private readonly suggestions: SimpleSuggestList<SheetSuggestion>;
	private readonly functionHints = this._register(new DisposableMap<HTMLElement, IManagedHover>());
	private suggestionStart = 0;
	private previousFormula?: string;

	private readonly listeners = this._register(new DisposableStore());
	private readonly popup: ContextView;
	private readonly hint: HTMLElement;
	private readonly mirror: HTMLElement;
	private activeInput?: HTMLTextAreaElement;
	private pointed?: Pointed;
	private writing = false;
	private caret = -1;
	private end = -1;
	private canPoint = false;

	constructor(
		private readonly editor: SheetEditorWidget,
		@IContextViewService private readonly views: IContextViewService,
		@IContextMenuService menus: IContextMenuService,
	) {
		super();
		const document = editor.domNode.ownerDocument;
		const bar = this.element = h(document, 'div', { className: 'ash-sheet-formula-bar' });
		this._register(toDisposable(() => bar.remove()));
		this.names = this._register(new SheetNamedRanges(bar, menus, editor));

		this.formula = this._register(new InputBox(bar, {
			presentation: 'inline', flexibleHeight: true, inputBoxStyles: defaultInputBoxStyles,
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'formulaBar' }, 'Formula bar'),
			placeholder: localize({ bundle: 'ash.artifacts', key: 'formulaPlaceholder' }, 'Type a value or start a formula with ='),
		}));
		this.formula.element.classList.add('ash-sheet-formula');
		this.functionButton = this._register(new Button(bar, {
			label: functionsLabel, title: functionsLabel, icon: Lxicon.formula, iconOnly: true, onClick: () => this.insertFunction(),
		}));
		this.functionButton.element.setAttribute('aria-haspopup', 'listbox');
		this.functionButton.element.setAttribute('aria-expanded', 'false');
		this._register(addDisposableListener(this.functionButton.element, 'mousedown', event => event.preventDefault()));
		this.functionMenu = h(document, 'div', { className: 'ash-sheet-functions' });
		this.suggestions = this._register(new SimpleSuggestList<SheetSuggestion>(this.functionMenu, {
			role: 'listbox', ariaLabel: functionsLabel, domFocusable: false, scrollbarTabStop: false, focusOnMouseMove: false,
			isInteractiveTarget: target => (target as HTMLElement | null)?.classList?.contains('ash-sheet-function-heading') ?? false,
			getHeight: item => 'heading' in item && item.heading ? 52 : 28,
			accessibilityProvider: { getAriaLabel: item => item.name },
			renderItem: (item, _, row) => {
				const option = h(document, 'div', { className: 'ash-sheet-function' }, item.name);
				if ('detail' in item) {
					option.classList.add('named');
					option.append(h(document, 'span', {}, item.detail));
					row.setAttribute('aria-description', item.detail);
					return option;
				}
				const description = canCalculate(item.name) ? item.description : item.description + ' · '
					+ localize({ bundle: 'ash.artifacts', key: 'sheetFunctionInsertOnly' }, 'Insertion only. Local calculation is unavailable.');
				const hint = h(document, 'div', { className: 'ash-sheet-function-hint' },
					h(document, 'div', {}, item.signature), h(document, 'div', {}, description));
				row.setAttribute('aria-description', item.signature + '. ' + description);
				this.functionHints.set(row, getHoverDelegate().setupHover({
					target: option, content: hint, groupId: 'sheet.functions', allowInMenu: true,
					anchorAxisAlignment: AnchorAxisAlignment.Horizontal, anchorPosition: AnchorPosition.Below, gap: 22,
				}));
				if (!item.heading) return option;
				const group = document.createDocumentFragment();
				group.append(h(document, 'div', { className: 'ash-sheet-function-heading', attributes: { 'aria-hidden': 'true' } }, item.heading), option);
				return group;
			},
			onDidRemoveRow: row => this.functionHints.deleteAndDispose(row),
		}));
		this._register(this.suggestions.onDidChangeActive(({ index, browserEvent }) => {
			const row = this.suggestions.row(index);
			if (row && browserEvent?.type === 'keydown') this.functionHints.get(row)?.show();
		}));
		this._register(this.suggestions.onDidAccept(({ item }) => this.acceptSuggestion(item)));
		// Focus stays in the editor, outside the menu. Close the list and its
		// hovered signature together before the tooltip consumes Escape.
		this._register(addDisposableListener(getWindow(bar), 'keydown', event => {
			if (event.key === 'Escape' && event.target === this.suggestions.input && !event.isComposing) {
				stopEvent(event);
				this.hideSuggestions();
			}
		}, true));
		bar.append(this.formula.element);
		this.popup = this._register(new ContextView(document.body));
		this.hint = h(document, 'div', { className: 'ash-sheet-argument-guide', attributes: { id: 'ash-sheet-argument-' + ++guideId, role: 'status', 'aria-atomic': 'true' } });
		this.mirror = h(document, 'div', { className: 'ash-sheet-formula-mirror', attributes: { 'aria-hidden': 'true' } });
		this._register(addDisposableListener(this.input, 'focus', () => this.updateReferences(this.input)));
	}

	get input(): HTMLTextAreaElement { return this.formula.inputElement; }

	private set functionsEnabled(value: boolean) {
		this.functionButton.enabled = value;
		if (!value) this.hideSuggestions();
	}

	insertFunction(): void {
		if (!this.functionButton.enabled || this.input.readOnly) return;
		if (this.suggestions.input) { this.hideSuggestions(); return; }
		const input = this.input;
		const editing = input.ownerDocument.activeElement === input;
		input.focus();
		// Opening the list must not overwrite a cell, add an undo step or save a partial formula.
		const prefix = editing && input.value.startsWith('=') ? formulaHelp(input.value, input.selectionStart ?? input.value.length).prefix : undefined;
		if (prefix === undefined || prefix && !suggestFunctions(prefix).length) {
			this.previousFormula = input.value;
			input.value = '=';
		}
		this.suggest(input, '', true);
	}

	private suggest(input: HTMLTextAreaElement, prefix: string | undefined, explicit = false): void {
		if (this.suggestions.input && input !== this.suggestions.input) this.hideSuggestions();
		if (!explicit) this.previousFormula = undefined;
		const end = input.selectionStart ?? input.value.length;
		const query = prefix?.toUpperCase() ?? '';
		const names = explicit || !query || /^\s*\(/u.test(input.value.slice(end)) ? [] : (this.editor.source.sheet.namedRanges ?? []);
		// Keep Enter available for committing complete literals and named references.
		if (/^(?:TRUE|FALSE)$/u.test(query) || names.some(entry => entry.name.toUpperCase() === query)) {
			this.hideSuggestions();
			return;
		}
		const matches = /^[A-Z]$|^[A-Z]{1,4}\d+$/u.test(query) ? [] : names
			.filter(entry => entry.name.toUpperCase().startsWith(query))
			.map(({ name, range }) => ({ name, detail: rangeLabel(range), insertText: name }));
		const items: SheetSuggestion[] = explicit ? allFunctions : [...matches, ...suggestFunctions(query)];
		const exact = matches.length && query.length > 1 ? items.findIndex(item => item.name === query && 'priority' in item && item.priority !== undefined) : -1;
		this.showSuggestions(input, items, 'formula', end - (prefix?.length ?? 0), Math.max(0, exact));
	}

	private suggestInsert(input: HTMLTextAreaElement): void {
		const { numbers, sheet } = this.editor.source;
		const now = new Date().toISOString();
		const items: SheetSuggestion[] = [];
		for (const kind of ['date', 'time'] as const) {
			const value = numbers.display(now, { kind });
			if (value) items.push({ name: numberLabels[kind], detail: value, insertText: value });
		}
		for (const { name, range } of sheet.namedRanges ?? []) {
			items.push({ name, detail: rangeLabel(range), insertText: '=' + name });
		}
		this.showSuggestions(input, items, 'insert', 0, 0);
	}

	private showSuggestions(input: HTMLTextAreaElement, items: SheetSuggestion[], kind: 'formula' | 'insert', start: number, index: number): void {
		if (!items.length || input.readOnly) { this.hideSuggestions(); return; }
		this.suggestionStart = start;
		this.suggestions.layout(Math.min(388, getWindow(input).innerHeight * 0.5, items.length * 28 + (items === allFunctions ? 24 : 0)));
		this.suggestions.scrollTop = 0;
		const opening = !this.suggestions.input;
		this.suggestions.show(input, items, index);
		if (opening) {
			const trigger = kind === 'formula' ? this.functionButton.element : undefined;
			this.suggestions.element.setAttribute('aria-label', trigger ? functionsLabel : insertLabel);
			this.views.show({
				anchor: input, content: this.functionMenu, presentation: 'menu', gap: 6,
				// Anchor below the formula text even when the bar spans the whole editor.
				getAnchor: () => {
					const { left, top, width, height } = input.getBoundingClientRect();
					return { left, top, height, width: Math.min(width, this.functionMenu.getBoundingClientRect().width) };
				},
				dropdownTrigger: trigger, blockOutsidePointer: false, dismissOnFocusOut: true,
				focusRestore: ContextViewFocusRestore.None, isTargetWithin: node => !!trigger?.contains(node),
				onHide: () => {
					this.suggestions.hide();
					if (this.previousFormula !== undefined) input.value = this.previousFormula;
					this.previousFormula = undefined;
				},
			});
		} else this.views.layout();
	}

	private acceptSuggestion(item: SheetSuggestion): void {
		const input = this.suggestions.input;
		if (!input || input.readOnly) return;
		const end = input.selectionEnd ?? input.value.length;
		if (end < this.suggestionStart) { this.hideSuggestions(); return; }
		const open = /^\s*\(/u.exec(input.value.slice(end));
		let text = 'insertText' in item ? item.insertText : item.name;
		if ('signature' in item && !open && item.name !== 'TRUE' && item.name !== 'FALSE') text += item.signature.endsWith('()') ? '()' : '(';
		this.previousFormula = undefined;
		this.hideSuggestions();
		input.focus();
		input.setRangeText(text, this.suggestionStart, end, 'end');
		if (open) {
			const caret = this.suggestionStart + item.name.length + open[0].length;
			input.setSelectionRange(caret, caret);
		}
		input.dispatchEvent(new (getWindow(input).Event)('input', { bubbles: true }));
	}

	private handleSuggestionKey(event: KeyboardEvent): boolean {
		if (!this.suggestions.input || event.target !== this.suggestions.input || event.isComposing) return false;
		if (event.key === 'Shift') return false;
		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey && event.key.length > 1) { this.hideSuggestions(); return false; }
		switch (event.key) {
			case 'Tab': this.suggestions.acceptActive(event); break;
			case 'Escape': this.hideSuggestions(); break;
			case 'Home': case 'End': case 'ArrowLeft': case 'ArrowRight': this.hideSuggestions(); return false;
			default: if (!this.suggestions.handleKeyDown(event)) return false;
		}
		stopEvent(event);
		return true;
	}

	private hideSuggestions(): void {
		if (this.suggestions.input) this.views.hide();
	}

	focusAddress(): void {
		this.names.address.focus();
		this.names.address.select();
	}

	update(address: string, value: string, readOnly: boolean): void {
		this.names.updateAddress(address);
		this.formula.value = value;
		this.formula.readOnly = readOnly;
		this.functionsEnabled = !this.element.hidden && !readOnly;
	}

	setVisible(visible: boolean): void {
		this.element.hidden = !visible;
		this.functionsEnabled = visible && !this.formula.readOnly;
	}

	hideMenus(): void {
		this.clearReferences();
		this.names.hide();
	}

	updateReferences(input: HTMLTextAreaElement, typed = false): void {
		if (input.readOnly || input.value.length > 4097 || input.ownerDocument.activeElement !== input) {
			this.clearReferences();
			return;
		}
		if (!input.value.startsWith('=')) {
			this.clearReferences();
			if (typed && input.value === '@' && input.selectionStart === 1 && input === this.editor.grid.activeInput) this.suggestInsert(input);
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
		const state = formulaHelp(input.value, this.caret, this.editor.source.sheet.namedRanges ?? []);
		this.canPoint = state.canPoint || state.references.some(ref => ref.start === this.caret && ref.end === this.end);
		if (typed && !this.writing && this.caret === this.end) this.suggest(input, state.prefix);
		else this.hideSuggestions();

		const colors = new Map(state.references.map(ref => [ref.color, { range: ref.range, color: palette[ref.color % palette.length] }]));
		this.editor.grid.setFormulaReferences([...colors.values()]);
		const guide = this.suggestions.input ? undefined : state.guide;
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

	private showGuide(input: HTMLTextAreaElement, guide: FormulaGuide): void {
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
			isTargetWithin: node => this.editor.grid.host.contains(node) || node === input,
			onEscape: () => {
				this.popup.hide();
				this.editor.cancelEdit();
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
		if (this.handleSuggestionKey(event)) return true;
		if (event.target !== this.activeInput || event.altKey || event.metaKey || event.ctrlKey || this.suggestions.input) return false;
		if (!this.pointed && (!this.canPoint || this.caret !== this.activeInput?.value.length)) return false;
		if (!event.key.startsWith('Arrow')) return false;
		const { grid } = this.editor;
		const next = grid.nextCell(event, this.pointed?.to ?? active);
		if (!next) return false;
		stopEvent(event);
		if (next.row >= 0 && next.column >= 0 && next.row < grid.rowCount && next.column < grid.columnCount) {
			this.point(this.editor.source.merges.anchor(next), event.shiftKey);
		}
		return true;
	}

	clearReferences(): void {
		this.hideSuggestions();
		if (!this.activeInput) return;
		this.listeners.clear();
		this.popup.hide();
		this.activeInput.classList.remove('formula-colored');
		this.mirror.remove();
		this.editor.grid.setFormulaReferences([]);
		this.activeInput = undefined;
		this.pointed = undefined;
		this.canPoint = false;
	}

	override dispose(): void {
		this.clearReferences();
		super.dispose();
	}
}
