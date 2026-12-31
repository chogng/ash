import {
	defaultMenuStyles,
	defaultButtonStyles,
	defaultKeybindingLabelStyles,
} from '../../theme/browser/defaultStyles.js';
import {
	getContextMenuAutoSelectItem,
	showContextMenuTarget,
	type ContextMenuAnchor,
	type IContextMenuDelegate,
} from '../../../base/browser/contextmenu.js';
import { addDisposableListener, getWindow, h, isNode } from '../../../base/browser/dom.js';
import {
	AnchorPosition,
	ContextView,
	type ContextViewAnchor,
	ContextViewHideReason,
	type IContextViewProvider,
} from '../../../base/browser/ui/contextview/contextview.js';
import { Menu } from '../../../base/browser/ui/menu/menu.js';
import { ActionRunner, Separator, type IAction } from '../../../base/common/actions.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { getMenuActionGroupTitle } from '../../actions/common/actions.js';
import { logActionExecution } from '../../actions/browser/actionbar.js';
import type { IKeybindingService } from '../../keybinding/common/keybinding.js';
import type { INotificationService } from '../../notification/common/notification.js';
import type { ITelemetryService } from '../../telemetry/common/telemetry.js';
import type { IContextViewService } from './contextView.js';

export interface IContextMenuHandlerOptions {
	readonly blockMouse: boolean;
}

/** Owns browser menu rendering and action lifecycle for one context-view host. */
export class ContextMenuHandler extends Disposable {
	private options: IContextMenuHandlerOptions = { blockMouse: true };
	private activeMenu: { hide(reason?: ContextViewHideReason): void; } | undefined;
	private closingMenu?: IContextViewProvider;
	private readonly menus = this._register(new DisposableMap<object, DisposableStore>());
	private readonly executions = this._register(new DisposableMap<DisposableStore, DisposableStore>());

	constructor(
		private readonly contextViewService: Pick<IContextViewService, keyof IContextViewProvider | 'container' | 'menuIconPlacement'>,
		private readonly keybindingService: IKeybindingService,
		private readonly notificationService: INotificationService,
		private readonly telemetryService: ITelemetryService,
	) {
		super();
	}

	configure(options: IContextMenuHandlerOptions): void {
		this.options = options;
	}

