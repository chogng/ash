import { decodeBase64Strict, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { byteChunkSize, byteSource, type IByteSource } from '../../../base/common/byteStream.js';
import { isRecord } from '../../../base/common/types.js';
import type { JsonValue } from '../../extensions/common/extensionHostApi.js';
import type { AacTrack, AvcTrack, EncodedTrack } from '../common/mp4.js';

export type LayoutProvider = (payload: JsonValue) => Promise<unknown>;
function metadata(track: EncodedTrack) {
	let size = 0;
	for (const packet of track.sizes) {
		if (!Number.isInteger(packet) || packet < 1 || packet > 0xffffffff) throw new Error('Invalid MP4 sample size');
		size += packet;
	}
	if (!Number.isSafeInteger(size) || size !== track.data.size) throw new Error('Invalid encoded track size');
	return { count: track.sizes.length, byteLength: track.data.size, description: encodeBase64(VSBuffer.wrap(track.description)) };
}

function table(values: readonly number[]): IByteSource {
	return {
		size: values.length * 4,
		async *stream() {
			for (let offset = 0; offset < values.length; offset += byteChunkSize / 4) {
				const bytes = new Uint8Array(Math.min(byteChunkSize, (values.length - offset) * 4));
				const view = new DataView(bytes.buffer);
				for (let i = 0; i < bytes.length; i += 4) view.setUint32(i, values[offset + i / 4]);
				yield bytes;
			}
		},
	};
}

function segment(value: unknown): Uint8Array {
	if (typeof value !== 'string' || !value.length) throw new Error('Invalid MP4 segment');
	return decodeBase64Strict(value).buffer;
}

/** Only codec descriptions and aggregate counts cross the process boundary. */
export async function assembleMp4(provider: LayoutProvider, video: AvcTrack, audio: AacTrack | undefined, signal: AbortSignal): Promise<IByteSource> {
	signal.throwIfAborted();
	if (video.sync[0] !== 1 || video.sync.some((n, i) => !Number.isInteger(n) || n > video.sizes.length || i > 0 && n <= video.sync[i - 1])) {
		throw new Error('Invalid MP4 sync frames');
	}
	const response = await provider({
		width: video.width, height: video.height, frameRate: video.frameRate,
		video: metadata(video), syncCount: video.sync.length,
		audio: audio ? { track: metadata(audio), sampleRate: audio.sampleRate, packetLength: audio.packetLength, bitrate: audio.bitrate } : null,
	});
	signal.throwIfAborted();
	const tables = [video.sync, video.sizes, ...(audio ? [audio.sizes] : [])];
	if (!isRecord(response) || !Array.isArray(response.movie) || response.movie.length !== tables.length + 1) throw new Error('Invalid MP4 layout');
	const prefix = segment(response.prefix);
	const movie = response.movie.map(segment);
	const payloadSize = video.data.size + (audio?.data.size ?? 0);
	const long = payloadSize + 8 > 0xffffffff;
	const header = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
	if (movie[0].length < 8) throw new Error('Incomplete MP4 movie header');
	const moov = new DataView(movie[0].buffer, movie[0].byteOffset, movie[0].byteLength);
	const movieSize = movie.reduce((n, bytes) => n + bytes.length, 0) + tables.reduce((n, entries) => n + 4 * entries.length, 0);
	const tag = (bytes: Uint8Array, offset: number) => String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
	const ftypSize = header.getUint32(0);
	if (ftypSize < 8 || prefix.length !== ftypSize + (long ? 16 : 8)
		|| tag(prefix, 0) !== 'ftyp' || tag(prefix, ftypSize) !== 'mdat'
		|| header.getUint32(ftypSize) !== (long ? 1 : payloadSize + 8)
		|| long && header.getBigUint64(ftypSize + 8) !== BigInt(payloadSize + 16)
		|| moov.getUint32(0) !== movieSize || tag(movie[0], 0) !== 'moov') {
		throw new Error('Invalid MP4 box header');
	}
	const parts = [byteSource(prefix), video.data];
	if (audio) parts.push(audio.data);
	parts.push(byteSource(movie[0]));
	for (const [i, values] of tables.entries()) parts.push(table(values), byteSource(movie[i + 1]));
	return {
		size: prefix.length + payloadSize + movieSize,
		async *stream() {
			for (const part of parts) {
				for await (const bytes of part.stream()) {
					signal.throwIfAborted();
					yield bytes;
				}
			}
		},
	};
}
