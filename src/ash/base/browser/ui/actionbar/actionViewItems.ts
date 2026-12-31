import { Separator, type IAction, type IActionRunner } from '../../../common/actions.js';
import type { Event } from '../../../common/event.js';
import type { Icon } from '../../../common/icon.js';
import { Disposable, toDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { assertDefined } from '../../../common/types.js';
import { addDisposableListener, h } from '../../dom.js';
import { setAriaAttribute } from '../aria/aria.js';
import { Button, type IButtonOptions, type IButtonStyles } from '../button/button.js';
import { AnchorPosition } from '../contextview/contextview.js';
import { getHoverDelegate, type IManagedHover } from '../hover/hoverDelegate.js';
import type { IDelayedHoverOptions } from '../hover/hover.js';
import { HoverPosition } from '../hover/hoverWidget.js';
import { appendIcon } from '../lxicons/lxicon.js';

/** Presentation options shared by every ActionBar item representation. */
export interface ActionViewItemOptions {
	readonly actionRunner?: IActionRunner;
	/** The action bar records commands from its dropdowns. */
	readonly skipTelemetry?: boolean;
	readonly actionContext?: unknown;
	/** Adjacent actions share their host's delay history, independently of other toolbars. */
	readonly hoverGroupId?: string;
	readonly buttonStyles?: IButtonStyles;
	/** Selects the shared Button presentation for this action's triggers. */
	readonly buttonPresentation?: IButtonOptions['presentation'];
	readonly buttonSize?: IButtonOptions['size'];
	/** Block repeated activation of the button while its runner is pending, retaining focus. */
	readonly busyWhileRunning?: boolean;
	/** An owning component's class for layout of the action's button root. */
	readonly buttonClassName?: string;
	/** Hides button captions while retaining their accessible names and tooltips. */
	readonly iconOnly?: boolean;
	/** Allows the host ActionBar to expose this item as a native drag source. */
	readonly draggable?: boolean;
	/** Places the item's managed tooltip relative to its trigger. */
	readonly hoverAnchorPosition?: AnchorPosition;
}

/**
 * Browser representation of one action inside an ActionBar.
 *
 * Implementations render into the container owned by their host and own the
 * resources they create for that representation.
 */
export abstract class ActionViewItem extends Disposable {
	private hoverGroupId: string | undefined;
	private _actionRunner: IActionRunner | undefined;
	protected actionContext: unknown;

	protected constructor(
		readonly action: IAction,
		protected readonly actionViewItemOptions: ActionViewItemOptions = {},
	) {
		super();
		this.hoverGroupId = actionViewItemOptions.hoverGroupId;
		this._actionRunner = actionViewItemOptions.actionRunner;
		this.actionContext = actionViewItemOptions.actionContext;
	}

	get actionRunner(): IActionRunner | undefined {
		return this._actionRunner;
	}

	set actionRunner(runner: IActionRunner | undefined) {
		this._actionRunner = runner;
	}

	setActionContext(context: unknown): void {
		this.actionContext = context;
	}

	/** Custom action views use this path to retain the host's runner and context. */
	protected runActionWithContext(action: IAction = this.action, context: unknown = this.actionContext): unknown {
		if (this._actionRunner) return this._actionRunner.run(action, context);
		return context === undefined ? action.run() : action.run(context);
	}

	/** The owning ActionBar assigns its delay group before rendering custom or standard items. */
	public setHoverGroupId(groupId: string | undefined): void {
		this.hoverGroupId = groupId;
	}

	get draggable(): boolean {
		return this.actionViewItemOptions.draggable === true;
	}

	abstract render(container: HTMLElement): void;

	/** Composite controls can remain available when only their secondary action is enabled. */
	isEnabled(): boolean { return this.action.enabled; }

	/** Availability changes originating outside the primary action. */
	declare readonly onDidChangeEnabled?: Event<void>;

	/** A popup that must survive action updates can defer replacement until it closes. */
	declare readonly onDidChangeDropdownVisibility?: Event<boolean>;
	hideDropdown?(): void;

	/** Controls whether this item is the ActionBar's page-level Tab stop. */
	abstract setTabbable(tabbable: boolean): void;

	focus(_fromRight?: boolean): void { }

	blur(): void { }

	/** Creates a Button using the shared delay group for adjacent actions. */
	protected createButton(container: HTMLElement, options: IButtonOptions): Button {
		// An explicitly labelled action must not inherit the toolbar's icon-only slot sizing.
		const iconOnly = options.iconOnly ?? this.actionViewItemOptions.iconOnly;
		if (iconOnly === false) container.classList.remove('icon');
		const button = this._register(new Button(container, {
			...this.actionViewItemOptions.buttonStyles,
			presentation: this.actionViewItemOptions.buttonPresentation,
			size: this.actionViewItemOptions.buttonSize,
			...options,
			iconOnly,
			title: undefined,
			hoverGroupId: options.hoverGroupId ?? this.hoverGroupId,
			hoverAnchorPosition: options.hoverAnchorPosition ?? this.actionViewItemOptions.hoverAnchorPosition,
		}));
		if (this.actionViewItemOptions.buttonClassName) button.element.classList.add(this.actionViewItemOptions.buttonClassName);
		if (options.title) {
			this.setupDelayedHover(button.element, options.title);
		}
		return button;
	}

	/** Installs an action tooltip for view items that render a custom target. */
	protected setupDelayedHover(target: HTMLElement, content: string | (() => string)): IDisposable {
		return this._register(getHoverDelegate().setupDelayedHover(target, () => ({
			content: typeof content === 'function' ? content() : content,
			...this.getHoverOptions(),
		}), { groupId: this.hoverGroupId, commandId: this.action.id, appearance: { compact: true } }));
	}

	/** Mutable tooltips are retained for items whose labels change while visible. */
	protected setupHover(target: HTMLElement, content: string): IManagedHover {
		return this._register(getHoverDelegate().setupHover({
			target,
			content,
			commandId: this.action.id,
			groupId: this.hoverGroupId,
			anchorPosition: this.actionViewItemOptions.hoverAnchorPosition,
		}));
	}

	protected getHoverOptions(): Pick<IDelayedHoverOptions, 'position'> {
		return {
			position: {
				hoverPosition: this.actionViewItemOptions.hoverAnchorPosition === AnchorPosition.Below ? HoverPosition.BELOW : HoverPosition.ABOVE,
			},
		};
	}
}

/** Default button representation for a runnable action. */
export class ButtonActionViewItem extends ActionViewItem {
	private _button: Button | undefined;

	constructor(action: IAction, options: ActionViewItemOptions = {}) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		if (this._button) {
			throw new Error(`Action view item is already rendered: ${this.action.id}`);
		}
		this._button = this.createButton(container, {
			label: this.action.label,
			icon: this.action.icon,
			ariaLabel: this.action.label,
			enabled: this.action.enabled,
			checked: this.action.checked,
			onClick: event => this.runAction(event),
		});
		this.setupTooltip();
		if (this.action.onDidChange) {
			this._register(this.action.onDidChange(event => {
				if (!event || 'enabled' in event) { this.button.enabled = this.action.enabled; }
				if (!event || 'label' in event) {
					this.button.label = this.action.label;
					setAriaAttribute(this.button.element, 'label', this.action.label);
				}
				if (!event || 'icon' in event) { this.button.icon = this.action.icon; }
				if (!event || 'checked' in event) { this.button.checked = this.action.checked; }
				if (!event || 'tooltip' in event) { this.setupTooltip(); }
			}));
		}
	}

	override focus(): void {
		this.button.focus();
	}

	override setTabbable(tabbable: boolean): void {
		this.button.element.tabIndex = tabbable ? 0 : -1;
	}

	protected get button(): Button {
		assertDefined(this._button, `Action view item is not rendered: ${this.action.id}`);
		return this._button;
	}

	protected setupTooltip(): void {
		this.button.setTitle(this.action.tooltip, this.action.id, this.action.keybinding);
	}

	protected runAction(_event?: MouseEvent | KeyboardEvent): unknown {
		if (!this.actionViewItemOptions.busyWhileRunning) return this.runActionWithContext();
		if (this.button.busy) return;
		return this.runWithBusyIndicator();
	}

	private async runWithBusyIndicator(): Promise<void> {
		this.button.busy = true;
		try { await this.runActionWithContext(); }
		finally { this.button.busy = false; }
	}
}

