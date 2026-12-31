import assert from 'node:assert/strict';
import { test } from 'mocha';
import { scaleObject } from '../../common/commands/documentCommands.js';
import { WasmCanvasScene } from '../../common/engine/wasmCanvasScene.js';
import { canvasBounds, canvasPointFromCenter } from '../../common/canvasGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasParentDelta, getCanvasShapeEntries } from '../../common/model/canvasShapes.js';

const box = { kind: 'rectangle', id: 'box', x: 3, y: 6, width: 46, height: 32, rotation: 13, fill: '#ff0000' } as const;
const group = {
	...box, id: 'group', kind: 'group', contentWidth: 40, contentHeight: 30, width: 80, height: 60,
	children: [{ ...box, kind: 'ellipse', id: 'ellipse', rotation: -34 }],
} as const;
const frame = { ...box, kind: 'frame', id: 'frame', width: 71, height: 48, rotation: 37, children: [group], clip: true } as const;

function close(a: number, b: number) {
	assert.ok(Math.abs(a - b) < 1e-9, `Expected ${a} to equal ${b}`);
}

test('Leaf drag projections retain untouched siblings and revert without a stale scene translation', () => {
	using scene = new WasmCanvasScene();
	const roots = [box, frame];
	const source = group.children[0];
	scene.update(roots, '1');
	assert.ok(scene.beginDrag('1', [source]));
	for (const dx of [1, 16, 5]) {
		const [moved] = scene.preview('1', [source], { x: dx, y: 0 })!;
		const projection = scene.previewRoots(roots, moved)!;
		assert.equal(projection[0], box);
		assert.equal(scene.previewRoots(roots, moved), projection);
		const entries = scene.update(projection, '1');
		assert.equal(entries[3].shape, moved);
		assert.equal(entries[3].parent, entries[2].shape);
		const fresh = getCanvasShapeEntries(projection)[3];
		close(entries[3].world.x, fresh.world.x);
		close(entries[3].world.y, fresh.world.y);
		assert.equal(scene.previewRoots(roots, { ...moved, width: 100 }), undefined);
	}
	scene.cancelDrag();
	assert.equal(scene.update(roots, '1')[3].shape, source);
	assert.equal(scene.previewRoots(roots, source), undefined);
});

test('Curve picking respects holes, overflow and new controls after a patch', () => {
	using scene = new WasmCanvasScene();
	const node = (x: number, y: number) => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
	const square = (a: number, b: number) => [node(a, a), node(a, b), node(b, b), node(b, a)];
	const path = { ...box, x: 0, y: 0, rotation: 0, width: 100, height: 100, kind: 'path', nodes: square(0, 1), subpaths: [{ nodes: square(.25, .75), closed: true }], fillRule: 'evenodd', strokeWidth: 2, closed: true } as const;
	scene.update([path], '1');
	assert.equal(scene.hit({ x: 50, y: 50 }, false, false), undefined);
	assert.equal(scene.hit({ x: 10, y: 50 }, false, false), path);
	assert.equal(scene.hit({ x: 25, y: 50 }, false, false), path);
	const arch = {
		...path, closed: false, subpaths: undefined, nodes: [
			{ ...node(0, 0), outgoing: { x: 0, y: 2 } }, { ...node(1, 0), incoming: { x: 1, y: 2 } },
		]
	};
	scene.update([arch], '2');
	assert.equal(scene.hit({ x: 50, y: 150 }, false, false), arch);
	assert.equal(scene.hit({ x: 50, y: 200 }, false, false), undefined);
	assert.equal(scene.hit({ x: 10, y: 50 }, false, false), undefined);
});

