import { canvasPathGeometry } from '../../common/model/canvasVector.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { cubicBezierPoint } from '../../common/canvasBezier.js';
import { canvasBounds, snapCanvasAngle, splitCubicBezier, polygonWinding, projectToSegment, resizeCanvasFrame, toCanvasLocal, CanvasViewport } from '../../common/canvasGeometry.js';

const close = (actual: number, expected: number): void => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('Canvas geometry converts a rotated world corner to frame-local coordinates', () => {
	const point = toCanvasLocal({ x: 10, y: 20, width: 40, height: 20, rotation: 90 }, { x: 40, y: 10 });
	close(point.x, 0);
	close(point.y, 0);
});

test('Canvas geometry encloses rotated frames and preserves the empty-surface bounds', () => {
	const bounds = canvasBounds([{ x: 0, y: 0, width: 40, height: 20, rotation: 90 }]);
	close(bounds.x, 10);
	close(bounds.y, -10);
	close(bounds.width, 20);
	close(bounds.height, 40);
	assert.deepEqual(canvasBounds([]), { x: 0, y: 0, width: 1, height: 1 });
});

test('Canvas bounds stay finite for large scenes without spreading coordinates onto the call stack', () => {
	const frame = { x: -10, y: 3, width: 10, height: 20, rotation: 0 };
	const shapes = Array(50000).fill(frame);
	shapes.push({ ...frame, x: 500, y: 100 });
	assert.deepEqual(canvasBounds(shapes), { x: -10, y: 3, width: 520, height: 117 });
});

test('Canvas path frames enclose pen handles and keep straight segments editable', () => {
	const node = { x: 0, y: 0, incoming: { x: -10, y: 5 }, outgoing: { x: 10, y: -5 }, mirroring: 'angle' as const };
	const path = canvasPathGeometry([node, { x: 30, y: 0 }]);
	assert.deepEqual(path.nodes[0], { x: .25, y: .5, incoming: { x: 0, y: 1 }, outgoing: { x: .5, y: 0 }, mirroring: 'angle' });
	assert.deepEqual(path.nodes[1].incoming, { x: 1, y: .5 });
	assert.equal(canvasPathGeometry([{ x: 42, y: 10 }, { x: 42, y: 20 }]).width, 1);
});

test('Canvas handle snapping preserves length in document space and supports finer gradient angles', () => {
	const origin = { x: 0, y: 0 };
	const point = snapCanvasAngle(origin, { x: .4, y: .6 }, { width: 200, height: 100 });
	assert.ok(Math.abs(point.x * 200 - point.y * 100) < 1e-9);
	assert.ok(Math.abs(Math.hypot(point.x * 200, point.y * 100) - 100) < 1e-9);
	const gradient = snapCanvasAngle(origin, { x: 10, y: 3 }, undefined, Math.PI / 12);
	assert.ok(Math.abs(Math.atan2(gradient.y, gradient.x) - Math.PI / 12) < 1e-9);
});

test('Canvas corner resizing preserves the opposite rotated corner and can lock the aspect ratio', () => {
	const frame = { x: 10, y: 20, width: 40, height: 20, rotation: 90 };
	const resized = resizeCanvasFrame(frame, { x: 1, y: 1 }, { x: -4, y: 20 }, true);
	close(resized.width, 60);
	close(resized.height, 30);
	const anchor = toCanvasLocal({ ...frame, ...resized }, { x: 40, y: 10 });
	close(anchor.x, 0);
	close(anchor.y, 0);
});

test('Canvas corner resizing keeps dimensions positive when dragged past the anchor', () => {
	const frame = { x: 10, y: 20, width: 40, height: 20, rotation: 0 };
	assert.deepEqual(resizeCanvasFrame(frame, { x: -1, y: -1 }, { x: 55, y: 30 }, false), { x: 49, y: 39, width: 1, height: 1 });
});

test('Canvas cubic sampling preserves endpoints and the curve midpoint', () => {
	const start = { x: 0, y: 0 }, outgoing = { x: 0, y: 10 }, incoming = { x: 10, y: 10 }, end = { x: 10, y: 0 };
	assert.deepEqual(cubicBezierPoint(start, outgoing, incoming, end, 0), start);
	assert.deepEqual(cubicBezierPoint(start, outgoing, incoming, end, 1), end);
	assert.deepEqual(cubicBezierPoint(start, outgoing, incoming, end, .5), { x: 5, y: 7.5 });
	const [left, right] = splitCubicBezier(start, outgoing, incoming, end, .3);
	for (const t of [0, .1, .3, .55, 1]) {
		const expected = cubicBezierPoint(start, outgoing, incoming, end, t);
		const actual = t <= .3 ? cubicBezierPoint(...left, t / .3) : cubicBezierPoint(...right, (t - .3) / .7);
		close(actual.x, expected.x);
		close(actual.y, expected.y);
	}
});

test('Segment projection clamps to endpoints and treats a zero-length segment as a point', () => {
	const a = { x: 0, y: 0 }, b = { x: 4, y: 0 };
	assert.deepEqual(projectToSegment({ x: 2, y: 3 }, a, b), { t: .5, distance: 3 });
	assert.deepEqual(projectToSegment({ x: -2, y: 0 }, a, b), { t: 0, distance: 2 });
	assert.deepEqual(projectToSegment({ x: 7, y: 4 }, a, b), { t: 1, distance: 5 });
	assert.deepEqual(projectToSegment({ x: 3, y: 4 }, a, a), { t: 0, distance: 5 });
});

test('Polygon winding accounts for reversed paths, repeated vertices and implicit closing edges', () => {
	const square = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }];
	const center = { x: 1, y: 1 };
	assert.equal(polygonWinding(square, center), 1);
	assert.equal(polygonWinding([...square, square[0]], center), 1);
	assert.equal(polygonWinding([...square, ...square], center), 2);
	assert.equal(polygonWinding(square, { x: -1, y: 1 }), 0);
	assert.equal(polygonWinding([...square].reverse(), center), -1);
	assert.equal(polygonWinding([], center), 0);
});

test('Canvas viewport keeps a fractional world point fixed across pan and zoom', () => {
	const camera = new CanvasViewport();
	camera.panBy(123.5, -77.25);
	const point = { x: 211.25, y: 33.5 };
	const world = camera.toWorld(point);
	camera.zoomAt(point, 2);
	assert.deepEqual(camera.toWorld(point), world);
	camera.zoomAt(point, 100);
	assert.equal(camera.scale, 4);
	camera.zoomAt(point, 0.0001);
	assert.equal(camera.scale, 0.2);
	camera.reset();
	assert.deepEqual(camera.toWorld(point), point);
});

test('Canvas viewport frames content with editor padding without magnifying small content', () => {
	const viewport = new CanvasViewport();
	viewport.fitBounds({ x: 100, y: 50, width: 200, height: 100 }, 400, 300, { x: 20, y: 30 });
	assert.equal(viewport.scale, 1);
	assert.deepEqual(viewport.toWorld({ x: 200, y: 150 }), { x: 200, y: 100 });
	viewport.fitBounds({ x: -100, y: -50, width: 2000, height: 1000 }, 500, 400, { x: 50, y: 50 });
	assert.equal(viewport.scale, .2);
	assert.deepEqual(viewport.toWorld({ x: 250, y: 200 }), { x: 900, y: 450 });
	assert.equal(2000 * viewport.scale, 400);
	viewport.fitBounds({ x: 0, y: 0, width: 10000, height: 10000 }, 500, 400, { x: 50, y: 50 });
	assert.equal(viewport.scale, .2);
});
