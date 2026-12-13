import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IAppServerRemoteAgentService } from '../../remote/common/appServerRemoteAgentService.js';

type ManagementSnapshotState<T> =
	| { readonly kind: 'idle' | 'loading'; readonly value: T | undefined; }
	| { readonly kind: 'ready'; readonly value: T; }
	| { readonly kind: 'error'; readonly error: unknown; readonly value?: undefined; }
	| { readonly kind: 'disconnected'; readonly value?: undefined; };

/** Owns read-only settings data for the visible section and current App Server connection. */
export abstract class ManagementSnapshot<T> extends Disposable {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private state: ManagementSnapshotState<T> = { kind: 'idle', value: undefined };
	private request: CancellationTokenSource | undefined;
	private visible = false;
	private connected: boolean;

	constructor(private readonly read: (token: CancellationToken) => Promise<T>, remote: IAppServerRemoteAgentService) {
		super();
		this.connected = remote.connectionState === undefined || remote.connectionState === 'connected';
		if (!this.connected) this.state = { kind: 'disconnected' };
		this._register(remote.onDidChangeConnection(() => this.resetConnection()));
		this._register(remote.onDidChangeConnectionState(state => {
			this.connected = state === 'connected';
			this.resetConnection();
		}));
		this._register(toDisposable(() => this.cancelRead()));
	}

	protected get snapshot(): ManagementSnapshotState<T> { return this.state; }

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else {
			this.cancelRead();
			if (this.state.kind === 'loading') this.state = { kind: 'idle', value: this.state.value };
		}
	}

	protected async refresh(read: (token: CancellationToken) => Promise<T> = this.read): Promise<void> {
		if (!this.visible || !this.connected || this.isDisposed) return;
		this.cancelRead();
		const request = this.request = new CancellationTokenSource();
		const token = request.token;
		this.state = { kind: 'loading', value: this.state.value };
		this.changed.fire();
		if (token.isCancellationRequested) return;
		let result: ManagementSnapshotState<T>;
		try { result = { kind: 'ready', value: await read(token) }; }
		catch (error) { result = { kind: 'error', error }; }
		if (token.isCancellationRequested) return;
		this.request = undefined;
		request.dispose();
		this.state = result;
		this.changed.fire();
	}

	private resetConnection(): void {
		this.cancelRead();
		this.state = this.connected ? { kind: 'idle', value: undefined } : { kind: 'disconnected' };
		if (this.visible && this.connected) void this.refresh();
		else this.changed.fire();
	}

	private cancelRead(): void {
		this.request?.dispose(true);
		this.request = undefined;
	}
}
