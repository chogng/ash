import type { IWebWorkerService } from '../../webWorker/browser/webWorkerService.js';
import { WebWorkerDescriptor } from '../../webWorker/browser/webWorkerDescriptor.js';
import { AppServerFrameDecoder } from '../common/appServerFrameDecoder.js';
import { appServerDecodeChannel } from '../common/appServerProtocolDecoding.js';

export { AppServerFrameDecoder, workerFrameBytes } from '../common/appServerFrameDecoder.js';

/** Runtime composition supplies Worker authority; Node tools retain the synchronous decoder. */
export function createAppServerFrameDecoder(workers: IWebWorkerService): AppServerFrameDecoder {
	return new AppServerFrameDecoder(typeof Worker === 'undefined' ? undefined : () => workers.createWorkerClient(new WebWorkerDescriptor({
		label: 'ash-app-server-decode', channel: appServerDecodeChannel,
		createWorker: () => new Worker(new URL('./appServerProtocolWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-app-server-decode' }),
	})));
}
