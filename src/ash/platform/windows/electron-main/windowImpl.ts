import { release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DeferredPromise } from '../../../base/common/async.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { isRecord } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';
import { Color } from '../../../base/common/color.js';
import type { IWindowControlsOptions, IWindowMaterialOptions, WindowMaterial } from '../../native/common/nativeHost.js';
import { WindowMaterialController, type IWindowMaterialHost } from './windowMaterial.js';
import { IThemeMainService } from '../../theme/electron-main/themeMainService.js';
import { IAuxiliaryWindowsMainService } from '../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { ILogService } from '../../log/common/log.js';
import { IDialogMainService } from '../../dialogs/electron-main/dialogMainService.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { Disposable, toDisposable, type DisposableStore, type IDisposable } from '../../../base/common/lifecycle.js';
import {
	WindowMode,
	WindowClientArea,
	LoadReason,
	type ILoadEvent,
	type ICodeWindow,
	type IWindowBounds,
	type IWindowState,
} from '../../window/electron-main/window.js';
import {
	WINDOW_MINIMUM_SIZE,
	WINDOW_ZOOM_CHANGED_CHANNEL,
	WINDOW_CLIENT_SIZE_CHANGED_CHANNEL,
	DEFAULT_CUSTOM_TITLEBAR_HEIGHT,
	getMacOSWindowControlsPosition,
	type IWindowClientSize,
	type TitleBarStyleConfiguration,
} from '../../window/common/window.js';
import {
	UNKNOWN_EMPTY_WINDOW_WORKSPACE,
	isSingleFolderWorkspaceIdentifier,
	isWorkspaceIdentifier,
	type IAnyWorkspaceIdentifier,
} from '../../workspace/common/workspace.js';

/** The Electron window options owned by the platform window policy. */
export interface IWindowConstructorOptions {
	show: boolean;
	backgroundColor?: string;
	vibrancy?: 'sidebar';
	x?: number;
	y?: number;
	width: number;
	height: number;
	minWidth: number;
	minHeight: number;
	frame?: boolean;
	titleBarStyle?: 'hidden';
	titleBarOverlay?: boolean | {
		readonly color: string;
		readonly symbolColor: string;
		readonly height: number;
	};
	webPreferences: IWindowWebPreferences;
}

/** The preload settings required by Ash's renderer boundary. */
export interface IWindowWebPreferences {
	contextIsolation: boolean;
	nodeIntegration: boolean;
	sandbox: boolean;
	preload: string;
	additionalArguments: string[];
}

export interface IWindowCreationOptions {
	/** Rebuilds the window's host resources without asking the old renderer to unload. */
	readonly reopen: () => Promise<void>;
	/** Allows the app to cancel a pending quit before its replacement starts services. */
	readonly onWillReopen?: () => void;
	/** Restore a retained native window before focusing its contents. */
	readonly onWillFocus?: () => void;
	readonly workspace?: IAnyWorkspaceIdentifier;
	readonly isSessionsWindow?: boolean;
	readonly state: IWindowState;
	readonly webPreferences: IWindowWebPreferences;
	readonly title: string;
	readonly titleBarStyle?: TitleBarStyleConfiguration;
	readonly backgroundColor?: string;
	readonly icon?: string;
	readonly tabbingIdentifier?: string;
}

