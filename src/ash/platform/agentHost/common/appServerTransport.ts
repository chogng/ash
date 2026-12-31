import type { VSBuffer } from '../../../base/common/buffer.js';
import { TimeoutTimer } from '../../../base/common/async.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';

/** Opaque, flow-controlled JSONL bytes. Protocol ownership stays in the renderer. */
export interface IAppServerByteTransport extends IDisposable {
	onData(listener: (bytes: Uint8Array) => void): IDisposable;
	onClose(listener: (error: Error) => void): IDisposable;
	sendBytes(bytes: Uint8Array): Promise<void>;
	pause(): void;
	resume(): void;
	diagnostics(): string;
	close(): Promise<void>;
}

/** Return small write credits with the next read so a pipelined update and
 * query do not queue two extra renderer tasks in front of the response.
 * Only completed writes are counted. A one-way stream still drains promptly. */
export class AppServerWriteAcks extends TimeoutTimer {
	private count = 0;

	constructor(private readonly send: (count: number) => void) { super(); }

	completed(bytes: number): void {
		if (++this.count >= 16 || bytes >= 8 * 1024) this.flush();
		else this.setIfNotSet(this.flush, 2);
	}

	take(): number {
		this.cancel();
		const count = this.count;
		this.count = 0;
		return count;
	}

	private readonly flush = (): void => this.send(this.take());
}

/** Batch partial pipe reads before crossing the Desktop MessagePort. A complete
 * JSONL line always leaves immediately, including any trailing partial line.
 * Each returned array owns its storage independently of the carrier. */
export class AppServerReadBuffer {
	private pending: Uint8Array | undefined;
	private used = 0;

	push(chunk: Uint8Array): Uint8Array | undefined {
		const size = this.used + chunk.byteLength;
		if (size < 256 * 1024 && !chunk.includes(10)) {
			this.pending ??= new Uint8Array(256 * 1024);
			this.pending.set(chunk, this.used);
			this.used = size;
			return undefined;
		}
		if (!this.pending) return new Uint8Array(chunk);
		const result = new Uint8Array(size);
		result.set(this.pending.subarray(0, this.used));
		result.set(chunk, this.used);
		this.pending = undefined;
		this.used = 0;
		return result;
	}
}

/** Tracks renderer consumption in FIFO order. Small replies may share a
 * window. Large or fragmented frames still stop at the byte and chunk caps. */
export class AppServerReadWindow {
	private readonly pending: number[] = [];
	private bytes = 0;
	private paused = false;

	constructor(private readonly maxBytes: number) { }

	sent(chunk: Uint8Array): 'close' | 'pause' | 'continue' {
		if (this.pending.length >= 128 || this.bytes + chunk.byteLength > this.maxBytes) return 'close';
		this.pending.push(chunk.byteLength);
		this.bytes += chunk.byteLength;
		const limit = this.bytes < 64 * 1024 ? 16 : 4;
		if (!this.paused && (this.bytes >= 1024 * 1024 || this.pending.length >= 64 ||
			(this.pending.length >= limit && chunk.includes(10)))) {
			this.paused = true;
			return 'pause';
		}
		return 'continue';
	}

	acknowledge(): 'close' | 'resume' | 'continue' {
		const size = this.pending.shift();
		if (size === undefined) return 'close';
		this.bytes -= size;
		// Leave room for a burst before restarting a paused pipe.
		if (this.paused && this.pending.length <= (this.bytes < 64 * 1024 ? 8 : 2) && this.bytes < 512 * 1024) {
			this.paused = false;
			return 'resume';
		}
		return 'continue';
	}
}

// A local carrier installs and verifies the bundled backend on first use before
// it can forward initialize. Main and Renderer must allow that same cold start.
export const LOCAL_APP_SERVER_INITIALIZE_TIMEOUT_MS = 90_000;
export const LOCAL_APP_SERVER_RESTART_CHANNEL = 'ash:app-server:restart-local-backend';
export const LOCAL_APP_SERVER_DIAGNOSTICS_CHANNEL = 'ash:app-server:local-process-diagnostics';
export type LocalAppServerDiagnosticOperation = 'debug' | 'startProfile' | 'stopProfile';

/** A Main-owned carrier lease, distinct from workspace and backend Session identities. */
export type AppServerConnectionTarget = 'workspace' | 'local' | { readonly id: string; };

export function appServerConnectionChannel(target: AppServerConnectionTarget): string {
	return typeof target === 'object' ? `ash:app-server:host:${target.id}`
		: target === 'local' ? 'ash:app-server:local' : 'ash:app-server';
}

export const WEB_APP_SERVER_PROTOCOL_VERSION = 1;
export const WEB_APP_SERVER_CONNECT_EVENT = 'ash:app-server:connect';
export const WEB_APP_SERVER_CONNECTED_EVENT = 'ash:app-server:connected';
export const WEB_APP_SERVER_DISCONNECT_EVENT = 'ash:app-server:disconnect';
export const WEB_APP_SERVER_FRAME_EVENT = 'ash:app-server:frame';
export const WEB_APP_SERVER_CLOSED_EVENT = 'ash:app-server:closed';

/** An in-process frame whose UTF-8 byte length was checked by its transport.
 * Construct this only after validating received bytes, never from peer-supplied
 * length metadata. It lets the protocol client reuse that boundary's check.
 */
export class AppServerFrame {
	/** Set synchronously when consumption continues in a Worker. Completion always
	 * resolves, including connection retirement; protocol failures travel via close.
	 */
	public consumed: Promise<void> | undefined;
	constructor(readonly frame: string, readonly byteLength: number) { }
}

// Keep read credit local to this carrier, without changing ISocket or retaining
// received buffers after their consumer and ACK callback release them.
const readConsumption = new WeakMap<VSBuffer, Promise<void>>();
export function deferAppServerRead(buffer: VSBuffer, consumed: Promise<void>): void { readConsumption.set(buffer, consumed); }
export function getAppServerReadConsumption(buffer: VSBuffer): Promise<void> | undefined { return readConsumption.get(buffer); }

/** Carries one renderer's frames and may deliver events synchronously.
 * Disconnect releases this lease; intentional closure means a local stop or
 * terminal authorization failure, while remote interruption remains recoverable.
 */
export interface AppServerTransport {
	on(event: string, listener: (payload: unknown) => void): void;
	off(event: string, listener: (payload: unknown) => void): void;
	send(event: string, payload?: unknown): void;
}
