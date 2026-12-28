import './media/chatPills.css';
import { getActiveElement, isHTMLElement } from '../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../base/browser/ui/actionbar/actionViewItems.js';
import { setAriaAttribute } from '../../base/browser/ui/aria/aria.js';
import { Button, type IButtonOptions } from '../../base/browser/ui/button/button.js';
import type { HoverContent } from '../../base/browser/ui/hover/hover.js';
import type { IAction } from '../../base/common/actions.js';
import { Disposable, DisposableMap, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import type { URI } from '../../base/common/uri.js';
import { generateUuid } from '../../base/common/uuid.js';
import { defaultButtonStyles } from '../../platform/theme/browser/defaultStyles.js';
import { createChatImageHoverContent } from './chatImagePreview.js';
import { createChatPillHover } from './chatPillHover.js';

export const chatPillButtonClassName = 'ash-chat-pill-button';
export const chatPillsRowClassName = 'ash-chat-pills-row';

/** Creates a native pill trigger with the shared Button focus and tooltip behavior. */
export function createChatPillButton(container: HTMLElement, options: IButtonOptions): Button {
	const button = new Button(container, { ...defaultButtonStyles, size: 'small', ...options });
	button.element.classList.add(chatPillButtonClassName);
	return button;
}

/** Owns the native trigger and its action binding. The host owns the slot and the action. */
export abstract class ChatPillActionViewItemBase extends ActionViewItem {
	element: HTMLElement | undefined;
	protected button: Button | undefined;

	constructor(context: unknown, action: IAction, options: ActionViewItemOptions = {}) {
		super(action, { buttonStyles: defaultButtonStyles, ...options, actionContext: context ?? options.actionContext });
	}

	get buttonElement(): HTMLButtonElement | undefined { return this.button?.element; }
	protected get itemModifierClass(): string | undefined { return undefined; }
	protected get buttonModifierClass(): string | undefined { return undefined; }
	protected get buttonOptions(): IButtonOptions { return { label: '' }; }

	override render(container: HTMLElement): void {
		if (this.button || this.isDisposed) throw new Error(`Cannot render chat pill: ${this.action.id}`);
		const button = this.button = this.createButton(container, {
			...this.buttonOptions, iconOnly: false, enabled: this.action.enabled,
			onClick: () => { if (this.action.enabled) this.onDidClickButton(); },
		});
		button.element.classList.add(chatPillButtonClassName);
		if (this.buttonModifierClass) button.element.classList.add(this.buttonModifierClass);
		this.element = container;
		const classes = ['ash-chat-pill-item'];
		if (this.itemModifierClass) classes.push(this.itemModifierClass);
		container.classList.add(...classes);
		this._register(toDisposable(() => {
			container.classList.remove(...classes, 'ash-chat-pill-checked');
			this.button = undefined;
			this.element = undefined;
		}));
		try {
			this.renderContent(button);
		} catch (error) {
			this.dispose();
			throw error;
		}
		this.updateEntryChecked(this.action.checked);
		this.updateTooltip();
		if (this.action.onDidChange) {
			this._register(this.action.onDidChange(change => {
				if (!change || 'enabled' in change) button.enabled = this.action.enabled;
				if (!change || 'checked' in change) this.updateEntryChecked(this.action.checked);
				if (!change || 'label' in change || 'tooltip' in change) this.updateTooltip();
			}));
		}
	}

	protected abstract renderContent(button: Button): void;

	protected onDidClickButton(): void { this.runActionWithContext(); }

	protected updateEntryChecked(checked: boolean | undefined): void {
		this.element?.classList.toggle('ash-chat-pill-checked', checked === true);
		if (this.button) this.button.checked = checked;
	}

	protected getTooltip(): string | undefined { return this.action.tooltip || this.action.label || undefined; }
	protected getAriaLabel(): string | undefined { return this.getTooltip(); }

	protected updateAriaLabel(): void {
		if (this.button) setAriaAttribute(this.button.element, 'label', this.getAriaLabel());
	}

	protected updateTooltip(): void {
		this.button?.setTitle(this.getTooltip(), this.action.id, this.action.keybinding);
		this.updateAriaLabel();
	}

	set hidden(hidden: boolean) {
		if (this.button) this.button.hidden = hidden;
	}

	override setTabbable(tabbable: boolean): void { this.setFocusable(tabbable); }

	setFocusable(focusable: boolean): void {
		if (this.button) this.button.element.tabIndex = focusable ? 0 : -1;
	}

	override focus(): void {
		this.setFocusable(true);
		this.button?.focus();
	}

	override blur(): void {
		this.setFocusable(false);
		this.button?.blur();
	}

	isFocused(): boolean { return this.button?.hasFocus() ?? false; }
}

/** A rendered entry owns its resource bindings and DOM lifetime. */
export interface IChatPill<T> extends IDisposable {
	readonly element: HTMLElement;
	update(entry: T): void;
}

interface IChatPillsWidgetOptions<T> {
	readonly getId: (entry: T) => string;
	readonly create: (entry: T) => IChatPill<T>;
	/** Keeps host-owned controls after the managed entries. */
	readonly before?: HTMLElement;
	readonly onRemoveFocused?: () => void;
}

/** Reconciles the rendered entries of a pill collection by stable ID. */
export class ChatPillsWidget<T> extends Disposable {
	private readonly pills = this._register(new DisposableMap<string, IChatPill<T>>());

	constructor(private readonly container: HTMLElement, private readonly options: IChatPillsWidgetOptions<T>) {
		super();
	}

	get size(): number { return this.pills.size; }

	update(entries: readonly T[]): void {
		const document = this.container.ownerDocument;
		const focused = getActiveElement(document);
		const nextEntries = new Map(entries.map(entry => [this.options.getId(entry), entry]));
		for (const [id, pill] of this.pills) {
			if (nextEntries.has(id)) continue;
			if (pill.element.contains(focused)) this.options.onRemoveFocused?.();
			this.pills.deleteAndDispose(id);
		}

		const rendered = [...nextEntries].map(([id, entry]) => {
			const pill = this.pills.get(id) ?? this.pills.set(id, this.options.create(entry));
			pill.update(entry);
			return pill.element;
		});
		let next: HTMLElement | null = this.options.before ?? null;
		for (let index = rendered.length - 1; index >= 0; index--) {
			const element = rendered[index]!;
			if (element.parentElement !== this.container || element.nextSibling !== next) {
				this.container.insertBefore(element, next);
			}
			next = element;
		}
		// Moving a retained pill can blur it. Leave any deliberate focus change from an entry in place.
		if (isHTMLElement(focused) && this.container.contains(focused) && getActiveElement(document) === document.body) {
			focused.focus({ preventScroll: true });
		}
	}
}

/** Supplies a pill hover for an image already captured by its owning attachment. */
export function createChatPillImagePreview(
	entry: { readonly label: string; readonly resource?: URI; readonly loadedImage: HTMLImageElement; readonly image: () => Blob; },
	ownerDocument: Document,
): HoverContent {
	const cacheKey = generateUuid();
	return createChatPillHover({
		fallback: entry.label,
		sizing: 'preview',
		createContent: () => {
			const preview = createChatImageHoverContent(entry.resource, entry.label, entry.image, cacheKey,
				undefined, undefined, undefined, entry.label, true, () => {
					if (!entry.resource) preview.element.textContent = entry.label;
				}, { ownerDocument, loadedImage: entry.loadedImage });
			return preview;
		},
	});
}
