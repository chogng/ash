import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { IWebWorkerClient, WebWorkerChannel, WebWorkerClientPort } from '../../../base/common/worker/webWorker.js';
import type { WebWorkerDescriptor } from './webWorkerDescriptor.js';

export const IWebWorkerService = createDecorator<IWebWorkerService>('IWebWorkerService');

/** The caller owns each returned client; a window service owns no domain state. */
export interface IWebWorkerService {
	readonly _serviceBrand: undefined;
	/** Dedicated binary protocols can use the managed port without an RPC envelope. */
	createWorkerPort(descriptor: WebWorkerDescriptor | Worker | Promise<Worker>): WebWorkerClientPort;
	createWorkerClient<T extends object>(workerDescriptor: WebWorkerDescriptor | Worker | Promise<Worker>, channel?: WebWorkerChannel): IWebWorkerClient<T>;
	getWorkerUrl(descriptor: WebWorkerDescriptor): string;
}
