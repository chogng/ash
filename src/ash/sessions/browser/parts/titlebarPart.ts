import { animateSidebarReveal } from '../sidebarOverlay.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import './media/titlebarpart.css';
import './titlebar/media/menubarControl.css';
import { addDisposableListener, h, isEditableElement, isElement, type IDimension } from '../../../base/browser/dom.js';
import { observeResize } from '../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../base/browser/scheduler.js';
import type { IAction } from '../../../base/common/actions.js';
import { localize } from '../../../nls.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../platform/actions/browser/toolbar.js';
import { WebTitlebarPart, type ITitlebarPart } from '../../../workbench/browser/parts/titlebar/titlebarPart.js';
import type { ITitleService } from '../../../workbench/services/title/browser/titleService.js';
import { BrowserMenubarControl } from '../../../workbench/browser/parts/titlebar/menubarControl.js';
import { Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { WindowModeControl } from './titlebar/windowModeControl.js';
import { SidePaneLayoutActionViewItem } from './titlebar/sidePaneLayoutActionViewItem.js';
import { MenuItemAction } from '../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext, SessionsEditorPageHasConversationContext, SessionsSettingsVisibleContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { observableFromEvent } from '../../../base/common/observable.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { SideBarVisibleContext } from '../../../workbench/common/contextkeys.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import type { AgentWindowMode } from '../../../workbench/services/sessions/common/agentWindowService.js';
import { WorkbenchConfiguration } from '../../../workbench/common/configuration.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { SessionsWindowTitlebarHeight } from '../../../platform/window/common/window.js';

export function getSessionsTitlebarPart(titleService: ITitleService, container: HTMLElement): TitlebarPart {
	const part = titleService.getPart(container);
	if (!(part instanceof TitlebarPart)) throw new Error('The Sessions window requires a Sessions titlebar');
	return part;
}

/** Window chrome and primary product actions for the dedicated Sessions Workbench. */
export class TitlebarPart extends WebTitlebarPart implements ITitlebarPart {
	readonly onMenubarVisibilityChange = Event.None;

	// This part presents the active session, independent of the editor window title template.
	updateProperties(): void { }
	registerVariables(): void { }

	private readonly leftControls: HTMLElement;
	private readonly sidebarBand: HTMLElement;
	private readonly sidebarHover = this._register(new Emitter<'toggle' | 'controls' | 'outside'>());
	readonly onDidChangeSidebarHover = this.sidebarHover.event;
	readonly focusSidebarToggle: () => void;
	private readonly rightControls: HTMLElement;
	private readonly main: HTMLElement;
	private readonly sessionContent: HTMLElement;
	private readonly editorRegion: HTMLElement;
	private readonly sidePaneActions: MenuWorkbenchToolBar;
	private readonly layoutActions: MenuWorkbenchToolBar;
	private sidebarMinimumWidth = 0;
	private hostedTabWidth = 0;
	private readonly editorRegionSpaceChanged = this._register(new Emitter<void>());
	public readonly onDidChangeEditorRegionSpace = this.editorRegionSpaceChanged.event;
	private readonly captionSurfaceChanged = this._register(new Emitter<void>());
	readonly onDidChangeCaptionSurface = this.captionSurfaceChanged.event;
	private captionsOverAuxiliaryBar = false;

	get areCaptionsOverAuxiliaryBar(): boolean { return this.captionsOverAuxiliaryBar; }

	setCaptionsOverAuxiliaryBar(value: boolean): void {
		if (this.captionsOverAuxiliaryBar === value) return;
		this.captionsOverAuxiliaryBar = value;
		this.captionSurfaceChanged.fire();
	}

	public readonly setSidebarOverlay: (width: number | undefined) => void;
	public readonly setWindowModeControlHidden: (hidden: boolean) => void;
	private readonly relayoutActions: AnimationFrameScheduler;

	/** Intrinsic left controls, their gaps and the sidebar-aligned outer insets. */
	public get minimumSidebarWidth(): number { return this.sidebarMinimumWidth; }

	private compactLayout = false;

	public override get minimumHeight(): number {
		return this.compactLayout ? super.minimumHeight : Math.max(super.minimumHeight, SessionsWindowTitlebarHeight);
	}

	constructor(
		container: HTMLElement,
		presentation: 'application-menu' | 'actions-only',
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService contextMenus: IContextMenuService,
	) {
		super(container, themeService, storageService, 0);
		const configuration = instantiationService.get(IConfigurationService);
		const updateDensity = () => {
			this.compactLayout = configuration.getValue(WorkbenchConfiguration.modernUIDensity) === 'compact';
			this.notifyConstraintsChanged();
		};
		updateDensity();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(WorkbenchConfiguration.modernUIDensity)) updateDensity();
		}));
		const ownerWindow = container.ownerDocument.defaultView!;
		const pixels = (value: string): number => Number.parseFloat(value) || 0;
		this.domNode.classList.add('ash-sessions-titlebar');
		const showContextMenu = (event: MouseEvent | KeyboardEvent): void => {
			if (event.defaultPrevented || !isElement(event.target) || isEditableElement(event.target)) return;
			const anchor = event.type === 'contextmenu'
				? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, targetWindow: ownerWindow }
				: event.target;
			event.preventDefault();
			event.stopPropagation();
			contextMenus.showContextMenu({
				getAnchor: () => anchor,
				menuId: Menus.TitleBarContext,
				contextKeyService: contextKeys.getContextKeyService(event.target),
				autoSelectFirstItem: event.type === 'keydown',
			});
		};
		this._register(addDisposableListener(this.domNode, 'contextmenu', showContextMenu));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) showContextMenu(event);
		}));
		const left = this.leftControls = h(container.ownerDocument, 'div');
		left.className = 'ash-sessions-titlebar-left';
		this.contentDomNode.append(left);
		const titlebarContext = this._register(contextKeys.createScoped(left));
		const menuScope = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, titlebarContext])));
		const menubar = this._register(menuScope.createInstance(BrowserMenubarControl, left, {
			presentation,
			applicationMenuId: Menus.MenubarMainMenu,
			titlebarMenuId: Menus.TitleBarLeftLayout,
		}));
		menubar.domNode.classList.add('ash-sessions-titlebar-actions', 'ash-titlebar-interactive-region');
		const modeKeys = new Set([AgentWindowModeContext.key]);
		const modeChanged: Event<unknown> = listener => contextKeys.onDidChangeContext(event => {
			if (event.affectsSome(modeKeys)) listener(event);
		});
		const activeMode = observableFromEvent(this, modeChanged, (): AgentWindowMode =>
			contextKeys.getValue(AgentWindowModeContext.key) === 'code' ? 'code' : 'chat');
		const toggle = '[data-action-id="ash.sessions.toggleSidebar"]';
		this.focusSidebarToggle = () => menubar.domNode.querySelector<HTMLElement>(`${toggle} button`)?.focus();
		// Menu actions can re-render under a stationary pointer when the user collapses the sidebar.
		let suppressHover = false;
		this._register(addDisposableListener(left, 'pointerover', event => {
			if (event.pointerType !== 'mouse' || event.buttons || !isElement(event.target)) return;
			const overToggle = !!event.target.closest(toggle);
			if (!overToggle) suppressHover = false;
			this.sidebarHover.fire(overToggle && !suppressHover ? 'toggle' : 'controls');
		}));
		this._register(addDisposableListener(left, 'pointerleave', () => {
			suppressHover = false;
			this.sidebarHover.fire('outside');
		}));
		this._register(addDisposableListener(left, 'click', event => {
			if (isElement(event.target) && event.target.closest(toggle)) {
				suppressHover = left.matches(':hover');
				this.sidebarHover.fire('controls');
			}
		}, true));

		const band = this.sidebarBand = h(container.ownerDocument, 'div', { className: 'ash-sessions-sidebar-band' });
		const modeHost = h(container.ownerDocument, 'div', { className: 'ash-sessions-window-mode' });
		band.append(modeHost);
		left.append(band);
		this._register(instantiationService.createInstance(WindowModeControl, modeHost, activeMode));
		let windowModeControlHidden = false;
		const updateModeVisibility = (): void => {
			const overlay = left.classList.contains('peeking');
			const visible = !windowModeControlHidden && (overlay || contextKeys.getValue<boolean>(SideBarVisibleContext.key) !== false);
			if (!visible && modeHost.contains(container.ownerDocument.activeElement)) this.focusSidebarToggle();
			modeHost.hidden = !visible;
			band.hidden = !overlay && !visible;
		};
		this.setSidebarOverlay = width => {
			left.classList.toggle('peeking', width !== undefined);
			band.style.width = width === undefined ? '' : `${width}px`;
			if (width === undefined) suppressHover = left.matches(':hover');
			updateModeVisibility();
		};
		this.setWindowModeControlHidden = hidden => {
			if (windowModeControlHidden === hidden) return;
			windowModeControlHidden = hidden;
			updateModeVisibility();
		};
		const modeVisibilityKeys = new Set([SideBarVisibleContext.key]);
		const settingsVisibilityKeys = new Set([SessionsSettingsVisibleContext.key]);
		const updateApplicationMenuVisibility = (): void => {
			menubar.setApplicationMenuHidden(contextKeys.getValue<boolean>(SessionsSettingsVisibleContext.key) === true);
		};
		this._register(contextKeys.onDidChangeContext(event => {
			if (event.affectsSome(modeVisibilityKeys)) updateModeVisibility();
			if (event.affectsSome(settingsVisibilityKeys)) updateApplicationMenuVisibility();
		}));
		updateModeVisibility();
		updateApplicationMenuVisibility();
		const updateSidebarMinimumWidth = (): void => {
			// Keep the expanded constraint while the mode control is hidden.
			if (modeHost.hidden) return;
			const children = [menubar.domNode, modeHost].filter(child => ownerWindow.getComputedStyle(child).display !== 'none');
			const style = ownerWindow.getComputedStyle(left);
			const width = Math.ceil(children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
				+ Math.max(0, children.length - 1) * pixels(style.columnGap)
				+ pixels(style.paddingLeft) + pixels(style.paddingRight)
				+ pixels(ownerWindow.getComputedStyle(this.contentDomNode).paddingLeft)
				// Native window controls occupy titlebar padding outside the left controls.
				+ pixels(ownerWindow.getComputedStyle(this.domNode).paddingLeft));
			if (width !== this.sidebarMinimumWidth) {
				this.sidebarMinimumWidth = width;
				this.notifyConstraintsChanged();
			}
		};
		// The left region follows the sash. Only the controls and the titlebar's
		// available space can change the minimum, independent of that allocation.
		const updateSidebarConstraint = this._register(new AnimationFrameScheduler(ownerWindow, updateSidebarMinimumWidth));
		this._register(observeResize([this.contentDomNode, menubar.domNode, modeHost], () => updateSidebarConstraint.schedule(), { box: 'border-box' }));
		updateSidebarMinimumWidth();
		const centerLeft = h(container.ownerDocument, 'div', { className: 'ash-sessions-titlebar-center-left' });
		const main = this.main = h(container.ownerDocument, 'div', { className: 'ash-sessions-titlebar-main' });
		this.contentDomNode.append(centerLeft, main);
		this.sessionContent = h(container.ownerDocument, 'div', { className: 'ash-sessions-titlebar-session-content' });
		main.append(this.sessionContent);
		this._register(instantiationService.createInstance(MenuWorkbenchToolBar, this.sessionContent, Menus.CommandCenter, {
			ariaLabel: localize('sessions.titlebar.title', 'Session title'),
			contextKeyService: contextKeys,
			tabNavigation: 'each-action',
		}));
		const centerNavToolBar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, centerLeft, Menus.TitleBarCenterLeft, {
			ariaLabel: localize({ bundle: 'ash.regions', key: 'titleBarCenterLeft' }, 'Title bar navigation'),
			contextKeyService: contextKeys,
			toolbarOptions: { primaryGroup: () => true },
		} satisfies IMenuWorkbenchToolBarOptions));
		const updateNavigationVisibility = (): void => {
			centerLeft.hidden = centerNavToolBar.element.hidden;
		};
		this._register(centerNavToolBar.onDidChangeMenuItems(updateNavigationVisibility));
		updateNavigationVisibility();
		const right = this.rightControls = h(container.ownerDocument, 'div');
		right.className = 'ash-sessions-titlebar-right';
		this.editorRegion = h(container.ownerDocument, 'div', { className: 'ash-sessions-titlebar-editor-region' });
		this.editorRegion.hidden = true;
		main.append(right, this.editorRegion);
		const horizontalPadding = (element: HTMLElement): number => {
			const style = ownerWindow.getComputedStyle(element);
			return pixels(style.paddingLeft) + pixels(style.paddingRight);
		};
		const layoutActions = this.layoutActions = this._register(
			instantiationService.createInstance(MenuWorkbenchToolBar, right, Menus.TitleBarRightLayout, {
				ariaLabel: localize({ bundle: 'ash', key: 'windowMode.layout' }, 'Code layout'),
				presentation: 'inherit-foreground',
				highlightToggledItems: true,
				contextKeyService: contextKeys,

				responsiveBehavior: {
					enabled: true,
					observedElement: main,
					getAvailableWidth: () => {
						const center = this.sessionContent;
						const { start, end, gap } = this.measureMain();
						// With no conversation, tabs and layout actions share the remaining width.
						const sharesEditorWidth = !this.editorRegion.hidden && this.domNode.classList.contains('conversation-hidden') && this.domNode.classList.contains('has-editor-region');
						const editorRegionWidth = sharesEditorWidth ? this.hostedTabWidth : this.editorRegion.getBoundingClientRect().width;
						const centerWidth = center.getClientRects().length ? Math.max(horizontalPadding(center), pixels(ownerWindow.getComputedStyle(center).minWidth)) + gap : 0;
						// Use the remaining titlebar space so growing the window can restore overflowed actions.
						const reservedWidth = centerWidth + horizontalPadding(right) + (this.editorRegion.hidden ? 0 : editorRegionWidth + gap);
						return Math.max(0, end - start - reservedWidth);
					},
				},
			} satisfies IMenuWorkbenchToolBarOptions),
		);
		layoutActions.element.classList.add('ash-sessions-titlebar-actions');
		this.sidePaneActions = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, main, Menus.TitleBarSidePane, {
			ariaLabel: localize({ bundle: 'ash', key: 'sessions.layout.sidePane' }, 'Side panel'),
			presentation: 'inherit-foreground',
			contextKeyService: contextKeys,
			actionViewItemProvider: (action, options) => action.id === 'sessions.toggleSessionPart' && action instanceof MenuItemAction
				&& !contextKeys.getValue(SessionsEditorPageHasConversationContext.key)
				? new SidePaneLayoutActionViewItem(action, options, instantiationService) : undefined,
		} satisfies IMenuWorkbenchToolBarOptions));
		this.sidePaneActions.element.classList.add('ash-sessions-titlebar-side-pane', 'ash-titlebar-interactive-region');
		this._register(layoutActions.onDidChangeMenuItems(() => this.updateRightControlsVisibility()));
		this.updateRightControlsVisibility();

		this.relayoutActions = this._register(new AnimationFrameScheduler(ownerWindow, () => {
			// An empty toolbar would mount and discard the overflow button on every resize.
			if (!layoutActions.element.hidden) layoutActions.relayout();
		}));
		this._register(observeResize([main, right, this.sessionContent, this.editorRegion, this.sidePaneActions.element], () => {
			this.editorRegionSpaceChanged.fire();
			this.relayoutActions.schedule();
		}, { box: 'border-box' }));
	}

	get sidebarControlsHovered(): boolean { return this.leftControls.matches(':hover'); }

	containsSidebarControls(target: Node): boolean { return this.leftControls.contains(target); }

	animateSidebarReveal(): Animation | undefined { return animateSidebarReveal(this.sidebarBand); }

	/** Both tab hosting and toolbar overflow must leave room for the pinned side panel actions. */
	private measureMain() {
		const bounds = this.main.getBoundingClientRect();
		const gap = parseFloat(this.main.ownerDocument.defaultView!.getComputedStyle(this.main).columnGap) || 0;
		const sidePane = this.sidePaneActions?.element;
		const end = bounds.right - (sidePane && !sidePane.hidden ? sidePane.getBoundingClientRect().width + gap : 0);
		return { start: bounds.left, end, gap };
	}

	private measureEditorRegion(boundary: number, leading: boolean, conversationVisible: boolean): number {
		const { start, end, gap } = this.measureMain();
		if (conversationVisible) {
			const ownerWindow = this.main.ownerDocument.defaultView!;
			const centerMinimum = parseFloat(ownerWindow.getComputedStyle(this.sessionContent).minWidth) || 0;
			const rightControlsWidth = this.rightControls.hidden ? 0 : this.rightControls.getBoundingClientRect().width + gap;
			const space = leading ? end - boundary : boundary - start;
			if (space < centerMinimum + rightControlsWidth) return 0;
		}
		return Math.max(0, leading ? boundary - start - gap : end - Math.max(boundary, start));
	}

	public layoutEditorRegion(boundary: number | undefined, leading: boolean, conversationVisible: boolean, tabs: IDimension | undefined, setTabsHost: (host: HTMLElement | undefined) => void): void {
		this.domNode.classList.toggle('conversation-hidden', !conversationVisible);
		this.domNode.classList.toggle('has-editor-region', boundary !== undefined);
		this.domNode.classList.toggle('editor-leading', leading);

		const width = boundary === undefined ? 0 : this.measureEditorRegion(boundary, leading, conversationVisible);
		this.domNode.classList.toggle('has-editor-region', width > 0);
		this.editorRegion.style.flexBasis = `${width}px`;

		const showRegion = width > 0 && (conversationVisible || !!tabs);
		if (showRegion) this.editorRegion.hidden = false;

		let hostedTabWidth: number | undefined;
		if (tabs && showRegion) {
			// Only a candidate tab strip needs the final flex allocation.
			const style = this.editorRegion.ownerDocument.defaultView!.getComputedStyle(this.editorRegion);
			const tabWidth = tabs.width + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
			const bounds = this.editorRegion.getBoundingClientRect();
			if (tabWidth <= bounds.width && tabs.height <= bounds.height) hostedTabWidth = tabWidth;
		}
		const hostTabs = hostedTabWidth !== undefined;
		// Return focused tabs to the group before hiding their old host.
		setTabsHost(hostTabs ? this.editorRegion : undefined);
		this.editorRegion.hidden = !showRegion || (!conversationVisible && !hostTabs);

		if ((hostedTabWidth ?? 0) !== this.hostedTabWidth) {
			this.hostedTabWidth = hostedTabWidth ?? 0;
			this.relayoutActions.schedule();
		}
	}

	/** Window-local actions share layout and overflow without entering the command registry. */
	setHomeActions(actions: readonly IAction[]): void {
		this.layoutActions.setLeadingActions(actions);
		this.updateRightControlsVisibility();
	}

	private updateRightControlsVisibility(): void {
		// An empty controls area would still reserve its padding beside the editor region.
		this.rightControls.hidden = this.layoutActions.element.hidden;
	}
}
