import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { test } from 'mocha';
import { canvasKinds, canvasModes } from '../../common/canvasKinds.js';
import { freezeCanvasDocument, type ICanvasDocumentEngine } from '../../common/engine/canvasDocumentEngine.js';
import { parseCanvasDocument, serializeCanvasDocument } from '../../common/model/canvasDocument.js';
import { ExistingDocument } from '../common/existingDocument.js';

const child = '11223344-1234-4888-9555-123456789012';
const frame = '11223344-1234-4888-9555-123456789013';
const fixture = readFile('crates/canvas/tests/fixtures/rotated-frame.json', 'utf8');

function replay(document: ICanvasDocumentEngine, source: 'gesture' | 'tool'): string {
	const changes: string[] = [];
	using listener = document.onDidChange(kind => changes.push(kind));
	const initial = freezeCanvasDocument(document);
	if (source === 'gesture') document.translate(initial.version, child, { x: 12, y: 0 });
	else document.apply(initial.version, [{ type: 'update', id: child, fields: { x: null, y: 18, font: null, text: null } }]);
	const moved = freezeCanvasDocument(document);
	assert.notEqual(moved.version, initial.version);
	assert.equal(moved.content, initial.content.replace('"y": 30', '"y": 18'));
	assert.deepEqual(changes, ['edit']);
	assert.throws(() => document.translate(initial.version, child, { x: 1, y: 2 }), /staleVersion/);
	assert.throws(() => document.undo(initial.version), /staleVersion/);
	document.undo(moved.version);
	assert.equal(document.canUndo, false);
	assert.equal(document.serialized, initial.content);
	const restored = document.version;
	assert.notEqual(restored, initial.version);
	document.apply(restored, [{ type: 'update', id: child, fields: { y: 30 } }]);
	assert.equal(document.version, restored);
	assert.equal(document.canRedo, true);
	assert.throws(() => document.apply(initial.version, [{ type: 'remove', id: frame }]), /staleVersion/);
	document.redo(restored);
	assert.equal(document.serialized, moved.content);
	assert.equal(document.canRedo, false);
	assert.deepEqual(changes, ['edit', 'edit', 'edit']);
	return moved.content;
}

for (const kind of canvasKinds) {
	test('Canvas engine replays ' + kind + ' gesture and tool traces through the editor', async () => {
		const input = serializeCanvasDocument({ ...parseCanvasDocument(await fixture), mode: canvasModes[kind] });
		using editor = new ExistingDocument(kind, input);
		using agent = new ExistingDocument(kind, input);
		const result = replay(editor, 'gesture');
		assert.equal(replay(agent, 'tool'), result);
		assert.equal(serializeCanvasDocument(parseCanvasDocument(result)), result);
	});
}
