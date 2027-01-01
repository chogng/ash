// Run this same harness on both revisions. Before CanvasBoard existed the
// editor reconciled its single root directly with renderCanvasShape.
import fixture from '../../../crates/canvas/tests/fixtures/rotated-frame.json';
import { CanvasModel } from '../../../src/ash/sessions/contrib/canvas/common/model/canvasModel.ts';
import { WasmCanvasScene } from '../../../src/ash/sessions/contrib/canvas/common/engine/wasmCanvasScene.ts';
import { parseCanvasDocument } from '../../../src/ash/sessions/contrib/canvas/common/model/canvasDocument.ts';
import { DocumentCommands } from '../../../src/ash/sessions/contrib/canvas/common/commands/documentCommands.ts';
import { renderCanvasShape } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/svg/canvasSvgRenderer.ts';
import { exportCanvasSvg } from '../../../src/ash/sessions/contrib/canvas/browser/export/canvasSvgExport.ts';
import { FileNotFoundError } from '../../../src/ash/platform/files/common/files.ts';
import { URI } from '../../../src/ash/base/common/uri.ts';
import { artifactDigest } from '../../../src/ash/sessions/contrib/artifact/common/artifactStorage.ts';
import { CanvasMediaPreview, createCanvasAssetVersion } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/canvasMedia.ts';
import { serializeCanvasDocument } from '../../../src/ash/sessions/contrib/canvas/common/model/canvasDocument.ts';
import { featureInput } from './workloads.mjs';

const codec = HAS_PACKAGE ? await import('../../../src/ash/sessions/contrib/canvas/common/storage/canvasPackage.ts') : undefined;
const storage = HAS_PACKAGE ? await import('../../../src/ash/sessions/contrib/canvas/browser/storage/canvasPackageFiles.ts') : undefined;
const HistoricalCache = RESTART_CONTROL ? (await import('historical-canvas-cache')).CanvasDocumentCache : undefined;
const Cache = HAS_CACHE ? (await import('../../../src/ash/sessions/contrib/canvas/browser/storage/canvasDocumentCache.ts')).CanvasDocumentCache : undefined;
const buffers = HAS_CACHE ? await import('../../../src/ash/sessions/contrib/canvas/common/model/canvasPathBuffer.ts') : undefined;
const Board = HAS_BOARD ? (await import('../../../src/ash/sessions/contrib/canvas/browser/rendering/live/canvasBoard.ts')).CanvasBoard : undefined;
const Layers = HAS_BOARD ? (await import('../../../src/ash/sessions/contrib/canvas/browser/rendering/live/canvasVisibleScene.ts')).CanvasVisibleScene : undefined;
const width = 1280, height = 720;

// The board fixtures contain one root frame. Read the same culled children
// as the renderer, outside the timed portion of each sample.
function visibleChildren(scene, bounds) {
	const layers = new Layers(scene);
	layers.begin({ ...bounds, pixels: 1 });
	const frame = layers.shape(0);
	if (!frame || frame.kind !== 'frame') throw new Error('Missing visible frame');
	return Array.from({ length: layers.count(frame) }, (_, i) => layers.shape(i, frame));
}
const text = featureInput('paths', 500, parseCanvasDocument(JSON.stringify(fixture)));
document.body.style.cssText = 'margin:0;overflow:hidden;background:#ddd';

const file = { resource: 'test://canvas/manifest.json', content: text, revision: 'initial' };
async function open(fit, legacy = false, shared, packageFile) {
	const cache = shared ?? (!legacy && Cache ? new Cache() : undefined);
	const start = performance.now();
	const model = new CanvasModel();
	const loaded = packageFile && await packageFile.load(cache, fit);
	const parsed = loaded ? loaded.document : cache ? await cache.read(file) : parseCanvasDocument(text);
	const read = performance.now();
	model.replace(parsed);
	const replaced = performance.now();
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
	const images = loaded ? loaded.preview.sources.get(parsed) : new Map(), retained = new WeakMap();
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
	// Sparse packages may omit any prefix of the frame's children.
	const target = loaded ? model.getShapeEntry(loaded.target) : entries[276] ?? entries[1];
	const child = target && (!loaded || !scene.previewRoots) ? frame.children.indexOf(target.shape) : undefined;
	const version = model.version;
	const refresh = shapes => {
		scene.update(shapes, model.version);
		render(shapes);
		svg.getBBox();
	};
	const counts = { read: read - start, replace: replaced - read, model: ready - start, draw: built - ready, layout: end - built, open: end - start };
	return {
		counts, svg, scene, model, roots, view, zoom, target, loaded, start,
		pan(dx, dy) { view.x += dx / zoom; view.y += dy / zoom; refresh(roots); },
		preview(dx = 12, begin = true, end = true) {
			if (begin && !scene.beginDrag(version, [target.shape])) throw new Error('Invalid drag');
			const [moved] = scene.preview(version, [target.shape], { x: dx, y: 0 });
			// Exercise the same preview dispatch as the widget. Older engines
			// only support supplying a replacement sibling array.
			const preview = loaded && scene.previewRoots?.(roots, moved);
			if (preview) refresh(preview);
			else {
				const children = frame.children.slice();
				children[child ?? children.indexOf(target.shape)] = moved;
				refresh([{ ...frame, children }]);
			}
			if (end && !scene.endDrag(version)) throw new Error('Stale drag');
			return moved;
		},
		commit(moved) { new DocumentCommands(model).updateShapes([moved]); refresh(model.value.shapes); if (!loaded) return model.serialized; },
		undo() { model.undo(); refresh(model.value.shapes); if (!loaded) return model.serialized; },
		dispose() { loaded?.preview.dispose(); svg.remove(); model.dispose(); scene.dispose(); if (!shared) cache?.dispose(); },
	};
}

