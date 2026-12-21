import {
	ContextView,
	type ContextViewHideReason,
	type ContextViewOptions,
} from '../../../base/browser/ui/contextview/contextview.js';
import type { IMenuOptions } from '../../../base/browser/ui/menu/menu.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import type { ILayoutService } from '../../layout/browser/layoutService.js';
import type { IContextViewService } from './contextView.js';
import { containingDialog, pointOwner } from '../../../base/browser/ui/contextview/overlay.js';
import { getWindow, isNode } from '../../../base/browser/dom.js';
import { onWillUnregisterWindow } from '../../../base/browser/window.js';
import type { IRectangle } from '../../../base/common/layout.js';

/** Browser ContextView service scoped to one Workbench container. */
export class BrowserContextViewService
	extends Disposable
	implements IContextViewService {
	readonly container: HTMLElement;
	private readonly contextView: ContextView;

	constructor(container: HTMLElement, private readonly layoutService?: ILayoutService, readonly menuIconPlacement?: IMenuOptions['iconPlacement'], readonly allowDropdownToggle = false) {
		super();
		this.container = container;
		this.contextView = this._register(new ContextView(container));
		if (layoutService) {
			this._register(layoutService.onDidLayoutActiveContainer(() => this.layout()));
			this._register(onWillUnregisterWindow(({ window }) => {
				if (getWindow(this.contextView.element) !== window) return;
				this.hide();
				layoutService.mainContainer.append(this.contextView.element);
			}));
		}
	}

	show(options: ContextViewOptions): boolean {
		let container = this.container;
		if (this.layoutService) {
			const targetWindow = isNode(options.anchor) ? getWindow(options.anchor) :
				'targetWindow' in options.anchor ? (options.anchor as { targetWindow: Window; }).targetWindow : getWindow(this.layoutService.activeContainer);
			let overlayContainer = this.layoutService.getOverlayContainer?.(targetWindow);
			if (overlayContainer) {
				// Project only window-owned views. Native dialogs keep their own viewport and focus scope.
				const owner = isNode(options.anchor) ? options.anchor : pointOwner(targetWindow.document, options.anchor.left, options.anchor.top);
				if (containingDialog(owner)) overlayContainer = undefined;
			}
			container = overlayContainer ?? this.layoutService.getContainer(targetWindow);
			if (overlayContainer) options = projectOptions(options, targetWindow, getWindow(overlayContainer));
		}
		if (this.contextView.element.parentElement !== container) {
			this.hide();
			container.append(this.contextView.element);
		}
		return this.contextView.show(options);
	}

	hide(reason?: ContextViewHideReason): void {
		this.contextView.hide(reason);
	}

	layout(): void {
		this.contextView.layout();
	}
}

function projectOptions(options: ContextViewOptions, source: Window, owner: Window): ContextViewOptions {
	const anchor = options.anchor;
	const getAnchor = (): IRectangle | undefined => {
		if (source.closed || isNode(anchor) && (!anchor.isConnected || getWindow(anchor) !== source)) return undefined;
		const bounds = options.getAnchor ? options.getAnchor() : isNode(anchor) ? anchor.getBoundingClientRect() : anchor;
		if (!bounds) return undefined;
		// Both native surfaces use the same zoom. Move anchors into the owner's
		// viewport without letting the popup take ownership of menu focus.
		const zoom = owner.outerWidth / Math.max(1, owner.innerWidth);
		const left = (source.screenX - owner.screenX) / zoom + bounds.left;
		return { left: Math.max(0, left), top: (source.screenY - owner.screenY) / zoom + bounds.top, width: left < 0 ? 0 : bounds.width, height: bounds.height };
	};
	const projectedAnchor = { ...(getAnchor() ?? { left: 0, top: 0, width: 0, height: 0 }), targetWindow: owner };
	return { ...options, anchor: projectedAnchor, getAnchor };
}
