import { AppServerFrame, WEB_APP_SERVER_PROTOCOL_VERSION, WEB_APP_SERVER_CONNECT_EVENT, WEB_APP_SERVER_CONNECTED_EVENT, WEB_APP_SERVER_DISCONNECT_EVENT, WEB_APP_SERVER_FRAME_EVENT, WEB_APP_SERVER_CLOSED_EVENT, type AppServerTransport } from './appServerTransport.js';
import { APP_SERVER_METHODS, type AppServerMethod, type AppServerMethodDefinition, type ConfigChanged, type InitializeResult, type MethodParams, type MethodResult, type ServerCapabilities, type ServerNotification } from '../../../../../.build/protocol/typescript/index.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { canceled, isCancellationError, toError } from '../../../base/common/errors.js';
import { isRecord } from '../../../base/common/types.js';
import type { AppServerConnectionState, IAppServerConnectionRecovery } from './appServerApi.js';
import { computeReconnectDelay, hasExhaustedReconnectAttempts, type IRemoteAgentHostReconnectPolicy } from './reconnectPolicy.js';
import { AppServerConnectionStoppedError, AppServerRemoteError } from './appServerError.js';
import type { DisposableHandle } from '../../ipc/common/ipc.js';
import { AppServerProtocolIncompatibleError, checkAppServerInitializeCompatibility, checkAppServerTransportCompatibility } from './appServerProtocolCompatibility.js';
import type { AppServerServerRequestDefinition, AppServerServerRequestMethod, ClientCapabilities, JsonRpcId, ServerRequestParams, ServerRequestResult } from '../../../../../.build/protocol/typescript/index.js';
import { AppServerProtocolDecodeError, decodeAppServerServerRequestResult } from '../../../../../.build/protocol/typescript/AppServerProtocolDecoder.js';
import { WebWorkerRemoteError } from '../../../base/common/worker/webWorker.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, type IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { OperatingSystem } from '../../../base/common/platform.js';
import { DeferredPromise, disposableTimeout, TimeoutTimer } from '../../../base/common/async.js';
import { AppServerFrameDecoder } from './appServerFrameDecoder.js';
import type { AppServerDecodeContext, DecodedAppServerCall, DecodedAppServerFrame } from './appServerProtocolDecoding.js';
import { localize } from '../../../nls.js';


const DEFAULT_CONNECT_TIMEOUT = 10_000;
const DEFAULT_REQUEST_TIMEOUT = 30_000;
const MAX_FRAME_BYTES = 320 * 1024 * 1024;


export interface AppServerConnectionMetadata {
	readonly workspaceId: string;
	readonly workspaceRoot: string;
}

export interface AppServerProtocolClientOptions {
	readonly clientName?: string;
	readonly clientVersion?: string;
	readonly connectTimeoutMs?: number;
	readonly initializeTimeoutMs?: number;
	readonly requestTimeoutMs?: number;
	readonly capabilities?: ClientCapabilities;
	readonly transportHandshake?: boolean;
	readonly getInitializationDiagnostics?: () => Promise<string | undefined>;
}

class AppServerInitializationTimeoutError extends Error {
	constructor(method: 'initialize' | 'transport/hello') {
		super(localize('appServer.initializeTimeout', 'App Server initialization timed out during {0}.', method));
	}
}

export interface AppServerRequestContext {
	readonly signal: AbortSignal;
}

interface AppServerRequestOptions {
	readonly timeoutMs?: number;
	readonly signal?: AbortSignal;
	/** Read-only callers may fail independently; remote work still owns its bounded routing slot. */
	readonly timeoutBehavior?: 'rejectRequest' | 'failConnection';
}

interface PendingRequest {
	readonly method: AppServerMethod;
	resolve: ((value: unknown) => void) | undefined;
	readonly reject: (error: Error) => void;
	abortListener?: IDisposable;
	readonly timeout: ReturnType<typeof setTimeout>;
}

interface QueuedFrame {
	readonly frame: string;
	readonly byteLength: number;
	readonly context: AppServerDecodeContext;
	readonly complete: () => void;
}

interface FrameQueue {
	readonly generation: number;
	readonly waiting: QueuedFrame[];
	current: QueuedFrame;
	bytes: number;
	count: number;
	closed?: { readonly payload: unknown; };
}

/** Owns initialization and bidirectional protocol dispatch for one renderer connection. */
export class AppServerProtocolClient {
	private readonly transport: AppServerTransport;
	private readonly options: Required<AppServerProtocolClientOptions>;
	private readonly decoder: AppServerFrameDecoder;
	private readonly stateListeners = new Set<(state: AppServerConnectionState, error?: Error) => void>();
	private readonly readyWaiters = new Set<(error?: Error) => void>();
	private readonly notificationListeners = new Set<(notification: ServerNotification) => void>();
	private readonly pending = new Map<number, PendingRequest>();
	private readonly pendingSnapshots = new Map<AppServerMethod, Promise<MethodResult<AppServerMethod>>>();
	private lastConfigChange: ConfigChanged | undefined;
	private readonly handlers = new Map<AppServerServerRequestMethod, (params: never, context: AppServerRequestContext) => unknown | Promise<unknown>>();
	private readonly inbound = new Map<JsonRpcId, AbortController>();
	private readonly bufferedCalls: DecodedAppServerCall[] = [];
	private receiving: FrameQueue | undefined;
	private bufferedCallBytes = 0;
	private nextRequestId = 1;
	private _generation = 0;
	private _state: AppServerConnectionState = 'stopped';
	private _slashCommands: readonly InitializeResult['slashCommands'][number][] = [];
	private _capabilities: ServerCapabilities | undefined;
	private _operatingSystem: OperatingSystem | undefined;
	private _userHome: string | undefined;
	private connectResolve: ((metadata: AppServerConnectionMetadata) => void) | undefined;
	private connectReject: ((error: Error) => void) | undefined;
	private connectTimeout: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	private isClosing = false;
	private firstRequestId = 1;
	private restartDrain?: DeferredPromise<void>;

