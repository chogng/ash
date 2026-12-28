import type { IAction } from '../../../common/actions.js';
import { CancellationTokenSource } from '../../../common/cancellation.js';
import { Emitter } from '../../../common/event.js';
import type { Icon } from '../../../common/icon.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { menuButtonTarget, type IContextMenuProvider } from '../../contextmenu.js';
import { addDisposableListener, stopEvent } from '../../dom.js';
import { ActionViewItem } from './actionViewItems.js';

export interface TabOverflowSizes<T> {
	readonly sizeOf: (tab: T) => number;
	readonly available: number;
	readonly gap: number;
	readonly overflowSize: number;
}

/** Keep the leading tabs in order, reserving space for the active tab and the menu only when needed. */
export function getTabOverflow<T>(tabs: readonly T[], options: TabOverflowSizes<T> & {
	readonly active: T | undefined;
	/** Editor labels may ellipsize when even the active tab alone would not fit. */
	readonly shrinkActive?: boolean;
}): { visible: readonly T[]; hidden: readonly T[]; } {
	const { active, sizeOf, available, gap, overflowSize } = options;
	const sizes = tabs.map(sizeOf);
	const total = sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, tabs.length - 1) * gap;
	if (total <= available) return { visible: tabs, hidden: [] };

	// Every visible tab now has a trailing gap, including the one before the menu.
	const activeIndex = active === undefined ? -1 : tabs.indexOf(active);
	let remaining = available - overflowSize;
	if (activeIndex >= 0) remaining -= sizes[activeIndex]! + gap;
	if (remaining < 0 && !options.shrinkActive) return { visible: [], hidden: tabs };

	const visible: T[] = [];
	const hidden: T[] = [];
	for (const [index, tab] of tabs.entries()) {
		if (index !== activeIndex) remaining -= sizes[index]! + gap;
		if (index === activeIndex || remaining >= 0) visible.push(tab);
		else hidden.push(tab);
	}
	return { visible, hidden };
}

/** The last action in a row opens a menu of its hidden entries. */
export class OverflowAction extends Disposable implements IAction {
	private readonly menuRequested = this._register(new Emitter<boolean>());
	readonly onDidRequestMenu = this.menuRequested.event;
	readonly enabled = true;
	get tooltip(): string { return this.label; }

	constructor(
		readonly id: string,
		readonly label: string,
		readonly icon: Icon,
	) {
		super();
	}

	run(context?: unknown): void {
		// Pointer activation passes false. Keyboard activation may supply the key event.
		this.menuRequested.fire(context !== false);
	}
}

/** Shares activation, roving focus and menu ownership across tab and panel selectors. */
export class OverflowActionViewItem extends ActionViewItem {
	private trigger!: HTMLElement;
	private menu: CancellationTokenSource | undefined;

	constructor(
		private readonly overflow: OverflowAction,
		private readonly provider: IContextMenuProvider,
		private readonly getActions: () => readonly IAction[],
	) {
		super(overflow);
		this._register(toDisposable(() => this.hideDropdown()));
	}

	protected createTrigger(container: HTMLElement): HTMLElement {
		return this.createButton(container, {
			label: this.action.label, icon: this.action.icon, iconOnly: true, title: this.action.tooltip,
		}).element;
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-overflow-action');
		const trigger = this.trigger = this.createTrigger(container);
		trigger.setAttribute('aria-haspopup', 'menu');
		trigger.setAttribute('aria-expanded', 'false');
		// The action survives removal and reinsertion. Only its mounted view owns a menu.
		this._register(this.overflow.onDidRequestMenu(autoSelect => this.showMenu(autoSelect)));
		this._register(addDisposableListener(trigger, 'click', event => {
			stopEvent(event);
			if (this.menu) this.hideDropdown();
			else this.runActionWithContext(this.overflow, event.detail === 0);
		}));
		this._register(addDisposableListener(trigger, 'keydown', event => {
			if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
			if (trigger.closest('[role="tablist"]')?.getAttribute('aria-orientation') === 'vertical') return;
			stopEvent(event);
			if (!this.menu) this.runActionWithContext(this.overflow, true);
		}));
	}

	override focus(): void {
		this.trigger.focus();
	}

	override setTabbable(tabbable: boolean): void {
		this.trigger.tabIndex = tabbable ? 0 : -1;
	}

	override hideDropdown(): void {
		this.menu?.dispose(true);
		this.menu = undefined;
	}

	private showMenu(autoSelectFirstItem: boolean): void {
		if (this.menu) return;
		const actions = this.getActions();
		if (!actions.length) return;
		const menu = this.menu = new CancellationTokenSource();
		this.provider.showContextMenu({
			...menuButtonTarget(this.trigger),
			dropdownTrigger: this.trigger,
			autoSelectFirstItem,
			getActions: () => actions,
			cancellationToken: menu.token,
			onHide: () => {
				if (this.menu === menu) this.menu = undefined;
				menu.dispose();
			},
		});
	}
}
