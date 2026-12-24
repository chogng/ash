import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import type { ISessionChangesService } from '../../../../../workbench/services/sessions/common/sessionChangesService.js';
import type { URI } from '../../../../../base/common/uri.js';
import { DraftWorkspaceChanges } from '../../../../../workbench/contrib/sessions/browser/chat/draftWorkspaceChanges.js';

test('quiet drafts cancel summary reads, refresh once on reveal and reuse the draft Changes editor', async () => {
	const dom = new JSDOM('', { pretendToBeVisual: true });
	const doc = dom.window.document;
	const visibility = (value: string) => {
		Object.defineProperty(doc, 'visibilityState', { configurable: true, value });
		doc.dispatchEvent(new dom.window.Event('visibilitychange'));
	};
	const reads: { kind: string; signal: AbortSignal; reply: DeferredPromise<unknown>; }[] = [];
	const localGit = {
		readWorktreeChanges(_root: string, kind: string, signal: AbortSignal) {
			const reply = new DeferredPromise<unknown>();
			reads.push({ kind, signal, reply });
			return reply.p;
		},
	};
	const scopes = { getProviderScope: () => ({ services: { host: { localGit } }, assertCurrent() { } }) };
	mock.timers.enable({ apis: ['setTimeout', 'Date'] });
	try {
		const opens: unknown[] = [];
		const editors = { openChangesEditor: async (resource: URI, options: unknown) => opens.push([resource.toString(), options]) };
		using changes = new DraftWorkspaceChanges(doc.body, doc.createElement('button'),
			scopes as unknown as ISessionProviderScopeService, editors as unknown as ISessionChangesService, {} as INotificationService);
		changes.update({
			untitledSessionId: 'draft', projectId: 'project', title: '', model: undefined, agent: undefined,
			workspace: { type: 'local', root: '/project' },
		});
		mock.timers.tick(0);
		visibility('hidden');
		assert.ok(reads[0].signal.aborted);
		mock.timers.tick(31 * 60_000);
		assert.equal(reads.length, 1);
		visibility('visible');
		visibility('visible');
		mock.timers.tick(0);
		assert.equal(reads.length, 2);
		await reads[1].reply.complete({ kind: 'summary', files: 3 });
		await reads[0].reply.complete({ kind: 'summary', files: 0 });
		const button = doc.querySelector('button')!;
		assert.equal(button.hidden, false);
		button.click();
		await Promise.resolve();
		button.click();
		visibility('hidden');
		mock.timers.tick(60_000);
		assert.deepEqual(reads.map(read => read.kind), ['summary', 'summary']);
		assert.deepEqual(opens, Array(2).fill(['ash-session:/draft/draft', { revealIfOpened: true, forceReload: true }]));
	} finally {
		mock.timers.reset();
		dom.window.close();
	}
});
