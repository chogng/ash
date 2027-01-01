import fixture from '../../../crates/canvas/tests/fixtures/rotated-frame.json';
import { CanvasBoard } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/live/canvasBoard.ts';
import { CanvasLiveView } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/live/canvasLiveView.ts';
import { loadCanvasRenderer } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/canvasRenderer.ts';
import { measureCanvasText, renderCanvasText } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/text/canvasTextRendering.ts';
import { renderCanvasSnapshot } from '../../../src/ash/sessions/contrib/canvas/browser/export/canvasBitmapExport.ts';
import { stillShapes, stillView } from '../../fixtures/canvasStill.ts';
import { encodeCanvasBitmap } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/canvasMedia.ts';
import { renderCanvasStill } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/still/canvasRaster.ts';
import { documentFromShapes, parseCanvasDocument } from '../../../src/ash/sessions/contrib/canvas/common/model/canvasDocument.ts';
import { WasmCanvasScene } from '../../../src/ash/sessions/contrib/canvas/common/engine/wasmCanvasScene.ts';
import { featureInput, workloads } from './workloads.mjs';

function check(value, message) {
	if (!value) throw new Error(message);
}

function pane(width, height) {
	const scene = new WasmCanvasScene();
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	const live = new CanvasLiveView(document, render);
	const board = new CanvasBoard(svg, scene, live);
	const media = new Map();
	document.body.append(live.canvas, svg);
	let shapes = [], version = 0, zoom = 1, x = 0, background;
	function render() {
		board.render(shapes, media, { x, y: 0, width: width / zoom, height: height / zoom }, zoom, undefined, undefined, background);
	}
	return {
		svg, board, scene, media, canvas: live.canvas,
		show(next, color) {
			background = color;
			if (next !== shapes) scene.update(next, String(++version));
			shapes = next;
			render();
		},
		camera(scale, left) {
			zoom = scale;
			x = left;
			render();
		},
		async ready() {
			for (let i = 0; live.canvas.hidden && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 20));
			check(!live.canvas.hidden, 'Unexpected SVG fallback');
		},
		dispose() {
			live.dispose();
			scene.dispose();
			live.canvas.remove();
			svg.remove();
			check(!live.canvas.width, 'Live bitmap was retained');
		},
	};
}

const box = { kind: 'rectangle', id: 'box', x: 4, y: 4, width: 50, height: 49, fill: '#ff0000', rotation: 0 };

async function verifyMedia(view, pixel) {
	const source = document.createElement('canvas');
	source.width = source.height = 20;
	const context = source.getContext('2d');
	const image = { ...box, kind: 'image', assetVersionId: 'a', crop: { x: 0, y: 0, width: 1, height: 1 } };
	const shapes = [image];
	function setColor(color) {
		context.fillStyle = color;
		context.fillRect(0, 0, 20, 20);
		view.media.set('a', { url: source.toDataURL(), width: 20, height: 20 });
		view.show(shapes);
	}
	const decode = HTMLImageElement.prototype.decode;
	let attempts = 0;
	HTMLImageElement.prototype.decode = function () {
		return ++attempts === 1 ? Promise.reject(new Error('Transient decode failure')) : decode.call(this);
	};
	try {
		setColor('#00ff00');
		await view.ready();
		check(attempts === 2 && pixel() === '0,255,0,255', 'Failed to recover a transient decode failure');
		setColor('#ff0000');
		await view.ready();
		check(pixel() === '255,0,0,255', 'A reused image ID kept stale bytes');
		view.media.clear();
		view.show(shapes);
		check(view.canvas.hidden && !view.svg.querySelector('image'), 'Missing source kept stale bytes');
		setColor('#0000ff');
		view.show([box]);
		await view.ready();
		await new Promise(resolve => requestAnimationFrame(resolve));
		check(pixel() === '255,0,0,255', 'A stale decode restored a previous scene');

		let active = 0, peak = 0;
		HTMLImageElement.prototype.decode = async function () {
			peak = Math.max(peak, ++active);
			try { await decode.call(this); } finally { active--; }
		};
		const photos = Array.from({ length: 12 }, (_, i) => {
			const id = 'photo' + i;
			view.media.set(id, view.media.get('a'));
			return { ...image, id, x: 4 + i % 4 * 60, y: 4 + Math.floor(i / 4) * 55, assetVersionId: id };
		});
		view.show(photos);
		await view.ready();
		check(peak <= 4 && !active && pixel() === '0,0,255,255', 'Image decode concurrency exceeded the pane budget');
	} finally {
		HTMLImageElement.prototype.decode = decode;
	}
}

