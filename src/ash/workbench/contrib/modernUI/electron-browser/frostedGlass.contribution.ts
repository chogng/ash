import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import { ColorScheme } from '../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { WorkbenchConfiguration } from '../../../common/configuration.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { INativeHostService } from '../../../common/services.js';
import { IAuxiliaryWindowService } from '../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import '../browser/media/frostedGlass.css';

const { modernUI, modernUIFrostedGlass, modernUIFrostedGlassOpacity } = WorkbenchConfiguration;

export class FrostedGlassContribution extends Disposable {
	static readonly ID = 'workbench.contrib.frostedGlass';

	constructor(
		@INativeHostService host: INativeHostApi,
		@ILayoutService layout: ILayoutService,
		@IAuxiliaryWindowService windows: IAuxiliaryWindowService,
		@IConfigurationService config: IConfigurationService,
		@IContextKeyService contexts: IContextKeyService,
		@IThemeService themes: IThemeService,
		@IAccessibilityService accessibility: IAccessibilityService,
		@ILogService log: ILogService,
	) {
		super();
		const requiredSettings = [modernUIFrostedGlass];
		if (contexts.getValue(IsSessionsWindowContext.key) !== true) requiredSettings.push(modernUI);
		let compositing: boolean | undefined;
		const update = () => {
			const scheme = themes.getColorTheme().colorScheme;
			const enabled = compositing === true && !accessibility.isTransparencyReduced()
				&& scheme !== ColorScheme.HighContrastDark && scheme !== ColorScheme.HighContrastLight
				&& requiredSettings.every(setting => config.getValue<boolean>(setting) === true);
			const opacity = config.getValue<number>(modernUIFrostedGlassOpacity);
			for (const root of layout.containers) {
				root.classList.toggle('ash-frosted-glass', enabled);
				if (enabled) root.style.setProperty('--ash-glass-opacity', (Number.isFinite(opacity) ? Math.min(100, Math.max(50, opacity)) : 80) + '%');
				else root.style.removeProperty('--ash-glass-opacity');
			}
		};
		this._register(windows.onDidOpenWindow(update));
		this._register(config.onDidChangeConfiguration(change => {
			if (change.affectsConfiguration(modernUIFrostedGlassOpacity) || requiredSettings.some(setting => change.affectsConfiguration(setting))) update();
		}));
		this._register(themes.onDidColorThemeChange(update));
		this._register(accessibility.onDidChangeReducedTransparency(update));
		this._register(host.onDidChangeGPUCompositing(value => {
			compositing = value;
			update();
		}));
		this._register(toDisposable(() => {
			compositing = false;
			update();
		}));
		void host.isGPUCompositingEnabled().then(initial => {
			if (compositing !== undefined || this.isDisposed) return;
			compositing = initial;
			update();
		}, error => log.warn('Unable to read GPU compositing state', error));
	}
}

registerWorkbenchContribution2(FrostedGlassContribution.ID, FrostedGlassContribution, WorkbenchPhase.AfterRestored);
