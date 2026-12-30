import { Event } from '../../../base/common/event.js';
import { invoke, subscribe } from '../../ipc/electron-browser/rendererIpc.js';
import type { IMainProcessService } from '../../ipc/common/mainProcessService.js';
import {
	NATIVE_HOST_MEDIA_ACCESS_STATUS_CHANNEL, NATIVE_HOST_APP_WINDOWS_CHANNEL, NATIVE_HOST_CAPTURE_APP_WINDOW_CHANNEL, NATIVE_HOST_SCREEN_CAPTURE_ACCESS_CHANNEL, validateAppWindows,
	NATIVE_HOST_IS_ADMIN_CHANNEL,
	NATIVE_HOST_SHELL_COMMAND_CHANNEL, type ShellCommandOperation,
	NATIVE_HOST_GET_TITLE_BAR_STYLE_CHANNEL,
	NATIVE_HOST_ACCESSIBILITY_SUPPORT_CHANGED_CHANNEL,
	validateColorScheme,
	NATIVE_HOST_GET_ACCESSIBILITY_SUPPORT_CHANNEL,
	NATIVE_HOST_OPEN_WORKSPACE_CHANNEL,
	NATIVE_HOST_OPEN_WINDOW_CHANNEL,
	NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL,
	NATIVE_HOST_TERMINAL_MOVE_CHANNEL, NATIVE_HOST_TERMINAL_TAKE_CHANNEL, NATIVE_HOST_TERMINAL_COMPLETE_CHANNEL, NATIVE_HOST_TERMINAL_REQUEST_CHANNEL,
	validateTerminalWindowTransfer, validateTerminalWindowTransferResult,
	NATIVE_HOST_SYNC_SYSTEM_WIDE_KEYBINDINGS_CHANNEL,
	validateSystemWideKeybindingsResult,
	NATIVE_HOST_PICK_FOLDER_CHANNEL,
	NATIVE_HOST_PICK_FILE_CHANNEL,
	NATIVE_HOST_SAVE_FILE_CHANNEL,
	NATIVE_HOST_SET_WINDOW_THEME_CHANNEL,
	NATIVE_HOST_SET_WINDOW_MATERIAL_CHANNEL,
	NATIVE_HOST_SET_WINDOW_DIMMED_CHANNEL,
	NATIVE_HOST_TOGGLE_DEVELOPER_TOOLS_CHANNEL,
	NATIVE_HOST_PREVIEW_FILE_CHANNEL,
	NATIVE_HOST_REVEAL_FILE_CHANNEL,
	type INativeHostApi,
	validateAccessibilitySupport,
	validateOpenDialogResult,
	validateSaveDialogResult,
} from '../common/nativeHost.js';
import {
	parseTitleBarStyle,
	WINDOW_OPERATION_CHANNEL,
	WINDOW_ZOOM_CHANGED_CHANNEL,
	WINDOW_CLIENT_SIZE_CHANGED_CHANNEL, validateWindowClientSize, validateWindowClientSizeEvent,
	WINDOW_ALWAYS_ON_TOP_CHANGED_CHANNEL,
	AUXILIARY_WINDOW_STATE_CHANGED_CHANNEL, validateAuxiliaryWindowInitialization, validateAuxiliaryWindowStateEvent,
	validateWindowAlwaysOnTopChangedEvent,
	WINDOW_OPEN_EXTERNAL_URI_CHANNEL,
	validateWorkbenchWindowInfo,
} from '../../window/common/window.js';
import { showMessageBox } from '../../dialogs/electron-browser/dialog.js';
import { normalizeExternalUrl } from '../../opener/common/opener.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { raceCancellationError } from '../../../base/common/async.js';
import { validatePngImage } from '../../imageResize/common/imageData.js';
import { CANCEL_TOAST_CHANNEL, SHOW_TOAST_CHANNEL } from '../common/native.js';
import { isRecord } from '../../../base/common/types.js';
import { onUnexpectedError } from '../../../base/common/errors.js';
import {
	AGENT_HOST_EDITOR_STATE_CHANNEL, AGENT_HOST_EDITOR_UPDATE_CHANNEL, AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL,
	AGENTS_WINDOW_INVITATION_CLAIM_CHANNEL, AGENTS_WINDOW_INVITATION_SHOWN_CHANNEL, AGENTS_WINDOW_INVITATION_RELEASE_CHANNEL,
	validateAgentHostEditorState, validateAgentsWindowInvitation,
} from '../common/nativeHost.js';

function shellCommand(operation: 'resolveShellCommand'): Promise<string | undefined>;
function shellCommand(operation: Exclude<ShellCommandOperation, 'resolveShellCommand'>): Promise<string>;
async function shellCommand(operation: ShellCommandOperation): Promise<string | undefined> {
	const result = await invoke<unknown>(NATIVE_HOST_SHELL_COMMAND_CHANNEL, operation);
	if (operation === 'resolveShellCommand' && result === undefined) return undefined;
	if (typeof result !== 'string' || !result || result.includes('\0')) throw new TypeError('Invalid shell command result');
	return result;
}

