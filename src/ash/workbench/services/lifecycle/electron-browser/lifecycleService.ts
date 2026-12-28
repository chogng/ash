import { Emitter } from '../../../../base/common/event.js';
import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { invoke, subscribe } from '../../../../platform/ipc/electron-browser/rendererIpc.js';
import { BrowserLifecycleService } from '../browser/lifecycleService.js';
import { ShutdownVetoError, type ShutdownReason } from '../common/lifecycle.js';
import { WINDOW_CLOSE_RESPONSE_CHANNEL, WINDOW_PREPARE_CLOSE_CHANNEL, WINDOW_PREPARE_QUIT_CHANNEL, WINDOW_PREPARE_LOAD_CHANNEL, WINDOW_PREPARE_RELOAD_CHANNEL } from '../../../../platform/window/common/window.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';

/** Coordinates Electron's close handshake with the renderer's shutdown join point. */
export class ElectronLifecycleService extends BrowserLifecycleService {
	private readonly reuseBlockers = new Set<() => boolean>();
	private readonly retained = this._register(new Emitter<void>());
	readonly onDidRetainWindow = this.retained.event;

	registerWindowReuseBlocker(blocker: () => boolean): IDisposable {
		this.reuseBlockers.add(blocker);
		return toDisposable(() => this.reuseBlockers.delete(blocker));
	}

	private canReuseWindow(): boolean {
		try {
			return !this.willShutdown && ![...this.reuseBlockers].some(blocked => blocked());
		} catch (error) {
			this.logService.warn('lifecycle', 'Failed to check window reuse', error);
			return false;
		}
	}

	/** The main process may send close requests only after Workbench has registered its shutdown participants. */
	async initialize(options?: { readonly allowWindowReuse: boolean; }): Promise<void> {
		this.assertNotDisposed();
		let unloadAllowed = false;
		this._register(this.onDidShutdown(() => { unloadAllowed = true; }));
		this._register(addDisposableListener(window, 'beforeunload', event => {
			if (unloadAllowed) return;
			event.preventDefault();
			event.returnValue = false;
		}));
		const handleRequest = (token: number, reason: ShutdownReason): void => {
			if (!Number.isSafeInteger(token) || token <= 0) throw new TypeError('Invalid window shutdown token');
			this.logService.trace('lifecycle', 'Renderer received window shutdown request', { token, reason });
			const focusSource = document.activeElement;
			void (async () => {
				if (reason === 'windowClose' && options?.allowWindowReuse && this.canReuseWindow()) {
					// A blocked hide must still ask the ordinary save and veto participants.
					if (await invoke<boolean>(WINDOW_CLOSE_RESPONSE_CHANNEL, { kind: 'hide', token })) {
						this.retained.fire();
						return;
					}
				}
				if (reason !== 'reload') document.body.inert = true;
				try {
					await this.shutdown(reason, () => {
						// The renderer can still answer IPC while a save dialog awaits a decision.
						void invoke<void>(WINDOW_CLOSE_RESPONSE_CHANNEL, { kind: 'pending', token })
							.catch(error => console.error('Failed to report pending window shutdown', error));
					});
				} catch (error) {
					document.body.inert = false;
					if (focusSource instanceof HTMLElement && focusSource.isConnected) focusSource.focus({ preventScroll: true });
					if (error instanceof ShutdownVetoError) {
						this.logService.trace('lifecycle', 'Renderer vetoed window shutdown', { token, reason });
						await invoke<void>(WINDOW_CLOSE_RESPONSE_CHANNEL, { kind: 'vetoed', token });
						return;
					}
					console.error('Failed to save window state before closing', error);
					await invoke<void>(WINDOW_CLOSE_RESPONSE_CHANNEL, {
						kind: 'failed', token,
						message: localize({ bundle: 'ash', key: 'workbench.closeSaveFailed' }, 'The window could not close because its state was not saved.'),
					});
					return;
				}
				// Successful shutdown has stopped its producers. A failed reply must not reopen editing.
				this.logService.trace('lifecycle', 'Renderer sending window shutdown completion', { token, reason });
				await invoke<void>(WINDOW_CLOSE_RESPONSE_CHANNEL, { kind: 'complete', token });
			})().catch(error => console.error('Failed to complete window close request', error));
		};
		const closeRequests = subscribe<number>(WINDOW_PREPARE_CLOSE_CHANNEL, token => handleRequest(token, 'windowClose'));
		const subscription = this._register(toDisposable(() => closeRequests.dispose()));
		const quitRequests = subscribe<number>(WINDOW_PREPARE_QUIT_CHANNEL, token => handleRequest(token, 'quit'));
		this._register(toDisposable(() => quitRequests.dispose()));
		const loadRequests = subscribe<number>(WINDOW_PREPARE_LOAD_CHANNEL, token => handleRequest(token, 'load'));
		this._register(toDisposable(() => loadRequests.dispose()));
		const reloadRequests = subscribe<number>(WINDOW_PREPARE_RELOAD_CHANNEL, token => handleRequest(token, 'reload'));
		this._register(toDisposable(() => reloadRequests.dispose()));
		try {
			await invoke<void>(WINDOW_CLOSE_RESPONSE_CHANNEL, { kind: 'ready' });
		} catch (error) {
			subscription.dispose();
			throw error;
		}
	}
}
