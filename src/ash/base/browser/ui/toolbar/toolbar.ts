import type { IButtonStyles } from '../button/button.js';
import './toolbar.css';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { Event } from '../../../common/event.js';
import type { IContextMenuProvider } from '../../contextmenu.js';
import type { IAction, IActionRunner } from '../../../common/actions.js';
import { Separator } from '../../../common/actions.js';
import { Disposable } from '../../../common/lifecycle.js';
import { Lxicon } from '../../../common/lxicons.js';
import { ActionBar, type ActionBarOptions, type ActionBarOrientation, type ActionViewItemProvider } from '../actionbar/actionbar.js';
import type { ActionViewItemOptions } from '../actionbar/actionViewItems.js';
import type { AnchorPosition } from '../contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../dropdown/dropdownMenuActionViewItem.js';
import { observeResize } from '../../observer.js';
import { AnimationFrameScheduler } from '../../scheduler.js';

/** Geometry belongs to the host; measurement and overflow remain with the toolbar. */
export interface IToolBarResponsiveBehaviorOptions {
	readonly enabled: boolean;
	readonly observedElement?: HTMLElement;
	/** Fixed-size controls can refresh their state without remeasuring the
	 * same ordered actions. Resize and explicit relayout always measure. */
	readonly stableActionWidths?: boolean;
	readonly getAvailableWidth?: () => number;
	/** Keep these actions inline longer without changing their order. */
	readonly overflowsLast?: (action: IAction) => boolean;
	/** Menu representation of a control such as a split button. */
	readonly getOverflowAction?: (action: IAction) => IAction;
}

export interface ToolBarOptions {
	readonly actionRunner?: IActionRunner;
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
	private readonly actionBar: ActionBar;
	private readonly moreActions = new MoreActionsAction();
	private readonly moreActionsPlacement: MoreActionsPlacement | undefined;
	private primaryActions: readonly IAction[] = [];
	private menuActions: readonly IAction[] = [];
	private secondaryActions: readonly IAction[] = [];
	private trailingActions: readonly IAction[] = [];
	private renderedActions: readonly IAction[] = [];
	private readonly actionWidths = new Map<IAction, number>();
	private fitted?: { primary: number[]; overflow: number[]; };
	private readonly layoutScheduler: AnimationFrameScheduler | undefined;
	private dropdownVisible = false;
	readonly onDidChangeDropdownVisibility;

