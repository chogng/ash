import fixture from '../../../crates/canvas/tests/fixtures/rotated-frame.json';
import { CanvasModel } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasModel.ts';
import { WasmCanvasScene } from '../../../src/ash/sessions/contrib/canvasEditor/common/engine/wasmCanvasScene.ts';
import { parseCanvasDocument, readCanvasPlan } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts';
import { renderCanvasShape } from '../../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasSvgRenderer.ts';
import { canvasPathData, canvasPathStrokeContours } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasVector.ts';
import { featureInput } from './workloads.mjs';

const width = 1280, height = 720;

// A derived, in-memory cache of this fixture only. Reopen through the real
// validator, writer and scene. Cache construction is measured separately.
function pack(input) {
	const file = JSON.parse(input);
	const objects = file.artifacts[file.artifactOrder[0]].objects;
	const values = [];
	for (const path of Object.values(objects)) {
		if (path.kind !== 'path') continue;
		for (const contour of [path, ...path.subpaths]) {
			for (const { x, y, incoming, outgoing } of contour.nodes) values.push(x, y, incoming.x, incoming.y, outgoing.x, outgoing.y);
			contour.nodes = contour.nodes.length;
		}
	}
	return { header: JSON.stringify(file), controls: Float64Array.from(values) };
}

function unpack({ header, controls }) {
	const file = JSON.parse(header);
	const objects = file.artifacts[file.artifactOrder[0]].objects;
	let i = 0;
	for (const path of Object.values(objects)) {
		if (path.kind !== 'path') continue;
		for (const contour of [path, ...path.subpaths]) {
			const nodes = new Array(contour.nodes);
			for (let j = 0; j < nodes.length; j++) {
				nodes[j] = {
					x: controls[i++], y: controls[i++],
					incoming: { x: controls[i++], y: controls[i++] },
					outgoing: { x: controls[i++], y: controls[i++] },
				};
			}
			contour.nodes = nodes;
		}
	}
	if (i !== controls.length) throw new Error('Bad control count');
	return readCanvasPlan(file);
}

// Only valid for this single 90-degree frame, its inset paths and their
// centered strokes. Keep the full document, editor and picking index live.
function draw(root, entries, viewport, crop) {
	const { x, y, w, h } = viewport;
	const frame = crop ? {
		...root,
		children: root.children.filter((shape, i) => {
			const { world } = entries[i + 1];
			if (world.id !== shape.id || world.rotation !== 90) throw new Error('Unexpected path transform');
			const cx = world.x + world.width / 2, cy = world.y + world.height / 2;
			const rx = world.height / 2 + 8, ry = world.width / 2 + 8;
			return cx + rx >= x && cx - rx <= x + w && cy + ry >= y && cy - ry <= y + h;
		}),
	} : root;
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', [x, y, w, h].join(' '));
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	svg.append(renderCanvasShape(frame, undefined, new Map(), [], new WeakMap()));
	return svg;
}

async function pixels(svg) {
	const image = new Image();
	const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
	try {
		image.src = url;
		await image.decode();
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d');
		ctx.drawImage(image, 0, 0);
		return ctx.getImageData(0, 0, width, height).data;
	} finally {
		URL.revokeObjectURL(url);
	}
}

function measure(scenario, input, viewport, baseline) {
	const ts = scenario.startsWith('P0 TS') ? baseline : undefined;
	const start = performance.now();
	using model = ts ? new ts.CanvasModel() : new CanvasModel();
	const data = scenario.startsWith('compact') ? unpack(input.cache)
		: scenario === 'warm projection' ? input.parsed : (ts ?? { parseCanvasDocument }).parseCanvasDocument(input.text);
	const parsed = performance.now();
	model.replace(data);
	using scene = ts ? undefined : new WasmCanvasScene();
	const entries = model.shapeEntries;
	scene?.update(model.value.shapes, model.version);
	const ready = performance.now();
	const svg = draw(model.value.shapes[0], entries, viewport, scenario.endsWith('viewport'));
	const built = performance.now();
	try {
		document.body.append(svg);
		const bounds = svg.getBBox();
		const end = performance.now();
		const count = svg.querySelectorAll('path').length;
		if (!count || !bounds.width || model.serialized !== input.text) throw new Error('Invalid projection or changed v2 bytes');
		return { svg, row: { paths: count, read: parsed - start, model: ready - start, svg: built - ready, layout: end - built, total: end - start } };
	} finally {
		svg.remove();
	}
}