	constructor(transport: AppServerTransport, options: AppServerProtocolClientOptions = {}, decoder?: AppServerFrameDecoder) {
		this.transport = transport;
		this.options = {
			clientName: options.clientName ?? 'ash-web',
			clientVersion: options.clientVersion ?? '0.1.0',
			connectTimeoutMs: positiveInteger(options.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT, 'connectTimeoutMs'),
			initializeTimeoutMs: positiveInteger(options.initializeTimeoutMs, DEFAULT_CONNECT_TIMEOUT, 'initializeTimeoutMs'),
			requestTimeoutMs: positiveInteger(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT, 'requestTimeoutMs'),
			capabilities: { transcriptTextAppends: true, ...options.capabilities, notifications: true, scopedQueueNotifications: true },
			transportHandshake: options.transportHandshake ?? false,
			getInitializationDiagnostics: options.getInitializationDiagnostics ?? (async () => undefined),
		};
		// Ownership transfers after options have been validated; reconnect resets
		// the Worker, while disposing the client releases the decoder itself.
		this.decoder = decoder ?? new AppServerFrameDecoder();
		this.transport.on(WEB_APP_SERVER_CONNECTED_EVENT, this.handleConnected);
		this.transport.on(WEB_APP_SERVER_FRAME_EVENT, this.handleFrame);
		this.transport.on(WEB_APP_SERVER_CLOSED_EVENT, this.handleClosed);
	}

	get state(): AppServerConnectionState {
		return this._state;
	}

	public get generation(): number { return this._generation; }
	public get isReady(): boolean {
		return !this.disposed && this._state === 'ready' && !this.isClosing && !this.receiving?.closed && !this.restartDrain;
	}

	get slashCommands(): readonly InitializeResult['slashCommands'][number][] {
		return this._slashCommands;
	}

	get capabilities(): ServerCapabilities | undefined {
		return this._capabilities;
	}

	public get operatingSystem(): OperatingSystem | undefined {
		return this._operatingSystem;
	}

	public get userHome(): string | undefined {
		return this._userHome;
	}

	public disconnect(): void {
		this.shutdown(new Error('App Server connection replaced'), 'stopped', { releaseTransport: true });
	}

	/** Uses the request deadline to await initialization, without starting recovery or replaying requests. */
	public whenReady(): Promise<void> {
		if (this.disposed) return Promise.reject(new Error('App Server client disposed'));
		if (this.isReady) return Promise.resolve();
		return new Promise<void>((resolve, reject) => {
			const complete = (error?: Error): void => {
				clearTimeout(timeout);
				this.readyWaiters.delete(complete);
				if (error) reject(error);
				else resolve();
			};
			const timeout = setTimeout(() => complete(new Error('App Server readiness timed out')), this.options.requestTimeoutMs);
			this.readyWaiters.add(complete);
		});
	}

