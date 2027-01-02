import assert from 'node:assert/strict';
import { test } from 'mocha';
import { decodeBase64, decodeBase64Strict, encodeBase64, encodeHex, VSBuffer } from '../../common/buffer.js';

test('VSBuffer converts strings and concatenates buffers', () => {
	const first = VSBuffer.fromString('Ash ');
	const second = VSBuffer.fromString('文');
	const result = VSBuffer.concat([first, second]);

	assert.equal(result.byteLength, first.byteLength + second.byteLength);
	assert.equal(result.toString(), 'Ash 文');
});

test('wrap retains ordinary views and copies just the selected shared bytes', () => {
	const ordinary = new Uint8Array([0, 1, 2]).subarray(1, 2);
	assert.equal(VSBuffer.wrap(ordinary).buffer, ordinary);
	const shared = new Uint8Array(new SharedArrayBuffer(3));
	shared.set([0, 1, 2]);
	const wrapped = VSBuffer.wrap(shared.subarray(1, 2));
	shared[1] = 9;
	assert.deepEqual(wrapped.buffer, new Uint8Array([1]));
	assert.ok(wrapped.buffer.buffer instanceof ArrayBuffer);
});

test('decodeBase64 accepts standard and URL-safe unpadded input', () => {
	assert.deepEqual(decodeBase64('AP+A').buffer, new Uint8Array([0, 255, 128]));
	assert.deepEqual(decodeBase64('AP-A').buffer, new Uint8Array([0, 255, 128]));
});

test('strict base64 requires the standard alphabet, exact padding and zero unused bits', () => {
	for (const encoded of ['', 'Zg==', 'Zm8=', 'Zm9v', '+/8=']) {
		assert.equal(encodeBase64(decodeBase64Strict(encoded)), encoded);
	}
	for (const encoded of ['Z', 'Zg', 'Zg=', 'Zg===', 'Zh==', 'Zm9=', '-_8=', 'Zm 8=', 'Zg==abcd']) {
		assert.throws(() => decodeBase64Strict(encoded), SyntaxError, encoded);
	}
});

test('encodeBase64 respects the byte view, alphabet and padding', () => {
	const bytes = VSBuffer.wrap(new Uint8Array([0, 251, 255, 0]).subarray(1, 3));
	assert.equal(encodeBase64(bytes), '+/8=');
	assert.equal(encodeBase64(bytes, false), '+/8');
	assert.equal(encodeBase64(bytes, true, true), '-_8=');
	assert.equal(encodeBase64(bytes, false, true), '-_8');
});

test('standard base64 encodes only the selected bytes of large Node and typed array views', () => {
	const bytes = Buffer.alloc(65544, 0xff);
	bytes.fill(0xab, 3, 65540);
	const selected = bytes.subarray(3, 65540);
	const expected = selected.toString('base64');
	for (const view of [selected, new Uint8Array(selected.buffer, selected.byteOffset, selected.byteLength)]) {
		assert.equal(encodeBase64(VSBuffer.wrap(view)), expected);
	}
});

test('encodeHex emits two lowercase digits per byte', () => {
	assert.equal(encodeHex(VSBuffer.wrap(new Uint8Array([0, 15, 16, 255]))), '000f10ff');
});