export interface ICodeWindowHandle<TWindow = Electron.BrowserWindow> extends IWindowMaterialHost {
	readonly id: number;
	readonly webContents: IWindowMaterialHost['webContents'] & {
		focus(): void;
		on(event: 'will-prevent-unload' | 'zoom-changed', listener: () => void): unknown;
		off(event: 'will-prevent-unload' | 'zoom-changed', listener: () => void): unknown;
		on(
			event: 'render-process-gone',
			listener: (event: unknown, details: Electron.RenderProcessGoneDetails) => void,
		): unknown;
		off(
			event: 'render-process-gone',
			listener: (event: unknown, details: Electron.RenderProcessGoneDetails) => void,
		): unknown;
		on(
			event: 'did-fail-load',
			listener: (event: unknown, code: number, description: string, url: string, mainFrame: boolean) => void,
		): unknown;
		off(
			event: 'did-fail-load',
			listener: (event: unknown, code: number, description: string, url: string, mainFrame: boolean) => void,
		): unknown;
		isDestroyed(): boolean;
		getZoomLevel(): number;
		send(channel: string, ...args: unknown[]): void;
		on(
			event: 'did-start-navigation',
			listener: (event: unknown, url: string, inPlace: boolean, mainFrame: boolean) => void,
		): unknown;
		off(
			event: 'did-start-navigation',
			listener: (event: unknown, url: string, inPlace: boolean, mainFrame: boolean) => void,
		): unknown;
		reload(): void;
	};
	on(
		event: 'unresponsive' | 'responsive' | 'focus' | 'enter-full-screen' | 'leave-full-screen',
		listener: () => void,
	): unknown;
	off(
		event: 'unresponsive' | 'responsive' | 'focus' | 'enter-full-screen' | 'leave-full-screen',
		listener: () => void,
	): unknown;
	once(event: 'ready-to-show' | 'closed', listener: () => void): this;
	isMinimized(): boolean;
	restore(): void;
	focus(): void;
	close(): void;
	isFullScreen(): boolean;
	isMaximized(): boolean;
	getNormalBounds(): IWindowBounds;
	addTabbedWindow(window: TWindow): void;
	show(): void;
	getBounds(): IWindowBounds;
	setBounds(bounds: IWindowBounds): void;
	hookWindowMessage(message: number, callback: (wParam: Buffer, lParam: Buffer) => void): void;
	unhookWindowMessage(message: number): void;
	setTitleBarOverlay(colors: { color: string; symbolColor: string; height: number; }): void;
	setWindowButtonPosition(position: Electron.Point | null): void;
	maximize(): void;
	setFullScreen(fullscreen: boolean): void;
	loadURL(url: string): Promise<void>;
	loadFile(path: string): Promise<void>;
	destroy(): void;
}

// Network failures while the development host restarts can be retried. Other
// navigation errors must still reject the opening operation.
const developmentLoadErrors = new Set([-100, -101, -102, -103, -106, -324, -379]);

/** Owns one Electron window and all resources that end with it. */
export class CodeWindow<TWindow extends ICodeWindowHandle<TWindow>> extends Disposable implements ICodeWindow<TWindow> {
	public readonly win: TWindow;
	public readonly resources: DisposableStore;
	public openedWorkspace: IAnyWorkspaceIdentifier;
	private readonly documentReady = this._register(new Emitter<void>());
	public readonly onDidSignalReady = this.documentReady.event;
	private readonly documentLoading = this._register(new Emitter<ILoadEvent>());
	public readonly onWillLoad = this.documentLoading.event;
	private readonly closed = this._register(new Emitter<void>());
	public readonly onDidClose = this.closed.event;
	private readonly enteredFullScreen = this._register(new Emitter<void>());
	public readonly onDidEnterFullScreen = this.enteredFullScreen.event;
	private readonly leftFullScreen = this._register(new Emitter<void>());
	public readonly onDidLeaveFullScreen = this.leftFullScreen.event;
	private focusTime = performance.now();
	private readonly pendingMessages = new Set<{
		readonly channel: string;
		readonly args: unknown[];
		readonly token: CancellationToken;
		cancellation?: IDisposable;
	}>();
	private readiness = new DeferredPromise<void>();
	private documentLifetime = new DeferredPromise<void>();
	private readyState = false;
	private configuration: Parameters<ICodeWindow<TWindow>['load']>[0] | undefined;
	private loading: Promise<void> | undefined;
	private loadCancellation: AbortController | undefined;
	private reloading: Promise<void> | undefined;
	private errorPrompt: AbortController | undefined;
	private errorPromptTask: Promise<void> | undefined;
	private shutdownPrompt = false;
	private rendererGone = false;
	private preparedNavigation = false;
	private readonly controls: WindowControlsOverlay;
	private readonly hasWindowControlOverlay: boolean;
	private readonly auxiliaryControlHeights = new WeakMap<Electron.BrowserWindow, number>();
	private readonly material: WindowMaterialController;
	private readonly titleBarStyle: TitleBarStyleConfiguration;
	private readonly reopen: () => Promise<void>;
	private readonly onWillFocus?: () => void;
	private readonly clientArea: WindowClientArea;

