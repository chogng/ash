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
	readonly getAvailableWidth?: () => number;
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
			this._register(observeResize([
				options.responsiveBehavior.observedElement ?? container,
				this.element,
			], () => this.layoutScheduler?.schedule()));
		}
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
		if (this.isDisposed || this.dropdownVisible || !this.options.responsiveBehavior?.enabled) return;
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
		const primary = cleanSeparators(primaryActions);
		this.primaryActions = primary;
		this.menuActions = this.secondaryActions = cleanSeparators(secondaryActions);
		this.trailingActions = cleanSeparators(trailingActions);
		this.actionWidths.clear();
		this.renderActions(this.withMoreActions(primary));
		this.relayout();
	}

	/** Fits primary actions to a host-supplied width, moving the trailing suffix into More Actions. */
	private layout(width: number): void {
		const availableWidth = Math.max(0, width);
		this.element.classList.add('ash-toolbar-responsive');
		const all = [...this.primaryActions, this.moreActions, ...this.trailingActions];
		const activeElement = this.element.ownerDocument.activeElement;
		const focusedAction = this.renderedActions.find((_, index) => this.actionBar.getItemElement(index)?.contains(activeElement));
		if (all.some(action => !this.actionWidths.has(action))) {
			// Measure real custom action views and the menu trigger before choosing a prefix.
			this.renderActions(all);
		}
		const styles = this.element.ownerDocument.defaultView!.getComputedStyle(this.element);
		const gap = Number.parseFloat(styles.columnGap) || 0;
		// A restored custom view can have a new label width; measure it once more before settling.
		for (let pass = 0; pass < 2; pass++) {
			for (let index = 0; index < this.renderedActions.length; index++) {
				this.actionWidths.set(this.renderedActions[index]!, this.actionBar.getWidth(index));
			}
			const count = getFittingActionCount(this.primaryActions, this.moreActions, {
				availableWidth,
				gap,
				getWidth: action => this.actionWidths.get(action) ?? 0,
				hasMenuActions: this.menuActions.length > 0,
				trailingActions: this.trailingActions,
			});
			const overflow = cleanSeparators(this.primaryActions.slice(count));
			this.secondaryActions = cleanSeparators([
				...overflow,
				...(overflow.length && this.menuActions.length ? [new Separator()] : []),
				...this.menuActions,
			]);
			this.renderActions(this.withMoreActions(cleanSeparators(this.primaryActions.slice(0, count))));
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
		const primary = cleanSeparators(primaryActions);
		this.primaryActions = primary;
		this.menuActions = this.secondaryActions = cleanSeparators(secondaryActions);
		this.trailingActions = cleanSeparators(trailingActions);
		this.actionWidths.clear();
		this.renderActions(this.withMoreActions(primary), true);
		this.relayout();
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

/** Fits a prefix of actions, reserving space for More when any action goes in the menu. */
function getFittingActionCount(
	primaryActions: readonly IAction[],
	moreAction: IAction,
	{ availableWidth, gap, getWidth, hasMenuActions = false, trailingActions = [] }: {
		readonly availableWidth: number;
		readonly gap: number;
		readonly getWidth: (action: IAction) => number;
		readonly hasMenuActions?: boolean;
		readonly trailingActions?: readonly IAction[];
	},
): number {
	const fits = (actions: readonly IAction[]): boolean => {
		const itemWidths = actions.reduce((total, action) => total + getWidth(action), 0);
		return itemWidths + Math.max(0, actions.length - 1) * gap <= availableWidth;
	};
	let count = primaryActions.length;
	if (!hasMenuActions && fits([...primaryActions, ...trailingActions])) return count;
	while (count > 0) {
		const primary = cleanSeparators(primaryActions.slice(0, count));
		if (fits([...primary, moreAction, ...trailingActions])) break;
		count--;
	}
	return count;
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
