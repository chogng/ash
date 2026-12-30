import { Disposable } from '../../../base/common/lifecycle.js';
import type { ScreenChunk } from '../common/callService.js';

// Probe the default 1080p60 mode. Annex B keyframes provide the actual
// profile and level for this track, including higher refresh rates.
const screenDecoderConfig: VideoDecoderConfig = {
	codec: 'avc1.42E02A', hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true,
};

function codecForKeyFrame(data: Uint8Array): string {
	// The SPS NAL starts with profile_idc, constraint flags and level_idc.
	for (let i = 0; i + 6 < data.byteLength; i++) {
		if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 31) === 7) {
			return 'avc1.' + Array.from(data.subarray(i + 4, i + 7), byte => byte.toString(16).padStart(2, '0')).join('');
		}
	}
	return screenDecoderConfig.codec;
}

export async function supportsDirectVideo(): Promise<boolean> {
	if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') { return false; }
	try {
		const support = await VideoDecoder.isConfigSupported({ ...screenDecoderConfig, codedWidth: 1920, codedHeight: 1080 });
		return support.supported === true;
	} catch { return false; }
}

/** Own the decoder for exactly one visible track. All inputs are in decode order. */
export class ScreenVideo extends Disposable {
	private decoder: VideoDecoder | undefined;
	private nextSequence: number | undefined;
	private readonly rotations = new Map<number, number>();
	private timestamp = 0;
	private fallback = false;

	constructor(private readonly canvas: HTMLCanvasElement) { super(); }

	public submit(chunks: readonly ScreenChunk[]): void {
		for (const chunk of chunks) {
			if (this.isDisposed) { return; }
			if (this.nextSequence !== chunk.sequence || this.rotations.size >= 12) {
				this.release();
			}
			if (!this.decoder && !chunk.key) { continue; }
			try {
				if (!this.decoder) {
					const decoder: VideoDecoder = new VideoDecoder({
						output: frame => {
							try {
								if (decoder === this.decoder) { this.draw(frame); }
							} finally { frame.close(); }
						},
						error: () => { if (decoder === this.decoder) { this.recover(); } },
					});
					this.decoder = decoder;
					decoder.configure({
						...screenDecoderConfig,
						codec: codecForKeyFrame(chunk.data),
						hardwareAcceleration: this.fallback ? 'no-preference' : 'prefer-hardware',
					});
				}
				const timestamp = this.timestamp = Math.max(this.timestamp + 1, Math.round(performance.now() * 1000));
				this.rotations.set(timestamp, chunk.rotation);
				this.decoder.decode(new EncodedVideoChunk({ type: chunk.key ? 'key' : 'delta', timestamp, data: chunk.data }));
				this.nextSequence = (chunk.sequence + 1) >>> 0;
			} catch { this.recover(); }
		}
	}

	private draw(frame: VideoFrame): void {
		const rotation = this.rotations.get(frame.timestamp);
		this.rotations.delete(frame.timestamp);
		if (rotation === undefined) { return; }
		const { displayWidth: width, displayHeight: height } = frame;
		if (!width || !height || width > 8192 || height > 8192 || width * height > 16_777_216) { return; }
		const swap = rotation === 90 || rotation === 270;
		const scale = Math.min(1, 1920 / width, 1080 / height);
		const w = Math.max(1, Math.round(width * scale));
		const h = Math.max(1, Math.round(height * scale));
		const canvas = this.canvas;
		if (canvas.width !== (swap ? h : w)) { canvas.width = swap ? h : w; }
		if (canvas.height !== (swap ? w : h)) { canvas.height = swap ? w : h; }
		const context = canvas.getContext('2d', { alpha: false });
		if (!context) { return; }
		context.setTransform(1, 0, 0, 1, canvas.width / 2, canvas.height / 2);
		context.rotate(rotation * Math.PI / 180);
		context.drawImage(frame, -w / 2, -h / 2, w, h);
	}

	private recover(): void {
		// Retry at a self-contained IDR, allowing Chromium to choose another backend.
		this.fallback = true;
		this.release();
	}

	private release(): void {
		if (this.decoder && this.decoder.state !== 'closed') { this.decoder.close(); }
		this.decoder = undefined;
		this.nextSequence = undefined;
		this.rotations.clear();
	}

	public override dispose(): void {
		this.release();
		super.dispose();
	}
}
