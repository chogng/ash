import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { IWebWorkerClient } from '../../../../../base/common/worker/webWorker.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { darkColorTheme, lightColorTheme } from '../../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import type { IWebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerService.js';
import { CodeHighlightingService } from '../../browser/codeHighlightingService.js';

suite('CodeHighlightingService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reuses unchanged text across highlights and invalidates edited text and themes', async () => {
		const dark = { ...darkColorTheme, tokenColorMap: ['', '#123456'], getTokenStyleMetadata: () => ({ foreground: 1 }) };
		const light = { ...lightColorTheme, tokenColorMap: ['', '#654321'], getTokenStyleMetadata: () => ({ foreground: 1 }) };
		using themes = new TestThemeService(dark);
		const requests: object[] = [];
		const workers = testWorkers(async (_requestId, data) => {
			requests.push(data);
			return [[1, 1, 7, 'keyword']];
		});
		using service = new CodeHighlightingService(workers, themes);
		const signal = new AbortController().signal;
		const initial = await service.highlight('typescript', 'return n', signal);
		assert.equal(initial.tokens[0]?.presentation?.foreground, '#123456');
		assert.strictEqual(await service.highlight('TypeScript', 'return n', signal), initial);
		assert.equal(requests.length, 1);
		await assert.rejects(service.highlight('typescript', 'return n', AbortSignal.abort()), { name: 'AbortError' });
		await service.highlight('typescript', 'return m', signal);
		assert.equal(requests.length, 2);
		themes.setColorTheme(light);
		const recolored = await service.highlight('typescript', 'return n', signal);
		assert.equal(recolored.tokens[0]?.presentation?.foreground, '#654321');
		assert.deepEqual(requests, [
			{ language: 'typescript', text: 'return n' },
			{ language: 'typescript', text: 'return m' },
			{ language: 'typescript', text: 'return n' },
		]);
	});

	test('remembers missing grammars by language and still tokenizes other files', async () => {
		using themes = new TestThemeService(darkColorTheme);
		const requests: object[] = [];
		using service = new CodeHighlightingService(testWorkers(async (_id, data) => {
			requests.push(data);
			return requests.length === 1 ? 'unsupported' : [[1, 1, 7, 'keyword']];
		}), themes);
		const signal = new AbortController().signal;
		assert.deepEqual((await service.highlight('unknown', 'before', signal)).tokens, []);
		assert.deepEqual((await service.highlight('UNKNOWN', 'after', signal)).tokens, []);
		assert.equal((await service.highlight('typescript', 'return x', signal)).tokens.length, 1);
		assert.equal(requests.length, 2);
	});

	test('shares in-flight work but cancelling one consumer leaves the other active', async () => {
		using themes = new TestThemeService(darkColorTheme);
		const calls: AbortSignal[] = [];
		const workers = testWorkers(async (_id, _data, signal) => {
			calls.push(signal);
			await Promise.resolve();
			signal.throwIfAborted();
			return [[1, 1, 7, 'keyword']];
		});
		using service = new CodeHighlightingService(workers, themes);
		const first = new AbortController();
		const one = service.highlight('TypeScript', 'return x', first.signal);
		const two = service.highlight('typescript', 'return x', new AbortController().signal);
		first.abort();
		await assert.rejects(one, { name: 'AbortError' });
		assert.equal((await two).tokens.length, 1);
		assert.equal(calls.length, 1);
	});

	test('cancels a shared request when its last consumer leaves', async () => {
		using themes = new TestThemeService(darkColorTheme);
		let running: AbortSignal | undefined;
		const workers = testWorkers(async (_id, _data, signal) => {
			running = signal;
			return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
		});
		using service = new CodeHighlightingService(workers, themes);
		const first = new AbortController();
		const second = new AbortController();
		const one = service.highlight('typescript', 'return x', first.signal);
		const two = service.highlight('typescript', 'return x', second.signal);
		first.abort();
		await assert.rejects(one, { name: 'AbortError' });
		assert.equal(running?.aborted, false);
		second.abort();
		await assert.rejects(two, { name: 'AbortError' });
		assert.equal(running?.aborted, true);
	});

	test('reuses only complete lines and resends full text when the Worker lost the checkpoint', async () => {
		using themes = new TestThemeService(darkColorTheme);
		const prefix = '// ' + '😀'.repeat(2100) + '\r\n';
		const requests: object[] = [];
		const workers = testWorkers(async (requestId, data) => {
			requests.push(data);
			if (requestId === 3) return null;
			const tokens = [[2, 1, 7, 'keyword']];
			if (requestId !== 2) tokens.unshift([1, 1, 3, 'comment']);
			return { tokens, checkpoint: { requestId, offset: prefix.length, tokenCount: 1 } };
		});
		using service = new CodeHighlightingService(workers, themes);
		const highlight = (tail: string) => service.highlight('typescript', prefix + tail, new AbortController().signal);
		const original = await highlight('return a');
		const appended = await highlight('return abc');
		assert.equal(appended.tokens.length, 2);
		assert.strictEqual(appended.tokens[0], original.tokens[0]);
		assert.notStrictEqual(appended.tokens[1], original.tokens[1]);
		assert.deepEqual((await highlight('return xyz')).tokens, appended.tokens);
		assert.deepEqual(requests.slice(1), [
			{ language: 'typescript', text: 'return abc', base: 1 },
			{ language: 'typescript', text: 'return xyz', base: 2 },
			{ language: 'typescript', text: prefix + 'return xyz' },
		]);
	});

	test('rejects a checkpoint splitting a line or claiming more tokens than the reply', async () => {
		using themes = new TestThemeService(darkColorTheme);
		const workers = testWorkers(async requestId => ({
			tokens: [], checkpoint: { requestId, offset: requestId === 1 ? 1 : 2, tokenCount: 1 },
		}));
		using service = new CodeHighlightingService(workers, themes);
		const highlight = () => service.highlight('typescript', 'a\nb', new AbortController().signal);
		await assert.rejects(highlight(), /checkpoint/);
		await assert.rejects(highlight(), /token count/);
	});
});

function testWorkers(respond: IWebWorkerClient<object>['request']): IWebWorkerService {
	return {
		_serviceBrand: undefined,
		getWorkerUrl() { throw new Error('The test worker has no URL'); },
		createWorkerPort() { throw new Error('Unexpected binary port'); },
		createWorkerClient<T extends object>(): IWebWorkerClient<T> {
			return {
				...Disposable.None,
				proxy: Object.create(null),
				onDidFail: Event.None,
				setChannel() { throw new Error('Unexpected host channel'); },
				getChannel() { throw new Error('Unexpected worker channel'); },
				request: respond,
				send() { throw new Error('Unexpected notification'); },
				ensureAvailable() { },
				invalidate() { throw new Error('Unexpected invalidation'); },
			};
		},
	};
}
