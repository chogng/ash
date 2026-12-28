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
		const workers: IWebWorkerService = {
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
					async request(_requestId, data) {
						requests.push(data);
						return [[1, 1, 7, 'keyword']];
					},
					send() { throw new Error('Unexpected notification'); },
					ensureAvailable() { },
					invalidate() { throw new Error('Unexpected invalidation'); },
				};
			},
		};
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
});
