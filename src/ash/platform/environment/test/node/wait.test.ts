import assert from 'node:assert/strict';
import { access, unlink } from 'node:fs/promises';
import { suite, test } from 'mocha';
import { createWaitMarkerFile, createWaitMarkerFileSync, waitForMarkerDeletion } from '../../node/wait.js';

suite('Wait marker files', () => {
	test('createWaitMarkerFile creates an exclusive marker and waitForMarkerDeletion resolves on removal', async () => {
		const marker = await createWaitMarkerFile();
		try {
			await access(marker);
			const waiting = waitForMarkerDeletion(marker);
			await unlink(marker);
			await waiting;
			// Already-deleted markers resolve immediately without hanging.
			await waitForMarkerDeletion(marker);
		} finally {
			await unlink(marker).catch(() => undefined);
		}
	});

	test('createWaitMarkerFileSync creates a readable marker file', async () => {
		const marker = createWaitMarkerFileSync();
		assert.ok(marker);
		try {
			await access(marker);
		} finally {
			await unlink(marker).catch(() => undefined);
		}
	});
});
