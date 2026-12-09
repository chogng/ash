import { app, screen, type BrowserWindow, type BrowserWindowConstructorOptions, type HandlerDetails, type Rectangle } from 'electron';
import { structuralEquals } from '../../base/common/equals.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { isActivityBarWindowName, SESSIONS_ACTIVITY_BAR_WINDOW_PLACEMENT, sessionsActivityBarWidth, type IActivityBarWindowLayout, type IActivityBarWindowPlacement, type IActivityBarWindowViewport } from '../common/activityBarWindow.js';

const activityBarGap = 8;
const shadowPadding = 6;
const minimumAvailableHeight = 120;

export function supportsExternalActivityBar(): boolean {
	if (process.platform !== 'linux') return true;
	const ozonePlatform = app.commandLine.getSwitchValue('ozone-platform');
	// Native Wayland does not let Electron position a top-level window or show it inactive.
	return ozonePlatform === 'x11'
		|| ((!ozonePlatform || ozonePlatform === 'auto') && process.env.XDG_SESSION_TYPE !== 'wayland');
}

/** Owns a mouse-interactive surface that must never become a native keyboard window. */
export class ActivityBarWindow extends Disposable {
	private readonly childLifetime = this._register(new MutableDisposable<DisposableStore>());
	private child: {
		readonly window: BrowserWindow;
		readonly name: string;
		ready: boolean;
		contentHeight: number | null;
		viewport: IActivityBarWindowViewport | null;
	} | undefined;

	constructor(private readonly owner: BrowserWindow) {
		super();
		const sync = () => this.update();
		owner.on('move', sync);
		owner.on('resize', sync);
		owner.on('show', sync);
		owner.on('hide', sync);
		owner.on('maximize', sync);
		owner.on('unmaximize', sync);
		owner.on('minimize', sync);
		owner.on('restore', sync);
		owner.on('enter-full-screen', sync);
		owner.on('leave-full-screen', sync);
		if (process.platform === 'linux') {
			owner.on('focus', sync);
			owner.on('blur', sync);
		}
		screen.on('display-added', sync);
		screen.on('display-removed', sync);
		screen.on('display-metrics-changed', sync);
		const contents = owner.webContents;
		const clear = () => this.childLifetime.clear();
		const navigation = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
			if (event.isMainFrame && !event.isSameDocument) clear();
		};
		contents.on('did-start-navigation', navigation);
		contents.on('render-process-gone', clear);
		this._register(toDisposable(() => {
			owner.off('move', sync);
			owner.off('resize', sync);
			owner.off('show', sync);
			owner.off('hide', sync);
			owner.off('maximize', sync);
			owner.off('unmaximize', sync);
			owner.off('minimize', sync);
			owner.off('restore', sync);
			owner.off('enter-full-screen', sync);
			owner.off('leave-full-screen', sync);
			owner.off('focus', sync);
			owner.off('blur', sync);
			screen.off('display-added', sync);
			screen.off('display-removed', sync);
			screen.off('display-metrics-changed', sync);
			contents.off('did-start-navigation', navigation);
			contents.off('render-process-gone', clear);
		}));
	}

	windowOptions(details: HandlerDetails): BrowserWindowConstructorOptions | undefined {
		if (this.child || details.url !== 'about:blank' || !isActivityBarWindowName(details.frameName)) return undefined;
		return {
			parent: this.owner,
			frame: false,
			show: false,
			transparent: true,
			hasShadow: false,
			backgroundColor: '#00000000',
			focusable: false,
			acceptFirstMouse: true,
			skipTaskbar: true,
			resizable: false,
			movable: false,
			minimizable: false,
			maximizable: false,
			fullscreenable: false,
			width: sessionsActivityBarWidth,
			height: minimumAvailableHeight,
			webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, zoomFactor: this.owner.webContents.getZoomFactor() },
		};
	}

	register(window: BrowserWindow, name: string): void {
		if (this.child || this.isDisposed) { window.close(); return; }
		const lifetime = this.childLifetime.value = new DisposableStore();
		this.child = { window, name, ready: false, contentHeight: null, viewport: null };
		const clear = () => this.childLifetime.clear();
		window.once('closed', clear);
		const contents = window.webContents;
		const denyNavigation = (event: Electron.Event) => event.preventDefault();
		contents.on('will-navigate', denyNavigation);
		contents.once('render-process-gone', clear);
		contents.setWindowOpenHandler(() => ({ action: 'deny' }));
		window.setMenu(null);
		lifetime.add(toDisposable(() => {
			this.child = undefined;
			this.sendPlacement({ name, viewport: null });
			window.off('closed', clear);
			contents.off('will-navigate', denyNavigation);
			contents.off('render-process-gone', clear);
			if (!window.isDestroyed()) window.close();
		}));
	}

	updateLayout({ name, contentHeight }: IActivityBarWindowLayout): void {
		const child = this.child;
		if (child?.name !== name) return;
		child.ready = true;
		if (child.viewport) child.contentHeight = contentHeight;
		this.update();
	}

	private update(): void {
		const child = this.child;
		if (!child?.ready || child.window.isDestroyed() || this.owner.isDestroyed()) return;
		const eligible = this.owner.isVisible() && !this.owner.isMinimized() && !this.owner.isMaximized() && !this.owner.isFullScreen();
		const zoom = this.owner.webContents.getZoomFactor();
		const ownerBounds = this.owner.getBounds();
		const placement = eligible ? getPlacement(ownerBounds, screen.getDisplayMatching(ownerBounds).workArea, zoom, child.contentHeight ?? minimumAvailableHeight) : undefined;
		const window = child.window;
		if (placement) {
			const { bounds } = placement;
			if (window.webContents.getZoomFactor() !== zoom) window.webContents.setZoomFactor(zoom);
			const current = window.getBounds();
			if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) window.setBounds(bounds);
		} else {
			// The renderer measures again after the toolbar moves back out of the main window.
			child.contentHeight = null;
		}
		// Place the hidden window first so the renderer can mount and measure the toolbar.
		// A non-focusable X11 window can float above other apps and workspaces.
		// Hide its native surface on blur while keeping the toolbar's layout in place.
		const show = placement && child.contentHeight !== null && (process.platform !== 'linux' || this.owner.isFocused());
		if (show && !window.isVisible()) window.showInactive();
		else if (!show && window.isVisible()) window.hide();
		const viewport = placement?.viewport ?? null;
		if (!structuralEquals(child.viewport, viewport)) {
			child.viewport = viewport;
			this.sendPlacement({ name: child.name, viewport });
		}
	}

	private sendPlacement(placement: IActivityBarWindowPlacement): void {
		if (!this.owner.isDestroyed()) this.owner.webContents.send(SESSIONS_ACTIVITY_BAR_WINDOW_PLACEMENT, placement);
	}
}

