import { raceCancellationError } from '../../../base/common/async.js';
import { CancellationTokenSource, type CancellationToken } from '../../../base/common/cancellation.js';
import { canceled } from '../../../base/common/errors.js';
import { DisposableStore, toDisposable, type DisposableMap } from '../../../base/common/lifecycle.js';
import { newWriteableStream, type ReadableStreamEvents } from '../../../base/common/stream.js';
import { assertFileReadSize, type IFileReadStreamOptions } from '../common/files.js';

export function readBlobStream(blob: Promise<Blob>, options: IFileReadStreamOptions, token: CancellationToken, reads: DisposableMap<object, DisposableStore>, mapError: (error: unknown) => unknown = error => error): ReadableStreamEvents<Uint8Array> {
	const stream = newWriteableStream<Uint8Array>(null, { highWaterMark: 1 });
	const lifetime = new DisposableStore();
	reads.set(lifetime, lifetime);
	const cancellation = new CancellationTokenSource(token);
	lifetime.add(toDisposable(() => cancellation.dispose(true)));
	const destroy = stream.destroy;
	stream.destroy = (): void => { reads.deleteAndDispose(lifetime); destroy(); };
	void (async () => {
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		try {
			const file = await raceCancellationError(blob, cancellation.token);
			assertFileReadSize(file.size, options.limits);
			const start = options.position ?? 0;
			reader = file.slice(start, options.length === undefined ? undefined : start + options.length).stream().getReader();
			const activeReader = reader;
			lifetime.add(toDisposable(() => { void activeReader.cancel().catch(() => undefined); }));
			while (true) {
				if (cancellation.token.isCancellationRequested) { throw canceled(); }
				const chunk = await raceCancellationError(reader.read(), cancellation.token);
				if (chunk.done) { break; }
				await raceCancellationError(Promise.resolve(stream.write(chunk.value)), cancellation.token);
			}
		} catch (error) {
			const failure = mapError(error);
			stream.error(failure instanceof Error ? failure : new Error(String(failure)));
		} finally {
			reads.deleteAndDispose(lifetime);
			reader?.releaseLock();
			stream.end();
		}
	})();
	return stream;
}
