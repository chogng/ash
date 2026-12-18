import { Disposable, DisposableMap, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { getFullscreenState, onDidChangeFullscreen } from '../../../../base/browser/fullscreen.js';
import { DEFAULT_SCROLLBAR_SIZE, setGlobalDefaultScrollbarSize } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { environment, isMacintosh } from '../../../../base/common/platform.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { ActivityBarPosition, WorkbenchConfiguration, type WorkbenchLayoutStyle } from '../../../common/configuration.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { IAuxiliaryWindowService, type IAuxiliaryWindow } from '../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { registerEdgeScrollbar } from './edgeScrollbar.js';
import { updateSidebarBackground } from './sidebarColors.js';
import './media/editorBorder.css';
import './media/padding.css';
import './media/viewHeaders.css';
import './media/roundedCorners.css';
import './media/sidebarColors.css';
import './media/statusBar.css';
import './media/tabs.css';
import './media/connectedPaneTabs.css';
import './media/activityBar.css';
import '../../../browser/parts/activitybar/media/activityBarRail.css';

/** Applies the selected Workbench layout style to the main and auxiliary windows. */
export class ModernUIContribution extends Disposable {
	public static readonly ID = 'workbench.contrib.modernUI';

	private readonly auxiliaryWindows = new Set<IAuxiliaryWindow>();
	private readonly auxiliaryWindowListeners = this._register(new DisposableMap<number, IDisposable>());
	private readonly edgeScrollbars = this._register(new DisposableMap<HTMLElement, IDisposable>());

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IAuxiliaryWindowService auxiliaryWindowService: IAuxiliaryWindowService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();
		this.applyTo(layoutService.mainContainer, this.getStyle());
		const window = layoutService.mainContainer.ownerDocument.defaultView;
		if (isMacintosh && environment.runtime === 'electron' && window) {
			const updateCorners = () => this.updateStatusBarCorners();
			this._register(addDisposableListener(window, 'resize', updateCorners));
			this._register(onDidChangeFullscreen(window.document, updateCorners));
		}
		this._register(auxiliaryWindowService.onDidOpenWindow(window => this.addAuxiliaryWindow(window)));
		this._register(configurationService.onDidChangeConfiguration(event => {
			if ([WorkbenchConfiguration.modernUI, WorkbenchConfiguration.modernUIDensity, WorkbenchConfiguration.modernUIUppercaseViewHeaders,
			WorkbenchConfiguration.modernUIEditorTabStyle].some(key => event.affectsConfiguration(key))) this.update();
			if (event.affectsConfiguration(WorkbenchConfiguration.activityBarLocation)) this.updateStatusBarCorners();
		}));
		this._register(lifecycleService.onDidShutdownError(() => this.update()));
		this._register(themeService.onDidColorThemeChange(theme => {
			if (!this.lifecycleService.willShutdown && this.getStyle() === 'modern') {
				updateSidebarBackground(layoutService.mainContainer, theme);
			}
		}));
		this._register(toDisposable(() => {
			// Closing windows discard their DOM. Restoring the layout here forces a final repaint.
			if (!this.lifecycleService.willShutdown) {
				setGlobalDefaultScrollbarSize(DEFAULT_SCROLLBAR_SIZE);
				this.clear(layoutService.mainContainer);
				updateSidebarBackground(layoutService.mainContainer, undefined);
				for (const window of this.auxiliaryWindows) {
					this.clear(window.container);
				}
			}
			this.auxiliaryWindows.clear();
		}));
		this.update();
	}

	private update(): void {
		if (this.lifecycleService.willShutdown) return;
		const style = this.getStyle();
		setGlobalDefaultScrollbarSize(style === 'modern' ? 8 : DEFAULT_SCROLLBAR_SIZE);
		this.layoutService.setLayoutStyle(style);
		this.applyTo(this.layoutService.mainContainer, style);
		this.updateStatusBarCorners();
		updateSidebarBackground(this.layoutService.mainContainer, style === 'modern' ? this.themeService.getColorTheme() : undefined);
		for (const window of this.auxiliaryWindows) this.applyTo(window.container, style);
	}

	private addAuxiliaryWindow(window: IAuxiliaryWindow): void {
		if (this.auxiliaryWindows.has(window)) return;
		this.auxiliaryWindows.add(window);
		if (!this.lifecycleService.willShutdown) this.applyTo(window.container, this.getStyle());
		this.auxiliaryWindowListeners.set(window.id, window.onDidClose(() => {
			this.auxiliaryWindowListeners.deleteAndDispose(window.id);
			this.auxiliaryWindows.delete(window);
			this.edgeScrollbars.deleteAndDispose(window.container);
		}));
	}

	private applyTo(container: HTMLElement, style: WorkbenchLayoutStyle): void {
		container.setAttribute('data-layout-style', style);
		container.classList.toggle('modern-ui', style === 'modern');
		container.classList.toggle('modern-ui-compact', style === 'modern' && this.configurationService.getValue(WorkbenchConfiguration.modernUIDensity) === 'compact');
		container.classList.toggle('ash-uppercase-view-headers', style === 'modern' && this.configurationService.getValue<boolean>(WorkbenchConfiguration.modernUIUppercaseViewHeaders));
		container.classList.toggle('ash-connected-pane-tabs', style === 'modern' && this.configurationService.getValue(WorkbenchConfiguration.modernUIEditorTabStyle) === 'connected');
		if (style === 'flat') {
			this.edgeScrollbars.deleteAndDispose(container);
		} else if (!this.edgeScrollbars.has(container)) {
			this.edgeScrollbars.set(container, registerEdgeScrollbar(container));
		}
	}

	private clear(container: HTMLElement): void {
		container.removeAttribute('data-layout-style');
		container.classList.remove('modern-ui', 'modern-ui-compact', 'ash-uppercase-view-headers', 'ash-connected-pane-tabs', 'ash-mac-statusbar-corners');
	}

	private updateStatusBarCorners(): void {
		if (this.lifecycleService.willShutdown || !isMacintosh || environment.runtime !== 'electron') return;
		const container = this.layoutService.mainContainer;
		const window = container.ownerDocument.defaultView;
		const position = this.configurationService.getValue(WorkbenchConfiguration.activityBarLocation);
		const horizontal = position === ActivityBarPosition.TOP || position === ActivityBarPosition.BOTTOM;
		container.classList.toggle('ash-mac-statusbar-corners', this.getStyle() === 'modern' && horizontal && !!window && !getFullscreenState(window));
	}

	private getStyle(): WorkbenchLayoutStyle {
		return this.configurationService.getValue<boolean>(WorkbenchConfiguration.modernUI) ? 'modern' : 'flat';
	}
}

registerWorkbenchContribution(ModernUIContribution.ID, WorkbenchPhase.BlockRestore, accessor => accessor.get(IInstantiationService).createInstance(ModernUIContribution));
