import { defaultButtonStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, h } from '../../../base/browser/dom.js';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { IconLabel } from '../../../base/browser/ui/iconlabel/iconlabel.js';
import type { IAction } from '../../../base/common/actions.js';
import type { Icon } from '../../../base/common/icon.js';
import { assertDefined } from '../../../base/common/types.js';
import type { IDelayedHoverOptions } from '../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../base/browser/ui/hover/hoverWidget.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../base/common/observable.js';
import { onUnexpectedError } from '../../../base/common/errors.js';
import { ActivityBarPosition, type SideBarLocation } from '../../common/configuration.js';

export interface IActivityHoverOptions {
	readonly position: () => HoverPosition;
}

/** Window hosts supply their own placement; both products share the inward-facing direction rule. */
export function getActivityHoverPosition(location: ActivityBarPosition, sideBarLocation: SideBarLocation): HoverPosition {
	switch (location) {
		case ActivityBarPosition.TOP: return HoverPosition.BELOW;
		case ActivityBarPosition.BOTTOM: return HoverPosition.ABOVE;
		default: return sideBarLocation === 'left' ? HoverPosition.RIGHT : HoverPosition.LEFT;
	}
}

export interface ICompositeBarActionViewItemOptions extends ActionViewItemOptions {
	readonly hoverOptions: IActivityHoverOptions;
	readonly presentation?: 'tab' | 'navigation';
	/** Navigation hosts supply their independent button skin; tab styling stays with CompositeBar. */
	readonly navigationClassName?: string;
	/** Expanded navigation can show the action name beside its icon. */
	readonly showNavigationLabels?: IObservable<boolean>;
	readonly onDidChange?: Event<unknown>;
}

/** Inputs for one View Container selector rendered by a CompositeBar. */
export interface CompositeBarActionOptions {
	readonly id: string;
	readonly label: string;
	readonly tooltip?: string;
	readonly icon?: Icon;
	readonly tabId: string;
	readonly panelId?: string;
	readonly checked: boolean;
	readonly badge?: { readonly count: number; readonly description: string; };
	readonly badgeEnabled: boolean;
	readonly onActivate: (compositeId: string) => void;
}

/** Action model for a View Container selector; CompositeBar owns its lifecycle. */
export class CompositeBarAction extends Disposable implements IAction {
	readonly enabled = true;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;

	constructor(private _options: CompositeBarActionOptions) {
		super();
	}

	get options(): CompositeBarActionOptions { return this._options; }

	get id(): string {
		return this.options.id;
	}

	get label(): string {
		return this.options.label;
	}

	get tooltip(): string {
		return this.options.tooltip ?? this.options.label;
	}

	get icon(): Icon | undefined {
		return this.options.icon;
	}

	get checked(): boolean {
		return this.options.checked;
	}

	setBadge(badge: CompositeBarActionOptions['badge']): void {
		const previous = this.options.badge;
		if (previous?.count === badge?.count && previous?.description === badge?.description) return;
		this._options = { ...this.options, badge };
		this.changed.fire();
	}

	setChecked(checked: boolean): void {
		if (this.options.checked === checked) return;
		this._options = { ...this.options, checked };
		this.changed.fire();
	}

	run(): void {
		this.options.onActivate(this.options.id);
	}
}

/** Renders Composite tabs and page-navigation actions while preserving each host's skin. */
export class CompositeActionViewItem extends ActionViewItem {
	private renderedContainer: HTMLElement | undefined;
	protected button: Button | undefined;

	constructor(private readonly compositeAction: IAction, private readonly options: ICompositeBarActionViewItemOptions) {
		super(compositeAction, { ...options, draggable: true });
	}

	protected override getHoverOptions(): Pick<IDelayedHoverOptions, 'position'> {
		return { position: { hoverPosition: this.options.hoverOptions.position() } };
	}

