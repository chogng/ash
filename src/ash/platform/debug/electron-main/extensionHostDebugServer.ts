import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import type { DevelopmentEvent, DevelopmentRequest } from '../common/extensionHostDebug.js';

type Report = (kind: DevelopmentEvent['kind'], message: string) => void;

/** One private pipe for the development profile. Breakpoints survive a package
 * reload, but requests and object handles belong to one Node incarnation. */
export class ExtensionHostDebugServer {
	private readonly server = createServer(socket => this.accept(socket));
	private readonly targets = new Set<Socket>();
	private readonly stopped = new Set<Socket>();
	private readonly sources = new Map<string, readonly number[]>();
	private readonly pending = new Map<number, { socket: Socket; finish(value?: unknown, error?: string): void; }>();
	private sequence = 0;

	constructor(private readonly sourceRoot: string, private readonly report: Report) { }

	async listen(directory: string): Promise<string> {
		const path = process.platform === 'win32' ? '\\\\.\\pipe\\ash-debug-' + randomUUID() : join(directory, 'debug.sock');
		this.server.listen({ path, readableAll: false, writableAll: false });
		await once(this.server, 'listening');
		return path;
	}

	close(): void {
		if (this.server.listening) this.server.close();
		for (const socket of this.targets) socket.destroy();
		this.sources.clear();
	}

	async request(request: DevelopmentRequest): Promise<unknown> {
		if (request.command === 'setBreakpoints') {
			if (!request.lines.length) this.sources.delete(request.path);
			else {
				if (this.sources.size >= 256 && !this.sources.has(request.path)) throw new Error('Too many breakpoint sources');
				this.sources.set(request.path, request.lines);
			}
			const results = await Promise.all([...this.targets].map(socket => this.send(socket, request)));
			return results[0];
		}
		const target = this.stopped.values().next().value ?? this.targets.values().next().value;
		if (!target) throw new Error('Extension is not active');
		return this.send(target, request);
	}

	private send(socket: Socket, request: DevelopmentRequest): Promise<unknown> {
		if (socket.destroyed || this.pending.size >= 64) return Promise.reject(new Error('Extension debug target unavailable'));
		const seq = ++this.sequence;
		return new Promise((resolve, reject) => {
			const finish = (value?: unknown, error?: string) => {
				if (!this.pending.delete(seq)) return;
				clearTimeout(timer);
				if (error) reject(new Error(error));
				else resolve(value);
			};
			const timer = setTimeout(() => finish(undefined, 'Extension debugger timeout'), 5000);
			this.pending.set(seq, { socket, finish });
			socket.write(JSON.stringify({ ...request, seq }) + '\n');
		});
	}

	private accept(socket: Socket): void {
		if (this.targets.size >= 8) { socket.destroy(); return; }
		this.targets.add(socket);
		socket.setEncoding('utf8');
		let buffer = '';
		socket.on('data', chunk => {
			buffer += chunk;
			while (buffer.includes('\n')) {
				const end = buffer.indexOf('\n');
				if (end > 1_048_576) { socket.destroy(); return; }
				try { this.receive(socket, JSON.parse(buffer.slice(0, end))); }
				catch { socket.destroy(); return; }
				buffer = buffer.slice(end + 1);
			}
			if (buffer.length > 1_048_576) socket.destroy();
		});
		socket.on('error', () => socket.destroy());
		socket.once('close', () => {
			this.targets.delete(socket);
			for (const item of this.pending.values()) {
				if (item.socket === socket) item.finish(undefined, 'Extension debug target closed');
			}
			if (this.stopped.delete(socket)) this.report('continued', '');
			if (!this.targets.size) this.report('detached', '');
		});
		socket.write(JSON.stringify({ command: 'configure', root: this.sourceRoot, sources: [...this.sources] }) + '\n');
	}

	private receive(socket: Socket, value: unknown): void {
		const frame = value as { seq?: number; body?: unknown; error?: unknown; event?: string; message?: unknown; };
		if (!frame || typeof frame !== 'object') return;
		if (typeof frame.seq === 'number') {
			const pending = this.pending.get(frame.seq);
			if (pending?.socket === socket) pending.finish(frame.body, typeof frame.error === 'string' ? frame.error : undefined);
			return;
		}
		const message = typeof frame.message === 'string' ? frame.message.slice(0, 4096) : '';
		switch (frame.event) {
			case 'stopped':
				this.stopped.add(socket);
				this.report('stopped', message);
				break;
			case 'continued':
				this.stopped.delete(socket);
				this.report('continued', '');
				if (this.stopped.size) this.report('stopped', 'breakpoint');
				break;
			case 'attached': case 'output': case 'error':
				this.report(frame.event, message);
		}
	}
}
