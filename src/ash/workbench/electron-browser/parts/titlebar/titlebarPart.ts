import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ILocalizationService } from '../../../services/localization/common/localizationService.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import {
	BrowserMenubarControl,
	type IMenubarControl,
} from '../../../browser/parts/titlebar/menubarControl.js';
import {
	BrowserTitlebarPart,
	BrowserTitleService,
	AuxiliaryBrowserTitlebarPart,
	type ITitlebarPartFactoryOptions,
} from '../../../browser/parts/titlebar/titlebarPart.js';
import { NativeMenubarControl } from './menubarControl.js';
import { IThemeService, type IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { titleBarActionForeground, titleBarBackground } from '../../../common/theme.js';
import { dialogBackdropBackground } from '../../../../platform/theme/common/colors/componentColors.js';
import { INativeHostService } from '../../../common/services.js';
import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IEditorGroupsContainer } from '../../../services/editor/common/editorGroupsService.js';
import { addDisposableListener, getWindow, type IDimension } from '../../../../base/browser/dom.js';
import { getWindowScreenInfo } from '../../../../base/browser/window.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IsWindowAlwaysOnTopContext } from '../../../common/contextkeys.js';
import './titlebarpart.css';

/**
 * Desktop titlebar integration for Electron's native window controls overlay.
 *
 * Owns the draggable region, host control space, and window control appearance and geometry.
 */
export class NativeTitlebarPart extends BrowserTitlebarPart {
	private readonly windowControlLayout: WindowControlLayoutController;

	constructor(
		container: HTMLElement,
		options: ITitlebarPartFactoryOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IMenuService menuService: IMenuService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@ILocalizationService localizationService: ILocalizationService,
		@IThemeService themeService: IThemeService,
		@INativeHostService hostService: INativeHostApi,
		@IStorageService storageService: IStorageService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super(
			container,
			options,
			scope => new ElectronMenubarControl(container, scope),
			instantiationService,
			menuService,
			contextMenuService,
			localizationService, themeService, storageService, contextKeyService
		);
		this.domNode.classList.add('ash-electron-titlebar');
		this.windowControlLayout = this._register(new WindowControlLayoutController(this.domNode, hostService));
		this._register(bindWindowControlTheme(themeService, hostService));
	}

	public override layout(dimension: IDimension | number, height?: number): void {
		super.layout(dimension, height);
		const resolvedHeight = typeof dimension === 'number' ? height : dimension.height;
		if (resolvedHeight !== undefined) this.windowControlLayout.layout(resolvedHeight);
	}
}

/** Selects desktop chrome for auxiliary editor windows as well as the main window. */
export class ElectronTitleService extends BrowserTitleService {
	protected override doCreateAuxiliaryTitlebarPart(container: HTMLElement, editorGroupsContainer: IEditorGroupsContainer, instantiationService: IInstantiationService, onDispose: () => void): AuxiliaryBrowserTitlebarPart {
		return instantiationService.createInstance(AuxiliaryElectronTitlebarPart, container, this.productName, editorGroupsContainer, onDispose);
	}
}

/** Retains each editor window's title model while integrating Electron's drag and controls regions. */
class AuxiliaryElectronTitlebarPart extends AuxiliaryBrowserTitlebarPart {
	private readonly windowControlLayout: WindowControlLayoutController;

	constructor(
		container: HTMLElement,
		productName: string,
		editorGroupsContainer: IEditorGroupsContainer,
		onDispose: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@IMenuService menuService: IMenuService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@ILocalizationService localizationService: ILocalizationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@INativeHostService hostService: INativeHostApi,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super(container, productName, editorGroupsContainer, onDispose, isMacintosh ? 'actions-only' : 'application-menu',
			instantiationService, menuService, contextMenuService, localizationService, themeService, storageService, contextKeyService);
		const targetWindow = getWindow(container);
		this.windowControlLayout = this._register(new WindowControlLayoutController(this.domNode, hostService, { windowName: targetWindow.name }));
		const alwaysOnTop = IsWindowAlwaysOnTopContext.bindTo(this.contextKeyService);
		let revision = 0;
		const refresh = async (): Promise<void> => {
			const pendingRevision = ++revision;
			const pinned = await hostService.isAlwaysOnTop(targetWindow.name);
			if (!this.isDisposed && pendingRevision === revision) alwaysOnTop.set(pinned);
		};
		this._register(addDisposableListener(targetWindow, 'focus', () => { void refresh().catch(onUnexpectedError); }));
		const stateListener = hostService.onDidChangeWindowAlwaysOnTop(event => {
			if (event.windowName !== targetWindow.name) return;
			// An event supersedes any in-flight initial or focus read.
			revision++;
			alwaysOnTop.set(event.alwaysOnTop);
		});
		this._register(toDisposable(() => stateListener.dispose()));
		void refresh().catch(onUnexpectedError);
		void hostService.getTitleBarStyle().then(style => {
			if (!this.isDisposed) this.domNode.classList.toggle('ash-electron-titlebar', style === 'custom');
		}).catch(error => console.error('Failed to read auxiliary window titlebar style', error));
		this._register(bindWindowControlTheme(themeService, hostService, undefined, Event.None, targetWindow.name));
		this.windowControlLayout.layout(this.height);
	}

