import assert from 'node:assert/strict';
import { test } from 'mocha';
import { WasmCanvasScene } from '../../browser/engine/wasmCanvasScene.js';
import { canvasBounds, resizeCanvasFrame } from '../../common/canvasGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasParentDelta, getCanvasShapeEntries } from '../../common/model/canvasShapes.js';
import { hitTestCanvasShapes } from '../../common/model/hitTest.js';
import { canvasTestBindings } from './canvasBindings.js';

const box = { kind: 'rectangle', id: 'box', x: 3, y: 6, width: 46, height: 32, rotation: 13, fill: '#ff0000' } as const;
const group = {
	...box, id: 'group', kind: 'group', contentWidth: 40, contentHeight: 30, width: 80, height: 60,
	children: [{ ...box, kind: 'ellipse', id: 'ellipse', rotation: -34 }],
} as const;
const frame = { ...box, kind: 'frame', id: 'frame', width: 71, height: 48, rotation: 37, children: [group], clip: true } as const;

function close(a: number, b: number) {
	assert.ok(Math.abs(a - b) < 1e-9, `Expected ${a} to equal ${b}`);
}

test('Canvas Rust scene matches editor placement and precise picking across scoped trees', async () => {
	using scene = new WasmCanvasScene((await canvasTestBindings).CanvasScene);
	const node = (x: number, y: number) => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
	const square = (a: number, b: number) => [node(a, a), node(a, b), node(b, b), node(b, a)];
	const path = { ...box, kind: 'path', id: 'path', nodes: square(0, 1), subpaths: [{ nodes: square(.25, .75), closed: true }], fillRule: 'evenodd', strokeWidth: 2, closed: true } as const;
	const scopes: CanvasShape[][] = [
		[box, frame], [box, { ...frame, clip: false }], [box, { ...frame, locked: true }],
		[box, { ...frame, visible: false }], [{ ...frame, component: { kind: 'main' }, children: [box] }],
		[path], [{ ...path, strokeAlignment: 'outside' }], [{ ...path, closed: false, subpaths: undefined, nodes: [node(0, 0), { ...node(1, 1), endpoint: 'triangle-arrow' }], strokeWidth: 8 }],
	];
	for (const [index, shapes] of scopes.entries()) {
		const entries = scene.update(shapes, String(index));
		for (const [i, expected] of getCanvasShapeEntries(shapes).entries()) {
			const actual = entries[i];
			assert.equal(actual.shape, expected.shape);
			assert.equal(actual.parent, expected.parent);
			assert.deepEqual(actual.ancestors, expected.ancestors);
			close(actual.parentScale, expected.parentScale);
			for (const key of ['x', 'y', 'rotation', 'width', 'height'] as const) close(actual.world[key], expected.world[key]);
		}
		for (const deep of [true, false]) {
			for (let x = -20; x < 120; x += 5) {
				for (let y = -20; y < 120; y += 5) {
					assert.equal(scene.hit({ x, y }, deep, false), hitTestCanvasShapes(shapes, { x, y }, deep), `scope ${index} at ${x},${y} deep=${deep}`);
				}
			}
		}
	}
});

test('Canvas Rust drag uses the original parent transforms and expires on version and scope changes', async () => {
	using a = new WasmCanvasScene((await canvasTestBindings).CanvasScene);
	using b = new WasmCanvasScene((await canvasTestBindings).CanvasScene);
	const roots = [box, frame];
	const entries = getCanvasShapeEntries(roots);
	const selected = [box, group.children[0]];
	const delta = { x: 15, y: -6 };
	a.update(roots, '1');
	b.update(roots, '1');
	assert.ok(a.beginDrag('1', selected));
	for (const d of [delta, { x: 4, y: 8 }, delta]) {
		const preview = a.preview('1', selected, d)!;
		for (const [i, shape] of selected.entries()) {
			const local = canvasParentDelta(entries.find(e => e.shape === shape)!, d);
			close(preview[i].x, shape.x + local.x);
			close(preview[i].y, shape.y + local.y);
		}
		a.update([preview[0], { ...frame, children: [{ ...group, children: [preview[1]] }] }], '1');
	}
	assert.equal(b.endDrag('1'), false);
	assert.equal(a.endDrag('1'), true);
	assert.equal(a.endDrag('1'), false);
	assert.ok(a.beginDrag('1', selected));
	a.update(roots, '2');
	assert.equal(a.preview('1', selected, delta), undefined);
	assert.equal(a.endDrag('2'), false);
	assert.ok(a.beginDrag('2', [box]));
	a.update([frame], '2');
	assert.equal(a.preview('2', [box], delta), undefined);
	assert.equal(a.endDrag('2'), false);
	assert.equal(b.update(roots, '1')[0].shape, box);
});

test('Canvas Rust resize matches the editor for nested, proportional and multi-selection drags', async () => {
	using scene = new WasmCanvasScene((await canvasTestBindings).CanvasScene);
	const roots = [box, frame];
	scene.update(roots, '1');
	const entries = getCanvasShapeEntries(roots);
	for (const selected of [[entries[3]], [entries[0], entries[1]]]) {
		assert.ok(scene.beginDrag('1', selected.map(entry => entry.shape)));
		const multi = selected.length > 1;
		const start = multi ? { ...canvasBounds(selected.map(entry => entry.world)), rotation: 0 } : selected[0].shape;
		for (const delta of [{ x: 9, y: 17 }, { x: 1000, y: -700 }]) {
			for (const proportional of [false, true]) {
				for (const corner of [{ x: 1, y: -1 }, { x: -1, y: 1 }, { x: 1, y: 1 }, { x: -1, y: -1 }]) {
					const expected = resizeCanvasFrame(start, corner, multi ? delta : canvasParentDelta(selected[0], delta), multi || proportional);
					const actual = scene.resize('1', delta, corner, proportional)!;
					for (const key of ['x', 'y', 'width', 'height'] as const) close(actual[key], expected[key]);
				}
			}
		}
		scene.cancelDrag();
		assert.equal(scene.resize('1', { x: 1, y: 1 }, { x: 1, y: 1 }, false), undefined);
	}
});