	constructor(
		createWindow: (
			options: IWindowConstructorOptions & Pick<IWindowCreationOptions, 'title' | 'icon' | 'tabbingIdentifier'>,
		) => TWindow,
		options: IWindowCreationOptions,
		resources: DisposableStore,
		@ILogService private readonly logService: ILogService,
		@IDialogMainService private readonly dialogMainService: IDialogMainService<TWindow>,
		@ILifecycleMainService private readonly lifecycleMainService: ILifecycleMainService<TWindow>,
		@IThemeMainService themeMainService: IThemeMainService,
		@IAuxiliaryWindowsMainService private readonly auxiliaryWindowsMainService: IAuxiliaryWindowsMainService,
	) {
		super();
		this.titleBarStyle = options.titleBarStyle ?? 'custom';
		this.onWillFocus = options.onWillFocus;
		this.reopen = () => {
			options.onWillReopen?.();
			return options.reopen();
		};
		this.openedWorkspace = options.workspace ?? UNKNOWN_EMPTY_WINDOW_WORKSPACE;
		this.resources = this._register(resources);
		const scope = `${options.isSessionsWindow ? 'sessions' : 'workbench'}:${this.openedWorkspace.id}`;
		let backgroundColor: string;
		let windowOptions: IWindowConstructorOptions;
		try {
			backgroundColor = options.backgroundColor ?? themeMainService.getBackgroundColor(scope);
			windowOptions = resolveBrowserWindowOptions({
				state: options.state,
				webPreferences: options.webPreferences,
				titleBarStyle: options.titleBarStyle,
				isSessionsWindow: options.isSessionsWindow,
				backgroundColor,
			});
			this.win = createWindow({
				...windowOptions,
				show: false,
				title: options.title,
				icon: options.icon,
				tabbingIdentifier: options.tabbingIdentifier,
			});
			// Remove the full-window effect before first paint. WindowMaterialController
			// installs the actual sidebar only when the renderer requests it.
			if (windowOptions.vibrancy) this.win.setVibrancy(null);
		} catch (error) {
			this.dispose();
			throw error;
		}
		const window = this.win;
		this.material = this._register(new WindowMaterialController(window, backgroundColor, this.logService));
		this.clientArea = this._register(new WindowClientArea(window));
		this._register(this.clientArea.onDidChange(size => this.send(WINDOW_CLIENT_SIZE_CHANGED_CHANNEL, { size })));
		const overlay = windowOptions.titleBarOverlay;
		this.hasWindowControlOverlay = !!overlay;
		this.controls = new WindowControlsOverlay(colors => {
			if (typeof overlay === 'object') window.setTitleBarOverlay(colors);
		});
		this.controls.setTheme({
			backgroundColor,
			symbolColor: Color.fromHex(backgroundColor).isDarker() ? '#ffffff' : '#000000',
		});
		if (process.platform === 'darwin' && this.hasWindowControlOverlay) {
			this.updateWindowControls({ height: DEFAULT_CUSTOM_TITLEBAR_HEIGHT });
		}
		const { x, y, width, height } = options.state;
		if (process.platform === 'win32' && x !== undefined && y !== undefined) {
			// Windows may size the constructor frame using the primary display's DPI.
			// Apply the outer DIP rectangle on the created window's display before
			// placement tracking captures it or maximize/fullscreen changes its mode.
			restoreWindowBounds(window, { x, y, width, height });
		}
		window.once('ready-to-show', () => {
			if (window.isDestroyed()) return;
			applyWindowState(window, options.state);
			window.show();
		});
		const contents = window.webContents;
		const onFocus = (): void => {
			this.focusTime = performance.now();
		};
		const onEnterFullScreen = (): void => this.enteredFullScreen.fire();
		const onLeaveFullScreen = (): void => this.leftFullScreen.fire();
		const onZoom = (): void => {
			// Electron emits the wheel request before applying the resulting level.
			setImmediate(() => {
				if (!this.isDisposed && !window.isDestroyed() && !contents.isDestroyed()) {
					this.send(WINDOW_ZOOM_CHANGED_CHANNEL, contents.getZoomLevel());
				}
			});
		};
		window.on('focus', onFocus);
		window.on('enter-full-screen', onEnterFullScreen);
		window.on('leave-full-screen', onLeaveFullScreen);
		contents.on('zoom-changed', onZoom);
		const onNavigation = (_event: unknown, url: string, inPlace: boolean, mainFrame: boolean): void => {
			if (!mainFrame || inPlace) return;
			// The native buttons outlive the document that owned the dialog backdrop.
			this.controls.setDimmed(false);
			this.rendererGone = false;
			this.errorPrompt?.abort();
			this.errorPrompt = undefined;
			if (!this.preparedNavigation) {
				this.beginDocumentLoad(url === this.configuration?.url ? LoadReason.RELOAD : LoadReason.LOAD);
			}
			this.preparedNavigation = false;
		};
		const onGone = (_event: unknown, details: Electron.RenderProcessGoneDetails): void => {
			this.logService.error('window', 'Renderer process gone', {
				windowId: window.id,
				reason: details.reason,
				exitCode: details.exitCode,
			});
			this.rendererGone = true;
			this.resetReady();
			this.loadCancellation?.abort();
			this.errorPrompt?.abort();
			this.errorPrompt = undefined;
			// Before the first document is configured there is no entry to reopen.
			// Closing lets the in-flight opening fail and release its startup scope.
			if (!this.configuration) {
				this.logService.error('window', 'Renderer process gone before initial load', { windowId: window.id });
				window.destroy();
				return;
			}
			void this.reportWindowError(true);
		};
		const onUnresponsive = (): void => {
			void this.reportWindowError(false);
		};
		const onResponsive = (): void => {
			if (!this.rendererGone && !this.shutdownPrompt) {
				this.errorPrompt?.abort();
				this.errorPrompt = undefined;
			}
		};
		const onReload = (): void => {
			void this.reload().catch(error =>
				this.logService.error('window', 'Could not prepare window reload', error),
			);
		};
		const onFailedLoad = (
			_event: unknown,
			code: number,
			description: string,
			url: string,
			mainFrame: boolean,
		): void => {
			if (!mainFrame || code === -3) return;
			this.logService.error('window', 'Renderer navigation failed', {
				windowId: window.id,
				code,
				description,
				url,
			});
			const configuration = this.configuration;
			if (configuration?.useDevelopmentUrl && configuration.url === url && developmentLoadErrors.has(code)) {
				void this.load(configuration).catch(error =>
					this.logService.error('window', 'Renderer recovery failed', error),
				);
			}
		};
		contents.on('did-start-navigation', onNavigation);
		contents.on('render-process-gone', onGone);
		contents.on('will-prevent-unload', onReload);
		contents.on('did-fail-load', onFailedLoad);
		window.on('unresponsive', onUnresponsive);
		window.on('responsive', onResponsive);
		this._register(
			toDisposable(() => {
				this.loadCancellation?.abort();
				this.errorPrompt?.abort();
				void this.readiness.complete();
				void this.documentLifetime.complete();
				for (const message of this.pendingMessages) message.cancellation?.dispose();
				this.pendingMessages.clear();
				// Keep the original emitter: Electron drops window.webContents on close.
				if (!window.isDestroyed()) {
					contents.off('zoom-changed', onZoom);
					contents.off('did-start-navigation', onNavigation);
					contents.off('render-process-gone', onGone);
					contents.off('will-prevent-unload', onReload);
					contents.off('did-fail-load', onFailedLoad);
				}
				window.off('focus', onFocus);
				window.off('enter-full-screen', onEnterFullScreen);
				window.off('leave-full-screen', onLeaveFullScreen);
				window.off('unresponsive', onUnresponsive);
				window.off('responsive', onResponsive);
			}),
		);
		window.once('closed', () => {
			this.closed.fire();
			this.dispose();
		});
	}

