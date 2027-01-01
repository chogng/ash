import { execFile } from 'node:child_process';
import { access, constants, readlink, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { TaskQueue } from '../../../base/common/async.js';
import type { Event } from '../../../base/common/event.js';
import { localize } from '../../../nls.js';
import { SCREENSHOT_MAX_BYTES, SCREENSHOT_MAX_PIXELS, type INativeAppWindows, type IAppWindowOptions, type DesktopScreenshot } from '../common/native.js';
import type { BrowserWindow } from 'electron/main';
import type { IRectangle } from '../../window/common/window.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import {
	AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL,
	validateAgentHostEditorState,
	type IShellCommandService,
	type ITerminalWindowTransfer,
	type ITerminalWindowTransferResult,
	type IWindowMaterialOptions,
	type WindowMaterial,
} from '../common/nativeHost.js';
import type { INativeHostMainService } from './nativeHostIpc.js';
import {
	AgentsWindowInvitationState,
	AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY,
	AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY,
	AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY,
	EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY,
	type IAgentHostEditorState,
} from '../../chat/common/agentsWindowInvitation.js';
import { IDialogMainService } from '../../dialogs/electron-main/dialogMainService.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { VSBuffer } from '../../../base/common/buffer.js';

/** Main owns the sender's capture target and converts CSS coordinates to window DIPs. */
export async function getScreenshot(window: BrowserWindow, rect?: IRectangle): Promise<VSBuffer | undefined> {
	if (window.isDestroyed() || window.webContents.isDestroyed()) return undefined;
	const zoom = window.webContents.getZoomFactor();
	const bounds = window.getContentBounds();
	if (rect && ((rect.x + rect.width) * zoom > bounds.width + 1 || (rect.y + rect.height) * zoom > bounds.height + 1)) {
		throw new RangeError('Screenshot rectangle is outside the window');
	}
	// Round both edges onto the same DIP grid; outward rounding adds pixels at fractional zoom.
	const clip = rect ? {
		x: Math.round(rect.x * zoom), y: Math.round(rect.y * zoom),
		width: Math.max(1, Math.round((rect.x + rect.width) * zoom) - Math.round(rect.x * zoom)),
		height: Math.max(1, Math.round((rect.y + rect.height) * zoom) - Math.round(rect.y * zoom)),
	} : undefined;
	const image = await window.webContents.capturePage(clip);
	if (window.isDestroyed() || window.webContents.isDestroyed()) return undefined;
	const bytes = image.toPNG();
	if (image.isEmpty() || bytes.byteLength === 0 || bytes.byteLength > 20 * 1024 * 1024) throw new Error('Screenshot image is empty or too large');
	return VSBuffer.wrap(new Uint8Array(bytes));
}

/** Acquires display pixels only; the image-view host owns selection windows and output actions. */
export async function getDesktopScreenshots(): Promise<readonly DesktopScreenshot[]> {
	const { desktopCapturer, screen } = await import('electron/main');
	const displays = screen.getAllDisplays();
	const width = Math.max(...displays.map(display => Math.ceil(display.size.width * display.scaleFactor)));
	const height = Math.max(...displays.map(display => Math.ceil(display.size.height * display.scaleFactor)));
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width * height > SCREENSHOT_MAX_PIXELS) throw new Error('ScreenshotTooLarge');
	// Freeze every display before the caller can show overlays, including mixed-DPI desktops.
	const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false }).catch(error => {
		throw new Error('ScreenshotUnavailable', { cause: error });
	});
	return displays.map(display => {
		const source = sources.find(candidate => candidate.display_id === String(display.id));
		// Enumeration order is not a reliable display identity.
		if (!source || source.thumbnail.isEmpty()) throw new Error('ScreenshotUnavailable');
		const bytes = source.thumbnail.toPNG();
		const size = source.thumbnail.getSize();
		if (!bytes.byteLength || bytes.byteLength > SCREENSHOT_MAX_BYTES || size.width * size.height > SCREENSHOT_MAX_PIXELS) throw new Error('ScreenshotTooLarge');
		return { displayId: display.id, bounds: { ...display.bounds }, image: VSBuffer.wrap(new Uint8Array(bytes)) };
	});
}

/** Reads the desktop process's effective privilege, independently of its App Server. */
export async function isAdmin(): Promise<boolean> {
	if (process.platform === 'win32') {
		const { default: isElevated } = await import('native-is-elevated');
		return isElevated();
	}
	return process.geteuid!() === 0;
}

