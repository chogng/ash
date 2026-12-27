import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { List } from '../../../../base/browser/ui/list/listWidget.js';
import { ResizableHTMLElement } from '../../../../base/browser/ui/resizable/resizable.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { renderCompletionItem } from '../../../../editor/contrib/suggest/browser/suggestWidget.js';
import { localize } from '../../../../nls.js';
import type { SimpleCompletionModel } from './simpleCompletionModel.js';

export interface ISimpleSelectedSuggestion<T> {
	readonly item: T;
	readonly index: number;
	readonly model: SimpleCompletionModel<T>;
}

export interface IWorkbenchSuggestWidgetOptions {
	readonly input: HTMLInputElement | HTMLTextAreaElement;
	readonly ariaLabel: string;
	readonly rowHeight: number;
}

interface CursorPosition {
	readonly top: number;
	readonly left: number;
	readonly height: number;
}

/** A listbox for suggestions whose input retains DOM focus and owns text edits. */
export class SimpleSuggestWidget<
	TModel extends SimpleCompletionModel<TItem>,
	TItem extends { readonly label: string; readonly detail?: string; readonly description?: string; } = TModel['items'][number],
> extends Disposable {
	readonly element: ResizableHTMLElement;
	readonly list: List<TItem>;
	private model: TModel | undefined;
	private trigger: { explicitlyInvoked: boolean; cursorPosition?: CursorPosition; } | undefined;
	private previousAria: Map<string, string | null> | undefined;
	private readonly _onDidSelect = this._register(new Emitter<ISimpleSelectedSuggestion<TItem>>());
	readonly onDidSelect = this._onDidSelect.event;
	private readonly _onDidFocus = this._register(new Emitter<ISimpleSelectedSuggestion<TItem>>());
	readonly onDidFocus = this._onDidFocus.event;
	private readonly _onDidShow = this._register(new Emitter<this>());
	readonly onDidShow = this._onDidShow.event;
	private readonly _onDidHide = this._register(new Emitter<this>());
	readonly onDidHide = this._onDidHide.event;

	constructor(private readonly container: HTMLElement, private readonly options: IWorkbenchSuggestWidgetOptions) {
		super();
		this.element = this._register(new ResizableHTMLElement(container));
		// Both native hosts constrain the popup to their own available space.
		this.element.enableSashes(false, false, false, false);
		const root = this.element.domNode;
		root.classList.add('ash-simple-suggest-widget', 'stanza-editor-completion');
		root.hidden = true;
		const hints = this._register(new DisposableMap<HTMLDivElement>());
		const { input, rowHeight } = options;
		const list: List<TItem> = this.list = this._register(new List<TItem>(root, {
			ariaLabel: options.ariaLabel, role: 'listbox', domFocusable: false, scrollbarTabStop: false, keyboardNavigation: false,
			getHeight: () => rowHeight,
			get focusOnMouseMove() { return list.activeIndex !== -1; },
			accessibilityProvider: { getAriaLabel: item => item.label },
			renderItem: (item, _index, row) => {
				const detail = item.description ?? item.detail;
				const result = renderCompletionItem(row, item, detail);
				const content = detail ? `${item.label} — ${detail}` : item.label;
				hints.set(row, getHoverDelegate().setupDelayedHover(result, { content }));
				return result;
			},
			onDidRemoveRow: row => hints.deleteAndDispose(row),
		}));
		this._register(list.onDidRenderRows(() => this.syncAria()));
		this._register(list.onDidChangeActive(() => {
			if (root.hidden) return;
			this.syncFocus();
		}));
		this._register(list.onDidAccept(() => {
			const selection = this.getFocusedItem();
			if (selection) this._onDidSelect.fire(selection);
		}));
		// Capture before xterm's own capture listener on the textarea can write to the PTY.
		this._register(addDisposableListener(input.parentElement ?? input, 'keydown', event => {
			if (event.target !== input || event.defaultPrevented || (root.hidden && !(this.trigger && event.key === 'Escape'))) return;
			if (new StandardKeyboardEvent(event).isComposing) return;
			if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
			switch (event.key) {
				case 'ArrowDown': this.selectNext(); break;
				case 'ArrowUp': this.selectPrevious(); break;
				case 'PageDown': this.selectNextPage(); break;
				case 'PageUp': this.selectPreviousPage(); break;
				case 'Escape': this.hide(); break;
				case 'Enter':
					list.acceptActive(event);
					break;
				default: return;
			}
			stopEvent(event, { immediate: true });
		}, true));
	}

	setCompletionModel(model: TModel): void {
		this.model = model;
	}

	hasCompletions(): boolean {
		return !!this.model?.items.length;
	}

	/** Allow Escape to retire the request while its provider is still running. */
	showTriggered(explicitlyInvoked: boolean, cursorPosition?: CursorPosition): void {
		if (this.element.domNode.hidden) this.trigger = { explicitlyInvoked, cursorPosition };
	}

	showSuggestions(selectionIndex: number, isFrozen: boolean, isAuto: boolean, cursorPosition?: CursorPosition): void {
		const root = this.element.domNode;
		const visible = !root.hidden;
		if (isFrozen && visible) return;
		if (!this.model?.items.length) {
			this.hide();
			return;
		}
		const explicit = this.trigger?.explicitlyInvoked || !isAuto;
		cursorPosition ??= this.trigger?.cursorPosition;
		this.trigger = undefined;
		const { input } = this.options;
		if (!visible) {
			this.previousAria = new Map(['aria-controls', 'aria-expanded', 'aria-activedescendant', 'aria-autocomplete'].map(name => [name, input.getAttribute(name)]));
			input.setAttribute('aria-controls', this.list.element.id);
			input.setAttribute('aria-autocomplete', 'list');
			input.setAttribute('aria-expanded', 'true');
		}
		// Replacing rows can transiently focus row zero before the provider's selection is applied.
		root.hidden = true;
		this.list.items = this.model.items;
		this.list.setActiveIndex(selectionIndex < 0 && explicit ? 0 : selectionIndex);
		root.hidden = false;
		if (cursorPosition) this.relayout(cursorPosition);
		if (root.hidden) return;
		if (this.list.activeIndex >= 0) this.list.reveal(this.list.activeIndex);
		this.syncFocus();
		if (!visible) this._onDidShow.fire(this);
	}

	relayout(cursorPosition: CursorPosition): void {
		const root = this.element.domNode;
		const { rowHeight } = this.options;
		if (root.hidden) return;
		const { width, height } = this.container.getBoundingClientRect();
		if (!width || !height) { this.hide(); return; }
		const below = cursorPosition.top + cursorPosition.height;
		const above = cursorPosition.top > height - below;
		const available = Math.min(height, above ? cursorPosition.top : height - below);
		const chrome = root.offsetHeight - this.list.domNode.offsetHeight;
		const rows = Math.max(1, Math.min(this.list.items.length, 6, Math.floor((available - chrome) / rowHeight)));
		this.list.layout(rows * rowHeight);
		const top = above ? cursorPosition.top - root.offsetHeight : below;
		root.style.left = `${Math.max(0, Math.min(cursorPosition.left, width - root.offsetWidth))}px`;
		root.style.top = `${Math.max(0, Math.min(top, height - root.offsetHeight))}px`;
	}

	selectNext(): boolean { this.list.focusNext(); return true; }
	selectPrevious(): boolean { this.list.focusPrevious(); return true; }
	selectNextPage(): boolean { void this.list.focusNextPage(); return true; }
	selectPreviousPage(): boolean { void this.list.focusPreviousPage(); return true; }

	getFocusedItem(): ISimpleSelectedSuggestion<TItem> | undefined {
		const item = this.list.activeItem;
		if (!item || !this.model || this.element.domNode.hidden) return undefined;
		return { item, index: this.list.activeIndex, model: this.model };
	}

	private syncFocus(): void {
		const selection = this.getFocusedItem();
		this.list.setSelection(selection ? [selection.index] : []);
		this.syncAria();
		if (selection) this._onDidFocus.fire(selection);
	}

	private syncAria(): void {
		const { input } = this.options;
		if (this.element.domNode.hidden || input.getAttribute('aria-controls') !== this.list.element.id) return;
		const active = this.list.element.getAttribute('aria-activedescendant');
		if (active) input.setAttribute('aria-activedescendant', active);
		else input.removeAttribute('aria-activedescendant');
	}

	hide(): void {
		this.model = undefined;
		if (!this.trigger && this.element.domNode.hidden) return;
		this.trigger = undefined;
		this.element.domNode.hidden = true;
		const { input } = this.options;
		if (input.getAttribute('aria-controls') === this.list.element.id) {
			for (const [name, value] of this.previousAria ?? []) {
				if (value === null) input.removeAttribute(name);
				else input.setAttribute(name, value);
			}
		}
		this.previousAria = undefined;
		this.list.items = [];
		this._onDidHide.fire(this);
	}

	protected override disposeCore(): void {
		this.hide();
		super.disposeCore();
	}
}
