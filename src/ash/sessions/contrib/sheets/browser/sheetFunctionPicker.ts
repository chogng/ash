import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAxisAlignment, AnchorPosition, ContextViewFocusRestore } from '../../../../base/browser/ui/contextview/contextview.js';
import { getHoverDelegate, type IManagedHover } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { List } from '../../../../base/browser/ui/list/listWidget.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { localize } from '../../../../nls.js';
import { canCalculate } from '../common/sheetFunctionRuntime.js';
import { formulaHelp } from '../common/sheetFormulaHelp.js';
import { rangeLabel } from '../common/sheetRanges.js';
import type { NamedRange } from '../common/worksheet.js';
import { functionGroups, functionsLabel, suggestFunctions, type SheetFunction } from '../common/sheetFunctions.js';

type Editor = HTMLInputElement | HTMLTextAreaElement;
interface FunctionRow extends SheetFunction { readonly heading?: string; readonly address?: string; }
const allFunctions: FunctionRow[] = functionGroups.flatMap(({ label, items }) =>
	items.map((item, index) => index ? item : { ...item, heading: label }));

export class SheetFunctionPicker extends Disposable {
	private readonly button: Button;
	private readonly content: HTMLElement;
	private readonly list: List<FunctionRow>;
	private readonly hints = this._register(new DisposableMap<HTMLElement, IManagedHover>());
	private editor?: Editor;
	private start = 0;
	private previousValue?: string;

	constructor(bar: HTMLElement, private readonly formula: HTMLInputElement,
		private readonly names: () => readonly NamedRange[],
		@IContextViewService private readonly views: IContextViewService,
	) {
		super();
		this.button = this._register(new Button(bar, {
			label: functionsLabel, title: functionsLabel, icon: Lxicon.formula, iconOnly: true, onClick: () => this.toggle(),
		}));
		this.button.element.setAttribute('aria-haspopup', 'listbox');
		this.button.element.setAttribute('aria-expanded', 'false');
		this._register(addDisposableListener(this.button.element, 'mousedown', event => event.preventDefault()));
		const document = bar.ownerDocument;
		this.content = h(document, 'div', { className: 'ash-sheet-functions' });
		this.list = this._register(new List<FunctionRow>(this.content, {
			role: 'listbox', ariaLabel: functionsLabel, domFocusable: false, scrollbarTabStop: false, focusOnMouseMove: false,
			isInteractiveTarget: target => (target as HTMLElement | null)?.classList?.contains('ash-sheet-function-heading') ?? false,
			getHeight: item => item.heading ? 52 : 28,
			accessibilityProvider: { getAriaLabel: item => item.name },
			renderItem: (item, _, row) => {
				const option = h(document, 'div', { className: 'ash-sheet-function' }, item.name);
				if (item.address) {
					option.classList.add('named');
					option.append(h(document, 'span', {}, item.address));
					row.setAttribute('aria-description', item.address);
					return option;
				}
				const description = canCalculate(item.name) ? item.description : item.description + ' · '
					+ localize({ bundle: 'ash.artifacts', key: 'sheetFunctionInsertOnly' }, 'Insertion only. Local calculation is unavailable.');
				const hint = h(document, 'div', { className: 'ash-sheet-function-hint' },
					h(document, 'div', {}, item.signature), h(document, 'div', {}, description));
				row.setAttribute('aria-description', item.signature + '. ' + description);
				this.hints.set(row, getHoverDelegate().setupHover({
					target: option, content: hint, groupId: 'sheet.functions', allowInMenu: true,
					anchorAxisAlignment: AnchorAxisAlignment.Horizontal, anchorPosition: AnchorPosition.Below, gap: 22,
				}));
				if (!item.heading) return option;
				const group = document.createDocumentFragment();
				group.append(h(document, 'div', { className: 'ash-sheet-function-heading', attributes: { 'aria-hidden': 'true' } }, item.heading), option);
				return group;
			},
			onDidRemoveRow: row => this.hints.deleteAndDispose(row),
		}));
		this._register(this.list.onDidRenderRows(() => this.updateActive()));
		this._register(this.list.onDidChangeActive(({ index, browserEvent }) => {
			this.list.setSelection(index < 0 ? [] : [index]);
			this.updateActive();
			const row = this.list.row(index);
			if (row && browserEvent?.type === 'keydown') this.hints.get(row)?.show();
		}));
		this._register(this.list.onDidAccept(({ item }) => this.accept(item)));
		// Focus stays in the editor, outside the menu. Close the list and its
		// hovered signature together before the tooltip consumes Escape.
		this._register(addDisposableListener(getWindow(bar), 'keydown', event => {
			if (event.key === 'Escape' && event.target === this.editor && !event.isComposing) {
				stopEvent(event);
				this.hide();
			}
		}, true));
	}

	get visible(): boolean { return !!this.editor; }

	set enabled(value: boolean) {
		this.button.enabled = value;
		if (!value) this.hide();
	}