	async connect(): Promise<AppServerConnectionMetadata> {
		if (this.disposed || this.isClosing) throw new Error('Cannot connect a disposed or closing App Server client');
		if (this._state !== 'stopped' && this._state !== 'crashed') throw new Error(`Cannot connect App Server client from ${this._state}`);
		const generation = ++this._generation;
		this.firstRequestId = this.nextRequestId;
		const connected = new Promise<AppServerConnectionMetadata>((resolve, reject) => {
			this.connectResolve = resolve;
			this.connectReject = reject;
			this.connectTimeout = setTimeout(() => this.fail(new Error('Timed out connecting to the App Server bridge')), this.options.connectTimeoutMs);
		});
		// Observers can close or replace the connection synchronously when its state changes.
		this.setState('starting');
		if (this.isCurrentConnection(generation, 'starting')) {
			try {
				this.transport.send(WEB_APP_SERVER_CONNECT_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION });
			} catch (error) {
				this.fail(toError(error));
			}
		}
		const metadata = await connected;
		if (!this.isCurrentConnection(generation, 'starting')) { throw canceled(); }
		this.setState('initializing');
		try {
			if (!this.isCurrentConnection(generation, 'initializing')) { throw canceled(); }
			// Pipeline both messages. A ready directory never waits an extra round trip,
			// and a cold one can confirm compatibility before reporting its capabilities.
			const handshake = this.options.transportHandshake ? this.requestRaw(APP_SERVER_METHODS['transport/hello'], null, this.options.initializeTimeoutMs).then(hello => {
				if (!this.isCurrentConnection(generation, 'initializing')) throw canceled();
				checkAppServerTransportCompatibility(hello);
				if ('mark' in performance && typeof performance.mark === 'function') performance.mark('ash.appServer.protocol-negotiated');
			}, error => {
				// A peer that only supports full initialize still gets checked by its response.
				if (!(error instanceof AppServerRemoteError) || error.code !== -32601 && error.code !== -32001) throw error;
			}) : undefined;
			const initializing = this.requestRaw(APP_SERVER_METHODS.initialize, {
				clientInfo: { name: this.options.clientName, version: this.options.clientVersion },
				capabilities: this.options.capabilities,
			}, this.options.initializeTimeoutMs);
			const initialized = handshake ? (await Promise.all([initializing, handshake]))[0] : await initializing;
			if (!this.isCurrentConnection(generation, 'initializing')) { throw canceled(); }
			const initialization = validateInitializeResult(initialized);
			this._slashCommands = initialization.slashCommands;
			this._capabilities = initialization.capabilities;
			this._operatingSystem = initialization.operatingSystem;
			this._userHome = initialization.userHome;
			this.setState('ready');
			if (!this.isCurrentConnection(generation, 'ready')) { throw canceled(); }
			const calls = this.bufferedCalls.splice(0);
			this.bufferedCallBytes = 0;
			for (const call of calls) {
				if (!this.isCurrentConnection(generation, 'ready')) { throw canceled(); }
				this.handleInboundCall(call);
			}
			return metadata;
		} catch (error) {
			if (error instanceof AppServerInitializationTimeoutError && this.isCurrentConnection(generation, 'initializing')) {
				const deadline = new DeferredPromise<undefined>();
				using timer = disposableTimeout(() => { void deadline.complete(undefined); }, 250);
				const diagnostics = await Promise.race([this.options.getInitializationDiagnostics(), deadline.p]).catch(() => undefined);
				if (diagnostics) error.message = `${error.message}\n${diagnostics}`;
			}
			if (this.isCurrentConnection(generation, 'initializing') || this.isCurrentConnection(generation, 'ready')) { this.fail(toError(error)); }
			throw error;
		}
	}

	private isCurrentConnection(generation: number, state: AppServerConnectionState): boolean {
		return !this.disposed && this._generation === generation && this._state === state;
	}

	/** Finish work accepted by this connection before a planned development restart. */
	public drainForRestart(): Promise<void> {
		if (this._state !== 'ready' || this.isClosing || this.disposed) return Promise.resolve();
		this.restartDrain ??= new DeferredPromise<void>();
		this.completeRestartDrain();
		return this.restartDrain.p;
	}

	private completeRestartDrain(): void {
		if (!this.pending.size && !this.inbound.size && !this.receiving) void this.restartDrain?.complete();
	}

	/** The signal retires result payloads; settlement still tracks remote completion.
	 * Callers own method-specific remote cancellation and must preserve write outcomes.
	 */
	request<M extends AppServerMethod>(definition: AppServerMethodDefinition<M>, params: MethodParams<M>, options?: AppServerRequestOptions): Promise<MethodResult<M>>;
	request(definition: AppServerMethodDefinition<AppServerMethod>, params: MethodParams<AppServerMethod>, options?: AppServerRequestOptions): Promise<MethodResult<AppServerMethod>> {
		// Abort listeners can reenter before the final state event is published.
		if (options?.signal?.aborted) return Promise.reject(canceled());
		if (this.restartDrain) return Promise.reject(new AppServerConnectionStoppedError('App Server connection replaced'));
		if (!this.isReady) return Promise.reject(new Error(`App Server is not ready: ${this.isClosing || this.receiving?.closed ? 'closing' : this._state}`));
		// Configuration and MCP status are independent reads. Any other request may
		// mutate either snapshot, so reads after it must go back to the server.
		const shareSnapshot = (definition.method === 'config/read' || definition.method === 'mcp/server/status')
			&& !options && isRecord(params) && !Object.keys(params).length;
		if (shareSnapshot) {
			const pending = this.pendingSnapshots.get(definition.method);
			if (pending) { return pending; }
		} else {
			this.pendingSnapshots.clear();
		}
		const timeout = options ? positiveInteger(options.timeoutMs, this.options.requestTimeoutMs, 'timeoutMs') : this.options.requestTimeoutMs;
		return this.requestRaw(definition, params, timeout, options?.signal, shareSnapshot, options?.timeoutBehavior);
	}

	onStateChange(listener: (state: AppServerConnectionState, error?: Error) => void): IDisposable {
		this.stateListeners.add(listener);
		return disposable(() => this.stateListeners.delete(listener));
	}

	onNotification(listener: (notification: ServerNotification) => void): IDisposable {
		this.notificationListeners.add(listener);
		return disposable(() => this.notificationListeners.delete(listener));
	}

	public registerRequestHandler<M extends AppServerServerRequestMethod>(definition: AppServerServerRequestDefinition<M>, handler: (params: ServerRequestParams<M>, context: AppServerRequestContext) => ServerRequestResult<M> | Promise<ServerRequestResult<M>>): IDisposable {
		if (this.disposed || this.handlers.has(definition.method)) {
			throw new Error(`Cannot register App Server handler: ${definition.method}`);
		}
		this.handlers.set(definition.method, handler);
		return toDisposable(() => this.handlers.delete(definition.method));
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		try {
			this.shutdown(new Error('App Server client disposed'), 'stopped', { releaseTransport: true });
		} finally {
			for (const complete of this.readyWaiters) complete(new Error('App Server client disposed'));
			this.transport.off(WEB_APP_SERVER_CONNECTED_EVENT, this.handleConnected);
			this.transport.off(WEB_APP_SERVER_FRAME_EVENT, this.handleFrame);
			this.transport.off(WEB_APP_SERVER_CLOSED_EVENT, this.handleClosed);
			this.stateListeners.clear();
			this.notificationListeners.clear();
			this.handlers.clear();
			this.decoder.dispose();
		}
	}

	private requestRaw<M extends AppServerMethod>(definition: AppServerMethodDefinition<M>, params: MethodParams<M>, timeoutMs: number, signal?: AbortSignal, shareSnapshot = false, timeoutBehavior: AppServerRequestOptions['timeoutBehavior'] = 'failConnection'): Promise<MethodResult<M>> {
		if (this.pending.size >= 128) {
			return Promise.reject(new Error('App Server request limit reached'));
		}
		const id = this.nextRequestId++;
		const promise = new Promise<MethodResult<M>>((resolve, reject) => {
			const timeout = setTimeout(() => {
				const pending = this.pending.get(id);
				if (!pending) return;
				if (this._state === 'initializing' && (definition.method === 'initialize' || definition.method === 'transport/hello')) {
					// Settle at the deadline while retaining the route for a late reply during diagnostics.
					pending.resolve = undefined;
					pending.reject(new AppServerInitializationTimeoutError(definition.method));
					return;
				}
				const error = new Error(`App Server request timed out: ${definition.method}`);
				if (timeoutBehavior === 'rejectRequest') {
					// Slow catalog I/O does not imply a dead connection. Keep its ID in
					// the existing bounded map until the reply or connection teardown;
					// rejecting a local read does not cancel the backend operation.
					pending.resolve = undefined;
					pending.abortListener?.dispose();
					pending.abortListener = undefined;
					pending.reject(error);
				} else {
					this.fail(error);
				}
			}, timeoutMs);
			const pending: PendingRequest = {
				method: definition.method,
				resolve: (value) => resolve(value as MethodResult<M>),
				reject,
				timeout,
			};
			this.pending.set(id, pending);
			if (signal) {
				const abort = () => {
					if (this.pending.get(id) !== pending || !pending.resolve) return;
					// Keep the bounded routing slot and original deadline until the peer
					// replies. Keep rejection pending so read-refresh owners can coalesce
					// until remote work retires, without accepting unknown response IDs.
					pending.resolve = undefined;
					pending.abortListener?.dispose();
					pending.abortListener = undefined;
				};
				signal.addEventListener('abort', abort, { once: true });
				pending.abortListener = toDisposable(() => signal.removeEventListener('abort', abort));
			}
		});
		if (shareSnapshot) {
			this.pendingSnapshots.set(definition.method, promise);
			const clear = () => {
				if (this.pendingSnapshots.get(definition.method) === promise) this.pendingSnapshots.delete(definition.method);
			};
			void promise.then(clear, clear);
		}
		try {
			const frame = JSON.stringify({ jsonrpc: '2.0', id, method: definition.method, params });
			this.transport.send(WEB_APP_SERVER_FRAME_EVENT, { frame });
		} catch (error) {
			this.rejectPending(id, toError(error));
		}
		return promise;
	}

	private readonly handleConnected = (payload: unknown): void => {
		if (this._state !== 'starting') return;
		try {
			const metadata = validateConnectedPayload(payload);
			this.clearConnectTimeout();
			const resolve = this.connectResolve;
			this.connectResolve = undefined;
			this.connectReject = undefined;
			resolve?.(metadata);
		} catch (error) {
			this.fail(toError(error));
		}
	};

	private readonly lookupResponse = (id: number) => {
		const request = this.pending.get(id);
		return request && { method: request.method, canceled: !request.resolve };
	};

	private readonly handleFrame = (payload: unknown): void => {
		if (this.disposed || this.isClosing || this.receiving?.closed || this._state === 'stopped' || this._state === 'crashed') return;
		try {
			const { frame, byteLength } = validateFramePayload(payload);
			// Most replies can use one Map lookup without copying all pending
			// requests. Live routing must never survive a turn or a queued frame.
			if (!this.receiving) {
				const inline = this.decoder.decodeInline(frame, byteLength, { firstRequestId: this.firstRequestId, lookup: this.lookupResponse });
				if (inline) { this.dispatchFrame(inline, byteLength); return; }
			}
			// Freeze only routing at receipt: queued replies cannot match a request
			// created later. Pending requests and their lifetimes remain owned here.
			const methods: [number, AppServerMethod][] = [];
			const canceledRequests: number[] = [];
			for (const [id, request] of this.pending) {
				methods.push([id, request.method]);
				if (!request.resolve) canceledRequests.push(id);
			}
			const context: AppServerDecodeContext = { firstRequestId: this.firstRequestId, methods, canceledRequests };
			if (this.receiving && (this.receiving.count >= 4096 || this.receiving.bytes + byteLength > MAX_FRAME_BYTES)) throw new Error('App Server decode queue capacity exceeded');
			const decoded = this.receiving ? undefined : this.decoder.decode(frame, byteLength, context);
			if (decoded && !(decoded instanceof Promise)) { this.dispatchFrame(decoded, byteLength); return; }
			let complete!: () => void;
			const consumed = new Promise<void>(resolve => { complete = resolve; });
			const item: QueuedFrame = { frame, byteLength, context, complete };
			if (payload instanceof AppServerFrame) payload.consumed = consumed;
			if (this.receiving) {
				this.receiving.waiting.push(item);
				this.receiving.bytes += byteLength;
				this.receiving.count++;
			} else {
				const queue: FrameQueue = { generation: this._generation, waiting: [], current: item, bytes: byteLength, count: 1 };
				this.receiving = queue;
				void this.drainFrames(queue, decoded!);
			}
		} catch (error) { this.fail(toError(error)); }
	};

	private async drainFrames(queue: FrameQueue, first: DecodedAppServerFrame | Promise<DecodedAppServerFrame>): Promise<void> {
		let decoded = first;
		let started = performance.now();
		try {
			while (this.receiving === queue) {
				const item = queue.current;
				let result: DecodedAppServerFrame;
				if (decoded instanceof Promise) {
					// Notifications also need a deadline: an unresponsive Worker must
					// not hold carrier credit forever when no client request is pending.
					const timeout = setTimeout(() => { if (this.receiving === queue) this.fail(new Error('App Server frame decode timed out')); }, this.options.requestTimeoutMs);
					try { result = await decoded; } finally { clearTimeout(timeout); }
				} else { result = decoded; }
				if (this.receiving !== queue || this._generation !== queue.generation) return;
				this.dispatchFrame(result, item.byteLength);
				item.complete();
				if (this.receiving !== queue) return;
				queue.bytes -= item.byteLength;
				queue.count--;
				const next = queue.waiting.shift();
				if (!next) {
					this.receiving = undefined;
					if (queue.closed) this.handleClosed(queue.closed.payload);
					this.completeRestartDrain();
					return;
				}
				queue.current = next;
				// A run of small queued notifications must yield an actual UI task,
				// rather than monopolizing the microtask queue after the Worker reply.
				if (performance.now() - started >= 4) {
					await new Promise<void>(resolve => setTimeout(resolve, 0));
					if (this.receiving !== queue) return;
					started = performance.now();
				}
				decoded = this.decoder.decode(next.frame, next.byteLength, next.context);
			}
		} catch (error) { if (this.receiving === queue) this.fail(toError(error)); }
		finally { queue.current.complete(); }
	}

	private dispatchFrame(decoded: DecodedAppServerFrame, byteLength: number): void {
		if (decoded.kind === 'retiredResponse') {
			const pending = this.pending.get(decoded.id);
			if (pending && !pending.resolve) this.rejectPending(decoded.id, canceled());
			return;
		}
		if (decoded.kind === 'response') { this.handleResponse(decoded); return; }
		if (this._state !== 'ready') {
			// Compatibility must be checked before any buffered host effects run.
			if (this.bufferedCalls.length >= 128 || this.bufferedCallBytes + byteLength > MAX_FRAME_BYTES) throw new Error('App Server initialization call limit reached');
			this.bufferedCalls.push(decoded);
			this.bufferedCallBytes += byteLength;
		} else { this.handleInboundCall(decoded); }
	}

	private readonly handleClosed = (payload: unknown): void => {
		if (this.disposed || this.isClosing || this._state === 'stopped') { return; }
		// EOF belongs after frames already received. Local disconnect/dispose and
		// decode failures still retire work immediately through shutdown().
		if (this.receiving) { this.receiving.closed ??= { payload }; return; }
		const intentional = isRecord(payload) && payload.intentional === true;
		// Main closes the drained port before handing us its replacement. Only a
		// terminal close should tell recovery that the host is unavailable.
		if (intentional && this.restartDrain && !payload.message) {
			this.shutdown(canceled(), 'stopped');
			return;
		}
		const fallback = intentional ? 'App Server connection stopped' : 'App Server bridge closed';
		const message = isRecord(payload) && typeof payload.message === 'string' && payload.message.trim()
			? payload.message
			: fallback;
		if (intentional) { this.shutdown(new AppServerConnectionStoppedError(message), 'stopped'); return; }
		this.fail(new Error(message));
	};

	private handleResponse(decoded: Extract<DecodedAppServerFrame, { kind: 'response'; }>): void {
		const { response, method } = decoded;
		const id = response.id as number;
		const pending = this.pending.get(id);
		if (!pending || pending.method !== method) throw new Error('App Server emitted an unmatched response ID');
		this.pending.delete(id);
		this.completeRestartDrain();
		clearTimeout(pending.timeout);
		pending.abortListener?.dispose();
		if (!pending.resolve) { pending.reject(canceled()); return; }
		if ('error' in response) {
			pending.reject(new AppServerRemoteError(response.error.code, response.error.message, response.error.data));
			return;
		}
		pending.resolve?.(response.result);
	}

	private handleInboundCall(call: DecodedAppServerCall): void {
		// The peer may have closed while earlier frames were in the Worker. Drain
		// notifications and responses, but do not start host effects on a dead lease.
		if (this.receiving?.closed && call.kind !== 'notification') return;
		if (call.kind === 'unknownServerRequest') {
			this.transport.send(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id: call.id, error: { code: -32601, message: 'Method not found', data: null } }) });
			return;
		}
		if (call.kind === 'serverRequest') {
			const request = call.request;
			if (this.inbound.has(request.id) || this.inbound.size >= 128) {
				throw new Error('App Server inbound request limit or duplicate ID');
			}
			const handler = this.handlers.get(request.method);
			if (!handler) {
				this.transport.send(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found', data: null } }) });
				return;
			}
			const generation = this._generation;
			const controller = new AbortController();
			this.inbound.set(request.id, controller);
			const ownsRequest = (): boolean => this._generation === generation && this.inbound.get(request.id) === controller;
			// Check ownership before decoding or serializing a host result. Both can throw,
			// and retired work must have no effect on a replacement connection.
			const reply = (response: () => object, options?: { readonly abort: boolean; }): void => {
				if (!ownsRequest()) { return; }
				// EOF can wait for Worker decoding, but the request deadline must still
				// retire and cancel host work without serializing a reply to the closed peer.
				const frame = this.receiving?.closed ? undefined : JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response() });
				this.inbound.delete(request.id);
				this.completeRestartDrain();
				clearTimeout(timeout);
				if (options?.abort) { controller.abort(); }
				if (frame !== undefined && this.isCurrentConnection(generation, 'ready') && !this.receiving?.closed) {
					try {
						this.transport.send(WEB_APP_SERVER_FRAME_EVENT, { frame });
					} catch (error) {
						this.fail(toError(error));
					}
				}
			};
			// A Cloud upload can outlive an ordinary RPC. Keep the bound and
			// cancellation behavior in sync with the Rust client host.
			const operation = request.method === 'app/request' ? (request.params as ServerRequestParams<'app/request'>).operation.type : undefined;
			const timeoutMs = operation === 'cloudTest' || operation === 'cloudTestResult' ? 3_900_000 : this.options.requestTimeoutMs;
			const timeout = setTimeout(() => reply(() => ({ error: { code: -32000, message: 'Host request timed out', data: null } }), { abort: true }), timeoutMs);
			controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
			void Promise.resolve().then(() => ownsRequest() && !this.receiving?.closed ? handler(request.params as never, { signal: controller.signal }) : undefined).then(
				value => reply(() => ({ result: decodeAppServerServerRequestResult(request.method, value) })),
				error => reply(() => ({ error: { code: isCancellationError(error) ? -32800 : -32000, message: toError(error).message, data: null } })),
			).catch(error => {
				if (this._generation === generation && !controller.signal.aborted) { this.fail(toError(error)); }
			});
			return;
		}
		const wireNotification = call.notification;
		if (wireNotification.method === '$/cancelRequest') {
			const id = wireNotification.params.id;
			const controller = this.inbound.get(id);
			if (controller) {
				// Retire first: cancellation listeners and late promises must not send a second reply.
				const generation = this._generation;
				this.inbound.delete(id);
				this.completeRestartDrain();
				controller.abort();
				if (this.isCurrentConnection(generation, 'ready') && !this.receiving?.closed) {
					this.transport.send(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32800, message: 'Host request cancelled', data: null } }) });
				}
			}
			return;
		}
		const notification = { method: wireNotification.method, params: wireNotification.params } as ServerNotification;
		if (notification.method === 'config/changed') {
			const change = notification.params;
			if (this.lastConfigChange?.revision === change.revision && this.lastConfigChange.generation === change.generation) return;
			this.lastConfigChange = change;
			this.pendingSnapshots.clear();
		}
		for (const listener of this.notificationListeners) {
			try {
				listener(notification);
			} catch {
				// One presentation listener cannot break connection-wide delivery.
			}
		}
	}

	private rejectPending(id: number, error: Error): boolean {
		const pending = this.pending.get(id);
		if (!pending) return false;
		this.pending.delete(id);
		this.completeRestartDrain();
		clearTimeout(pending.timeout);
		pending.abortListener?.dispose();
		pending.reject(error);
		return true;
	}

	private fail(error: Error): void {
		if (this.disposed || this.isClosing) { return; }
		this.shutdown(error, this._state === 'stopped' ? 'stopped' : 'crashed', { releaseTransport: true });
	}

	private shutdown(error: Error, state: AppServerConnectionState, options?: { readonly releaseTransport: boolean; }): void {
		if (this.isClosing) { return; }
		this.isClosing = true;
		try {
			const receiving = this.receiving;
			this.receiving = undefined;
			this.decoder.reset();
			receiving?.current.complete();
			for (const frame of receiving?.waiting ?? []) frame.complete();
			if (receiving) receiving.waiting.length = 0;
			this.bufferedCalls.length = 0;
			this.bufferedCallBytes = 0;
			this._slashCommands = [];
			this._capabilities = undefined;
			this._operatingSystem = undefined;
			this._userHome = undefined;
			this.clearConnectTimeout();
			const reject = this.connectReject;
			this.connectResolve = undefined;
			this.connectReject = undefined;
			const pending = [...this.pending.values()];
			const inbound = [...this.inbound.values()];
			// Retire every request before notifying cancellation listeners, which can
			// synchronously dispose this client or complete another host operation.
			this.pending.clear();
			this.pendingSnapshots.clear();
			this.lastConfigChange = undefined;
			this.inbound.clear();
			void this.restartDrain?.complete();
			this.restartDrain = undefined;
			reject?.(error);
			for (const request of pending) {
				clearTimeout(request.timeout);
				request.abortListener?.dispose();
				request.reject(error);
			}
			for (const controller of inbound) { controller.abort(); }
			if (options?.releaseTransport) {
				try {
					this.transport.send(WEB_APP_SERVER_DISCONNECT_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION });
				} catch {
					// Cleanup must settle all waiters even if the carrier already stopped.
				}
			}
		} finally {
			this.isClosing = false;
			// Recovery observers may immediately connect again. Publish only after
			// the old transport has closed so cleanup cannot tear down their new lease.
			this.setState(this.disposed ? 'stopped' : state, state === 'crashed' || error instanceof AppServerConnectionStoppedError ? error : undefined);
		}
	}

	private clearConnectTimeout(): void {
		if (this.connectTimeout !== undefined) clearTimeout(this.connectTimeout);
		this.connectTimeout = undefined;
	}

	private setState(state: AppServerConnectionState, error?: Error): void {
		if (this._state === state) return;
		this._state = state;
		if (state === 'ready') {
			for (const complete of this.readyWaiters) complete();
		}
		for (const listener of this.stateListeners) {
			try {
				listener(state, error);
			} catch {
				// State observers are isolated from the connection lifecycle.
			}
		}
	}
}

