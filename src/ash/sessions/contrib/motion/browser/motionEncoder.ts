import { localize } from '../../../../nls.js';
import { motionFps } from '../common/motion.js';
import type { MotionAudioTrack } from './motionAudio.js';

const bytes = (...values: number[]) => Uint8Array.of(...values);
const ascii = (text: string) => new TextEncoder().encode(text);
const u16 = (value: number) => bytes(value >>> 8, value);
const u32 = (value: number) => bytes(value >>> 24, value >>> 16, value >>> 8, value);
const little16 = (value: number) => bytes(value, value >>> 8);
const zeros = (count: number) => new Uint8Array(count);

function checkSize(size: number): void {
	if (size > 256 * 1024 * 1024) throw new Error(localize('sessions.motion.tooLarge', 'The export exceeds 256 MB. Export a shorter scene.'));
}

function join(parts: readonly Uint8Array[]): Uint8Array {
	const size = parts.reduce((n, part) => n + part.byteLength, 0);
	checkSize(size);
	const result = new Uint8Array(size);
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.byteLength;
	}
	return result;
}

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
	return join([u32(parts.reduce((n, part) => n + part.byteLength, 8)), ascii(type), ...parts]);
}

function fullBox(type: string, flags: number, ...parts: Uint8Array[]): Uint8Array {
	return box(type, u32(flags), ...parts);
}

interface VideoSample {
	readonly data: Uint8Array;
	readonly key: boolean;
	readonly timestamp: number;
}

/** AAC-LC sample descriptions use MPEG-4 descriptors inside the MP4 sample entry. */
function audioTrack(audio: MotionAudioTrack, offset: number, duration: Uint8Array, matrix: Uint8Array, dinf: Uint8Array): Uint8Array {
	const { description, bitrate, sampleRate, samples, packetLength, priming } = audio;
	const descriptor = (tag: number, ...parts: Uint8Array[]) => {
		const data = join(parts);
		return join([bytes(tag, 0x80, 0x80, 0x80 | (data.length >> 7), data.length & 0x7f), data]);
	};
	const esds = fullBox('esds', 0, descriptor(3, u16(2), bytes(0),
		descriptor(4, bytes(0x40, 0x15), zeros(3), u32(bitrate), u32(bitrate), descriptor(5, description)), descriptor(6, bytes(2))));
	const entry = box('mp4a', zeros(6), u16(1), zeros(8), u16(2), u16(16), zeros(4), u32(sampleRate * 65536), esds);
	const one = u32(1), count = u32(samples.length);
	const tkhd = fullBox('tkhd', 7, zeros(8), u32(2), zeros(4), duration, zeros(12), u16(256), zeros(2), matrix, zeros(8));
	const edts = box('edts', fullBox('elst', 0, one, duration, u32(priming), u16(1), u16(0)));
	const mdhd = fullBox('mdhd', 0, zeros(8), u32(sampleRate), u32(samples.length * packetLength), u16(21956), u16(0));
	const hdlr = fullBox('hdlr', 0, zeros(4), ascii('soun'), zeros(12), ascii('SoundHandler'), bytes(0));
	const stbl = box('stbl',
		fullBox('stsd', 0, one, entry),
		fullBox('stts', 0, one, count, u32(packetLength)),
		fullBox('stsc', 0, one, one, count, one),
		fullBox('stsz', 0, zeros(4), count, join(samples.map(sample => u32(sample.length)))),
		fullBox('stco', 0, one, u32(offset)),
		// AAC-LC needs one preceding packet for random access. Explicit roll groups also
		// keep AVFoundation from subtracting its default priming on top of the edit list.
		fullBox('sgpd', 1 << 24, ascii('roll'), u32(2), one, u16(-1)),
		fullBox('sbgp', 0, ascii('roll'), one, count, one));
	const minf = box('minf', fullBox('smhd', 0, zeros(4)), dinf, stbl);
	return box('trak', tkhd, edts, box('mdia', mdhd, hdlr, minf));
}

