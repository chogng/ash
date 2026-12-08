import { screen, type BrowserWindow, type BrowserWindowConstructorOptions, type HandlerDetails, type Rectangle } from 'electron';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { SessionsWindowTitlebarHeight } from '../../platform/window/common/window.js';
import { isActivityBarWindowName, SESSIONS_ACTIVITY_BAR_WINDOW_VISIBILITY, sessionsActivityBarWidth } from '../common/activityBarWindow.js';

/** Owns a mouse-interactive surface that must never become a native keyboard window. */
export class ActivityBarWindow extends Disposable {
	private readonly childLifetime = this._register(new MutableDisposable<DisposableStore>());
	private child: { readonly window: BrowserWindow; readonly name: string; ready: boolean; presented: boolean; } | undefined;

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
			height: 360,
			webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, zoomFactor: this.owner.webContents.getZoomFactor() },
		};
	}

	register(window: BrowserWindow, name: string): void {
		if (this.child || this.isDisposed) { window.close(); return; }
		const lifetime = this.childLifetime.value = new DisposableStore();
		this.child = { window, name, ready: false, presented: false };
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
			if (!this.owner.isDestroyed()) this.owner.webContents.send(SESSIONS_ACTIVITY_BAR_WINDOW_VISIBILITY, { name, visible: false });
			window.off('closed', clear);
			contents.off('will-navigate', denyNavigation);
			contents.off('render-process-gone', clear);
			if (!window.isDestroyed()) window.close();
		}));
	}

	showWhenPlaced(name: string): void {
		if (this.child?.name !== name) return;
		this.child.ready = true;
		this.update();
	}

	private update(): void {
		const child = this.child;
		if (!child?.ready || child.window.isDestroyed() || this.owner.isDestroyed()) return;
		const eligible = this.owner.isVisible() && !this.owner.isMinimized() && !this.owner.isMaximized() && !this.owner.isFullScreen();
		const zoom = this.owner.webContents.getZoomFactor();
		const ownerBounds = this.owner.getBounds();
		const bounds = eligible ? getBounds(ownerBounds, screen.getDisplayMatching(ownerBounds).workArea, zoom) : undefined;
		const window = child.window;
		if (bounds) {
			if (window.webContents.getZoomFactor() !== zoom) window.webContents.setZoomFactor(zoom);
			const current = window.getBounds();
			if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) window.setBounds(bounds);
		}
		const visible = !!bounds;
		if (visible && !window.isVisible()) window.showInactive();
		else if (!visible && window.isVisible()) window.hide();
		if (child.presented !== visible) {
			child.presented = visible;
			this.owner.webContents.send(SESSIONS_ACTIVITY_BAR_WINDOW_VISIBILITY, { name: child.name, visible });
		}
	}
}

function getBounds(owner: Rectangle, workArea: Rectangle, zoom: number): Rectangle | undefined {
	const width = Math.round(sessionsActivityBarWidth * zoom);
	const x = owner.x - width - 8;
	const y = Math.max(workArea.y, owner.y + Math.round(SessionsWindowTitlebarHeight * zoom));
	const height = Math.min(owner.y + owner.height, workArea.y + workArea.height) - y;
	if (x < workArea.x || x + width > workArea.x + workArea.width || height < 120 * zoom) return undefined;
	return { x, y, width, height };
}