test('Canvas Rust scene matches editor placement and precise picking across scoped trees', async () => {
	using scene = new WasmCanvasScene();
	const node = (x: number, y: number) => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
	const square = (a: number, b: number) => [node(a, a), node(a, b), node(b, b), node(b, a)];
	const path = { ...box, kind: 'path', id: 'path', nodes: square(0, 1), subpaths: [{ nodes: square(.25, .75), closed: true }], fillRule: 'evenodd', strokeWidth: 2, closed: true } as const;
	const scopes: CanvasShape[][] = [
		[box, frame], [box, { ...frame, clip: false }], [box, { ...frame, locked: true }],
		[box, { ...frame, visible: false }], [{ ...frame, component: { kind: 'main' }, children: [box] }],
		[path], [{ ...path, strokeAlignment: 'outside' }], [{ ...path, closed: false, subpaths: undefined, nodes: [node(0, 0), { ...node(1, 1), endpoint: 'triangle-arrow' }], strokeWidth: 8 }],
	];
	for (const [index, shapes] of scopes.entries()) {
		using fresh = new WasmCanvasScene();
		fresh.update(shapes, String(index));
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
					assert.equal(scene.hit({ x, y }, deep, false), fresh.hit({ x, y }, deep, false), `scope ${index} at ${x},${y} deep=${deep}`);
				}
			}
		}
	}
});

