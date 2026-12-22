import assert from 'node:assert/strict';
import { test } from 'mocha';
import { browserEnvironment } from '../../../../../../editor/test/browser/testEditorDom.js';
import { ChatVirtualRows } from '../../../browser/widget/chatVirtualRows.js';

test('virtual history only reuses offscreen row heights at the measured content width', () => {
	const rows = ChatVirtualRows.forTranscript();
	rows.setItems(['first', 'second'].map(id => ({ id, type: 'agentMessage', text: id, transient: false })));
	const estimate = rows.positionAt(1);
	rows.measure(400, [{ id: 'first', height: 300 }]);
	rows.measure(400, [{ id: 'second', height: 250 }]);
	assert.equal(rows.size, 550);
	assert.equal(rows.measure(400, [{ id: 'second', height: 250 }]), false);
	assert.equal(rows.measure(720, [{ id: 'second', height: 250 }]), true);
	assert.equal(rows.positionAt(1), estimate);
	assert.equal(rows.size, estimate + 250);
});

test('virtual rows reuse a buffered window and keep distant pins separated by measured gaps', () => {
	const document = browserEnvironment.window.document;
	const host = document.createElement('div');
	const rows = new ChatVirtualRows<string>(id => id, () => 10);
	rows.setItems(Array.from({ length: 100 }, (_, index) => String(index)));
	const window = rows.windowAt(400, 30, 20);
	assert.deepEqual(window, { start: 38, end: 46 });
	const entries = rows.render(document, window, new Set([97, 40, 1]), false)!;
	host.append(...entries);
	assert.deepEqual(entries.map(entry => typeof entry === 'string' ? entry : entry.style.height),
		['10px', '1', '360px', '38', '39', '40', '41', '42', '43', '44', '45', '510px', '97', '20px']);
	assert.equal(host.querySelectorAll('[aria-hidden="true"]').length, 4);
	assert.equal(rows.windowAt(410, 30, 20), window);
	assert.equal(rows.render(document, window, new Set([1, 97]), true), undefined);
	rows.measure(undefined, [{ id: '10', height: 30 }]);
	assert.equal((host.children[1] as HTMLElement).style.height, '380px');
	assert.notDeepEqual(rows.windowAt(400, 30, 20), window);
	const moved = rows.render(document, window, new Set([1]), true)!;
	assert.ok(!moved.includes('97'));
	rows.clearWindow();
	assert.equal(host.children.length, 0);
	assert.ok(rows.render(document, window, new Set([1]), true));
});

test('virtual rows restore heights by identity and drop stale measurements', () => {
	const rows = new ChatVirtualRows<string>(id => id, () => 10);
	assert.deepEqual(rows.windowAt(0, 50, 0), { start: 0, end: 0 });
	rows.setItems(['a', 'b', 'c']);
	rows.measure(undefined, [{ id: 'a', height: 25 }, { id: 'c', height: 50 }]);
	const restored = new ChatVirtualRows<string>(id => id, () => 10);
	restored.setItems(['b', 'c', 'd'], rows.measurements);
	assert.equal(restored.size, 70);
	assert.equal(restored.indexAt(55), 1);
	assert.equal(restored.measure(undefined, [{ id: 'a', height: 30 }]), false);
	assert.deepEqual(restored.measurements, [['c', 50]]);
	assert.deepEqual(restored.windowAt(100, 10, 0), { start: 2, end: 3 });
	assert.deepEqual(restored.windowAt(25, 10, 0, 1), { start: 0, end: 3 });
});

test('a tall expanded row at the edge of the buffer keeps its next keyboard neighbor mounted', () => {
	const rows = new ChatVirtualRows<string>(id => id, () => 400);
	rows.setItems(['a', 'b', 'c', 'd']);
	const first = rows.windowAt(0, 200, 100, 1);
	assert.deepEqual(first, { start: 0, end: 2 });
	rows.render(browserEnvironment.window.document, first, new Set(), false);
	assert.deepEqual(rows.windowAt(350, 200, 100, 1), { start: 0, end: 3 });
});
