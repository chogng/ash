import { app, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { type DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';
import type { IpcRoute } from '../../ipc/electron-main/trustedIpcRouter.js';
import { IWindowsMainService } from '../../windows/electron-main/windows.js';
import type { DevelopmentEvent, DevelopmentLaunch, DevelopmentRequest } from '../common/extensionHostDebug.js';
import { DEVELOPMENT_EVENT, DEVELOPMENT_LAUNCH, DEVELOPMENT_PROJECT, DEVELOPMENT_RELOAD, DEVELOPMENT_REPORT, DEVELOPMENT_REQUEST, DEVELOPMENT_STOP, validateDevelopmentEvent, validateDevelopmentLaunch, validateDevelopmentRequest } from '../common/extensionHostDebugIpc.js';

const source = process.env.ASH_EXTENSION_DEVELOPMENT;
delete process.env.ASH_EXTENSION_DEVELOPMENT;
delete process.env.ASH_EXTENSION_DEVELOPMENT_ROOT;
const development = source && process.connected ? validateDevelopmentLaunch(JSON.parse(source)) : undefined;
if (!development) delete process.env.ASH_EXTENSION_DEBUG_PIPE;
if (development) {
	// Scope the managed App Server to the same declared source as the child window.
	process.env.ASH_EXTENSION_DEVELOPMENT_ROOT = join(development.root, development.path);
	process.once('disconnect', () => app.quit());
	app.on('window-all-closed', () => app.quit());
}

/** Trusted IPC is bound to the calling renderer, including after navigation.
 * WindowsMainService owns the isolated processes and their termination barrier. */
export class ElectronExtensionHostDebugBroadcastChannel {
	private receiverWindow?: BrowserWindow;

	constructor(@IWindowsMainService private readonly windows: IWindowsMainService) { }

	routes(window: BrowserWindow, lifetime: DisposableStore, folders: () => readonly URI[]): IpcRoute<unknown, unknown>[] {
		const contents = window.webContents;
		const owner = window.id;
		const invalidate = () => { void this.windows.closeExtensionDevelopmentHostWindow(owner); };
		const navigating = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
			if (mainFrame && !inPlace) invalidate();
		};
		contents.on('did-start-navigation', navigating);
		contents.on('render-process-gone', invalidate);
		lifetime.add(toDisposable(() => {
			contents.off('did-start-navigation', navigating);
			contents.off('render-process-gone', invalidate);
			invalidate();
		}));
		return [
			...this.projectRoutes('ide', window, lifetime),
			{
				channel: DEVELOPMENT_REQUEST,
				validate: validateDevelopmentRequest,
				invoke: value => this.windows.requestExtensionHostDebug(owner, value as DevelopmentRequest),
			},
			{
				channel: DEVELOPMENT_LAUNCH,
				validate: validateDevelopmentLaunch,
				invoke: value => {
					const launch = value as DevelopmentLaunch;
					if (development || !folders().some(uri => uri.scheme === 'file' && !uri.authority && uri.fsPath === launch.root)) {
						throw new Error('Invalid extension development workspace');
					}
					return this.windows.openExtensionDevelopmentHostWindow(owner, launch, event => {
						if (!lifetime.isDisposed && !contents.isDestroyed()) contents.send(DEVELOPMENT_EVENT, event);
					});
				},
			},
			{
				channel: DEVELOPMENT_STOP,
				validate: value => {
					if (typeof value !== 'string') throw new TypeError('Expected a development session ID');
					return value;
				},
				invoke: value => this.windows.closeExtensionDevelopmentHostWindow(owner, value as string),
			},
		];
	}

	/** Dual launches install once in the IDE. The Agents window observes the same profile. */
	projectRoutes(target: 'agents' | 'ide', window: BrowserWindow, lifetime: DisposableStore): IpcRoute<unknown, unknown>[] {
		const receiver = !this.receiverWindow && development && (development.target === 'agents' ? 'agents' : 'ide') === target ? development : undefined;
		if (receiver) {
			this.receiverWindow = window;
			const reload = (value: unknown) => {
				if ((value as { reload?: unknown; } | null)?.reload !== receiver.id || window.isDestroyed()) return;
				if (window.isMinimized()) window.restore();
				window.focus();
				window.webContents.send(DEVELOPMENT_RELOAD, receiver.id);
			};
			process.on('message', reload);
			lifetime.add(toDisposable(() => {
				process.off('message', reload);
				this.receiverWindow = undefined;
			}));
		}
		return [
			{ channel: DEVELOPMENT_PROJECT, validate: () => undefined, invoke: () => receiver },
			{
				channel: DEVELOPMENT_REPORT,
				validate: validateDevelopmentEvent,
				invoke: value => {
					const event = value as DevelopmentEvent;
					if (!receiver || event.id !== receiver.id || (event.kind !== 'output' && event.kind !== 'error')) throw new Error('Invalid development host');
					if (process.connected) process.send?.(event, () => { /* A disconnected parent owns shutdown. */ });
				},
			},
		];
	}
}