// Match the pinned bounds and scene used by the built-in media extension smoke.
export async function measureStill(rounds) {
	const start = performance.now();
	await loadCanvasRenderer();
	const activation = performance.now() - start;
	const timings = [];
	for (const scale of [1, 2, 4, 8]) {
		for (let i = 0; i < rounds; i++) {
			const elapsed = performance.now();
			const canvas = await renderCanvasStill(document, stillShapes, new Map(), stillView, scale, undefined, '#ffffff');
			try {
				const paint = performance.now() - elapsed;
				const png = await encodeCanvasBitmap(canvas);
				const web = performance.now() - elapsed;
				const { width, height } = canvas;
				check(png.length > 0, 'Empty PNG');
				const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data;
				const pixels = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', rgba)), n => n.toString(16).padStart(2, '0')).join('');
				timings.push({ width, height, web, paint, pixels });
			} finally {
				canvas.width = 0;
			}
		}
	}
	return { activation, timings };
}

async function verifyVectorProjection(view) {
	const node = (x, y) => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
	const square = (a, b) => [node(a, a), node(a, b), node(b, b), node(b, a)];
	const path = {
		...box, kind: 'path', x: 38, y: 42, width: 130, height: 84,
		strokeWidth: 5, stroke: '#113399', closed: true, nodes: square(0, 1), fillRule: 'evenodd'
	};
	const open = { ...path, closed: false, nodes: [{ ...node(0, .25), outgoing: { x: .3, y: 1 } }, node(1, .5)] };
	const uuid = i => '11223344-1234-4888-9555-1234567890' + (10 + i);
	const vertices = square(0, 1).map(({ x, y }) => ({ x, y }));
	const edges = vertices.map((v, i) => ({ id: uuid(i), start: i, end: (i + 1) % 4, outgoing: v, incoming: vertices[(i + 1) % 4] }));
	const key = edges.map(edge => edge.id).join(',');
	const graph = { ...path, closed: false, nodes: [], network: { vertices, edges, regionFills: { [key]: '#779933' } } };
	const samples = [
		{ ...path, strokeAlignment: 'outside', subpaths: [{ closed: true, nodes: square(.25, .75) }] },
		{ ...path, strokeAlignment: 'inside', nodes: path.nodes.map(n => ({ ...n, cornerRadius: 7 })), cornerSmoothing: .7 },
		{ ...open, nodes: open.nodes.map((n, i) => ({ ...n, endpoint: i ? 'triangle-arrow' : 'circle-arrow' })) },
		{ ...open, strokeCap: 'round', widthPoints: [{ id: uuid(6), contour: 0, position: .1, width: 1 }, { id: uuid(7), contour: 0, position: .85, width: 4 }] },
		graph, { ...graph, network: { ...graph.network, unfilledRegions: [key] } },
		{ ...graph, network: { vertices, edges: edges.slice(0, 2) }, strokeCap: 'round' },
	];
	for (const [i, shape] of samples.entries()) {
		const layers = [shape];
		view.show(layers);
		check(!view.canvas.hidden, 'Vector renderer failed at ' + i);
		const { width, height, style } = view.canvas;
		const bounds = { x: parseFloat(style.left), y: parseFloat(style.top), width, height };
		const original = await renderCanvasStill(document, layers, view.media, bounds, 1);
		try {
			const expected = original.getContext('2d').getImageData(0, 0, width, height).data;
			const actual = view.canvas.getContext('2d').getImageData(0, 0, width, height).data;
			check(expected.some(byte => byte), 'Empty reference drawing at ' + i);
			const at = actual.findIndex((byte, index) => byte !== expected[index]);
			check(at < 0, 'Vector projection mismatch at sample ' + i + ', channel ' + at + ' (' + actual[at] + ', ' + expected[at] + ')');
		} finally { original.width = 0; }
	}
}