	protected override disposeCore(): void {
		// Closing subscribers must run while the owner and its resource scope still
		// exist. This also covers explicit disposal after failed initialization.
		try {
			if (this.win && !this.win.isDestroyed()) this.win.destroy();
		} finally {
			super.disposeCore();
		}
	}

	public get id(): number {
		return this.win.id;
	}
	public get lastFocusTime(): number {
		return this.focusTime;
	}

	public focus(): void {
		if (this.isDisposed || this.win.isDestroyed()) return;
		this.onWillFocus?.();
		if (this.win.isMinimized()) this.win.restore();
		this.win.focus();
		// Selecting an OS window can retain a child WebContentsView as its responder.
		this.win.webContents.focus();
	}

	public close(): void {
		if (!this.isDisposed && !this.win.isDestroyed()) this.win.close();
	}

	public getBounds(): IWindowBounds {
		return this.win.getBounds();
	}
	public getClientSize(): IWindowClientSize | undefined {
		return this.clientArea.getSize();
	}
	public isFullScreen(): boolean {
		return this.win.isFullScreen();
	}

	public serializeWindowState(): IWindowState & IWindowBounds {
		return {
			...this.win.getNormalBounds(),
			mode: this.isFullScreen()
				? WindowMode.Fullscreen
				: this.win.isMaximized()
					? WindowMode.Maximized
					: WindowMode.Normal,
		};
	}

	public addTabbedWindow(window: ICodeWindow<TWindow>): void {
		if (window.win.isDestroyed()) return;
		if (this.isDisposed || this.win.isDestroyed()) {
			window.close();
			return;
		}
		this.win.addTabbedWindow(window.win);
	}

