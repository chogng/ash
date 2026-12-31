import { defaultCheckboxStyles, defaultKeybindingLabelStyles, defaultListStyles } from '../../theme/browser/defaultStyles.js';
import { fuzzyScoreValue } from '../../../base/common/fuzzyScorer.js';
import { List } from '../../../base/browser/ui/list/listWidget.js';
import { KeybindingLabel } from '../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import { setRole } from '../../../base/browser/ui/aria/aria.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import type { IKeyMods, IQuickPickItem, IQuickPickItemButton, IQuickPickSeparator } from '../common/quickInput.js';
import { QuickPickFocus } from '../common/quickInput.js';
import { addDisposableListener, h, isElement, stopEvent } from '../../../base/browser/dom.js';
import { localize } from '../../../nls.js';
import { appendIcon, getRegisteredIcon } from '../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { stripIcons } from '../../../base/common/iconLabels.js';
import { renderLabelWithIcons } from '../../../base/browser/ui/iconlabel/iconLabels.js';
import { ToolBar } from '../../../base/browser/ui/toolbar/toolbar.js';
import { ActionViewItem } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import type { IAction } from '../../../base/common/actions.js';
import { Checkbox } from '../../../base/browser/ui/toggle/toggle.js';
import { IContextMenuService } from '../../contextview/browser/contextView.js';
import { quickInputButtonsToActionArrays } from './quickInputUtils.js';
import { colorCssVariable } from '../../theme/common/colorUtils.js';

export interface QuickInputListActiveChangeEvent<TItem> {
	readonly item: TItem | undefined;
	readonly rowId: string | undefined;
}