test('Canvas Rust drag uses the original parent transforms and expires on version and scope changes', async () => {
	using a = new WasmCanvasScene();
	using b = new WasmCanvasScene();
	const roots = [box, frame];
	const entries = getCanvasShapeEntries(roots);
	const selected = [box, group.children[0]];
	const delta = { x: 15, y: -6 };
	a.update(roots, '1');
	b.update(roots, '1');
	assert.ok(a.beginDrag('1', selected));
	assert.equal(a.preview('2', selected, delta), undefined);
	assert.equal(a.preview('1', [box], delta), undefined);
	assert.throws(() => a.preview('1', selected, { x: Infinity, y: 1 }), /invalidScene/);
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
	assert.equal(a.preview('1', selected, delta), undefined);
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

test('Nested and multi-selection drags resize about the opposite corner in the parent space', () => {
	using scene = new WasmCanvasScene();
	const roots = [box, frame];
	scene.update(roots, '1');
	const entries = getCanvasShapeEntries(roots);
	for (const selected of [[entries[3]], [entries[0], entries[1]]]) {
		assert.ok(scene.beginDrag('1', selected.map(entry => entry.shape)));
		const multi = selected.length > 1;
		const start = multi ? { ...canvasBounds(selected.map(entry => entry.world)), rotation: 0 } : selected[0].shape;
		using reference = new WasmCanvasScene();
		const local = { ...box, x: start.x, y: start.y, width: start.width, height: start.height, rotation: start.rotation };
		reference.update([local], '1');
		assert.ok(reference.beginDrag('1', [local]));
		for (const delta of [{ x: 9, y: 17 }, { x: 1000, y: -700 }]) {
			for (const proportional of [false, true]) {
				for (const corner of [{ x: 1, y: -1 }, { x: -1, y: 1 }, { x: 1, y: 1 }, { x: -1, y: -1 }]) {
					const expected = reference.resize('1', multi ? delta : canvasParentDelta(selected[0], delta), corner, multi || proportional)!.bounds;
					const actual = scene.resize('1', delta, corner, proportional)!.bounds;
					for (const key of ['x', 'y', 'width', 'height'] as const) close(actual[key], expected[key]);
					const anchor = canvasPointFromCenter(start, -corner.x * start.width / 2, -corner.y * start.height / 2);
					const pinned = canvasPointFromCenter({ ...actual, rotation: start.rotation }, -corner.x * actual.width / 2, -corner.y * actual.height / 2);
					close(pinned.x, anchor.x);
					close(pinned.y, anchor.y);
					if (multi || proportional) close(actual.width / actual.height, start.width / start.height);
				}
			}
		}
		scene.cancelDrag();
		assert.equal(scene.resize('1', { x: 1, y: 1 }, { x: 1, y: 1 }, false), undefined);
	}
});

test('Sibling resize keeps the opposite world corner pinned through nested rotation and scale', () => {
	using scene = new WasmCanvasScene();
	const children = [box, ...group.children];
	const root = { ...frame, children: [{ ...group, children }] };
	const selection = (shapes: readonly CanvasShape[]) => canvasBounds(getCanvasShapeEntries(shapes).slice(2).map(entry => entry.world));
	const start = selection([root]);
	for (const ancestor of [{ ...root, locked: true }, { ...root, visible: false }]) {
		scene.update([ancestor], '1');
		assert.equal(scene.beginDrag('1', children), false);
	}
	scene.update([root], '1');
	assert.equal(scene.beginDrag('1', [group, box]), true);
	assert.equal(scene.resize('1', { x: 10, y: 0 }, { x: 1, y: 1 }, false), undefined);
	assert.ok(scene.beginDrag('1', children));
	for (const dx of [32, 12, 32]) {
		const delta = { x: dx, y: dx };
		const corner = { x: 1, y: 1 };
		const { siblings, bounds } = scene.resize('1', delta, corner, false)!;
		assert.ok(siblings);
		const resized = children.map(child => scaleObject(child, siblings.scale, siblings.pivot));
		const preview = [{ ...root, children: [{ ...group, children: resized }] }];
		const actual = selection(preview);
		close(actual.x, start.x);
		close(actual.y, start.y);
		close(actual.width, bounds.width);
		close(actual.height, bounds.height);
		close(actual.width / start.width, 1 + dx / Math.min(start.width, start.height));
		scene.update(preview, '1');
	}
});

test('Paint projection preserves ancestors and order without narrowing picking or export', () => {
	using scene = new WasmCanvasScene();
	const child = { ...box, rotation: 0, x: -500 };
	const sibling = { ...box, id: 'far', x: 100 };
	const parent = { ...frame, x: 500, y: 0, rotation: 0, clip: false, children: [child, sibling] };
	const front = { ...box, id: 'front' };
	const roots = [parent, front];
	const area = { x: 0, y: 0, width: 60, height: 60 };
	scene.update(roots, '1');
	const visible = (bounds = area) => {
		const draw = scene.draw(bounds)!;
		assert.ok(draw.flat);
		return Array.from({ length: draw.rows.length / 11 }, (_, i) => draw.flat![draw.rows[i * 11]]);
	};
	assert.deepEqual(visible(), [parent, child, front]);
	assert.deepEqual(visible({ x: -50, y: -50, width: 900, height: 900 }), [parent, child, sibling, front]);
	assert.equal(scene.hit({ x: 620, y: 22 }, true, false), sibling);
	assert.equal(roots[0], parent);
	assert.equal(parent.children.length, 2);
	const moved = { ...parent, x: 1100 };
	scene.update([moved, front], '2');
	assert.deepEqual(visible(), [front]);
	const composite = [moved, { ...front, blendMode: 'plus-darker' as const }];
	scene.update(composite, '3');
	assert.equal(scene.requiresFullSvg, true);
	assert.equal(scene.draw(area), undefined);
	scene.update(roots, '4');
	assert.deepEqual(visible(), [parent, child, front]);
});

test('Moved paths keep their local hit contours and refresh stroke and scale changes', () => {
	using scene = new WasmCanvasScene();
	const node = (x: number) => ({ x, y: .5, incoming: { x, y: .5 }, outgoing: { x, y: .5 } });
	const path = { ...box, x: 0, y: 0, rotation: 0, width: 100, height: 100, kind: 'path', nodes: [node(0), node(1)], closed: false, strokeWidth: 2 } as const;
	const moved = { ...path, x: 300 };
	scene.update([path], '1');
	scene.update([moved], '1');
	assert.equal(scene.hit({ x: 310, y: 50 }, false, false), moved);
	assert.equal(scene.hit({ x: 10, y: 50 }, false, false), undefined);
	assert.equal(scene.hit({ x: 310, y: 62 }, false, false), undefined);
	assert.equal(scene.draw({ x: 10, y: 40, width: 10, height: 20 })!.rows.length, 0);
	const wide = { ...moved, strokeWidth: 30 };
	scene.update([wide], '2');
	assert.equal(scene.hit({ x: 310, y: 62 }, false, false), wide);
	const scaled = { ...wide, width: 200 };
	scene.update([scaled], '3');
	assert.equal(scene.hit({ x: 470, y: 62 }, false, false), scaled);
});
