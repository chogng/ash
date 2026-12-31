import { getWindow, h, isNode } from '../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../base/browser/mouseEvent.js';
import { ContextView, ContextViewHideReason, type ContextViewAnchor, type ContextViewOptions, type ContextViewRenderOptions, type IContextViewProvider } from '../../../base/browser/ui/contextview/contextview.js';
import { containingDialog, pointOwner } from '../../../base/browser/ui/contextview/overlay.js';
import type { IMenuOptions } from '../../../base/browser/ui/menu/menu.js';
import { onWillUnregisterWindow } from '../../../base/browser/window.js';
import type { IRectangle } from '../../../base/common/layout.js';
import { Disposable, type DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import type { ILayoutService } from '../../layout/browser/layoutService.js';
import type { IContextViewDelegate, IContextViewService, IOpenContextView } from './contextView.js';

type ViewRequest = ContextViewOptions | ContextViewRenderOptions;

/** Owns one popup across the window's default, projected and local hosts. */
export class ContextViewHandler extends Disposable implements IContextViewProvider {
	protected readonly contextView: ContextView;
	private openContextView?: IOpenContextView & { data?: unknown; };

	constructor(readonly container: HTMLElement, private readonly layoutService?: ILayoutService, readonly menuIconPlacement?: IMenuOptions['iconPlacement']) {
		super();
		this.contextView = this._register(new ContextView(container));
		if (layoutService) {
			this._register(layoutService.onDidLayoutActiveContainer(() => this.layout()));
			this._register(onWillUnregisterWindow(({ window }) => {
				if (getWindow(this.contextView.element) !== window) return;
				this.hide(ContextViewHideReason.Replaced);
				layoutService.mainContainer.append(this.contextView.element);
			}));
		}
	}

	showContextView(delegate: IContextViewDelegate, container?: HTMLElement, shadowRoot = false, useWindowContainerForShadowRoot = false): IOpenContextView {
		const open: IOpenContextView & { data?: unknown; } = {
			close: () => {
				if (this.openContextView === open) this.hideContextView();
			},
		};
		const anchor = resolveAnchor(delegate.getAnchor());
		if (!this.prepareHost()) {
			delegate.onHide?.();
			return open;
		}
		this.openContextView = open;
		const useWindow = !!container && useWindowContainerForShadowRoot;
		if (container && useWindow) {
			const window = getWindow(container);
			container = this.layoutService?.getContainer(window) ?? (this.container.ownerDocument === window.document ? this.container : window.document.body);
		}
		let shadowHost: HTMLElement | undefined;
		let finished = false;
		const releaseHost = () => {
			if (container && !this.contextView.visible && this.contextView.element.parentNode !== this.container) {
				this.container.append(this.contextView.element);
			}
			shadowHost?.remove();
		};
		const finish = (_reason?: ContextViewHideReason, closing?: DisposableStore) => {
			if (finished) return;
			finished = true;
			if (this.openContextView === open) this.openContextView = undefined;
			if (closing) closing.add(toDisposable(releaseHost));
			else releaseHost();
			delegate.onHide?.(open.data);
		};
		try {
			let host: HTMLElement | ShadowRoot | undefined = container;
			if (container && shadowRoot) {
				shadowHost = h(container.ownerDocument, 'div');
				host = shadowHost.attachShadow({ mode: 'open' });
				container.append(shadowHost);
			}
			const shown = this.mount({
				...delegate,
				anchor,
				getAnchor: () => {
					const current = resolveAnchor(delegate.getAnchor());
					return isNode(current) ? current.isConnected ? current.getBoundingClientRect() : undefined : current;
				},
				hostAsPopover: container && !useWindow ? delegate.hostAsPopover : false,
				render: element => delegate.render(element),
				layout: delegate.layout?.bind(delegate),
				onDOMEvent: delegate.onDOMEvent?.bind(delegate),
				onHide: finish,
			}, host);
			if (shown && this.openContextView === open) delegate.focus?.();
			else finish();
		} catch (error) {
			open.close();
			finish();
			throw error;
		}
		return open;
	}

	hideContextView(data?: unknown): void {
		if (this.openContextView) this.openContextView.data = data;
		this.hide();
	}

	show(options: ContextViewOptions): boolean {
		return this.prepareHost() && this.mount(options);
	}

	private prepareHost(): boolean {
		this.hide(ContextViewHideReason.Replaced);
		return !this.isDisposed && !this.contextView.visible;
	}

	private mount(options: ViewRequest, host?: HTMLElement | ShadowRoot): boolean {
		let container = host ?? this.container;
		if (!host && this.layoutService) {
			const targetWindow = isNode(options.anchor) ? getWindow(options.anchor) :
				options.anchor.targetWindow ?? getWindow(this.layoutService.activeContainer);
			let overlayContainer = this.layoutService.getOverlayContainer?.(targetWindow);
			if (overlayContainer) {
				// Project only window-owned views. Native dialogs keep their own viewport and focus scope.
				const owner = isNode(options.anchor) ? options.anchor : pointOwner(targetWindow.document, options.anchor.left, options.anchor.top);
				if (containingDialog(owner)) overlayContainer = undefined;
			}
			container = overlayContainer ?? this.layoutService.getContainer(targetWindow);
			if (overlayContainer) options = projectOptions(options, targetWindow, getWindow(overlayContainer));
		}
		if (this.contextView.element.parentNode !== container) container.append(this.contextView.element);
		return this.contextView.show(options);
	}

	hide(reason?: ContextViewHideReason): void {
		this.contextView.hide(reason);
	}

	layout(): void {
		this.contextView.layout();
	}
}

export class ContextViewService extends ContextViewHandler implements IContextViewService {
	declare readonly _serviceBrand: undefined;
	getContextViewElement(): HTMLElement { return this.contextView.element; }
}

function resolveAnchor(anchor: ReturnType<IContextViewDelegate['getAnchor']>): ContextViewAnchor {
	if (anchor instanceof StandardMouseEvent) {
		return { left: anchor.clientX, top: anchor.clientY, width: 0, height: 0, targetWindow: getWindow(anchor.browserEvent) };
	}
	if (isNode(anchor) || 'left' in anchor) return anchor;
	return { left: anchor.x, top: anchor.y, width: anchor.width ?? 0, height: anchor.height ?? 0, targetWindow: anchor.targetWindow };
}

function projectOptions(options: ViewRequest, source: Window, owner: Window): ViewRequest {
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
