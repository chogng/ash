import { timeout } from '../../../../base/common/async.js';
import { decodeBase64Strict, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { byteChunkSize, byteSource, chunkBytes, exactBytes, type IByteSource } from '../../../../base/common/byteStream.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import { IExtensionHostApi, type JsonValue } from '../../../../platform/extensions/common/extensionHostApi.js';
import { openMediaProcessor } from '../../../../platform/media/browser/mediaProcessing.js';
import type { IMotionExportService, MotionOutput, MotionRenderRequest } from '../common/motionRender.js';
import { nativeMotionScene } from './motionScene.js';

export class NativeMotionExportService implements IMotionExportService {
	declare readonly _serviceBrand: undefined;

	constructor(@IExtensionHostApi private readonly host: IExtensionHostApi) { }

	async render(request: MotionRenderRequest, read: (digest: string) => Promise<IByteSource>, signal: AbortSignal, report: (progress: number) => void): Promise<MotionOutput> {
		const processor = await openMediaProcessor(this.host, signal);
		const { manifest, assets } = await nativeMotionScene(request);
		signal.throwIfAborted();
		// Always collect the new job ID, even if the user cancels during allocation.
		const start = await processor.invoke({ type: 'begin' }, AbortSignal.timeout(30_000));
		if (!isRecord(start) || start.type !== 'started' || typeof start.job !== 'string') throw new Error('Invalid Motion job');
		const job = start.job;
		const dispose = async () => {
			// Cancellation must not cancel the release request itself. A retired
			// activation has already dropped all its jobs and cannot be reused.
			await processor.invoke({ type: 'release', job }, AbortSignal.timeout(5000)).catch(() => undefined);
		};
		const invoke = async (type: string, fields: Record<string, JsonValue> = {}) => {
			const reply = await processor.invoke({ type, job, ...fields });
			if (!isRecord(reply)) throw new Error('Invalid Motion response');
			if (reply.type === 'failed') throw new Error(String(reply.message));
			return reply;
		};
		const upload = async (name: string, source: IByteSource) => {
			let offset = 0;
			for await (const chunk of chunkBytes(exactBytes(source.stream(), source.size), byteChunkSize)) {
				signal.throwIfAborted();
				const reply = await invoke('append', { name, offset, size: source.size, data: encodeBase64(VSBuffer.wrap(chunk)) });
				if (reply.type !== 'ok') throw new Error('Media upload failed');
				offset += chunk.byteLength;
			}
		};
		try {
			await upload('scene', byteSource(new TextEncoder().encode(manifest)));
			for (const hash of assets) {
				signal.throwIfAborted();
				await upload(hash, await read(hash));
			}
			if ((await invoke('render')).type !== 'ok') throw new Error('Could not start Motion export');
			while (true) {
				const reply = await invoke('poll');
				const { size, progress } = reply;
				if (reply.type === 'output' && typeof size === 'number' && Number.isSafeInteger(size) && size > 0) {
					return {
						size, dispose,
						async *stream() {
							let offset = 0;
							while (offset < size) {
								const chunk = await invoke('read', { offset });
								if (chunk.type !== 'chunk' || typeof chunk.data !== 'string') throw new Error('Missing media chunk');
								const data = decodeBase64Strict(chunk.data).buffer;
								offset += data.byteLength;
								if (!data.byteLength || offset > size) throw new Error('Invalid media size');
								yield data;
							}
							if (!await processor.isCurrent()) throw new Error(localize('sessions.motion.providerChanged', 'Media Processing was disabled or restarted. Please export again.'));
							signal.throwIfAborted();
							report(1);
						},
					};
				}
				if (reply.type !== 'progress' || typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1) throw new Error('Invalid Motion progress');
				report(progress);
				await timeout(100);
			}
		} catch (error) {
			await dispose();
			throw error;
		}
	}
}
