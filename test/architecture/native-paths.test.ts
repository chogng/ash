import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'mocha';
import { findDesktopRoot } from './testPaths.js';

const root = findDesktopRoot(import.meta.dirname);

test('native directory consumers compare resolved and requested roots through the path contract', () => {
	const violations: string[] = [];
	for (const crate of ['app-server', 'environment', 'file-access', 'file-system', 'sandboxing', 'grep', 'codebase']) {
		const directory = join(root, 'crates', crate, 'src');
		for (const file of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
			const name = file.replaceAll('\\', '/');
			if (!name.endsWith('.rs') || /(?:^|[/_])tests?(?:[/.]|$)/.test(name)) continue;
			const source = readFileSync(join(directory, file), 'utf8');
			// Ordinary Path operations remain appropriate for relative names and fixed protocol prefixes.
			if (/\.(?:starts_with|strip_prefix)\s*\(\s*&?[\w.()\s]+?\.(?:(?:canonical|requested)_path|worktree_root|dir_root)\s*\(\s*\)/.test(source)) {
				violations.push(crate + '/' + name);
			}
			if ((crate === 'environment' || crate === 'app-server') && /\bdunce::canonicalize\b/.test(source)) {
				violations.push(crate + '/' + name);
			}
		}
	}
	assert.deepEqual(violations, [], 'Use strip_canonical_prefix, strip_native_prefix and canonicalize_native at native directory boundaries');
});

test('automation and IDE path selection use the shared native canonicalizer', () => {
	for (const file of ['request_processors/app_tools.rs', 'request_processors/ide.rs']) {
		const source = readFileSync(join(root, 'crates/app-server/src/server', file), 'utf8');
		assert.doesNotMatch(source, /(?:\.|\bfs::)canonicalize\s*\(/, file);
	}
});
