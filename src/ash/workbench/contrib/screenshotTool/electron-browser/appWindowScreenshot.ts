import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { IScreenCaptureSetupOptions, IScreenCaptureSetupService } from './screenCaptureSetup.js';
import { URI } from '../../../../base/common/uri.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { Event } from '../../../../base/common/event.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { encodeBase64 } from '../../../../base/common/buffer.js';
import type { IScreenshotToolImage } from '../browser/screenshotTool.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import type { INativeAppWindow } from '../../../../platform/native/common/native.js';
import { INativeHostService } from '../../../common/services.js';

export interface IAppWindowScreenshotOptions {
	readonly pick?: boolean;
	/** The caller owns the lifetime of the capture, including an open window picker. */
	readonly signal?: AbortSignal;
}

export type AppWindowScreenshotTarget = 'frontmost' | 'picked' | 'systemPicked';

export type AppWindowScreenshotResult =
	| { readonly kind: 'captured'; readonly target: AppWindowScreenshotTarget; readonly window: INativeAppWindow; readonly image: IScreenshotToolImage; }
	| { readonly kind: 'cancelled' | 'noWindow' | 'permissionRequired'; readonly target: AppWindowScreenshotTarget; }
	| { readonly kind: 'failed'; readonly target: AppWindowScreenshotTarget; readonly window: INativeAppWindow | undefined; };

export type AppWindowScreenshotPermission = 'granted' | 'notGranted' | 'restricted' | 'notRequired';

export interface IAppWindowScreenshotService {
	readonly _serviceBrand: undefined;
	readonly hasCaptured: boolean;
	readonly onDidChangeHasCaptured: Event<void>;
	getPermission(): Promise<AppWindowScreenshotPermission>;
	requestPermission(): Promise<void>;
	capture(options?: IAppWindowScreenshotOptions): Promise<AppWindowScreenshotResult>;
}

export const IAppWindowScreenshotService = createServiceIdentifier<IAppWindowScreenshotService>('appWindowScreenshotService');

export function getAppWindowLabel(window: INativeAppWindow): string {
	return window.title.trim() || localize('appWindowScreenshot.untitled', 'Untitled Window');
}

/** Owns app-window selection and acquisition; the caller chooses whether to copy or edit the result. */
export class AppWindowScreenshotService implements IAppWindowScreenshotService {
	declare readonly _serviceBrand: undefined;
	constructor(
		@INativeHostService private readonly native: INativeHostApi,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
	) { }