/** One constant-rate H.264 track and optional stereo AAC, each stored as a single chunk. */
function mp4(samples: readonly VideoSample[], config: Uint8Array, width: number, height: number, audio?: MotionAudioTrack): Uint8Array {
	const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isomiso2avc1mp41'));
	const zero = u32(0), one = u32(1);
	const matrix = join([u32(65536), zeros(12), u32(65536), zeros(12), u32(1 << 30)]);
	const count = u32(samples.length), timescale = u32(motionFps * 1000), duration = u32(samples.length * 1000);
	const mvhd = fullBox('mvhd', 0, zeros(8), timescale, duration, u32(65536), u16(256), zeros(10), matrix, zeros(24), u32(audio ? 3 : 2));
	const tkhd = fullBox('tkhd', 7, zeros(8), one, zero, duration, zeros(16), matrix, u32(width * 65536), u32(height * 65536));
	const mdhd = fullBox('mdhd', 0, zeros(8), timescale, duration, u16(21956), u16(0));
	const hdlr = fullBox('hdlr', 0, zero, ascii('vide'), zeros(12), ascii('VideoHandler'), bytes(0));
	const dinf = box('dinf', fullBox('dref', 0, one, fullBox('url ', 1)));
	const avc = box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(72 << 16), u32(72 << 16),
		zero, u16(1), zeros(32), u16(24), u16(65535), box('avcC', config));
	const keys = samples.flatMap((sample, index) => sample.key ? [u32(index + 1)] : []);
	const stbl = box('stbl',
		fullBox('stsd', 0, one, avc),
		fullBox('stts', 0, one, count, u32(1000)),
		fullBox('stss', 0, u32(keys.length), join(keys)),
		fullBox('stsc', 0, one, one, count, one),
		fullBox('stsz', 0, zero, count, join(samples.map(sample => u32(sample.data.length)))),
		fullBox('stco', 0, one, u32(ftyp.length + 8)));
	const minf = box('minf', fullBox('vmhd', 1, zeros(8)), dinf, stbl);
	const videoLength = samples.reduce((n, sample) => n + sample.data.length, 0);
	const sound = audio?.samples ?? [];
	const video = box('trak', tkhd, box('mdia', mdhd, hdlr, minf));
	const moov = box('moov', mvhd, video, ...(audio ? [audioTrack(audio, ftyp.length + 8 + videoLength, duration, matrix, dinf)] : []));
	const dataLength = videoLength + sound.reduce((n, sample) => n + sample.length, 0);
	return join([ftyp, u32(8 + dataLength), ascii('mdat'), ...samples.map(sample => sample.data), ...sound, moov]);
}

export async function createMotionEncoder(canvas: HTMLCanvasElement) {
	const { width, height } = canvas;
	const config: VideoEncoderConfig = {
		codec: width * height <= 1280 * 720 ? 'avc1.42001f' : 'avc1.420028', avc: { format: 'avc' }, width, height,
		bitrate: 4000000, framerate: motionFps, latencyMode: 'realtime', hardwareAcceleration: 'prefer-software',
	};
	if (typeof VideoEncoder !== 'undefined' && !(await VideoEncoder.isConfigSupported(config)).supported) config.hardwareAcceleration = 'no-preference';
	if (typeof VideoEncoder === 'undefined' || !(await VideoEncoder.isConfigSupported(config)).supported) {
		throw new Error(localize('sessions.motion.noEncoder', 'H.264 encoding is unavailable. Choose animated GIF instead.'));
	}
	const samples: VideoSample[] = [];
	let description: Uint8Array | undefined;
	let error: Error | undefined;
	let size = 0;
	const encoder = new VideoEncoder({
		output: (chunk, metadata) => {
			if (error) return;
			const buffer = metadata?.decoderConfig?.description;
			if (buffer) {
				description = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).slice() : new Uint8Array(buffer).slice();
			}
			const data = new Uint8Array(chunk.byteLength);
			chunk.copyTo(data);
			size += data.byteLength;
			samples.push({ data, timestamp: chunk.timestamp, key: chunk.type === 'key' });
		},
		error: reason => { error = reason; },
	});
	encoder.configure(config);
	return {
		async add(index: number) {
			if (error) throw error;
			checkSize(size);
			const frame = new VideoFrame(canvas, {
				timestamp: Math.round(index * 1e6 / motionFps), duration: Math.round(1e6 / motionFps),
			});
			try {
				encoder.encode(frame, { keyFrame: index % (motionFps * 2) === 0 });
			} finally {
				frame.close();
			}
			if (encoder.encodeQueueSize > 12) await encoder.flush();
		},
		async finish(count: number, audio?: MotionAudioTrack) {
			if (error) throw error;
			await encoder.flush();
			if (error) throw error;
			if (!description || samples.length !== count || samples.some((sample, index) => sample.timestamp !== Math.round(index * 1e6 / motionFps))) {
				throw new Error(localize('sessions.motion.incomplete', 'The encoder did not return all frames in order.'));
			}
			return mp4(samples, description, width, height, audio);
		},
		dispose() { if (encoder.state !== 'closed') encoder.close(); },
	};
}

