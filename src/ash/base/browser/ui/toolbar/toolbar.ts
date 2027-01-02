import type { IButtonStyles } from '../button/button.js';
import './toolbar.css';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { Event } from '../../../common/event.js';
import type { IContextMenuProvider } from '../../contextmenu.js';
import type { IAction, IActionRunner } from '../../../common/actions.js';
import { Separator, SubmenuAction } from '../../../common/actions.js';
import { Disposable } from '../../../common/lifecycle.js';
import { Lxicon } from '../../../common/lxicons.js';
import { ActionBar, prepareActions, type ActionBarOptions, type ActionBarOrientation, type ActionViewItemProvider } from '../actionbar/actionbar.js';
import type { ActionViewItem, ActionViewItemOptions } from '../actionbar/actionViewItems.js';
import type { AnchorPosition } from '../contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../dropdown/dropdownMenuActionViewItem.js';
import { fitActions, type ToolbarFit } from './toolbarLayout.js';
import { getActiveElement } from '../../dom.js';
import { observeResize } from '../../observer.js';
import { AnimationFrameScheduler } from '../../scheduler.js';

/** Geometry belongs to the host; measurement and overflow remain with the toolbar. */
export interface IToolBarResponsiveBehaviorOptions {
	readonly enabled: boolean;
	readonly observedElement?: HTMLElement;
	/** Omit to retain each control's natural width. */
	readonly kind?: 'last' | 'all';
	readonly overflowFrom?: 'start' | 'end';
	readonly minItems?: number;
	readonly reserveMinWidth?: boolean;
	readonly actionMinWidth?: number;
	readonly getActionMinWidth?: (action: IAction) => number | undefined;
	readonly allowOverflow?: boolean | (() => boolean);
	/** Fixed-size controls can refresh their state without remeasuring the
	 * same ordered actions. Resize and explicit relayout always measure. */
	readonly stableActionWidths?: boolean;
	readonly getAvailableWidth?: () => number;
	/** Keep these actions inline longer without changing their order. */
	readonly overflowsLast?: (action: IAction) => boolean;
	/** Menu representation of a control such as a split button. */
	readonly getOverflowAction?: (action: IAction, getAnchor: () => HTMLElement | undefined) => IAction;
}

export interface ToolBarOptions {
	readonly actionRunner?: IActionRunner;
	readonly skipTelemetry?: boolean;
	readonly responsiveBehavior?: IToolBarResponsiveBehaviorOptions;
	readonly buttonStyles?: IButtonStyles;
	readonly contextMenuProvider: IContextMenuProvider;
	readonly ariaLabel?: string;
	readonly orientation?: ActionBarOrientation;
	readonly tabNavigation?: ActionBarOptions['tabNavigation'];
	readonly actionViewItemProvider?: ActionViewItemProvider;
	readonly presentation?: ToolBarPresentation;
	readonly highlightToggledItems?: boolean;
	readonly moreActionsPlacement?: MoreActionsPlacement;
	/** Resolve instance commands when More opens so transient document state stays current. */
	readonly getAdditionalSecondaryActions?: () => readonly IAction[];
	readonly getSecondaryActionsPosition?: (primaryActions: readonly IAction[]) => number;
	/** Presentation of a primary action slot, independent of its command identity. */
	readonly getActionClassName?: (action: IAction) => string | undefined;
	readonly getSeparatorClassName?: (nextAction: IAction) => string | undefined;
	readonly hoverAnchorPosition?: AnchorPosition;
}

/** Places the synthetic More Actions item relative to a primary action. */
export interface MoreActionsPlacement {
	readonly beforeActionId: string;
}

/** Component-owned visual adaptation selected by a toolbar host. */
export type ToolBarPresentation = 'default' | 'inherit-foreground' | 'inline-action';

/**
 * Presents primary actions inline, secondary actions in a menu, and pinned
 * trailing actions after that menu.
 *
 * Callers own action classification. The toolbar owns the synthetic More
 * Actions item and delegates its secondary menu to the supplied provider.
 */
export class ToolBar extends Disposable {
	readonly element: HTMLDivElement;
	protected readonly actionBar: ActionBar;
	private readonly moreActions = new MoreActionsAction();
	private readonly slotClasses = new WeakMap<HTMLElement, string>();
	private primaryActions: readonly IAction[] = [];
	private menuActions: readonly IAction[] = [];
	private hasMenuActions = false;
	private overflowActions: readonly IAction[] = [];
	private trailingActions: readonly IAction[] = [];
	private renderedActions: readonly IAction[] = [];
	private fitted?: ToolbarFit;
	private originalMinWidth?: string;
	private readonly layoutScheduler: AnimationFrameScheduler | undefined;
	private dropdownVisible = false;
	readonly onDidChangeDropdownVisibility;