async function verifyStillRouting() {
	const controller = new AbortController();
	const { signal } = controller;
	let opened = 0, closed = 0, decodes = 0, uploads = 0;
	const media = () => { decodes++; return new Map(); };
	const version = { id: 'visible-version', sha256: 'a'.repeat(64) };
	const hidden = { id: 'hidden-version', sha256: 'b'.repeat(64) };
	const assets = [{ versions: [version, hidden] }];
	const layer = {
		...box, kind: 'image', id: 'image', x: -120, y: -60, width: 512, height: 512, assetVersionId: version.id,
		crop: { x: 0, y: 0, width: 1, height: 1 }, comments: [{ body: 'private comment' }], interactions: [{ trigger: 'click' }]
	};
	const drawing = { ...documentFromShapes([layer, { ...layer, visible: false, id: 'hidden', assetVersionId: hidden.id }]), assets };
	const report = () => { };
	const native = {
		mediaSource: async asset => { check(asset === version, 'Opened a different image version'); uploads++; },
		stillProcessor: {
			async render({ width, height, source }, read, current, progress) {
				opened++;
				check(current === signal && progress === report, 'Lost cancellation or progress on handoff');
				check(width === 1024 && height === 1024 && source.format === 'png' && source.background === undefined, 'Wrong native PNG settings');
				check(source.viewWidth === 512 && source.viewHeight === 512 && source.root.children.length === 1, 'Invalid native drawing');
				const shape = source.root.children[0];
				check(shape.x === 0 && shape.y === 0 && !shape.interactions && !shape.comments, 'Editor state leaked to drawing');
				check(source.images.length === 1 && source.images[0].id === version.id, 'Hidden media crossed the boundary');
				await read(source.images[0].sha256);
				return { size: 1, async *stream() { yield Uint8Array.of(42); }, async dispose() { closed++; } };
			},
		},
	};
	const large = await renderCanvasSnapshot(document, drawing, media, { native, signal, report, transparent: true });
	check(large.bytes[0] === 42 && opened === 1 && closed === 1 && !decodes && uploads === 1, 'Still stream ownership failed');
	const small = await renderCanvasSnapshot(document, documentFromShapes([box]), media, { native, signal, report });
	check(small.bytes[0] === 137 && opened === 1 && decodes === 1, 'Small still did not stay local');
	const shapes = Array.from({ length: 255 }, (_, i) => ({ ...box, id: String(i) }));
	const frame = { ...box, kind: 'frame', clip: true, children: shapes };
	const page = { ...documentFromShapes([frame]), background: '#445566' };
	native.stillProcessor.render = async ({ source }) => {
		opened++;
		check(source.format === 'jpeg' && source.background === page.background, 'Wrong native JPEG settings');
		return undefined;
	};
	const fallback = await renderCanvasSnapshot(document, page, media, { native, signal, type: 'image/jpeg' });
	check(fallback.bytes[0] === 255 && opened === 2 && decodes === 2, 'Unavailable extension did not fall back once');
	const noImage = { ...drawing, assets: [] };
	await renderCanvasSnapshot(document, noImage, media, { native, signal }).then(
		() => check(false, 'Exported with an unknown image version'),
		error => check(error.message.includes('Missing still image version'), 'Unexpected image error'));
	controller.abort();
	await renderCanvasSnapshot(document, drawing, media, { native, signal }).then(
		() => check(false, 'Pre-cancelled export ran'),
		error => check(error.name === 'AbortError', 'Lost cancellation reason'));
	check(opened === 2 && decodes === 2, 'An invalid export allocated resources');
}

