import { release as osRelease } from 'node:os';
import { Emitter } from '../../../base/common/event.js';
import { DEFAULT_CUSTOM_TITLEBAR_HEIGHT, getMacOSWindowControlsPosition, type IAuxiliaryWindowStateEvent, type IWindowClientSizeEvent } from '../../window/common/window.js';
import type { BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails, WebContents } from 'electron';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { AuxiliaryWindow, type IAuxiliaryWindow } from './auxiliaryWindow.js';
import type { IAuxiliaryWindowsMainService } from './auxiliaryWindows.js';
import type { TitleBarStyleConfiguration } from '../../window/common/window.js';
import { resolveWindowTitleBarOptions, restoreWindowBounds } from '../../windows/electron-main/windowImpl.js';
import { validateWindowState, type IWindowDisplay } from '../../windows/electron-main/windowsStateHandler.js';
import { WindowMode, type IWindowBounds } from '../../window/electron-main/window.js';
import { WorkbenchState } from '../../workspace/common/workspace.js';

export class AuxiliaryWindowsMainService extends Disposable implements IAuxiliaryWindowsMainService {
	declare readonly _serviceBrand: undefined;
	private readonly stateChanged = this._register(new Emitter<{ readonly parentId: number; readonly event: IAuxiliaryWindowStateEvent; }>());
	readonly onDidChangeWindowState = this.stateChanged.event;
	private readonly clientSizeChanged = this._register(new Emitter<{ readonly parentId: number; readonly event: IWindowClientSizeEvent; }>());
	readonly onDidChangeWindowClientSize = this.clientSizeChanged.event;
	private readonly windows = this._register(new DisposableMap<number, AuxiliaryWindow>());
	private readonly listeners = this._register(new DisposableMap<number, DisposableStore>());

	constructor(
		private readonly resolveWindow: (webContents: WebContents) => BrowserWindow | null,
		private readonly findDisplay: (bounds: IWindowBounds) => IWindowDisplay | undefined,
	) {
		super();
	}

	public createWindow(details: HandlerDetails, titleBarStyle: TitleBarStyleConfiguration, zoomLevel = 0, alwaysOnTop = false): BrowserWindowConstructorOptions {
		this.assertNotDisposed();
		if (details.url !== 'about:blank') {
			throw new TypeError('Auxiliary windows require an empty same-origin document');
		}
		const features = new URLSearchParams(details.features.replaceAll(',', '&'));
		const options: BrowserWindowConstructorOptions = features.get('window-frame') === 'no'
			? { frame: false, transparent: features.get('window-transparent') === 'yes', skipTaskbar: true }
			: resolveWindowTitleBarOptions(titleBarStyle);
		const requestedZoom = features.get('window-zoom-level');
		const inheritedZoom = this.getFocusedWindow()?.win.webContents.getZoomLevel() ?? zoomLevel;
		const effectiveZoom = requestedZoom === null ? inheritedZoom : Number(requestedZoom);
		if (!Number.isFinite(effectiveZoom) || effectiveZoom < -8 || effectiveZoom > 8) throw new TypeError('Invalid auxiliary zoom level');
		options.webPreferences = { zoomFactor: 1.2 ** effectiveZoom };
		const requestedPin = features.get('window-always-on-top');
		if (requestedPin !== null && requestedPin !== 'yes' && requestedPin !== 'no') {
			throw new TypeError('Invalid auxiliary always-on-top state');
		}
		options.alwaysOnTop = requestedPin === null ? alwaysOnTop : requestedPin === 'yes';
		options.fullscreen = features.get('window-fullscreen') === 'yes';
		if (features.get('window-maximized') === 'yes') options.show = false;
		for (const key of ['x', 'y', 'left', 'top', 'width', 'height'] as const) {
			const value = features.get(key);
			if (value === null) {
				continue;
			}
			const number = Number(value);
			if (value.trim() === '' || !Number.isSafeInteger(number) || ((key === 'width' || key === 'height') && number <= 0)) {
				throw new TypeError(`Invalid auxiliary window ${key}`);
			}
			if (key === 'left') {
				options.x = number;
			} else if (key === 'top') {
				options.y = number;
			} else {
				options[key] = number;
			}
		}
		const { x, y, width, height } = options;
		if (x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
			const bounds = { x, y, width, height, mode: WindowMode.Normal };
			const display = this.findDisplay(bounds);
			if (display) {
				const placement = validateWindowState(bounds, [display], WorkbenchState.EMPTY);
				if (placement) {
					options.x = placement.x;
					options.y = placement.y;
					options.width = placement.width;
					options.height = placement.height;
				}
			}
		}
		return options;
	}