/** Serializes connection replacement and owns the retry budget, never protocol state. */
export class AppServerConnectionRecovery extends Disposable implements IAppServerConnectionRecovery {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly deadlineTimer = this._register(new TimeoutTimer());
	private _status: IAppServerConnectionRecovery['status'] = 'idle';
	private failure: Error | undefined;
	private task: Promise<void> | undefined;
	private latest: Promise<void> = Promise.resolve();
	private timer: ReturnType<typeof setTimeout> | undefined;
	private attemptDeadline: DeferredPromise<never> | undefined;
	private attempts = 0;
	private isActive = false;
	private suspended = false;
	private startedAt: number | undefined;
	private suspendedAt = 0;

	constructor(
		private readonly client: AppServerProtocolClient,
		private readonly open: () => Promise<void>,
		private readonly onFailure: (message: string, error: unknown) => void,
		private readonly policy?: IRemoteAgentHostReconnectPolicy,
	) {
		super();
		this.isActive = policy?.retryInitial === true;
		this._register(client.onStateChange((state, error) => {
			if (error instanceof AppServerConnectionStoppedError) {
				this.failure = error;
				this.clearTimer();
				this.endBudget();
				this.publish('unavailable');
			} else if (state === 'crashed') {
				this.failure = error;
				this.onFailure('App Server connection failed', error);
				if (isProtocolFailure(error)) {
					this.clearTimer();
					this.endBudget();
					this.publish('failed');
					return;
				}
				this.startedAt ??= this.suspended ? this.suspendedAt : Date.now();
				this.schedule();
			}
		}));
	}