	public get hasCaptured(): boolean { return this.storage.getBoolean('screenshot.window.captured', StorageScope.APPLICATION, false); }
	public get onDidChangeHasCaptured(): Event<void> {
		return (listener, thisArgs, disposables) => this.storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.APPLICATION && event.key === 'screenshot.window.captured') { listener.call(thisArgs, undefined); }
		}, undefined, disposables);
	}
	public async getPermission(): Promise<AppWindowScreenshotPermission> {
		if (!isMacintosh) { return 'notRequired'; }
		const permission = await this.native.getMediaAccessStatus('screen');
		return permission === 'granted' ? 'granted' : permission === 'restricted' ? 'restricted' : 'notGranted';
	}
	public requestPermission(): Promise<void> { return this.native.requestScreenCaptureAccess(); }

	public async capture(options: IAppWindowScreenshotOptions = {}): Promise<AppWindowScreenshotResult> {
		const signal = options.signal ?? new AbortController().signal;
		let target: AppWindowScreenshotTarget = options.pick ? 'picked' : 'frontmost';
		if (signal.aborted) {
			return { kind: 'cancelled', target };
		}
		let result = await this.native.getAppWindows(options.pick ? { includeIcons: true } : undefined).catch(() => undefined);
		if (signal.aborted) return { kind: 'cancelled', target };
		if (result?.kind === 'systemPicker') {
			target = 'systemPicked';
			// The portal is already the chooser. Dismissal may reject or yield no source.
			result = await this.native.getAppWindows({ interactive: true }).catch(() => undefined);
			if (!result || (result.kind === 'windows' && !result.windows.length)) return { kind: 'cancelled', target };
		}
		if (!result || result.kind === 'systemPicker') {
			return { kind: 'failed', target, window: undefined };
		}
		if (signal.aborted) {
			return { kind: 'cancelled', target };
		}
		if (result.kind === 'permissionRequired') {
			return { kind: 'permissionRequired', target };
		}
		// A global shortcut can start a capture while another app has focus.
		if (!result.windows.length || target === 'picked') {
			await this.native.focusWindow();
			if (signal.aborted) {
				return { kind: 'cancelled', target };
			}
		}
		if (!result.windows.length) {
			this.notifications.info(localize('appWindowScreenshot.noWindow', 'No other app has a window to capture.'));
			return { kind: 'noWindow', target };
		}
		let selected = result.windows[0];
		if (target === 'picked') {
			using lifetime = new DisposableStore();
			const picker = lifetime.add(this.quickInput.createQuickPick<{ label: string; window: INativeAppWindow; }>());
			picker.placeholder = localize('appWindowScreenshot.pick', 'Select an app window to capture');
			picker.items = result.windows.map(window => ({
				label: getAppWindowLabel(window), window,
				iconPath: window.iconDataUrl ? { dark: URI.parse(window.iconDataUrl) } : undefined,
			}));
			const pick = await new Promise<{ window: INativeAppWindow; } | undefined>(resolve => {
				lifetime.add(picker.onDidAccept(() => resolve(picker.selectedItems[0])));
				lifetime.add(picker.onDidHide(() => resolve(undefined)));
				lifetime.add(addDisposableListener(signal, 'abort', () => resolve(undefined), { once: true }));
				if (signal.aborted) {
					resolve(undefined);
				} else {
					picker.show();
				}
			});
			lifetime.dispose();
			if (!pick || signal.aborted) {
				return { kind: 'cancelled', target };
			}
			selected = pick.window;
		}
		const image = await this.native.captureAppWindow(selected, signal).catch(() => undefined);
		if (signal.aborted) {
			return { kind: 'cancelled', target };
		}
		if (!image) {
			const permission = await this.getPermission();
			if (permission === 'notGranted' || permission === 'restricted') { return { kind: 'permissionRequired', target }; }
			return { kind: 'failed', target, window: selected };
		}
		this.storage.store('screenshot.window.captured', true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		const bytes = image.buffer;
		const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		return {
			kind: 'captured', target, window: selected,
			image: { dataUrl: `data:image/png;base64,${encodeBase64(image)}`, width: header.getUint32(16), height: header.getUint32(20) },
		};
	}
}

/** Permission setup ends this attempt. A new capture always requires a new gesture. */
export async function captureAppWindowImage(screenshots: IAppWindowScreenshotService, setup: IScreenCaptureSetupService, pick: boolean, signal: AbortSignal): Promise<IScreenshotToolImage | undefined> {
	const result = await screenshots.capture({ pick, signal });
	if (signal.aborted) return undefined;
	switch (result.kind) {
		case 'captured': return result.image;
		case 'permissionRequired':
			await setup.show(getAppWindowScreenshotSetupOptions(), signal);
			return undefined;
		case 'failed':
			throw new Error(localize('appWindowScreenshot.failed', 'The app window could not be captured. Try picking another window.'));
		default: return undefined;
	}
}

function getAppWindowScreenshotSetupOptions(): IScreenCaptureSetupOptions {
	return {
		title: localize('appWindowScreenshotSetup.title', 'Capture Other App Windows'),
		description: localize('appWindowScreenshotSetup.description', 'Ash captures another app window only when requested. Screen Recording permission allows these screenshots.'),
		help: localize('appWindowScreenshotSetup.help', 'Use Tab and Shift+Tab to reach Allow in Settings, Check Again, Restart Ash, and Close. Returning from System Settings checks permission again. Escape closes setup without capturing.'),
		providerId: AccessibleViewProviderId.AppWindowScreenshotSetup,
		verbositySetting: AccessibilityVerbositySettingId.AppWindowScreenshotSetup,
	};
}