/** Searchable list shared by browser Quick Inputs. */
export class QuickInputList<TItem extends IQuickPickItem>
	extends Disposable {
	readonly element: HTMLDivElement;
	private readonly empty: HTMLDivElement;
	private readonly list: List<TItem>;
	private readonly keybindingLabels = this._register(new DisposableMap<HTMLDivElement, KeybindingLabel>());
	private readonly rowActions = this._register(new DisposableMap<HTMLDivElement, ToolBar>());
	private readonly rowResources = this._register(new DisposableMap<HTMLDivElement, DisposableStore>());
	private readonly _onDidAccept = this._register(new Emitter<TItem>());
	private readonly _onDidChangeActive =
		this._register(new Emitter<QuickInputListActiveChangeEvent<TItem>>());
	private readonly buttonEmitter = this._register(new Emitter<{ readonly item: TItem; readonly button: IQuickPickItemButton; readonly anchor?: unknown; readonly fromKeyboard?: boolean; }>());
	private _items: readonly (TItem | IQuickPickSeparator)[] = [];
	private readonly headings = new Map<TItem, IQuickPickSeparator>();
	private readonly sectionHeaders = new Map<TItem, string>();
	public keyMods: IKeyMods = { ctrlCmd: false, alt: false, shift: false };
	private _visibleItems: readonly TItem[] = [];
	private minimumRowHeight = 22;
	private detailRowHeight = 44;
	private measureDetails = false;
	private maxHeight = Number.POSITIVE_INFINITY;
	private query = '';
	private _sortByLabel = true;
	private multiple = false;
	// Checked references survive filtering; List selection contains only visible rows.
	private readonly checked = new Set<TItem>();
	private readonly selectionEmitter = this._register(new Emitter<readonly TItem[]>());
	public readonly onDidChangeSelection = this.selectionEmitter.event;

	public get canSelectMany(): boolean { return this.multiple; }
	public set canSelectMany(value: boolean) {
		this.multiple = value;
		this.list.element.setAttribute('aria-multiselectable', String(value));
		this.render();
	}
	public get selectedItems(): readonly TItem[] { return [...this.checked]; }
	public set selectedItems(items: readonly TItem[]) {
		this.checked.clear();
		for (const item of items) { this.checked.add(item); }
		this.render();
		this.selectionEmitter.fire(this.selectedItems);
	}
	public toggleActive(): void { if (this.activeItem) { this.toggleSelection(this.activeItem); } }
	private toggleSelection(item: TItem): void {
		if (this.checked.has(item)) { this.checked.delete(item); }
		else { this.checked.add(item); }
		this.render();
		this.selectionEmitter.fire(this.selectedItems);
	}

	readonly onDidAccept: Event<TItem> = this._onDidAccept.event;
	readonly onDidChangeActive:
		Event<QuickInputListActiveChangeEvent<TItem>> =
		this._onDidChangeActive.event;
	readonly onDidTriggerItemButton = this.buttonEmitter.event;

	constructor(
		container: HTMLElement,
		private readonly presentation: 'quickPick' | 'menu' | 'compactMenu' = 'quickPick',
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super();
		const ownerDocument = container.ownerDocument;
		this.element = h(ownerDocument, 'div');
		this.element.className = 'ash-quick-pick-list';
		if (presentation !== 'quickPick') this.element.classList.add('ash-quick-pick-list-menu');
		if (presentation === 'compactMenu') this.element.classList.add('ash-quick-pick-list-compact-menu');
		this._register(toDisposable(() => this.element.remove()));
		container.append(this.element);

		const getRowHeight = (item: TItem): number => Math.max(this.minimumRowHeight, item.detail ? this.detailRowHeight : 0) + (this.sectionHeaders.has(item) ? 22 : 0);
		this.list = this._register(new List<TItem>(this.element, {
			styles: defaultListStyles,
			ariaLabel: localize('quickInput.results', 'Quick Pick results'),
			domFocusable: true,
			// A detail line changes that row's height, not the virtualization of every result.
			// Menus keep their content-sized geometry.
			getHeight: presentation === 'quickPick' ? getRowHeight : undefined,
			accessibilityProvider: {
				getAriaLabel: item => item.ariaLabel,
				getAriaSetSize: () => this._visibleItems.length,
				getAriaPosInSet: item => this._visibleItems.indexOf(item) + 1,
				isChecked: item => this.multiple ? this.checked.has(item) : undefined,
			},
			renderItem: (item, _index, row) => this.renderItem(item, row),
			onDidRemoveRow: row => {
				this.keybindingLabels.deleteAndDispose(row);
				this.rowActions.deleteAndDispose(row);
				this.rowResources.deleteAndDispose(row);
			},
		}));
		this.list.element.classList.add('ash-quick-pick-list-items');
		if (presentation === 'quickPick') {
			// Pointer focus still determines acceptance; only its visual treatment differs from keyboard focus.
			this._register(addDisposableListener(this.list.element, 'mousemove', event => {
				if (isElement(event.target) && event.target.closest('.ash-list-row')) {
					this.element.classList.add('pointer-navigation');
				}
			}));
			this._register(addDisposableListener(container, 'keydown', () => {
				this.element.classList.remove('pointer-navigation');
			}, true));
		}
		this.list.domNode.classList.add('ash-quick-pick-list-scrollable');
		this.list.domNode.hidden = true;
		this.empty = h(ownerDocument, 'div');
		this.empty.className = 'ash-quick-pick-empty';
		setRole(this.empty, 'status');
		this.empty.textContent = localize('quickInput.empty', 'No matching results');
		this.empty.hidden = true;
		this.element.append(this.empty);

		this._register(this.list.onDidAccept(({ item, browserEvent }) => {
			if (browserEvent) this.keyMods = { ctrlCmd: browserEvent.ctrlKey || browserEvent.metaKey, alt: browserEvent.altKey, shift: browserEvent.shiftKey };
			if (this.multiple && browserEvent?.type === 'click') {
				this.toggleSelection(item);
				return;
			}
			this._onDidAccept.fire(item);
		}));
		this._register(this.list.onDidChangeActive(({ item, rowId }) => {
			this.updateActionFocus();
			this._onDidChangeActive.fire({ item, rowId });
		}));
		// The focused option can mount after the input received logical focus,
		// or leave the DOM during scrolling. Keep the combobox's reference live.
		this._register(this.list.onDidRenderRows(() => {
			this.updateActionFocus();
			this._onDidChangeActive.fire({ item: this.list.activeItem, rowId: this.list.row(this.list.activeIndex)?.id });
		}));
	}

	private updateActionFocus(): void {
		for (const [row, toolbar] of this.rowActions) {
			toolbar.setFocusable(row.classList.contains('is-active'));
		}
	}

	get listId(): string {
		return this.list.element.id;
	}

	get items(): readonly (TItem | IQuickPickSeparator)[] {
		return this._items;
	}

	set items(items: readonly (TItem | IQuickPickSeparator)[]) {
		this._items = [...items];
		const previous = this.selectedItems;
		for (const item of previous) { if (!items.includes(item)) { this.checked.delete(item); } }
		for (const item of items) { if (!('type' in item) && item.picked) { this.checked.add(item); } }
		this.render();
		if (previous.length !== this.checked.size || previous.some(item => !this.checked.has(item))) { this.selectionEmitter.fire(this.selectedItems); }
	}

	get visibleItems(): readonly TItem[] {
		return this._visibleItems;
	}

	public get sortByLabel(): boolean { return this._sortByLabel; }
	public set sortByLabel(value: boolean) {
		if (this._sortByLabel === value) return;
		this._sortByLabel = value;
		this.render();
	}

	get activeItem(): TItem | undefined {
		return this.list.activeItem;
	}

	public setActiveItem(item: TItem): void {
		const index = this._visibleItems.indexOf(item);
		if (index >= 0) this.list.setActiveIndex(index);
	}

	filter(query: string): void {
		if (this.query === query) return;
		this.query = query;
		this.render();
	}

	focus(what: QuickPickFocus): void {
		this.element.classList.remove('pointer-navigation');
		switch (what) {
			case QuickPickFocus.First:
				this.list.setActiveIndex(0);
				break;
			case QuickPickFocus.Second:
				this.list.setActiveIndex(Math.min(1, this._visibleItems.length - 1));
				break;
			case QuickPickFocus.Last:
				this.list.setActiveIndex(this._visibleItems.length - 1);
				break;
			case QuickPickFocus.Next:
				this.list.focusNext();
				break;
			case QuickPickFocus.Previous:
				this.list.focusPrevious();
				break;
			case QuickPickFocus.NextPage:
				void this.list.focusNextPage();
				break;
			case QuickPickFocus.PreviousPage:
				void this.list.focusPreviousPage();
				break;
		}
	}

	acceptActive(event?: KeyboardEvent): void {
		this.list.acceptActive(event);
	}

	setMinimumRowHeight(height: number): void {
		if (height === this.minimumRowHeight) return;
		this.minimumRowHeight = height;
		this.list.items = this._visibleItems;
	}

	layout(maxHeight = this.maxHeight): void {
		this.maxHeight = maxHeight;
		if (this.list.domNode.hidden) return;
		if (this.measureDetails && this.element.isConnected) {
			const item = this._visibleItems.find(item => !!item.detail)!;
			// Read the actual font metrics once for this result set. Measuring one natural
			// row also works when the first detailed result is outside the viewport.
			const sample = h(this.element.ownerDocument, 'div');
			sample.className = 'ash-quick-pick-row-content';
			sample.style.position = 'absolute';
			sample.style.visibility = 'hidden';
			const text = h(this.element.ownerDocument, 'span');
			text.className = 'ash-quick-pick-row-text';
			appendOptionalText(text, item.label, 'ash-quick-pick-row-label', this.element.ownerDocument);
			appendOptionalText(text, item.description, 'ash-quick-pick-row-description', this.element.ownerDocument);
			appendOptionalText(text, item.detail, 'ash-quick-pick-row-detail', this.element.ownerDocument);
			sample.append(text);
			this.list.element.append(sample);
			const height = sample.getBoundingClientRect().height;
			sample.remove();
			if (height > 0) {
				this.measureDetails = false;
				if (height !== this.detailRowHeight) {
					this.detailRowHeight = height;
					this.list.items = this._visibleItems;
				}
			}
		}
		const contentHeight = this.list.element.scrollHeight;
		this.element.classList.toggle('scrolling', contentHeight > maxHeight);
		let height = Math.min(contentHeight, maxHeight);
		if (height < contentHeight) {
			let fullRowsHeight = 0;
			for (let index = 0; index < this._visibleItems.length; index++) {
				const rowHeight = this.list.getElementHeight(index);
				if (fullRowsHeight + rowHeight > height) break;
				fullRowsHeight += rowHeight;
			}
			if (fullRowsHeight > 0) height = fullRowsHeight;
		}
		this.list.layout(height);
	}

	private render(): void {
		this.headings.clear();
		const candidates: TItem[] = [];
		let heading: IQuickPickSeparator | undefined;
		for (const item of this._items) {
			if ('type' in item && item.type === 'separator') {
				heading = item;
			} else {
				const candidate = item as TItem;
				candidates.push(candidate);
				if (heading) this.headings.set(candidate, heading);
			}
		}
		this._visibleItems = filterQuickPickItems(
			candidates,
			this.query,
		);
		if (!this.sortByLabel) {
			const matches = new Set(this._visibleItems);
			this._visibleItems = candidates.filter(item => matches.has(item));
		}
		const active = this.list.activeItem;
		this.sectionHeaders.clear();
		for (let index = 0; index < this._visibleItems.length; index++) {
			const item = this._visibleItems[index];
			const section = this.headings.get(item);
			if (section?.presentation === 'section' && section.label && (index === 0 || this.headings.get(this._visibleItems[index - 1]) !== section)) {
				this.sectionHeaders.set(item, section.label);
			}
		}
		this.measureDetails = this.presentation === 'quickPick' && this._visibleItems.some(item => !!item.detail);
		this.element.classList.toggle('ash-quick-pick-list-virtualized', this.presentation === 'quickPick');
		this.list.items = this._visibleItems;
		// Item actions already provide Tab targets; otherwise the list needs its own.
		this.list.element.tabIndex = this._visibleItems.some(item => item.buttons?.length) ? -1 : 0;
		const activeIndex = active ? this._visibleItems.indexOf(active) : -1;
		if (activeIndex >= 0) { this.list.setActiveIndex(activeIndex); }
		if (this.multiple) { this.list.setSelection(this._visibleItems.flatMap((item, index) => this.checked.has(item) ? [index] : [])); }
		const empty = this._visibleItems.length === 0;
		this.list.domNode.hidden = empty;
		this.empty.hidden = !empty;
		this.layout();
		// A replacement result set falls back to its first item. Reveal it after layout,
		// otherwise a retained scroll offset can leave the logical active row unmounted.
		if (activeIndex < 0 && this.list.activeIndex >= 0) this.list.reveal(this.list.activeIndex);
	}

	private renderItem(item: TItem, row: HTMLDivElement): HTMLDivElement {
		this.rowActions.deleteAndDispose(row);
		this.rowResources.deleteAndDispose(row);
		const ownerDocument = this.element.ownerDocument;
		const content = h(ownerDocument, 'div');
		content.className = 'ash-quick-pick-row-content';
		const index = this._visibleItems.indexOf(item);
		const heading = this.headings.get(item);
		if (heading && heading.presentation !== 'section' && (index === 0 || this.headings.get(this._visibleItems[index - 1]) !== heading)) {
			if (heading.label) {
				const separator = h(ownerDocument, 'div');
				separator.className = 'ash-quick-pick-separator';
				separator.setAttribute('role', 'separator');
				separator.setAttribute('aria-label', heading.label);
				separator.textContent = heading.label;
				separator.title = heading.label;
				content.append(separator);
			}
			content.classList.add('has-separator');
		}
		if (item.className) content.classList.add(...item.className.split(/\s+/).filter(Boolean));
		if (this.multiple) {
			// The active option announces checked state; the visual control shares
			// its keyboard target instead of adding another stop to every row.
			const resources = new DisposableStore();
			const checkbox = resources.add(new Checkbox(content, {
				...defaultCheckboxStyles,
				checked: this.checked.has(item),
				ariaLabel: stripIcons(item.label).trim(),
				onChange: () => this.toggleSelection(item),
			}));
			checkbox.element.classList.add('ash-quick-pick-row-checkbox');
			checkbox.element.setAttribute('aria-hidden', 'true');
			checkbox.input.tabIndex = -1;
			resources.add(addDisposableListener(checkbox.element, 'click', event => {
				// Native activation changes the checkbox once; row activation is
				// handled separately when clicking the rest of the option.
				event.stopPropagation();
				this.list.domFocus();
				this.setActiveItem(item);
			}));
			this.rowResources.set(row, resources);
		}
		if (item.iconPath) {
			appendQuickInputImages(content, item.iconPath);
		} else if (item.iconClasses?.length) {
			const icon = h(ownerDocument, 'span');
			icon.classList.add('ash-themed-file-icon', ...item.iconClasses);
			icon.setAttribute('aria-hidden', 'true');
			content.append(icon);
		} else if (item.iconClass) {
			const classes = item.iconClass.split(/\s+/).filter(Boolean);
			const iconId = classes.find(name => name.startsWith('ash-icon-'))?.slice('ash-icon-'.length);
			const registeredIcon = iconId ? getRegisteredIcon(iconId, ownerDocument) : undefined;
			const icon = registeredIcon ? appendIcon(registeredIcon, content) : h(ownerDocument, 'span');
			icon.classList.add(...classes);
			if (item.iconColor) icon.style.color = `var(${colorCssVariable(item.iconColor.id)})`;
			icon.setAttribute('aria-hidden', 'true');
			content.append(icon);
		}
		const text = h(ownerDocument, 'span');
		text.className = 'ash-quick-pick-row-text';
		const label = h(ownerDocument, 'span');
		label.className = 'ash-quick-pick-row-label';
		renderLabelWithIcons(label, item.label);
		label.title = item.tooltip ?? label.textContent ?? '';
		text.append(label);
		const description = appendOptionalText(
			text,
			item.description,
			'ash-quick-pick-row-description',
			ownerDocument,
		);
		if (description && item.tooltip) description.title = item.tooltip;
		appendOptionalText(
			text,
			item.detail,
			'ash-quick-pick-row-detail',
			ownerDocument,
		);
		content.append(text);
		if (!this.multiple && item.picked !== undefined) {
			content.classList.toggle('picked', !!item.picked);
			const check = h(ownerDocument, 'span');
			check.className = 'ash-quick-pick-row-check';
			check.setAttribute('aria-hidden', 'true');
			appendIcon(Lxicon.check, check);
			content.append(check);
		}
		const keybinding = item.keybinding;
		if (keybinding) {
			const keybindingLabel = new KeybindingLabel(content, {
				...defaultKeybindingLabelStyles,
				keybinding,
				presentation: 'keycap',
			});
			keybindingLabel.element.classList.add('ash-quick-pick-row-keybinding');
			this.keybindingLabels.set(row, keybindingLabel);
		}
		if (item.buttons?.length) {
			const buttons = item.buttons;
			const actions = new ToolBar(content, {
				contextMenuProvider: this.contextMenuService,
				ariaLabel: localize('quickInput.itemActions', 'Actions for {0}', label.title),
				actionViewItemProvider: action => {
					const button = buttons[Number(action.id.split('-').at(-1))];
					return button ? new QuickInputButtonActionViewItem(action, button) : undefined;
				},
			});
			const converted = quickInputButtonsToActionArrays(buttons, 'quickPick', (button, context) => {
				// The view supplies the native click event for both pointer and keyboard activation.
				const event = context as MouseEvent | undefined;
				if (event) this.keyMods = { ctrlCmd: event.ctrlKey || event.metaKey, alt: event.altKey, shift: event.shiftKey };
				this.buttonEmitter.fire({ item, button: button as IQuickPickItemButton, anchor: event?.currentTarget, fromKeyboard: event?.detail === 0 });
			});
			actions.setActions(converted.primary, converted.secondary);
			actions.element.classList.add('ash-quick-pick-row-actions');
			this.rowActions.set(row, actions);
		}
		const sectionLabel = this.sectionHeaders.get(item);
		if (!sectionLabel) return content;
		const sectionRow = h(ownerDocument, 'div');
		const sectionHeader = h(ownerDocument, 'div');
		sectionHeader.className = 'ash-quick-pick-section-header';
		sectionHeader.textContent = sectionLabel;
		sectionHeader.setAttribute('role', 'separator');
		sectionHeader.setAttribute('aria-label', sectionLabel);
		let resources = this.rowResources.get(row);
		if (!resources) {
			resources = new DisposableStore();
			this.rowResources.set(row, resources);
		}
		resources.add(addDisposableListener(sectionHeader, 'mousedown', stopEvent));
		resources.add(addDisposableListener(sectionHeader, 'click', stopEvent));
		sectionRow.append(sectionHeader, content);
		return sectionRow;
	}
}