export function createNativeHostApi(mainProcessService: IMainProcessService): INativeHostApi {
	const gpu = mainProcessService.getChannel('gpuCompositing');
	function validateCompositing(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Invalid GPU compositing state');
		return value;
	}
	const colors = mainProcessService.getChannel('colorScheme');
	const power = mainProcessService.getChannel('powerMonitor');
	return {
		_serviceBrand: undefined,
		resolveShellCommand: () => shellCommand('resolveShellCommand'),
		installShellCommand: () => shellCommand('installShellCommand'),
		updateShellCommand: () => shellCommand('updateShellCommand'),
		uninstallShellCommand: removeData => shellCommand(removeData === true ? 'uninstallShellCommandAndData' : 'uninstallShellCommand'),
		async showToast(options, token) {
			if (token.isCancellationRequested) return { supported: true, clicked: false };
			const pending = invoke<unknown>(SHOW_TOAST_CHANNEL, options);
			const cancellation = token.onCancellationRequested(() => {
				void invoke(CANCEL_TOAST_CHANNEL, options.id).catch(onUnexpectedError);
			});
			try {
				const value = await pending;
				if (!isRecord(value) || typeof value.supported !== 'boolean' || typeof value.clicked !== 'boolean'
					|| (value.suppressed !== undefined && typeof value.suppressed !== 'boolean')) throw new TypeError('Invalid native toast result');
				return { supported: value.supported, clicked: value.clicked, suppressed: value.suppressed };
			} finally { cancellation.dispose(); }
		},
		onDidSuspendOS: listener => power.listen<void>('onDidSuspendOS')(listener),
		onDidResumeOS: listener => power.listen<void>('onDidResumeOS')(listener),
		async getMediaAccessStatus(mediaType) {
			const result = await invoke<unknown>(NATIVE_HOST_MEDIA_ACCESS_STATUS_CHANNEL, mediaType);
			if (result !== 'not-determined' && result !== 'granted' && result !== 'denied' && result !== 'restricted' && result !== 'unknown') {
				throw new TypeError('Invalid media access status');
			}
			return result;
		},
		getAppWindows: async options => validateAppWindows(await invoke<unknown>(NATIVE_HOST_APP_WINDOWS_CHANNEL, options)),
		requestScreenCaptureAccess: () => invoke<void>(NATIVE_HOST_SCREEN_CAPTURE_ACCESS_CHANNEL),
		async captureAppWindow(window, signal = new AbortController().signal) {
			if (signal.aborted) return undefined;
			const image = await raceCancellationError(invoke<unknown>(NATIVE_HOST_CAPTURE_APP_WINDOW_CHANNEL, window), signal);
			if (signal.aborted) return undefined;
			if (image !== undefined) return VSBuffer.wrap(new Uint8Array(validatePngImage(image)));
			return captureDesktopMediaWindow(window.sourceId, signal);
		},
		async getScreenshot(rect) {
			const value = await invoke<unknown>('ash:host:screenshot', rect);
			if (value === undefined) return undefined;
			if (!(value instanceof Uint8Array) || value.byteLength === 0 || value.byteLength > 20 * 1024 * 1024) throw new TypeError('Invalid screenshot image');
			return VSBuffer.wrap(new Uint8Array(value));
		},
		getTitleBarStyle: async () => parseTitleBarStyle(await invoke<unknown>(NATIVE_HOST_GET_TITLE_BAR_STYLE_CHANNEL)),
		getWindowClientSize: async windowName => validateWindowClientSize(await invoke<unknown>(WINDOW_OPERATION_CHANNEL, { kind: 'getClientSize', ...(windowName === undefined ? {} : { windowName }) })),
		onDidChangeWindowClientSize: (listener, windowName) => subscribe<unknown>(WINDOW_CLIENT_SIZE_CHANGED_CHANNEL, value => {
			const event = validateWindowClientSizeEvent(value);
			if (event.windowName === windowName) listener(event.size);
		}),
		async isAdmin(): Promise<boolean> {
			const value = await invoke<unknown>(NATIVE_HOST_IS_ADMIN_CHANNEL);
			if (typeof value !== 'boolean') { throw new TypeError('Invalid desktop privilege result'); }
			return value;
		},
		isGPUCompositingEnabled: async () => validateCompositing(await gpu.call('isGPUCompositingEnabled')),
		get onDidChangeGPUCompositing() { return Event.map(gpu.listen<unknown>('onDidChangeGPUCompositing'), validateCompositing); },
		getOSColorScheme: async () => validateColorScheme(await colors.call<unknown>('getOSColorScheme')),
		onDidChangeColorScheme: listener => colors.listen<unknown>('onDidChangeColorScheme')(value => listener(validateColorScheme(value))),
		showMessageBox,
		listWindows: async windowName => {
			const windows = await invoke<unknown>(WINDOW_OPERATION_CHANNEL, { kind: 'list', ...(windowName === undefined ? {} : { windowName }) });
			if (!Array.isArray(windows)) throw new TypeError('Invalid native window list');
			return windows.map(validateWorkbenchWindowInfo);
		},
		focusWindowById: windowId => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'focus', windowId }),
		focusWindow: windowName => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'focusSelf', ...(windowName === undefined ? {} : { windowName }) }),
		closeWindow: windowName => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'close', ...(windowName === undefined ? {} : { windowName }) }),
		closeOtherWindows: () => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'closeOthers' }),
		getZoomLevel: windowName => invoke<number>(WINDOW_OPERATION_CHANNEL, { kind: 'getZoom', ...(windowName === undefined ? {} : { windowName }) }),
		onDidChangeZoomLevel: listener => subscribe<number>(WINDOW_ZOOM_CHANGED_CHANNEL, listener),
		setZoomLevel: (level, windowName, allWindows) => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'setZoom', level, ...(windowName === undefined ? {} : { windowName }), ...(allWindows ? { allWindows: true } : {}) }),
		getAuxiliaryWindowInitialization: async windowName => validateAuxiliaryWindowInitialization(
			await invoke<unknown>(WINDOW_OPERATION_CHANNEL, { kind: 'getAuxiliaryInitialization', windowName }),
		),
		onDidChangeAuxiliaryWindowState: listener => subscribe<unknown>(AUXILIARY_WINDOW_STATE_CHANGED_CHANNEL, value => listener(validateAuxiliaryWindowStateEvent(value))),
		isAlwaysOnTop: windowName => invoke<boolean>(WINDOW_OPERATION_CHANNEL, { kind: 'getAlwaysOnTop', ...(windowName === undefined ? {} : { windowName }) }),
		setAlwaysOnTop: (enabled, windowName) => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'setAlwaysOnTop', enabled, ...(windowName === undefined ? {} : { windowName }) }),
		onDidChangeWindowAlwaysOnTop: listener => subscribe<unknown>(WINDOW_ALWAYS_ON_TOP_CHANGED_CHANNEL, value => listener(validateWindowAlwaysOnTopChangedEvent(value))),
		performNativeTabAction: action => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'nativeTab', action }),
		openNewWindowTab: () => invoke<void>(WINDOW_OPERATION_CHANNEL, { kind: 'newTab' }),
		pickFolder: () => invoke<string | undefined>(NATIVE_HOST_PICK_FOLDER_CHANNEL),
		showOpenDialog: async options => validateOpenDialogResult(await invoke<unknown>(NATIVE_HOST_PICK_FILE_CHANNEL, options)),
		openWorkspace: (root, forceNewWindow) => invoke<void>(NATIVE_HOST_OPEN_WORKSPACE_CHANNEL, forceNewWindow ? { root, forceNewWindow } : root),
		openWindow: options => invoke<void>(NATIVE_HOST_OPEN_WINDOW_CHANNEL, options),
		openAgentsWindow: options => invoke<void>(NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL, options),
		async moveTerminalToWindow(transfer, targetWindowId) {
			const result = await invoke<unknown>(NATIVE_HOST_TERMINAL_MOVE_CHANNEL, { transfer, ...(targetWindowId === undefined ? {} : { targetWindowId }) });
			return validateTerminalWindowTransferResult(result);
		},
		async takeTerminalTransfer() {
			const value = await invoke<unknown>(NATIVE_HOST_TERMINAL_TAKE_CHANNEL);
			return value === undefined ? undefined : validateTerminalWindowTransfer(value);
		},
		completeTerminalTransfer: result => invoke<void>(NATIVE_HOST_TERMINAL_COMPLETE_CHANNEL, result),
		onDidRequestTerminalTransfer: listener => subscribe<void>(NATIVE_HOST_TERMINAL_REQUEST_CHANNEL, listener),
		getAgentHostEditorState: async () => validateAgentHostEditorState(await invoke<unknown>(AGENT_HOST_EDITOR_STATE_CHANNEL)),
		updateAgentHostEditorState: update => invoke<void>(AGENT_HOST_EDITOR_UPDATE_CHANNEL, update),
		onDidChangeAgentHostEditorState: listener => subscribe<unknown>(AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL, value => listener(validateAgentHostEditorState(value))),
		claimAgentsWindowInvitation: async resource => validateAgentsWindowInvitation(await invoke<unknown>(AGENTS_WINDOW_INVITATION_CLAIM_CHANNEL, resource)),
		markAgentsWindowInvitationShown: id => invoke<void>(AGENTS_WINDOW_INVITATION_SHOWN_CHANNEL, id),
		releaseAgentsWindowInvitation: id => invoke<void>(AGENTS_WINDOW_INVITATION_RELEASE_CHANNEL, id),
		syncSystemWideKeybindings: async keybindings => validateSystemWideKeybindingsResult(await invoke<unknown>(NATIVE_HOST_SYNC_SYSTEM_WIDE_KEYBINDINGS_CHANNEL, keybindings)),
		openExternal: target => invoke<boolean>('ash:host:openExternal', target),
		onDidRequestOpenExternalUri: listener => subscribe<unknown>(WINDOW_OPEN_EXTERNAL_URI_CHANNEL, value => {
			if (typeof value === 'string') { listener(normalizeExternalUrl(value)); return; }
			if (typeof value !== 'object' || !value || !('url' in value) || typeof value.url !== 'string'
				|| !('sourceWindowName' in value) || typeof value.sourceWindowName !== 'string') {
				throw new TypeError('Invalid external URL request');
			}
			listener(normalizeExternalUrl(value.url), value.sourceWindowName);
		}),
		previewFile: path => invoke<void>(NATIVE_HOST_PREVIEW_FILE_CHANNEL, path),
		revealFile: path => invoke<void>(NATIVE_HOST_REVEAL_FILE_CHANNEL, path),
		setWindowTheme: (theme) => invoke<void>(NATIVE_HOST_SET_WINDOW_THEME_CHANNEL, theme),
		async setWindowMaterial(options) {
			const result = await invoke<unknown>(NATIVE_HOST_SET_WINDOW_MATERIAL_CHANNEL, options);
			if (result !== 'none' && result !== 'mica' && result !== 'appkit-sidebar' && result !== 'sidebar-vibrancy') throw new TypeError('Invalid window material');
			return result;
		},
		setWindowDimmed: dimmed => invoke<void>(NATIVE_HOST_SET_WINDOW_DIMMED_CHANNEL, dimmed),
		toggleDeveloperTools: () => invoke<void>(NATIVE_HOST_TOGGLE_DEVELOPER_TOOLS_CHANNEL),
		showSaveDialog: async options => validateSaveDialogResult(await invoke<unknown>(NATIVE_HOST_SAVE_FILE_CHANNEL, options)),
		async isAccessibilitySupportEnabled(): Promise<boolean> {
			return validateAccessibilitySupport(await invoke<unknown>(NATIVE_HOST_GET_ACCESSIBILITY_SUPPORT_CHANNEL));
		},
		onDidChangeAccessibilitySupport(listener) {
			return subscribe<unknown>(NATIVE_HOST_ACCESSIBILITY_SUPPORT_CHANGED_CHANNEL, (value) => listener(validateAccessibilitySupport(value)));
		},
	};
}

