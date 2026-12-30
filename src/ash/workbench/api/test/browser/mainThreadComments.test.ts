import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import type { ExtensionHostFleetSnapshot, IExtensionHostApi, JsonValue } from '../../../../platform/extensions/common/extensionHostApi.js';
import { BrowserStorageService } from '../../../services/storage/browser/storageService.js';
import { CommentService } from '../../../contrib/comments/common/commentService.js';
import { MainThreadComments } from '../../browser/mainThreadComments.js';

test('Comment bridge checks registration lifetime, rejects invalid ranges and ignores stale updates', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	using browser = { [Symbol.dispose]: () => dom.window.close() };
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'bridge', flushInterval: 0 });
	using comments = new CommentService(storage);
	const source = { extensionId: 'test.review', incarnation: 1, activationGeneration: 1 };
	const registrationId = 'comments.1';
	const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 2, endColumn: 1 };
	const thread = {
		id: 'one', uri: 'file:///a.ts', range, replyAuthor: 'Author', replyIcon: 'command:untrusted',
		messages: [{
			id: 'm', body: 'Question', authorName: 'Reviewer', authorIcon: 'file:///avatar.png', reactions: [
				{ label: 'Nice', count: 1, authorHasReacted: true, icon: 'https://invalid.example/tracker.png' },
			]
		}],
	};
	const snapshot = { id: 'test', label: 'Test', revision: 1, threads: [thread], submit: true, ranges: true };
	const runtime = {
		_serviceBrand: undefined,
		invoke: async (request): Promise<JsonValue> => {
			const data = (request.payload as { data: Record<string, JsonValue>; }).data;
			if (data.action === 'ranges') return { ranges: [range], fileComments: true };
			if (data.action === 'submit') {
				assert.equal(data.thread, 'one');
				assert.equal(data.body, 'Answer');
				return { ...snapshot, revision: 2, threads: [{ ...thread, resolved: true }] };
			}
			return snapshot;
		},
	} satisfies Pick<IExtensionHostApi, '_serviceBrand' | 'invoke'>;
	using bridge = new MainThreadComments(30000, runtime, comments);
	const fleet = {
		generation: 1, extensions: [{
			id: source.extensionId, incarnation: 1, activationGeneration: 1, packageDigest: 'digest', lifecycle: 'ready',
			registrations: [{ kind: 'dataChannel', channelId: 'comments.v1', registrationId }],
		}]
	} as unknown as ExtensionHostFleetSnapshot;
	await bridge.update(fleet);
	const item = comments.threads[0];
	assert.equal(comments.unresolved, 1);
	assert.equal(item.controller.extensionId, source.extensionId);
	assert.equal(item.replyAuthor, 'Author');
	assert.equal(item.replyIcon, undefined);
	assert.equal(item.messages[0].authorIcon?.path, '/avatar.png');
	assert.equal(item.messages[0].reactions?.[0].label, 'Nice');
	assert.equal(item.messages[0].reactions?.[0].icon, undefined);
	assert.deepEqual(await item.controller.ranges!(item.resource, new AbortController().signal), { ranges: [range], fileComments: true });
	await item.controller.submit!(item.resource, item.range, 'Answer', item);
	bridge.handleChange({ registrationId, snapshot }, source);
	assert.equal(comments.unresolved, 0);
	assert.throws(() => bridge.handleChange({ registrationId, snapshot: { ...snapshot, revision: 3, threads: [{ ...thread, range: { ...range, startColumn: -1 } }] } }, source), /Invalid comment range/);
	assert.throws(() => bridge.handleChange({ registrationId, snapshot }, { ...source, incarnation: 2 }));
	await bridge.update({ ...fleet, extensions: [] });
	assert.equal(comments.threads.length, 0);
	assert.throws(() => bridge.handleChange({ registrationId, snapshot }, source));
});
