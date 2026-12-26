import { Disposable } from '../../../base/common/lifecycle.js';
import { IdleWebWorkerClient, WebWorkerClient, type WebWorkerClientPort, type IWebWorkerClient } from '../../../base/common/worker/webWorker.js';
import type { IWebWorkerService } from '../../webWorker/browser/webWorkerService.js';
import { WebWorkerDescriptor } from '../../webWorker/browser/webWorkerDescriptor.js';
import { appServerDecodeChannel, decodeAppServerFrame, readDecodedAppServerFrame, type AppServerDecodeContext, type AppServerInlineRoutes, type DecodedAppServerFrame } from './appServerProtocolDecoding.js';

export const workerFrameBytes = 256 * 1024;

/** Owns one lazy decoder Worker for a Renderer connection. Small frames stay synchronous. */
export class AppServerFrameDecoder extends Disposable {
	private readonly worker: IdleWebWorkerClient | undefined;

	constructor(createPort?: () => WebWorkerClientPort | IWebWorkerClient<object>) {
		super();
		if (createPort) {
			this.worker = this._register(new IdleWebWorkerClient(() => {
				const port = createPort();
				return 'request' in port ? port : new WebWorkerClient(port, appServerDecodeChannel);
			}, 60_000));
		}
	}

	public prepare(): void {
		try { this.worker?.prepare(); }
		catch { /* Normal decode will report any persistent startup failure. */ }
	}

	public decodeInline(frame: string, byteLength: number, context: AppServerInlineRoutes | AppServerDecodeContext): DecodedAppServerFrame | undefined {
		this.assertNotDisposed();
		if (byteLength >= workerFrameBytes && this.worker) return undefined;
		return decodeAppServerFrame(frame, context);
	}

	public decode(frame: string, byteLength: number, context: AppServerDecodeContext): DecodedAppServerFrame | Promise<DecodedAppServerFrame> {
		return this.decodeInline(frame, byteLength, context) ?? this.worker!.request({ frame, context }, new AbortController().signal).then(value => readDecodedAppServerFrame(value, context));
	}

	/** Terminate work from a retired connection; never retry invalid data on the UI thread. */
	public reset(): void { this.worker?.reset(); }
}

/** Runtime composition supplies Worker authority; Node tools retain the synchronous decoder. */
export function createAppServerFrameDecoder(workers: IWebWorkerService): AppServerFrameDecoder {
	return new AppServerFrameDecoder(typeof Worker === 'undefined' ? undefined : () => workers.createWorkerClient(new WebWorkerDescriptor({
		label: 'ash-app-server-decode', channel: appServerDecodeChannel,
		createWorker: () => new Worker(new URL('./appServerProtocolWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-app-server-decode' }),
	})));
}