	public registerWindow(webContents: WebContents, parentId: number, options: Pick<BrowserWindowConstructorOptions, 'x' | 'y' | 'width' | 'height' | 'show' | 'frame' | 'titleBarOverlay'> = {}): IDisposable {
		this.assertNotDisposed();
		const window = this.resolveWindow(webContents);
		if (!window || window.isDestroyed()) {
			throw new Error('Auxiliary window closed before registration');
		}
		if (this.windows.has(window.id)) {
			throw new Error(`Auxiliary window ${window.id} is already registered`);
		}
		const { x, y, width, height } = options;
		if (process.platform === 'win32' && x !== undefined && y !== undefined && width !== undefined && height !== undefined) {
			// Constructor frame conversion can otherwise grow restored popups at fractional DPI.
			restoreWindowBounds(window, { x, y, width, height });
		}
		if (process.platform === 'darwin' && options.titleBarOverlay) {
			window.setWindowButtonPosition(getMacOSWindowControlsPosition(DEFAULT_CUSTOM_TITLEBAR_HEIGHT, osRelease()));
		}
		const parent = this.windows.get(parentId);
		const auxiliary = this.windows.set(window.id, new AuxiliaryWindow(window, parent?.parentId ?? parentId, options.frame === false && !options.titleBarOverlay));
		const resources = this.listeners.set(window.id, new DisposableStore());
		resources.add(auxiliary.onDidChangeState(() => {
			if (!window.isDestroyed()) this.stateChanged.fire({ parentId: auxiliary.parentId, event: { windowName: webContents.mainFrame.name, state: auxiliary.getState() } });
		}));
		resources.add(auxiliary.onDidChangeClientSize(size => {
			if (!webContents.isDestroyed()) this.clientSizeChanged.fire({
				parentId: auxiliary.parentId, event: { windowName: webContents.mainFrame.name, size },
			});
		}));
		// Only restored maximized popups are created with show:false by createWindow.
		if (options.show === false) {
			window.maximize();
			window.show();
		}
		const release = (): void => {
			if (this.windows.get(window.id) !== auxiliary) {
				return;
			}
			// Detach the close listener before forced destruction emits another close.
			this.listeners.deleteAndDispose(window.id);
			this.windows.deleteAndDispose(window.id);
		};
		window.on('closed', release);
		resources.add(toDisposable(() => window.off('closed', release)));
		webContents.on('render-process-gone', release);
		resources.add(toDisposable(() => {
			if (!webContents.isDestroyed()) {
				webContents.off('render-process-gone', release);
			}
		}));
		return toDisposable(release);
	}

	public getWindowByWebContents(webContents: WebContents): IAuxiliaryWindow | undefined {
		return this.getWindows().find(window => window.win.webContents === webContents);
	}

	public getFocusedWindow(): IAuxiliaryWindow | undefined {
		return this.getWindows().find(window => window.win.isFocused());
	}

	public getLastActiveWindow(): IAuxiliaryWindow | undefined {
		let lastActive: IAuxiliaryWindow | undefined;
		for (const window of this.getWindows()) {
			if (!lastActive || window.lastFocusTime > lastActive.lastFocusTime) {
				lastActive = window;
			}
		}
		return lastActive;
	}

	public getWindows(): readonly IAuxiliaryWindow[] {
		return [...this.windows].map(([, window]) => window).filter(window => !window.win.isDestroyed());
	}
}
