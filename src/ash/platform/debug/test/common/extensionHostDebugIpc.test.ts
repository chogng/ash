import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { validateDevelopmentEvent, validateDevelopmentLaunch, validateDevelopmentRequest } from '../../common/extensionHostDebugIpc.js';

suite('Extension development window boundaries', () => {
	const launch = { id: 'debug-1', root: '/work/项目', path: 'packages/my extension', target: 'agents' };

	test('only passes project coordinates to the isolated child', () => {
		for (const target of ['agents', 'ide', 'both']) {
			const request = { ...launch, target };
			assert.deepEqual(validateDevelopmentLaunch({ ...request, args: ['--other'], env: { ASH_HOME: '/work' } }), request);
		}
		const root = { ...launch, root: 'C:\\projects\\plugin', path: '.' };
		assert.deepEqual(validateDevelopmentLaunch(root), root);
	});

	test('rejects malformed window targets and paths outside a local folder', () => {
		for (const path of ['', '..', '../extension', '/extension', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'C:/plugin', 'file:///plugin', 'a\0b']) {
			assert.throws(() => validateDevelopmentLaunch({ ...launch, path }), TypeError);
		}
		for (const change of [{ id: '' }, { id: 'a/b' }, { root: 'relative' }, { root: '/a\0b' }, { target: 'other' }]) {
			assert.throws(() => validateDevelopmentLaunch({ ...launch, ...change }), TypeError);
		}
	});

	test('restricts debugging to bounded package locations and paused handles', () => {
		const request = { id: launch.id, command: 'setBreakpoints', path: 'src/extension.ts', lines: [9, 10] };
		assert.deepEqual(validateDevelopmentRequest({ ...request, extra: true }), request);
		for (const change of [{ command: 'Runtime.evaluate' }, { path: '../other.js' }, { lines: [0] }, { lines: Array(513).fill(2) }, { command: 'variables', reference: -1 }]) {
			assert.throws(() => validateDevelopmentRequest({ ...request, ...change }), TypeError);
		}
	});

	test('accepts bounded status messages for one session', () => {
		const output = { id: 'debug-1', kind: 'output', message: 'Loaded local/example' };
		assert.deepEqual(validateDevelopmentEvent({ ...output, extra: 1 }), output);
		for (const change of [{ kind: 'launch' }, { message: 'a'.repeat(4097) }, { id: null }]) {
			assert.throws(() => validateDevelopmentEvent({ ...output, ...change }), TypeError);
		}
	});
});
