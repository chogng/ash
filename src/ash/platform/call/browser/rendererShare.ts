import { localize } from '../../../nls.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { ScreenSource } from '../common/callService.js';
import type { ScreenChannel } from './screenChannel.js';
import { workbenchFrames } from './workbenchFrames.js';

export type RendererCapture = (session: string, fps: number) => Promise<'workbench' | 'texture' | undefined>;

export function rendererSource(width: number, height: number): ScreenSource | undefined {
	if (typeof VideoFrame === 'undefined' || typeof VideoEncoder === 'undefined' || width < 2 || height < 2) { return undefined; }
	const scale = Math.min(1, 1920 / width, 1080 / height);
	width = Math.round(width * scale) & ~1;
	height = Math.round(height * scale) & ~1;
	if (!width || !height) { return undefined; }
	return { target: { type: 'renderer', id: { session: generateUuid(), width, height } }, title: localize({ bundle: 'ash.workbench', key: 'call.thisWindow' }, 'This Ash window'), width, height };
}

function textureFrames(session: string): ReadableStream<VideoFrame> {
	let receive: (event: MessageEvent) => void;
	return new ReadableStream({
		start(controller) {
			receive = event => {
				if (event.source !== window || event.data?.type !== 'ash:workbench-frame') { return; }
				const { frame } = event.data;
				if (!(frame instanceof VideoFrame)) { return; }
				if (event.data.session !== session || (controller.desiredSize ?? 0) <= 0) { frame.close(); return; }
				controller.enqueue(frame);
			};
			window.addEventListener('message', receive);
		},
		cancel() { window.removeEventListener('message', receive); },
	});
}

/** Feed Chromium compositor frames directly into WebCodecs. Only the compressed
 * Annex B access units cross the JS/native media process boundary. */
export class RendererShare {
	private stopped = false;
	private reader?: ReadableStreamDefaultReader<VideoFrame>;
	private encoder?: VideoEncoder;
	private keyRequired = true;
	private stopSource?: () => void;

	constructor(
		private readonly channel: ScreenChannel,
		private readonly failed: () => void,
	) { }

	public async start(getSource: RendererCapture, { session, width, height }: { session: string; width: number; height: number; }, fps: number): Promise<void> {
		const config: VideoEncoderConfig = {
			codec: fps > 60 ? 'avc1.420034' : 'avc1.42002a', width, height, framerate: fps,
			bitrate: Math.min(16_000_000, Math.max(250_000, Math.round(width * height * (30 + fps) / 20))),
			hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime', avc: { format: 'annexb' },
		};
		if (!(await VideoEncoder.isConfigSupported(config)).supported) {
			throw new Error('Hardware encoding unavailable. Select a native window or display.');
		}
		if (this.stopped) { return; }
		const mode = await getSource(session, fps);
		this.stopSource = () => { void getSource(session, 0).catch(() => { }); };
		if (this.stopped) { this.stopSource(); return; }
		if (!mode) { throw new Error('Workbench capture unavailable.'); }
		this.reader = (mode === 'texture' ? textureFrames(session) : workbenchFrames(width, height, fps)).getReader();
		const header = new TextEncoder().encode('\x02' + session);
		const encoder = this.encoder = new VideoEncoder({
			output: chunk => {
				if (this.stopped) { return; }
				if (this.keyRequired && chunk.type !== 'key') { return; }
				try {
					this.keyRequired = !this.channel.sendChunk(header, chunk);
				} catch { this.failed(); }
			},
			error: () => { if (!this.stopped) { this.failed(); } },
		});
		encoder.configure(config);
		void this.encode(this.reader, encoder, fps).catch(() => { if (!this.stopped) { this.failed(); } });
	}

	private async encode(reader: ReadableStreamDefaultReader<VideoFrame>, encoder: VideoEncoder, fps: number): Promise<void> {
		// Bound loss recovery to about 30 frames, including at 120 Hz.
		const keyInterval = Math.min(1000, 30_000 / fps);
		let lastKey = -Infinity;
		while (!this.stopped) {
			const { value: frame, done } = await reader.read();
			if (done) { if (!this.stopped) { this.failed(); } return; }
			try {
				if (this.stopped || encoder.encodeQueueSize >= 2) { continue; }
				const now = performance.now();
				const keyFrame = this.keyRequired || now - lastKey >= keyInterval;
				encoder.encode(frame, { keyFrame });
				if (keyFrame) { lastKey = now; }
			} finally { frame.close(); }
		}
	}

	public dispose(): void {
		if (this.stopped) { return; }
		this.stopped = true;
		this.stopSource?.();
		void this.reader?.cancel().catch(() => { });
		if (this.encoder?.state === 'configured') { this.encoder.close(); }
	}
}