/** Windows/Linux expose a selected window as a desktop stream; stop every track after one frame. */
async function captureDesktopMediaWindow(sourceId: string, signal: AbortSignal): Promise<VSBuffer> {
	signal.throwIfAborted();
	const video = document.createElement('video');
	video.muted = true;
	let closed = false;
	let stream: MediaStream | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let frameCallback: number | undefined;
	try {
		const capture = async (): Promise<VSBuffer> => {
			const acquired = await navigator.mediaDevices.getUserMedia({
				audio: false, video: {
					mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: 8192, maxHeight: 8192 },
				} as MediaTrackConstraints
			});
			if (closed) {
				acquired.getTracks().forEach(track => track.stop());
				throw new Error('Application window capture timed out');
			}
			stream = acquired;
			video.srcObject = stream;
			await video.play();
			if (closed) throw new Error('Application window capture timed out');
			await new Promise<void>(resolve => {
				frameCallback = video.requestVideoFrameCallback(() => { frameCallback = undefined; resolve(); });
			});
			if (closed) throw new Error('Application window capture timed out');
			const canvas = document.createElement('canvas');
			canvas.width = video.videoWidth;
			canvas.height = video.videoHeight;
			if (!canvas.width || !canvas.height || canvas.width * canvas.height > 67_108_864) throw new Error('Invalid application window dimensions');
			canvas.getContext('2d')!.drawImage(video, 0, 0);
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
			if (!blob) throw new Error('Application window capture failed');
			return VSBuffer.wrap(new Uint8Array(validatePngImage(new Uint8Array(await blob.arrayBuffer()))));
		};
		return await raceCancellationError(Promise.race([capture(), new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error('Application window capture timed out')), 5000);
		})]), signal);
	} finally {
		closed = true;
		clearTimeout(timer);
		if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
		video.pause();
		video.srcObject = null;
		stream?.getTracks().forEach(track => track.stop());
	}
}