/** Keeps the approved row-button presentation while ActionBar owns action navigation and lifetime. */
class QuickInputButtonActionViewItem extends ActionViewItem {
	private button: HTMLButtonElement | undefined;

	constructor(action: IAction, private readonly descriptor: IQuickPickItemButton) {
		super(action);
	}

	override render(container: HTMLElement): void {
		const ownerDocument = container.ownerDocument;
		const button = h(ownerDocument, 'button');
		const iconClass = this.descriptor.iconClass;
		button.type = 'button';
		button.disabled = !this.action.enabled;
		button.className = 'ash-quick-pick-row-action';
		if (this.descriptor.alwaysVisible) button.classList.add('always-visible');
		button.textContent = iconClass || this.descriptor.iconPath ? '' : this.action.label;
		if (this.action.checked !== undefined) button.setAttribute('aria-pressed', String(this.action.checked));
		button.setAttribute('aria-label', this.descriptor.label ?? this.descriptor.tooltip ?? this.action.label);
		if (this.descriptor.hasPopup) {
			button.setAttribute('aria-haspopup', this.descriptor.hasPopup);
			button.setAttribute('aria-expanded', 'false');
		}
		if (this.descriptor.iconPath) {
			button.classList.add('icon-only');
			appendQuickInputImages(button, this.descriptor.iconPath);
		} else if (iconClass) {
			button.classList.add('icon-only');
			const iconId = iconClass.split(/\s+/).find(name => name.startsWith('ash-icon-'))?.slice('ash-icon-'.length);
			const icon = iconId ? getRegisteredIcon(iconId, ownerDocument) : undefined;
			if (icon) {
				appendIcon(icon, button);
			} else {
				const artwork = h(ownerDocument, 'span');
				artwork.className = iconClass;
				artwork.setAttribute('aria-hidden', 'true');
				button.append(artwork);
			}
		}
		this._register(addDisposableListener(button, 'click', event => {
			stopEvent(event);
			this.runActionWithContext(this.action, event);
			if (this.action.checked !== undefined) button.setAttribute('aria-pressed', String(this.action.checked));
		}));
		this.setupHover(button, this.action.tooltip);
		this._register(toDisposable(() => button.remove()));
		this.button = button;
		container.append(button);
	}

