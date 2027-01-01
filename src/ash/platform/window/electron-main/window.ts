import { join } from 'node:path';
import koffi from 'koffi';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Lazy } from '../../../base/common/lazy.js';
import { AbstractDisposable, Disposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import type { IWindowControlsOptions, IWindowMaterialOptions, WindowMaterial } from '../../native/common/nativeHost.js';
import { type IAnyWorkspaceIdentifier, type IWorkspace, type IWorkspaceIdentifier, type ISingleFolderWorkspaceIdentifier, workspaceFromIdentifier } from '../../workspace/common/workspace.js';
import {
	DEFAULT_EMPTY_WINDOW_SIZE,
	DEFAULT_WORKSPACE_WINDOW_SIZE,
	type IWindowClientSize,
} from '../common/window.js';
import {
	WorkbenchState,
} from '../../workspace/common/workspace.js';

export const WindowMode = {
	Normal: 'normal',
	Maximized: 'maximized',
	Fullscreen: 'fullscreen',
} as const;

/** Stable string values used by runtime and persisted window state. */
export type WindowMode = typeof WindowMode[keyof typeof WindowMode];

/** A complete operating-system window rectangle. */
export interface IWindowBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export const enum LoadReason {
	INITIAL = 1,
	LOAD,
	RELOAD,
}

export interface ILoadEvent {
	readonly workspace: IWorkspaceIdentifier | ISingleFolderWorkspaceIdentifier | undefined;
	readonly reason: LoadReason;
}

/** One window owns its current document and the readiness of that document. */
export interface ICodeWindow<TWindow = Electron.BrowserWindow> extends IDisposable {
	readonly win: TWindow;
	readonly id: number;
	readonly lastFocusTime: number;
	readonly onDidClose: Event<void>;
	readonly onDidEnterFullScreen: Event<void>;
	readonly onDidLeaveFullScreen: Event<void>;
	readonly openedWorkspace: IAnyWorkspaceIdentifier;
	readonly onDidSignalReady: Event<void>;
	readonly onWillLoad: Event<ILoadEvent>;
	readonly isReady: boolean;
	readonly whenClosedOrLoaded: Promise<void>;
	focus(): void;
	close(): void;
	getBounds(): IWindowBounds;
	getClientSize(): IWindowClientSize | undefined;
	isFullScreen(): boolean;
	serializeWindowState(): IWindowState & IWindowBounds;
	addTabbedWindow(window: ICodeWindow<TWindow>): void;
	send(channel: string, ...args: unknown[]): void;
	sendWhenReady(channel: string, token: CancellationToken, ...args: unknown[]): void;
	ready(): Promise<ICodeWindow<TWindow>>;
	setReady(): void;
	load(configuration: { readonly file: string; readonly url: string; readonly useDevelopmentUrl: boolean; }): Promise<void>;
	reload(): Promise<void>;
	reportWindowError(gone: boolean, shutdownSignal?: AbortSignal): Promise<void>;
	setBackgroundColor(color: string): void;
	setWindowMaterial(options: IWindowMaterialOptions | null): WindowMaterial;
	updateWindowControls(options: IWindowControlsOptions): void;
}

type NativeWindow = Pick<Electron.BrowserWindow, 'getNativeWindowHandle'>;

/** Electron returns an HWND on Windows and the content NSView on macOS. */
function readNativeWindowHandle(window: NativeWindow): number | bigint {
	const handle = window.getNativeWindowHandle();
	if (process.platform === 'win32' && handle.byteLength === 4) return handle.readUInt32LE();
	if (handle.byteLength !== 8) throw new TypeError('Invalid native window handle');
	const address = handle.readBigUInt64LE();
	if (!address && process.platform === 'darwin') throw new TypeError('Missing macOS window view');
	return address;
}

type Win32ClientWindow = NativeWindow & Pick<Electron.BrowserWindow, 'hookWindowMessage' | 'unhookWindowMessage' | 'isDestroyed'>;

let getClientRect: ((handle: number | bigint, rect: { left: number; top: number; right: number; bottom: number; }) => number) | undefined;

/** Owns the physical client size of one HWND, independently of Electron's rounded DIP bounds. */
export class WindowClientArea extends Disposable {
	private current: IWindowClientSize | undefined;
	private readonly changed = this._register(new Emitter<IWindowClientSize>());
	readonly onDidChange = this.changed.event;

	constructor(private readonly window: Win32ClientWindow) {
		super();
		if (process.platform !== 'win32') return;
		const wmSize = 0x0005;
		const sizeMinimized = 1;
		let pending: ReturnType<typeof setImmediate> | undefined;
		window.hookWindowMessage(wmSize, (wParam, lParam) => {
			if (wParam.byteLength < 4 || lParam.byteLength < 4 || wParam.readUInt32LE(0) === sizeMinimized) return;
			const width = lParam.readUInt16LE(0);
			const height = lParam.readUInt16LE(2);
			if (!width || !height || (this.current?.width === width && this.current.height === height)) return;
			this.current = { width, height };
			pending ??= setImmediate(() => {
				pending = undefined;
				if (!this.isDisposed && !window.isDestroyed()) this.changed.fire(this.current!);
			});
		});
		this._register(toDisposable(() => {
			if (pending !== undefined) clearImmediate(pending);
			if (!window.isDestroyed()) window.unhookWindowMessage(wmSize);
		}));
	}

	getSize(): IWindowClientSize | undefined {
		if (process.platform !== 'win32' || this.isDisposed || this.window.isDestroyed()) return undefined;
		if (this.current) return this.current;
		// A newly registered popup may have received its first WM_SIZE before the hook.
		const address = readNativeWindowHandle(this.window);
		if (!address) return undefined;
		if (!getClientRect) {
			const user32 = koffi.load(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'user32.dll'));
			const rect = koffi.struct({ left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
			getClientRect = user32.func('__stdcall', 'GetClientRect', 'int32_t', ['uintptr_t', koffi.out(koffi.pointer(rect))]);
		}
		const rect = { left: 0, top: 0, right: 0, bottom: 0 };
		if (getClientRect(address, rect) && rect.right > 0 && rect.bottom > 0) {
			this.current = { width: rect.right, height: rect.bottom };
		}
		return this.current;
	}
}

// Only bindings have process lifetime. Each window owns its views and pending work.
const objc = new Lazy(() => {
	const library = koffi.load('/usr/lib/libobjc.A.dylib');
	return {
		library,
		getClass: library.func('void *objc_getClass(const char *name)'),
		selector: library.func('void *sel_registerName(const char *name)'),
		object: library.func('void *objc_msgSend(void *receiver, void *selector)'),
	};
});

const macActivation = new Lazy(() => {
	const { library, getClass, selector } = objc.value;
	return {
		object: getClass('NSObject'),
		window: selector('window'),
		makeMainWindow: selector('makeMainWindow'),
		perform: selector('performSelector:withObject:afterDelay:'),
		cancel: selector('cancelPreviousPerformRequestsWithTarget:selector:object:'),
		sendDelayed: library.func('void objc_msgSend(void *receiver, void *selector, void *action, void *object, double delay)'),
		sendCancel: library.func('void objc_msgSend(void *receiver, void *selector, void *target, void *action, void *object)'),
	};
});

/** Keep the document main while its menu owns key-window input. */
export function scheduleMacMainWindowRestore(parent: Electron.BrowserWindow): IDisposable {
	if (process.platform !== 'darwin' || parent.isDestroyed() || !parent.isVisible()) return Disposable.None;
	const bindings = macActivation.value;
	const window = objc.value.object(readNativeWindowHandle(parent), bindings.window);
	if (!window) throw new Error('macOS window view is detached');
	// makeMainWindow synchronously emits Electron/JavaScript notifications. Koffi
	// forbids that reentry while its native call is active. Cocoa performs this
	// selector in the next run-loop cycle, after the FFI stack has unwound.
	bindings.sendDelayed(window, bindings.perform, bindings.makeMainWindow, null, 0);
	return toDisposable(() => {
		if (!parent.isDestroyed()) bindings.sendCancel(bindings.object, bindings.cancel, window, bindings.makeMainWindow, null);
	});
}

const macSidebar = new Lazy(() => {
	const { library, getClass } = objc.value;
	const rect = koffi.struct({ x: 'double', y: 'double', width: 'double', height: 'double' });
	return {
		view: getClass('NSView'),
		visualEffectView: getClass('NSVisualEffectView'),
		viewController: getClass('NSViewController'),
		splitController: getClass('NSSplitViewController'),
		splitItem: getClass('NSSplitViewItem'),
		color: getClass('NSColor'),
		appearance: getClass('NSAppearance'),
		string: getClass('NSString'),
		stringWithUTF8: library.func('void *objc_msgSend(void *receiver, void *selector, const char *text)'),
		objectWithArgument: library.func('void *objc_msgSend(void *receiver, void *selector, void *argument)'),
		srgb: library.func('void *objc_msgSend(void *receiver, void *selector, double r, double g, double b, double a)'),
		send: library.func('void objc_msgSend(void *receiver, void *selector)'),
		setObject: library.func('void objc_msgSend(void *receiver, void *selector, void *object)'),
		setBool: library.func('void objc_msgSend(void *receiver, void *selector, bool value)'),
		setLong: library.func('void objc_msgSend(void *receiver, void *selector, long value)'),
		setMask: library.func('void objc_msgSend(void *receiver, void *selector, uintptr_t mask)'),
		setThickness: library.func('void objc_msgSend(void *receiver, void *selector, double thickness)'),
		setFrame: library.func('objc_msgSend', 'void', ['void *', 'void *', rect]),
		insert: library.func('void objc_msgSend(void *receiver, void *selector, void *view, long order, void *relativeTo)'),
	};
});

export interface IMacWindowSidebar extends IDisposable {
	layout(width: number, height: number, dark: boolean, backgroundGray: number): void;
}

/** Let AppKit render a sidebar behind Chromium, which owns all input and accessibility. */
export function createMacWindowSidebar(window: NativeWindow): IMacWindowSidebar | undefined {
	if (process.platform !== 'darwin') return undefined;
	const kit = macSidebar.value;
	if (!kit.visualEffectView || !kit.splitController || !kit.splitItem) return undefined;
	const content = readNativeWindowHandle(window);
	const { selector, object } = objc.value;
	// Insert inside contentView (BridgedContentView), never its NSThemeFrame superview;
	// adding a subview to NSThemeFrame tears down NSTitlebarContainerView and strands
	// the traffic lights. Electron keeps NSVisualEffectView subviews below Chromium's
	// views even when DevTools docks or child WebContentsViews are attached.
	const host = object(kit.visualEffectView, selector('new'));
	const controller = object(kit.splitController, selector('new'));
	const child = object(kit.viewController, selector('new'));
	const view = object(kit.view, selector('new'));
	try {
		if (!host || !controller || !child || !view) throw new Error('Could not create AppKit sidebar');
		kit.setLong(host, selector('setBlendingMode:'), 1); // NSVisualEffectBlendingModeWithinWindow
		kit.setLong(host, selector('setState:'), 2); // NSVisualEffectStateInactive
		kit.setMask(host, selector('setAutoresizingMask:'), 16); // NSViewHeightSizable
		kit.setObject(child, selector('setView:'), view);
		const item = kit.objectWithArgument(kit.splitItem, selector('sidebarWithViewController:'), child);
		const backing = object(controller, selector('view'));
		if (!item || !backing) throw new Error('Could not create AppKit sidebar item');
		// The workbench owns the divider. Let the single item fill even narrow or zoomed frames.
		const unspecifiedDimension = -1; // NSSplitViewItemUnspecifiedDimension
		kit.setBool(item, selector('setCanCollapse:'), false);
		kit.setThickness(item, selector('setMinimumThickness:'), unspecifiedDimension);
		kit.setThickness(item, selector('setMaximumThickness:'), unspecifiedDimension);
		kit.setObject(controller, selector('addSplitViewItem:'), item);
		kit.setBool(backing, selector('setWantsLayer:'), true);
		kit.setMask(backing, selector('setAutoresizingMask:'), 18); // NSViewWidthSizable | NSViewHeightSizable
		kit.setObject(host, selector('addSubview:'), backing);
		kit.insert(content, selector('addSubview:positioned:relativeTo:'), host, -1, null);
		return new MacWindowSidebar(host, controller, backing);
	} catch (error) {
		if (host) kit.send(host, selector('release'));
		if (controller) kit.send(controller, selector('release'));
		throw error;
	} finally {
		// The split controller retains the item and its child controller and view.
		if (view) kit.send(view, selector('release'));
		if (child) kit.send(child, selector('release'));
	}
}

class MacWindowSidebar extends AbstractDisposable implements IMacWindowSidebar {
	private darkMode: boolean | undefined;
	private backgroundGray: number | undefined;

	constructor(private readonly host: bigint, private readonly controller: bigint, private readonly backing: bigint) { super(); }

	layout(width: number, height: number, dark: boolean, backgroundGray: number): void {
		this.assertNotDisposed();
		const { selector, object } = objc.value;
		const kit = macSidebar.value;
		if (this.darkMode !== dark) {
			const name = kit.stringWithUTF8(kit.string, selector('stringWithUTF8String:'), dark ? 'NSAppearanceNameDarkAqua' : 'NSAppearanceNameAqua');
			kit.setObject(this.backing, selector('setAppearance:'), kit.objectWithArgument(kit.appearance, selector('appearanceNamed:'), name));
			this.darkMode = dark;
		}
		if (this.backgroundGray !== backgroundGray) {
			const gray = backgroundGray / 255;
			const color = kit.srgb(kit.color, selector('colorWithSRGBRed:green:blue:alpha:'), gray, gray, gray, 1);
			kit.setObject(object(this.backing, selector('layer')), selector('setBackgroundColor:'), object(color, selector('CGColor')));
			this.backgroundGray = backgroundGray;
		}
		const frame = { x: 0, y: 0, width, height };
		kit.setFrame(this.host, selector('setFrame:'), frame);
		kit.setFrame(this.backing, selector('setFrame:'), frame);
	}

	protected disposeCore(): void {
		const { selector } = objc.value;
		macSidebar.value.send(this.host, selector('removeFromSuperview'));
		macSidebar.value.send(this.host, selector('release'));
		macSidebar.value.send(this.controller, selector('release'));
	}
}

/**
 * Runtime state used to create and restore an Electron window.
 *
 * A default state may omit its position so the operating system can choose it.
 * Restored states contain both `x` and `y` after validation.
 */
export interface IWindowState {
	readonly mode: WindowMode;
	readonly width: number;
	readonly height: number;
	readonly x?: number;
	readonly y?: number;
	readonly displayId?: number;
	/** Display work area in DIP units when the normal window bounds were captured. */
	readonly workArea?: IWindowBounds;
}

/** Returns a fresh default state sized for the requested workbench state. */
export function defaultWindowState(
	workbenchState: WorkbenchState,
	mode: WindowMode = WindowMode.Normal,
): IWindowState {
	const size = workbenchState === WorkbenchState.EMPTY
		? DEFAULT_EMPTY_WINDOW_SIZE
		: DEFAULT_WORKSPACE_WINDOW_SIZE;

	return {
		mode,
		width: size.width,
		height: size.height,
	};
}

export interface IFocusableWindow {
	readonly webContents: { focus(): void; };
	isDestroyed(): boolean;
	isMinimized(): boolean;
	restore(): void;
	focus(): void;
}

/** Restores a minimized Electron window before focusing it. */
export function focusWindow(window: IFocusableWindow): void {
	if (window.isDestroyed()) return;
	if (window.isMinimized()) window.restore();
	window.focus();
	window.webContents.focus();
}

export interface IWorkspaceContextMainChangeEvent {
	readonly previous: IAnyWorkspaceIdentifier;
	readonly workspace: IAnyWorkspaceIdentifier;
	readonly resolvedWorkspace: IWorkspace;
}

/** Holds the workspace currently opened in one desktop window. */
export class WorkspaceContextMainService extends Disposable {
	private workspace: IAnyWorkspaceIdentifier;
	private resolvedWorkspace: IWorkspace;
	private readonly _onDidChangeWorkspace = this._register(new Emitter<IWorkspaceContextMainChangeEvent>());

	public readonly onDidChangeWorkspace: Event<IWorkspaceContextMainChangeEvent> = this._onDidChangeWorkspace.event;

	constructor(workspace: IAnyWorkspaceIdentifier, resolvedWorkspace: IWorkspace = workspaceFromIdentifier(workspace)) {
		super();
		this.workspace = workspace;
		this.resolvedWorkspace = resolvedWorkspace;
	}

	public getWorkspace(): IAnyWorkspaceIdentifier {
		return this.workspace;
	}

	public getResolvedWorkspace(): IWorkspace {
		return this.resolvedWorkspace;
	}

	public updateWorkspace(workspace: IAnyWorkspaceIdentifier, resolvedWorkspace: IWorkspace = workspaceFromIdentifier(workspace)): void {
		if (workspace.id === this.workspace.id && JSON.stringify(resolvedWorkspace) === JSON.stringify(this.resolvedWorkspace)) {
			return;
		}
		const previous = this.workspace;
		this.workspace = workspace;
		this.resolvedWorkspace = resolvedWorkspace;
		this._onDidChangeWorkspace.fire({ previous, workspace, resolvedWorkspace });
	}
}
