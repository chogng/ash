import { DisposableStore, toDisposable } from '../lifecycle.js';
import type { WebWorkerPort } from './webWorker.js';

/** Context supplied to one dedicated worker bootstrap. */
export interface WorkerBootstrapContext {
	readonly port: WebWorkerPort;
	readonly resources: DisposableStore;
}

let activeResources: DisposableStore | undefined;

/** Starts one dedicated worker runtime over the canonical structured-clone port. */
export function start(bootstrap: (context: WorkerBootstrapContext) => void, portFactory: () => WebWorkerPort = createDedicatedWorkerPort): void {
	if (typeof bootstrap !== 'function') throw new TypeError('Worker bootstrap must be a function');
	if (activeResources) throw new Error('Worker has already started');
	const resources = new DisposableStore();
	activeResources = resources;
	resources.add(toDisposable(() => {
		if (activeResources === resources) activeResources = undefined;
	}));
	try {
		const port = resources.add(portFactory());
		bootstrap({ port, resources });
	} catch (error) {
		resources.dispose();
		throw error;
	}
}

function createDedicatedWorkerPort(): WebWorkerPort {
	const scope = globalThis as unknown as DedicatedWorkerScope;
	if (typeof scope.postMessage !== 'function' || typeof scope.addEventListener !== 'function' || typeof scope.removeEventListener !== 'function') {
		throw new ReferenceError('Worker must run in a dedicated worker scope');
	}
	let disposed = false;
	const dispose = (): void => {
		if (disposed) return;
		disposed = true;
		scope.close();
	};
	return {
		onMessage(listener) {
			if (disposed) throw new ReferenceError('Worker port is disposed');
			if (typeof listener !== 'function') throw new TypeError('Worker message listener must be a function');
			const handler = (event: { readonly data: unknown; }) => listener(event.data);
			scope.addEventListener('message', handler);
			return toDisposable(() => scope.removeEventListener('message', handler));
		},
		send(message, transfer) {
			if (disposed) throw new ReferenceError('Worker port is disposed');
			scope.postMessage(message, transfer ? [...transfer] : []);
		},
		dispose,
		[Symbol.dispose]: dispose,
	};
}

interface DedicatedWorkerScope {
	postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
	addEventListener(type: 'message', listener: (event: { readonly data: unknown; }) => void): void;
	removeEventListener(type: 'message', listener: (event: { readonly data: unknown; }) => void): void;
	close(): void;
}