	showContextMenu(
		delegate: IContextMenuDelegate,
		onDidShow?: (targetWindow: Window) => void,
	): boolean {
		if (this.isDisposed || delegate.cancellationToken?.isCancellationRequested) {
			delegate.onHide?.(true);
			return false;
		}
		this.dismissForReplacement();
		// A hide callback may have opened a newer request.
		if (this.activeMenu || this.isDisposed || delegate.cancellationToken?.isCancellationRequested) {
			delegate.onHide?.(true);
			return false;
		}
		const actions = delegate.getActions();
		if (actions.every(action => action.id === Separator.ID) || this.activeMenu || this.isDisposed || delegate.cancellationToken?.isCancellationRequested) {
			delegate.onHide?.(true);
			return false;
		}

		const disposables = new DisposableStore();
		const interactions = disposables.add(new DisposableStore());
		const executionDisposables = new DisposableStore();
		this.executions.set(executionDisposables, executionDisposables);
		const actionRunner = delegate.actionRunner ?? executionDisposables.add(new ActionRunner());
		let executingAction: IAction | undefined;
		let didHide = false;
		let shown = false;
		let mounting = false;
		let view: IContextViewProvider = this.contextViewService;
		let pendingHide: { readonly reason: ContextViewHideReason | undefined; } | undefined;
		const notifyHide = (reason?: ContextViewHideReason): void => {
			if (this.activeMenu === request) { this.activeMenu = undefined; }
			delegate.onHide?.(!executingAction, reason);
		};
		const finish = (reason?: ContextViewHideReason, closing?: DisposableStore): void => {
			if (didHide) { return; }
			didHide = true;
			try {
				if (!executingAction) { this.executions.deleteAndDispose(executionDisposables); }
				if (closing) {
					this.closingMenu = view;
					closing.add(toDisposable(() => {
						this.closingMenu = undefined;
						this.menus.deleteAndDispose(request);
					}));
					interactions.dispose();
					// A pending hover can otherwise open a child after its runner has been released.
					menu.closeSubmenus();
				} else {
					this.menus.deleteAndDispose(request);
				}
			} finally {
				// A successor must mount after the current host's synchronous show frame returns,
				// even when a custom view item's resource disposal fails.
				if (mounting) { pendingHide = { reason }; }
				else { notifyHide(reason); }
			}
		};
		const request = {
			hide: (reason?: ContextViewHideReason): void => {
				if (this.activeMenu !== request || didHide) { return; }
				if (shown) { view.hide(reason); }
				else { finish(reason); }
			},
		};
		this.activeMenu = request;
		this.menus.set(request, disposables);
		if (delegate.cancellationToken) { interactions.add(delegate.cancellationToken.onCancellationRequested(() => request.hide())); }
		executionDisposables.add(actionRunner.onWillRun(event => {
			if (this.activeMenu !== request || executingAction) { return; }
			executingAction = event.action;
			if (!delegate.skipTelemetry) logActionExecution(this.telemetryService, event.action.id, 'contextMenu');
			request.hide();
		}));
		executionDisposables.add(actionRunner.onDidRun((event) => {
			if (event.action !== executingAction) { return; }
			if (!this.isDisposed && event.error !== undefined && !isCancellationError(event.error)) {
				this.notificationService.error(toErrorMessage(event.error));
			}
			this.executions.deleteAndDispose(executionDisposables);
		}));

		const actionContext = delegate.getActionsContext?.();
		if (didHide) { return false; }
		const anchor = toContextViewAnchor(delegate.getAnchor());
		if (didHide) { return false; }
		const anchorDocument = isNode(anchor) ? anchor.ownerDocument : anchor.targetWindow?.document;
		const owner = delegate.domForShadowRoot;
		const shadowOwner = owner?.isConnected && (!anchorDocument || owner.ownerDocument === anchorDocument) ? owner : undefined;
		const hostAsPopover = shadowOwner && !delegate.useWindowContainerForShadowRoot ? delegate.hostAsPopover : false;
		const source = shadowOwner ?? (isNode(anchor) ? anchor : delegate.dropdownTrigger ?? delegate.focusRestore);
		const parent = source && ContextView.getContainingView(source);
		let menuContainer = delegate.contextViewContainer ?? parent?.element ?? this.contextViewService.container;
		let container: HTMLElement | ShadowRoot = menuContainer;
		if (shadowOwner) {
			const host = h(shadowOwner.ownerDocument, 'div');
			const root = host.attachShadow({ mode: 'open' });
			const windowContainer = this.contextViewService.container;
			const mount = delegate.useWindowContainerForShadowRoot
				? (windowContainer.ownerDocument === shadowOwner.ownerDocument ? windowContainer : shadowOwner.ownerDocument.body)
				: shadowOwner;
			mount.append(host);
			disposables.add(toDisposable(() => host.remove()));
			// A menu click must not become a click on the editor behind it.
			const events = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'contextmenu', 'wheel'];
			if (hostAsPopover !== 'allow-keybindings') events.push('keydown', 'keyup');
			for (const type of events) {
				disposables.add(addDisposableListener(root, type, event => event.stopPropagation()));
			}
			container = root;
		}
		if (shadowOwner || parent || delegate.contextViewContainer) {
			// A local menu can open without replacing its containing panel.
			const localView = disposables.add(new ContextView(container));
			view = localView;
			menuContainer = localView.element;
		}
		const menu = new Menu(menuContainer, actions, {
			ariaLabel: delegate.ariaLabel,
			tabLeavesSubmenu: delegate.tabLeavesSubmenu,
			buttonStyles: defaultButtonStyles,
			keybindingLabelStyles: defaultKeybindingLabelStyles,
			submenuHoverDelay: delegate.submenuHoverDelay,
			contextViewContainer: container,
			layer: delegate.layer ?? 10,
			className: delegate.getMenuClassName?.(),
			submenuClassName: delegate.submenuClassName,
			width: delegate.menuWidth,
			iconPlacement: delegate.iconPlacement ?? this.contextViewService.menuIconPlacement,
			submenuIconPlacement: delegate.submenuIconPlacement,
			actionViewItemProvider: delegate.getActionViewItem,
			getGroupTitle: getMenuActionGroupTitle,
			getCheckedActionsRepresentation: delegate.getCheckedActionsRepresentation,
			actionRunner,
			context: actionContext,
			enableMnemonics: true,
			getKeyBinding: delegate.getKeyBinding ?? ((action) =>
				this.keybindingService.lookupKeybinding(action.id))
		}, defaultMenuStyles);
		if (didHide) { menu.dispose(); return false; }
		disposables.add(menu);
		interactions.add(menu.onDidCancel(() => request.hide()));
		interactions.add(menu.onDidBlur(() => request.hide()));
		// Replacement callbacks can cancel this request or open a successor before it mounts.
		if (!parent) this.contextViewService.hide(ContextViewHideReason.Replaced);
		if (didHide) { return false; }
		// Mounting owns the host before synchronous layout callbacks can cancel this request.
		shown = true;
		mounting = true;
		try {
			shown = view.show({
				anchor,
				content: menu.getContainer(),
				anchorAxisAlignment: delegate.anchorAxisAlignment,
				anchorAlignment: delegate.anchorAlignment,
				anchorPosition: delegate.anchorPosition ?? AnchorPosition.Below,
				gap: delegate.gap,
				presentation: 'menu',
				closeAnimation: delegate.closeAnimation,
				hostAsPopover,
				// Child menus share their parent's shield. Only override the default to disable blocking.
				blockOutsidePointer: this.options.blockMouse && hostAsPopover !== true ? undefined : false,
				focusRestore: delegate.focusRestore,
				layer: delegate.layer ?? 10,
				dropdownTrigger: delegate.dropdownTrigger,
				onEscape: () => menu.collapseInline(),
				onHide: finish,
			});
		} catch (error) {
			request.hide();
			throw error;
		} finally {
			mounting = false;
			if (pendingHide) { notifyHide(pendingHide.reason); }
		}
		if (!shown) {
			finish();
			return false;
		}
		if (didHide || this.activeMenu !== request) { return false; }

