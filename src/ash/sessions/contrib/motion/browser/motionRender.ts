import { exactBytes, type IByteSource } from '../../../../base/common/byteStream.js';
import { isRecord } from '../../../../base/common/types.js';
import type { MotionRenderPlan, MotionRenderRequest } from '../common/motionRender.js';

export function parseMotionPlan(value: unknown, request: MotionRenderRequest): MotionRenderPlan {
	const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
	if (!isRecord(value) || value.format !== request.settings.format || value.sound !== request.settings.sound
		|| !positive(value.width) || !positive(value.height) || !positive(value.frameRate) || !positive(value.frames)
		|| value.format === 'png' && value.frames !== 1) {
		throw new Error('Invalid Motion render plan');
	}
	return { format: request.settings.format, sound: request.settings.sound, width: value.width, height: value.height, frames: value.frames, frameRate: value.frameRate };
}

/** Adapt a pinned media source for the web renderer without buffering it twice. */
export function mediaStream(source: IByteSource, signal: AbortSignal): ReadableStream<Uint8Array<ArrayBuffer>> {
	const chunks = exactBytes(source.stream(), source.size)[Symbol.asyncIterator]();
	return new ReadableStream({
		async pull(controller) {
			try {
				signal.throwIfAborted();
				const next = await chunks.next();
				signal.throwIfAborted();
				if (next.done) controller.close();
				else controller.enqueue(next.value.slice());
			} catch (error) {
				await chunks.return?.();
				controller.error(error);
			}
		},
		async cancel() { await chunks.return?.(); },
	}, { highWaterMark: 0 });
}
