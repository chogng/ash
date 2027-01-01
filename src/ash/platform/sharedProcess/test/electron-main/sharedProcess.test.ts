import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { MessagePortMain } from 'electron/main';
import { suite, test } from 'mocha';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Client as ElectronMainMessagePortClient } from '../../../../base/parts/ipc/electron-main/ipc.mp.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ILifecycleMainService, LifecycleMainService, ShutdownReason } from '../../../lifecycle/electron-main/lifecycleMainService.js';
import type { IStateService } from '../../../state/node/state.js';
import { SharedProcess } from '../../electron-main/sharedProcess.js';

class FakePort extends EventEmitter {
	public peer?: FakePort;
	public closed = false;
	public start(): void { }
	public postMessage(message: unknown): void {
		if (!this.closed && this.peer && !this.peer.closed) {
			const peer = this.peer;
			queueMicrotask(() => {
				if (!peer.closed) peer.emit('message', { data: message });
			});
		}
	}
	public close(): void {
		if (this.closed) return;
		this.closed = true;
		this.emit('close');
		if (this.peer && !this.peer.closed) {
			this.peer.closed = true;
			this.peer.emit('close');
		}
	}
}

function createPortPair(): [FakePort, FakePort] {
	const left = new FakePort();
	const right = new FakePort();
	left.peer = right;
	right.peer = left;
	return [left, right];
}

function createStateService(): IStateService {
	return {
		_serviceBrand: undefined,
		getItem: () => undefined,
		setItem: () => { },
		removeItem: () => { },
		flush: async () => { },
		close: async () => { },
	};
}

suite('SharedProcess', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('creates MessagePort RPC clients, propagates port closure, and disposes on shutdown', async () => {
		const [mainPort, workerPort] = createPortPair();
		let processDisposed = 0;
		const connectedContexts: string[] = [];

		using lifecycle = new LifecycleMainService(() => { }, () => { }, createStateService(), '1.0.0');
		using services = new InstantiationService();
		services.registerInstance(ILifecycleMainService, lifecycle as unknown as ILifecycleMainService);
		using sharedProcess = services.createInstance(SharedProcess, {
			name: 'Test Shared Process',
			entryPoint: '/tmp/sharedProcessMain.js',
			createUtilityProcess: () => ({
				connect(context: string) {
					connectedContexts.push(context);
					return mainPort as unknown as MessagePortMain;
				},
				dispose() {
					processDisposed++;
					mainPort.close();
				},
				[Symbol.dispose]() {
					this.dispose();
				},
			}),
		});

		using workerClient = new ElectronMainMessagePortClient(workerPort as unknown as MessagePortMain, 'worker');
		workerClient.registerChannel('ping', {
			call: async <T>(_ctx: string, command: string, arg?: unknown) => `${command}:${String(arg)}` as T,
			listen: <T>() => Event.None as Event<T>,
		});

		using clientDisposables = new DisposableStore();
		let closed = 0;
		const client = sharedProcess.createClient('window:1', clientDisposables, () => { closed++; });
		assert.deepEqual(connectedContexts, ['window:1']);
		assert.equal(await client.getChannel('ping').call('echo', 'hello'), 'echo:hello');

		await lifecycle.shutdown(ShutdownReason.QUIT);
		assert.equal(processDisposed, 1);
		assert.equal(closed, 1);
	});
});