/** All desktop windows share the same installation. The CLI owns package validation, locking and version selection. */
export function createShellCommandService(installerDirectory: string, env = process.env): IShellCommandService {
	const queue = new TaskQueue();
	const windows = process.platform === 'win32';
	const bin = env.ASH_BIN_DIR || (windows
		? join(env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps')
		: join(env.HOME || homedir(), '.local', 'bin'));
	// An explicit launcher directory selects one installation, even when another one is on PATH.
	const directories = env.ASH_BIN_DIR ? [bin].filter(isAbsolute) : [...new Set([bin, ...(env.PATH ?? '').split(delimiter)].filter(isAbsolute))];
	const run = promisify(execFile);
	const options = { env, cwd: homedir(), windowsHide: true, timeout: 15 * 60_000 };
	const version = (file: string) => run(file, ['--version'], { ...options, timeout: 5000 });

	async function managedLauncher(directory: string): Promise<string | undefined> {
		// The Windows adapter forwards argv directly. Never pass conversation IDs through ash.cmd.
		const launcher = join(directory, windows ? 'ash-launcher.exe' : 'ash');
		try {
			if (windows) {
				await access(join(directory, 'ash-launcher.json'));
			} else if (!(await readlink(launcher)).endsWith('/current/bin/ash')) {
				return undefined;
			}
			// The adapter can outlive its selected package. The CLI handles --version without opening a profile.
			await version(launcher);
			return launcher;
		} catch { return undefined; }
	}

	async function findManagedLauncher(): Promise<string | undefined> {
		for (const directory of directories) {
			const launcher = await managedLauncher(directory);
			if (launcher) return launcher;
		}
		return undefined;
	}

	async function maintain(...args: ['update'] | ['uninstall'] | ['uninstall', '--purge']): Promise<string> {
		const launcher = await findManagedLauncher();
		if (!launcher) throw new Error(localize('workbench.cli.notManaged', 'No managed Ash CLI installation was found. Run Install Ash CLI first.'));
		const { stdout } = await run(launcher, args, options);
		return stdout.trim();
	}

	return {
		async resolveShellCommand() {
			const managed = await findManagedLauncher();
			if (managed) return managed;
			// Existing standalone builds can resume sessions. Some Unix systems also ship a shell named ash.
			for (const directory of directories) {
				const candidate = join(directory, windows ? 'ash.exe' : 'ash');
				if (relative(process.execPath, candidate) === '') continue;
				try {
					await access(candidate, constants.X_OK);
					const { stdout } = await version(candidate);
					if (/^ash \d+\./i.test(stdout)) return candidate;
				} catch { /* Try the next executable on PATH. */ }
			}
			return undefined;
		},
		installShellCommand: () => queue.schedule(async () => {
			const existing = await findManagedLauncher();
			if (existing) return existing;
			if (!isAbsolute(bin)) throw new Error(localize('workbench.cli.invalidBin', 'Ash CLI requires an absolute launcher directory.'));
			if (windows) {
				const powershell = join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
				// Windows PowerShell must discover its own Get-FileHash, even when Desktop inherited PowerShell 7 modules.
				const installerEnv = Object.fromEntries(Object.entries(env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
				await run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', join(installerDirectory, 'install.ps1')], { ...options, env: installerEnv });
			} else {
				await run('/bin/sh', [join(installerDirectory, 'install.sh')], options);
			}
			const launcher = await managedLauncher(bin);
			if (!launcher) throw new Error(localize('workbench.cli.launcherMissing', 'No managed Ash CLI launcher was found in {0}. Check for an existing command or set ASH_BIN_DIR to another directory.', bin));
			return launcher;
		}),
		updateShellCommand: () => queue.schedule(() => maintain('update')),
		uninstallShellCommand: removeData => queue.schedule(() => removeData === true ? maintain('uninstall', '--purge') : maintain('uninstall')),
	};
}

interface TerminalTransferWindow {
	readonly workspaceId: string;
	readonly remoteAuthority: string | undefined;
	requestTransfer(): void;
}

interface PendingTerminalTransfer {
	readonly transfer: ITerminalWindowTransfer;
	readonly sourceWindowId: number;
	readonly workspaceId: string;
	readonly remoteAuthority: string | undefined;
	targetWindowId: number | undefined;
	claimed: boolean;
	sourceReleased: boolean;
	readonly timer: ReturnType<typeof setTimeout>;
	readonly resolve: (result: ITerminalWindowTransferResult) => void;
	readonly reject: (error: Error) => void;
}

/** Holds opaque terminal handoffs only for the lifetime of their two trusted windows. */
export class TerminalWindowTransferHost extends Disposable {
	private readonly pending = new Map<string, PendingTerminalTransfer>();

	constructor(private readonly host: {
		getWindow(windowId: number): TerminalTransferWindow | undefined;
		openWindow(sourceWindowId: number): Promise<number>;
	}) {
		super();
		this._register(toDisposable(() => {
			for (const pending of [...this.pending.values()]) this.finish(pending, new Error('Terminal transfer host closed'));
		}));
	}

	move(sourceWindowId: number, transfer: ITerminalWindowTransfer, targetWindowId?: number): Promise<ITerminalWindowTransferResult> {
		// Preflight validates a live credential too, but an actual offer must have
		// completed detach and carry its bounded handoff lease.
		if (transfer.lease.reconnectGracePeriodMillis === 0) return Promise.reject(new Error('Terminal transfer requires a detached lease'));
		const source = this.host.getWindow(sourceWindowId);
		if (this.isDisposed || !source) return Promise.reject(new Error('Terminal source window is unavailable'));
		const sourceBusy = [...this.pending.values()].some(pending => pending.sourceWindowId === sourceWindowId || pending.targetWindowId === sourceWindowId);
		if (this.pending.has(transfer.id) || this.pending.size >= 16 || sourceBusy) return Promise.reject(new Error('Terminal transfer is already pending'));
		if (targetWindowId === sourceWindowId) return Promise.reject(new Error('Terminal transfer requires another window'));
		return new Promise<ITerminalWindowTransferResult>((resolve, reject) => {
			const pending: PendingTerminalTransfer = {
				transfer, sourceWindowId, workspaceId: source.workspaceId, remoteAuthority: source.remoteAuthority,
				targetWindowId: undefined, claimed: false, sourceReleased: false, resolve, reject,
				// Leave time for the source to reattach before the execution owner's lease expires.
				timer: setTimeout(
					() => this.finish(pending, new Error('Terminal transfer timed out')),
					Math.max(0, Math.min(25_000, transfer.lease.reconnectGracePeriodMillis - 1_000)),
				),
			};
			this.pending.set(transfer.id, pending);
			void this.offer(pending, targetWindowId).catch(error => {
				this.finish(pending, error instanceof Error ? error : new Error('Terminal target window could not be opened'));
			});
		});
	}

	take(targetWindowId: number): ITerminalWindowTransfer | undefined {
		for (const pending of this.pending.values()) {
			if (pending.targetWindowId !== targetWindowId || pending.claimed) continue;
			if (!this.validWindows(pending)) {
				this.finish(pending, new Error('Terminal transfer window changed'));
				continue;
			}
			pending.claimed = true;
			return pending.transfer;
		}
		return undefined;
	}

	complete(targetWindowId: number, result: ITerminalWindowTransferResult): void {
		const pending = this.pending.get(result.id);
		if (!pending || pending.targetWindowId !== targetWindowId || !pending.claimed) throw new Error('Terminal transfer is not owned by this window');
		if (!this.validWindows(pending)) {
			this.finish(pending, new Error('Terminal transfer window changed'));
			throw new Error('Terminal transfer window changed');
		}
		if (result.lease && (result.lease.terminalId !== pending.transfer.lease.terminalId || result.lease.dirId !== pending.transfer.lease.dirId)) {
			throw new Error('Terminal rollback lease belongs to another process');
		}
		this.finish(pending, result);
	}

	resetWindow(windowId: number): void {
		for (const pending of [...this.pending.values()]) {
			if (pending.targetWindowId === windowId || pending.sourceWindowId === windowId && !pending.claimed) {
				this.finish(pending, new Error('Terminal transfer window closed or reloaded'));
			} else if (pending.sourceWindowId === windowId) {
				// Once claimed, only the target may finish. Source teardown must not
				// turn a successful PTY attachment into a failed transfer/cleanup.
				pending.sourceReleased = true;
			}
		}
	}

	private async offer(pending: PendingTerminalTransfer, selectedWindowId: number | undefined): Promise<void> {
		const targetWindowId = selectedWindowId ?? await this.host.openWindow(pending.sourceWindowId);
		if (this.pending.get(pending.transfer.id) !== pending) return;
		const targetBusy = [...this.pending.values()].some(other => other !== pending && (other.sourceWindowId === targetWindowId || other.targetWindowId === targetWindowId));
		if (targetBusy) throw new Error('Terminal target window already has a pending transfer');
		pending.targetWindowId = targetWindowId;
		if (targetWindowId === pending.sourceWindowId || !this.validWindows(pending)) {
			throw new Error('Terminal transfer requires the same workspace and execution host');
		}
		this.host.getWindow(targetWindowId)!.requestTransfer();
	}

	private validWindows(pending: PendingTerminalTransfer): boolean {
		const source = this.host.getWindow(pending.sourceWindowId);
		const target = pending.targetWindowId === undefined ? undefined : this.host.getWindow(pending.targetWindowId);
		const matches = (window: TerminalTransferWindow | undefined): boolean => !!window
			&& window.workspaceId === pending.workspaceId
			&& window.remoteAuthority === pending.remoteAuthority;
		return matches(target) && (pending.sourceReleased && pending.claimed || matches(source));
	}

	private finish(pending: PendingTerminalTransfer, outcome: ITerminalWindowTransferResult | Error): void {
		if (this.pending.get(pending.transfer.id) !== pending) return;
		this.pending.delete(pending.transfer.id);
		clearTimeout(pending.timer);
		if (outcome instanceof Error) pending.reject(outcome);
		else pending.resolve(outcome);
	}
}

/** Enumeration acquires metadata only. Pixel capture remains an explicit, separate request. */
export async function getAppWindows(options: IAppWindowOptions = {}): Promise<INativeAppWindows> {
	const wayland = process.platform === 'linux' && process.env.XDG_SESSION_TYPE?.startsWith('wayland') && process.env.WAYLAND_DISPLAY;
	if (wayland && !options.interactive) return { kind: 'systemPicker' };

	const { BrowserWindow, desktopCapturer, systemPreferences } = await import('electron/main');
	const list = () => desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: !!options.includeIcons });
	function readIcon(source: Electron.DesktopCapturerSource): string | undefined {
		if (!options.includeIcons || !source.appIcon || source.appIcon.isEmpty()) return;
		const icon = source.appIcon.resize({ width: 32, height: 32 }).toDataURL();
		return icon.length <= 32768 ? icon : undefined;
	}

	if (process.platform === 'darwin') {
		if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') return { kind: 'permissionRequired' };
		const { getMacScreenWindows } = await import('./macScreenWindows.js');
		const windows = await getMacScreenWindows();
		if (!options.includeIcons) return { kind: 'windows', windows };
		// Keep Core Graphics stacking order and off-Space windows even if Electron has no icon.
		const icons = new Map<string, string>();
		for (const source of await list().catch(() => [])) {
			const icon = readIcon(source);
			if (icon) icons.set(source.id.split(':')[1], icon);
		}
		return {
			kind: 'windows', windows: windows.map(window => {
				const iconDataUrl = icons.get(window.sourceId.split(':')[1]);
				return iconDataUrl ? { ...window, iconDataUrl } : window;
			})
		};
	}
	const sources = await list();
	const own = new Set(BrowserWindow.getAllWindows().filter(window => !window.isDestroyed()).map(window => window.getMediaSourceId().split(':')[1]));
	return {
		kind: 'windows', windows: sources.filter(source => !own.has(source.id.split(':')[1])).map(source => {
			const iconDataUrl = readIcon(source);
			return { sourceId: source.id, title: source.name, ...(iconDataUrl ? { iconDataUrl } : {}) };
		})
	};
}

export async function captureAppWindow(sourceId: string): Promise<VSBuffer | undefined> {
	if (process.platform !== 'darwin') return undefined;
	const { captureMacWindow } = await import('./macScreenWindows.js');
	const bytes = await captureMacWindow(sourceId);
	const { validatePngImage } = await import('../../imageResize/common/imageData.js');
	return VSBuffer.wrap(new Uint8Array(validatePngImage(bytes)));
}

export interface NativeHostWindowHandle {
	readonly onWillLoad: Event<unknown>;
	send(channel: string, ...args: unknown[]): void;
	updateWindowControls(options: { readonly backgroundColor?: string; readonly foregroundColor?: string; readonly backdropColor?: string; readonly dimmed?: boolean; }): void;
	setWindowMaterial(options: IWindowMaterialOptions | null): WindowMaterial;
}

export interface NativeHostMainServiceOptions {
	readonly shellCommandInstallerDirectory?: string;
	readonly terminalTransferHost: {
		getWindow(windowId: number): TerminalTransferWindow | undefined;
		openWindow(sourceWindowId: number): Promise<number>;
	};
	readonly isWorkbenchWindow: (windowId: number) => boolean;
	readonly getWindowHandle: (windowId: number) => NativeHostWindowHandle | undefined;
	readonly isAccessibilitySupportEnabled?: () => boolean;
	readonly revealFile?: (path: string) => void;
}

export type WindowNativeHostOverrides = Pick<
	INativeHostMainService,
	'getTitleBarStyle' | 'openWindow' | 'openWorkspace' | 'openAgentsWindow' | 'syncSystemWideKeybindings'
>;

const invitationStorage = { scope: StorageScope.APPLICATION, id: 'application' } as const;

function loadElectron(): typeof import('electron') {
	return createRequire(import.meta.url)('electron') as typeof import('electron');
}

/** Owns main-process native window operations, CLI shell commands, terminal window handoffs, and invitation history. */
export class NativeHostMainService extends Disposable {
	public readonly shellCommands: IShellCommandService;
	public readonly terminalWindowTransfers: TerminalWindowTransferHost;
	private agentsWindowInvitations: AgentsWindowInvitationState | undefined;
	private invitationPersistence: Promise<void> = Promise.resolve();

	constructor(
		private readonly options: NativeHostMainServiceOptions,
		@IDialogMainService private readonly dialogs: IDialogMainService<BrowserWindow>,
		@IApplicationStorageMainService private readonly storage: IApplicationStorageMainService,
		@ILogService private readonly logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const installerDirectory = options.shellCommandInstallerDirectory
			?? instantiationService.getOptional(IEnvironmentMainService)?.shellCommandInstallerDirectory;
		if (!installerDirectory) {
			throw new Error('NativeHostMainService requires shellCommandInstallerDirectory or IEnvironmentMainService');
		}
		this.shellCommands = createShellCommandService(installerDirectory);
		this.terminalWindowTransfers = this._register(new TerminalWindowTransferHost(options.terminalTransferHost));
	}

	public async initialize(): Promise<void> {
		if (this.agentsWindowInvitations) return;
		const snapshot = await this.storage.getItems(invitationStorage);
		if (this.isDisposed) return;
		const invitationItems = snapshot.entries;
		let invitationHistory: Pick<IAgentHostEditorState, 'editorSessionCount' | 'lastShown' | 'agentsWindowSessionCount' | 'lastAgentsWindowSessionCreated'> = {
			editorSessionCount: 0, lastShown: undefined, agentsWindowSessionCount: 0, lastAgentsWindowSessionCreated: undefined,
		};
		try {
			const number = (key: string): number | undefined => invitationItems[key] ? JSON.parse(invitationItems[key]!.value) as number : undefined;
			const restored = validateAgentHostEditorState({
				...invitationHistory, revision: 0, sessions: [], invitation: undefined,
				editorSessionCount: number(EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY) ?? 0,
				agentsWindowSessionCount: number(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY) ?? 0,
				lastAgentsWindowSessionCreated: number(AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY),
				lastShown: invitationItems[AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY] ? JSON.parse(invitationItems[AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY]!.value) : undefined,
			});
			invitationHistory = {
				editorSessionCount: restored.editorSessionCount,
				lastShown: restored.lastShown,
				agentsWindowSessionCount: restored.agentsWindowSessionCount,
				lastAgentsWindowSessionCreated: restored.lastAgentsWindowSessionCreated,
			};
		} catch (error) {
			this.logService.error('windowInvitation', 'Ignoring invalid invitation history', error);
		}
		const invitations = this.agentsWindowInvitations = this._register(new AgentsWindowInvitationState(Date.now, invitationHistory));
		this._register(invitations.onDidChange(state => {
			const history = {
				editorSessionCount: state.editorSessionCount,
				lastShown: state.lastShown,
				agentsWindowSessionCount: state.agentsWindowSessionCount,
				lastAgentsWindowSessionCreated: state.lastAgentsWindowSessionCreated,
			};
			if (JSON.stringify(history) === JSON.stringify(invitationHistory)) return;
			const previousHistory = invitationHistory;
			invitationHistory = history;
			this.invitationPersistence = this.invitationPersistence.catch(() => { }).then(async () => {
				for (const [key, value] of [
					[EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY, history.editorSessionCount],
					[AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, history.agentsWindowSessionCount],
					[AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY, history.lastAgentsWindowSessionCreated],
					[AGENTS_WINDOW_INVITATION_IMPRESSION_STORAGE_KEY, history.lastShown],
				] as const) {
					await this.storage.updateItems(invitationStorage, key, value === undefined ? null : { value: JSON.stringify(value), target: StorageTarget.MACHINE });
				}
			});
			void this.invitationPersistence.catch(error => {
				if (invitationHistory === history) invitationHistory = previousHistory;
				this.logService.error('windowInvitation', 'Could not persist invitation history', error);
			});
		}));
	}

	public flushInvitations(): Promise<void> {
		return this.invitationPersistence.catch(() => { });
	}

	public createWindowHost(
		window: BrowserWindow,
		windowDisposables: DisposableStore,
		overrides: WindowNativeHostOverrides,
	): INativeHostMainService {
		const invitations = this.requireInvitations();
		const contents = window.webContents;
		const resetRendererState = (): void => {
			invitations.resetWindow(window.id);
			this.terminalWindowTransfers.resetWindow(window.id);
		};
		const handle = this.options.getWindowHandle(window.id);
		if (handle) windowDisposables.add(handle.onWillLoad(resetRendererState));
		contents.on('render-process-gone', resetRendererState);
		windowDisposables.add(invitations.onDidChange(state => {
			this.options.getWindowHandle(window.id)?.send(AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL, state);
		}));
		windowDisposables.add(toDisposable(() => {
			contents.off('render-process-gone', resetRendererState);
			resetRendererState();
		}));
		return {
			...overrides,
			moveTerminalToWindow: (transfer, targetWindowId) => this.terminalWindowTransfers.move(window.id, transfer, targetWindowId),
			takeTerminalTransfer: () => this.terminalWindowTransfers.take(window.id),
			completeTerminalTransfer: result => this.terminalWindowTransfers.complete(window.id, result),
			getAgentHostEditorState: () => invitations.getState(),
			updateAgentHostEditorState: async update => {
				// The router binds this closure to the sender; renderer payloads never choose a window ID.
				if (this.options.isWorkbenchWindow(window.id)) invitations.update(window.id, update);
				else if (update.kind === 'request') invitations.update(undefined, update);
				await this.invitationPersistence;
			},
			claimAgentsWindowInvitation: resource => !window.isDestroyed() && window.isFocused() && this.options.isWorkbenchWindow(window.id)
				? invitations.claim(window.id, resource)
				: undefined,
			markAgentsWindowInvitationShown: async id => {
				if (!window.isDestroyed() && window.isFocused()) invitations.markShown(window.id, id);
				await this.invitationPersistence;
			},
			releaseAgentsWindowInvitation: id => invitations.release(window.id, id),
			isAdmin,
			...this.shellCommands,
			performDialogOperation: operation => this.dialogs.perform(window, operation),
			pickFolder: async () => {
				const result = await this.dialogs.showOpenDialog({ title: 'Add Directory', properties: ['openDirectory'] }, window);
				return result.canceled ? undefined : result.filePaths[0];
			},
			showOpenDialog: options => this.dialogs.showOpenDialog(options, window),
			showSaveDialog: options => this.dialogs.showSaveDialog(options, window),
			previewFile: async path => {
				if (process.platform !== 'darwin' || !isAbsolute(path)) throw new TypeError('Quick Look requires a local macOS file');
				if ((await stat(path)).isFile() && !window.isDestroyed()) window.previewFile(path);
			},
			revealFile: path => {
				if (!isAbsolute(path)) throw new TypeError('File path to reveal must be absolute');
				if (this.options.revealFile) this.options.revealFile(path);
				else loadElectron().shell.showItemInFolder(path);
			},
			isAccessibilitySupportEnabled: () => this.options.isAccessibilitySupportEnabled
				? this.options.isAccessibilitySupportEnabled()
				: loadElectron().app.isAccessibilitySupportEnabled(),
			setWindowTheme: theme => this.options.getWindowHandle(window.id)!.updateWindowControls({
				backgroundColor: theme.backgroundColor, foregroundColor: theme.symbolColor, backdropColor: theme.backdropColor,
			}),
			setWindowMaterial: options => this.options.getWindowHandle(window.id)!.setWindowMaterial(options),
			setWindowDimmed: dimmed => this.options.getWindowHandle(window.id)!.updateWindowControls({ dimmed }),
			toggleDeveloperTools: () => window.webContents.toggleDevTools(),
		};
	}

	private requireInvitations(): AgentsWindowInvitationState {
		if (!this.agentsWindowInvitations) throw new Error('NativeHostMainService is not initialized');
		return this.agentsWindowInvitations;
	}
}
