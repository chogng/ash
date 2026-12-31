import fixture from '../../../crates/canvas/tests/fixtures/rotated-frame.json';
import { mapCanvasShapes } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasShapes.ts';
import { resolveCanvasConnectors } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasConnectors.ts';
import { CanvasModel } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasModel.ts';
import { WasmCanvasScene, hitTestCanvasShapes } from '../../../src/ash/sessions/contrib/canvasEditor/common/engine/wasmCanvasScene.ts';
import { renderCanvasShape } from '../../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasSvgRenderer.ts';
import { canvasKinds, canvasModes } from '../../../src/ash/sessions/contrib/canvasEditor/common/canvasKinds.ts';
import { parseCanvasDocument, serializeCanvasDocument } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts';
import { DocumentCommands } from '../../../src/ash/sessions/contrib/canvasEditor/common/commands/documentCommands.ts';
import { clearCanvasTextMeasurements, measureCanvasText } from '../../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasTextRendering.ts';
import { featureInput, workloads } from './workloads.mjs';

const template = parseCanvasDocument(JSON.stringify(fixture));
const [frame] = template.shapes;
const [rectangle] = frame.children;

function input(kind, size) {
	const children = Array.from({ length: size }, (_, i) => i === 0 ? rectangle : {
		...rectangle, id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'),
		x: 96 + (i % 100) * 24, y: Math.floor(i / 100) * 24,
	});
	return serializeCanvasDocument({ ...template, mode: canvasModes[kind], shapes: [{ ...frame, width: 2500, height: 2500, children }] });
}

// Measure the live model, including host resolution and WASM crossings, after module warmup.
// Open includes the model's lookup table and (where present) the pane's picking index.
function measure(kind, initial, ts) {
	const start = performance.now();
	const document = ts ? new ts.ExistingDocument(kind, initial) : new CanvasModel(canvasModes[kind]);
	if (!ts) document.replace(parseCanvasDocument(initial));
	using scene = ts ? undefined : new WasmCanvasScene();
	try {
		const roots = document.value.shapes;
		const entries = document.shapeEntries;
		const target = entries[1];
		const shapes = [target.shape];
		scene?.update(roots, document.version);
		const opened = performance.now();
		// Sample back, middle and front objects. Validate IDs outside the timed region.
		const probes = Array.from({ length: 100 }, (_, i) => entries[1 + Math.round((entries.length - 2) * i / 99)]);
		const points = probes.map(({ world }) => ({ x: world.x + world.width / 2, y: world.y + world.height / 2 }));
		const picking = performance.now();
		const hits = points.map(point => ts ? ts.hitTestCanvasShapes(roots, point) : scene.hit(point, false, false));
		const picked = performance.now();
		if (hits.some((shape, i) => shape !== probes[i].shape)) throw new Error('Picking diverged');
		const delta = { x: 12, y: 0 };
		const version = document.version;
		if (scene && !scene.beginDrag(version, shapes)) throw new Error('Cannot start drag');
		const moving = performance.now();
		const previews = Array.from({ length: 1000 }, () => {
			if (scene) return scene.preview(version, shapes, delta)[0];
			const local = ts.canvasParentDelta(target, delta);
			return { ...target.shape, x: target.shape.x + local.x, y: target.shape.y + local.y };
		});
		const movedAt = performance.now();
		if (previews.some(shape => shape.x !== 20 || shape.y !== 18)) throw new Error('Gesture diverged');
		const preview = [{ ...roots[0], children: [previews[0], ...roots[0].children.slice(1)] }];
		const projectedAt = performance.now();
		const placed = scene ? scene.update(preview, version) : ts.getCanvasShapeEntries(preview);
		const projected = performance.now();
		if (placed[1].world.x !== target.world.x + 12) throw new Error('Stale projection');
		if (scene && !scene.endDrag(version)) throw new Error('Expired drag');
		const commit = performance.now();
		const Commands = ts ? ts.DocumentCommands : DocumentCommands;
		new Commands(document).updateShapes([previews[0]]);
		const moved = document.serialized;
		const gesture = performance.now();
		document.undo();
		const undone = document.serialized;
		const restored = performance.now();
		if (undone !== initial) throw new Error('Undo diverged');
		const edits = [{ type: 'update', id: rectangle.id, fields: { y: 18 } }];
		const plan = performance.now();
		if (ts) document.apply(document.version, edits);
		else {
			using write = document.prepareToolEdit(document.version, kind, edits, new Map());
			document.commitEdit(write);
		}
		const edited = document.serialized;
		const end = performance.now();
		if (moved !== edited || !moved.includes('"y": 18,')) throw new Error('Editor and tool diverged');
		return {
			moved, open: opened - start, hit100: picked - picking, drag1000: movedAt - moving, projection: projected - projectedAt,
			commit: gesture - commit, undo: restored - gesture, tool: end - plan
		};
	} finally {
		document.dispose();
	}
}