	public send(channel: string, ...args: unknown[]): void {
		if (this.isDisposed || this.win.isDestroyed()) return;
		try {
			if (!this.win.webContents.isDestroyed()) this.win.webContents.send(channel, ...args);
		} catch (error) {
			this.logService.error('window', 'Could not send renderer message', { windowId: this.id, channel, error });
		}
	}

	public sendWhenReady(channel: string, token: CancellationToken, ...args: unknown[]): void {
		if (this.isDisposed || this.win.isDestroyed() || token.isCancellationRequested) return;
		if (this.isReady) {
			this.send(channel, ...args);
			return;
		}
		const message: { channel: string; args: unknown[]; token: CancellationToken; cancellation?: IDisposable; } = {
			channel,
			args,
			token,
		};
		this.pendingMessages.add(message);
		message.cancellation = token.onCancellationRequested(() => {
			this.pendingMessages.delete(message);
			message.cancellation?.dispose();
		});
	}

	public get whenClosedOrLoaded(): Promise<void> {
		return this.documentLifetime.p;
	}

	public get isReady(): boolean {
		return this.readyState && !this.isDisposed && !this.win.isDestroyed();
	}

	public async ready(): Promise<this> {
		while (!this.isDisposed && !this.win.isDestroyed()) {
			const readiness = this.readiness;
			await readiness.p;
			if (this.isReady && readiness === this.readiness) return this;
		}
		throw new Error('Window closed before its renderer was ready');
	}

	public setReady(): void {
		this.assertNotDisposed();
		if (this.isReady) return;
		this.readyState = true;
		void this.readiness.complete();
		this.documentReady.fire();
		// A ready listener may synchronously navigate or close the window. Leave
		// remaining messages queued for the next ready document in that case.
		for (const message of this.pendingMessages) {
			if (!this.isReady) break;
			this.pendingMessages.delete(message);
			message.cancellation?.dispose();
			if (!message.token.isCancellationRequested) this.send(message.channel, ...message.args);
		}
	}

	private resetReady(): void {
		this.material.apply(null);
		void this.readiness.complete();
		this.readiness = new DeferredPromise<void>();
		this.readyState = false;
		void this.documentLifetime.complete();
		this.documentLifetime = new DeferredPromise<void>();
	}

	private beginDocumentLoad(reason: LoadReason): void {
		this.resetReady();
		const workspace = this.openedWorkspace;
		this.documentLoading.fire({
			workspace:
				isWorkspaceIdentifier(workspace) || isSingleFolderWorkspaceIdentifier(workspace)
					? workspace
					: undefined,
			reason,
		});
	}

