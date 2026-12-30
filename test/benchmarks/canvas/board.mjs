// Run this same harness on both revisions. Before CanvasBoard existed the
// editor reconciled its single root directly with renderCanvasShape.
import fixture from '../../../crates/canvas/tests/fixtures/rotated-frame.json';
import { CanvasModel } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasModel.ts';
import { WasmCanvasScene } from '../../../src/ash/sessions/contrib/canvasEditor/common/engine/wasmCanvasScene.ts';
import { parseCanvasDocument } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts';
import { DocumentCommands } from '../../../src/ash/sessions/contrib/canvasEditor/common/commands/documentCommands.ts';
import { renderCanvasShape, exportCanvasSvg } from '../../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasSvgRenderer.ts';
import { featureInput } from './workloads.mjs';

const Board = HAS_BOARD ? (await import('../../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasBoard.ts')).CanvasBoard : undefined;
const width = 1280, height = 720;
const text = featureInput('paths', 500, parseCanvasDocument(JSON.stringify(fixture)));
document.body.style.cssText = 'margin:0;overflow:hidden;background:#ddd';

function open(fit, legacy = false) {
	const start = performance.now();
	const model = new CanvasModel();
	model.replace(parseCanvasDocument(text));
	const scene = new WasmCanvasScene();
	const roots = model.value.shapes, [frame] = roots;
	const entries = model.shapeEntries;
	scene.update(roots, model.version);
	const ready = performance.now();
	const zoom = fit ? Math.min(width / frame.height, height / frame.width) : 1;
	const view = { x: frame.x + (frame.width - width / zoom) / 2, y: frame.y + (frame.height - height / zoom) / 2, width: width / zoom, height: height / zoom };
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.style.cssText = 'position:absolute;width:1px;height:1px;overflow:visible;transform-origin:0 0';
	const board = Board && !legacy ? new Board(svg, scene) : undefined;
	const images = new Map(), retained = new WeakMap();
	function render(shapes) {
		svg.style.transform = `translate(${-view.x * zoom}px,${-view.y * zoom}px) scale(${zoom})`;
		if (board) board.render(shapes, images, view, zoom);
		else {
			const old = svg.firstElementChild;
			const element = renderCanvasShape(shapes[0], old, images, [], retained);
			if (old !== element) svg.replaceChildren(element);
		}
	}
	render(roots);
	const built = performance.now();
	document.body.append(svg);
	const bounds = svg.getBBox();
	const end = performance.now();
	if (!bounds.width || board && (!svg.querySelector('canvas') || svg.querySelector('path'))) throw new Error('Missing board or unexpected SVG path');
	const target = entries[276];
	const version = model.version;
	const refresh = shapes => {
		scene.update(shapes, model.version);
		render(shapes);
		svg.getBBox();
	};
	const counts = { model: ready - start, draw: built - ready, layout: end - built, open: end - start };
	return {
		counts, svg, scene, model, roots, view, zoom, target,
		pan(dx, dy) { view.x += dx / zoom; view.y += dy / zoom; refresh(roots); },
		preview() {
			if (!scene.beginDrag(version, [target.shape])) throw new Error('Invalid drag');
			const [moved] = scene.preview(version, [target.shape], { x: 12, y: 0 });
			const children = frame.children.slice();
			children[275] = moved;
			refresh([{ ...frame, children }]);
			if (!scene.endDrag(version)) throw new Error('Stale drag');
			return moved;
		},
		commit(moved) { new DocumentCommands(model).updateShapes([moved]); refresh(model.value.shapes); return model.serialized; },
		undo() { model.undo(); refresh(model.value.shapes); return model.serialized; },
		dispose() { svg.remove(); model.dispose(); scene.dispose(); },
	};
}