	constructor(private readonly container: HTMLElement, private readonly options: ToolBarOptions) {
		super();
		const actionViewItemOptions: ActionViewItemOptions = {
			buttonStyles: options.buttonStyles, hoverAnchorPosition: options.hoverAnchorPosition, skipTelemetry: options.skipTelemetry,
		};
		this.actionBar = this._register(new ActionBar(container, {
			actionRunner: options.actionRunner,
			ariaLabel: options.ariaLabel,
			orientation: options.orientation,
			tabNavigation: options.tabNavigation,
			highlightToggledItems: options.highlightToggledItems,
			actionViewItemOptions,
			actionViewItemProvider: (action, actionOptions) => {
				if (action === this.moreActions) {
					return new MoreActionsViewItem(
						action,
						() => Separator.join(this.overflowActions, options.getAdditionalSecondaryActions?.() ?? [], this.menuActions),
						options.contextMenuProvider,
						{ ...actionOptions, iconOnly: true },
					);
				}
				const custom = options.actionViewItemProvider?.(action, actionOptions);
				if (custom || !(action instanceof SubmenuAction)) return custom;
				return new DropdownMenuActionViewItem(action, action.loadActions ?? action.actions, options.contextMenuProvider, {
					...actionOptions, indicator: 'visible',
				});
			},
		}));
		this.element = this.actionBar.domNode;
		this.element.classList.add('ash-toolbar', `ash-toolbar-${options.presentation ?? 'default'}`);
		this.onDidChangeDropdownVisibility = this.actionBar.onDidChangeDropdownVisibility;
		this._register(this.onDidChangeDropdownVisibility(visible => {
			this.dropdownVisible = visible;
			this.element.classList.toggle('ash-toolbar-menu-visible', visible);
			if (!visible) this.scheduleRelayout();
		}));
		const ownerWindow = this.element.ownerDocument.defaultView;
		if (options.responsiveBehavior?.enabled && ownerWindow) {
			this.layoutScheduler = this._register(new AnimationFrameScheduler(ownerWindow, () => this.relayout()));
			this._register(observeResize([
				options.responsiveBehavior.observedElement ?? container,
				this.element,
			], () => this.scheduleRelayout()));
		}
	}

	get isDropdownVisible(): boolean {
		return this.dropdownVisible;
	}

	hideDropdown(): void {
		this.actionBar.hideDropdown();
	}

	get actionRunner(): IActionRunner {
		return this.actionBar.actionRunner;
	}

	set actionRunner(runner: IActionRunner) {
		this.actionBar.actionRunner = runner;
	}

	set context(context: unknown) {
		this.actionBar.context = context;
	}

	getItemAction(indexOrElement: number | HTMLElement): IAction | undefined {
		return this.actionBar.getAction(indexOrElement);
	}

	getItemsLength(): number {
		return this.actionBar.length();
	}

	isEmpty(): boolean { return this.actionBar.isEmpty(); }

	hasOverflow(): boolean { return this.renderedActions.includes(this.moreActions); }

	/** Includes primary actions currently presented in the overflow menu. */
	hasPrimaryAction(id: string): boolean {
		return this.primaryActions.some(action => action.id === id);
	}

	hasPrimaryOrSubmenuAction(id: string): boolean {
		return this.primaryActions.some(action => action.id === id ||
			(action instanceof SubmenuAction && action.actions.some(child => child.id === id)));
	}

	getItemElement(index: number): HTMLElement | undefined { return this.actionBar.getItemElement(index); }
	getItemViewItem(index: number): ActionViewItem | undefined { return this.actionBar.viewItems[index]; }
	getItemWidth(index: number): number { return this.actionBar.getWidth(index); }
	getItemsWidth(): number {
		return this.renderedActions.reduce((width, _, index) => width + this.getItemWidth(index), 0);
	}

	/** Anchor for a command that opens a picker, including when it is in More Actions. */
	getActionAnchor(id: string): HTMLElement | undefined {
		const index = this.renderedActions.findIndex(action => action.id === id);
		if (index >= 0) return this.getItemElement(index)?.querySelector('button') ?? undefined;
		return this.hasPrimaryAction(id) || this.overflowActions.some(action => action.id === id)
			|| this.menuActions.some(action => action.id === id) || this.options.getAdditionalSecondaryActions?.().some(action => action.id === id) ? this.getOverflowAnchor() : undefined;
	}

