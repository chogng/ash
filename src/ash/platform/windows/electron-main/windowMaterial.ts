import { Disposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import type { ILogService } from '../../log/common/log.js';
import type { IWindowMaterialOptions, WindowMaterial } from '../../native/common/nativeHost.js';
import { createMacWindowSidebar, type IMacWindowSidebar } from '../../window/electron-main/window.js';

export interface IWindowMaterialHost extends Pick<Electron.BrowserWindow,
	'isDestroyed' | 'setBackgroundColor' | 'setBackgroundMaterial' | 'setVibrancy' | 'getNativeWindowHandle' | 'getContentSize'> {
	readonly webContents: Pick<Electron.WebContents, 'getZoomFactor' | 'isDevToolsOpened'> & {
		on(event: 'devtools-opened' | 'devtools-closed', listener: () => void): unknown;
		off(event: 'devtools-opened' | 'devtools-closed', listener: () => void): unknown;
	};
}

/** One owner for the native backdrop and the opaque splash color restored underneath it. */
export class WindowMaterialController extends Disposable {
	private material: WindowMaterial = 'none';
	private readonly sidebar = this._register(new MutableDisposable<IMacWindowSidebar>());

	constructor(
		private readonly window: IWindowMaterialHost,
		private background: string,
		private readonly log: ILogService,
		private readonly platform = process.platform,
		private readonly version = process.getSystemVersion?.(),
		private readonly createSidebar = createMacWindowSidebar,
	) {
		super();
		if (platform === 'darwin') {
			const contents = window.webContents;
			const update = () => {
				if (this.material !== 'none' && !window.isDestroyed()) this.updateBackground();
			};
			contents.on('devtools-opened', update);
			contents.on('devtools-closed', update);
			this._register(toDisposable(() => {
				if (window.isDestroyed()) return;
				contents.off('devtools-opened', update);
				contents.off('devtools-closed', update);
			}));
		}
		this._register(toDisposable(() => this.clear()));
	}

	// Docked DevTools paints its own theme behind transparent web content.
	// Keep the workbench background opaque until DevTools closes.
	private get useOpaqueBackground(): boolean {
		return this.material === 'none' || (this.platform === 'darwin' && this.window.webContents.isDevToolsOpened());
	}

	private updateBackground(): void {
		this.window.setBackgroundColor(this.useOpaqueBackground ? this.background : '#00000000');
	}

	setBackgroundColor(color: string): void {
		this.background = color;
		if (this.useOpaqueBackground) this.window.setBackgroundColor(color);
	}

	apply(options: IWindowMaterialOptions | null): WindowMaterial {
		this.assertNotDisposed();
		if (!options || this.window.isDestroyed()) {
			this.clear();
			return 'none';
		}
		try {
			if (this.platform === 'win32' && Number(this.version?.split('.')[2]) >= 22621) {
				if (this.material === 'mica') return this.material;
				this.window.setBackgroundMaterial('mica');
				this.material = 'mica';
			} else if (this.platform === 'darwin') {
				if (this.material === 'sidebar-vibrancy') return this.material;
				if (Number(this.version?.split('.')[0]) >= 26 && this.showSidebar(options)) {
					if (this.material === 'appkit-sidebar') return this.material;
					this.material = 'appkit-sidebar';
				} else {
					this.window.setVibrancy('sidebar');
					this.material = 'sidebar-vibrancy';
				}
			} else {
				return 'none';
			}
			this.updateBackground();
			return this.material;
		} catch (error) {
			this.log.warn('window', 'Could not apply window material', error);
			this.clear();
			return 'none';
		}
	}

	private showSidebar(options: IWindowMaterialOptions): boolean {
		try {
			this.sidebar.value ??= this.createSidebar(this.window);
			if (!this.sidebar.value) return false;
			const [width, height] = this.window.getContentSize();
			const sidebarWidth = Math.min(width, options.sidebarWidth * this.window.webContents.getZoomFactor());
			this.sidebar.value.layout(sidebarWidth, height, options.dark, options.dark ? 0x1f : 0xfa);
			return true;
		} catch (error) {
			this.log.warn('window', 'Falling back to sidebar vibrancy', error);
			this.sidebar.clear();
			return false;
		}
	}

	private clear(): void {
		this.sidebar.clear();
		const previous = this.material;
		this.material = 'none';
		if (previous === 'none' || this.window.isDestroyed()) return;
		try {
			this.updateBackground();
			if (previous === 'mica') this.window.setBackgroundMaterial('none');
			if (previous === 'sidebar-vibrancy') this.window.setVibrancy(null);
		} catch (error) {
			this.log.warn('window', 'Could not restore window background', error);
		}
	}
}
