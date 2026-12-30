import assert from 'node:assert/strict';
import { test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { LocalChatSessionUri } from '../../../../../workbench/contrib/chat/common/model/chatUri.js';
import { fillChatReferenceDragData, getDraggedSessionChat } from '../../../../../workbench/contrib/sessions/browser/dnd.js';
import { openChatWindowAtDragEnd } from '../../browser/chatWindowDragOut.js';

ensureNoDisposablesAreLeakedInTestSuite();

test('drag out respects the window frame, accepted drops, cancellation and the Alt override', () => {
	const source = { screenX: 100, screenY: 100, outerWidth: 800, outerHeight: 600 } as Window;
	const event = (options: Partial<DragEvent> = {}) => ({
		screenX: -220, screenY: 135, altKey: false, dataTransfer: { dropEffect: 'none' }, ...options,
	}) as DragEvent;
	assert.deepEqual(openChatWindowAtDragEnd(event(), source, true), { left: -320, top: 115 });
	const pointer = { screenX: -220, screenY: 135, altKey: false } as PointerEvent;
	assert.deepEqual(openChatWindowAtDragEnd(pointer, source, true), { left: -320, top: 115 });
	assert.equal(openChatWindowAtDragEnd(pointer, source, false), undefined);
	assert.equal(openChatWindowAtDragEnd(event({ dataTransfer: null }), source, true), undefined);
	assert.equal(openChatWindowAtDragEnd(event({ screenX: 120 }), source, true), undefined);
	assert.equal(openChatWindowAtDragEnd(event({ defaultPrevented: true }), source, true), undefined);
	assert.equal(openChatWindowAtDragEnd(event({ dataTransfer: { dropEffect: 'copy' } as DataTransfer }), source, true), undefined);
	assert.equal(openChatWindowAtDragEnd(event(), source, false), undefined);
	assert.equal(openChatWindowAtDragEnd(event({ altKey: true }), source, true), undefined);
	assert.deepEqual(openChatWindowAtDragEnd(event({ altKey: true }), source, false), { left: -320, top: 115 });
});

test('a chat transfer carries the exact local thread only for the duration of the drag', () => {
	const types: string[] = [];
	const dataTransfer = { types, setData: (type: string) => types.push(type) } as unknown as DataTransfer;
	const event = { dataTransfer } as DragEvent;
	const target = { sessionId: 'source/session', threadId: 'thread?#' };
	const resource = LocalChatSessionUri.forSession(target.sessionId, target.threadId);
	assert.deepEqual(getDraggedSessionChat({ data: resource }), target);
	assert.equal(getDraggedSessionChat({ data: resource.toString() }), undefined);
	using transfer = fillChatReferenceDragData(dataTransfer, resource);
	assert.deepEqual(getDraggedSessionChat(event), target);
	transfer.dispose();
	assert.equal(getDraggedSessionChat(event), undefined);
});
