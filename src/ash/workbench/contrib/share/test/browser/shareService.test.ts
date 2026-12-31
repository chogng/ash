import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import type { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { ShareProviderCountContext, ShareService } from '../../browser/shareService.js';
import type { IShareProvider } from '../../common/share.js';

const item = { resourceUri: URI.file('/src/example.ts'), selection: new Selection(1, 1, 3, 4) };
const editors = {
	getActiveCodeEditor: () => ({ getModel: () => ({ uri: item.resourceUri, getLanguageId: () => 'typescript' }) }),
} as unknown as ICodeEditorService;

function picker(pick: (items: IQuickPickItem[]) => IQuickPickItem | undefined = () => assert.fail('Unexpected picker')) {
	return { pick: async (items: IQuickPickItem[]) => pick(items) } as unknown as IQuickInputService;
}

function provider(id: string, options: Partial<IShareProvider> = {}): IShareProvider {
	return { id, label: id, priority: 1, selector: '*', provideShare: async () => id, ...options };
}

suite('Workbench Share', () => {
	test('matches the requested URI and selection without borrowing another resource’s language', async () => {
		using context = new ContextKeyService();
		using shares = new ShareService(context, editors, picker());
		const uri = URI.parse('https://example.com/link');
		using registration = shares.registerShareProvider(provider('TypeScript', {
			selector: { scheme: 'file', language: 'typescript' },
			provideShare: async value => { assert.equal(value, item); return uri; },
		}));
		assert.equal(context.getValue(ShareProviderCountContext.key), 1);
		assert.throws(() => shares.registerShareProvider(provider('TypeScript')), /duplicate/);
		assert.equal(await shares.provideShare({ resourceUri: URI.file('/untitled') }, CancellationToken.None), undefined);
		assert.equal(await shares.provideShare(item, CancellationToken.None), uri);
		registration.dispose();
		assert.equal(context.getValue(ShareProviderCountContext.key), 0);
		assert.equal(await shares.provideShare(item, CancellationToken.None), undefined);
	});

	test('offers only available providers in priority order and accepts cancellation without a fallback', async () => {
		using context = new ContextKeyService();
		let pick = false;
		using shares = new ShareService(context, editors, picker(items => {
			assert.deepEqual(items.map(entry => entry.label), ['first', 'second']);
			return pick ? items[1] : undefined;
		}));
		using second = shares.registerShareProvider(provider('second'));
		using first = shares.registerShareProvider(provider('first', { priority: 0, provideShare: async () => assert.fail('Not selected') }));
		using unavailable = shares.registerShareProvider(provider('disabled', { prepareShare: async () => false }));
		using other = shares.registerShareProvider(provider('other', { selector: { scheme: 'untitled' }, prepareShare: async () => assert.fail('Wrong scheme') }));
		assert.equal(await shares.provideShare(item, CancellationToken.None), undefined);
		pick = true;
		assert.equal(await shares.provideShare(item, CancellationToken.None), 'second');
	});

	for (const reason of ['cancel', 'unregister', 'dispose']) {
		test(`drops in-flight results on ${reason}`, async () => {
			using context = new ContextKeyService();
			using shares = new ShareService(context, editors, picker());
			using source = new CancellationTokenSource();
			const started = new DeferredPromise<CancellationToken>();
			const reply = new DeferredPromise<string>();
			using registration = shares.registerShareProvider(provider('slow', {
				provideShare: (_item, token) => { void started.complete(token); return reply.p; },
			}));
			const result = shares.provideShare(item, source.token);
			const token = await started.p;
			if (reason === 'cancel') source.cancel();
			else if (reason === 'unregister') registration.dispose();
			else shares.dispose();
			assert.equal(token.isCancellationRequested, true);
			await reply.complete('stale');
			assert.equal(await result, undefined);
		});
	}
});