	public load(configuration: Parameters<ICodeWindow<TWindow>['load']>[0]): Promise<void> {
		this.assertNotDisposed();
		if (this.loading && !this.loadCancellation?.signal.aborted && this.configuration?.url === configuration.url)
			return this.loading;
		this.loadCancellation?.abort();
		const cancellation = new AbortController();
		this.loadCancellation = cancellation;
		const reason = !this.configuration
			? LoadReason.INITIAL
			: this.configuration.url === configuration.url
				? LoadReason.RELOAD
				: LoadReason.LOAD;
		this.configuration = { ...configuration };
		this.rendererGone = false;
		this.preparedNavigation = true;
		this.beginDocumentLoad(reason);
		// Publish before navigation can synchronously emit did-fail-load. Startup
		// and recovery of the same document must share one operation.
		const loading = Promise.resolve()
			.then(async () => {
				if (!configuration.useDevelopmentUrl) {
					if (cancellation.signal.aborted) return;
					// Load the exact URL registered with the IPC gates. loadFile uses different
					// escaping for Windows short paths ("~" versus "%7E") and rejects a trusted renderer.
					await this.win.loadURL(configuration.url);
					return;
				}
				let waiting = false;
				while (!cancellation.signal.aborted) {
					let available = false;
					try {
						// A listening HMR socket does not imply the HTML is available.
						const response = await fetch(configuration.url, {
							redirect: 'error',
							signal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(2_000)]),
						});
						available = response.ok;
						await response.body?.cancel();
					} catch {
						if (cancellation.signal.aborted) return;
					}
					if (available && !cancellation.signal.aborted) {
						try {
							await this.win.loadURL(configuration.url);
							return;
						} catch (error) {
							if (cancellation.signal.aborted) return;
							if (
								!isRecord(error) ||
								typeof error.errno !== 'number' ||
								!developmentLoadErrors.has(error.errno)
							)
								throw error;
						}
					}
					if (!waiting) {
						this.logService.warn('window', 'Waiting for development renderer', {
							windowId: this.win.id,
							url: configuration.url,
						});
						waiting = true;
					}
					await delay(500, undefined, { signal: cancellation.signal });
				}
			})
			.catch(error => {
				if (!cancellation.signal.aborted) throw error;
			});
		this.loading = loading;
		const complete = (): void => {
			if (this.loading === loading) this.loading = undefined;
		};
		void loading.then(complete, complete);
		return loading;
	}

	public reload(): Promise<void> {
		this.assertNotDisposed();
		if (this.reloading) return this.reloading;
		// Start the handshake in the Electron event turn. Deferring this step
		// lets Chromium's beforeunload decision race the owning Main process.
		const reloading = this.lifecycleMainService.unload(this.win, 'reload').then(accepted => {
			if (accepted && !this.isDisposed && !this.win.isDestroyed()) {
				this.rendererGone = false;
				this.preparedNavigation = true;
				this.beginDocumentLoad(LoadReason.RELOAD);
				this.win.webContents.reload();
			}
		});
		this.reloading = reloading;
		const complete = (): void => {
			this.reloading = undefined;
		};
		void reloading.then(complete, complete);
		return reloading;
	}

	public setBackgroundColor(color: string): void {
		this.assertNotDisposed();
		this.material.setBackgroundColor(color);
	}

	public setWindowMaterial(options: IWindowMaterialOptions | null): WindowMaterial {
		this.assertNotDisposed();
		return this.material.apply(options);
	}

	public updateWindowControls(options: IWindowControlsOptions): void {
		this.assertNotDisposed();
		if (options.windowName !== undefined) {
			const auxiliary = this.auxiliaryWindowsMainService.getWindows().find(
				candidate => candidate.parentId === this.win.id && !candidate.frameless && candidate.win.webContents.mainFrame.name === options.windowName,
			);
			if (!auxiliary) return;
			if (process.platform === 'darwin') {
				if (this.hasWindowControlOverlay && options.height !== undefined) {
					auxiliary.win.setWindowButtonPosition(getMacOSWindowControlsPosition(options.height, release(), options.horizontalInset));
				}
				return;
			}
			if (options.height !== undefined) this.auxiliaryControlHeights.set(auxiliary.win, options.height);
			const theme = this.controls.currentTheme;
			const color = options.backgroundColor ?? theme?.backgroundColor;
			const symbolColor = options.foregroundColor ?? theme?.symbolColor;
			if (this.hasWindowControlOverlay && color && symbolColor) {
				const height = Math.max(1, (this.auxiliaryControlHeights.get(auxiliary.win) ?? DEFAULT_CUSTOM_TITLEBAR_HEIGHT) - 1);
				auxiliary.win.setTitleBarOverlay({ color, symbolColor, height });
			}
			return;
		}
		if (process.platform === 'darwin') {
			if (this.hasWindowControlOverlay && options.height !== undefined) {
				this.win.setWindowButtonPosition(getMacOSWindowControlsPosition(options.height, release(), options.horizontalInset));
			}
			return;
		}
		if (options.height !== undefined) this.controls.setHeight(options.height);
		if (
			options.backgroundColor !== undefined ||
			options.foregroundColor !== undefined ||
			options.backdropColor !== undefined
		) {
			const theme = this.controls.setTheme({
				...(options.backgroundColor !== undefined ? { backgroundColor: options.backgroundColor } : {}),
				...(options.foregroundColor !== undefined ? { symbolColor: options.foregroundColor } : {}),
				...(options.backdropColor !== undefined ? { backdropColor: options.backdropColor } : {}),
			});
			const overlay = resolveWindowTitleBarOptions(
				this.titleBarStyle,
				process.platform,
				theme.backgroundColor,
			).titleBarOverlay;
			if (typeof overlay === 'object') {
				// Detached editors share the palette, but their modal backdrop belongs
				// to their own window and must not inherit this window's dim state.
				for (const auxiliary of this.auxiliaryWindowsMainService.getWindows()) {
					if (auxiliary.parentId === this.win.id && !auxiliary.frameless) {
						const height = Math.max(1, (this.auxiliaryControlHeights.get(auxiliary.win) ?? DEFAULT_CUSTOM_TITLEBAR_HEIGHT) - 1);
						auxiliary.win.setTitleBarOverlay({ color: theme.backgroundColor, symbolColor: theme.symbolColor, height });
					}
				}
			}
		}
		if (options.dimmed !== undefined) this.controls.setDimmed(options.dimmed);
	}

	public reportWindowError(gone: boolean, shutdownSignal?: AbortSignal): Promise<void> {
		if (this.isDisposed || shutdownSignal?.aborted) return Promise.resolve();
		this.onWillFocus?.();
		if (this.errorPrompt) {
			if (!shutdownSignal) return this.errorPromptTask!;
			const prompt = this.errorPrompt;
			this.shutdownPrompt = true;
			const cancel = (): void => prompt.abort();
			shutdownSignal.addEventListener('abort', cancel, { once: true });
			return this.errorPromptTask!.finally(() => shutdownSignal.removeEventListener('abort', cancel));
		}
		if (!gone)
			this.logService.error('window', 'Window is unresponsive', {
				windowId: this.win.id,
				source: shutdownSignal ? 'shutdown-timeout' : 'renderer-unresponsive',
			});
		const prompt = new AbortController();
		this.errorPrompt = prompt;
		this.shutdownPrompt = shutdownSignal !== undefined;
		const cancel = (): void => prompt.abort();
		shutdownSignal?.addEventListener('abort', cancel, { once: true });
		const task = this.dialogMainService
			.showMessageBox(
				{
					type: 'warning',
					message: gone
						? localize('window.rendererGone', 'The window closed unexpectedly.')
						: localize('window.unresponsive', 'The window is not responding.'),
					detail: gone
						? localize('window.recoveryDetail', 'Reopen the window to continue, or close it.')
						: localize(
							'window.waitRecoveryDetail',
							'You can keep waiting, reopen the window, or close it. Reopening or closing may lose changes that have not been backed up.',
						),
					buttons: gone
						? [localize('window.reopen', 'Reopen'), localize('window.close', 'Close')]
						: [
							localize('window.reopen', 'Reopen'),
							localize('window.close', 'Close'),
							localize('window.keepWaiting', 'Keep Waiting'),
						],
					defaultId: gone ? 0 : 2,
					cancelId: gone ? 1 : 2,
					noLink: true,
					signal: prompt.signal,
				},
				this.win,
			)
			.then(async result => {
				// Recovery and close invalidate an already visible dialog's result too.
				if (prompt.signal.aborted || this.isDisposed) return;
				if (result.response === 0) {
					await this.reopen();
					if (!this.win.isDestroyed()) this.win.destroy();
				} else if (result.response === 1) {
					this.win.destroy();
				}
			})
			.catch(error => this.logService.error('window', 'Window recovery failed', error))
			.finally(() => {
				shutdownSignal?.removeEventListener('abort', cancel);
				if (this.errorPrompt === prompt) {
					this.errorPrompt = undefined;
					this.errorPromptTask = undefined;
					this.shutdownPrompt = false;
				}
			});
		this.errorPromptTask = task;
		return task;
	}
}

