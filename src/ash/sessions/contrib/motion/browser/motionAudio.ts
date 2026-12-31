import { timeout } from '../../../../base/common/async.js';
import { localize } from '../../../../nls.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { motionFps, motionVideos, type MotionShot } from '../common/motion.js';

const sampleRate = 48000;
const packetLength = 1024;
const bitrate = 128000;

export interface MotionAudioTrack {
	readonly samples: readonly Uint8Array[];
	readonly description: Uint8Array;
	readonly sampleRate: number;
	readonly packetLength: number;
	readonly bitrate: number;
	readonly priming: number;
}

/** Render only imported video sound. A bounded mix window keeps long silent stretches inexpensive. */
export async function encodeMotionAudio(copy: CanvasWorkingCopy, shots: readonly MotionShot[], frames: number, signal: AbortSignal, report: (progress: number) => void): Promise<MotionAudioTrack> {
	const config: AudioEncoderConfig = { codec: 'mp4a.40.2', sampleRate, numberOfChannels: 2, bitrate };
	if (typeof AudioEncoder === 'undefined' || !(await AudioEncoder.isConfigSupported(config)).supported) {
		throw new Error(localize('sessions.motion.noAudioEncoder', 'AAC encoding is unavailable. Export the MP4 without audio.'));
	}
	const clips = shots.flatMap(shot => {
		const { duration, sourceStart = 0, sourceDuration = duration } = shot.frame.scene;
		const start = (shot.start - shots[0].start) / 1000;
		return motionVideos(shot.frame, copy.model.value.assets).map(({ source }) => ({
			source, start, end: start + duration / 1000, offset: sourceStart / 1000, rate: sourceDuration / duration,
		}));
	});
	const samples: Uint8Array[] = [];
	let description: Uint8Array | undefined;
	let error: Error | undefined;
	const encoder = new AudioEncoder({
		output: (chunk, metadata) => {
			const buffer = metadata?.decoderConfig?.description;
			if (buffer) description = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).slice() : new Uint8Array(buffer).slice();
			const data = new Uint8Array(chunk.byteLength);
			chunk.copyTo(data);
			samples.push(data);
		},
		error: reason => { error = reason; },
	});
	const total = frames * sampleRate / motionFps;
	const packets = Math.ceil(total / packetLength);
	const windowSize = packetLength * 192;
	const cache = new Map<string, AudioBuffer | null>();
	let hasSound = false;
	try {
		encoder.configure(config);
		for (let base = 0; base < total; base += windowSize) {
			signal.throwIfAborted();
			const length = Math.min(windowSize, total - base);
			const from = base / sampleRate, to = (base + length) / sampleRate;
			const active = clips.filter(clip => clip.end > from && clip.start < to);
			for (const id of cache.keys()) if (!active.some(clip => clip.source.sha256 === id)) cache.delete(id);
			const context = new OfflineAudioContext(2, length, sampleRate);
			for (const clip of active) {
				const { source } = clip;
				if (!cache.has(source.sha256)) {
					// decodeAudioData takes ownership. Never detach the working copy's media.
					const bytes = (await copy.loadVideo(source)).slice();
					try {
						cache.set(source.sha256, await context.decodeAudioData(bytes.buffer));
					} catch (reason) {
						if (!(reason instanceof DOMException && reason.name === 'EncodingError')) throw reason;
						cache.set(source.sha256, null); // A video can have no audio stream.
					}
					signal.throwIfAborted();
				}
				const buffer = cache.get(source.sha256);
				const start = Math.max(clip.start, from);
				const offset = clip.offset + (start - clip.start) * clip.rate;
				if (!buffer || offset >= buffer.duration) continue;
				hasSound = true;
				const node = context.createBufferSource();
				node.buffer = buffer;
				node.playbackRate.value = clip.rate;
				node.connect(context.destination);
				node.start(start - from, offset);
				node.stop(Math.min(clip.end, to) - from);
			}
			const mix = await context.startRendering();
			for (let offset = 0; offset < length; offset += packetLength) {
				signal.throwIfAborted();
				if (error) throw error;
				const data = new Float32Array(packetLength * 2);
				mix.copyFromChannel(data.subarray(0, packetLength), 0, offset);
				mix.copyFromChannel(data.subarray(packetLength), 1, offset);
				const frame = new AudioData({
					format: 'f32-planar', sampleRate, numberOfChannels: 2, numberOfFrames: packetLength,
					data, timestamp: Math.round((base + offset) * 1e6 / sampleRate),
				});
				try {
					encoder.encode(frame);
				} finally {
					frame.close();
				}
				while (encoder.encodeQueueSize > 24 && !error) {
					signal.throwIfAborted();
					await timeout(1);
				}
			}
			report((base + length) / total);
		}
		if (!hasSound) throw new Error(localize('sessions.motion.noVideoSound', 'No readable audio was found in these videos. Export the MP4 without audio.'));
		if (error) throw error;
		await encoder.flush();
		signal.throwIfAborted();
		if (error) throw error;
		if (!description || samples.length < packets) throw new Error(localize('sessions.motion.incomplete', 'The encoder did not return all frames in order.'));
		// AudioToolbox emits three extra AAC-LC packets, including 2112 leading samples.
		// Encoders that already trim their delay emit no extra packets.
		const priming = samples.length - packets === 3 ? 2112 : (samples.length - packets) * packetLength;
		return { samples, description, sampleRate, packetLength, bitrate, priming };
	} finally {
		if (encoder.state !== 'closed') encoder.close();
	}
}
