import { createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import '../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../base/common/async.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import type { TurnChangesReadResult } from '../../../../../.build/protocol/typescript/index.js';
import { IChatService } from '../../../workbench/services/chat/common/chatService.js';
import type { SessionsViewSelection } from '../../../workbench/services/sessions/browser/visibleSessions.js';
import { createTurnCommitPreviewInput, createTurnMultiDiffEditorInput } from '../../../workbench/contrib/sessionChanges/browser/turnMultiDiffSource.js';
import { AnimatedCounterWidget } from '../../../workbench/browser/animatedCounterWidget.js';
import { observableValue } from '../../../base/common/observable.js';

test('Animated counters require the host accessibility service before creating DOM', () => {
	using services = new InstantiationService();
	const host = document.createElement('div');
	assert.throws(() => services.createInstance(AnimatedCounterWidget, host, { count: observableValue('count', 1) }), /Unknown service: accessibilityService/);
	assert.equal(host.childElementCount, 0);
});

function selected(id: string): SessionsViewSelection {
	const threadId = `${id}-thread`;
	return {
		kind: 'session',
		active: {
			threadId,
			session: createSession({
				sessionId: id, title: id, status: 'active', nextApprovalMode: 'manual',
				chats: [{ threadId, status: 'active', origin: { type: 'root' } }],
			}),
		},
	};
}

function changes(id: string): TurnChangesReadResult {
	return { summary: { changeSetId: `change-${id}`, sessionId: id, threadId: `${id}-thread`, turnId: 'turn', repositoryId: 'repo', statistics: { files: 1, additions: 1, deletions: 1 }, captureState: 'sealed', messageState: 'unconfigured', commitState: 'idle', committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [], revision: 1 }, files: [{ path: 'main.ts', kind: 'modified', binary: false, additions: 1, deletions: 1 }] };
}

async function settle(): Promise<void> { await new Promise<void>(resolve => setImmediate(resolve)); }

test('Turn comparison cancellation finishes before the in-flight read and prevents later reads', async () => {
	const details = changes('session');
	details.files.push({ ...details.files[0]!, path: 'next.ts' });
	const pending = new DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }>();
	const reads: string[] = [];
	const chat = {
		listTurnChanges: async () => [details.summary],
		readTurnChange: async () => { reads.push('capture'); return details; },
		readTurnChangeFile: (_session: string, _thread: string, _capture: string, path: string) => { reads.push(path); return pending.p; },
	} as unknown as IChatService;
	const selection = selected('session');
	if (selection.kind !== 'session') { throw new Error('Expected a durable conversation'); }
	const controller = new AbortController();
	const comparison = createTurnMultiDiffEditorInput(chat, selection.active, 'currentTurn', undefined, controller.signal);
	const rejected = assert.rejects(comparison, { name: 'CancellationError' });
	await settle();
	controller.abort();
	await rejected;
	await pending.complete({ path: 'main.ts', binary: false, truncated: false, before: 'before', after: 'after' });
	await settle();
	assert.deepEqual(reads, ['capture', 'main.ts']);
	await assert.rejects(createTurnMultiDiffEditorInput(chat, selection.active, 'currentTurn', undefined, controller.signal), { name: 'CancellationError' });
	assert.deepEqual(reads, ['capture', 'main.ts']);
});

test('Turn comparisons reject a capture revised or discarded while its file contents load', async () => {
	for (const discarded of [false, true]) {
		let current = changes('session');
		const pending = new DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }>();
		const chat = {
			listTurnChanges: async () => [current.summary],
			readTurnChange: async () => current,
			readTurnChangeFile: () => pending.p,
		} as unknown as IChatService;
		const selection = selected('session');
		assert.equal(selection.kind, 'session');
		if (selection.kind !== 'session') { throw new Error('Expected a durable conversation'); }
		const comparison = createTurnMultiDiffEditorInput(chat, selection.active, 'currentTurn');
		const rejected = assert.rejects(comparison, /Turn capture changed while loading/u);
		await settle();
		current = { ...current, summary: { ...current.summary, revision: discarded ? 1 : 2, captureState: discarded ? 'discarded' : 'sealed' } };
		await pending.complete({ path: 'main.ts', binary: false, truncated: false, before: 'old', after: 'new revision' });
		await rejected;
	}
});

test('Turn review and commit preview retain binary-only files without text placeholders', async () => {
	const details = changes('session');
	const summary = details.summary;
	const file = { ...details.files[0], path: 'image.bin', binary: true };
	const chat = {
		listTurnChanges: async () => [summary],
		readTurnChange: async () => ({ summary, files: [file] }),
		readTurnChangeFile: async () => ({ path: file.path, binary: true, truncated: false, before: undefined, after: undefined }),
		readTurnCommitFile: async () => ({ path: file.path, binary: true, truncated: false, before: undefined, after: undefined }),
	} as unknown as IChatService;
	const review = await createTurnMultiDiffEditorInput(chat, { session: { sessionId: 'session' }, threadId: 'thread' } as never, 'currentTurn');
	const preview = await createTurnCommitPreviewInput(chat, 'session', 'thread', { commitId: 'commit', targetBranch: 'main', message: 'Binary changes', files: [file], warnings: [] } as never);
	for (const input of [review, preview]) {
		assert.deepEqual(input.items.map(item => ({ binary: item.binary, before: item.original.initialText, after: item.modified.initialText })), [{ binary: true, before: '', after: '' }]);
		assert.equal(input.readOnly, true);
	}
});
