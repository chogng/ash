import { consumeStream, newWriteableStream, type ReadableStream, type ReadableStreamEvents } from './stream.js';

let textEncoder: InstanceType<typeof TextEncoder> | undefined;
let textDecoder: InstanceType<typeof TextDecoder> | undefined;

export class VSBuffer {
	public static alloc(byteLength: number): VSBuffer {
		return new VSBuffer(new Uint8Array(byteLength));
	}

	/** Keep ordinary byte views intact and snapshot shared memory for ArrayBuffer consumers. */
	public static wrap(actual: Uint8Array): VSBuffer {
		return new VSBuffer(actual.buffer instanceof ArrayBuffer ? actual as Uint8Array<ArrayBuffer> : new Uint8Array(actual));
	}

	public static fromString(source: string): VSBuffer {
		textEncoder ??= new TextEncoder();
		return new VSBuffer(textEncoder.encode(source));
	}

	public static concat(buffers: readonly VSBuffer[], totalLength?: number): VSBuffer {
		if (totalLength === undefined) {
			totalLength = buffers.reduce((length, buffer) => length + buffer.byteLength, 0);
		}

		const result = VSBuffer.alloc(totalLength);
		let offset = 0;
		for (const buffer of buffers) {
			result.set(buffer, offset);
			offset += buffer.byteLength;
		}
		return result;
	}

	public readonly byteLength: number;

	private constructor(public readonly buffer: Uint8Array<ArrayBuffer>) {
		this.byteLength = buffer.byteLength;
	}

	public toString(): string {
		textDecoder ??= new TextDecoder(undefined, { ignoreBOM: true });
		return textDecoder.decode(this.buffer);
	}

	public slice(start?: number, end?: number): VSBuffer {
		return new VSBuffer(this.buffer.subarray(start, end));
	}

	public set(array: VSBuffer | Uint8Array<ArrayBuffer>, offset?: number): void {
		this.buffer.set(array instanceof VSBuffer ? array.buffer : array, offset);
	}
}

/** Decodes base64 to a buffer. URL-encoded and unpadded base64 is allowed. */
export function decodeBase64(encoded: string): VSBuffer {
	let building = 0;
	let remainder = 0;
	let bufferIndex = 0;
	const buffer = new Uint8Array(Math.floor(encoded.length / 4 * 3));

	const append = (value: number): void => {
		switch (remainder) {
			case 3:
				buffer[bufferIndex++] = building | value;
				remainder = 0;
				break;
			case 2:
				buffer[bufferIndex++] = building | (value >>> 2);
				building = value << 6;
				remainder = 3;
				break;
			case 1:
				buffer[bufferIndex++] = building | (value >>> 4);
				building = value << 4;
				remainder = 2;
				break;
			default:
				building = value << 2;
				remainder = 1;
		}
	};

	for (let index = 0; index < encoded.length; index += 1) {
		const code = encoded.charCodeAt(index);
		if (code >= 65 && code <= 90) {
			append(code - 65);
		} else if (code >= 97 && code <= 122) {
			append(code - 97 + 26);
		} else if (code >= 48 && code <= 57) {
			append(code - 48 + 52);
		} else if (code === 43 || code === 45) {
			append(62);
		} else if (code === 47 || code === 95) {
			append(63);
		} else if (code === 61) {
			break;
		} else {
			throw new SyntaxError(`Unexpected base64 character ${encoded[index]}`);
		}
	}

	const unpaddedLength = bufferIndex;
	while (remainder > 0) {
		append(0);
	}
	return VSBuffer.wrap(buffer).slice(0, unpaddedLength);
}

/**
 * Requires standard padded base64 with zero unused bits. Protocols that accept
 * URL-safe or unpadded input should use decodeBase64 instead.
 */
export function decodeBase64Strict(encoded: string): VSBuffer {
	const result = decodeBase64(encoded);
	if (encodeBase64(result) !== encoded) throw new SyntaxError('Noncanonical base64');
	return result;
}

const hexChars = '0123456789abcdef';

export interface VSBufferReadableStream extends ReadableStream<VSBuffer> { }

export function streamToBuffer(stream: ReadableStreamEvents<VSBuffer>): Promise<VSBuffer> {
	return consumeStream(stream, chunks => VSBuffer.concat(chunks));
}

export function bufferToStream(buffer: VSBuffer): VSBufferReadableStream {
	const stream = newWriteableStream<VSBuffer>(chunks => VSBuffer.concat(chunks));
	stream.end(buffer);
	return stream;
}

// Node 24 lacks Uint8Array.toBase64. Wrap the selected bytes without copying them.
const nodeBuffer = (globalThis as {
	Buffer?: {
		from(bytes: ArrayBuffer, offset: number, length: number): { toString(encoding: 'base64'): string; };
	};
}).Buffer;

export function encodeBase64({ buffer }: VSBuffer, padded = true, urlSafe = false): string {
	const native = buffer as Uint8Array & { toBase64?(options?: { alphabet: 'base64' | 'base64url'; omitPadding: boolean; }): string; };
	if (typeof native.toBase64 === 'function') {
		return padded && !urlSafe ? native.toBase64() : native.toBase64({ alphabet: urlSafe ? 'base64url' : 'base64', omitPadding: !padded });
	}
	if (padded && !urlSafe && nodeBuffer) {
		return nodeBuffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength).toString('base64');
	}
	const alphabet = urlSafe ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	const parts: string[] = [];
	let chunk = '';
	for (let offset = 0; offset < buffer.byteLength; offset += 3) {
		const remaining = buffer.byteLength - offset;
		const value = (buffer[offset]! << 16) | ((buffer[offset + 1] ?? 0) << 8) | (buffer[offset + 2] ?? 0);
		chunk += alphabet[(value >>> 18) & 63]! + alphabet[(value >>> 12) & 63]!;
		if (remaining > 1) { chunk += alphabet[(value >>> 6) & 63]!; } else if (padded) { chunk += '='; }
		if (remaining > 2) { chunk += alphabet[value & 63]!; } else if (padded) { chunk += '='; }
		if (chunk.length >= 8192) { parts.push(chunk); chunk = ''; }
	}
	parts.push(chunk);
	return parts.join('');
}

export function encodeHex({ buffer }: VSBuffer): string {
	let result = '';
	for (let index = 0; index < buffer.length; index += 1) {
		const byte = buffer[index]!;
		result += hexChars[byte >>> 4];
		result += hexChars[byte & 0x0f];
	}
	return result;
}
