import type { IContextMenuDelegate } from '../../../base/browser/contextmenu.js';
import { ModifierKeyEmitter } from '../../../base/browser/dom.js';
import { Separator, type IAction } from '../../../base/common/actions.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { getFlatContextMenuActions } from '../../actions/browser/menuEntryActionViewItem.js';
import { MenuId, IMenuService } from '../../actions/common/actions.js';
import { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { IKeybindingService } from '../../keybinding/common/keybinding.js';
import { INotificationService } from '../../notification/common/notification.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { ContextMenuHandler, type IContextMenuHandlerOptions } from './contextMenuHandler.js';
import { type IContextMenuMenuDelegate, type IContextMenuService, IContextViewService } from './contextView.js';

/** Resolves menu contributions and delegates browser rendering to one handler. */
export class ContextMenuService extends Disposable implements IContextMenuService {
	declare readonly _serviceBrand: undefined;
	readonly contextMenuStyle = 'custom';
	private readonly _onDidShowContextMenu = this._register(new Emitter<void>());
	private readonly _onDidHideContextMenu = this._register(new Emitter<void>());
	private _contextMenuHandler?: ContextMenuHandler;

	readonly onDidShowContextMenu = this._onDidShowContextMenu.event;
	readonly onDidHideContextMenu = this._onDidHideContextMenu.event;

	constructor(
		@IMenuService private readonly menuService: IMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@INotificationService private readonly notificationService: INotificationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();
	}

	private get contextMenuHandler(): ContextMenuHandler {
		return this._contextMenuHandler ??= this._register(new ContextMenuHandler(
			this.contextViewService, this.keybindingService, this.notificationService, this.telemetryService,
		));
	}

	configure(options: IContextMenuHandlerOptions): void {
		this.contextMenuHandler.configure(options);
	}

	showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void {
		if (this.isDisposed) {
			delegate.onHide?.(true);
			return;
		}
		const resolved = ContextMenuMenuDelegate.transform(delegate, this.menuService, this.contextKeyService);
		let shownWindow: Window | undefined;
		this.contextMenuHandler.showContextMenu({
			...resolved,
			onHide: (didCancel, reason) => {
				try {
					if (shownWindow) ModifierKeyEmitter.resetKeyStatus(shownWindow);
					resolved.onHide?.(didCancel, reason);
				} finally {
					if (shownWindow) this._onDidHideContextMenu.fire();
				}
			},
		}, targetWindow => {
			shownWindow = targetWindow;
			this._onDidShowContextMenu.fire();
		});
	}

	hideContextMenu(): void {
		this._contextMenuHandler?.hideContextMenu();
	}
}

export namespace ContextMenuMenuDelegate {
	export function transform(
		delegate: IContextMenuDelegate | IContextMenuMenuDelegate,
		menuService: IMenuService,
		globalContextKeyService: IContextKeyService,
	): IContextMenuDelegate {
		if (!('menuId' in delegate) || !(delegate.menuId instanceof MenuId)) {
			return delegate.getActions ? delegate as IContextMenuDelegate : { ...delegate, getActions: () => [] };
		}
		const { menuId, contextKeyService, menuActionOptions } = delegate;
		return {
			...delegate,
			getActions: () => {
				const menu = menuService.getMenuActions(menuId, contextKeyService ?? globalContextKeyService, menuActionOptions);
				const contributed = getFlatContextMenuActions(menu);
				return delegate.getActions ? Separator.join(delegate.getActions(), contributed) : contributed;
			},
		};
	}
}
