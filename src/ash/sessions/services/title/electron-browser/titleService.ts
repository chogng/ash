import { Color } from '../../../../base/common/color.js';
import { toDisposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { invoke } from '../../../../platform/ipc/electron-browser/rendererIpc.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { ColorScheme, isDarkColorScheme } from '../../../../platform/theme/common/theme.js';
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
import { SessionsConfiguration } from '../../../common/configuration.js';
import { AGENTS_WINDOW_MICA_CHANNEL } from '../../../common/windowNavigation.js';

export function registerTitleService(container: HTMLElement, productName: string, services: InstantiationService, windowLifetime: DisposableStore): void {
	if (isWindows) {
		const configuration = services.get(IConfigurationService);
		const themes = services.get(IThemeService);
		const root = container.ownerDocument.documentElement;
		let revision = 0;
		const updateMaterial = async () => {
			const current = ++revision;
			const scheme = themes.getColorTheme().colorScheme;
			const enabled = configuration.getValue<boolean>(SessionsConfiguration.sidebarMica) &&
				(scheme === ColorScheme.Light || scheme === ColorScheme.Dark);
			if (!enabled) root.classList.remove('ash-sessions-mica');
			try {
				const applied = await invoke<boolean>(AGENTS_WINDOW_MICA_CHANNEL, enabled);
				if (current === revision) root.classList.toggle('ash-sessions-mica', applied === true);
			} catch (error) {
				if (current === revision) root.classList.remove('ash-sessions-mica');
				console.error('Failed to update sidebar material', error);
			}
		};
		windowLifetime.add(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(SessionsConfiguration.sidebarMica)) void updateMaterial();
		}));
		windowLifetime.add(themes.onDidColorThemeChange(updateMaterial));
		windowLifetime.add(toDisposable(() => {
			revision++;
			root.classList.remove('ash-sessions-mica');
		}));
		void updateMaterial();
	}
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