function measureFeature(initial, ts) {
	const engine = ts ?? { CanvasModel, parseCanvasDocument, DocumentCommands, measureCanvasText, clearCanvasTextMeasurements };
	engine.clearCanvasTextMeasurements();
	const start = performance.now();
	using document = new engine.CanvasModel(canvasModes.design, engine.measureCanvasText);
	document.replace(engine.parseCanvasDocument(initial));
	using scene = ts ? undefined : new WasmCanvasScene();
	const roots = document.value.shapes;
	const entries = document.shapeEntries;
	scene?.update(roots, document.version);
	const opened = performance.now();
	const slot = entries.findIndex(entry => !entry.shape.children);
	const target = entries[slot];
	const picks = {};
	if (target.shape.kind === 'path') {
		// Probe the frontmost path away from its hole. Include the first
		// request for precise geometry as well as a repeat on the same pane.
		const top = entries.at(-1);
		const { x, y, width, height } = top.world;
		const point = { x: x + width / 2, y: y + height / 2 + width / 4 };
		for (const key of ['firstHit', 'repeatHit']) {
			const picking = performance.now();
			const hit = scene ? scene.hit(point, false, false) : ts.hitTestCanvasShapes(roots, point);
			picks[key] = performance.now() - picking;
			if (hit !== top.shape) throw new Error('Curve picking diverged');
		}
	}
	const shapes = [target.shape];
	const version = document.version;
	if (scene && !scene.beginDrag(version, shapes)) throw new Error('Cannot start drag');
	const moving = performance.now();
	const previews = Array.from({ length: 1000 }, (_, i) => {
		const delta = { x: (i + 1) * 12 / 1000, y: 0 };
		if (scene) return scene.preview(version, shapes, delta)[0];
		const local = ts.canvasParentDelta(target, delta);
		return { ...target.shape, x: target.shape.x + local.x, y: target.shape.y + local.y };
	});
	const movedAt = performance.now();
	if (previews.some(({ x, y }, i) => !(Math.abs(x - 20) < 1e-8 && Math.abs(y - (30 - (i + 1) * 12 / 1000)) < 1e-8))) throw new Error('Gesture diverged');
	const last = previews.at(-1);
	const replaceFirst = siblings => {
		const [first, ...rest] = siblings;
		return [first.children ? { ...first, children: replaceFirst(first.children) } : last, ...rest];
	};
	const preview = replaceFirst(roots);
	const projectedAt = performance.now();
	const placed = scene ? scene.update(preview, version) : ts.getCanvasShapeEntries(preview);
	const projected = performance.now();
	if (placed[slot].shape !== last || !(Math.abs(placed[slot].world.x - target.world.x - 12) < 1e-8 && Math.abs(placed[slot].world.y - target.world.y) < 1e-8)) throw new Error('Stale projection');
	if (scene && !scene.endDrag(version)) throw new Error('Expired drag');
	const commit = performance.now();
	new engine.DocumentCommands(document).updateShapes([last]);
	const moved = document.serialized;
	const gesture = performance.now();
	document.undo();
	const undone = document.serialized;
	const restored = performance.now();
	if (undone !== initial || moved === initial) throw new Error('Edit or undo diverged');
	const saved = JSON.parse(moved);
	const layer = saved.artifacts[saved.artifactOrder[0]].objects[target.shape.id];
	if (layer.x !== last.x || layer.y !== last.y) throw new Error('Commit diverged from preview');
	return { moved, open: opened - start, drag1000: movedAt - moving, projection: projected - projectedAt, commit: gesture - commit, undo: restored - gesture, ...picks };
}