// The source file is identical across browser processes. A verified cache hit
// reads one record without scheduling a replacement write.
export async function measureRestart(phase) {
	const persistent = phase !== 'legacy' && phase !== 'file';
	const disk = phase === 'file' || phase === 'parallel';
	if (phase === 'seed') {
		const root = await navigator.storage.getDirectory();
		const target = await root.getFileHandle('manifest.json', { create: true });
		const writer = await target.createWritable();
		try { await writer.write(text); } finally { await writer.close(); }
	}
	const cache = persistent ? new HistoricalCache() : new Cache();
	const methods = ['get', 'put'];
	const original = methods.map(key => IDBObjectStore.prototype[key]);
	const counts = { get: 0, put: 0 };
	for (const [index, key] of methods.entries()) {
		IDBObjectStore.prototype[key] = function (...args) {
			if (this.transaction.db.name === 'ash-canvas-cache') counts[key]++;
			return original[index].apply(this, args);
		};
	}
	try {
		const start = performance.now();
		const ready = Promise.resolve(cache.connect?.()).then(() => performance.now());
		// The retired reader started IndexedDB while discovering the package
		// without waiting for a cold connection. Compare equal OPFS reads.
		if (disk) {
			const root = await navigator.storage.getDirectory();
			const handle = await root.getFileHandle('manifest.json');
			file.content = await (await handle.getFile()).text();
		} else {
			await ready;
		}
		const source = performance.now();
		const result = await open(false, false, cache);
		const end = performance.now();
		try {
			if (result.model.serialized !== text || result.model.canUndo || result.model.canRedo) throw new Error('Reopen changed bytes or history');
			if (result.roots[0].children.some(shape => buffers.bufferedPath(shape)?.materialized !== false)) throw new Error('Unexpected eager paths');
			if (persistent) await cache.flush();
			const connected = await ready;
			const valid = phase === 'parallel' ? counts.get + counts.put === 1
				: counts.get === Number(phase === 'indexedDB') && counts.put === Number(phase === 'seed');
			if (!valid) throw new Error(JSON.stringify({ phase, counts }));
			return { ...counts, characters: text.length, source: source - start, connect: connected - start, ...result.counts, total: end - start };
		} finally { result.dispose(); }
	} finally {
		for (const [index, key] of methods.entries()) IDBObjectStore.prototype[key] = original[index];
		cache.dispose();
	}
}