	public override layout(dimension: IDimension | number, height?: number): void {
		super.layout(dimension, height);
		const resolvedHeight = typeof dimension === 'number' ? height : dimension.height;
		if (resolvedHeight !== undefined) this.windowControlLayout.layout(resolvedHeight);
	}

}

export interface IWindowControlLayoutOptions {
	readonly windowName?: string;
	readonly getHorizontalInset?: (zoomFactor: number) => number | undefined;
}

/** Keeps native window control height and horizontal inset aligned with titlebar layout and zoom. */
export class WindowControlLayoutController extends Disposable {
	private zoomFactor: number;
	private zoomLevelKnown = false;
	private titlebarHeight: number | undefined;
	private cachedHeight: number | undefined;
	private cachedHorizontalInset: number | undefined;
	private readonly windowName: string | undefined;
	private readonly getHorizontalInset: ((zoomFactor: number) => number | undefined) | undefined;

	constructor(
		private readonly titlebar: HTMLElement,
		private readonly host: Pick<INativeHostApi, 'getZoomLevel' | 'onDidChangeZoomLevel' | 'onDidChangeAuxiliaryWindowState' | 'updateWindowControls'>,
		options: IWindowControlLayoutOptions = {},
	) {
		super();
		this.windowName = options.windowName;
		this.getHorizontalInset = options.getHorizontalInset;
		const targetWindow = getWindow(titlebar);
		const screenInfo = getWindowScreenInfo(targetWindow);
		this.zoomFactor = screenInfo?.zoomFactor ?? 1;
		const applyZoomLevel = (level: number): void => {
			this.zoomLevelKnown = true;
			const factor = 1.2 ** level;
			if (isWindows) {
				// Native Windows caption buttons stay the same size when the renderer zooms.
				this.titlebar.style.setProperty('--ash-inverse-zoom-factor', String(1 / factor));
			}
			if (this.zoomFactor !== factor) {
				this.zoomFactor = factor;
				this.sync();
			}
		};
		const subscription = this.windowName === undefined
			? host.onDidChangeZoomLevel(applyZoomLevel)
			: host.onDidChangeAuxiliaryWindowState(event => {
				if (event.windowName === this.windowName) applyZoomLevel(event.state.zoomLevel);
			});
		this._register(toDisposable(() => subscription.dispose()));
		void host.getZoomLevel(this.windowName).then(initial => {
			if (!this.isDisposed && !this.zoomLevelKnown) applyZoomLevel(initial);
		}).catch(onUnexpectedError);
	}

	public layout(height: number): void {
		if (!Number.isFinite(height) || height <= 0) return;
		this.titlebarHeight = height;
		this.sync();
	}

	private sync(): void {
		if (this.isDisposed || this.titlebarHeight === undefined) return;
		const scaledHeight = Math.round(this.titlebarHeight * this.zoomFactor);
		if (scaledHeight <= 0) return;
		const horizontalInset = this.getHorizontalInset?.(this.zoomFactor);
		if (scaledHeight === this.cachedHeight && horizontalInset === this.cachedHorizontalInset) return;
		this.cachedHeight = scaledHeight;
		this.cachedHorizontalInset = horizontalInset;
		void this.host.updateWindowControls({
			height: scaledHeight,
			...(horizontalInset !== undefined ? { horizontalInset } : {}),
			...(this.windowName !== undefined ? { windowName: this.windowName } : {}),
		}).catch(onUnexpectedError);
	}
}

/** Applies titlebar colors to the operating-system window controls for one renderer. */
export function bindWindowControlTheme(
	themeService: IThemeService,
	hostService: Pick<INativeHostApi, 'updateWindowControls'>,
	getBackgroundColor: (theme: IColorTheme) => string | undefined = theme => theme.getColorCss(titleBarBackground),
	onDidChangeBackgroundSurface: Event<void> = Event.None,
	windowName?: string,
): IDisposable {
	const update = (): void => {
		const theme = themeService.getColorTheme();
		const backgroundColor = getBackgroundColor(theme);
		const foregroundColor = theme.getColorCss(titleBarActionForeground);
		const backdropColor = theme.getColorCss(dialogBackdropBackground);
		if (!backgroundColor || !foregroundColor || !backdropColor) {
			throw new Error(`Theme '${theme.id}' does not define window control colors`);
		}
		void hostService.updateWindowControls({
			backgroundColor,
			foregroundColor,
			backdropColor,
			...(windowName !== undefined ? { windowName } : {}),
		}).catch((error: unknown) => {
			console.error('Failed to apply window control colors', error);
		});
	};
	const subscription = Event.any(themeService.onDidColorThemeChange, onDidChangeBackgroundSurface)(update);
	update();
	return toDisposable(() => subscription.dispose());
}

/**
 * Windows and Linux show the shared menu tree through the compact titlebar button.
 * macOS presents the tree in the system menu bar and keeps the other left actions.
 */
class ElectronMenubarControl extends Disposable
	implements IMenubarControl {
	readonly domNode: HTMLElement;

	constructor(
		container: HTMLElement,
		instantiationService: IInstantiationService,
	) {
		super();
		const browserMenubar = this._register(instantiationService.createInstance(BrowserMenubarControl, container,
			{ presentation: isMacintosh ? 'actions-only' : 'application-menu' }));
		this.domNode = browserMenubar.domNode;
		if (isMacintosh) {
			this._register(instantiationService.createInstance(NativeMenubarControl, MenuId.MenubarMainMenu));
		}
	}
}
