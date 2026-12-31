import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import { readScreenPacket, ScreenChannel } from '../../browser/screenChannel.js';

test('binary screen packets preserve Annex B data without a string conversion or copy', () => {
	const packet = new Uint8Array([1, 2, 1, 0, 1, 2, 3, 4, 0, 6, 0, 6, ...new TextEncoder().encode('screenviewer'), 0, 0, 0, 1, 0x65, 0xff, 10]);
	const frame = readScreenPacket(packet.buffer);
	assert.equal(frame.trackId, 'screen');
	assert.equal(frame.participantId, 'viewer');
	const chunk = frame.chunks![0];
	assert.equal(chunk.rotation, 90);
	assert.equal(chunk.sequence, 0x01020304);
	assert.equal(chunk.key, true);
	assert.equal(chunk.data.buffer, packet.buffer);
	assert.deepEqual([...chunk.data], [0, 0, 0, 1, 0x65, 0xff, 10]);
	packet[1] = 0;
	assert.equal(readScreenPacket(packet.buffer).data?.buffer, packet.buffer);
	assert.throws(() => readScreenPacket(packet.buffer.slice(0, 24)));
	packet[1] = 9;
	assert.throws(() => readScreenPacket(packet.buffer));
});

test('invalid screen capabilities are rejected before opening a socket', () => {
	assert.throws(() => new ScreenChannel({ ticket: 'x', port: 12 }, () => { }, () => { }), /Invalid local/);
	assert.throws(() => new ScreenChannel({ ticket: 'a'.repeat(64), port: 65536 }, () => { }, () => { }), /Invalid local/);
});

test('renderer uploads preserve capture time through wrap and stop at socket backpressure', () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
	const packets: Uint8Array[] = [];
	class Socket {
		static readonly CONNECTING = 0;
		static readonly OPEN = 1;
		readyState = Socket.OPEN;
		bufferedAmount = 0;
		constructor() { socket = this; }
		send(packet: Uint8Array): void { packets.push(packet); }
		close(): void { this.readyState = 3; }
	}
	let socket!: Socket;
	try {
		Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
		const channel = new ScreenChannel({ port: 9999, ticket: 'b'.repeat(64) }, () => { }, () => { });
		const header = new TextEncoder().encode('\x0201234567-1234-1234-1234-123456789abc');
		const data = new Uint8Array([0, 0, 1, 0x65, 37]);
		const chunk = { timestamp: 2 ** 32 + 12345, byteLength: data.length, copyTo: (out: Uint8Array) => out.set(data) } as EncodedVideoChunk;
		assert.equal(channel.sendChunk(header, chunk), true);
		assert.deepEqual([...packets[0]], [...header, 0, 0, 0x30, 0x39, ...data]);
		socket.bufferedAmount = 1024 * 1024;
		assert.equal(channel.sendChunk(header, chunk), false);
		assert.equal(packets.length, 1);
		channel.dispose();
		assert.throws(() => channel.sendChunk(header, chunk), /closed/);
	} finally {
		if (original) { Object.defineProperty(globalThis, 'WebSocket', original); }
		else { Reflect.deleteProperty(globalThis, 'WebSocket'); }
	}
});
