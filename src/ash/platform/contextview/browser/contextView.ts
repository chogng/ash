import type { IContextMenuDelegate, IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import type { StandardMouseEvent } from '../../../base/browser/mouseEvent.js';
import type { ContextViewAnchor, ContextViewRenderOptions, IAnchor, IContextViewProvider } from '../../../base/browser/ui/contextview/contextview.js';
import type { IMenuOptions } from '../../../base/browser/ui/menu/menu.js';
import type { IAction } from '../../../base/common/actions.js';
import type { Event } from '../../../base/common/event.js';
import type { IMenuActionOptions, MenuId } from '../../actions/common/actions.js';
import type { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const IContextViewService = createDecorator<IContextViewService>('contextViewService');

/** Shared popup host for a workbench container. */
export interface IContextViewService extends IContextViewProvider {
	readonly _serviceBrand: undefined;
	readonly container: HTMLElement;
	readonly menuIconPlacement?: IMenuOptions['iconPlacement'];
	showContextView(delegate: IContextViewDelegate, container?: HTMLElement, shadowRoot?: boolean, useWindowContainerForShadowRoot?: boolean): IOpenContextView;
	hideContextView(data?: unknown): void;
	getContextViewElement(): HTMLElement;
}

export interface IContextViewDelegate extends Omit<ContextViewRenderOptions, 'anchor' | 'getAnchor' | 'onHide'> {
	getAnchor(): ContextViewAnchor | StandardMouseEvent | IAnchor;
	focus?(): void;
	onHide?(data?: unknown): void;
}

export interface IOpenContextView {
	/** Does nothing if another view has taken over the host. */
	close(): void;
}

export const IContextMenuService = createDecorator<IContextMenuService>('contextMenuService');

/** A menu contribution request with optional actions prepended by the caller. */
export type IContextMenuMenuDelegate = {
	readonly menuId?: MenuId;
	readonly menuActionOptions?: IMenuActionOptions;
	readonly contextKeyService?: IContextKeyService;
	getActions?(): readonly IAction[];
} & Omit<IContextMenuDelegate, 'getActions'>;

/** Window-scoped context-menu service. */
export interface IContextMenuService extends IContextMenuProvider {
	readonly _serviceBrand: undefined;
	/** The menu implementation selected by this service. */
	readonly contextMenuStyle: 'custom' | 'system';
	readonly onDidShowContextMenu: Event<void>;
	readonly onDidHideContextMenu: Event<void>;

	showContextMenu(
		delegate: IContextMenuDelegate | IContextMenuMenuDelegate,
	): void;
	hideContextMenu(): void;
}