	override render(container: HTMLElement): void {
		if (this.renderedContainer) {
			throw new Error(`CompositeBar action is already rendered: ${this.action.id}`);
		}
		this.renderedContainer = container;
		if (this.options.presentation === 'navigation') {
			container.classList.add('ash-composite-bar-navigation-item');
			const button = this.button = this._register(new Button(container, {
				...defaultButtonStyles,
				label: this.action.label,
				icon: this.action.icon,
				iconOnly: true,
				onClick: event => { void Promise.resolve(this.action.run(event)).catch(onUnexpectedError); },
			}));
			if (this.options.navigationClassName) { button.element.classList.add(this.options.navigationClassName); }
			const labels = this.options.showNavigationLabels;
			if (labels) this._register(autorun(reader => button.toggleClassName('icon-only', !labels.read(reader))));
			const update = (): void => {
				if (button.label !== this.action.label) button.label = this.action.label;
				if (button.icon !== this.action.icon) button.icon = this.action.icon;
				if (button.enabled !== this.action.enabled) button.enabled = this.action.enabled;
				container.classList.toggle('checked', this.action.checked === true);
				button.toggleClassName('selected', this.action.checked === true);
				if (this.action.checked) { button.element.setAttribute('aria-current', 'page'); }
				else { button.element.removeAttribute('aria-current'); }
			};
			update();
			if (this.options.onDidChange) { this._register(this.options.onDidChange(update)); }
			this.setupDelayedHover(this.button.element, () => this.action.tooltip);
			return;
		}
		container.classList.add('ash-composite-bar-item');
		container.classList.add('ash-composite-bar-destination');
		if (!(this.compositeAction instanceof CompositeBarAction)) { throw new TypeError('Composite tabs require a CompositeBarAction'); }
		const composite = this.compositeAction;
		const options = composite.options;
		const updateSelection = (): void => {
			container.classList.toggle('checked', this.compositeAction.checked === true);
			container.setAttribute('aria-selected', String(this.compositeAction.checked === true));
		};
		updateSelection();
		this._register(this.compositeAction.onDidChange(updateSelection));
		container.id = options.tabId;
		container.setAttribute('role', 'tab');
		if (options.panelId) container.setAttribute('aria-controls', options.panelId);
		this.setupDelayedHover(container, () => {
			const badge = composite.options.badge;
			return badge ? `${composite.tooltip}, ${badge.description}` : composite.tooltip;
		});
		const action = h(container.ownerDocument, 'span');
		action.className = 'ash-composite-bar-action';
		const label = this._register(new IconLabel(action, {
			label: options.label,
			icon: options.icon,
		}));
		container.append(action);
		// A separate layer keeps focus above badges even when the icon has its own stacking context.
		const focusRing = h(container.ownerDocument, 'span');
		focusRing.className = 'ash-composite-bar-focus-ring';
		focusRing.setAttribute('aria-hidden', 'true');
		container.append(focusRing);
		let badge: HTMLElement | undefined;
		const updateBadge = (): void => {
			const { label, badge: activity, badgeEnabled } = composite.options;
			container.setAttribute('aria-label', activity ? `${label}, ${activity.description}` : label);
			if (!activity || !badgeEnabled || activity.count <= 0) {
				badge?.remove();
				badge = undefined;
				return;
			}
			if (!badge) {
				badge = h(container.ownerDocument, 'span', {
					className: 'ash-composite-bar-badge', attributes: { 'aria-hidden': 'true' },
				});
				container.append(badge);
			}
			const count = activity.count;
			const text = count >= 1000 ? `${Math.trunc(count / 1000)}K${count % 1000 === 0 ? '' : '+'}` : String(count);
			badge.textContent = text;
			badge.classList.toggle('long-count', text.length >= 3);
		};
		updateBadge();
		this._register(composite.onDidChange(updateBadge));
		this._register(toDisposable(() => badge?.remove()));
		this._register(addDisposableListener(container, 'click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.compositeAction.run();
		}));
		this._register(addDisposableListener(container, 'keydown', (event) => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			event.stopPropagation();
			this.compositeAction.run();
		}));
	}

	override focus(): void {
		if (this.button) { this.button.focus(); }
		else { this.container.focus(); }
	}

	override setTabbable(tabbable: boolean): void {
		(this.button?.element ?? this.container).tabIndex = tabbable ? 0 : -1;
	}

	private get container(): HTMLElement {
		assertDefined(this.renderedContainer, `CompositeBar action is not rendered: ${this.action.id}`);
		return this.renderedContainer;
	}
}

/** Overflow selector that remains a Composite tab while opening a menu of hidden destinations. */
export class CompositeOverflowActivityActionViewItem extends ActionViewItem {
	private renderedContainer: HTMLElement | undefined;

	constructor(
		action: IAction,
		private readonly getActions: () => readonly IAction[],
		private readonly contextMenuProvider: IContextMenuProvider,
		private readonly hoverOptions: IActivityHoverOptions,
	) {
		super(action);
	}

	protected override getHoverOptions(): Pick<IDelayedHoverOptions, 'position'> {
		return { position: { hoverPosition: this.hoverOptions.position() } };
	}

	override render(container: HTMLElement): void {
		if (this.renderedContainer) {
			throw new Error(`CompositeBar overflow action is already rendered: ${this.action.id}`);
		}
		this.renderedContainer = container;
		container.classList.add('ash-composite-bar-item');
		container.classList.add('ash-composite-bar-overflow');
		container.setAttribute('role', 'tab');
		container.setAttribute('aria-selected', 'false');
		container.setAttribute('aria-label', this.action.label);
		container.setAttribute('aria-haspopup', 'menu');
		container.setAttribute('aria-expanded', 'false');
		this.setupDelayedHover(container, this.action.tooltip);
		const action = h(container.ownerDocument, 'span');
		action.className = 'ash-composite-bar-action';
		const label = this._register(new IconLabel(action, {
			label: this.action.label,
			icon: this.action.icon,
		}));
		container.append(action);
		this._register(addDisposableListener(container, 'click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.show();
		}));
		this._register(addDisposableListener(container, 'keydown', (event) => {
			if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
			event.preventDefault();
			event.stopPropagation();
			this.show();
		}));
	}

	override focus(): void {
		this.container.focus();
	}

	override setTabbable(tabbable: boolean): void {
		this.container.tabIndex = tabbable ? 0 : -1;
	}

	private show(): void {
		const actions = this.getActions();
		if (actions.length === 0 || this.container.getAttribute('aria-expanded') === 'true') return;
		this.container.setAttribute('aria-expanded', 'true');
		try {
			this.contextMenuProvider.showContextMenu({
				getAnchor: () => this.container,
				getActions: () => actions,
				onHide: () => this.container.setAttribute('aria-expanded', 'false'),
			});
		} catch (error) {
			this.container.setAttribute('aria-expanded', 'false');
			throw error;
		}
	}

	private get container(): HTMLElement {
		assertDefined(this.renderedContainer, `CompositeBar overflow action is not rendered: ${this.action.id}`);
		return this.renderedContainer;
	}
}

export class CompositeOverflowActivityAction implements IAction {
	readonly id = 'ash.compositeBar.overflow';
	readonly icon = Lxicon.ellipsis;
	readonly enabled = true;
	readonly tooltip: string;

	constructor(readonly label: string) {
		this.tooltip = label;
	}

	run(): void { }
}
