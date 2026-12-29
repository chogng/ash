import { defaultButtonStyles } from '../../../platform/theme/browser/defaultStyles.js';
import './compositebar/compositebar.css';
import { IActivityService, NumberBadge } from '../../services/activity/common/activity.js';
import type { IContextMenuDelegate, IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import type { ActionViewItem } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { ActionBar, type ActionBarDropPosition, type ActionBarOrientation } from '../../../base/browser/ui/actionbar/actionbar.js';
import { getTabOverflow, type TabOverflowSizes } from '../../../base/browser/ui/actionbar/overflow.js';
import { Separator, type IAction } from '../../../base/common/actions.js';
import { arraysEqual } from '../../../base/common/arrays.js';
import { onUnexpectedError } from '../../../base/common/errors.js';
import type { IComposite } from '../../common/composite.js';
import { Disposable, DisposableMap, type IDisposable, toDisposable } from '../../../base/common/lifecycle.js';

import { localize, type ILocalizationService } from '../../services/localization/common/localizationService.js';
import { onDidChangeLanguage, localize as resolveNls } from '../../../nls.js';
import { ViewContainerLocation, type IViewContainerDescriptor } from '../../common/views.js';
import type { IViewDescriptorService } from '../../common/views.js';
import { CompositeBarAction, CompositeActionViewItem, CompositeOverflowActivityAction, CompositeOverflowActivityActionViewItem, type IActivityHoverOptions } from './compositeBarActions.js';
import { getWindow, h } from '../../../base/browser/dom.js';
import { observeResize } from '../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../base/browser/scheduler.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../platform/storage/common/storage.js';

/** Construction inputs for a location-specific Composite selector. */
export interface ICompositeBarOptions {
	readonly openComposite: (id: string, preserveFocus?: boolean) => Promise<IComposite | null>;
	readonly activityHoverOptions: IActivityHoverOptions;
	readonly viewDescriptorService: IViewDescriptorService;
	readonly localizationService?: ILocalizationService;
	readonly location: ViewContainerLocation;
	readonly ariaLabel: string;
	/** Width reserved by the host for the overflow action, in pixels. */
	readonly overflowActionSize: number;
	readonly presentation?: CompositeBarPresentation;
	readonly orientation?: ActionBarOrientation;
	readonly preventLoopNavigation?: boolean;
	/** Host-owned menu surface used to reveal label tabs that do not fit. */
	readonly contextMenuProvider?: IContextMenuProvider;
	readonly storageService?: IStorageService;
}

/** Visual density selected by the Part hosting a CompositeBar. */
export type CompositeBarPresentation = 'icon' | 'label';

const HIDDEN_VIEW_CONTAINERS_KEY = 'workbench.activityBar.hiddenViewContainers';
const DISABLED_BADGES_KEY = 'workbench.activityBar.disabledBadges';

/**
 * Maps registered workbench Composites onto an ActionBar tablist.
 *
 * Its containing Part owns construction, activation, visibility, and
 * persisted state for the selected Composite.
 */
export class CompositeBar extends Disposable {
	readonly domNode: HTMLElement;
	private readonly viewDescriptorService: IViewDescriptorService;
	private readonly localizationService: ILocalizationService | undefined;
	private readonly location: ViewContainerLocation;
	private orientation: ActionBarOrientation;
	private readonly actionBar: ActionBar;
	private readonly activityHoverOptions: IActivityHoverOptions;
	private readonly contextMenuProvider: IContextMenuProvider | undefined;
	private readonly storageService: IStorageService | undefined;
	private readonly overflowEnabled: boolean;
	private readonly overflowActionSize: number;
	private readonly openComposite: ICompositeBarOptions['openComposite'];
	private containers: readonly IViewContainerDescriptor[] = [];
	private readonly containerListeners = this._register(new DisposableMap<string, IDisposable>());
	private readonly compositeActions = this._register(new DisposableMap<string, CompositeBarAction>());
	private readonly overflowAction: CompositeOverflowActivityAction;
	private displayedContainers: readonly IViewContainerDescriptor[] = [];
	private hiddenContainerIds = new Set<string>();
	private disabledBadgeIds = new Set<string>();
	private badgesEnabled = true;
	private readonly tabWidths = new Map<string, number>();
	private actionBarInsetWidth = 0;
	private actionBarItemGap = 0;
	private renderedContainerIds: readonly string[] = [];
	private overflowingContainerIds: readonly string[] = [];
	private draggedCompositeId: string | undefined;
	private restoringOrder = false;
	private _activeCompositeId: string | undefined;

	constructor(
		container: HTMLElement,
		options: ICompositeBarOptions,
		@IActivityService private readonly activityService: IActivityService,
	) {
		super();
		this.openComposite = options.openComposite;
		this.overflowActionSize = options.overflowActionSize;
		const presentation = options.presentation ?? 'icon';
		this.activityHoverOptions = options.activityHoverOptions;
		this.viewDescriptorService = options.viewDescriptorService;
		this.localizationService = options.localizationService;
		this.location = options.location;
		this.overflowAction = this._register(new CompositeOverflowActivityAction(this.location, this.localizationService));
		this.orientation = options.orientation ?? 'horizontal';
		this.contextMenuProvider = options.contextMenuProvider;
		this.storageService = this.orientation === 'vertical' ? options.storageService : undefined;
		this.hiddenContainerIds = this.readHiddenContainerIds();
		this.disabledBadgeIds = this.readDisabledBadgeIds();
		this.restoreContainerOrder();
		this.overflowEnabled = (presentation === 'label' || this.orientation === 'vertical') && this.contextMenuProvider !== undefined;
		this.domNode = h(container.ownerDocument, 'section');
		this.domNode.className = `ash-composite-bar ash-composite-bar-${presentation}`;
		this.domNode.classList.toggle('ash-composite-bar-vertical', options.orientation === 'vertical');
		this.domNode.classList.toggle('ash-composite-bar-horizontal', options.orientation !== 'vertical');
		this.domNode.setAttribute('aria-label', options.ariaLabel);
		this.domNode.dataset.viewContainerLocation = options.location;
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this.actionBar = this._register(new ActionBar(this.domNode, {
			actionViewItemOptions: { buttonStyles: defaultButtonStyles },
			ariaLabel: options.ariaLabel,
			ariaRole: 'tablist',
			triggerKeys: { keyDown: true },
			orientation: options.orientation,
			preventLoopNavigation: options.preventLoopNavigation,
			actionViewItemProvider: (action): ActionViewItem => {
				if (action instanceof CompositeBarAction) {
					return new CompositeActionViewItem(action, { hoverOptions: this.activityHoverOptions });
				}
				if (action instanceof CompositeOverflowActivityAction) {
					return new CompositeOverflowActivityActionViewItem(action, this.contextMenuProvider!, this.activityHoverOptions, () => this.getOverflowingComposites());
				}
				throw new TypeError(`Unsupported CompositeBar action: ${action.id}`);
			},
			dragAndDrop: {
				canDrop: () => this.draggedCompositeId !== undefined,
				onDragStart: (action, event) => {
					if (action instanceof CompositeBarAction) this.onDragStart(action.id, event);
				},
				onDrop: (action, position) => this.onDrop(action instanceof CompositeBarAction ? action.id : undefined, position),
				onDragEnd: () => {
					this.draggedCompositeId = undefined;
				},
			},
		}));
		this._register(this.viewDescriptorService.onDidChangeViewContainers(() => {
			this.render();
		}));
		this._register(this.viewDescriptorService.onDidChangeViewContainerOrder((location) => {
			if (location !== this.location) return;
			if (!this.restoringOrder) {
				this.storageService?.store(this.containerOrderKey, JSON.stringify(this.viewDescriptorService.getViewContainers(this.location).map(container => container.id)), StorageScope.PROFILE, StorageTarget.USER);
			}
			this.render();
		}));
		if (this.storageService) this._register(this.storageService.onDidChangeValue(event => {
			if (event.key === DISABLED_BADGES_KEY && event.scope === StorageScope.PROFILE && event.external) {
				this.disabledBadgeIds = this.readDisabledBadgeIds();
				this.render();
				return;
			}
			if (event.key === this.containerOrderKey && event.scope === StorageScope.PROFILE && event.external) {
				this.restoreContainerOrder();
				return;
			}
			if (event.key !== HIDDEN_VIEW_CONTAINERS_KEY || event.scope !== StorageScope.PROFILE || !event.external) return;
			this.hiddenContainerIds = this.readHiddenContainerIds();
			this.render();
		}));
		if (this.overflowEnabled) {
			// Rendering overflow tabs can change this flex item's width. Defer that
			// mutation so it cannot invalidate the current ResizeObserver delivery.
			const layout = this._register(new AnimationFrameScheduler(getWindow(this.domNode), () => this.layout()));
			this._register(observeResize(this.domNode, () => layout.schedule()));
		}
		this._register(activityService.onDidChangeActivity(container => {
			if (typeof container !== 'string' && container.location !== this.location) return;
			// Vertical badges overlay fixed-height icons. A dirty-state change does
			// not affect how many fit, so keep the current overflow partition.
			if (this.orientation === 'vertical') {
				const id = typeof container === 'string' ? container : container.id;
				this.compositeActions.get(id)?.setBadge(this.getBadge(id));
			} else {
				this.render();
			}
		}));
		this._register(onDidChangeLanguage(() => this.render()));
		this.render();
	}

	get activeCompositeId(): string | undefined {
		return this._activeCompositeId;
	}

	focusLast(): void {
		this.actionBar.focusLast();
	}

	setAriaLabel(label: string): void {
		this.domNode.setAttribute('aria-label', label);
		this.actionBar.domNode.setAttribute('aria-label', label);
	}

	private getBadge(containerId: string): { readonly count: number; readonly description: string; } | undefined {
		const activities = this.activityService.getViewContainerActivities(containerId);
		const count = activities.reduce((total, activity) =>
			total + (activity.badge instanceof NumberBadge ? activity.badge.number : 0), 0);
		return count > 0 ? {
			count,
			description: [...new Set(activities.map(activity => activity.badge.getDescription()))].join(', '),
		} : undefined;
	}

	areBadgesEnabled(compositeId: string): boolean {
		return !this.disabledBadgeIds.has(compositeId);
	}

	// The host's global preference suppresses rendering without overwriting individual choices.
	setBadgesEnabled(enabled: boolean): void {
		if (this.badgesEnabled === enabled) return;
		this.badgesEnabled = enabled;
		this.render();
	}

	toggleBadgeEnablement(compositeId: string): void {
		if (this.areBadgesEnabled(compositeId)) {
			this.disabledBadgeIds.add(compositeId);
		} else {
			this.disabledBadgeIds.delete(compositeId);
		}
		this.storageService?.store(DISABLED_BADGES_KEY, JSON.stringify([...this.disabledBadgeIds]), StorageScope.PROFILE, StorageTarget.USER);
		this.render();
	}

	setActiveComposite(compositeId: string | undefined): void {
		const available = this.viewDescriptorService
			.getViewContainers(this.location)
			.some((container) => container.id === compositeId);
		if (compositeId !== undefined && !available) {
			throw new Error(`Composite Bar item is not available: ${compositeId}`);
		}
		if (this._activeCompositeId === compositeId) return;
		const previousId = this._activeCompositeId;
		this._activeCompositeId = compositeId;
		if (previousId) this.compositeActions.get(previousId)?.setChecked(false);
		if (compositeId) this.compositeActions.get(compositeId)?.setChecked(true);
		// Unpinned active views change the item set. Ordinary selection only changes
		// two retained actions; measuring the whole bar here would force style/layout.
		if ((previousId && this.hiddenContainerIds.has(previousId)) || (compositeId && this.hiddenContainerIds.has(compositeId))) {
			this.render();
		} else {
			if (this.overflowingContainerIds.length > 0) this.layout();
			if (compositeId && this.renderedContainerIds.includes(compositeId)) this.actionBar.setTabStop(compositeId);
		}
	}

	public setDensity(density: 'default' | 'compact'): void {
		this.assertNotDisposed();
		const compact = density === 'compact';
		if (this.domNode.classList.contains('compact') === compact) { return; }
		this.domNode.classList.toggle('compact', compact);
		this.render();
	}

	setOrientation(orientation: ActionBarOrientation): void {
		if (this.orientation === orientation) return;
		this.orientation = orientation;
		this.domNode.classList.toggle('ash-composite-bar-vertical', orientation === 'vertical');
		this.domNode.classList.toggle('ash-composite-bar-horizontal', orientation === 'horizontal');
		this.actionBar.setOrientation(orientation);
		this.render();
	}

	showContextMenu(event: MouseEvent | KeyboardEvent, additionalActions: readonly IAction[] = [], itemOptions?: {
		readonly transformContextMenuActionsForComposite: (actions: readonly IAction[], compositeId: string) => readonly IAction[];
		readonly getKeyBinding?: IContextMenuDelegate['getKeyBinding'];
	}): void {
		if (!this.contextMenuProvider) return;
		event.preventDefault();
		event.stopPropagation();
		const target = event.target && 'closest' in event.target ? (event.target as Element).closest<HTMLElement>('.ash-composite-bar-destination') : null;
		const containerId = target && this.domNode.contains(target) ? target.dataset.actionId : undefined;
		const anchor = event.type === 'contextmenu'
			? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, targetWindow: this.domNode.ownerDocument.defaultView ?? undefined }
			: target ?? (event.target as HTMLElement | null) ?? this.domNode;
		this.contextMenuProvider.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => Separator.join([...this.createContextMenuActions(containerId, itemOptions?.transformContextMenuActionsForComposite)], [...additionalActions]),
			getKeyBinding: itemOptions?.getKeyBinding,
			getCheckedActionsRepresentation: () => 'checkbox',
			focusRestore: target ?? undefined,
		});
	}

	/** Reconcile the switcher with the space allocated by its host. */
	layout(): void {
		if (!this.overflowEnabled || !this.displayedContainers.length) return;
		const sizes = this.computeSizes();
		if (sizes) this.updateCompositeSwitcher(sizes);
	}

	private updateCompositeSwitcher(sizes: TabOverflowSizes<IViewContainerDescriptor>): void {
		const { visible, hidden } = getTabOverflow(this.displayedContainers, {
			...sizes,
			active: this.displayedContainers.find(container => container.id === this._activeCompositeId),
		});
		const overflowChanged = this.setOverflowingContainerIds(hidden.map(container => container.id));
		if (!overflowChanged && arraysEqual(this.renderedContainerIds, visible.map(container => container.id))) return;
		this.renderTabs(visible);
	}

	private scope: readonly string[] | undefined;

	/** Limit the selector to the containers offered by the current host. */
	setContainerScope(ids: readonly string[] | undefined): void {
		if (this.scope === ids) return;
		this.scope = ids;
		this.render();
	}

	private render(): void {
		const registered = this.viewDescriptorService.getViewContainers(this.location);
		const scope = this.scope;
		const availableContainers = scope ? registered.filter(container => scope.includes(container.id)) : registered;
		const availableIds = new Set(availableContainers.map(container => container.id));
		for (const id of this.compositeActions.keys()) {
			if (!availableIds.has(id)) this.compositeActions.deleteAndDispose(id);
		}
		const conditionalContainers = availableContainers.filter(container => container.hideIfEmpty);
		for (const id of this.containerListeners.keys()) {
			if (!conditionalContainers.some(container => container.id === id)) this.containerListeners.deleteAndDispose(id);
		}
		for (const container of conditionalContainers) {
			if (!this.containerListeners.has(container.id)) {
				const model = this.viewDescriptorService.getViewContainerModel(container.id);
				this.containerListeners.set(container.id, model.onDidChangeActiveViewDescriptors(() => this.render()));
			}
		}
		this.containers = availableContainers.filter(container => !container.hideIfEmpty || this.viewDescriptorService.getViewContainerModel(container.id).activeViewDescriptors.length > 0);
		this.displayedContainers = this.containers.filter(container => !this.hiddenContainerIds.has(container.id) || container.id === this._activeCompositeId);
		if (
			this._activeCompositeId !== undefined &&
			!availableContainers.some((container) => container.id === this._activeCompositeId)
		) {
			this._activeCompositeId = undefined;
		}
		this.tabWidths.clear();
		this.setOverflowingContainerIds([]);
		this.renderTabs(this.displayedContainers);
		this.layout();
	}

	private onDragStart(compositeId: string, event: DragEvent): void {
		this.draggedCompositeId = compositeId;
		event.dataTransfer?.setData('text/plain', compositeId);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}

	private onDrop(targetCompositeId: string | undefined, position: ActionBarDropPosition): void {
		const sourceCompositeId = this.draggedCompositeId;
		this.draggedCompositeId = undefined;
		if (sourceCompositeId === undefined) return;
		this.viewDescriptorService.moveViewContainer(this.location, sourceCompositeId, targetCompositeId, position);
	}

	private renderTabs(containers: readonly IViewContainerDescriptor[]): void {
		this.renderedContainerIds = containers.map((container) => container.id);
		const showOverflow = this.overflowEnabled && this.overflowingContainerIds.length > 0;
		this.actionBar.setActions([
			...containers.map((container) => {
				const label = localize(this.localizationService, container.localizationKey, container.title);
				const options = {
					id: container.id,
					label,
					tooltip: label,
					icon: container.icon,
					tabId: compositeTabId(this.location, container.id),
					panelId: compositePanelId(this.location, container.id),
					checked: container.id === this._activeCompositeId,
					badge: this.getBadge(container.id),
					badgeEnabled: this.badgesEnabled && this.areBadgesEnabled(container.id),
					onActivate: (compositeId: string) => { void this.openComposite(compositeId).catch(onUnexpectedError); },
				};
				const retained = this.compositeActions.get(container.id);
				const previous = retained?.options;
				if (retained && previous && previous.label === options.label && previous.tooltip === options.tooltip
					&& previous.icon === options.icon && previous.tabId === options.tabId && previous.panelId === options.panelId
					&& previous.badgeEnabled === options.badgeEnabled && previous.badge?.count === options.badge?.count
					&& previous.badge?.description === options.badge?.description) {
					retained.setChecked(options.checked);
					return retained;
				}
				const action = new CompositeBarAction(options);
				this.compositeActions.set(container.id, action);
				return action;
			}),
			...(showOverflow ? [this.overflowAction] : []),
		]);
		if (this.renderedContainerIds.includes(this._activeCompositeId ?? '')) {
			this.actionBar.setTabStop(this._activeCompositeId!);
		}
	}

	private computeSizes(): TabOverflowSizes<IViewContainerDescriptor> | undefined {
		const actionBar = this.actionBar.domNode;
		if (this.orientation === 'vertical') {
			const available = this.domNode.clientHeight;
			if (available <= 0) return undefined;
			// Activity icons and the overflow button occupy equally sized slots, including in compact mode.
			const height = actionBar.firstElementChild?.getBoundingClientRect().height;
			if (!height) return undefined;
			const gap = Number.parseFloat(getWindow(actionBar).getComputedStyle(actionBar).rowGap) || 0;
			return { available, gap, sizeOf: () => height, overflowSize: height };
		}

		const available = this.domNode.clientWidth;
		if (available <= 0) return undefined;
		// Keep widths for items removed from the bar, so a wider layout can restore them.
		const tabs = [...actionBar.querySelectorAll<HTMLElement>(':scope > .ash-composite-bar-destination')];
		const tabBounds: DOMRect[] = [];
		let totalTabWidth = 0;
		for (const tab of tabs) {
			const id = tab.dataset.actionId;
			const bounds = tab.getBoundingClientRect();
			const width = bounds.width;
			if (!id || width <= 0) return undefined;
			this.tabWidths.set(id, width);
			tabBounds.push(bounds);
			totalTabWidth += width;
		}
		const firstTabBounds = tabBounds[0];
		const lastTabBounds = tabBounds.at(-1);
		if (firstTabBounds && lastTabBounds) {
			const actionBarBounds = actionBar.getBoundingClientRect();
			this.actionBarInsetWidth = Math.max(0, firstTabBounds.left - actionBarBounds.left) * 2;
			if (tabBounds.length > 1) {
				const itemSpan = lastTabBounds.right - firstTabBounds.left;
				this.actionBarItemGap = Math.max(0, (itemSpan - totalTabWidth) / (tabBounds.length - 1));
			}
		}
		if (!this.displayedContainers.every(container => this.tabWidths.has(container.id))) return undefined;
		return {
			available: available - this.actionBarInsetWidth,
			gap: this.actionBarItemGap,
			sizeOf: container => this.tabWidths.get(container.id)!,
			overflowSize: this.overflowActionSize,
		};
	}

	private getOverflowingComposites(): readonly CompositeBarAction[] {
		return this.overflowingContainerIds.map(id => this.compositeActions.get(id)!);
	}

	private createContextMenuActions(containerId: string | undefined, transform?: (actions: readonly IAction[], compositeId: string) => readonly IAction[]): readonly IAction[] {
		const pinnedCount = this.containers.filter(container => !this.hiddenContainerIds.has(container.id)).length;
		const selected = this.containers.find(container => container.id === containerId);
		const toggleActions = this.containers.map(container => {
			const isPinned = !this.hiddenContainerIds.has(container.id);
			const label = localize(this.localizationService, container.localizationKey, container.title);
			return {
				id: `ash.activityBar.togglePinned.${encodeURIComponent(container.id)}`,
				label,
				tooltip: label,
				enabled: !isPinned || pinnedCount > 1,
				checked: isPinned,
				run: () => this.setPinned(container.id, !isPinned),
			};
		});
		if (!selected) return toggleActions;
		const isPinned = !this.hiddenContainerIds.has(selected.id);
		const name = localize(this.localizationService, selected.localizationKey, selected.title);
		const label = isPinned
			? this.localizationService?.translate('ash', 'workbench.hideActivityBarView', "Hide '{0}'", { '0': name }) ?? resolveNls('workbench.hideActivityBarView', "Hide '{0}'", name)
			: this.localizationService?.translate('ash', 'workbench.keepActivityBarView', "Keep '{0}'", { '0': name }) ?? resolveNls('workbench.keepActivityBarView', "Keep '{0}'", name);
		const badgeLabel = this.areBadgesEnabled(selected.id)
			? localize(this.localizationService, { bundle: 'ash', key: 'workbench.hideActivityBarBadge' }, 'Hide Badge')
			: localize(this.localizationService, { bundle: 'ash', key: 'workbench.showActivityBarBadge' }, 'Show Badge');
		const selectedActions: IAction[] = [{
			id: `ash.activityBar.toggleSelected.${encodeURIComponent(selected.id)}`,
			label,
			tooltip: label,
			enabled: !isPinned || pinnedCount > 1,
			run: () => this.setPinned(selected.id, !isPinned),
		}, {
			id: `ash.activityBar.toggleBadge.${encodeURIComponent(selected.id)}`,
			label: badgeLabel,
			tooltip: badgeLabel,
			enabled: true,
			run: () => this.toggleBadgeEnablement(selected.id),
		}];
		return Separator.join([...(transform?.(selectedActions, selected.id) ?? selectedActions)], toggleActions);
	}

	private readDisabledBadgeIds(): Set<string> {
		const stored = this.storageService?.get(DISABLED_BADGES_KEY, StorageScope.PROFILE);
		if (stored === undefined) {
			return new Set();
		}
		const ids: unknown = JSON.parse(stored);
		if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string') || new Set(ids).size !== ids.length) {
			throw new TypeError(localize(this.localizationService, { bundle: 'ash', key: 'workbench.activityBar.invalidBadgeVisibility' }, 'Saved badge visibility is invalid.'));
		}
		return new Set(ids);
	}

	private async setPinned(containerId: string, pinned: boolean): Promise<void> {
		if (pinned) this.hiddenContainerIds.delete(containerId);
		else this.hiddenContainerIds.add(containerId);
		this.storageService?.store(HIDDEN_VIEW_CONTAINERS_KEY, JSON.stringify([...this.hiddenContainerIds]), StorageScope.PROFILE, StorageTarget.USER);
		this.render();
		if (pinned || containerId !== this._activeCompositeId) {
			return;
		}
		const defaultId = this.viewDescriptorService.getDefaultViewContainer(this.location)?.id;
		const pinnedContainers = this.containers.filter(container => !this.hiddenContainerIds.has(container.id));
		const next = pinnedContainers.find(container => container.id === defaultId) ?? pinnedContainers[0];
		if (next) {
			// The host updates activation and its saved selection when opening succeeds.
			await this.openComposite(next.id, next.id === defaultId);
		}
	}

	private readHiddenContainerIds(): Set<string> {
		const stored = this.storageService?.get(HIDDEN_VIEW_CONTAINERS_KEY, StorageScope.PROFILE);
		if (!stored) return new Set();
		try {
			const ids: unknown = JSON.parse(stored);
			return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
		} catch {
			return new Set();
		}
	}

	private get containerOrderKey(): string { return `workbench.activityBar.viewContainerOrder.${this.location}`; }

	private restoreContainerOrder(): void {
		const raw = this.storageService?.get(this.containerOrderKey, StorageScope.PROFILE);
		if (raw === undefined) return;
		const ids: unknown = JSON.parse(raw);
		if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string') || new Set(ids).size !== ids.length) {
			throw new TypeError(localize(this.localizationService, { bundle: 'ash', key: 'workbench.activityBar.invalidOrder' }, 'Saved view container order is invalid.'));
		}
		this.restoringOrder = true;
		try {
			this.viewDescriptorService.setViewContainerOrder(this.location, ids);
		} finally {
			this.restoringOrder = false;
		}
	}

	private setOverflowingContainerIds(ids: readonly string[]): boolean {
		if (arraysEqual(this.overflowingContainerIds, ids)) return false;
		this.actionBar.hideDropdown();
		this.overflowingContainerIds = ids;
		return true;
	}
}

export function compositeTabId(
	location: ViewContainerLocation,
	compositeId: string,
): string {
	return `ash-${location}-composite-tab-${encodeURIComponent(compositeId)}`;
}

export function compositePanelId(location: ViewContainerLocation, compositeId: string): string {
	return `ash-${location}-composite-panel-${encodeURIComponent(compositeId)}`;
}
