import assert from 'node:assert/strict';
import { test } from 'mocha';
import { validateWordRequest, validateWordResult } from '../../common/wordApplication.js';
import { WordApplication } from '../../electron-main/wordApplication.js';

const id = '00d77be0-6121-492a-b18f-56e8e0330c29';

test('Word IPC only accepts bounded edits within the original paragraph and strips extra input', () => {
	const replace = { start: 0, end: 4, text: '新的内容' };
	const request = { action: 'edit', id, expected: 'test\nword', changes: [replace] };
	assert.deepEqual(validateWordRequest({ ...request, path: 'other.docx' }), request);
	assert.deepEqual(validateWordRequest({ action: 'connect', path: 'other.docx' }), { action: 'connect' });
	for (const changes of [[], [replace, replace], [{ ...replace, start: -1 }], [{ ...replace, end: 10 }],
	[{ ...replace, end: 6 }], [{ ...replace, text: '\u0007' }], [{ ...replace, text: 'a'.repeat(524289) }]]) {
		assert.throws(() => validateWordRequest({ ...request, changes }));
	}
	assert.throws(() => validateWordRequest({ action: 'open', path: 'other.docx' }));
	assert.throws(() => validateWordResult({ kind: 'document', name: 'test', id: null }));
	assert.throws(() => validateWordResult({ kind: 'text', content: null }));
});

test('a stale Word connection cannot read or modify whatever document is active', async () => {
	const app = new WordApplication();
	assert.deepEqual(await app.request({ action: 'read', id }), { kind: 'unavailable' });
	assert.deepEqual(await app.request({ action: 'edit', id, expected: '', changes: [{ start: 0, end: 0, text: 'text' }] }), { kind: 'unavailable' });
});
