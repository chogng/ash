import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import { generateUuid, isUUID, prefixedUuid } from '../../common/uuid.js';

test('generateUuid returns distinct lowercase version 4 UUIDs', () => {
	const first = generateUuid();
	assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	assert.ok(isUUID(first));
	assert.notEqual(first, generateUuid());
});

test('isUUID checks hexadecimal groups regardless of case, version or variant', () => {
	assert.ok(isUUID('00000000-0000-0000-0000-000000000000'));
	assert.ok(isUUID('9B2C2FD4-9C5A-FE2F-1F10-16C2B97712DD'));
	assert.ok(!isUUID('9b2c2fd49c5a4e2faf1016c2b97712dd'));
	assert.ok(!isUUID('9b2c2fd4-9c5a-4e2f-af10-16c2b97712dg'));
});

test('prefixedUuid places the namespace before a valid UUID', () => {
	const id = prefixedUuid('abc');
	assert.equal(id.slice(0, 4), 'abc-');
	assert.ok(isUUID(id.slice(4)));
});