	getOverflowAnchor(): HTMLElement | undefined {
		return this.getItemElement(this.renderedActions.indexOf(this.moreActions))?.querySelector('button') ?? undefined;
	}

	setFocusable(focusable: boolean): void {
		this.actionBar.setFocusable(focusable);
	}

	setOrientation(orientation: ActionBarOrientation): void {
		this.actionBar.setOrientation(orientation);
	}

	setAriaLabel(label: string): void {
		this.actionBar.setAriaLabel(label);
	}

	/** Coalesce changes to surrounding controls with the toolbar's own resize observer. */
	scheduleRelayout(): void {
		this.layoutScheduler?.schedule();
	}

	/** Re-measure external label changes and the current host width. */
	relayout(): void {
		const behavior = this.options.responsiveBehavior;
		if (!behavior?.enabled || this.isEmpty() || this.actionBar.hasPendingActions) return;
		this.actionBar.runWhenIdle(() => this.layout(behavior));
	}

	private layout(behavior: IToolBarResponsiveBehaviorOptions, update = false): boolean {
		const width = behavior.getAvailableWidth?.() ?? this.container.clientWidth;
		if (width === 0 && behavior.observedElement?.clientWidth === 0) return false;
		const active = getActiveElement(this.element.ownerDocument);
		const focused = this.renderedActions.find((_, i) => this.getItemElement(i)?.contains(active));
		this.element.classList.add('ash-toolbar-responsive');
		// Inline controls normally fit. Mount More only when required to measure a
		// reservation or an overflow, and keep it mounted if it already has focus.
		const includeMore = this.hasOverflow() || this.hasMenuActions || (behavior.minItems ?? 0) > 0;
		let fit = this.measureFit(behavior, width, includeMore, update);
		if (!includeMore && fit.moreIndex >= 0) fit = this.measureFit(behavior, width, true, false);
		if (behavior.stableActionWidths && typeof behavior.allowOverflow !== 'function') this.fitted = fit;
		this.showFitted(fit, false);
		if (focused && !this.renderedActions.some(action => action.id === focused.id)) {
			if (this.hasOverflow()) this.actionBar.setTabStop(this.moreActions.id);
			this.actionBar.focus();
		}
		return true;
	}

	private measureFit(behavior: IToolBarResponsiveBehaviorOptions, width: number, includeMore: boolean, update: boolean): ToolbarFit {
		const win = this.element.ownerDocument.defaultView!;
		const all = [...this.primaryActions, ...(includeMore ? [this.moreActions] : []), ...this.trailingActions];
		this.renderActions(all, update);
		if (behavior.kind) {
			for (let i = 0; i < this.primaryActions.length; i++) this.setMinimumWidth(i, undefined);
		}
		const gap = Number.parseFloat(win.getComputedStyle(this.element).columnGap) || 0;
		const widths = all.map((_, i) => {
			const item = this.getItemElement(i)!;
			const measured = this.getItemWidth(i);
			return item.hidden || (measured === 0 && win.getComputedStyle(item).display === 'none') ? undefined : measured;
		});
		if (!includeMore) widths.splice(this.primaryActions.length, 0, undefined);
		return fitActions(this.primaryActions, widths, Math.max(0, width), gap,
			this.hasMenuActions, this.morePosition(), behavior);
	}

	focus(index?: number): void { this.actionBar.focus(index); }

	setActions(primary: readonly IAction[], secondary: readonly IAction[] = [], trailing: readonly IAction[] = []): void {
		this.actionBar.runWhenIdle(() => this.applyActions(primary, secondary, trailing, false));
	}

	protected applyActions(primaryActions: readonly IAction[], secondaryActions: readonly IAction[], trailingActions: readonly IAction[], update: boolean): void {
		const primary = prepareActions(primaryActions);
		const menu = prepareActions(secondaryActions);
		const hasMenuActions = !!menu.length || this.hasAdditionalSecondaryActions;
		const trailing = prepareActions(trailingActions);
		const same = (a: readonly IAction[], b: readonly IAction[]) => a.length === b.length
			&& a.every((item, i) => item.id === b[i].id && item.label === b[i].label);
		if (this.fitted && (!same(primary, this.primaryActions) || !same(trailing, this.trailingActions)
			|| hasMenuActions !== this.hasMenuActions)) this.fitted = undefined;
		this.hasMenuActions = hasMenuActions;
		this.primaryActions = primary;
		this.menuActions = menu;
		this.overflowActions = [];
		this.trailingActions = trailing;
		if (this.fitted) {
			this.showFitted(this.fitted, update);
			return;
		}
		const behavior = this.options.responsiveBehavior;
		if (behavior?.enabled && (primary.length || hasMenuActions || trailing.length) && this.layout(behavior, update)) return;
		const inline = [...primary];
		if (hasMenuActions) inline.splice(this.morePosition(), 0, this.moreActions);
		this.renderActions([...inline, ...trailing], update);
		if (this.isEmpty()) this.reserveWidth(undefined);
	}