	override setTabbable(tabbable: boolean): void {
		if (this.button) this.button.tabIndex = tabbable ? 0 : -1;
	}

	override focus(): void {
		this.button?.focus();
	}
}

export function filterQuickPickItems<TItem extends IQuickPickItem>(
	items: readonly TItem[],
	query: string,
): readonly TItem[] {
	const tokens = normalize(query).split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return [...items];
	return items
		.map((item, index) => ({
			item,
			index,
			score: item.alwaysShow ? 0 : scoreItem(item, tokens),
		}))
		.filter((entry) => entry.score >= 0)
		.sort((left, right) =>
			right.score - left.score || left.index - right.index
		)
		.map((entry) => entry.item);
}

function scoreItem(
	item: IQuickPickItem,
	tokens: readonly string[],
): number {
	const title = stripIcons(item.label);
	const label = normalize(title);
	const searchable = item.description || item.detail
		? normalize([title, ...[item.description, item.detail].filter(Boolean).map(value => stripIcons(value!))].join(' '))
		: label;
	let score = 0;
	for (const token of tokens) {
		const labelMatch = fuzzyScoreValue(label, token, token);
		const searchableMatch = searchable === label ? labelMatch : fuzzyScoreValue(searchable, token, token);
		const labelScore = labelMatch > 0 ? labelMatch - Math.max(0, label.length - token.length) / 100 : -1;
		const searchableScore = searchableMatch > 0 ? searchableMatch - Math.max(0, searchable.length - token.length) / 100 : -1;
		const tokenScore = labelScore >= 0
			? Math.max(labelScore + 40, searchableScore)
			: searchableScore;
		if (tokenScore < 0) return -1;
		score += tokenScore;
	}
	return score;
}

function appendOptionalText(
	container: HTMLElement,
	value: string | undefined,
	className: string,
	ownerDocument: Document,
): HTMLSpanElement | undefined {
	if (!value) return;
	const element = h(ownerDocument, 'span');
	element.className = className;
	renderLabelWithIcons(element, value);
	element.title = element.textContent ?? '';
	container.append(element);
	return element;
}

function normalize(value: string): string {
	return value.trim().toLocaleLowerCase('en-US');
}

function appendQuickInputImages(container: HTMLElement, path: NonNullable<IQuickPickItem['iconPath']>): void {
	for (const [theme, uri] of [['dark', path.dark], ['light', path.light ?? path.dark]] as const) {
		const image = h(container.ownerDocument, 'img');
		image.className = `ash-quick-input-button-image-${theme}`;
		image.src = uri.toString(uri.scheme === 'data');
		image.alt = '';
		container.append(image);
	}
}
