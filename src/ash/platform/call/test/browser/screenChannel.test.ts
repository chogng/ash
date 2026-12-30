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
	assert.throws(() => new ScreenChannel({ ticket: 'x', port: 12 }, () => {}, () => {}), /Invalid local/);
	assert.throws(() => new ScreenChannel({ ticket: 'a'.repeat(64), port: 65536 }, () => {}, () => {}), /Invalid local/);
});
