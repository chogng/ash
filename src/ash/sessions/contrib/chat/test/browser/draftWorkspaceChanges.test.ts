import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import type { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { DraftWorkspaceChanges } from '../../browser/draftWorkspaceChanges.js';

test('quiet drafts cancel summary reads, refresh once on reveal and preserve an explicit diff', async () => {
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
		using changes = new DraftWorkspaceChanges(doc.body, doc.createElement('button'),
			scopes as unknown as ISessionProviderScopeService, {} as IEditorService, {} as INotificationService);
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
		visibility('hidden');
		mock.timers.tick(60_000);
		assert.deepEqual(reads.map(read => read.kind), ['summary', 'summary', 'diff']);
		assert.equal(reads[2].signal.aborted, false);
		await reads[2].reply.complete({ kind: 'diff', files: [] });
		assert.equal(button.hidden, true);
	} finally {
		mock.timers.reset();
		dom.window.close();
	}
});