/** Inputs required to resolve one main-window constructor policy. */
export interface IResolveBrowserWindowOptions {
	readonly state: IWindowState;
	readonly webPreferences: IWindowWebPreferences;
	readonly titleBarStyle?: TitleBarStyleConfiguration;
	readonly isSessionsWindow?: boolean;
	readonly platform?: NodeJS.Platform;
	readonly backgroundColor?: string;
}

/** Produces Electron options from window state and Ash's fixed host policy. */
export function resolveBrowserWindowOptions({
	state,
	webPreferences,
	titleBarStyle = 'custom',
	isSessionsWindow = false,
	platform = process.platform,
	backgroundColor,
}: IResolveBrowserWindowOptions): IWindowConstructorOptions {
	const browserWindowOptions: IWindowConstructorOptions = {
		show: state.mode === WindowMode.Normal,
		...(backgroundColor ? { backgroundColor } : {}),
		// Electron chooses a translucent compositor at window creation. Clearing the
		// background later on an opaque one lets backdrop filters accumulate on repaint.
		...(platform === 'darwin' && isSessionsWindow ? { vibrancy: 'sidebar' } : {}),
		x: state.x,
		y: state.y,
		width: state.width,
		height: state.height,
		minWidth: Math.min(WINDOW_MINIMUM_SIZE.width, state.workArea?.width ?? WINDOW_MINIMUM_SIZE.width),
		minHeight: Math.min(WINDOW_MINIMUM_SIZE.height, state.workArea?.height ?? WINDOW_MINIMUM_SIZE.height),
		webPreferences,
	};

	return { ...browserWindowOptions, ...resolveWindowTitleBarOptions(titleBarStyle, platform, backgroundColor) };
}

