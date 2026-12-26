import { bindSidebarFooterVisibility } from './sidebarFooter.js';
import { IActivityService } from '../../../workbench/services/activity/common/activity.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import './media/sidebarPart.css';
import { addDisposableListener, h, isHTMLElement, isNode } from '../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../base/browser/focus.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { SessionsListFocusContext, SessionsSidebarFocusContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SidebarPart as WorkbenchSidebarPart } from '../../../workbench/browser/parts/sidebar/sidebarPart.js';
import { IViewDescriptorService } from '../../../workbench/common/views.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { IWorkbenchLayoutService } from '../../../workbench/services/layout/browser/layoutService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IUpdateService } from '../../../platform/update/common/updateService.js';
import { IHoverService } from '../../../platform/hover/browser/hoverService.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { createLoadingSpinner } from '../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { defaultButtonStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { MenuWorkbenchToolBar } from '../../../platform/actions/browser/toolbar.js';
import { minimumSidebarWidth } from '../layoutPolicy.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';

/** Shared container host with Sessions Activity Bar placement and sizing. */
export class SidebarPart extends WorkbenchSidebarPart {
	readonly topActivityBarHost: HTMLDivElement;
	override get minimumWidth(): number { return minimumSidebarWidth; }
	override get maximumWidth(): number { return Number.POSITIVE_INFINITY; }
	override get preferredWidth(): number { return this.minimumWidth; }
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
		// Retained views can create their own scopes before they are mounted in the sidebar.
		const sidebarFocus = SessionsSidebarFocusContext.bindTo(contextKeys);
		sidebarFocus.set(isAncestorOfActiveElement(this.domNode));
		const listFocus = SessionsListFocusContext.bindTo(contextKeys);
		this._register(addDisposableListener(this.domNode, 'focusin', event => {
			sidebarFocus.set(true);
			const target = event.target;
			listFocus.set(isHTMLElement(target) && !!target.closest('.ash-sessions-list-tree') && !target.closest('[role="toolbar"]'));
		}, true));
		this._register(addDisposableListener(this.domNode, 'focusout', event => {
			if (!isNode(event.relatedTarget) || !this.domNode.contains(event.relatedTarget)) {
				sidebarFocus.reset();
				listFocus.reset();
			}
		}, true));
		this._register(toDisposable(() => { sidebarFocus.reset(); listFocus.reset(); }));
		this.topActivityBarHost = h(container.ownerDocument, 'div');
		this.topActivityBarHost.className = 'ash-sessions-activity-host top';
		this.domNode.insertBefore(this.topActivityBarHost, this.titleDomNode);
		const footer = h(container.ownerDocument, 'div', { className: 'ash-sessions-sidebar-footer' });
		const footerContext = this._register(contextKeys.createScoped(footer));
		footerContext.createKey('sessionsActivityBarFocused', true);
		this._register(bindSidebarFooterVisibility(footerContext, storage));
		const footerToolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, footer, Menus.SidebarFooter, {
			ariaLabel: localize('sessions.sidebarFooter', 'Sidebar actions'),
			tabNavigation: 'each-action',
			contextKeyService: footerContext,
			menuOptions: { renderShortTitle: true },
			toolbarOptions: { primaryGroup: () => true },
		}));
		const updateFooterVisibility = (): void => { footer.hidden = footerToolbar.getItemsLength() === 0; };
		this._register(footerToolbar.onDidChangeMenuItems(updateFooterVisibility));
		updateFooterVisibility();
		const status = h(container.ownerDocument, 'div');
		status.className = 'ash-sessions-update-status';
		status.setAttribute('role', 'status');
		this._register(contextKeys.createScoped(status)).createKey('sessionsActivityBarFocused', true);
		const row = h(container.ownerDocument, 'div');
		row.className = 'ash-sessions-update-row';
		const spinner = createLoadingSpinner(container.ownerDocument, 'large');
		const label = h(container.ownerDocument, 'span');
		label.className = 'ash-sessions-update-label';
		const message = localize('sessions.update.downloading', 'Downloading update...');
		row.append(spinner, label);
		status.append(row);
		this._register(hoverService.setupDelayedHover(row, { content: message }));
		const restartLabel = localize('sessions.update.restart', 'Restart to Update');
		const restart = this._register(new Button(status, {
			...defaultButtonStyles, presentation: 'secondary', label: restartLabel, icon: Lxicon.refresh, title: restartLabel,
		}));
		restart.element.classList.add('ash-sessions-update-restart');
		const updateStatus = (): void => {
			const state = updateService.state;
			status.hidden = state === 'idle';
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
		// CompositePart measures the content slot synchronously. Keep fixed rows outside
		// it so that measurement agrees with the pane's ResizeObserver.
		this.domNode.append(status, footer);
	}
	public override getPaneCompositeOptions(): ReturnType<WorkbenchSidebarPart['getPaneCompositeOptions']> {
		return { paneLayout: 'fill', mergeViewWithContainerWhenSingleView: true };
	}
}
