import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'mocha';
import { findDesktopRoot } from './testPaths.js';

test('Desktop and Browser Sessions both enable Docs backup restoration', () => {
	const root = findDesktopRoot(import.meta.dirname);
	for (const file of ['src/ash/sessions/electron-browser/sessions.main.ts', 'src/ash/sessions/browser/web.main.ts']) {
		assert.ok(readFileSync(resolve(root, file), 'utf8').includes("'sessions.docs.backup'"), file);
	}
});
