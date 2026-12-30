import fixture from '../../../crates/canvas/tests/fixtures/rotated-frame.json';
import { CanvasModel } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasModel.ts';
import { WasmCanvasScene, hitTestCanvasShapes } from '../../../src/ash/sessions/contrib/canvasEditor/common/engine/wasmCanvasScene.ts';
import { renderCanvasShape } from '../../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasSvgRenderer.ts';
import { canvasKinds, canvasModes } from '../../../src/ash/sessions/contrib/canvasEditor/common/canvasKinds.ts';
import { parseCanvasDocument, serializeCanvasDocument } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts';
import { DocumentCommands } from '../../../src/ash/sessions/contrib/canvasEditor/common/commands/documentCommands.ts';

const template = parseCanvasDocument(JSON.stringify(fixture));
const [frame] = template.shapes;
const [rectangle] = frame.children;

function input(kind, size) {
	const children = Array.from({ length: size }, (_, i) => i === 0 ? rectangle : {
		...rectangle, id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'),
		x: (i % 100) * 24, y: Math.floor(i / 100) * 24,
	});
	return serializeCanvasDocument({ ...template, mode: canvasModes[kind], shapes: [{ ...frame, children }] });
}

function measure(kind, initial) {
	const start = performance.now();
	const document = new CanvasModel(canvasModes[kind]);
	document.replace(parseCanvasDocument(initial));
	const scene = new WasmCanvasScene();
	scene.update(document.value.shapes, document.version);
	const opened = performance.now();
	try {
		const shapes = [document.getShapeEntry(rectangle.id).shape];
		if (!scene.beginDrag(document.version, shapes)) throw new Error('Cannot start drag');
		const preview = scene.preview(document.version, shapes, { x: 12, y: 0 });
		if (!scene.endDrag(document.version)) throw new Error('Expired drag');
		new DocumentCommands(document).updateShapes(preview);
		const moved = document.serialized;
		const gesture = performance.now();
		document.undo(document.version);
		if (document.serialized !== initial) throw new Error('Undo diverged');
		const restored = performance.now();
		using write = document.prepareToolEdit(document.version, kind, [{ type: 'update', id: rectangle.id, fields: { y: 18 } }], new Map());
		document.commitEdit(write);
		const edited = document.serialized;
		const end = performance.now();
		if (moved !== edited || !moved.includes('"y": 18,')) throw new Error('Editor and tool diverged');
		return { open: opened - start, gesture: gesture - opened, tool: end - restored };
	} finally {
		scene.dispose();
		document.dispose();
	}
}

export async function compare(size, rounds) {
	const results = [];
	for (const kind of canvasKinds) {
		const initial = input(kind, size);
		measure(kind, initial);
		const times = Array.from({ length: rounds }, () => measure(kind, initial));
		const median = key => times.map(row => row[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(2);
		results.push({ kind, size, rounds, openMs: median('open'), gestureMs: median('gesture'), toolMs: median('tool') });
	}
	return results;
}

export async function compareScene(size) {
	const scene = new WasmCanvasScene();
	const [root] = parseCanvasDocument(input(canvasKinds[0], size)).shapes;
	const [target] = root.children;
	const retained = new WeakMap();
	const observer = new MutationObserver(() => { });
	try {
		scene.update([root], '1');
		const svg = renderCanvasShape(root, undefined, undefined, [], retained);
		const sibling = svg.lastElementChild;
		observer.observe(svg, { attributes: true, childList: true, subtree: true });
		if (!scene.beginDrag('1', [target])) throw new Error('Drag failed');
		const start = performance.now();
		const [moved] = scene.preview('1', [target], { x: 12, y: 0 });
		const preview = { ...root, children: [moved, ...root.children.slice(1)] };
		const entries = scene.update([preview], '1');
		const patched = renderCanvasShape(preview, svg, undefined, [], retained);
		const patchMs = performance.now() - start;
		const records = observer.takeRecords();
		const unrelated = records.filter(({ target }) => target !== svg && target !== svg.firstElementChild && target !== svg.children[1]);
		if (unrelated.length || patched.lastElementChild !== sibling) throw new Error('Unrelated SVG mutation');
		const { x, y, width, height } = entries[1].world;
		// The center overlaps another grid cell in the larger fixtures.
		const point = { x: x + width * .75, y: y + height / 2 };
		if (hitTestCanvasShapes([preview], point) !== moved || scene.hit(point, false, false) !== moved) throw new Error('Stale preview hit');
		if (!scene.endDrag('1')) throw new Error('Stale drag');
		const rebuild = performance.now();
		const full = renderCanvasShape(preview);
		const rebuildSvgMs = performance.now() - rebuild;
		if (!patched.isEqualNode(full)) throw new Error('Incremental SVG diverged');
		return { size, patchMs, rebuildSvgMs, mutations: records.length, unrelated: unrelated.length };
	} finally {
		observer.disconnect();
		scene.dispose();
	}
}