/** Applies saved outer DIP bounds after Windows has selected the window's display. */
export function restoreWindowBounds(window: { setBounds(bounds: IWindowBounds): void; getBounds(): IWindowBounds; }, bounds: IWindowBounds): void {
	let requestedWidth = bounds.width;
	let requestedHeight = bounds.height;
	for (let attempt = 0; attempt < 4; attempt++) {
		window.setBounds({ ...bounds, width: requestedWidth, height: requestedHeight });
		const actual = window.getBounds();
		if (actual.width === bounds.width && actual.height === bounds.height) break;
		// Fractional DPI can map adjacent DIP requests to the same outer size.
		// Accumulate corrections across that plateau, bounded for OS size constraints.
		requestedWidth -= actual.width - bounds.width;
		requestedHeight -= actual.height - bounds.height;
		if (requestedWidth <= 0 || requestedHeight <= 0) break;
	}
}

/** Main and auxiliary windows use the same frame and window-controls policy. */
export function resolveWindowTitleBarOptions(
	titleBarStyle: TitleBarStyleConfiguration,
	platform: NodeJS.Platform = process.platform,
	backgroundColor?: string,
): Pick<IWindowConstructorOptions, 'frame' | 'titleBarStyle' | 'titleBarOverlay'> {
	const options: ReturnType<typeof resolveWindowTitleBarOptions> = {};
	if (titleBarStyle === 'system') return options;

	if (platform === 'win32' || platform === 'linux') {
		// Without a supplied startup theme, match Electron's default window background.
		const controlBackground = backgroundColor ?? Color.Format.CSS.formatHex(Color.white);
		options.frame = false;
		options.titleBarStyle = 'hidden';
		options.titleBarOverlay = {
			color: controlBackground,
			symbolColor: Color.fromHex(controlBackground).isDarker() ? '#ffffff' : '#000000',
			// Leave the renderer's bottom separator visible beneath the native controls.
			height: DEFAULT_CUSTOM_TITLEBAR_HEIGHT - 1,
		};
	} else if (platform === 'darwin') {
		options.titleBarStyle = 'hidden';
		options.titleBarOverlay = true;
	}

	return options;
}

interface IWindowControlsTheme {
	readonly backgroundColor: string;
	readonly symbolColor: string;
	readonly backdropColor: string;
}

/** Keeps Electron's window controls in step with the titlebar height, theme and modal backdrop. */
export class WindowControlsOverlay {
	private theme: IWindowControlsTheme | undefined;
	private dimmed = false;

	constructor(
		private readonly apply: (colors: { color: string; symbolColor: string; height: number; }) => void,
		private height = DEFAULT_CUSTOM_TITLEBAR_HEIGHT,
	) { }

	get currentTheme(): IWindowControlsTheme | undefined {
		return this.theme;
	}

	setHeight(height: number): void {
		if (this.height === height) return;
		this.height = height;
		this.update();
	}

	setTheme(theme: Partial<IWindowControlsTheme>): IWindowControlsTheme {
		this.theme = { backgroundColor: '#000000', symbolColor: '#ffffff', backdropColor: '#00000000', ...this.theme, ...theme };
		this.update();
		return this.theme;
	}

	setDimmed(dimmed: boolean): void {
		if (this.dimmed === dimmed) return;
		this.dimmed = dimmed;
		this.update();
	}

	private update(): void {
		if (!this.theme) return;
		const { backgroundColor, symbolColor, backdropColor } = this.theme;
		const backdrop = Color.fromHex(backdropColor);
		this.apply({
			color: this.dimmed ? Color.Format.CSS.formatHex(backdrop.flatten(Color.fromHex(backgroundColor))) : backgroundColor,
			// An opaque high-contrast backdrop must not erase the window buttons.
			symbolColor: this.dimmed && !backdrop.isOpaque() ? Color.Format.CSS.formatHex(backdrop.flatten(Color.fromHex(symbolColor))) : symbolColor,
			height: Math.max(1, this.height - 1),
		});
	}
}

/** A BrowserWindow-like target that can receive a restored non-normal mode. */
export interface IWindowStateTarget {
	maximize(): void;
	setFullScreen(fullscreen: boolean): void;
}

/** Applies the mode that cannot be represented by constructor bounds alone. */
export function applyWindowState(
	target: IWindowStateTarget,
	state: IWindowState,
): void {
	if (state.mode === WindowMode.Maximized) {
		target.maximize();
	} else if (state.mode === WindowMode.Fullscreen) {
		target.setFullScreen(true);
	}
}