	public get status(): IAppServerConnectionRecovery['status'] { return this._status; }
	public get error(): string | undefined { return this.failure?.message; }

	public connect(): Promise<void> { return this.reconnect(); }

	public reconnect(): Promise<void> {
		this.assertNotDisposed();
		if (this.task) { return this.task; }
		if (this.suspended) { return Promise.reject(canceled()); }
		this.attempts = 0;
		this.failure = undefined;
		this.deadlineTimer.cancel();
		this.startedAt = Date.now();
		return this.run();
	}

	public whenConnected(): Promise<void> { return this.latest; }

	/** A sleeping OS must not consume retries or display an exhausted-recovery notification. */
	public suspend(): void {
		if (this.isDisposed || this.suspended) return;
		this.suspended = true;
		this.suspendedAt = Date.now();
		this.clearTimer();
		this.deadlineTimer.cancel();
		if (this.isActive && this.status !== 'unavailable') this.publish('suspended');
	}

	public resume(): void {
		if (this.isDisposed || !this.suspended) return;
		this.suspended = false;
		if (this.startedAt !== undefined) this.startedAt += Date.now() - this.suspendedAt;
		if (this.status === 'unavailable') return;
		if (isProtocolFailure(this.failure)) { this.publish('failed'); return; }
		if (this.task) {
			this.armDeadline();
			this.publish('recovering');
			return;
		}
		if (!this.isActive) return;
		if (this.client.state === 'ready') { this.publish('idle'); return; }
		if (this.policy && !this.policy.autoRestore) {
			this.publish('failed');
			return;
		}
		// A wake can start a fresh recovery after exhaustion. An active recovery
		// keeps its original deadline, excluding the time spent asleep.
		if (this.startedAt === undefined) {
			this.attempts = 0;
			this.startedAt = Date.now();
		}
		void this.run().catch(() => { });
	}

