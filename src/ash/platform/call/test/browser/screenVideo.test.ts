import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import { ScreenVideo } from '../../browser/screenVideo.js';

test('screen decoder waits for a keyframe after loss, releases stale output and recovers from a platform failure', () => {
	const originalDecoder = Object.getOwnPropertyDescriptor(globalThis, 'VideoDecoder');
	const originalChunk = Object.getOwnPropertyDescriptor(globalThis, 'EncodedVideoChunk');
	const instances: Decoder[] = [];
	let closed = 0;
	let draws = 0;
	class Decoder {
		public state = 'unconfigured';
		public readonly chunks: EncodedVideoChunkInit[] = [];
		public config?: VideoDecoderConfig;
		constructor(public readonly init: VideoDecoderInit) { instances.push(this); }
		public configure(config: VideoDecoderConfig): void { this.config = config; this.state = 'configured'; }
		public decode(chunk: EncodedVideoChunkInit): void { this.chunks.push(chunk); }
		public close(): void { this.state = 'closed'; }
		public emit(): void {
			this.init.output({ timestamp: this.chunks[0].timestamp, displayWidth: 1920, displayHeight: 1080, close() { closed++; } } as VideoFrame);
		}
	}
	const canvas = {
		width: 0, height: 0,
		getContext: () => ({ setTransform() { }, rotate() { }, drawImage() { draws++; } }),
	} as unknown as HTMLCanvasElement;
	const chunk = (sequence: number, key = false) => ({ sequence, key, rotation: 90, data: key ? new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x33]) : new Uint8Array(1) });
	try {
		Object.defineProperty(globalThis, 'VideoDecoder', { configurable: true, value: Decoder });
		Object.defineProperty(globalThis, 'EncodedVideoChunk', {
			configurable: true, value: class {
				constructor(init: EncodedVideoChunkInit) { Object.assign(this, init); }
			}
		});
		using video = new ScreenVideo(canvas);
		video.submit([chunk(0), chunk(1, true), chunk(2)]);
		const first = instances[0];
		assert.equal(first.config?.hardwareAcceleration, 'prefer-hardware');
		assert.equal(first.config?.codec, 'avc1.42e033');
		assert.deepEqual(first.chunks.map(c => c.type), ['key', 'delta']);
		first.emit();
		assert.deepEqual([canvas.width, canvas.height, draws, closed], [1080, 1920, 1, 1]);
		video.submit([chunk(4), chunk(5)]);
		assert.equal(first.state, 'closed');
		assert.equal(instances.length, 1);
		video.submit([chunk(6, true)]);
		first.emit();
		assert.deepEqual([draws, closed], [1, 2]);
		instances[1].init.error(new DOMException('decoder unavailable'));
		video.submit([chunk(7), chunk(8, true)]);
		assert.equal(instances[2].config?.hardwareAcceleration, 'no-preference');
		video.dispose();
		assert.equal(instances[2].state, 'closed');
	} finally {
		if (originalDecoder) { Object.defineProperty(globalThis, 'VideoDecoder', originalDecoder); }
		else { Reflect.deleteProperty(globalThis, 'VideoDecoder'); }
		if (originalChunk) { Object.defineProperty(globalThis, 'EncodedVideoChunk', originalChunk); }
		else { Reflect.deleteProperty(globalThis, 'EncodedVideoChunk'); }
	}
});
