import { addDisposableListener } from '../../../../base/browser/dom.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

/** One lazy bitmap worker per reader. The page owns the returned bitmap. */
export class PdfRasterWorkerClient extends Disposable {
	private readonly connection = this._register(new MutableDisposable<DisposableStore & { readonly worker: Worker; readonly signal: AbortSignal; }>());
	private unavailable = false;

	public async decode(rgba: Uint8ClampedArray<ArrayBuffer>, width: number, height: number, signal: AbortSignal): Promise<ImageBitmap | undefined> {
		signal.throwIfAborted();
		if (this.unavailable) { return; }
		let connection = this.connection.value;
		if (!connection) {
			try { connection = this.start(); }
			catch { this.unavailable = true; return; }
		}
		const { port1, port2 } = new MessageChannel();
		using request = new DisposableStore();
		request.add(toDisposable(() => { port1.close(); port2.close(); }));
		const result = new Promise<ImageBitmap>((resolve, reject) => {
			request.add(addDisposableListener(port1, 'message', (event: MessageEvent<unknown>) => {
				const bitmap = event.data;
				if (!(bitmap instanceof ImageBitmap)) {
					reject(new Error('PDF bitmap conversion failed'));
				} else if (bitmap.width !== width || bitmap.height !== height) {
					bitmap.close();
					reject(new Error('PDF bitmap dimensions changed'));
				} else {
					resolve(bitmap);
				}
			}, { once: true }));
			request.add(addDisposableListener(port1, 'messageerror', () => reject(new Error('PDF bitmap could not be received')), { once: true }));
		});
		port1.start();
		// Local rasters are consumed here. Copy only if the view does not own its entire buffer.
		const pixels = rgba.byteLength === rgba.buffer.byteLength ? rgba : rgba.slice();
		connection.worker.postMessage({ rgba: pixels, width, height }, [pixels.buffer, port2]);
		return await raceCancellationError(result, AbortSignal.any([signal, connection.signal]));
	}

	private start(): NonNullable<typeof this.connection.value> {
		const worker = new Worker(new URL('./pdfRasterWorker.ts', import.meta.url), { type: 'module', name: 'ash-pdf-raster' });
		const lifetime = new AbortController();
		const connection = Object.assign(new DisposableStore(), { worker, signal: lifetime.signal });
		connection.add(toDisposable(() => {
			lifetime.abort();
			worker.terminate();
		}));
		connection.add(addDisposableListener(worker, 'error', () => {
			this.unavailable = true;
			this.reset();
		}));
		this.connection.value = connection;
		return connection;
	}

	public reset(): void {
		this.connection.clear();
	}
}
