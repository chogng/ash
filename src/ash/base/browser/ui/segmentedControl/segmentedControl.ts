import './segmentedControl.css';
import { addDisposableListener, getWindow, h } from '../../dom.js';
import { observeResize } from '../../observer.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { generateUuid } from '../../../common/uuid.js';
import type { Icon } from '../../../common/icon.js';
import { setAriaAttribute } from '../aria/aria.js';
import { getHoverDelegate, type IHoverDelegate } from '../hover/hoverDelegate.js';
import { appendIcon } from '../lxicons/lxicon.js';

export interface SegmentedControlItem<T extends string> {
	readonly id: T;
	/** Visible text and accessible name; callers provide localized product labels. */
	readonly label: string;
	readonly icon?: Icon;
	/** Optional command ID passed to the hover delegate so tooltips can include the active keybinding. */
	readonly commandId?: string;
	readonly disabled?: boolean;
}

export type SegmentedControlPresentation = 'label' | 'icon';
export type SegmentedControlSizing = 'equal' | 'content';

export interface SegmentedControlOptions<T extends string> {
	readonly ariaLabel: string;
	readonly ariaControls?: string;
	/** The outer toolbar owns Tab and continues arrow navigation beyond the segments. */
	readonly inToolbar?: boolean;
	readonly items: readonly SegmentedControlItem<T>[];
	readonly selectedId: T | undefined;
	readonly enabled?: boolean;
	readonly busy?: boolean;
	readonly presentation?: SegmentedControlPresentation;
	readonly sizing?: SegmentedControlSizing;
	readonly hoverDelegate?: IHoverDelegate;
	/** Requests activation, including reactivation of the current item. Does not commit selection. */
	readonly onActivate: (id: T) => void;
}

/**
 * A manually activated, single-selection toolbar with equal-width or content-sized segments.
 * The caller owns selection and commits it with setSelection after activation succeeds.
 * Arrow keys move focus independently; Enter and Space activate the focused button.
 */
export class SegmentedControl<T extends string> extends Disposable {
	readonly domNode: HTMLDivElement;
	private readonly buttons: readonly HTMLButtonElement[];
	private readonly items: readonly SegmentedControlItem<T>[];
	private readonly sizing: SegmentedControlSizing;
	private selectedIndex: number;
	private tabStop = -1;
	private tabbable = true;
	private enabledState: boolean;
	private busyState = false;
	private measured = false;

	constructor(container: HTMLElement, options: SegmentedControlOptions<T>) {
		const ids = new Set(options.items.map(item => item.id));
		const selectedIndex = options.selectedId === undefined
			? -1
			: options.items.findIndex(item => item.id === options.selectedId);
		if (options.items.length < 2 || ids.size !== options.items.length) {
			throw new TypeError('SegmentedControl requires at least two items with unique IDs');
		}
		if (options.selectedId !== undefined && selectedIndex < 0) throw new RangeError(`Selected segment is not available: ${options.selectedId}`);
		const presentation = options.presentation ?? 'label';
		const sizing = options.sizing ?? 'equal';
		if (presentation === 'icon' && options.items.some(item => !item.icon)) {
			throw new TypeError('Icon segments require an icon for every item');
		}
		super();
		this.items = options.items;
		this.sizing = sizing;
		this.selectedIndex = selectedIndex;
		const group = h(container.ownerDocument, 'div');
		this.domNode = group;
		this.enabledState = options.enabled ?? true;
		this.busy = options.busy ?? false;
		group.className = `ash-segmented-control ash-segmented-control-${presentation}`;
		if (sizing === 'content') group.classList.add('ash-segmented-control-content');
		group.setAttribute('role', options.inToolbar ? 'group' : 'toolbar');
		group.setAttribute('aria-label', options.ariaLabel);
		if (!options.inToolbar) group.setAttribute('aria-orientation', 'horizontal');
		group.style.setProperty('--ash-segmented-control-count', String(options.items.length));
		this._register(toDisposable(() => {
			for (const animation of group.getAnimations?.({ subtree: true }) ?? []) animation.cancel();
			group.remove();
		}));
		const hovers = options.hoverDelegate ?? getHoverDelegate();
		const hoverGroupId = generateUuid();
		this.buttons = options.items.map((item, index) => {
			const button = h(container.ownerDocument, 'button');
			button.className = 'ash-segmented-control-option';
			button.type = 'button';
			button.disabled = !this.enabled || item.disabled === true;
			button.setAttribute('aria-label', item.label);
			if (options.ariaControls) button.setAttribute('aria-controls', options.ariaControls);
			if (item.icon) appendIcon(item.icon, button);
			if (presentation === 'label') {
				const label = h(container.ownerDocument, 'span');
				label.className = 'ash-segmented-control-label';
				label.textContent = item.label;
				button.append(label);
			}
			this._register(hovers.setupDelayedHover(button, () => ({ content: button.getAttribute('aria-label') ?? item.label }), {
				groupId: hoverGroupId,
				commandId: item.commandId,
				appearance: { compact: true },
			}));
			this._register(addDisposableListener(button, 'focus', () => this.setTabStop(index)));
			this._register(addDisposableListener(button, 'click', () => {
				if (!button.disabled && !this.busy) options.onActivate(item.id);
			}));
			group.append(button);
			return button;
		});
		this.applySelection(false);
		this._register(addDisposableListener(group, 'keydown', event => this.onKeyDown(event, !!options.inToolbar)));
		container.append(group);
		if (sizing === 'content') {
			this._register(observeResize([group, ...this.buttons], () => this.syncContentIndicator(false)));
			this.syncContentIndicator(false);
		}
	}

