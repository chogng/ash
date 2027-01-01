import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { exportCanvasSvg } from '../../browser/export/canvasSvgExport.js';
import { canvasExportBounds } from '../../browser/rendering/canvasRenderBounds.js';
import { resolveCanvasStill } from '../../browser/rendering/canvasScene.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument } from '../../common/model/canvasDocument.js';
import { CanvasModel } from '../../common/model/canvasModel.js';

const rectangle = { kind: 'rectangle', id: '11223344-1234-4888-9555-123456789012', fill: '#cc0000', x: -20, y: -7, width: 64, height: 32, rotation: 0 } as const;

test('A standalone document projects the same artwork for a still and an SVG', async () => {
	using model = new CanvasModel();
	model.replace(parseCanvasDocument(serializeCanvasDocument(documentFromShapes([rectangle]))));
	const snapshot = model.value;
	const bounds = canvasExportBounds(snapshot.shapes);
	const { root } = await resolveCanvasStill(snapshot.shapes, bounds);
	assert.equal(root.width, 64);
	assert.equal(root.height, 32);
	assert.equal(root.children.length, 1);
	const svg = exportCanvasSvg(snapshot);
	assert.match(svg, /viewBox="-20 -7 64 32"/u);
	assert.match(svg, /#cc0000/u);
	assert.doesNotMatch(svg, /data-shape-id|data-design-hit-area/u);
});

test('Hidden artwork and fully transparent objects cannot enlarge a static export', () => {
	const shadow = { ...rectangle, id: 'hidden', visible: false, effects: [{ id: 'drop', type: 'drop-shadow', x: 80, y: 0, blur: 10, color: '#000000' }] } as const;
	const transparent = { ...rectangle, id: 'transparent', x: 2000, opacity: 0 };
	const bounds = canvasExportBounds([rectangle], 16);
	assert.deepEqual(canvasExportBounds([rectangle, shadow, transparent], 16), bounds);
	const frame = { ...rectangle, kind: 'frame', id: 'frame', clip: false, children: [shadow, transparent] } as const;
	assert.deepEqual(canvasExportBounds([frame], 16), bounds);
	assert.deepEqual(canvasExportBounds([rectangle, { ...shadow, visible: true }], 16).width, bounds.width + 200);
});
