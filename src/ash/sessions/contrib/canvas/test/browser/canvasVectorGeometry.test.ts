import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { getCanvasVectorContours, loadCanvasVectorGeometry, offsetCanvasVector, getCanvasNetworkIntersections } from '../../browser/rendering/canvasVectorGeometry.js';
import { canvasShapeContours } from '../../common/model/canvasVector.js';
import { toCanvasVectorNetwork } from '../../common/model/canvasVectorNetwork.js';

function box(x: number): CanvasShape {
	return { id: generateUuid(), kind: 'rectangle', x, y: 0, width: 100, height: 100, rotation: 0, fill: '#ff0000' };
}

test('Lazy vector WASM preserves operand order, offset direction, holes and shared endpoints', async () => {
	await Promise.all([loadCanvasVectorGeometry(), loadCanvasVectorGeometry()]);
	const group: CanvasShape = { ...box(40), kind: 'group', contentWidth: 100, contentHeight: 100, children: [box(0), box(60)], booleanOperation: 'subtract' };
	const result = getCanvasVectorContours(group);
	assert.equal(result.length, 1);
	assert.equal(Math.max(...result[0].nodes.map(node => node.x)), 0.6);
	assert.equal(getCanvasVectorContours(group), result);
	assert.deepEqual(getCanvasVectorContours(group, false, { x: 61, y: 0, width: 39, height: 100 }), []);
	const rectangle = box(0);
	const path = { ...rectangle, kind: 'path' as const, ...canvasShapeContours(rectangle)[0], strokeWidth: 4 };
	assert.equal(getCanvasVectorContours(path, true).length, 2);
	assert.equal(Math.min(...offsetCanvasVector(path, 10, 'miter')[0].nodes.map(node => node.x)), -0.1);
	assert.deepEqual(getCanvasNetworkIntersections(toCanvasVectorNetwork(path), 100, 100), []);
	assert.throws(() => getCanvasVectorContours({ ...path, dashArray: [0.01] }, true), /dash lengths/);
});
