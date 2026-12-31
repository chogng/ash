import type { ScreenFrame } from '../common/callService.js';
import type { CallScreenChannel } from '../../../../../.build/protocol/typescript/index.js';

const text = new TextDecoder('utf-8', { fatal: true });
const credit = new Uint8Array([1]);

// Matches the network-order header in ash-livekit-host/screen_channel.rs.
// The compressed data remains a view over the incoming WebSocket ArrayBuffer.
export function readScreenPacket(buffer: ArrayBuffer): ScreenFrame {
	const header = new DataView(buffer);
	if (buffer.byteLength < 12 || header.getUint8(0) !== 1 || header.getUint8(3) !== 0) {
		throw new Error('Invalid screen packet header.');
	}
	const format = header.getUint8(1);
	const rotation = header.getUint8(2) * 90;
	const sequence = header.getUint32(4);
	const trackLength = header.getUint16(8);
	const ownerLength = header.getUint16(10);
	const offset = 12 + trackLength + ownerLength;
	if (format > 2 || rotation > 270 || !trackLength || trackLength > 1024 || !ownerLength || ownerLength > 1024 ||
		offset >= buffer.byteLength || buffer.byteLength - offset > 2 * 1024 * 1024) {
		throw new Error('Invalid screen packet.');
	}
	const trackId = text.decode(new Uint8Array(buffer, 12, trackLength));
	const participantId = text.decode(new Uint8Array(buffer, 12 + trackLength, ownerLength));
	const data = new Uint8Array(buffer, offset);
	return format === 0 ? { trackId, participantId, data }
		: { trackId, participantId, chunks: [{ data, sequence, key: format === 2, rotation }] };
}

/** Only an authorized local call receives the room's capability. Never accept a URL from RPC. */
export class ScreenChannel {
	private readonly socket: WebSocket;
	constructor(private readonly endpoint: CallScreenChannel, frame: (frame: ScreenFrame) => void, closed: () => void) {
		if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535 || !/^[0-9a-f]{64}$/.test(endpoint.ticket)) {
			throw new Error('Invalid local screen channel.');
		}
		const socket = this.socket = new WebSocket('ws://127.0.0.1:' + endpoint.port + '/screen', 'ash-screen.' + endpoint.ticket);
		socket.binaryType = 'arraybuffer';
		socket.onclose = closed;
		socket.onmessage = event => {
			try {
				frame(readScreenPacket(event.data));
				socket.send(credit);
			} catch { socket.close(); }
		};
	}

	/** Bound outstanding uploads. A rejected chunk requires a new key frame. */
	public sendChunk(header: Uint8Array, chunk: EncodedVideoChunk): boolean {
		if (this.socket.readyState === WebSocket.CONNECTING) { return false; }
		if (this.socket.readyState !== WebSocket.OPEN) { throw new Error('Screen channel closed.'); }
		if (this.socket.bufferedAmount > 512 * 1024 || chunk.byteLength > 2 * 1024 * 1024) { return false; }
		// Preserve Chromium's media clock even when several frames arrive together.
		const packet = new Uint8Array(header.byteLength + 4 + chunk.byteLength);
		packet.set(header);
		new DataView(packet.buffer).setUint32(header.byteLength, chunk.timestamp);
		chunk.copyTo(packet.subarray(header.byteLength + 4));
		this.socket.send(packet);
		return true;
	}

	public matches(endpoint: CallScreenChannel): boolean {
		return this.endpoint.port === endpoint.port && this.endpoint.ticket === endpoint.ticket;
	}

	public dispose(): void {
		this.socket.onmessage = null;
		this.socket.onclose = null;
		this.socket.close();
	}
}
