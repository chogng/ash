import { getWindow } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { disposableWindowTimeout, scheduleAtNextAnimationFrame } from '../../../../base/browser/scheduler.js';
import { Disposable, MutableDisposable, combinedDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import type { INativeHostApi, IWindowMaterialOptions, WindowMaterial } from '../../../../platform/native/common/nativeHost.js';
import { ColorScheme } from '../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { INativeHostService } from '../../../common/services.js';
import '../browser/media/windowMaterial.css';

/** Hosts opt in with their own setting and mark the docked frame, which stays behind when the sidebar floats. */
export class WindowMaterialContribution extends Disposable {
	static readonly ID = 'workbench.contrib.windowMaterial';

	constructor(
		setting: string,
		@INativeHostService host: Pick<INativeHostApi, '_serviceBrand' | 'setWindowMaterial' | 'onDidChangeZoomLevel'>,
		@ILayoutService layout: ILayoutService,
		@IConfigurationService config: IConfigurationService,
		@IThemeService themes: IThemeService,
		@IAccessibilityService accessibility: IAccessibilityService,
		@ILogService log: ILogService,
	) {
		super();
		const frame = layout.mainContainer.querySelector<HTMLElement>('[data-window-material-sidebar]');
		if (!frame) return;
		const root = frame.ownerDocument.documentElement;
		const observers = this._register(new MutableDisposable());
		const pendingClear = this._register(new MutableDisposable());
		let revision = 0;
		let width = 0;
		let requested = false;
		let active: WindowMaterial = 'none';

		const setActive = (material: WindowMaterial) => {
			if (active === material) return;
			active = material;
			if (material === 'none') delete root.dataset.windowMaterial;
			else root.dataset.windowMaterial = material;
		};
		const apply = (options: IWindowMaterialOptions | null) => {
			if (!options && !requested) return;
			pendingClear.clear();
			requested = options !== null;
			const current = ++revision;
			if (!options) setActive('none');
			void host.setWindowMaterial(options).then(material => {
				if (current === revision && options) setActive(material);
			}, error => {
				if (current !== revision) return;
				setActive('none');
				log.warn('Could not update window material', error);
			});
		};
		const clear = () => {
			if (pendingClear.value) return;
			if (active !== 'mica') {
				apply(null);
				return;
			}
			// Restore opacity immediately. On high-refresh displays even consecutive animation
			// frames can run before Windows presents the opaque frame, exposing the splash color.
			setActive('none');
			const targetWindow = getWindow(frame);
			pendingClear.value = scheduleAtNextAnimationFrame(targetWindow, () => {
				pendingClear.value = disposableWindowTimeout(targetWindow, () => apply(null), 50);
			});
		};
		const update = () => {
			if (this.isDisposed) return;
			const scheme = themes.getColorTheme().colorScheme;
			if (!config.getValue<boolean>(setting) || accessibility.isTransparencyReduced()
				|| (scheme !== ColorScheme.Light && scheme !== ColorScheme.Dark)) {
				observers.clear();
				width = 0;
				clear();
				return;
			}
			if (!observers.value) {
				const resize = observeElementSize(frame, size => {
					if (width === size.width) return;
					width = size.width;
					update();
				});
				const zoom = host.onDidChangeZoomLevel(update);
				observers.value = combinedDisposable(resize, toDisposable(() => zoom.dispose()));
			}
			if (!width) {
				clear();
				return;
			}
			// Mica and Electron vibrancy fill the window. Only the AppKit view tracks the divider.
			if (active === 'mica' || active === 'sidebar-vibrancy') return;
			apply({ sidebarWidth: width, dark: scheme === ColorScheme.Dark });
		};
		this._register(config.onDidChangeConfiguration(change => {
			if (change.affectsConfiguration(setting)) update();
		}));
		this._register(themes.onDidColorThemeChange(update));
		this._register(accessibility.onDidChangeReducedTransparency(update));
		this._register(toDisposable(() => apply(null)));
		update();
	}
}
