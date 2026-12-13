import { IActivityService } from '../../../workbench/services/activity/common/activity.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import './media/sidebarPart.css';
import { addDisposableListener, h, isHTMLElement, isNode } from '../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../base/browser/focus.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { ActivityBarPosition } from '../../../workbench/common/configuration.js';
import type { SessionsActivityBarLocation } from '../../common/configuration.js';
import { SessionsSidebarFocusContext } from '../../common/contextkeys.js';
import { SidebarPart as WorkbenchSidebarPart } from '../../../workbench/browser/parts/sidebar/sidebarPart.js';
import { IViewDescriptorService } from '../../../workbench/common/views.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { IWorkbenchLayoutService } from '../../../workbench/services/layout/browser/layoutService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { isWeb } from '../../../base/common/platform.js';
import { IUpdateService } from '../../../platform/update/common/updateService.js';
import { IHoverService } from '../../../platform/hover/browser/hoverService.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { createLoadingSpinner } from '../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { defaultButtonStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { MenuWorkbenchToolBar } from '../../../platform/actions/browser/toolbar.js';
import { Menus } from '../menus.js';

/** Page navigation shares the window grid but has its own selection and lifetime. */
export class PageNavigationPart extends WorkbenchSidebarPart {
	override get minimumWidth(): number { return 180; }
	override get maximumWidth(): number { return 420; }
	override getPaneCompositeOptions(): ReturnType<WorkbenchSidebarPart['getPaneCompositeOptions']> {
		return { paneLayout: 'fill', mergeViewWithContainerWhenSingleView: true };
	}
}

/** Shared container host with Sessions Activity Bar placement and sizing. */
export class SidebarPart extends WorkbenchSidebarPart {
	private readonly topActivityBarHost: HTMLDivElement;
	private readonly sideActivityBarHost: HTMLDivElement;
	private readonly updateStatus: HTMLDivElement;
	private readonly footer: HTMLDivElement;
	private readonly footerToolbar: MenuWorkbenchToolBar;
	override get minimumWidth(): number { return isWeb ? 270 : 170; }
	override get maximumWidth(): number { return Number.POSITIVE_INFINITY; }
	override get preferredWidth(): number {
		const width = this.activeCompositeId ? this.getComposite(this.activeCompositeId)!.getOptimalWidth() : 0;
		return Math.max(this.minimumWidth, 300, width);
	}
	constructor(
		container: HTMLElement,
		@IViewDescriptorService descriptors: IViewDescriptorService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IStorageService storage: IStorageService,
		@IActivityService activityService: IActivityService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IWorkbenchLayoutService layoutService: Pick<IWorkbenchLayoutService, 'getSideBarPosition'>,
		@IConfigurationService configurationService: IConfigurationService,
		@IUpdateService updateService: IUpdateService,
		@IHoverService hoverService: IHoverService,
		@INotificationService notifications: INotificationService,
		@IContextMenuService contextMenus: IContextMenuService,
	) {
		super(container, {
			viewDescriptorService: descriptors, contextKeyService: contextKeys, compositeBarVisible: false,
			titleActions: { contextMenuProvider: contextMenus, menuId: Menus.SidebarTitle },
			openComposite: (id, preserveFocus) => instantiationService.invokeFunction(accessor => accessor.get(IViewsService).openViewContainer(id, !preserveFocus)),
		}, themeService, storage, activityService, layoutService, configurationService, instantiationService);
		this.topActivityBarHost = h(container.ownerDocument, 'div');
		this.topActivityBarHost.className = 'ash-sessions-activity-host top';
		this.topActivityBarHost.hidden = true;
		this.domNode.insertBefore(this.topActivityBarHost, this.titleDomNode);
		this.sideActivityBarHost = h(container.ownerDocument, 'div', {
			className: 'ash-sessions-activity-host side ash-activity-bar-content ash-activity-bar-rail',
		});
		this.sideActivityBarHost.hidden = true;
		this.domNode.insertBefore(this.sideActivityBarHost, this.titleDomNode);
		this.footer = h(container.ownerDocument, 'div', { className: 'ash-sessions-sidebar-footer' });
		const footerContext = this._register(contextKeys.createScoped(this.footer));
		footerContext.createKey('sessionsActivityBarFocused', true);
		const footerToolbar = this.footerToolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, this.footer, Menus.SidebarFooter, {
			ariaLabel: localize('sessions.sidebarFooter', 'Sidebar actions'),
			tabNavigation: 'each-action',
			contextKeyService: footerContext,
			menuOptions: { renderShortTitle: true },
			toolbarOptions: { primaryGroup: () => true },
		}));
		const updateFooterVisibility = (): void => { this.footer.hidden = footerToolbar.getItemsLength() === 0; };
		this._register(footerToolbar.onDidChangeMenuItems(updateFooterVisibility));
		updateFooterVisibility();
		this.updateStatus = h(container.ownerDocument, 'div');
		this.updateStatus.className = 'ash-sessions-update-status';
		this.updateStatus.setAttribute('role', 'status');
		this._register(contextKeys.createScoped(this.updateStatus)).createKey('sessionsActivityBarFocused', true);
		const row = h(container.ownerDocument, 'div');
		row.className = 'ash-sessions-update-row';
		const spinner = createLoadingSpinner(container.ownerDocument, 'large');
		const label = h(container.ownerDocument, 'span');
		label.className = 'ash-sessions-update-label';
		const message = localize('sessions.update.downloading', 'Downloading update...');
		row.append(spinner, label);
		this.updateStatus.append(row);
		this._register(hoverService.setupDelayedHover(row, { content: message }));
		const restartLabel = localize('sessions.update.restart', 'Restart to Update');
		const restart = this._register(new Button(this.updateStatus, {
			...defaultButtonStyles, presentation: 'secondary', label: restartLabel, icon: Lxicon.refresh, title: restartLabel,
		}));
		restart.element.classList.add('ash-sessions-update-restart');
		const updateStatus = (): void => {
			const state = updateService.state;
			this.updateStatus.hidden = state === 'idle';
			row.hidden = state !== 'downloading';
			label.textContent = state === 'downloading' ? message : '';
			restart.hidden = state !== 'ready' && state !== 'installing';
			restart.enabled = state === 'ready';
			restart.label = state === 'installing' ? localize('sessions.update.restarting', 'Restarting...') : restartLabel;
		};
		this._register(restart.onDidClick(async () => {
			if (!restart.enabled || updateService.state !== 'ready') return;
			const restoreFocus = restart.hasFocus();
			restart.enabled = false;
			try {
				await updateService.installUpdate();
			} catch {
				if (!this.isDisposed) notifications.error(localize('update.installFailed', 'Could not install the update.'));
			} finally {
				if (!this.isDisposed) {
					updateStatus();
					if (restoreFocus && restart.enabled) restart.focus();
				}
			}
		}));
		this._register(updateService.onDidChangeState(updateStatus));
		updateStatus();
		this.contentDomNode.append(this.updateStatus, this.footer);
	}
	public bindNavigationFocus(page: PageNavigationPart, contextKeys: IContextKeyService): void {
		// Retained views may have created their own scopes before mounting in either column.
		const sidebarFocus = SessionsSidebarFocusContext.bindTo(contextKeys);
		const hosts = [this.domNode, page.domNode];
		sidebarFocus.set(hosts.some(host => isAncestorOfActiveElement(host)));
		for (const host of hosts) {
			this._register(addDisposableListener(host, 'focusin', () => sidebarFocus.set(true), true));
			this._register(addDisposableListener(host, 'focusout', event => {
				if (!isNode(event.relatedTarget) || !host.contains(event.relatedTarget)) sidebarFocus.reset();
			}, true));
		}
		this._register(toDisposable(() => sidebarFocus.reset()));
	}

	public override getPaneCompositeOptions(): ReturnType<WorkbenchSidebarPart['getPaneCompositeOptions']> {
		return { paneLayout: 'fill', mergeViewWithContainerWhenSingleView: true };
	}
	public override showComposite(id: string, focus = false): void {
		super.showComposite(id, focus);
		this.contentDomNode.insertBefore(this.getComposite(id)!.element, this.updateStatus);
	}
	setNavigationLocation(location: SessionsActivityBarLocation, windowEdgeHost: HTMLElement, showRail: boolean): HTMLElement {
		const atWindowEdge = location === 'auto';
		const atSide = location === ActivityBarPosition.DEFAULT;
		const atTop = location === ActivityBarPosition.TOP;
		const focused = this.footer.ownerDocument.activeElement;
		this.topActivityBarHost.hidden = !atTop;
		this.sideActivityBarHost.hidden = !atSide || !showRail;
		this.domNode.toggleAttribute('data-side-activitybar', atSide && showRail);
		const footerHost = atWindowEdge ? windowEdgeHost : atSide ? this.sideActivityBarHost : this.contentDomNode;
		this.footerToolbar.setOrientation(atTop ? 'horizontal' : 'vertical');
		if (this.footer.parentElement !== footerHost) {
			footerHost.append(this.footer);
			if (isHTMLElement(focused) && this.footer.contains(focused)) focused.focus();
		}
		return atTop ? this.topActivityBarHost : footerHost;
	}
}