function getPlacement(owner: Rectangle, workArea: Rectangle, zoom: number, contentHeight: number): { bounds: Rectangle; viewport: IActivityBarWindowViewport; } | undefined {
	const width = Math.round(sessionsActivityBarWidth * zoom);
	const x = owner.x - width - activityBarGap;
	const centerY = owner.y + owner.height / 2;
	const workAreaBottom = workArea.y + workArea.height;
	// Limit the height symmetrically so a scrollable rail can stay centered even near a screen edge.
	const availableHeight = Math.floor(2 * Math.min(centerY - workArea.y, workAreaBottom - centerY));
	if (x < workArea.x || x + width > workArea.x + workArea.width || availableHeight < minimumAvailableHeight * zoom) return undefined;
	const preferredHeight = Math.ceil(contentHeight * zoom);
	const height = Math.min(preferredHeight, availableHeight);
	const y = Math.round(centerY - height / 2);

	// On macOS the native window fits the CSS surface so there is no outer frame to composite.
	// Elsewhere, keep shadow pixels inside the work area and leave a gap before the owner window.
	const padding = process.platform === 'darwin' ? 0 : Math.round(shadowPadding * zoom);
	const top = Math.min(padding, y - workArea.y);
	const right = Math.min(padding, activityBarGap - 2, workArea.x + workArea.width - x - width);
	const bottom = Math.min(padding, workAreaBottom - y - height);
	const left = Math.min(padding, x - workArea.x);
	return {
		bounds: { x: x - left, y: y - top, width: width + left + right, height: height + top + bottom },
		viewport: {
			contentInsets: { top: top / zoom, right: right / zoom, bottom: bottom / zoom, left: left / zoom },
			isHeightConstrained: height < preferredHeight,
		},
	};
}