	/** Relabel existing segments without moving focus or changing the selected item. */
	setLabels(ariaLabel: string, items: readonly Pick<SegmentedControlItem<T>, 'id' | 'label'>[]): void {
		if (this.domNode.getAttribute('aria-label') !== ariaLabel) this.domNode.setAttribute('aria-label', ariaLabel);
		let textChanged = false;
		for (const { id, label } of items) {
			const button = this.buttons[this.items.findIndex(item => item.id === id)];
			if (!button || button.getAttribute('aria-label') === label) continue;
			button.setAttribute('aria-label', label);
			const text = button.querySelector('.ash-segmented-control-label');
			if (text) {
				text.textContent = label;
				textChanged = true;
			}
		}
		if (textChanged && this.sizing === 'content') this.syncContentIndicator(false);
	}

	get enabled(): boolean { return this.enabledState; }

	/** Enables or disables the control while preserving per-item disabled flags. */
	set enabled(enabled: boolean) {
		if (this.enabledState === enabled) return;
		this.enabledState = enabled;
		this.buttons.forEach((button, index) => {
			button.disabled = !enabled || this.items[index]!.disabled === true;
		});
		this.applySelection(false);
	}

	get busy(): boolean { return this.busyState; }

	/** Blocks activation during an in-flight save without flashing disabled styling or blurring focus. */
	set busy(busy: boolean) {
		if (this.busyState === busy) return;
		this.busyState = busy;
		setAriaAttribute(this.domNode, 'busy', busy || undefined);
	}

	/** Focuses the active or first enabled segment. */
	focus(): void {
		this.buttons[this.tabStop]?.focus();
	}

	setTabbable(tabbable: boolean): void {
		if (this.tabbable === tabbable) return;
		this.tabbable = tabbable;
		this.setTabStop(this.tabStop);
	}

	/** Projects the owner's selection without requesting activation or moving focus. */
	setSelection(id: T | undefined): void {
		const index = id === undefined ? -1 : this.items.findIndex(item => item.id === id);
		if (id !== undefined && index < 0) throw new RangeError(`Selected segment is not available: ${id}`);
		const previous = this.selectedIndex;
		this.selectedIndex = index;
		this.applySelection(this.measured && previous >= 0 && index >= 0 && previous !== index);
	}

	private setTabStop(index: number): void {
		this.tabStop = index;
		this.buttons.forEach((button, i) => {
			// Rewriting tabindex on a focused button can synchronously flush the owner's layout.
			const tabIndex = this.tabbable && i === index ? 0 : -1;
			if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex;
		});
	}

	private applySelection(animate: boolean): void {
		const hasSelection = this.selectedIndex >= 0;
		const focusIndex = hasSelection && !this.buttons[this.selectedIndex]!.disabled
			? this.selectedIndex
			: this.buttons.findIndex(button => !button.disabled);
		this.setTabStop(focusIndex);
		this.buttons.forEach((button, i) => {
			const selected = hasSelection && i === this.selectedIndex;
			button.classList.toggle('checked', selected);
			button.setAttribute('aria-pressed', String(selected));
		});
		this.domNode.classList.toggle('ash-segmented-control-unselected', !hasSelection);
		if (hasSelection) {
			// Equal-width mode derives position from count and index; content mode measures the active button.
			this.domNode.style.setProperty('--ash-segmented-control-selected-index', String(this.selectedIndex));
		}
		if (this.sizing === 'content') this.syncContentIndicator(animate);
	}

	private syncContentIndicator(animate: boolean): void {
		if (this.selectedIndex < 0) {
			this.domNode.classList.remove('ash-segmented-control-animated');
			return;
		}
		const button = this.buttons[this.selectedIndex]!;
		const groupRect = this.domNode.getBoundingClientRect();
		const buttonRect = button.getBoundingClientRect();
		if (groupRect.width <= 0 || buttonRect.width <= 0) {
			this.measured = false;
			this.domNode.classList.remove('ash-segmented-control-measured', 'ash-segmented-control-animated');
			return;
		}
		const offset = buttonRect.left - groupRect.left - this.domNode.clientLeft;
		this.domNode.classList.toggle('ash-segmented-control-animated', animate && this.measured);
		this.domNode.style.setProperty('--ash-segmented-control-indicator-offset', `${offset}px`);
		this.domNode.style.setProperty('--ash-segmented-control-indicator-width', `${buttonRect.width}px`);
		this.measured = true;
		this.domNode.classList.add('ash-segmented-control-measured');
	}

	private onKeyDown(event: KeyboardEvent, inToolbar: boolean): void {
		if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const index = this.buttons.indexOf(event.target as HTMLButtonElement);
		if (index < 0) return;
		const rtl = getWindow(this.domNode).getComputedStyle(this.domNode).direction === 'rtl';
		let next: number;
		switch (event.key) {
			case 'Home': next = this.buttons.findIndex(button => !button.disabled); break;
			case 'End':
				next = this.buttons.length - 1;
				while (next >= 0 && this.buttons[next]!.disabled) next--;
				break;
			case 'ArrowLeft': case 'ArrowRight': {
				const direction = (event.key === 'ArrowRight' ? 1 : -1) * (rtl ? -1 : 1);
				next = index;
				for (let step = 0; step < this.buttons.length; step++) {
					next += direction;
					if (inToolbar && (next < 0 || next >= this.buttons.length)) return;
					next = (next + this.buttons.length) % this.buttons.length;
					if (!this.buttons[next]!.disabled) break;
				}
				break;
			}
			default: return;
		}
		if (next < 0) return;
		event.preventDefault();
		event.stopPropagation();
		this.buttons[next]!.focus();
	}
}