		let rendered: void | Promise<void>;
		try {
			if (delegate.menuTarget) interactions.add(showContextMenuTarget(delegate.menuTarget));
			rendered = delegate.onDidRenderMenu?.(view instanceof ContextView ? view.element : menu.getContainer());
		} catch (error) {
			request.hide();
			throw error;
		}
		const focus = (): void => {
			if (didHide || this.activeMenu !== request) return;
			const selection = getContextMenuAutoSelectItem(delegate, actions);
			if (typeof selection === 'number') {
				const index = menu.indexOfAction(actions[selection]!);
				if (index < 0) menu.focus(false);
				else menu.focus(index);
			} else {
				menu.focus(selection);
			}
		};
		if (rendered) {
			// A native host must finish its initial resize/show before focus. Resizing
			// a hidden window can clear DOM focus and otherwise dismiss the menu.
			void rendered.then(focus, error => {
				if (didHide) return;
				request.hide();
				if (!this.isDisposed) this.notificationService.error(toErrorMessage(error));
			});
		}
		if (didHide || this.activeMenu !== request) return false;
		try {
			onDidShow?.(anchorDocument?.defaultView ?? getWindow(menu.getContainer()));
			if (didHide || this.activeMenu !== request) return false;
			delegate.onShow?.();
			if (didHide || this.activeMenu !== request) return false;
			if (!rendered) focus();
		} catch (error) {
			request.hide();
			throw error;
		}
		return true;
	}

	hideContextMenu(): void {
		this.activeMenu?.hide();
	}

	private dismissForReplacement(): void {
		// Disposing the outgoing rendering can synchronously open another menu.
		(this.closingMenu ?? this.activeMenu)?.hide(ContextViewHideReason.Replaced);
	}

	protected override disposeCore(): void {
		this.dismissForReplacement();
		super.disposeCore();
	}
}

function toContextViewAnchor(anchor: ContextMenuAnchor): ContextViewAnchor {
	if (isNode(anchor)) return anchor;
	return {
		left: anchor.x,
		top: anchor.y,
		width: 0,
		height: 0,
		targetWindow: anchor.targetWindow,
	};
}