export async function verifyLive() {
	await verifyStillRouting();
	const view = pane(300, 200);
	try {
		view.show([box]);
		await view.ready();
		const context = view.canvas.getContext('2d');
		const pixel = () => context.getImageData(20 - parseFloat(view.canvas.style.left), 20 - parseFloat(view.canvas.style.top), 1, 1).data.join();
		for (const blendMode of ['multiply', 'screen']) {
			const shapes = [{ ...box, blendMode, opacity: 0.65 }];
			for (const background of ['#0000ff', '#ffffff', '#0000ff80']) {
				view.show(shapes, background);
				check(view.board.paintsBackground === (background === '#0000ff80'), 'Page alpha applied twice');
				const snapshot = await renderCanvasSnapshot(document, { ...documentFromShapes(shapes), background }, view.media, { margin: 16 });
				const image = await createImageBitmap(new Blob([snapshot.bytes], { type: 'image/png' }));
				const sample = document.createElement('canvas').getContext('2d');
				sample.drawImage(image, (20 - snapshot.bounds.x) * 2, (20 - snapshot.bounds.y) * 2, 1, 1, 0, 0, 1, 1);
				image.close();
				check(pixel() === sample.getImageData(0, 0, 1, 1).data.join(), 'PNG blend mismatch: ' + blendMode + ' ' + background);
			}
		}

		const tiny = { ...box, width: 12, height: 12 };
		const glass = { ...box, id: 'glass', x: 215, effects: [{ id: 'blur', type: 'background-blur', blur: 5 }] };
		view.show([tiny, glass], '#ffffff');
		const put = context.putImageData.bind(context);
		const renderer = (await loadCanvasRenderer()).bindings.CanvasEditorRenderer.prototype;
		const { place, update } = renderer;
		let damage, placements = 0, patches = 0;
		const layers = [{ ...tiny, x: tiny.x + 1 }, glass];
		try {
			context.putImageData = (image, x, y) => {
				damage = [image.width, image.height];
				put(image, x, y);
			};
			renderer.place = function (...args) {
				placements++;
				return place.apply(this, args);
			};
			renderer.update = function (json) {
				patches++;
				return update.call(this, json);
			};
			view.show(layers, '#ffffff');
		} finally {
			context.putImageData = put;
			renderer.place = place;
			renderer.update = update;
		}
		check(placements === 1 && !patches, 'A single visible placement sent a scene patch');
		check(damage?.join() === '15,14', 'A distant blur invalidated the viewport');
		const { width, height, style } = view.canvas;
		const full = await renderCanvasStill(document, layers, view.media, { x: parseFloat(style.left), y: parseFloat(style.top), width, height }, 1, undefined, '#ffffff');
		const expected = full.getContext('2d').getImageData(0, 0, width, height).data;
		check(context.getImageData(0, 0, 1, 1).data[3] === 0, 'Unpainted pixels hid the editor grid');
		const composite = document.createElement('canvas');
		composite.width = width;
		composite.height = height;
		const display = composite.getContext('2d');
		display.fillStyle = '#ffffff';
		display.fillRect(0, 0, width, height);
		display.drawImage(view.canvas, 0, 0);
		check(display.getImageData(0, 0, width, height).data.every((byte, i) => byte === expected[i]), 'Incremental pixels differ from a still');

		await verifyVectorProjection(view);
		const shape = { ...box, kind: 'text', fontFamily: 'Arial', fontSize: 24, text: 'ALPHA BETA GAMMA DELTA', width: 170, height: 80, lineHeight: 40, textAutoResize: 'height' };
		const size = measureCanvasText(shape, shape.width);
		const editor = renderCanvasText(document, shape, true);
		editor.style.width = shape.width + 'px';
		document.body.append(editor);
		try {
			const range = document.createRange();
			range.selectNodeContents(editor);
			check(range.toString() === shape.text && editor.querySelectorAll('br').length === 2, 'Soft wraps changed editable text');
			check(size.height === 120 && editor.offsetHeight === size.height, 'Editable and measured text heights differ');
			check(editor.style.fontFamily.includes('Ash Sans'), 'Editing did not select the bundled fallback');
			const result = await renderCanvasSnapshot(document, documentFromShapes([shape]), view.media, { margin: 16 });
			check(result.bounds.height === size.height + 32, 'Text is clipped in PNG');
			const rich = { ...shape, width: 65, text: 'ß🦀 ABC\n\u753b\u5e03\n', textCase: 'upper', textRuns: [{ start: 3, end: 7, style: { fontWeight: 600 } }] };
			const content = renderCanvasText(document, rich, true);
			range.selectNodeContents(content);
			check(range.toString() === rich.text, 'Rich soft wraps changed UTF-16 selection offsets');
		} finally {
			editor.remove();
		}
		// Context loss must restore complete SVG filters, even when the
		// live surface has already hidden itself before invalidation.
		const shadow = { ...box, effects: [{ type: 'drop-shadow', id: 'shadow', blur: 2, x: 3, y: 3, color: '#000000' }] };
		view.show([shadow]);
		view.canvas.dispatchEvent(new Event('contextlost'));
		check(view.canvas.hidden && view.svg.querySelector('filter'), 'Context loss kept an incomplete interaction target');
		view.canvas.dispatchEvent(new Event('contextrestored'));
		await view.ready();
		check(pixel() === '255,0,0,255', 'Lost content after context restoration');
		await verifyMedia(view, pixel);
		return { comparisons: 6, placements, patches, distantBlur: damage, textHeight: size.height, media: 'retry, swap, cancel' };
	} finally {
		view.dispose();
	}
}