export const gifFps = 12;

/** GIF89a uses a global color table. Keep the artwork colors before filling the remaining slots with a color cube. */
export class MotionGif {
	private readonly parts: Uint8Array[];
	private readonly lookup = new Map<number, number>();
	private size = 0;

	constructor(private readonly context: CanvasRenderingContext2D, colors: readonly string[]) {
		const { width, height } = context.canvas;
		const table = new Uint8Array(768);
		for (const color of colors) {
			const rgb = parseInt(color.slice(1, 7), 16);
			if (!this.lookup.has(rgb)) {
				table.set(bytes(rgb >> 16, rgb >> 8, rgb), 3 * this.lookup.size);
				this.lookup.set(rgb, this.lookup.size);
				if (this.lookup.size === 40) break;
			}
		}
		for (let i = 0; i < 216; i++) table.set(bytes(Math.floor(i / 36) * 51, Math.floor(i / 6) % 6 * 51, i % 6 * 51), (i + this.lookup.size) * 3);
		this.parts = [ascii('GIF89a'), little16(width), little16(height), bytes(247, 0, 0), table, bytes(33, 255, 11), ascii('NETSCAPE2.0'), bytes(3, 1, 0, 0, 0)];
	}

	add(index: number): void {
		const { width, height } = this.context.canvas;
		const pixels = this.context.getImageData(0, 0, width, height).data;
		const dictionary = new Map<number, number>();
		const data: number[] = [];
		let length = 9, next = 258, bits = 0, occupied = 0, prefix = -1;
		const emit = (code: number) => {
			bits |= code << occupied;
			occupied += length;
			while (occupied >= 8) {
				data.push(bits & 255);
				occupied -= 8;
				bits >>>= 8;
			}
		};
		emit(256);
		for (let i = 0; i < pixels.length; i += 4) {
			const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
			const value = this.lookup.get(r << 16 | g << 8 | b) ?? (this.lookup.size + Math.round(r / 51) * 36 + Math.round(g / 51) * 6 + Math.round(b / 51));
			if (prefix < 0) { prefix = value; continue; }
			const key = prefix * 256 + value;
			const found = dictionary.get(key);
			if (found !== undefined) { prefix = found; continue; }
			emit(prefix);
			if (next === 1 << length && length < 12) length++;
			if (next < 4095) dictionary.set(key, next++);
			else { emit(256); dictionary.clear(); next = 258; length = 9; }
			prefix = value;
		}
		emit(prefix);
		if (next === 1 << length && length < 12) length++;
		emit(257);
		if (occupied) data.push(bits & 255);
		const blocks = new Uint8Array(data.length + Math.ceil(data.length / 255) + 1);
		for (let i = 0, offset = 0; i < data.length; i += 255) {
			const block = data.slice(i, i + 255);
			blocks[offset++] = block.length;
			blocks.set(block, offset);
			offset += block.length;
		}
		const delay = Math.round((index + 1) * 100 / gifFps) - Math.round(index * 100 / gifFps);
		this.parts.push(bytes(33, 249, 4, 4), little16(delay), bytes(0, 0, 44, 0, 0, 0, 0), little16(width), little16(height), bytes(0, 8), blocks);
		this.size += blocks.length;
		checkSize(this.size);
	}

	finish(): Uint8Array { return join([...this.parts, bytes(59)]); }
}