export interface LabelActionViewItemOptions extends ActionViewItemOptions {
	readonly label?: string;
	readonly icon?: Icon;
	readonly ariaLabel?: string;
	readonly tooltip?: string;
}

/** Compact icon-and-text representation owned by an ActionBar. */
export class LabelActionViewItem extends ActionViewItem {
	private button: HTMLButtonElement | undefined;

	constructor(action: IAction, private readonly options: LabelActionViewItemOptions = {}) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		if (this.button) {
			throw new Error(`Action view item is already rendered: ${this.action.id}`);
		}
		const button = h(container.ownerDocument, 'button');
		const label = h(container.ownerDocument, 'span');
		button.className = 'ash-action-label';
		if (this.action.class) button.classList.add(...this.action.class.split(/\s+/).filter(Boolean));
		button.type = 'button';
		button.disabled = !this.action.enabled;
		if (this.action.checked !== undefined) {
			button.classList.toggle('checked', this.action.checked);
			setAriaAttribute(button, 'pressed', this.action.checked);
		}
		if (this.options.ariaLabel) {
			setAriaAttribute(button, 'label', this.options.ariaLabel);
		}
		const icon = this.options.icon ?? this.action.icon;
		if (icon) {
			const iconContainer = h(container.ownerDocument, 'span');
			iconContainer.className = 'ash-action-label-icon';
			appendIcon(icon, iconContainer);
			button.append(iconContainer);
		}
		label.className = 'ash-action-label-text';
		label.textContent = this.options.label ?? this.action.label;
		button.append(label);
		this._register(addDisposableListener(button, 'click', () => {
			this.runActionWithContext();
			if (this.action.checked !== undefined) {
				button.classList.toggle('checked', this.action.checked);
				setAriaAttribute(button, 'pressed', this.action.checked);
			}
		}));
		this.setupHover(button, this.options.tooltip ?? this.action.tooltip);
		this._register(toDisposable(() => button.remove()));
		this.button = button;
		container.append(button);
	}

	override focus(): void {
		this.button?.focus();
	}

	override setTabbable(tabbable: boolean): void {
		if (this.button) this.button.tabIndex = tabbable ? 0 : -1;
	}
}

/** Non-interactive visual representation of a separator action. */
export class SeparatorActionViewItem extends ActionViewItem {
	private rendered = false;

	constructor(action: Separator) {
		super(action);
	}

	override render(container: HTMLElement): void {
		if (this.rendered) {
			throw new Error(`Action view item is already rendered: ${this.action.id}`);
		}
		this.rendered = true;
		container.classList.add('ash-action-view-item-separator');
		container.setAttribute('role', 'separator');
	}

	override setTabbable(_tabbable: boolean): void { }
}

/** Creates the base representation used when a platform has no override. */
export function createActionViewItem(action: IAction, options: ActionViewItemOptions = {}): ActionViewItem {
	return action instanceof Separator
		? new SeparatorActionViewItem(action)
		: new ButtonActionViewItem(action, options);
}
