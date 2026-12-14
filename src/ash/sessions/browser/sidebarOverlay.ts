import { addDisposableListener, h, isHTMLElement, isNode, type IDimension } from '../../base/browser/dom.js';
import { animateElement, isReducedMotion } from '../../base/browser/ui/animations/animations.js';
import { ContextView } from '../../base/browser/ui/contextview/contextview.js';
import { RunOnceScheduler } from '../../base/common/async.js';
import { Disposable, DisposableStore, toDisposable } from '../../base/common/lifecycle.js';
import { IContextMenuService } from '../../platform/contextview/browser/contextView.js';
import type { WorkbenchPartView } from '../../workbench/browser/workbenchPartView.js';
import type { TitlebarPart } from './parts/titlebarPart.js';

const timing = { duration: 180, easing: 'ease-out' };

export function animateSidebarReveal(element: HTMLElement): Animation | undefined {
	return animateElement(element, [{ opacity: 0, translate: '-4px' }, { opacity: 1, translate: '0px' }], timing);
}

/** Hosts the retained SidebarPart while its Grid leaf has no allocation. */
export class SidebarOverlay extends Disposable {
	private readonly host: HTMLElement;
	private menuOpen = false;
	private readonly listeners = this._register(new DisposableStore());
	private readonly openDelay = this._register(new RunOnceScheduler(() => this.open('preview'), 100));
	private readonly closeDelay = this._register(new RunOnceScheduler(() => this.leave(), 100));
	private state: 'closed' | 'preview' | 'pinned' = 'closed';
	private readonly animations: Animation[] = [];
	private docking: Animation | undefined;

	constructor(
		private readonly container: HTMLElement,
		private readonly titlebar: TitlebarPart,
		private readonly sidebar: WorkbenchPartView<string>,
		private readonly updateLayout: () => void,
		private readonly hideSidebar: () => void,
		@IContextMenuService private readonly menus: IContextMenuService,
	) {
		super();
		this.host = h(container.ownerDocument, 'div', { className: 'ash-sessions-sidebar-peek' });
		this._register(titlebar.onDidChangeSidebarHover(region => {
			this.openDelay.cancel();
			if (region === 'outside') {
				this.closeDelay.schedule();
			} else {
				this.keepOpen();
				if (region === 'toggle' && !this.visible && sidebar.part.domNode.hidden) this.openDelay.schedule();
			}
		}));
		const win = container.ownerDocument.defaultView!;
		this._register(addDisposableListener(win, 'keydown', event => {
			if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
			this.openDelay.cancel();
			if (this.visible && !this.hasPopup()) {
				event.preventDefault();
				this.dismiss();
			}
		}, true));
		this._register(addDisposableListener(win, 'blur', () => {
			this.openDelay.cancel();
			if (this.visible && !this.pinned && !this.menuOpen) this.close();
		}));
		this._register(toDisposable(() => {
			this.cancelAnimations();
			this.host.remove();
		}));
	}

	get visible(): boolean { return this.state !== 'closed'; }
	get pinned(): boolean { return this.state === 'pinned'; }

	open(mode: 'preview' | 'pinned'): void {
		this.openDelay.cancel();
		this.keepOpen();
		if (this.visible) {
			if (mode === 'pinned') this.state = mode;
			return;
		}
		this.state = mode;
		this.updateLayout();
		if (!this.visible) return;
		this.watchInteraction();
		const reveal = animateSidebarReveal(this.host);
		const band = this.titlebar.animateSidebarReveal();
		if (reveal) {
			this.animations.push(reveal);
			reveal.onfinish = () => {
				if (reveal.playbackRate < 0 && this.state === 'preview') this.close();
			};
		}
		if (band) this.animations.push(band);
	}

	layout(left: number, size: IDimension): void {
		this.host.style.left = `${left}px`;
		this.host.style.width = `${size.width}px`;
		this.titlebar.setSidebarOverlay(left + size.width);
		if (!this.host.parentElement) {
			this.container.append(this.host);
			this.host.append(this.sidebar.part.domNode);
		}
		if (this.sidebar.part.domNode.hidden) this.sidebar.setVisible(true);
		this.sidebar.part.layout(this.sidebar.getContentSize(size));
	}

	private watchInteraction(): void {
		const doc = this.host.ownerDocument;
		// A menu's pointer shield and an Inbox dialog live outside the sidebar.
		// Keep their anchor mounted until the popup restores focus.
		this.listeners.add(this.menus.onDidShowContextMenu(() => {
			this.menuOpen = true;
			this.keepOpen();
		}));
		this.listeners.add(this.menus.onDidHideContextMenu(() => {
			this.menuOpen = false;
			this.closeDelay.schedule();
		}));
		this.listeners.add(addDisposableListener(this.host, 'pointerenter', () => this.keepOpen()));
		this.listeners.add(addDisposableListener(this.host, 'pointerleave', () => this.closeDelay.schedule()));
		this.listeners.add(addDisposableListener(doc, 'focusin', event => {
			if (isNode(event.target) && this.host.contains(event.target)) this.keepOpen();
			else this.closeDelay.schedule();
		}));
		this.listeners.add(addDisposableListener(doc, 'pointerdown', event => {
			if (!isNode(event.target) || this.host.contains(event.target) || this.titlebar.containsSidebarControls(event.target) || this.hasPopup()) return;
			this.dismiss();
		}, true));
	}

	private dismiss(): void {
		if (this.pinned) this.hideSidebar();
		else this.close();
	}

	private hasPopup(): boolean {
		const active = this.host.ownerDocument.activeElement;
		return this.menuOpen || !!(active && ContextView.getContainingDialog(active));
	}

	private keepOpen(): void {
		this.closeDelay.cancel();
		for (const animation of this.animations) {
			if (animation.playbackRate < 0) animation.reverse();
		}
	}

	private leave(): void {
		if (this.state !== 'preview' || this.hasPopup() || this.host.matches(':hover') || this.titlebar.sidebarControlsHovered
			|| this.host.contains(this.host.ownerDocument.activeElement)) return;
		if (!this.animations.length || isReducedMotion(this.host)) {
			this.close();
			return;
		}
		for (const animation of this.animations) {
			if (animation.playbackRate > 0) animation.reverse();
		}
	}

	close(docked = false): void {
		this.openDelay.cancel();
		this.closeDelay.cancel();
		this.cancelAnimations();
		if (!this.visible) return;
		this.state = 'closed';
		this.listeners.clear();
		this.menuOpen = false;
		const active = this.host.ownerDocument.activeElement;
		const focused = isHTMLElement(active) && this.host.contains(active) ? active : undefined;
		if (!docked && focused) this.titlebar.focusSidebarToggle();
		this.sidebar.frame.append(this.sidebar.part.domNode);
		this.host.remove();
		this.titlebar.setSidebarOverlay(undefined);
		if (docked) focused?.focus({ preventScroll: true });
		else this.sidebar.setVisible(false);
	}

	animateDocking(frame: HTMLElement, delta: number): void {
		// Keep the far edge fixed while the conversation settles behind the sidebar.
		this.docking = animateElement(frame, [{ marginLeft: `${delta}px` }, { marginLeft: '0px' }], { ...timing, fill: 'none' });
	}

	private cancelAnimations(): void {
		this.docking?.cancel();
		this.docking = undefined;
		for (const animation of this.animations) animation.cancel();
		this.animations.length = 0;
	}
}
