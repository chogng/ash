import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { suite, test } from 'mocha';
import { DisposableStore } from '../../../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';
import { ProxyChannel } from '../../common/ipc.js';
import { Client, type ElectronMainMessagePort } from '../../electron-main/ipc.mp.js';

function createPortPair(): [ElectronMainMessagePort, ElectronMainMessagePort] {
	const leftEmitter = new EventEmitter();
	const rightEmitter = new EventEmitter();
	const makePort = (self: EventEmitter, peer: EventEmitter): ElectronMainMessagePort => ({
		postMessage(data: unknown): void {
			queueMicrotask(() => peer.emit('message', { data }));
		},
		start(): void { },
		close(): void {
			queueMicrotask(() => peer.emit('close'));
		},
		on(event: string, listener: (...args: any[]) => void) {
			self.on(event, listener);
			return this as never;
		},
		off(event: string, listener: (...args: any[]) => void) {
			self.off(event, listener);
			return this as never;
		},
	});
	return [makePort(leftEmitter, rightEmitter), makePort(rightEmitter, leftEmitter)];
}

suite('ElectronMain MessagePort Client', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('routes RPC calls and detaches listeners on dispose', async () => {
		const disposables = new DisposableStore();
		try {
			const [serverPort, clientPort] = createPortPair();
			const server = disposables.add(new Client(serverPort, 'server'));
			const client = disposables.add(new Client(clientPort, 'client'));
			server.registerChannel('math', ProxyChannel.fromService({
				add: (a: number, b: number) => a + b,
			}, disposables));

			const math = ProxyChannel.toService<{ add(a: number, b: number): Promise<number>; }>(client.getChannel('math'));
			assert.equal(await math.add(20, 22), 42);
		} finally {
			disposables.dispose();
		}
	});

	test('rejects pending calls when the peer port closes', async () => {
		const disposables = new DisposableStore();
		try {
			const [serverPort, clientPort] = createPortPair();
			const server = disposables.add(new Client(serverPort, 'server'));
			const client = disposables.add(new Client(clientPort, 'client'));
			server.registerChannel('pending', {
				call: () => new Promise(() => { }),
				listen: () => { throw new Error('No events'); },
			});

			const pending = client.getChannel('pending').call('hang');
			server.dispose();
			await assert.rejects(pending, /closed/i);
		} finally {
			disposables.dispose();
		}
	});
});