	protected override disposeCore(): void {
		this.clearTimer();
		this.endBudget();
		super.disposeCore();
	}

	private run(): Promise<void> {
		this.clearTimer();
		const deadline = this.policy?.maxElapsedTimeMs === undefined ? undefined : new DeferredPromise<never>();
		this.attemptDeadline = deadline;
		// Publish the task before notifying observers, which may request another retry.
		const opening = Promise.resolve().then(() => {
			this.assertNotDisposed();
			if (this.suspended) throw canceled();
			return this.open();
		}).then(() => {
			if (this.status === 'unavailable' && this.failure) throw this.failure;
		}, error => {
			// A peer can withdraw authorization after transport acquisition but before
			// the handshake continuation observes it. Keep that cause over cancellation.
			throw this.status === 'unavailable' && this.failure ? this.failure : error;
		});
		const operation = deadline ? Promise.race([opening, deadline.p]) : opening;
		this.task = this.latest = operation;
		this.publish('recovering');
		this.armDeadline();
		void operation.then(() => {
			this.task = undefined;
			this.attemptDeadline = undefined;
			if (this.isDisposed) return;
			this.isActive = true;
			// A peer may close between the handshake resolving and this continuation.
			if (this.client.state === 'crashed') { this.schedule(); return; }
			this.attempts = 0;
			this.endBudget();
			this.failure = undefined;
			this.publish(this.suspended ? 'suspended' : 'idle');
		}, error => {
			this.task = undefined;
			this.attemptDeadline = undefined;
			if (this.isDisposed) return;
			if (error instanceof AppServerRecoveryTimeoutError) return;
			this.failure = toError(error);
			if (error instanceof AppServerConnectionStoppedError) {
				this.endBudget();
				this.publish('unavailable');
				return;
			}
			this.onFailure('App Server connection recovery failed', error);
			if (!this.isActive || isProtocolFailure(this.failure)) {
				this.endBudget();
				this.publish('failed');
			} else {
				this.schedule();
			}
		});
		return operation;
	}

