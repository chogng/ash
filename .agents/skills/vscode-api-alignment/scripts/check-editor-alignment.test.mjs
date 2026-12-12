import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function createFixture(t) {
	const directory = mkdtempSync(join(tmpdir(), 'ash-editor-audit-'));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const repository = join(directory, 'ash');
	const scripts = join(repository, '.agents/skills/vscode-api-alignment/scripts');
	cpSync(import.meta.dirname, scripts, { recursive: true });
	return {
		local: join(repository, 'src/ash/editor'),
		upstream: join(directory, 'vscode/src/vs/editor'),
		run(script, ...args) {
			return spawnSync(process.execPath, [join(scripts, script), ...args], { cwd: repository, encoding: 'utf8' });
		},
	};
}

test('rejects conflicting or empty test selections before starting repository checks', t => {
	const { run } = createFixture(t);
	for (const args of [['--structure-only', '--test=all'], ['--test='], ['--test=unit', '--test=browser']]) {
		const result = run('check-editor-alignment.mjs', ...args);
		assert.equal(result.status, 2, result.stderr);
		assert.match(result.stderr, /--test/);
		assert.equal(result.stdout, '');
	}
});

test('the checker and standalone audits require a local and an upstream source root', t => {
	const { local, upstream, run } = createFixture(t);
	for (const root of [local, upstream]) {
		for (const script of ['check-editor-alignment.mjs', 'audit-editor-file-set.mjs', 'audit-editor-css-ownership.mjs']) {
			const result = run(script);
			assert.equal(result.status, 1, script);
			assert.ok(result.stderr.includes(root), result.stderr);
		}
		mkdirSync(root, { recursive: true });
	}
});

test('a scoped directory may exist on just one side of a valid checkout', t => {
	const { local, upstream, run } = createFixture(t);
	mkdirSync(join(local, 'browser'), { recursive: true });
	mkdirSync(upstream, { recursive: true });
	writeFileSync(join(local, 'browser/example.ts'), 'export class Example {}');

	const result = run('audit-editor-file-set.mjs', 'browser');
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /local-only\s+browser\/example\.ts/);
	assert.match(result.stdout, /upstream production files: 0/);
});

test('a typo in the requested directory cannot produce an empty successful comparison', t => {
	const { local, upstream, run } = createFixture(t);
	mkdirSync(local, { recursive: true });
	mkdirSync(upstream, { recursive: true });

	const result = run('audit-editor-file-set.mjs', 'browesr');
	assert.equal(result.status, 1);
	assert.match(result.stderr, /browesr/);
});