	toggle(): void {
		if (!this.button.enabled || this.formula.readOnly) return;
		if (this.editor) { this.hide(); return; }
		const input = this.formula;
		const editing = input.ownerDocument.activeElement === input;
		input.focus();
		// Opening the list must not overwrite a cell, add an undo step or save a partial formula.
		const prefix = editing && input.value.startsWith('=') ? formulaHelp(input.value, input.selectionStart ?? input.value.length).prefix : undefined;
		if (prefix === undefined || prefix && !suggestFunctions(prefix).length) {
			this.previousValue = input.value;
			input.value = '=';
		}
		this.suggest(input, '', true);
	}

	suggest(input: Editor, prefix: string | undefined, explicit = false): void {
		if (this.editor && input !== this.editor) this.hide();
		if (!explicit) this.previousValue = undefined;
		const end = input.selectionStart ?? input.value.length;
		const query = prefix?.toUpperCase() ?? '';
		const names = explicit || !query || /^\s*\(/u.test(input.value.slice(end)) ? [] : this.names();
		// Keep Enter available for committing complete literals and named references.
		if (/^(?:TRUE|FALSE)$/u.test(query) || names.some(entry => entry.name.toUpperCase() === query)) {
			this.hide();
			return;
		}
		const matches = /^[A-Z]$|^[A-Z]{1,4}\d+$/u.test(query) ? [] : names
			.filter(entry => entry.name.toUpperCase().startsWith(query))
			.map(({ name, range }) => ({ name, address: rangeLabel(range), signature: '', description: '' }));
		const items: FunctionRow[] = explicit ? allFunctions : [...matches, ...suggestFunctions(query)];
		if (!items.length || input.readOnly) { this.hide(); return; }
		this.start = end - (prefix?.length ?? 0);
		this.list.items = items;
		this.list.layout(Math.min(388, getWindow(input).innerHeight * 0.5, items.length * 28 + (items === allFunctions ? 24 : 0)));
		this.list.scrollTop = 0;
		const exact = matches.length && query.length > 1 ? items.findIndex(item => item.name === query && item.priority !== undefined) : -1;
		this.list.setActiveIndex(Math.max(0, exact));
		if (!this.editor) {
			this.editor = input;
			input.setAttribute('aria-controls', this.list.element.id);
			input.setAttribute('aria-autocomplete', 'list');
			this.views.show({
				anchor: input, content: this.content, presentation: 'menu', gap: 6,
				// Anchor below the formula text even when the bar spans the whole editor.
				getAnchor: () => {
					const { left, top, width, height } = input.getBoundingClientRect();
					return { left, top, height, width: Math.min(width, this.content.getBoundingClientRect().width) };
				},
				dropdownTrigger: this.button.element, blockOutsidePointer: false, dismissOnFocusOut: true,
				focusRestore: ContextViewFocusRestore.None, isTargetWithin: node => node === this.button.element || this.button.element.contains(node),
				onHide: () => {
					this.editor = undefined;
					for (const attribute of ['aria-controls', 'aria-autocomplete', 'aria-activedescendant']) input.removeAttribute(attribute);
					if (this.previousValue !== undefined) input.value = this.previousValue;
					this.previousValue = undefined;
					this.list.items = [];
				},
			});
		} else this.views.layout();
		this.updateActive();
	}

	private updateActive(): void {
		const active = this.list.element.getAttribute('aria-activedescendant');
		if (active) this.editor?.setAttribute('aria-activedescendant', active);
		else this.editor?.removeAttribute('aria-activedescendant');
	}

	private accept(item: FunctionRow): void {
		const input = this.editor;
		if (!input || input.readOnly) return;
		const end = input.selectionEnd ?? input.value.length;
		if (end < this.start) { this.hide(); return; }
		const open = /^\s*\(/u.exec(input.value.slice(end));
		const suffix = item.address || open || item.name === 'TRUE' || item.name === 'FALSE' ? '' : item.signature.endsWith('()') ? '()' : '(';
		this.previousValue = undefined;
		this.hide();
		input.focus();
		input.setRangeText(item.name + suffix, this.start, end, 'end');
		if (open) {
			const caret = this.start + item.name.length + open[0].length;
			input.setSelectionRange(caret, caret);
		}
		input.dispatchEvent(new (getWindow(input).Event)('input', { bubbles: true }));
	}

	keyDown(event: KeyboardEvent): boolean {
		if (!this.editor || event.target !== this.editor || event.isComposing) return false;
		if (event.key === 'Shift') return false;
		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey && event.key.length > 1) { this.hide(); return false; }
		switch (event.key) {
			case 'ArrowDown': this.list.focusNext(event); break;
			case 'ArrowUp': this.list.focusPrevious(event); break;
			case 'PageDown': void this.list.focusNextPage(event); break;
			case 'PageUp': void this.list.focusPreviousPage(event); break;
			case 'Enter': case 'Tab': this.list.acceptActive(event); break;
			case 'Escape': this.hide(); break;
			case 'Home': case 'End': case 'ArrowLeft': case 'ArrowRight': this.hide(); return false;
			default: return false;
		}
		stopEvent(event);
		return true;
	}

	hide(): void { if (this.editor) this.views.hide(); }

	override dispose(): void {
		this.hide();
		super.dispose();
	}
}
