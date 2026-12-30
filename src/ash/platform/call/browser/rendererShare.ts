import { localize } from '../../../nls.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { ScreenSource } from '../common/callService.js';
import type { ScreenChannel } from './screenChannel.js';

type TrackProcessor = new (init: { track: MediaStreamTrack; maxBufferSize: number }) => { readable: ReadableStream<VideoFrame> };
const Processor = (globalThis as typeof globalThis & { MediaStreamTrackProcessor?: TrackProcessor }).MediaStreamTrackProcessor;

export function rendererSource(width: number, height: number): ScreenSource | undefined {
	if (!Processor || typeof VideoEncoder === 'undefined' || !navigator.mediaDevices?.getUserMedia || width < 2 || height < 2) { return undefined; }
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
	private track?: MediaStreamTrack;
	private reader?: ReadableStreamDefaultReader<VideoFrame>;
	private encoder?: VideoEncoder;
	private keyRequired = true;
	private stopTextures?: () => void;

	constructor(
		private readonly channel: ScreenChannel,
		private readonly failed: () => void,
	) { }

	public async start(getSource: (session: string, fps: number) => Promise<string | null>, { session, width, height }: { session: string; width: number; height: number }, fps: number): Promise<void> {
		const config: VideoEncoderConfig = {
			codec: fps > 60 ? 'avc1.420034' : 'avc1.42002a', width, height, framerate: fps,
			bitrate: Math.min(16_000_000, Math.max(250_000, Math.round(width * height * (30 + fps) / 20))),
			hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime', avc: { format: 'annexb' },
		};
		if (!Processor || !(await VideoEncoder.isConfigSupported(config)).supported) {
			throw new Error('Hardware encoding unavailable. Select a native window or display.');
		}
		if (this.stopped) { return; }
		const id = await getSource(session, fps);
		if (id === null) {
			this.stopTextures = () => { void getSource(session, 0).catch(() => {}); };
			if (this.stopped) { this.stopTextures(); return; }
			this.reader = textureFrames(session).getReader();
		} else {
			if (this.stopped) { return; }
			// Electron scopes this single-use tab ID to the requesting WebContents.
			const video = { mandatory: {
				chromeMediaSource: 'tab', chromeMediaSourceId: id,
				maxWidth: width, maxHeight: height, minFrameRate: 1, maxFrameRate: fps,
			} };
			const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: video as MediaTrackConstraints });
			if (this.stopped) { stream.getTracks().forEach(track => track.stop()); return; }
			const track = this.track = stream.getVideoTracks()[0];
			track.addEventListener('ended', () => { if (!this.stopped) { this.failed(); } }, { once: true });
			this.reader = new Processor({ track, maxBufferSize: 1 }).readable.getReader();
		}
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
		this.stopTextures?.();
		this.track?.stop();
		void this.reader?.cancel().catch(() => {});
		if (this.encoder?.state === 'configured') { this.encoder.close(); }
	}
}