	protected get hasAdditionalSecondaryActions(): boolean { return !!this.options.getAdditionalSecondaryActions?.().length; }

	private morePosition(): number {
		const actions = this.primaryActions;
		const position = this.options.getSecondaryActionsPosition?.(actions);
		if (position !== undefined && Number.isFinite(position)) return Math.min(actions.length, Math.max(0, Math.trunc(position)));
		const before = this.options.moreActionsPlacement?.beforeActionId;
		const index = before === undefined ? -1 : actions.findIndex(action => action.id === before);
		return index < 0 ? actions.length : index;
	}

	private showFitted(fit: ToolbarFit, update: boolean): void {
		const behavior = this.options.responsiveBehavior!;
		const inline = fit.primary.map(i => this.primaryActions[i]);
		if (fit.moreIndex >= 0) inline.splice(fit.moreIndex, 0, this.moreActions);
		const menu = fit.overflow.map(index => {
			const action = this.primaryActions[index];
			return action.id === Separator.ID ? action : behavior.getOverflowAction?.(action, () => this.getOverflowAnchor()) ?? action;
		});
		// A command can have both a button and a permanent place in More. Keep its menu grouping.
		this.overflowActions = menu.length && this.menuActions.length
			? prepareActions(menu.filter(action => action.id === Separator.ID || !this.menuActions.some(item => item.id === action.id && item.label === action.label)))
			: menu;
		this.renderActions([...inline, ...this.trailingActions], update);
		if (behavior.kind) {
			fit.primary.forEach((index, slot) => {
				const offset = fit.moreIndex >= 0 && slot >= fit.moreIndex ? 1 : 0;
				this.setMinimumWidth(slot + offset, fit.shrinkable.get(index));
			});
		}
		this.reserveWidth(fit.reservedWidth);
	}

	private setMinimumWidth(index: number, width: number | undefined): void {
		const item = this.getItemElement(index)!;
		item.classList.toggle('ash-toolbar-shrinkable', width !== undefined);
		if (width === undefined) item.style.removeProperty('--ash-toolbar-min-width');
		else item.style.setProperty('--ash-toolbar-min-width', width + 'px');
	}

	private reserveWidth(width: number | undefined): void {
		if (width !== undefined) {
			this.originalMinWidth ??= this.container.style.minWidth;
			this.container.style.minWidth = this.element.style.minWidth = width + 'px';
		} else if (this.originalMinWidth !== undefined) {
			this.container.style.minWidth = this.originalMinWidth;
			this.element.style.removeProperty('min-width');
			this.originalMinWidth = undefined;
		}
	}

	private renderActions(actions: readonly IAction[], update = false): void {
		this.renderedActions = actions;
		if (update) this.actionBar.updateActions(actions);
		else this.actionBar.setActions(actions);
		this.element.classList.toggle('has-overflow', this.hasOverflow());
		const { getActionClassName, getSeparatorClassName } = this.options;
		if (getActionClassName || getSeparatorClassName) {
			actions.forEach((action, i) => {
				const slot = this.getItemElement(i)!;
				const previous = this.slotClasses.get(slot);
				const next = actions[i + 1];
				const name = action.id === Separator.ID ? next && getSeparatorClassName?.(next) : getActionClassName?.(action);
				if (name === previous) return;
				if (previous) slot.classList.remove(previous);
				if (name) {
					slot.classList.add(name);
					this.slotClasses.set(slot, name);
				} else {
					this.slotClasses.delete(slot);
				}
			});
		}
	}

	protected override disposeCore(): void {
		this.reserveWidth(undefined);
		super.disposeCore();
	}
}

class MoreActionsAction implements IAction {
	readonly id = 'ash.toolbar.moreActions';
	get label(): string { return localize('toolbar.moreActions', 'More Actions'); }
	get tooltip(): string { return this.label; }
	readonly onDidChange = Event.map(onDidChangeLanguage, () => ({ label: this.label, tooltip: this.tooltip }));
	readonly icon = Lxicon.ellipsis;
	readonly enabled = true;
	readonly checked = undefined;

	run(): void { }
}

class MoreActionsViewItem extends DropdownMenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-toolbar-more-actions');
	}
}
