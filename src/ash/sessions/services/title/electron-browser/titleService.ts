import { Color } from '../../../../base/common/color.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { isDarkColorScheme } from '../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { TitlebarPartFactory } from '../../../../workbench/browser/parts/titlebar/titlebarPart.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { titleBarBackground } from '../../../../workbench/common/theme.js';
import { NativeMenubarControl } from '../../../../workbench/electron-browser/parts/titlebar/menubarControl.js';
import { bindWindowControlTheme, bindWindowsTitlebarInsets, ElectronTitleService } from '../../../../workbench/electron-browser/parts/titlebar/titlebarPart.js';
import { ITitleService } from '../../../../workbench/services/title/browser/titleService.js';
import { Menus } from '../../../browser/menus.js';
import { TitlebarPart } from '../../../browser/parts/titlebarPart.js';
import { sessionsConversationBackground } from '../../../common/theme.js';

export function registerTitleService(container: HTMLElement, productName: string, services: InstantiationService, windowLifetime: DisposableStore): void {
	const createTitlebarPart: TitlebarPartFactory<TitlebarPart> = (root, _options, scope) => {
		if (isMacintosh) {
			// Publish this window's menu so focus never dispatches IDE-only actions here.
			windowLifetime.add(scope.createInstance(NativeMenubarControl, Menus.MenubarMainMenu));
		}
		const titlebar = scope.createInstance(TitlebarPart, root, isMacintosh ? 'actions-only' : 'application-menu');
		titlebar.domNode.classList.add('ash-electron-titlebar');
		windowLifetime.add(bindWindowsTitlebarInsets(titlebar.domNode, root));
		windowLifetime.add(bindWindowControlTheme(scope.get(IThemeService), scope.get(INativeHostService), theme => {
			// The transparent titlebar exposes the grid surface beneath the native buttons.
			const surface = theme.getColor(titlebar.areCaptionsOverAuxiliaryBar ? 'auxiliaryBar.background' : sessionsConversationBackground);
			if (!surface) return theme.getColorCss(titleBarBackground);
			if (surface.isOpaque()) return Color.Format.CSS.formatHex(surface);
			const workbench = theme.getColor('workbench.background') ?? (isDarkColorScheme(theme.colorScheme) ? Color.black : Color.white);
			const shell = theme.getColor(titleBarBackground) ?? workbench;
			const sidebar = theme.getColor('sideBar.background') ?? Color.transparent;
			return Color.Format.CSS.formatHex(surface.flatten(sidebar, shell, workbench));
		}, titlebar.onDidChangeCaptionSurface));
		return titlebar;
	};
	services.registerSingleton(ITitleService, () =>
		services.createInstance(ElectronTitleService, container, productName, createTitlebarPart, undefined));
}