	private schedule(): void {
		if (this.isDisposed || !this.isActive || this.task || this.timer !== undefined || this.status === 'unavailable' || isProtocolFailure(this.failure)) return;
		if (this.suspended) { this.publish('suspended'); return; }
		if (this.policy && (!this.policy.autoRestore || hasExhaustedReconnectAttempts(this.policy, this.attempts))) {
			this.endBudget();
			this.publish('failed');
			return;
		}
		const delay = this.policy ? computeReconnectDelay(this.policy, this.attempts + 1) : [100, 500, 2000][this.attempts];
		if (delay === undefined) {
			this.endBudget();
			this.publish('failed');
			return;
		}
		this.armDeadline();
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.attempts++;
			void this.run().catch(() => { });
		}, delay);
		this.publish('recovering');
	}

	private armDeadline(): void {
		const budget = this.policy?.maxElapsedTimeMs;
		if (budget === undefined || this.startedAt === undefined || this.suspended) return;
		this.deadlineTimer.setIfNotSet(() => {
			const error = new AppServerRecoveryTimeoutError(budget);
			this.endBudget();
			this.clearTimer();
			this.failure = error;
			if (this.attemptDeadline) {
				void this.attemptDeadline.error(error);
				// Disconnect retires the transport, its credential fetch and handshake.
				this.client.disconnect();
			}
			this.onFailure('App Server connection recovery failed', error);
			this.publish('failed');
		}, Math.max(0, this.startedAt + budget - Date.now()));
	}

	private endBudget(): void {
		this.startedAt = undefined;
		this.deadlineTimer.cancel();
	}

	private publish(status: IAppServerConnectionRecovery['status']): void {
		if (this.isDisposed || this._status === status) return;
		this._status = status;
		this.changed.fire();
	}

	private clearTimer(): void {
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
	}
}