export function compareBoard(rounds) {
	const rows = [];
	for (const fit of [false, true]) {
		const timings = [];
		for (let i = 0; i <= rounds; i++) {
			const run = open(fit);
			try {
				const start = performance.now();
				run.pan(8, 0);
				const small = performance.now();
				run.pan(0, 96);
				const large = performance.now();
				const moved = run.preview();
				const preview = performance.now();
				const edited = run.commit(moved);
				const commit = performance.now();
				const undone = run.undo();
				const undo = performance.now();
				if (edited === text || undone !== text) throw new Error('Edit round trip failed');
				if (i) timings.push({ ...run.counts, pan8: small - start, pan96: large - small, preview: preview - large, commit: commit - preview, undo: undo - commit });
			} finally { run.dispose(); }
		}
		const median = key => +timings.map(t => t[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3);
		rows.push({ renderer: Board ? 'board' : 'svg', fit, ...Object.fromEntries(Object.keys(timings[0]).map(k => [k, median(k)])) });
	}
	return rows;
}

// Run outside timed samples. Screenshots cover the real HTML/SVG compositor,
// including the rotated parent clip. SVG serialization omits canvas pixels.
let active, moved;
export function showBoard(fit, legacy, action) {
	if (action === 'open') {
		active?.dispose();
		active = open(fit, legacy);
		const { scene, roots, view, model } = active;
		const count = scene.paintShapes?.(view)[0].children.length ?? 500;
		if (fit && count !== 500 || Board && !fit && count >= 500) throw new Error('Wrong culling result ' + count);
		const first = model.shapeEntries[1].world;
		if (scene.hit({ x: first.x + first.width / 2, y: first.y + first.height / 2 + first.width / 4 }, false, false) !== roots[0].children[0]) throw new Error('Offscreen hit lost');
		const svg = exportCanvasSvg(model.value);
		if (svg.includes('canvas>') || svg.split('<path ').length !== 501) throw new Error('Export was culled');
		return count;
	}
	if (action === 'pan') active.pan(0, 96);
	if (action === 'preview') moved = active.preview();
	if (action === 'commit') active.commit(moved);
	if (action === 'undo') active.undo();
	if (action === 'close') { active.dispose(); active = undefined; }
}

export async function difference([a, b]) {
	const decode = async encoded => {
		const blob = new Blob([Uint8Array.fromBase64(encoded)], { type: 'image/png' });
		const bitmap = await createImageBitmap(blob);
		const ctx = new OffscreenCanvas(width, height).getContext('2d');
		ctx.drawImage(bitmap, 0, 0);
		bitmap.close();
		return ctx.getImageData(0, 0, width, height).data;
	};
	const [x, y] = await Promise.all([decode(a), decode(b)]);
	let ink = 0, other = 0, error = 0, large = 0;
	for (let i = 0; i < x.length; i += 4) {
		if (x[i] < 100) ink++;
		if (y[i] < 100) other++;
		const delta = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
		error += delta;
		if (delta > 128) large++;
	}
	const mean = +(error / (width * height)).toFixed(4);
	if (!ink || !other || mean > 0.25 || large > 12) throw new Error('Render mismatch ' + JSON.stringify({ ink, other, mean, large }));
	return { ink, other, mean, large };
}

export function verifyIncremental() {
	const constructor = window.Path2D, context = CanvasRenderingContext2D.prototype, original = context.fill;
	let builds = 0, fills = 0, run;
	try {
		window.Path2D = class extends constructor {
			constructor(...args) { super(...args); builds++; }
		};
		context.fill = function (...args) { fills++; return original.apply(this, args); };
		run = open(true);
		if (builds !== 500 || fills !== 500) throw new Error('Unexpected initial batch');
		builds = fills = 0;
		run.pan(8, 0);
		run.pan(0, 96);
		if (builds || fills) throw new Error('Complete backing store was redrawn');
		run.preview();
		if (builds || fills < 1 || fills > 4) throw new Error('Unbounded drag work ' + JSON.stringify({ builds, fills }));
		return { dragBuilds: builds, dragFills: fills };
	} finally {
		run?.dispose();
		window.Path2D = constructor;
		context.fill = original;
	}
}

export function showMixed(legacy) {
	active?.dispose();
	const scene = new WasmCanvasScene();
	const [frame] = parseCanvasDocument(text).shapes;
	const [curve, second, third, fourth] = frame.children;
	const children = [
		{ ...curve, x: -60, fill: '#b3252788', rotation: 13 },
		{ ...second, x: 75, y: 60, fill: '#008080' },
		{ ...third, kind: 'rectangle', x: 70, y: 50, width: 80, height: 100, fill: '#ff8000' },
		{ ...fourth, x: 90, y: 10, strokeWidth: 5, stroke: '#8144ac', dashArray: [13, 6], strokeCap: 'round', closed: false, subpaths: undefined },
		{ ...curve, id: 'fancy', x: 170, y: 10, strokeAlignment: 'inside', fill: '#a04090', stroke: '#101010' },
	];
	const group = { ...frame, id: 'group', kind: 'group', x: 80, y: 60, rotation: -20, width: 480, height: 300, contentWidth: 320, contentHeight: 200, children };
	const shapes = [{ ...frame, x: 160, y: 100, width: 520, height: 320, rotation: 38, children: [group] }];
	scene.update(shapes, '1');
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	if (legacy) svg.append(renderCanvasShape(shapes[0]));
	else {
		new Board(svg, scene).render(shapes, new Map(), { x: 0, y: 0, width, height }, 1);
		if (svg.querySelectorAll('canvas').length !== 2 || !svg.querySelector('clipPath')) throw new Error('Lost mixed paint order or SVG fallback');
	}
	document.body.append(svg);
	scene.dispose();
	active = { dispose: () => svg.remove() };
}
