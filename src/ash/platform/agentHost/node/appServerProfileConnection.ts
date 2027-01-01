import { VSBuffer } from '../../../base/common/buffer.js';
import { canceled, toError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { SocketCloseEventType, type ISocket, type SocketCloseEvent } from '../../../base/parts/ipc/common/ipc.net.js';
import type { AppServerConnectionState } from '../common/appServerApi.js';
import { AppServerConnectionRecovery, AppServerProtocolClient, type AppServerProtocolClientOptions } from '../common/appServerProtocolClient.js';
import { AppServerStreamTransport } from '../common/appServerStreamTransport.js';
import { LOCAL_APP_SERVER_INITIALIZE_TIMEOUT_MS, WEB_APP_SERVER_PROTOCOL_VERSION, type IAppServerByteTransport } from '../common/appServerTransport.js';

export interface ProfileTransportLauncher {
	validate(): void | Promise<void>;
	openTransport(): Promise<IAppServerByteTransport>;
}

/** Adapt the same flow-controlled carrier as a renderer port to the shared
 * stream framer. This connection decodes synchronously on its own host. */
class CarrierSocket extends Disposable implements ISocket {
	private readonly closed = this._register(new Emitter<SocketCloseEvent>());
	readonly onClose = this.closed.event;
	readonly onEnd = Event.None;
	private writing = Promise.resolve();

	constructor(private readonly carrier: IAppServerByteTransport) {
		super();
		this._register(carrier);
		this._register(carrier.onClose(error => this.fail(error)));
	}

	private fail(error: Error): void {
		this.closed.fire({ type: SocketCloseEventType.NodeSocketCloseEvent, hadError: true, error });
	}

	onData(listener: (data: VSBuffer) => void) { return this.carrier.onData(bytes => listener(VSBuffer.wrap(bytes))); }
	write(buffer: VSBuffer): void {
		this.writing = this.carrier.sendBytes(buffer.buffer).catch(error => this.fail(toError(error)));
	}
	drain(): Promise<void> { return this.writing; }
	end(): void { this.dispose(); }
	traceSocketEvent(): void { }
}

/** One application lease. Window relays never depend on this client's lifetime. */
export class AppServerProfileConnection extends Disposable {
	private readonly changes = this._register(new Emitter<AppServerConnectionState>());
	readonly onStateChange = this.changes.event;
	readonly client: AppServerProtocolClient;
	private readonly recovery: AppServerConnectionRecovery;
	private carrier?: IAppServerByteTransport;

	constructor(launcher: ProfileTransportLauncher, profileRoot: string, options: AppServerProtocolClientOptions, onFailure: (message: string, error: unknown) => void, { autoRestore } = { autoRestore: true }) {
		super();
		const transport = new AppServerStreamTransport({
			getMetadata: () => ({ protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION, workspaceRoot: profileRoot, workspaceId: 'application' }),
			open: async active => {
				await launcher.validate();
				if (!active()) throw canceled();
				const carrier = await launcher.openTransport();
				if (!active()) { await carrier.close(); throw canceled(); }
				this.carrier = carrier;
				return { socket: new CarrierSocket(carrier), isWebSocket: false };
			},
		});
		this.client = new AppServerProtocolClient(transport, { initializeTimeoutMs: LOCAL_APP_SERVER_INITIALIZE_TIMEOUT_MS, ...options });
		this._register(this.client.onStateChange(state => this.changes.fire(state)));
		this.recovery = this._register(new AppServerConnectionRecovery(this.client, async () => {
			await this.client.connect();
		}, onFailure, { autoRestore, initialDelayMs: 250, maxDelayMs: 15_000, maxAttempts: Infinity, retryInitial: autoRestore }));
		this._register(toDisposable(() => this.client.dispose()));
		this._register(transport);
	}

	get state(): AppServerConnectionState { return this.client.state; }
	start(): Promise<void> {
		this.recovery.resume();
		return this.client.isReady ? Promise.resolve() : this.recovery.connect();
	}
	async stop(options?: { readonly drainForRestart: boolean; }): Promise<void> {
		this.recovery.suspend();
		if (options?.drainForRestart) await this.client.drainForRestart();
		const carrier = this.carrier;
		this.client.disconnect();
		await carrier?.close();
	}
}