function samples(rounds, run) {
	const times = [];
	for (let i = 0; i < rounds; i++) {
		const start = performance.now();
		run(i);
		times.push(performance.now() - start);
	}
	times.sort((a, b) => a - b);
	const percentile = p => +times[Math.ceil(p * rounds) - 1].toFixed(2);
	return { medianMs: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99) };
}

// Include scene updates, rasterization, bitmap uploads and DOM layout. WASM
// pages are a high-water mark for this module, not a process heap measurement.
export async function measureFirstLive() {
	const view = pane(800, 480);
	try {
		const shapes = Array.from({ length: 1000 }, (_, i) => ({
			...box, id: 'shape' + i, x: i % 40 * 19, y: Math.floor(i / 40) * 18, width: 14, height: 12,
		}));
		view.show(shapes);
		await loadCanvasRenderer();
		view.show(shapes);
		await view.ready();
		view.svg.getBoundingClientRect();
		check(view.scene.hit({ x: 2, y: 2 })?.id === 'shape0', 'Incorrect first-frame hit');
		const pixel = view.canvas.getContext('2d').getImageData(2 - parseFloat(view.canvas.style.left), 2 - parseFloat(view.canvas.style.top), 1, 1).data;
		check(pixel.join() === '255,0,0,255', 'Incorrect first-frame pixel');
	} finally { view.dispose(); }
}

export async function measureLive(rounds, selected = ['vectors', 'vectors 10k', ...workloads]) {
	const { memory } = await loadCanvasRenderer();
	const rows = [];
	for (const workload of selected) {
		const view = pane(800, 480);
		try {
			const large = workload === 'vectors 10k';
			const dense = large || workload === 'vectors';
			const columns = large ? 125 : 40;
			let shapes = dense ? Array.from({ length: large ? 10000 : 1000 }, (_, i) => ({
				...box, id: 'shape' + i, x: i % columns * (large ? 6 : 19), y: Math.floor(i / columns) * (large ? 6 : 18),
				width: large ? 4 : 14, height: large ? 4 : 12,
			})) : parseCanvasDocument(featureInput(workload, 100, parseCanvasDocument(JSON.stringify(fixture)))).shapes;
			// The fixture's 90-degree rotation puts the expanded frame outside this viewport.
			if (!dense) shapes = [{ ...shapes[0], rotation: 0 }];
			const leaves = dense ? shapes : shapes[0].children;
			view.show(shapes);
			await view.ready();
			const targets = view.svg.querySelectorAll('[data-shape-id]').length;
			if (!dense) check(targets > 1, 'Fixture is outside the measured viewport');
			if (dense) {
				check(!targets && view.scene.hit({ x: 2, y: 2 })?.id === 'shape0', 'Dense hit testing requires the SVG tree');
				view.board.domPreview = true;
				view.show(shapes);
				check(view.svg.querySelectorAll('[data-shape-id]').length === shapes.length, 'Animation targets missing');
				view.board.domPreview = false;
				view.show(shapes);
			}
			const actions = {
				drag(i) {
					const moved = leaves.slice();
					moved[0] = { ...leaves[0], x: leaves[0].x + i % 8 + 1 };
					view.show(dense ? moved : [{ ...shapes[0], children: moved }]);
				},
				pan(i) { view.camera(1, i % 2 ? 0 : 90); },
				zoom(i) { view.camera(i % 2 ? 1 : 1.25, 0); },
			};
			for (const [action, run] of Object.entries(actions)) {
				run(0);
				run(1);
				const before = memory.buffer.byteLength;
				const timings = samples(rounds, i => {
					run(i);
					view.svg.getBoundingClientRect();
					check(!view.canvas.hidden, 'Measurement fell back to SVG');
				});
				const bytes = memory.buffer.byteLength;
				rows.push({ workload, action, targets, ...timings, wasmMiB: +(bytes / 2 ** 20).toFixed(2), growthKiB: (bytes - before) / 1024 });
			}
		} finally {
			view.dispose();
		}
	}
	return rows;
}
