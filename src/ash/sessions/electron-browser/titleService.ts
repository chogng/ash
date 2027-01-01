import { Color } from '../../base/common/color.js';
import type { IDimension } from '../../base/browser/dom.js';
import type { DisposableStore } from '../../base/common/lifecycle.js';
import { isMacintosh } from '../../base/common/platform.js';
import { IContextKeyService } from '../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import type { INativeHostApi } from '../../platform/native/common/nativeHost.js';
import { IStorageService } from '../../platform/storage/common/storage.js';
import { isDarkColorScheme } from '../../platform/theme/common/theme.js';
import { IThemeService } from '../../platform/theme/common/themeService.js';
import { DEFAULT_CUSTOM_TITLEBAR_HEIGHT, getMacOSWindowControlsPosition } from '../../platform/window/common/window.js';
import type { TitlebarPartFactory } from '../../workbench/browser/parts/titlebar/titlebarPart.js';
import { INativeHostService } from '../../workbench/common/services.js';
import { titleBarBackground } from '../../workbench/common/theme.js';
import { Menus } from '../../workbench/contrib/sessions/browser/menus.js';
import { sessionsConversationBackground } from '../../workbench/contrib/sessions/common/theme.js';
import { NativeMenubarControl } from '../../workbench/electron-browser/parts/titlebar/menubarControl.js';
import { bindWindowControlTheme, ElectronTitleService, WindowControlLayoutController } from '../../workbench/electron-browser/parts/titlebar/titlebarPart.js';
import { IWorkbenchEnvironmentService } from '../../workbench/services/environment/common/environmentService.js';
import { ITitleService } from '../../workbench/services/title/browser/titleService.js';
import { TitlebarPart } from '../browser/parts/titlebarPart.js';

/** Desktop Sessions titlebar that keeps native window controls aligned with density and zoom. */
export class SessionsNativeTitlebarPart extends TitlebarPart {
	private readonly windowControlLayout: WindowControlLayoutController;

	constructor(
		container: HTMLElement,
		presentation: 'application-menu' | 'actions-only',
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService contextMenus: IContextMenuService,
		@INativeHostService hostService: INativeHostApi,
	) {
		super(container, presentation, themeService, storageService, instantiationService, contextKeys, contextMenus);
		this.domNode.classList.add('ash-electron-titlebar');
		const osRelease = instantiationService.getOptional(IWorkbenchEnvironmentService)?.osRelease ?? '';
		this.windowControlLayout = this._register(new WindowControlLayoutController(this.domNode, hostService, {
			getHorizontalInset: zoomFactor => isMacintosh
				? getMacOSWindowControlsPosition(Math.round(DEFAULT_CUSTOM_TITLEBAR_HEIGHT * zoomFactor), osRelease)?.x
				: undefined,
		}));
		this._register(bindWindowControlTheme(themeService, hostService, theme => {
			// The transparent titlebar exposes the grid surface beneath the native buttons.
			const surface = theme.getColor(this.areCaptionsOverAuxiliaryBar ? 'auxiliaryBar.background' : sessionsConversationBackground);
			if (!surface) return theme.getColorCss(titleBarBackground);
			if (surface.isOpaque()) return Color.Format.CSS.formatHex(surface);
			const workbench = theme.getColor('workbench.background') ?? (isDarkColorScheme(theme.colorScheme) ? Color.black : Color.white);
			const shell = theme.getColor(titleBarBackground) ?? workbench;
			const sidebar = theme.getColor('sideBar.background') ?? Color.transparent;
			return Color.Format.CSS.formatHex(surface.flatten(sidebar, shell, workbench));
		}, this.onDidChangeCaptionSurface));
	}

	public override layout(dimension: IDimension | number, height?: number): void {
		super.layout(dimension, height);
		const resolvedHeight = typeof dimension === 'number' ? height : dimension.height;
		if (resolvedHeight !== undefined) this.windowControlLayout.layout(resolvedHeight);
	}
}

export function registerTitleService(container: HTMLElement, productName: string, services: InstantiationService, windowLifetime: DisposableStore): void {
	const createTitlebarPart: TitlebarPartFactory<SessionsNativeTitlebarPart> = (root, _options, scope) => {
		if (isMacintosh) {
			// Publish this window's menu so focus never dispatches IDE-only actions here.
			windowLifetime.add(scope.createInstance(NativeMenubarControl, Menus.MenubarMainMenu));
		}
		return scope.createInstance(SessionsNativeTitlebarPart, root, isMacintosh ? 'actions-only' : 'application-menu');
	};
	services.registerSingleton(ITitleService, () =>
		services.createInstance(ElectronTitleService, container, productName, createTitlebarPart, undefined));
}