	constructor(private readonly container: HTMLElement, private readonly options: ToolBarOptions) {
		super();
		this.moreActionsPlacement = options.moreActionsPlacement;
		const actionViewItemOptions: ActionViewItemOptions = { buttonStyles: options.buttonStyles, hoverAnchorPosition: options.hoverAnchorPosition };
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
						() => this.secondaryActions,
						options.contextMenuProvider,
						{ ...actionOptions, iconOnly: true },
					);
				}
				return options.actionViewItemProvider?.(action, actionOptions);
			},
		}));
		this.element = this.actionBar.domNode;
		this.element.classList.add('ash-toolbar', `ash-toolbar-${options.presentation ?? 'default'}`);
		this.onDidChangeDropdownVisibility = this.actionBar.onDidChangeDropdownVisibility;
		this._register(this.onDidChangeDropdownVisibility(visible => {
			this.dropdownVisible = visible;
			this.element.classList.toggle('ash-toolbar-menu-visible', visible);
			if (!visible) this.layoutScheduler?.schedule();
		}));
		const ownerWindow = this.element.ownerDocument.defaultView;
		if (options.responsiveBehavior?.enabled && ownerWindow) {
			this.layoutScheduler = this._register(new AnimationFrameScheduler(ownerWindow, () => this.relayout()));
			this._register(this.actionBar.onDidApplyPendingActions(() => this.layoutScheduler?.schedule()));
			this._register(observeResize([
				options.responsiveBehavior.observedElement ?? container,
				this.element,
			], () => this.layoutScheduler?.schedule()));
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

	setFocusable(focusable: boolean): void {
		this.actionBar.setFocusable(focusable);
	}

	setOrientation(orientation: ActionBarOrientation): void {
		this.actionBar.setOrientation(orientation);
	}

	setAriaLabel(label: string): void {
		this.element.setAttribute('aria-label', label);
	}

	/** Re-measures externally changed captions as well as the host's available width. */
	relayout(): void {
		if (this.isDisposed || this.dropdownVisible || this.actionBar.hasPendingActions || !this.options.responsiveBehavior?.enabled) return;
		const width = this.options.responsiveBehavior.getAvailableWidth?.() ?? this.container.clientWidth;
		// Detached and hidden hosts cannot supply useful geometry yet.
		if (width === 0 && this.options.responsiveBehavior.observedElement?.clientWidth === 0) return;
		this.actionWidths.clear();
		this.layout(width);
	}

	setActions(
		primaryActions: readonly IAction[],
		secondaryActions: readonly IAction[] = [],
		trailingActions: readonly IAction[] = [],
	): void {
		this.replaceActions(primaryActions, secondaryActions, trailingActions, false);
	}

	/** Measure primary controls and reserve one More Actions trigger for everything that does not fit. */
	private layout(width: number): void {
		const availableWidth = Math.max(0, width);
		this.element.classList.add('ash-toolbar-responsive');
		const all = [...this.primaryActions, this.moreActions, ...this.trailingActions];
		const activeElement = this.element.ownerDocument.activeElement;
		const focusedAction = this.renderedActions.find((_, index) => this.actionBar.getItemElement(index)?.contains(activeElement));
		if (all.some(action => !this.actionWidths.has(action))) {
			// Measure custom action views and the menu trigger before choosing which actions fit.
			this.renderActions(all);
			// A pointer gesture can defer mounting the measurement items until click.
			if (this.actionBar.hasPendingActions) return;
		}
		const styles = this.element.ownerDocument.defaultView!.getComputedStyle(this.element);
		const gap = Number.parseFloat(styles.columnGap) || 0;
		// A restored custom view can have a new label width; measure it once more before settling.
		for (let pass = 0; pass < 2; pass++) {
			for (let index = 0; index < this.renderedActions.length; index++) {
				this.actionWidths.set(this.renderedActions[index]!, this.actionBar.getWidth(index));
			}
			const { primary, overflow } = fitActions(this.primaryActions, this.moreActions, {
				overflowsLast: this.options.responsiveBehavior?.overflowsLast,
				availableWidth,
				gap,
				getWidth: action => this.actionWidths.get(action) ?? 0,
				hasMenuActions: this.menuActions.length > 0,
				trailingActions: this.trailingActions,
			});
			if (pass === 1 && this.options.responsiveBehavior?.stableActionWidths) {
				const index = (action: IAction) => this.primaryActions.indexOf(action);
				this.fitted = { primary: primary.map(index), overflow: overflow.map(index) };
			}
			this.showFitted(primary, overflow, false);
		}
		if (focusedAction && !this.renderedActions.includes(focusedAction)) {
			// A shrinking toolbar must keep its focused operation reachable from the keyboard.
			if (this.renderedActions.includes(this.moreActions)) this.actionBar.setTabStop(this.moreActions.id);
			this.actionBar.focus();
		}
	}

	focus(index?: number): void {
		this.actionBar.focus(index);
	}

	/** Refreshes retained action slots when their ordering and presence are unchanged. */
	protected updateActions(
		primaryActions: readonly IAction[],
		secondaryActions: readonly IAction[] = [],
		trailingActions: readonly IAction[] = [],
	): void {
		this.replaceActions(primaryActions, secondaryActions, trailingActions, true);
	}

	private replaceActions(primaryActions: readonly IAction[], secondaryActions: readonly IAction[], trailingActions: readonly IAction[], update: boolean): void {
		const primary = cleanSeparators(primaryActions);
		const menu = cleanSeparators(secondaryActions);
		const trailing = cleanSeparators(trailingActions);
		const same = (a: readonly IAction[], b: readonly IAction[]) => a.length === b.length
			&& a.every((item, i) => item.id === b[i].id && item.label === b[i].label);
		if (this.fitted && (!same(primary, this.primaryActions) || !same(trailing, this.trailingActions)
			|| !!menu.length !== !!this.menuActions.length)) this.fitted = undefined;
		this.primaryActions = primary;
		this.menuActions = this.secondaryActions = menu;
		this.trailingActions = trailing;
		this.actionWidths.clear();
		if (this.fitted) {
			const action = (index: number) => primary[index];
			this.showFitted(this.fitted.primary.map(action), this.fitted.overflow.map(action), update);
			return;
		}
		this.renderActions(this.withMoreActions(primary), update);
		this.relayout();
	}

	private showFitted(primary: readonly IAction[], overflow: readonly IAction[], update: boolean): void {
		const getOverflowAction = this.options.responsiveBehavior?.getOverflowAction;
		const menu = getOverflowAction
			? overflow.map(action => action instanceof Separator ? action : getOverflowAction(action))
			: overflow;
		this.secondaryActions = Separator.join(menu, this.menuActions);
		this.renderActions(this.withMoreActions(primary), update);
	}

	private renderActions(actions: readonly IAction[], update = false): void {
		this.renderedActions = actions;
		if (update) this.actionBar.updateActions(actions);
		else this.actionBar.setActions(actions);
	}

	private withMoreActions(primary: readonly IAction[]): readonly IAction[] {
		if (this.secondaryActions.length === 0) return [...primary, ...this.trailingActions];
		const beforeActionId = this.moreActionsPlacement?.beforeActionId;
		const index = beforeActionId === undefined
			? -1
			: primary.findIndex((action) => action.id === beforeActionId);
		if (index < 0) return [...primary, this.moreActions, ...this.trailingActions];
		return [
			...primary.slice(0, index),
			this.moreActions,
			...primary.slice(index),
			...this.trailingActions,
		];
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

/** Remove actions from the end of each priority group, retaining display order in both surfaces. */
function fitActions(
	primaryActions: readonly IAction[],
	moreAction: IAction,
	{ availableWidth, gap, getWidth, overflowsLast, hasMenuActions = false, trailingActions = [] }: {
		readonly availableWidth: number;
		readonly gap: number;
		readonly getWidth: (action: IAction) => number;
		readonly overflowsLast?: (action: IAction) => boolean;
		readonly hasMenuActions?: boolean;
		readonly trailingActions?: readonly IAction[];
	},
): { primary: readonly IAction[]; overflow: readonly IAction[]; } {
	const fits = (actions: readonly IAction[]): boolean => {
		const itemWidths = actions.reduce((total, action) => total + getWidth(action), 0);
		return itemWidths + Math.max(0, actions.length - 1) * gap <= availableWidth;
	};
	const all = hasMenuActions ? [...primaryActions, moreAction, ...trailingActions] : [...primaryActions, ...trailingActions];
	if (fits(all)) {
		return { primary: primaryActions, overflow: [] };
	}
	const normal: number[] = [];
	const last: number[] = [];
	primaryActions.forEach((action, index) => {
		if (!(action instanceof Separator)) {
			(overflowsLast?.(action) ? last : normal).push(index);
		}
	});
	const hidden = new Set<number>();
	let primary = primaryActions;
	while (!fits([...primary, moreAction, ...trailingActions])) {
		const index = normal.pop() ?? last.pop();
		if (index === undefined) break;
		hidden.add(index);
		primary = cleanSeparators(primaryActions.filter((_, i) => !hidden.has(i)));
	}
	const overflow = cleanSeparators(primaryActions.filter((action, index) => action instanceof Separator || hidden.has(index)));
	return { primary, overflow };
}

function cleanSeparators(actions: readonly IAction[]): IAction[] {
	const result: IAction[] = [];
	for (const action of actions) {
		if (
			action instanceof Separator &&
			(result.length === 0 || result[result.length - 1] instanceof Separator)
		) {
			continue;
		}
		result.push(action);
	}
	if (result[result.length - 1] instanceof Separator) result.pop();
	return result;
}
