import assert from 'node:assert/strict';

export function reference(before, ops) {
	let out = '',
		pos = 0;
	for (const { a, b, text } of ops) {
		assert.ok(pos <= a && a <= b && b <= before.length);
		out += before.slice(pos, a) + text;
		pos = b;
	}
	return out + before.slice(pos);
}
