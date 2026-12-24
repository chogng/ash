import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../services/storage/browser/storageService.js';
import { ChangesViewService } from '../../browser/changesViewService.js';

suite('Changes editor review markers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps review markers and pending Checks migration data when dropping old pane state', () => {
		const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://changes.test' });
		try {
			using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'changes', flushInterval: 0 });
			using context = new ContextKeyService();
			const key = 'changesView.sessionViewState';
			const resource = URI.parse('ash-turn-diff:/capture/main.ts?session=session&thread=thread&revision=1');
			const sections = [['ash-session-changes:/session?thread=thread', { checks: true }]];
			storage.store(key, JSON.stringify({ version: 1, changesets: [], details: [], sections, reviewed: [resource.toString()] }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			using service = new ChangesViewService(storage, context);
			assert.ok(service.reviewedFilesObs.get().has(resource.toString()));
			service.setChangesetFilesReviewState([resource], false);
			assert.deepEqual(JSON.parse(storage.get(key, StorageScope.WORKSPACE)!), { version: 1, sections, reviewed: [] });
		} finally { dom.window.close(); }
	});

	test('observes external review markers, preserves live state on corruption and clears state on removal', () => {
		const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://changes.test' });
		try {
			using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'changes', flushInterval: 0 });
			using context = new ContextKeyService();
			using service = new ChangesViewService(storage, context);
			const resource = URI.parse('ash-turn-diff:/capture/main.ts?session=session&thread=thread&revision=1');
			const receive = (value: string | null): void => {
				dom.window.dispatchEvent(new dom.window.StorageEvent('storage', {
					key: 'ash.storage.workspace.changes', newValue: value === null ? null : JSON.stringify({ version: 1, entries: { 'changesView.sessionViewState': { value, target: 'machine' } } }),
				}));
			};
			receive(JSON.stringify({ version: 1, reviewed: [resource.toString()] }));
			receive('invalid');
			assert.equal(service.reviewedFilesObs.get().has(resource.toString()), true);
			receive(null);
			assert.equal(service.reviewedFilesObs.get().size, 0);
		} finally { dom.window.close(); }
	});

	test('exposes Viewed on both comparison sides only for the exact revision and releases the window context', () => {
		const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://changes.test' });
		try {
			using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'changes', flushInterval: 0 });
			using context = new ContextKeyService();
			using service = new ChangesViewService(storage, context);
			const resource = URI.parse('ash-turn-diff:/capture/main.ts?session=session&thread=thread&revision=1');
			service.setChangesetFilesReviewState([resource], true);
			assert.deepEqual(context.getContext().getValue('sessions.changesReviewedFiles'), [resource.toString(), `${resource.toString()}&side=before`, `${resource.toString()}&side=after`]);
			assert.equal(service.reviewedFilesObs.get().has(resource.with({ query: 'session=session&thread=thread&revision=2' }).toString()), false);
			service.dispose();
			assert.deepEqual(context.getContext().getValue('sessions.changesReviewedFiles'), []);
		} finally { dom.window.close(); }
	});
});
