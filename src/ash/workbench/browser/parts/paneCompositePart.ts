import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IActivityService } from '../../services/activity/common/activity.js';
import { Separator } from '../../../base/common/actions.js';
import { SeparatorActionViewItem } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import type { PaneCompositeOptions } from '../panecomposite.js';
import type { PaneComposite } from '../panecomposite.js';
import { HoverPosition } from '../../../base/browser/ui/hover/hoverWidget.js';
import type { IActivityHoverOptions } from './compositeBarActions.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import './media/paneCompositePart.css';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import type { IDimension } from '../../../base/browser/dom.js';
import { localize, type ILocalizationService, type LocalizationKey } from '../../services/localization/common/localizationService.js';
import { MenuWorkbenchToolBar } from '../../../platform/actions/browser/toolbar.js';
import type { MenuId } from '../../../platform/actions/common/actions.js';
import type { IContextKey } from '../../../platform/contextkey/common/contextkey.js';
import type { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { ActiveAuxiliaryContext, ActivePanelContext, ActiveViewletContext } from '../../common/contextkeys.js';
import { ViewContainerLocation } from '../../common/views.js';
import type { IViewDescriptorService } from '../../common/views.js';
import { CompositePart } from './compositePart.js';
import { CompositeBar, type CompositeBarPresentation, type ICompositeBarOptions } from './compositeBar.js';
import type { PartTitleProjection } from './views/viewPane.js';
import { ViewTitleBadgeWidget } from './views/viewTitleBadge.js';
import { h } from '../../../base/browser/dom.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';

/** Menu-backed actions rendered at the right edge of a Pane Composite title. */
export interface PaneCompositeTitleActions {
	readonly contextMenuProvider: IContextMenuProvider;
	readonly menuId: MenuId;
	readonly primaryGroup?: string;
}

/** Construction inputs shared by Sidebars, Auxiliary Bar, and Panel. */
export interface PaneCompositePartOptions {
	readonly openComposite: ICompositeBarOptions['openComposite'];
	readonly activityHoverOptions?: IActivityHoverOptions;
	readonly viewDescriptorService: IViewDescriptorService;
	readonly contextKeyService?: IContextKeyService;
	readonly localizationService?: ILocalizationService;
	readonly id: string;
	/** Embedded Parts keep their selection separate from the window's region. */
	readonly activeCompositeStorageKey?: string;
	readonly location: ViewContainerLocation;
	readonly ariaLabel: string;
	readonly ariaLabelKey?: LocalizationKey;
	readonly viewsAriaLabel: string;
	readonly viewsAriaLabelKey?: LocalizationKey;
	readonly compositeBarPresentation?: CompositeBarPresentation;
	readonly compositeBarOrientation?: 'horizontal' | 'vertical';
	readonly compositeBarPreventLoopNavigation?: boolean;
	readonly compositeBarContextMenuProvider?: IContextMenuProvider;
	readonly compositeBarVisible?: boolean;
	readonly titleActions?: PaneCompositeTitleActions;
}

/**
 * Standard Workbench host for a location's retained PaneComposites.
 *
 * It owns the title slot, CompositeBar, and Composite lifecycle. Concrete
 * Parts only supply region constraints and
 * location-specific presentation.
 */
export class PaneCompositePart extends CompositePart<PaneComposite> {
	readonly compositeBar: CompositeBar;
	private readonly viewDescriptorService: IViewDescriptorService;
	private readonly activeCompositeContext: IContextKey<string> | undefined;
	private readonly location: ViewContainerLocation;
	private readonly activeCompositeStorageKey: string;
	protected readonly titleContentDomNode: HTMLDivElement;
	protected readonly titleActionsSlotDomNode: HTMLDivElement;
	protected readonly viewTitleActionsDomNode: HTMLDivElement;
	private readonly partTitleActionsDomNode: HTMLDivElement;
	private readonly partTitleSeparator: HTMLElement | undefined;
	private compositeBarVisible = true;
	private hasCustomTitleContent = false;
	private titleLabel: { readonly label: HTMLElement; readonly badge: ViewTitleBadgeWidget; } | undefined;

	/** The host chooses presentation; the shared service only creates and activates containers. */
	public getPaneCompositeOptions(): Pick<PaneCompositeOptions, 'paneHeaders' | 'paneLayout' | 'mergeViewWithContainerWhenSingleView'> {
		const fill = this.location === ViewContainerLocation.Panel || this.location === ViewContainerLocation.AuxiliaryBar || this.location === ViewContainerLocation.Chat;
		return { paneHeaders: fill ? 'hidden' : 'visible', paneLayout: fill ? 'fill' : 'stack' };
	}
	constructor(
		container: HTMLElement,
		options: PaneCompositePartOptions,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storageService: IStorageService,
		@IActivityService private readonly activityService: IActivityService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, options.id, themeService, storageService);
		this.activeCompositeStorageKey = options.activeCompositeStorageKey ?? activeCompositeStorageKeys[options.location];
		this.viewDescriptorService = options.viewDescriptorService;
		this.activeCompositeContext = options.contextKeyService
			? activeCompositeContextKeys[options.location]?.bindTo(options.contextKeyService)
			: undefined;
		this._register(toDisposable(() => this.activeCompositeContext?.reset()));
		this.location = options.location;
		this._register(this.onDidCompositeOpen(({ composite }) => {
			const id = composite.getId();
			this.activeCompositeContext?.set(id);
			this.compositeBar.setActiveComposite(id);
			this.storeActiveComposite(id);
		}));
		this._register(this.onDidCompositeClose(() => {
			this.activeCompositeContext?.reset();
			this.compositeBar.setActiveComposite(undefined);
		}));
		const ownerDocument = container.ownerDocument;
		const ariaLabel = localize(options.localizationService, options.ariaLabelKey, options.ariaLabel);
		const viewsAriaLabel = localize(options.localizationService, options.viewsAriaLabelKey, options.viewsAriaLabel);
		this.domNode.setAttribute('aria-label', ariaLabel);
		this.titleDomNode.classList.add('ash-pane-composite-title');
		this.titleContentDomNode = h(ownerDocument, 'div');
		this.titleContentDomNode.className = 'ash-pane-composite-title-content';
		this.compositeBar = this._register(new CompositeBar(this.titleContentDomNode, {
			overflowActionSize: 22,
			openComposite: options.openComposite,
			activityHoverOptions: options.activityHoverOptions ?? { position: () => HoverPosition.ABOVE },
			viewDescriptorService: options.viewDescriptorService,
			localizationService: options.localizationService,
			location: options.location,
			ariaLabel: viewsAriaLabel,
			presentation: options.compositeBarPresentation,
			orientation: options.compositeBarOrientation,
			preventLoopNavigation: options.compositeBarPreventLoopNavigation,
			contextMenuProvider: options.compositeBarContextMenuProvider,
			storageService,
		}, activityService));
		this.titleActionsSlotDomNode = h(ownerDocument, 'div');
		this.titleActionsSlotDomNode.className = 'ash-pane-composite-title-actions';
		this.viewTitleActionsDomNode = h(ownerDocument, 'div');
		this.viewTitleActionsDomNode.className = 'ash-pane-composite-title-view-actions';
		this.partTitleActionsDomNode = h(ownerDocument, 'div');
		this.partTitleActionsDomNode.className = 'ash-pane-composite-title-part-actions';
		this.partTitleActionsDomNode.hidden = true;
		this.titleActionsSlotDomNode.append(this.viewTitleActionsDomNode, this.partTitleActionsDomNode);
		this.titleDomNode.append(this.titleContentDomNode, this.titleActionsSlotDomNode);
		const compositeActions = h(ownerDocument, 'div');
		compositeActions.className = 'ash-pane-composite-title-view-actions';
		this.titleActionsSlotDomNode.insertBefore(compositeActions, this.viewTitleActionsDomNode);
		const contextMenus = options.titleActions?.contextMenuProvider ?? options.compositeBarContextMenuProvider;
		if (contextMenus) this.createCompositeToolBar(compositeActions, contextMenus, ariaLabel, instantiationService.getOptional(ICommandService));

		if (options.titleActions) {
			const actions = this._register(instantiationService.createInstance(MenuWorkbenchToolBar,
				this.partTitleActionsDomNode,
				options.titleActions.menuId,
				{ contextMenuProvider: options.titleActions.contextMenuProvider, contextKeyService: options.contextKeyService, highlightToggledItems: true, toolbarOptions: { primaryGroup: options.titleActions.primaryGroup } },
			));
			actions.element.classList.add('ash-pane-composite-title-menu-actions');
			if (options.location === ViewContainerLocation.Panel || options.location === ViewContainerLocation.AuxiliaryBar) {
				const separator = this.partTitleSeparator = h(ownerDocument, 'div');
				this._register(new SeparatorActionViewItem(new Separator())).render(separator);
				separator.classList.add('ash-pane-composite-title-separator');
				separator.setAttribute('aria-orientation', 'vertical');
				this.partTitleActionsDomNode.prepend(separator);
			}
			const updateTitleActions = (): void => {
				this.partTitleActionsDomNode.hidden = actions.element.hidden;
				this.updateTitleVisibility();
			};
			this._register(actions.onDidChangeMenuItems(updateTitleActions));
			updateTitleActions();
		}

		this.setCompositeBarVisible(options.compositeBarVisible ?? true);
		this._register(this.viewDescriptorService.onDidChangeViewContainers(({ removed }) => {
			for (const container of removed) {
				if (container.location !== this.location) continue;
				const active = this.activeCompositeId === container.id;
				this.removeComposite(container.id);
				if (active) {
					this.activeCompositeContext?.reset();
					this.setTitleProjection(undefined);
				}
			}
		}));
	}

	public override showComposite(compositeId: string, focus = false): void {
		if (this.activeCompositeId) this.getComposite(this.activeCompositeId)?.setMergedTitleActionsHost();
		super.showComposite(compositeId, focus);
	}

	/** Text titles follow the merged view. Tab selectors keep their own activity badges. */
	protected createTitleLabel(label: HTMLSpanElement): HTMLSpanElement {
		const document = label.ownerDocument;
		const badge = this._register(new ViewTitleBadgeWidget(document, undefined, this.activityService));
		this.titleLabel = { label, badge };
		this._register(badge.onDidChange(() => badge.updateAriaLabel(label, label.textContent ?? '')));
		return h(document, 'span', { className: 'ash-pane-composite-title-label' }, label, badge.element);
	}

	protected override updateTitleArea(): void {
		super.updateTitleArea();
		const composite = this.activeCompositeId ? this.getComposite(this.activeCompositeId) : undefined;
		if (this.titleLabel) {
			const { label, badge } = this.titleLabel;
			label.textContent = composite?.getTitle() ?? '';
			badge.setViewId(composite?.mergedViewId);
			badge.updateAriaLabel(label, label.textContent);
		}
		if (this.location === ViewContainerLocation.Chat) this.setTitleProjection(composite?.partTitleProjection);
		composite?.setMergedTitleActionsHost(this.viewTitleActionsDomNode, this.compositeToolBar?.element);
		this.updateTitleVisibility();
	}

	/** Resolves the last valid workspace selection, then falls back to the Registry default. */
	getCompositeIdToRestore({ requireActiveViews = false } = {}): string | undefined {
		const available = this.viewDescriptorService.getViewContainers(this.location).filter(container =>
			(!requireActiveViews && !container.hideIfEmpty) || this.viewDescriptorService.getViewContainerModel(container.id).activeViewDescriptors.length > 0);
		const stored = this.storageService.get(
			this.activeCompositeStorageKey,
			StorageScope.WORKSPACE,
		);
		if (stored && available.some(container => container.id === stored)) {
			return stored;
		}
		const defaultId = this.viewDescriptorService.getDefaultViewContainer(this.location)?.id;
		return available.find(container => container.id === defaultId)?.id ?? available[0]?.id;
	}

	setCompositeBarVisible(visible: boolean): void {
		this.compositeBarVisible = visible;
		this.compositeBar.domNode.hidden = !visible;
		this.updateTitleVisibility();
	}

	/** Projects one View's title content and actions into the Part's fixed slots. */
	protected setTitleProjection(projection: PartTitleProjection | undefined): void {
		this.hasCustomTitleContent = projection?.content !== undefined;
		const content = projection?.content ?? this.compositeBar.domNode;
		if (this.titleContentDomNode.firstChild !== content || this.titleContentDomNode.childNodes.length !== 1) {
			this.titleContentDomNode.replaceChildren(content);
		}
		const actions = projection?.actions;
		if (this.viewTitleActionsDomNode.firstChild !== (actions ?? null) || this.viewTitleActionsDomNode.childNodes.length !== (actions ? 1 : 0)) {
			this.viewTitleActionsDomNode.replaceChildren(...(actions ? [actions] : []));
		}
		this.updateTitleVisibility();
	}

	override layout(dimension: IDimension): void {
		this.layoutComposite(dimension);
	}

	/** Reflow title changes using the content geometry owned by the hosted view. */
	protected layoutComposite(dimension?: IDimension): void {
		this.compositeBar.layout();
		this.layoutActiveComposite(dimension);
	}

	private updateTitleVisibility(): void {
		const compositeToolbar = this.compositeToolBar?.element;
		const hasCompositeActions = compositeToolbar && !compositeToolbar.hidden && this.titleDomNode.contains(compositeToolbar);
		if (this.partTitleSeparator) {
			this.partTitleSeparator.hidden = !hasCompositeActions && this.viewTitleActionsDomNode.childElementCount === 0;
		}
		this.titleDomNode.hidden = !this.compositeBarVisible && !this.hasCustomTitleContent && !hasCompositeActions
			&& this.viewTitleActionsDomNode.childElementCount === 0 && this.partTitleActionsDomNode.hidden;
	}

	protected storeActiveComposite(compositeId: string): void {
		const storage = this.storageService;
		const key = this.activeCompositeStorageKey;
		if (compositeId === this.viewDescriptorService.getDefaultViewContainer(this.location)?.id) {
			storage.remove(key, StorageScope.WORKSPACE);
			return;
		}
		storage.store(key, compositeId, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}

const activeCompositeStorageKeys = {
	[ViewContainerLocation.Sidebar]: 'workbench.sidebar.activeViewContainer',
	[ViewContainerLocation.Panel]: 'workbench.panel.activeViewContainer',
	[ViewContainerLocation.AuxiliaryBar]: 'workbench.auxiliarybar.activeViewContainer',
	[ViewContainerLocation.Chat]: 'workbench.chat.activeViewContainer',
} as const satisfies Record<ViewContainerLocation, string>;

const activeCompositeContextKeys = {
	[ViewContainerLocation.Sidebar]: ActiveViewletContext,
	[ViewContainerLocation.Panel]: ActivePanelContext,
	[ViewContainerLocation.AuxiliaryBar]: ActiveAuxiliaryContext,
	[ViewContainerLocation.Chat]: undefined,
} as const satisfies Record<ViewContainerLocation, typeof ActiveViewletContext | undefined>;
