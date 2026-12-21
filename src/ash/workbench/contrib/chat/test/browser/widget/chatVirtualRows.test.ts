import assert from 'node:assert/strict';
import { test } from 'mocha';
import { ChatVirtualRows } from '../../../browser/widget/chatVirtualRows.js';

test('virtual history only reuses offscreen row heights at the measured content width', () => {
	const rows = new ChatVirtualRows();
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