// Exercise the working copy's saved-state policy separately. Both older
// engines captured the serialized manifest on open and compared it on edits.
// Include a real export so deferring that work cannot hide its cost.
function measureSaved(initial, ts) {
	const engine = ts ?? { CanvasModel, parseCanvasDocument, DocumentCommands, measureCanvasText, clearCanvasTextMeasurements };
	engine.clearCanvasTextMeasurements();
	const start = performance.now();
	using document = new engine.CanvasModel(canvasModes.design, engine.measureCanvasText);
	document.replace(engine.parseCanvasDocument(initial));
	using saved = document.checkpoint?.();
	const content = saved ? undefined : document.serialized;
	const dirty = () => saved ? !saved.matches() : document.serialized !== content;
	using scene = ts ? undefined : new WasmCanvasScene();
	const target = document.shapeEntries.find(entry => !entry.shape.children).shape;
	scene?.update(document.value.shapes, document.version);
	if (dirty()) throw new Error('Opened file is dirty');
	const opened = performance.now();
	new engine.DocumentCommands(document).updateShapes([{ ...target, y: 18 }]);
	if (!dirty()) throw new Error('Edit was lost');
	const edited = performance.now();
	const moved = document.serialized;
	const exported = performance.now();
	document.undo();
	if (dirty()) throw new Error('Undo did not restore the checkpoint');
	const undone = performance.now();
	if (document.serialized !== initial || moved === initial) throw new Error('Saved bytes diverged');
	return { moved, open: opened - start, edit: edited - opened, firstExport: exported - edited, throughExport: exported - start, undo: undone - exported };
}

export function compare(size, rounds, baseline, features = false, saved = false) {
	const results = [];
	for (const kind of features ? workloads : canvasKinds) {
		const initial = features ? featureInput(kind, size, template) : input(kind, size);
		const engines = baseline ? ['P0 TS', 'Rust/WASM'] : ['Rust/WASM'];
		const samples = new Map(engines.map(name => [name, []]));
		for (let i = 0; i <= rounds; i++) {
			let expected;
			for (const name of engines.reverse()) {
				const ts = name === 'P0 TS' ? baseline : undefined;
				const { moved, ...times } = saved ? measureSaved(initial, ts) : features ? measureFeature(initial, ts) : measure(kind, initial, ts);
				if (expected && expected !== moved) throw new Error('Saved bytes differ from P0');
				expected = moved;
				if (i) samples.get(name).push(times);
			}
		}
		for (const [engine, times] of samples) {
			const median = key => times.map(row => row[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3);
			results.push({ kind, engine, size, rounds, ...Object.fromEntries(Object.keys(times[0]).map(key => [key, median(key)])) });
		}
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

// Include the widget's immutable tree projection and the Rust scene update
// on every pointer move. The existing drag1000 column isolates sampling.
export function compareGesture(rounds) {
	return ['rectangles', ...workloads].map(kind => {
		const size = kind === 'rectangles' ? 10000 : 500;
		const initial = kind === 'rectangles' ? input('design', size) : featureInput(kind, size, template);
		const samples = [];
		for (let i = 0; i <= rounds; i++) {
			using model = new CanvasModel(canvasModes.design, measureCanvasText);
			model.replace(parseCanvasDocument(initial));
			using scene = new WasmCanvasScene();
			const roots = model.value.shapes, version = model.version;
			const entries = scene.update(roots, version);
			const slot = entries.findIndex(entry => !entry.shape.children);
			const target = entries[slot], shapes = [target.shape];
			const start = performance.now();
			if (!scene.beginDrag(version, shapes)) throw new Error('Cannot start drag');
			let last;
			for (let j = 1; j <= 120; j++) {
				const [moved] = scene.preview(version, shapes, { x: j / 10, y: 0 });
				const preview = scene.previewRoots(roots, moved)
					?? resolveCanvasConnectors(mapCanvasShapes(roots, shape => shape.id === moved.id ? moved : shape));
				last = scene.update(preview, version)[slot];
				if (last.shape !== moved) throw new Error('Stale drag projection');
			}
			const elapsed = performance.now() - start;
			if (Math.abs(last.world.x - target.world.x - 12) > 1e-8 || !scene.endDrag(version)) throw new Error('Gesture diverged');
			if (i) samples.push(elapsed);
		}
		return { kind, size, rounds, gesture120: samples.sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3) };
	});
}