// Separate construction from painting. Both Path2D variants use the same
// validated, closed contours. The numeric variant bypasses SVG path text.
function numericPath(shape, contours) {
	const path = new Path2D();
	const x = p => shape.x + p.x * shape.width;
	const y = p => shape.y + p.y * shape.height;
	for (const { nodes, closed } of contours) {
		if (!closed) throw new Error('Expected closed benchmark paths');
		path.moveTo(x(nodes[0]), y(nodes[0]));
		for (let i = 0; i < nodes.length; i++) {
			const a = nodes[i], b = nodes[(i + 1) % nodes.length];
			path.bezierCurveTo(x(a.outgoing), y(a.outgoing), x(b.incoming), y(b.incoming), x(b), y(b));
		}
		path.closePath();
	}
	return path;
}

function paint(frame, paths, viewport) {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	const s = width / viewport.w;
	// Apply the fixture's quarter turn about the frame center.
	ctx.setTransform(0, s, -s, 0, s * (frame.x + (frame.width + frame.height) / 2 - viewport.x),
		s * (frame.y + (frame.height - frame.width) / 2 - viewport.y));
	for (const [i, shape] of frame.children.entries()) {
		ctx.lineWidth = shape.strokeWidth;
		ctx.fill(paths[i], shape.fillRule);
		ctx.stroke(paths[i]);
	}
	return ctx.getImageData(0, 0, width, height).data;
}

function commands(frame, viewport, rounds) {
	const shapes = frame.children;
	const contours = shapes.map(canvasPathStrokeContours);
	const timings = [];
	let differences = 0;
	for (let i = 0; i <= rounds; i++) {
		const start = performance.now();
		const data = shapes.map((shape, j) => canvasPathData(contours[j], shape));
		const encoded = performance.now();
		const parsed = data.map(d => new Path2D(d));
		const decoded = performance.now();
		const paths = shapes.map((shape, j) => numericPath(shape, contours[j]));
		const finished = performance.now();
		if (i) {
			timings.push({ writePathText: encoded - start, parsePathText: decoded - encoded, numeric: finished - decoded });
		} else {
			const a = paint(frame, parsed, viewport), b = paint(frame, paths, viewport);
			if (!a.some(v => v)) throw new Error('Empty Path2D comparison');
			for (let j = 3; j < a.length; j += 4) if (a[j] !== b[j]) differences++;
		}
	}
	return { alphaPixelsChanged: differences, ...Object.fromEntries(Object.keys(timings[0]).map(key => [key, median(timings.map(row => row[key]))])) };
}

function median(values) {
	return +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3);
}

export async function compareOpen(size, rounds, baseline, fit) {
	const text = featureInput('paths', size, parseCanvasDocument(JSON.stringify(fixture)));
	const parsed = parseCanvasDocument(text);
	const input = { text, parsed, cache: pack(text) };
	const scenarios = ['v2', 'compact', 'warm projection', 'v2 viewport', 'compact viewport'];
	if (baseline) scenarios.push('P0 TS', 'P0 TS viewport');
	const samples = new Map(scenarios.map(name => [name, []]));
	const make = [];
	const [frame] = parsed.shapes;
	const scale = fit ? Math.min(width / frame.height, height / frame.width) : 1;
	const w = width / scale, h = height / scale;
	const viewport = { x: frame.x + (frame.width - w) / 2, y: frame.y + (frame.height - h) / 2, w, h };
	// Compare the actual raster at three pan positions before timing.
	for (const offset of [-241, 0, 347]) {
		const view = { ...viewport, x: viewport.x + offset };
		const reference = await pixels(measure('v2', input, view, baseline).svg);
		if (!reference.some((v, i) => i % 4 === 0 && v < 100)) throw new Error('Empty reference');
		for (const scenario of scenarios.slice(1)) {
			const actual = await pixels(measure(scenario, input, view, baseline).svg);
			if (actual.some((v, i) => v !== reference[i])) throw new Error('Pixels diverged for ' + scenario);
		}
	}
	for (let i = 0; i <= rounds; i++) {
		const start = performance.now();
		input.cache = pack(text);
		if (i) make.push(performance.now() - start);
		for (const scenario of scenarios.reverse()) {
			const { row } = measure(scenario, input, viewport, baseline);
			if (i) samples.get(scenario).push(row);
		}
	}
	const rows = Array.from(samples, ([scenario, timings]) => ({
		scenario, size, ...Object.fromEntries(Object.keys(timings[0]).map(k => [k, median(timings.map(row => row[k]))])),
	}));
	return { rows, commands: commands(frame, viewport, rounds), cache: { v2Bytes: text.length, headerBytes: input.cache.header.length, controlBytes: input.cache.controls.byteLength, build: median(make) } };
}