export async function compareBoard(rounds) {
	const rows = [];
	for (const fit of [false, true]) {
		const samples = { first: [], memory: [], restart: [] };
		for (let i = 0; i <= rounds; i++) {
			let cache = Cache && new Cache();
			for (const [phase, timings] of Object.entries(samples)) {
				if (phase === 'restart' && cache) {
					cache.dispose();
					cache = new Cache();
				}
				const run = await open(fit, false, cache);
				if (buffers && phase !== 'memory' && run.roots[0].children.some(shape => buffers.bufferedPath(shape)?.materialized !== false)) throw new Error('Eager path allocation');
				try {
					if (run.model.canUndo || run.model.canRedo) throw new Error('Inherited writer history');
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
			cache?.dispose();
		}
		for (const [phase, timings] of Object.entries(samples)) {
			const median = key => +timings.map(t => t[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3);
			rows.push({ phase, fit, ...Object.fromEntries(Object.keys(timings[0]).map(k => [k, median(k)])) });
		}
	}
	return rows;
}

// Run outside timed samples. Screenshots cover the real HTML/SVG compositor,
// including the rotated parent clip. SVG serialization omits canvas pixels.
let active, moved;
export async function showBoard(fit, legacy, action, native = false) {
	if (action === 'open') {
		active?.dispose();
		// Load all ranges so native and JSON renders have identical offscreen
		// picks and exports, even in the cropped viewport.
		const fixture = native ? await packageFixture(false) : undefined;
		active = await open(fit, legacy, undefined, fixture && { load: cache => fixture.load(cache, true) });
		const { scene, roots, view, model } = active;
		const count = Layers ? visibleChildren(scene, view).length : 500;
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

// Inspect actual pixels outside timing. Detaching a live pane must never
// transfer its surface, even if the second editor uses the same camera.
export async function verifyBoardReuse() {
	const fixture = await packageFixture(false);
	const cache = new Cache();
	const live = await open(false, false, cache, fixture);
	try {
		const original = live.svg.querySelector('canvas');
		live.svg.remove();
		const second = await open(false, false, cache, fixture);
		const previous = second.svg.querySelector('canvas');
		const pixels = previous.toDataURL();
		second.dispose();
		if (previous === original || !live.svg.contains(original)) throw new Error('Shared a live canvas');
		const reopened = await open(false, false, cache, fixture);
		try {
			const canvas = reopened.svg.querySelector('canvas');
			if (canvas.toDataURL() !== pixels) throw new Error('Stale backing store');
			reopened.preview();
			if (canvas.toDataURL() === pixels || original.toDataURL() !== pixels) throw new Error('Preview isolation failed');
			return { reusedSurface: previous === canvas };
		} finally { reopened.dispose(); }
	} finally { live.dispose(); cache.dispose(); }
}

export async function verifyIncremental() {
	const constructor = window.Path2D, context = CanvasRenderingContext2D.prototype, original = context.fill;
	let builds = 0, fills = 0, run;
	try {
		window.Path2D = class extends constructor {
			constructor(...args) { super(...args); builds++; }
		};
		context.fill = function (...args) { fills++; return original.apply(this, args); };
		run = await open(true);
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

// Compare two different rotated documents in succession. The second one
// may recycle a detached backing store but must not inherit its pixels.
export async function showNested(separate, shift) {
	active?.dispose();
	const original = parseCanvasDocument(text);
	const [frame] = original.shapes;
	const groups = [0, 1].map(i => ({
		id: frame.children[490 + i].id, kind: 'group', x: i * 420 + shift, y: 50 + 20 * i,
		width: 480, height: 360, contentWidth: 960, contentHeight: 720,
		rotation: i ? 12 : -15, fill: '#ffffff',
		children: frame.children.slice(i * 80, i * 80 + 80).map(child => ({ ...child, y: child.y - i * 1440 })),
	}));
	const doc = parseCanvasDocument(serializeCanvasDocument({
		...original, shapes: [
			{ ...frame, x: 100, y: 60, width: 1050, height: 540, rotation: 7, children: groups },
		]
	}));
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	// Use the unbatched canvas renderer as the pixel reference so both
	// sides rasterize the same strokes with the same antialiasing.
	using model = new CanvasModel();
	model.replace(doc);
	if (!separate) {
		const snapshot = model.nativeSnapshot();
		using root = snapshot.root;
		const { index, blocks } = await codec.encodeNativePackage(snapshot, 'Nested');
		model.replace((await codec.decodeCanvasPackage(index, async hash => blocks.get(hash))).document);
	}
	using scene = new WasmCanvasScene();
	scene.update(model.value.shapes, model.version);
	new Board(svg, scene).render(model.value.shapes, new Map(), { x: 0, y: 0, width, height }, 1);
	if (!svg.querySelector('canvas')) throw new Error('Missing nested layer');
	document.body.append(svg);
	active = { dispose: () => svg.remove() };
}

// Verify memory identity, revision invalidation and eviction outside the measured samples.
export async function verifyDocumentCache() {
	if (!Cache) return;
	using first = new Cache();
	const original = await first.read(file);
	if (await first.read(file) !== original) throw new Error('Memory cache missed');
	const changed = { ...file, revision: 'changed', content: text.replace('#000000', '#cc1188') };
	if (changed.content === text || (await first.read(changed)).shapes[0].children[0].fill !== '#cc1188') throw new Error('Stale revision');
	first.forget(file.resource);
	using writer = new CanvasModel();
	writer.replace(await first.read(file));
	if (writer.serialized !== text) throw new Error('Changed source bytes after eviction');
	if ((await indexedDB.databases()).some(db => db.name === 'ash-canvas-cache')) throw new Error('Unexpected persistent canvas cache');
	return { sourceBytes: text.length, persistent: false };
}

// Both revisions use real OPFS reads and identical files for media. The
// digest models the file service's exact-content revision. Fixture creation,
// media encoding, cache flushing and correctness checks are outside timing.
async function packageFixture(withMedia, count = 500) {
	const folder = await navigator.storage.getDirectory();
	const root = URI.file(withMedia ? '/a4b05dfc-7543-47d2-86a9-221747e82ea9' : '/33001337-2941-41a9-8911-57b0f1c8b249');
	const directory = await folder.getDirectoryHandle(root.path.slice(1), { create: true });
	const blocks = await directory.getDirectoryHandle('blocks', { create: true });
	const assets = await directory.getDirectoryHandle('assets', { create: true });
	const manifest = root.joinPathSegment('manifest.json');
	const save = async (parent, name, data) => {
		const writer = await (await parent.getFileHandle(name, { create: true })).createWritable();
		await writer.write(data);
		await writer.close();
	};
	let content = text, movie;
	if (count !== 500) {
		const doc = parseCanvasDocument(featureInput('paths', count, parseCanvasDocument(JSON.stringify(fixture))));
		content = serializeCanvasDocument({ ...doc, shapes: [{ ...doc.shapes[0], height: (Math.ceil(count / 10) + 1) * 180 }] });
	}
	if (withMedia) {
		const doc = parseCanvasDocument(text);
		const [frame] = doc.shapes;
		const children = [...frame.children];
		const entries = [];
		const bytes = new Uint8Array(await (await fetch('/fixture.webm')).arrayBuffer());
		const url = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
		const video = document.createElement('video');
		video.muted = true;
		video.src = url;
		await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = reject; });
		for (let n = 0; n < 2; n++) {
			const canvas = new OffscreenCanvas(640, 360);
			const context = canvas.getContext('2d');
			context.drawImage(video, 0, 0, canvas.width, canvas.height);
			if (!n) {
				context.fillStyle = 'orange';
				context.fillRect(100, 100, 120, 80);
			}
			const png = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
			const id = '11111111-1111-4111-8111-11111111111' + n;
			const version = await createCanvasAssetVersion({ id: '21111111-1111-4111-8111-11111111111' + n, width: 640, height: 360, mediaType: 'image/png' }, png, n ? { bytes, mediaType: 'video/webm' } : undefined);
			await save(assets, version.sha256, png);
			if (version.video) { movie = version.video; await save(assets, movie.sha256, bytes); }
			entries.push({ id, name: n ? 'clip.webm' : 'picture.png', versions: [version] });
			children.push({
				id: '31111111-1111-4111-8111-11111111111' + n, kind: 'image', assetId: id, assetVersionId: version.id,
				x: 1100 + 260 * n, y: 4900, width: 240, height: 135, rotation: 0, fill: '#ffffff', crop: { x: 0, y: 0, width: 1, height: 1 }
			});
		}
		video.removeAttribute('src');
		video.load();
		URL.revokeObjectURL(url);
		content = serializeCanvasDocument(parseCanvasDocument(serializeCanvasDocument({ ...doc, shapes: [{ ...frame, children }], assets: entries })));
	}
	const original = parseCanvasDocument(content);
	const [frame] = original.shapes;
	const view = { x: frame.x + (frame.width - width) / 2 - 48, y: frame.y + (frame.height - height) / 2 - 48, width: width + 96, height: height + 96 };
	const writer = new CanvasModel();
	writer.replace(original);
	const pin = writer.nativeSnapshot?.();
	const encoded = pin ? await Reflect.get(codec, 'encodeNativePackage')(pin, 'Fixture') : await Reflect.get(codec, 'encodeCanvasPackage')(content, 'Fixture');
	pin?.root.free();
	writer.dispose();
	for (const [hash, data] of encoded?.blocks ?? []) await save(blocks, hash, data);
	await save(directory, 'manifest.json', encoded?.manifest ?? content);
	let size, videoReads, written, writes;
	let revision;
	const files = {
		async createDirectory() { /* The test pre-creates both directories. */ },
		async writeFileBytes(target, bytes) {
			written += bytes.length;
			writes++;
			await save(blocks, target.path.split('/').at(-1), bytes);
		},
		async writeFile(request) {
			if (request.expectedRevision !== revision) throw new Error('Revision mismatch');
			const data = new TextEncoder().encode(request.content);
			written += data.length;
			await save(directory, 'manifest.json', data);
			revision = await artifactDigest(data);
			return { revision };
		},
		async readFile(target) {
			const file = await files.readFileBytes(target);
			return { ...file, content: new TextDecoder().decode(file.bytes) };
		},
		async delete(target) { await blocks.removeEntry(target.path.split('/').at(-1)); },
		async readFileBytes(resource) {
			const parts = resource.path.split('/');
			const parent = parts.at(-2) === 'assets' ? assets : parts.at(-2) === 'blocks' ? blocks : directory;
			if (parts.at(-1) === movie?.sha256) videoReads++;
			let file;
			try { file = await (await parent.getFileHandle(parts.at(-1))).getFile(); }
			catch (error) { if (error.name === 'NotFoundError') throw new FileNotFoundError(resource); throw error; }
			const bytes = new Uint8Array(await file.arrayBuffer());
			size += bytes.length;
			return { resource, bytes, revision: await artifactDigest(bytes) };
		},
	};
	const signal = new AbortController().signal;
	return {
		manifest, content,
		async projectionBytes() {
			const { canvasRuntime } = await import('../../../src/ash/sessions/contrib/canvas/common/engine/canvasRuntime.ts');
			const bytes = new Uint8Array(encoded.index.blocks.reduce((n, [, size]) => n + size, 0));
			let offset = 0;
			for (const [hash, size] of encoded.index.blocks) {
				bytes.set(encoded.blocks.get(hash), offset);
				offset += size;
			}
			const archive = new (canvasRuntime().CanvasArchive)(bytes, false);
			try {
				const projection = archive.projection();
				const utf8 = text => new TextEncoder().encode(text).byteLength;
				const fields = typeof projection === 'string' ? utf8(projection) : projection.byteLength + utf8(archive.strings());
				return { phase: 'projection', fields, controls: archive.controls?.().byteLength ?? 0 };
			} finally { archive.free(); }
		},
		async measureEdit(fit, rounds) {
			const samples = [];
			for (let i = 0; i <= rounds; i++) {
				const cache = new Cache();
				const run = await open(fit, false, cache, this);
				try {
					if (!run.target || !visibleChildren(run.scene, run.view).includes(run.target.shape)) throw new Error('Edit target outside viewport');
					const world = run.target.worldFrame ?? run.target.world;
					const point = { x: world.x + world.width / 2, y: world.y + world.height / 2 + world.width * .2 };
					const pick = performance.now();
					const hit = run.scene.hit(point, true, true);
					const picked = performance.now();
					if (hit !== run.target.shape) throw new Error('Incorrect exact pick');
					const start = performance.now();
					let moved = run.preview(1, true, false);
					const first = performance.now();
					for (let dx = 2; dx <= 12; dx++) moved = run.preview(dx, false, dx === 12);
					const preview = performance.now();
					run.commit(moved);
					const commit = performance.now();
					if (!run.model.canUndo || run.model.getShapeEntry(moved.id).shape.y === run.target.shape.y) throw new Error('Missing committed drag');
					const undo = performance.now();
					run.undo();
					const end = performance.now();
					await run.loaded.verify(run.model);
					if (i) samples.push({ hit: picked - pick, first: first - start, preview: (preview - first) / 11, commit: commit - preview, undo: end - undo });
				} finally { run.dispose(); cache.dispose(); }
			}
			return {
				phase: 'edit', media: false, fit, ...Object.fromEntries(Object.keys(samples[0]).map(key =>
					[key, +samples.map(sample => sample[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3)]))
			};
		},
		async measurePan(rounds) {
			// The frame is rotated by 90 degrees. Move along its local Y axis
			// one paint range at a time, then jump back to the first view.
			const reference = new WasmCanvasScene();
			reference.update(original.shapes, 'full');
			const views = Array.from({ length: count / 64 }, (_, slot) => ({
				...view, x: view.x + frame.height / 2 - (Math.floor((slot * 64 + 32) / 10) * 180 + 90),
			}));
			const visible = bounds => visibleChildren(reference, bounds).map(shape => shape.id).join(',');
			const expected = views.map(visible);
			reference.dispose();
			if (expected.some(ids => !ids)) throw new Error('Empty pan fixture');
			const samples = [];
			for (let n = 0; n <= rounds; n++) {
				const cache = new Cache(), model = new CanvasModel(), scene = new WasmCanvasScene();
				const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
				const board = new Board(svg, scene);
				document.body.append(svg);
				try {
					const read = await files.readFile(manifest);
					const { document: initial, tiles } = await storage.readCanvasPackage(files, cache, read, signal, { view: views[0] });
					if (!tiles) throw new Error('Expected a paged board');
					model.replace(initial);
					const draw = bounds => {
						scene.update(model.value.shapes, model.version);
						board.render(model.value.shapes, new Map(), bounds, 1);
						svg.getBBox();
					};
					draw(views[0]);
					size = 0;
					let layers = 0, controls = 0, sweep = 0, revisit = 0;
					for (let i = 1; i <= views.length; i++) {
						const slot = i % views.length, bounds = views[slot];
						const start = performance.now();
						tiles.touch?.(bounds);
						if (tiles.needs(bounds) || tiles.overBudget) {
							const saved = model.nativeSnapshot();
							try {
								await tiles.expand(bounds, doc => model.replace(doc), undefined, { saved, pins: () => model.boardPins(saved.document) });
							} finally { saved.root.free(); }
						}
						draw(bounds);
						const elapsed = performance.now() - start;
						if (slot) sweep += elapsed;
						else revisit = elapsed;
						const ids = visibleChildren(scene, bounds).map(shape => shape.id).join(',');
						if (ids !== expected[slot] || model.canUndo) throw new Error('Incorrect resident range');
						const paths = model.value.shapes[0].children;
						layers = Math.max(layers, paths.length);
						const storage = new Set(paths.map(path => buffers.bufferedPath(path).span(1).buffer));
						controls = Math.max(controls, [...storage].reduce((sum, buffer) => sum + buffer.byteLength, 0));
					}
					if (n) samples.push({ sweep, revisit, layers, controls, bytes: size });
				} finally { svg.remove(); scene.dispose(); model.dispose(); cache.dispose(); }
			}
			return {
				phase: 'pan', ...Object.fromEntries(Object.keys(samples[0]).map(key =>
					[key, +samples.map(sample => sample[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3)]))
			};
		},
		async measureSave(rounds) {
			const model = new CanvasModel();
			model.replace(original);
			const fresh = [], incremental = [], collection = [];
			let previous;
			try {
				for (let n = 0; n <= rounds; n++) {
					model.replace(original);
					for await (const key of blocks.keys()) await blocks.removeEntry(key);
					revision = undefined;
					for (const list of [fresh, incremental, collection]) {
						if (list !== fresh) {
							const shape = model.value.shapes[0].children[275];
							new DocumentCommands(model).updateShapes([{ ...shape, x: shape.x + 1 }]);
						}
						size = written = writes = 0;
						const start = performance.now();
						const snapshot = model.nativeSnapshot?.();
						const result = await storage.writeCanvasPackage(files, root, snapshot ?? model.serialized, 'Fixture', revision, () => ({}), previous);
						const time = performance.now() - start;
						if (n) list.push({ time, written, writes, bytes: size });
						previous?.root.free();
						previous = snapshot && { index: result.index, root: snapshot.root };
						const index = codec.canvasDirectory((await files.readFile(manifest)).content);
						const restored = await codec.decodeCanvasPackage(index, async hash => (await files.readFileBytes(root.joinPathSegment('blocks').joinPathSegment(hash))).bytes);
						if (serializeCanvasDocument(restored.document) !== model.serialized) throw new Error('Incorrect committed package');
						codec.takeNativeRoot?.(restored.document)?.free();
					}
					previous?.root.free();
					previous = undefined;
				}
			} finally { previous?.root.free(); model.dispose(); }
			return [fresh, incremental, collection].map((list, i) => ({
				phase: ['save', 'incremental', 'collection'][i], ...Object.fromEntries(Object.keys(list[0]).map(key =>
					[key, +list.map(s => s[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3)]))
			}));
		},
		async load(cache, fit) {
			size = videoReads = 0;
			const file = await files.readFileBytes(manifest);
			const read = { ...file, content: new TextDecoder('utf-8', { fatal: true }).decode(file.bytes) };
			const result = storage ? await storage.readCanvasPackage(files, cache, read, signal, { view: fit ? undefined : view }) : { document: await cache.read(read) };
			const { document } = result;
			const media = storage && new storage.CanvasPackageMedia(files, root, signal);
			const map = media?.bytes ?? new Map();
			if (media) await media.open(document);
			else {
				// The baseline working copy reads and verifies each distinct file in batches of four.
				const hashes = [...new Set(document.assets.flatMap(asset => asset.versions.flatMap(v => v.video ? [v.sha256, v.video.sha256] : [v.sha256])))];
				for (let i = 0; i < hashes.length; i += 4) await Promise.all(hashes.slice(i, i + 4).map(async hash => {
					const { bytes } = await files.readFileBytes(URI.joinPath(root, 'assets', hash));
					if (await artifactDigest(bytes) !== hash) throw new Error('Invalid fixture');
					map.set(hash, bytes);
				}));
			}
			return {
				document, size, target: frame.children[275].id, preview: new CanvasMediaPreview(version => map.get(version.sha256)),
				async verify(model) {
					let expected = content;
					if (result.tiles && !result.tiles.complete) {
						const ids = new Set(model.value.shapes[0].children.map(s => s.id));
						const children = frame.children.filter(s => ids.has(s.id));
						expected = serializeCanvasDocument({ ...original, shapes: [{ ...frame, children }] });
						if (!children.length || children.length >= frame.children.length) throw new Error('Expected a sparse viewport');
						const scene = new WasmCanvasScene();
						scene.update(original.shapes, 'full');
						const visible = visibleChildren(scene, view);
						scene.dispose();
						if (visible.some(s => !ids.has(s.id))) throw new Error('Visible shape missing');
					}
					if (model.canUndo || model.serialized !== expected) throw new Error('Package mismatch');
					if (!movie) return;
					if (videoReads !== (storage ? 0 : 1)) throw new Error('Unexpected initial video reads');
					const data = media ? await media.video(movie) : map.get(movie.sha256);
					if (videoReads !== 1 || await artifactDigest(data) !== movie.sha256) throw new Error('Movie mismatch');
				},
			};
		},
	};
}

export async function comparePackages(rounds) {
	const rows = [];
	for (const media of [false, true]) {
		const fixture = await packageFixture(media);
		for (const fit of [false, true]) {
			const samples = { first: [], memory: [], restart: [] };
			for (let i = 0; i <= rounds; i++) {
				let cache = new Cache();
				try {
					for (const [phase, list] of Object.entries(samples)) {
						if (phase === 'restart') {
							cache.dispose();
							cache = new Cache();
						}
						// Give the preceding draw and disposal their own frame on both
						// revisions before measuring a new view.
						await new Promise(requestAnimationFrame);
						const run = await open(fit, false, cache, fixture);
						try {
							const start = performance.now();
							const images = [...run.svg.querySelectorAll('image')];
							if (media && images.length !== 2) throw new Error('Missing image or poster');
							await Promise.all(images.map(async node => {
								const image = new Image();
								image.src = node.href.baseVal;
								await image.decode();
							}));
							const end = performance.now(), decode = end - start;
							if (i) list.push({ ...run.counts, decode, ready: end - run.start, bytes: run.loaded.size });
							await run.loaded.verify(run.model);
						} finally { run.dispose(); }
					}
				} finally { cache.dispose(); }
			}
			for (const [phase, list] of Object.entries(samples)) {
				const median = key => +list.map(s => s[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3);
				rows.push({ media, fit, phase, ...Object.fromEntries(Object.keys(list[0]).map(key => [key, median(key)])) });
			}
		}
		if (!media) {
			if (codec.encodeNativePackage) {
				rows.push(await fixture.projectionBytes());
				for (const fit of [false, true]) rows.push(await fixture.measureEdit(fit, rounds));
			}
			rows.push(...await fixture.measureSave(rounds));
		}
	}
	if (storage && codec.encodeNativePackage) rows.push(await (await packageFixture(false, 1536)).measurePan(rounds));
	return rows;
}

// Use the same ASH4 package, camera and document operations on both builds.
// A connector with an arrow exercises the mixed host/Rust hit-region path.
export async function compareComplex(rounds, bindings = false, ranges = false, prefetch = false) {
	const doc = { ...parseCanvasDocument(text) };
	const [frame] = doc.shapes;
	const id = n => '22334455-1234-4888-9555-' + String(n).padStart(12, '0');
	const groups = Array.from({ length: 5 }, (_, i) => ({
		kind: 'group', id: id(i), x: 0, y: 0, width: 2430, height: 1620, contentWidth: 2700, contentHeight: 1800,
		rotation: i % 2 ? -4 : 4, fill: '#ffffff',
		children: frame.children.slice(i * 100, i * 100 + 100).map(child => ({ ...child, y: child.y - i * 1800 })),
	}));
	const stack = {
		...frame, id: id(6), rotation: 0, width: 2600, height: 9800, y: 100, children: groups,
		autoLayout: {
			direction: 'vertical', gap: 50, align: 'center', justify: 'center', width: 'fixed', height: 'fixed',
			padding: { top: 0, bottom: 0, left: 0, right: 0 }
		},
	};
	const path = frame.children[0];
	const link = {
		...path, id: id(7), closed: false, subpaths: undefined, nodes: [path.nodes[0], { ...path.nodes[1], endpoint: 'triangle-arrow' }],
		connector: { from: groups[1].id, to: groups[3].id },
	};
	const rows = [];
	if (bindings) {
		const collection = id(8), day = id(9), night = id(10);
		doc.resources = {
			collections: [{ id: collection, name: 'Density', defaultMode: day, modes: [{ id: day, name: 'Day' }, { id: night, name: 'Night' }] }],
			variables: Array.from({ length: 64 }, (_, i) => ({
				id: id(11 + i), collectionId: collection, name: 'Gap ' + i, type: 'number',
				values: { [day]: i ? { alias: id(10 + i) } : 50, [night]: i ? { alias: id(10 + i) } : 100 }
			})),
			styles: [], libraries: [],
		};
		stack.bindings = { crossGap: id(74) };
		stack.autoLayout.direction = 'grid';
		stack.autoLayout.grid = {
			positioning: 'auto', autoRows: true, columns: [{ sizing: 'fill', value: 1 }], rows: [{ sizing: 'fill', value: 1 }],
		};
	}
	for (const linked of bindings ? [true] : [false, true]) {
		const writer = new CanvasModel();
		writer.replace(parseCanvasDocument(serializeCanvasDocument({ ...doc, shapes: [{ ...frame, children: linked ? [stack, link] : [stack] }] })));
		const snapshot = writer.nativeSnapshot();
		const { index, blocks, manifest } = await codec.encodeNativePackage(snapshot, 'Complex');
		const expected = writer.serialized;
		snapshot.root.free();
		writer.dispose();
		const samples = [];
		let cold;
		if (ranges) {
			const file = { resource: URI.file('/board/manifest.json'), content: manifest, revision: 'saved' };
			const view = { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
			for (let i = -2; i < rounds; i++) {
				const reads = new Set();
				let bytes = 0;
				const files = {
					async readFileBytes(resource) {
						const hash = resource.path.split('/').at(-1);
						if (reads.has(hash)) throw new Error('Repeated block read');
						reads.add(hash);
						const data = blocks.get(hash);
						bytes += data.length;
						return { bytes: data };
					},
				};
				const cache = new Cache();
				const model = new CanvasModel();
				const scene = new WasmCanvasScene();
				const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
				document.body.append(svg);
				try {
					const start = performance.now();
					const { document: parsed, tiles } = await storage.readCanvasPackage(files, cache, file, new AbortController().signal, { view });
					model.replace(parsed);
					scene.update(model.value.shapes, model.version);
					const board = new Board(svg, scene);
					const ready = performance.now();
					board.render(model.value.shapes, new Map(), view, 1);
					if (!svg.getBBox().width || !svg.querySelector('canvas')) throw new Error('Missing visible ink');
					const shown = performance.now();
					if (i === -2 && !linked) cold = { coldDraw: +(shown - ready).toFixed(3), coldOpen: +(shown - start).toFixed(3) };
					const first = bytes, count = reads.size;
					const target = model.getShapeEntry(groups[2].children[55].id);
					const point = { x: target.world.x + target.world.width / 2, y: target.world.y + target.world.height / 2 };
					if (!scene.hit(point, true, false)) throw new Error('Missing nested target');
					const expand = async camera => {
						if (!tiles?.needs(camera)) return;
						const saved = model.nativeSnapshot();
						try {
							await tiles.expand(camera, next => model.replace(next, undefined, 'hydrate'), undefined, { saved, pins: () => new Set() });
							scene.update(model.value.shapes, model.version);
						} finally { saved.root.free(); }
					};
					// The fixture frame turns its vertical stack through 90 degrees.
					const far = { ...view, x: view.x + (prefetch ? 1700 : 3450) };
					const approach = prefetch ? performance.now() : 0;
					if (prefetch) {
						// One 12 ms sample at the same speed as the next 120 ms
						// of travel. Record all advance work outside demand latency.
						const saved = model.nativeSnapshot();
						try { await tiles?.prefetch?.({ ...view, x: view.x - 170 }, view, 12, saved); }
						finally { saved.root.free(); }
					}
					const predicted = bytes - first;
					const before = performance.now();
					await expand(far);
					board.render(model.value.shapes, new Map(), far, 1);
					if (!svg.getBBox().width || !svg.querySelector('canvas')) throw new Error('Missing panned ink');
					const pan = performance.now() - before, extra = bytes - first;
					if (prefetch && tiles?.prefetch && (!predicted || predicted !== extra)) throw new Error('Missing advance read');
					await expand(view);
					if (bytes !== first + extra) throw new Error('Lost resident viewport');
					await expand(undefined);
					if (model.serialized !== expected || reads.size !== blocks.size) throw new Error('Incorrect hydration');
					if (i >= 0) samples.push({ draw: shown - ready, open: shown - start, first, count, pan, extra, ...(prefetch && { ahead: before - approach, predicted, demand: extra - predicted, combined: before - approach + pan }), total: bytes });
				} finally {
					svg.remove();
					scene.dispose();
					model.dispose();
					cache.dispose();
				}
			}
		} else for (let i = -2; i < rounds; i++) {
			const start = performance.now();
			const { document: parsed } = await codec.decodeCanvasPackage(index, async hash => blocks.get(hash));
			const decoded = performance.now();
			const model = new CanvasModel();
			model.replace(parsed);
			const scene = new WasmCanvasScene();
			const roots = model.value.shapes;
			scene.update(roots, model.version);
			const ready = performance.now();
			const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
			document.body.append(svg);
			const board = new Board(svg, scene);
			const view = { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
			const paint = () => {
				board.render(roots, new Map(), view, 1);
				if (!svg.getBBox().width || !svg.querySelector('canvas')) throw new Error('Missing nested layer');
			};
			paint();
			const shown = performance.now();
			const target = model.getShapeEntry(groups[2].children[55].id);
			const point = { x: target.world.x + target.world.width / 2, y: target.world.y + target.world.height / 2 };
			if (!scene.hit(point, true, false)) throw new Error('Missing nested target');
			const selected = performance.now();
			for (let j = 0; j < 12; j++) { view.x += 160; paint(); }
			const end = performance.now();
			if (i >= 0) samples.push({ decode: decoded - start, model: ready - decoded, draw: shown - ready, open: shown - start, select: selected - shown, pan: end - selected });
			if (model.serialized !== expected) throw new Error('Changed layout or connector');
			if (bindings) {
				const old = model.getShapeEntry(link.id).shape;
				const commands = new DocumentCommands(model);
				const startEdit = performance.now();
				commands.resources.setMode(new Set([frame.id]), id(8), id(10));
				const edited = performance.now();
				if (i >= 0) samples.at(-1).edit = edited - startEdit;
				const changed = model.getShapeEntry(link.id).shape;
				if (model.getShapeEntry(stack.id).shape.autoLayout.crossGap !== 100 || changed.height === old.height) throw new Error('Binding did not reroute connector');
				model.undo();
				if (model.serialized !== expected) throw new Error('Undo lost bindings');
			}
			svg.remove();
			scene.dispose();
			model.dispose();
		}
		rows.push({
			linked, ...(ranges && { bindings }), ...cold, ...Object.fromEntries(Object.keys(samples[0]).map(key =>
				[key, +samples.map(s => s[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3)]))
		});
	}
	return rows;
}
