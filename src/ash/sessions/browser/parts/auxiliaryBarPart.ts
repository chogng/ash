import { h } from '../../../base/browser/dom.js';
import { Emitter } from '../../../base/common/event.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { MenuId } from '../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IActivityService } from '../../../workbench/services/activity/common/activity.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import './media/auxiliaryBarPart.css';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { PaneCompositePart } from '../../../workbench/browser/parts/paneCompositePart.js';
import '../../../workbench/browser/parts/auxiliarybar/media/auxiliaryBarPart.css';
import { IViewDescriptorService, ViewContainerLocation } from '../../../workbench/common/views.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { getDockedViewTabs, hasDockedViewTitle } from '../../common/views.js';
import { IPaneCompositePartService } from '../../../workbench/services/panecomposite/browser/panecomposite.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';

type AuxiliaryBarPartOptions = { readonly id: string; readonly activeCompositeStorageKey?: string; } | { readonly side: 'left' | 'right'; };

/** Hosts retained view composites, either in the window or beside a tool's editor groups. */
export class AuxiliaryBarPart extends PaneCompositePart {
	private readonly fallbackTitle: HTMLElement;
	private readonly visibilityChange = this._register(new Emitter<boolean>());
	readonly onDidChangeVisibility = this.visibilityChange.event;

	get contentElement(): HTMLElement { return this.contentDomNode; }
	get visible(): boolean { return !this.domNode.hidden; }

	override setVisible(visible: boolean): void {
		const changed = this.visible !== visible;
		super.setVisible(visible);
		if (changed) {
			this.visibilityChange.fire(visible);
		}
	}

	override get minimumWidth(): number {
		return 270;
	}

	override get maximumWidth(): number {
		return Number.POSITIVE_INFINITY;
	}
	override get preferredWidth(): number {
		const width = this.activeCompositeId ? this.getComposite(this.activeCompositeId)!.getOptimalWidth() : 0;
		return Math.max(300, width);
	}

	constructor(
		container: HTMLElement,
		options: AuxiliaryBarPartOptions,
		@IViewDescriptorService descriptors: IViewDescriptorService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IStorageService storage: IStorageService,
		@IActivityService activityService: IActivityService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IContextMenuService contextMenus: IContextMenuService,
	) {
		const side = 'side' in options ? options.side : undefined;
		const id = 'id' in options ? options.id : `auxiliarybar-${options.side}`;
		super(
			container,
			{
				id,
				activeCompositeStorageKey: 'id' in options ? options.activeCompositeStorageKey : `${id}.activeViewContainer`,
				location: ViewContainerLocation.AuxiliaryBar,
				ariaLabel: 'Auxiliary sidebar',
				ariaLabelKey: { bundle: 'ash.regions', key: 'auxiliarySidebar' },
				viewsAriaLabel: 'Auxiliary sidebar views',
				viewsAriaLabelKey: { bundle: 'ash.regions', key: 'auxiliarySidebarViews' },
				compositeBarVisible: false,
				compositeBarPresentation: 'label',
				titleActions: side ? undefined : {
					contextMenuProvider: contextMenus,
					menuId: MenuId.AuxiliaryBarTitle,
				},
				viewDescriptorService: descriptors,
				contextKeyService: side ? undefined : contextKeys,
				openComposite: async (id, preserveFocus) => {
					if (side) {
						this.showComposite(id, !preserveFocus);
						return this.getComposite(id) ?? null;
					}
					if (getDockedViewTabs(id)) {
						const panes = instantiationService.get(IPaneCompositePartService);
						return (await panes.openPaneComposite(id, ViewContainerLocation.AuxiliaryBar, false, { reveal: false })) ?? null;
					}
					return instantiationService.invokeFunction(accessor =>
						accessor.get(IViewsService).openViewContainer(id, !preserveFocus),
					);
				},
			},
			themeService,
			storage,
			activityService,
			instantiationService,
		);
		this.fallbackTitle = h(container.ownerDocument, 'span');
		this.fallbackTitle.className = 'ash-sessions-tool-title';
		this.domNode.classList.add('ash-sessions-auxiliarybar');
		this.contentDomNode.classList.add('ash-auxiliarybar-content');
		if (side) {
			this.domNode.classList.add('ash-sessions-auxiliarybar-embedded');
			this.domNode.dataset.side = side;
			this.domNode.id = `${id}-${generateUuid()}`;
			this.domNode.setAttribute('role', 'complementary');
		}
	}

	protected override updateTitleArea(): void {
		super.updateTitleArea();
		const composite = this.activeCompositeId ? this.getComposite(this.activeCompositeId) : undefined;
		if (!composite) return;
		const projection = composite.partTitleProjection;
		const tabs = getDockedViewTabs(composite.getId());
		const hasTitle = !tabs && (!!projection || hasDockedViewTitle(composite.getId()));
		this.compositeBar.setContainerScope(tabs);
		this.setCompositeBarVisible(!!tabs);
		this.domNode.classList.toggle('has-docked-tabs', !!tabs);
		this.domNode.classList.toggle('has-docked-title', hasTitle);
		this.fallbackTitle.textContent = composite.title;
		this.setTitleProjection({ ...projection, content: tabs ? undefined : projection?.content ?? this.fallbackTitle });
	}
}
