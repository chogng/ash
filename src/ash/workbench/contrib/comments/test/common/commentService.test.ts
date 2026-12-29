import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { BrowserStorageService } from '../../../../services/storage/browser/storageService.js';
import { CommentService, localOwner, threadKey } from '../../common/commentService.js';
import { connector, placeThread } from '../../browser/commentThreadFloatingWidgetLayout.js';

suite('CommentService', () => {
	test('isolates same-resource thread IDs and ignores updates from retired controllers', () => {
		const dom = new JSDOM('', { url: 'https://ash.test' });
		using browser = { [Symbol.dispose]: () => dom.window.close() };
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'comments', flushInterval: 0 });
		using service = new CommentService(storage);
		const resource = URI.file('/example.ts');
		const first = service.registerCommentController('first', { label: 'First' });
		const second = service.registerCommentController('second', { label: 'Second' });
		const thread = { id: '1', resource, messages: [{ id: 'message', body: 'original' }] };
		first.update([thread]);
		second.update([{ ...thread, resolved: true }]);
		assert.equal(service.unresolved, 1);
		assert.equal(new Set(service.getDocumentComments(resource).map(threadKey)).size, 2);
		first.dispose();
		first.update([thread]);
		assert.equal(service.unresolved, 0);
		assert.equal(service.threads.length, 1);
		second.dispose();
		assert.equal(service.threads.length, 0);
	});

	test('restores local threads, reactions and unsubmitted drafts without merging overlapping ranges', async () => {
		const dom = new JSDOM('', { url: 'https://ash.test' });
		using browser = { [Symbol.dispose]: () => dom.window.close() };
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'comments', flushInterval: 0 });
		const resource = URI.file('/example.ts');
		using service = new CommentService(storage);
		const controller = service.controllers.find(([owner]) => owner === localOwner)![1];
		await controller.submit!(resource, new Range(1, 1, 3, 1), 'first');
		await controller.submit!(resource, new Range(2, 1, 3, 1), 'second');
		const thread = service.threads[0];
		const message = thread.messages[0];
		await controller.react!(thread, message, message.reactions![0]);
		service.saveDraft(threadKey(thread), 'keep me');
		using restored = new CommentService(storage);
		assert.equal(restored.threads.length, 2);
		assert.equal(restored.threads[0].messages[0].reactions![0].count, 1);
		assert.equal(restored.draft(threadKey(thread)), 'keep me');
	});

	test('avoids existing cards, connects to code and docks at narrow widths', () => {
		const anchor = { left: 60, top: 120, width: 0, height: 18 };
		const size = { width: 280, height: 100 };
		const viewport = { width: 800, height: 460 };
		const first = placeThread(viewport, anchor, size, []);
		const second = placeThread(viewport, anchor, size, [first]);
		assert.ok(Math.abs(first.top - second.top) >= size.height);
		assert.ok(connector(anchor, first).startsWith('M '));
		assert.equal(placeThread({ width: 240, height: 400 }, anchor, size, []).docked, true);
	});
});
