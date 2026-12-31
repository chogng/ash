import type { IByteSource } from '../../../base/common/byteStream.js';

export interface EncodedTrack {
	readonly data: IByteSource;
	readonly sizes: readonly number[];
	readonly description: Uint8Array;
}

export interface AvcTrack extends EncodedTrack {
	readonly width: number;
	readonly height: number;
	readonly frameRate: number;
	/** One-based sample numbers in decoding order. */
	readonly sync: readonly number[];
}

export interface AacTrack extends EncodedTrack {
	readonly sampleRate: number;
	readonly packetLength: number;
	readonly bitrate: number;
}
