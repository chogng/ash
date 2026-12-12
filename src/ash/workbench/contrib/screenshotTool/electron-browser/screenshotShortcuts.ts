import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { getKeybindingLabel } from '../../../../base/common/keybindingLabels.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { toElectronAccelerator } from '../../../../platform/keybinding/common/electronAccelerator.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { GLOBAL_KEYBINDING_UPDATE_CHANNEL, GLOBAL_KEYBINDING_TRIGGER_CHANNEL, validateGlobalKeybindingResult } from '../../../../platform/globalKeybindings/common/globalKeybindings.js';
import { SCREENSHOT_ATTACH_CHANNEL } from '../../../../platform/screenshot/common/screenshot.js';
import { validatePngImage } from '../../../../platform/imageResize/common/imageData.js';
import { invoke, subscribe } from '../../../../platform/ipc/electron-browser/rendererIpc.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';
import { IScreenshotToolService } from '../browser/screenshotTool.js';
import { IImageEditorService } from '../../../services/imageEditor/common/imageEditorService.js';
import { ScreenshotCommandId, ScreenshotGlobalShortcutSetting, ScreenshotShortcutId } from '../common/constants.js';
import { localize } from '../../../../nls.js';

interface ScreenshotShortcutStatus {
	readonly availability: 'unchecked' | 'available' | 'unavailable' | 'unsupported' | 'unassigned' | 'unknown';
	readonly global: boolean;
	readonly activeLabel: string;
}

/** Keeps the single capture shortcut in sync with the desktop registration. */
export class ScreenshotShortcut extends Disposable {
	private readonly warning = this._register(new MutableDisposable());
	private warningMessage = '';
	private shortcut: ScreenshotShortcutStatus = { availability: 'unchecked', global: false, activeLabel: '' };
	private pendingShortcut: Promise<void> = Promise.resolve();
	private shortcutGeneration = 0;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@ICommandService commands: ICommandService,
		@IImageEditorService images: IImageEditorService,
		@ILogService log: ILogService,
		@IScreenshotToolService private readonly screenshots: IScreenshotToolService,
		@INotificationService private readonly notifications: INotificationService,
		@IPreferencesService private readonly preferences: IPreferencesService,
	) {
		super();
		this._register(keybindings.onDidUpdateKeybindings(() => { void this.checkShortcut(); }));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ScreenshotGlobalShortcutSetting)) {
				void this.checkShortcut();
			}
		}));
		const trigger = subscribe<unknown>(GLOBAL_KEYBINDING_TRIGGER_CHANNEL, event => {
			if (!event || typeof event !== 'object' || Object.keys(event).length !== 1 || !('id' in event) || event.id !== ScreenshotShortcutId) return;
			if (!this.enabled || !this.keybindings.lookupKeybinding(ScreenshotCommandId)) return;
			// Main handles authorized background capture; permission failures return to this window's normal entry.
			void commands.executeCommand(ScreenshotCommandId).catch(error => this.notifications.error(String(error)));
		});
		const attach = subscribe<unknown>(SCREENSHOT_ATTACH_CHANNEL, value => {
			const image = VSBuffer.wrap(new Uint8Array(validatePngImage(value)));
			if (images.canAttach) void images.attach(async () => image).catch(error => log.error('Could not attach the screenshot', error));
		});
		this._register(toDisposable(() => {
			attach.dispose();
			trigger.dispose();
			void invoke(GLOBAL_KEYBINDING_UPDATE_CHANNEL, { id: ScreenshotShortcutId, commandId: ScreenshotCommandId, accelerator: '', label: '', global: false }).catch(() => { });
		}));
		void this.checkShortcut();
	}

	private get enabled(): boolean {
		return this.screenshots.isSupported && this.configuration.getValue<boolean>(ScreenshotGlobalShortcutSetting);
	}

	public checkShortcut(): Promise<void> {
		const generation = ++this.shortcutGeneration;
		const operation = this.pendingShortcut.then(async () => {
			if (this.isDisposed || generation !== this.shortcutGeneration) return;
			const binding = this.keybindings.lookupKeybinding(ScreenshotCommandId);
			const accelerator = toElectronAccelerator(binding);
			const global = this.enabled;
			try {
				const result = validateGlobalKeybindingResult(
					await invoke<unknown>(GLOBAL_KEYBINDING_UPDATE_CHANNEL, {
						id: ScreenshotShortcutId, commandId: ScreenshotCommandId, accelerator: accelerator ?? '',
						label: binding ? getKeybindingLabel(binding) : '',
						// A chord cannot replace a working OS shortcut. Only removing the binding releases it.
						global: global && !!binding
					})
				);
				if (this.isDisposed || generation !== this.shortcutGeneration) return;
				this.shortcut = {
					global,
					availability: !binding
						? 'unassigned'
						: !accelerator
							? 'unsupported'
							: result.available
								? 'available'
								: 'unavailable',
					activeLabel: result.activeLabel
				};
			} catch (error) {
				if (this.isDisposed || generation !== this.shortcutGeneration) return;
				this.shortcut = { global, availability: 'unknown', activeLabel: '' };
			}
			this.updateWarning();
		});
		this.pendingShortcut = operation.catch(() => { });
		return operation;
	}

	private updateWarning(): void {
		const status = this.shortcut;
		let message = '';
		if (status.global) {
			switch (status.availability) {
				case 'unavailable':
					message = localize('screenshot.shortcut.conflictNotice', 'The global screenshot shortcut could not be registered. Another application or the system may use it.');
					break;
				case 'unsupported':
					message = localize('screenshot.shortcut.unsupportedNotice', 'This screenshot shortcut cannot be used globally. Choose another key combination.');
					break;
				case 'unassigned':
					message = localize('screenshot.shortcut.unassignedNotice', 'Assign a screenshot shortcut to use global screenshots.');
					break;
				case 'unknown':
					message = localize('screenshot.shortcut.failedNotice', 'Could not enable the global screenshot shortcut. Try changing the shortcut.');
					break;
			}
		}
		if (message && status.activeLabel) {
			message += ' ' + localize('screenshot.shortcut.previousActive', 'The previous shortcut still works: {0}.', status.activeLabel);
		}
		// Dismissed failures stay quiet until the state changes; a changed retained
		// shortcut replaces the notice so it never describes an obsolete binding.
		if (message === this.warningMessage) return;
		this.warningMessage = message;
		this.warning.clear();
		if (!message) return;
		const warning = this.notifications.notify({
			severity: Severity.Warning, message: message, actions: {
				primary: [{
					tooltip: '',
					enabled: true,
					id: 'screenshot.changeShortcut',
					label: localize('screenshot.shortcut.changeKeybinding', 'Change Shortcut'),
					run: () => this.preferences.openGlobalKeybindingSettings(false, { query: `@command:${ScreenshotCommandId}` })
				}]
			}
		});
		this.warning.value = toDisposable(() => warning.close());
	}
}