class AppServerRecoveryTimeoutError extends Error {
	constructor(budget: number) {
		super(localize('appServer.recoveryTimeout', 'Automatic reconnection timed out after {0} ms.', budget));
	}
}

/** Reconnecting cannot repair a contract mismatch, including failures decoded off-thread. */
function isProtocolFailure(error: Error | undefined): boolean {
	return error instanceof AppServerProtocolIncompatibleError
		|| error instanceof AppServerProtocolDecodeError
		|| error instanceof WebWorkerRemoteError && error.remoteName === 'AppServerProtocolDecodeError';
}

function validateConnectedPayload(payload: unknown): AppServerConnectionMetadata {
	if (!isRecord(payload) || payload.protocolVersion !== WEB_APP_SERVER_PROTOCOL_VERSION) {
		throw new Error('App Server bridge protocol version mismatch');
	}
	if (typeof payload.workspaceId !== 'string' || payload.workspaceId.trim().length === 0) throw new Error('App Server bridge workspace ID is invalid');
	if (typeof payload.workspaceRoot !== 'string' || payload.workspaceRoot.trim().length === 0) throw new Error('App Server bridge workspace root is invalid');
	return { workspaceId: payload.workspaceId, workspaceRoot: payload.workspaceRoot };
}

function validateFramePayload(payload: unknown): { frame: string; byteLength: number; } {
	if (payload instanceof AppServerFrame) return payload;
	if (!isRecord(payload) || typeof payload.frame !== 'string') throw new Error('App Server bridge frame is invalid');
	const byteLength = VSBuffer.fromString(payload.frame).byteLength;
	if (byteLength > MAX_FRAME_BYTES) throw new Error(`App Server frame exceeds ${MAX_FRAME_BYTES} bytes`);
	return { frame: payload.frame, byteLength };
}

function validateInitializeResult(value: InitializeResult): Pick<InitializeResult, 'capabilities' | 'slashCommands'> & { operatingSystem: OperatingSystem | undefined; userHome: string | undefined; } {
	const initialized = checkAppServerInitializeCompatibility(value, { expectedServerName: 'ash-app-server' });
	let operatingSystem: OperatingSystem | undefined;
	switch (initialized.serverInfo.operatingSystem) {
		case 'windows': operatingSystem = OperatingSystem.Windows; break;
		case 'mac': operatingSystem = OperatingSystem.Macintosh; break;
		case 'linux': operatingSystem = OperatingSystem.Linux; break;
	}
	const userHome = initialized.serverInfo.userHome;
	if (userHome !== undefined && (userHome.includes('\0') || !(operatingSystem === OperatingSystem.Windows
		? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(userHome)
		: userHome.startsWith('/')))) {
		throw new TypeError('App Server user home must be an absolute directory');
	}
	return { capabilities: initialized.capabilities, slashCommands: initialized.slashCommands, operatingSystem, userHome };
}

function disposable(dispose: () => void): IDisposable { return toDisposable(dispose); }

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
	const resolved = value ?? fallback;
	if (!Number.isSafeInteger(resolved) || resolved <= 0) throw new RangeError(`${name} must be a positive safe integer`);
	return resolved;
}

function describeValue(value: unknown): string {
	return typeof value === 'string' ? JSON.stringify(value) : String(value);
}
