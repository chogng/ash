import { NativeBoard, NativeLeaf, NativeRange } from '../model/canvasNativeBoard.js';
import { isRecord } from '../../../../../base/common/types.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { artifactDigest } from '../../../artifact/common/artifactDigest.js';
import { isPagedCanvasMode, CanvasWorkspaceId } from '../canvasKinds.js';
import { canvasRuntime, loadCanvasRuntime } from '../engine/canvasRuntime.js';
import type { CanvasBounds } from '../canvasGeometry.js';
import { bufferedPath } from '../model/canvasPathBuffer.js';
import { flattenCanvasShapes } from '../model/canvasShapes.js';
import { documentFromShapes, readCanvasFile, readCanvasHeader, readCanvasWindow, serializeCanvasDocument, type CanvasDocument, type CanvasShape } from '../model/canvasDocument.js';

// The small commit record is also the catalog projection. Object geometry
// and path controls are binary, never duplicated in the commit record.
type Chunk = readonly [digest: string, bytes: number];
// Exclusive preorder end. Required blocks have no camera rectangle.
type Range = readonly [end: number] | readonly [end: number, left: number, top: number, right: number, bottom: number];
type Delta = readonly [base: string, offset: number, bytes: readonly number[], result: string];
const maxDelta = 128;
export interface CanvasDirectory {
	readonly delta?: Delta;
	readonly ranges?: readonly Range[];
	readonly schemaVersion: 3 | 4;
	readonly tiles?: readonly Tile[];
	readonly retired?: readonly string[];
	readonly documentId: string;
	readonly mode: CanvasWorkspaceId;
	readonly name: string;
	readonly createdAt?: number;
	readonly hasContent: boolean;
	readonly blocks: readonly Chunk[];
	readonly pages?: readonly (readonly [id: string, blocks: readonly Chunk[]])[];
}

const magic = 0x33485341; // ASH3
const blockSize = 512 * 1024;
const maxSize = 256 * 1024 * 1024;
export const canvasManifestLimit = 128 * 1024;
const axes = ['x', 'y', 'width', 'height', 'rotation'] as const;
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function check(ok: unknown): asserts ok {
	if (!ok) throw new TypeError('Invalid canvas package');
}

export function canvasDirectory(content: string): CanvasDirectory | undefined {
	// Older manifests may be many megabytes. Avoid parsing their graph twice.
	if (content.length > canvasManifestLimit) return undefined;
	const index = JSON.parse(content);
	if (index?.schemaVersion !== 3 && index?.schemaVersion !== 4) return undefined;
	check(typeof index.documentId === 'string' && isUUID(index.documentId) && Object.values(CanvasWorkspaceId).includes(index.mode)
		&& typeof index.name === 'string' && typeof index.hasContent === 'boolean'
		&& (index.createdAt === undefined || Number.isFinite(index.createdAt) && index.createdAt >= 0)
		&& Array.isArray(index.blocks) && index.blocks.length > 0 && index.blocks.length <= maxSize / blockSize + 1
		&& Object.keys(index).every(key => ['schemaVersion', 'documentId', 'mode', 'name', 'createdAt', 'hasContent', 'blocks', 'pages', 'tiles', 'ranges', 'delta', 'retired'].includes(key)));
	if (index.tiles !== undefined) {
		check(index.schemaVersion === 4 && !index.pages && !isPagedCanvasMode(index.mode)
			&& Array.isArray(index.tiles) && index.tiles.length === index.blocks.length - 1 && index.tiles.length > 0);
		let end = 0;
		for (const tile of index.tiles) {
			check(Array.isArray(tile) && tile.length === 6 && tile.every(Number.isFinite)
				&& Number.isSafeInteger(tile[0]) && Number.isSafeInteger(tile[1]) && tile[0] === (end || Math.min(1, tile[0])) && tile[0] >= 0
				&& tile[1] > tile[0] && tile[1] <= 0xffffffff && tile[4] >= tile[2] && tile[5] >= tile[3]);
			end = tile[1];
		}
	}
	if (index.ranges !== undefined) {
		check(index.schemaVersion === 4 && !index.pages && !index.tiles && !isPagedCanvasMode(index.mode)
			&& Array.isArray(index.ranges) && index.ranges.length === index.blocks.length);
		let end = 0;
		for (const range of index.ranges) {
			check(Array.isArray(range) && range.every(Number.isFinite) && Number.isInteger(range[0]) && range[0] > end && range[0] <= 32768
				&& (range.length === 1 || end > 0 && range.length === 5 && range[0] - end <= 64 && range[3] >= range[1] && range[4] >= range[2]));
			end = range[0];
		}
	}
	if (index.retired !== undefined) check(index.schemaVersion === 4 && Array.isArray(index.retired) && index.retired.length <= 1024
		&& index.retired.every((key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)));
	const all = [...index.blocks];
	if (index.pages !== undefined) {
		check(isPagedCanvasMode(index.mode) && Array.isArray(index.pages) && index.pages.length > 0 && index.pages.length <= 128);
		const ids = new Set<string>();
		for (const page of index.pages) {
			check(Array.isArray(page) && page.length === 2 && typeof page[0] === 'string' && isUUID(page[0]) && !ids.has(page[0])
				&& Array.isArray(page[1]) && page[1].length > 0 && page[1].length <= maxSize / blockSize + 1);
			ids.add(page[0]);
			all.push(...page[1]);
		}
	}
	let total = 0;
	for (const pair of all) {
		check(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && /^[a-f0-9]{64}$/.test(pair[0])
			&& Number.isSafeInteger(pair[1]) && pair[1] > 0 && pair[1] % 8 === 0 && (total += pair[1]) <= maxSize);
	}
	if (index.delta !== undefined) {
		check((index.tiles || index.ranges) && Array.isArray(index.delta) && index.delta.length === 4);
		const [base, offset, bytes, result] = index.delta;
		const slot = all.findIndex(([key]) => key === base);
		check(slot > 0 && (!index.ranges || index.ranges[slot].length === 5) && Number.isSafeInteger(offset) && offset >= 0 && Array.isArray(bytes)
			&& bytes.length > 0 && bytes.length <= maxDelta && offset + bytes.length <= all[slot][1]
			&& bytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
			&& typeof result === 'string' && /^[a-f0-9]{64}$/.test(result));
	}
	return index;
}

function objects(header: unknown) {
	check(isRecord(header) && Array.isArray(header.artifactOrder) && isRecord(header.artifacts));
	const artifact = header.artifacts[header.artifactOrder[0]];
	check(isRecord(artifact) && isRecord(artifact.objects));
	return artifact.objects;
}

function doubles(bytes: Uint8Array, offset: number): Float64Array {
	check(offset <= bytes.length && (bytes.length - offset) % 8 === 0);
	if ((bytes.byteOffset + offset) % 8) return new Float64Array(new Uint8Array(bytes.subarray(offset)).buffer);
	return new Float64Array(bytes.buffer, bytes.byteOffset + offset, (bytes.length - offset) / 8);
}

function swap(bytes: Uint8Array): void {
	for (let i = 0; i < bytes.length; i += 8) bytes.subarray(i, i + 8).reverse();
}

// Rust validates ASH4 and resolves dictionary references once. Each field
// word describes a value in the original verified buffer. Nothing here
// points into growable WASM memory or needs a JSON round trip.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
interface Selection {
	readonly plan: Uint32Array;
	readonly saved?: NativeSnapshot;
}

function readProjection(bytes: Uint8Array, fields: Uint32Array, strings: string[], partial: boolean, saved?: CanvasDocument, selection?: Selection, parents?: Uint32Array): ReturnType<typeof readCanvasHeader> {
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const controls: Float64Array[] = [];
	let next = 1, cursor = 0;
	const text = (offset: number) => utf8.decode(bytes.subarray(offset + 4, offset + 4 + data.getUint32(offset, true)));
	function value(): unknown {
		const field = fields[next++], n = field & 0x0fffffff;
		switch (field >>> 28) {
			case 0: return null;
			case 1: return false;
			case 2: return true;
			case 3: return n;
			case 4: return Number(data.getBigInt64(n, true));
			case 5: return data.getFloat64(n, true);
			case 6: return strings[n];
			case 10: return text(n);
			case 7: {
				const items = new Array<unknown>(n);
				for (let i = 0; i < n; i++) items[i] = value();
				return items;
			}
			case 8: {
				const record: Record<string, unknown> = {};
				for (let i = 0; i < n; i++) {
					const field = fields[next++];
					const key = (field >>> 28) === 6 ? strings[field & 0x0fffffff] : text(field & 0x0fffffff);
					const item = value();
					if (key === '__proto__') Object.defineProperty(record, key, { value: item, enumerable: true, writable: true, configurable: true });
					else record[key] = item;
				}
				return record;
			}
			case 9: return Number(data.getBigUint64(n, true));
			default: throw new TypeError('Invalid canvas field');
		}
	}
	let header: unknown, first: Record<string, unknown> | undefined;
	const rows: (Record<string, unknown> | NativeLeaf)[] = [], leaves: (NativeLeaf | number)[] = [];
	const ids: string[] = [];
	let compact = !selection;
	let base = 0;
	while (next < fields.length) {
		const count = fields[next++], start = fields[next++], size = fields[next++];
		const group = value();
		if (group !== null) header = group;
		// A single retained leaf must not pin the entire file or an IPC slab.
		const segment = new Uint8Array(bytes.subarray(start, start + size));
		if (!littleEndian) swap(segment);
		const values = new Float64Array(segment.buffer);
		if (size) { controls.push(values); cursor += size; }
		let range: NativeRange | undefined, control = 0;
		for (let i = 0; i < count; i++) {
			const tag = fields[next] >>> 28;
			if (tag >= 11 && tag <= 13) {
				range ??= new NativeRange(fields, strings, new DataView(new Uint8Array(bytes.subarray(base, start)).buffer), base, values);
				const leaf = new NativeLeaf(range, next, control);
				rows.push(leaf);
				if (compact) leaves.push(leaf);
				if (tag === 11) {
					control += leaf.length;
					next += 11 + Math.max(1, leaf.contours);
				} else next += 8;
				continue;
			}
			const row = value();
			check(isRecord(row) && typeof row.id === 'string');
			if (compact) {
				if (row.kind === 'image' && Object.keys(row).length === 11) leaves.push(ids.length);
				else if (row.kind !== 'frame' || rows.length || saved || Object.keys(row).some(key =>
					!['id', 'x', 'y', 'width', 'height', 'rotation', 'fill', 'kind', 'clip', 'children', 'name', 'locked', 'visible', 'opacity'].includes(key))) compact = false;
			}
			if (row.kind === 'path' && typeof row.nodes === 'number') {
				control += row.nodes * 6;
				if (Array.isArray(row.subpaths)) for (const subpath of row.subpaths) control += subpath.nodes * 6;
			}
			if (!rows.length) first = row;
			rows.push(row);
			if (row !== first || row.kind !== 'frame') ids.push(row.id);
		}
		check(control === values.length);
		base = start + size;
	}
	check(cursor === fields[0] * 8);
	if (parents && selection?.saved) return readCanvasWindow(selection.saved.document, selection.plan, parents, rows, controls, fields[0]);
	if (saved) {
		const { documentId, artifactId, mode, createdAt, assets } = saved;
		header = {
			schemaVersion: 2, documentId, createdAt, artifactOrder: [artifactId],
			artifacts: { [artifactId]: { kind: 'composition', mode, roots: ids } },
			assets: Object.fromEntries(assets.map(a => [a.id, a])),
		};
	}
	check(isRecord(header) && isRecord(header.artifacts) && Array.isArray(header.artifactOrder));
	const artifact = header.artifacts[header.artifactOrder[0]];
	check(isRecord(artifact));
	if (compact && (header.resources !== undefined || isPagedCanvasMode(artifact.mode) ||
		first?.kind === 'frame' && (!Array.isArray(artifact.roots) || artifact.roots.length !== 1))) compact = false;
	artifact.objects = {};
	if (selection) {
		// Rust checks the original ownership edges against the selection.
		// Reuse the very same immutable views for retained leaf runs.
		const { plan, saved } = selection;
		const prior = saved && flattenCanvasShapes(saved.document.shapes);
		const ordered: unknown[] = [];
		const present = new Set<string>();
		let cursor = 0;
		for (let i = 0; i < plan.length; i += 2) {
			const source = plan[i + 1];
			if (!source) continue;
			for (let j = 0; j < plan[i]; j++) {
				const item = source === 1 ? rows[cursor++] : prior?.[source - 2 + j];
				check(item && typeof item.id === 'string');
				ordered.push(source === 1 ? item : source - 2 + j);
				present.add(item.id);
			}
		}
		check(cursor === rows.length);
		for (const row of rows) {
			if (!(row instanceof NativeLeaf) && Array.isArray(row.children)) row.children = row.children.filter(id => present.has(id));
		}
		return readCanvasHeader(header, controls, ordered, prior);
	}
	if (!compact && partial) {
		ids.length = 0;
		for (const row of rows) if (row !== first || first.kind !== 'frame') ids.push(row.id as string);
	}
	if (partial || compact) {
		if (first?.kind === 'frame') {
			check(partial || Array.isArray(first.children));
			first.children = ids;
		}
		else artifact.roots = ids;
	}
	// Rust has validated every compact scalar, control and ownership edge.
	// The host schema still owns header, frame and image validation.
	if (!compact) return readCanvasHeader(header, controls, rows);
	const parsed = readCanvasHeader(header, [], rows.filter(row => !(row instanceof NativeLeaf)));
	const roots = parsed.document.shapes;
	const frame = roots[0]?.kind === 'frame' ? roots[0] : undefined;
	const images = (frame?.children ?? roots) as readonly Extract<CanvasShape, { kind: 'image'; }>[];
	const board = new NativeBoard(leaves.map(leaf => typeof leaf === 'number' ? images[leaf] : leaf), frame && { ...frame, children: [] }, images);
	return { ...parsed, document: board.document(parsed.document) };
}

function independentPages(document: CanvasDocument): boolean {
	if (!isPagedCanvasMode(document.mode) || document.resources || document.assets.length || document.shapes.length < 2
		|| document.shapes.length > 129 || document.shapes.some(frame => frame.kind !== 'frame' || frame.sourcePage !== undefined || frame.autoLayout)) return false;
	return flattenCanvasShapes(document.shapes).every(shape => !shape.interactions && !shape.sourceId && !(shape.kind === 'frame' && (shape.instance || shape.component))
		&& !(shape.kind === 'path' && shape.connector) && !('link' in shape));
}

export type CanvasBlockReader = (digest: string, size: number) => Promise<Uint8Array>;

/** Decode verified ranges in paint order. A sparse projection needs only
 * the header and candidate blocks. Catalog reads stop at the directory. */
async function decodeBody(index: CanvasDirectory, read: CanvasBlockReader, blocks: readonly Chunk[], partial = false, saved?: NativeSnapshot, selection?: Selection) {
	const fetch = async ([hash, size]: Chunk) => {
		const bytes = await read(hash, size);
		check(bytes.length === size && await artifactDigest(bytes) === hash);
		if (index.delta?.[0] === hash) {
			const [, offset, patch, digest] = index.delta;
			const next = new Uint8Array(bytes);
			next.set(patch, offset);
			check(await artifactDigest(next) === digest);
			return next;
		}
		return bytes;
	};
	if (index.schemaVersion === 4) {
		const bytes = blocks.length === 1 ? await fetch(blocks[0]) : new Uint8Array(blocks.reduce((sum, [, size]) => sum + size, 0));
		let offset = 0;
		if (blocks.length > 1) for (let i = 0; i < blocks.length; i += 16) {
			const parts = await Promise.all(blocks.slice(i, i + 16).map(fetch));
			for (const part of parts) { bytes.set(part, offset); offset += part.length; }
		}
		const { CanvasArchive } = canvasRuntime();
		const archive = selection ? selection.saved ? selection.saved.root.extend(bytes, selection.plan) : CanvasArchive.sparse(bytes, selection.plan)
			: saved ? CanvasArchive.leaves(bytes, saved.root) : new CanvasArchive(bytes, partial);
		try {
			const parsed = readProjection(bytes, archive.projection(), archive.strings().split('\0'), partial, saved?.document, selection,
				selection?.plan[1] === 2 ? archive.parents() : undefined);
			const doc = parsed.document;
			check(parsed.cacheable && doc.documentId === index.documentId && doc.mode === index.mode && doc.createdAt === index.createdAt
				&& (partial || !!doc.shapes.length === index.hasContent));
			// A stale connector can be rerouted or removed during validation.
			// Its original checkpoint would disagree with the validated graph.
			if (parsed.routed) archive.free();
			else {
				nativeRoots.set(doc, archive.checkpoint());
				if (selection?.plan[1] === 2) resolvedWindows.add(doc);
			}
			return parsed;
		} catch (error) { archive.free(); throw error; }
	}
	const [first, ...chunks] = blocks;
	const [root, single] = await Promise.all([fetch(first), chunks.length === 1 ? fetch(chunks[0]) : undefined]);
	check(root.length >= 16);
	const view = new DataView(root.buffer, root.byteOffset, root.byteLength);
	const size = view.getUint32(4, true), count = view.getUint32(8, true), length = view.getUint32(12, true);
	const start = Math.ceil((16 + size) / 8) * 8;
	check(view.getUint32(0, true) === magic && start + count * axes.length * 8 === root.length
		&& chunks.length === Math.ceil(length * 8 / blockSize)
		&& chunks.every(([, n], i) => n === Math.min(blockSize, length * 8 - i * blockSize)));
	const header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(root.subarray(16, 16 + size)));
	const table = Object.values(objects(header));
	check(table.length === count);
	const frames = doubles(root, start);
	if (!littleEndian) swap(new Uint8Array(frames.buffer, frames.byteOffset, frames.byteLength));
	let cursor = 0;
	for (const row of table) {
		check(isRecord(row));
		for (const key of axes) {
			check(!Object.hasOwn(row, key));
			row[key] = frames[cursor++];
		}
	}
	let data: Uint8Array;
	if (single) data = single;
	else {
		data = new Uint8Array(length * 8);
		for (let i = 0; i < chunks.length; i += 4) {
			await Promise.all(chunks.slice(i, i + 4).map(async (chunk, j) => data.set(await fetch(chunk), (i + j) * blockSize)));
		}
	}
	if (!littleEndian) swap(data);
	const parsed = readCanvasHeader(header, doubles(data, 0));
	const doc = parsed.document;
	check(parsed.cacheable && doc.documentId === index.documentId && doc.mode === index.mode
		&& doc.createdAt === index.createdAt && !!doc.shapes.length === index.hasContent);
	return parsed;
}

export async function readCanvasPage(index: CanvasDirectory, read: CanvasBlockReader, position: number) {
	const page = index.pages?.[position];
	check(page);
	const { document } = await decodeBody(index, read, page[1]);
	takeNativeRoot(document)?.free();
	const [frame] = document.shapes;
	check(document.shapes.length === 1 && frame.kind === 'frame' && frame.id === page[0] && frame.sourcePage === undefined
		&& !document.assets.length && !document.resources);
	return frame;
}

export async function readCanvasLeaves(index: CanvasDirectory, read: CanvasBlockReader, added: readonly number[], saved: NativeSnapshot) {
	check(index.tiles && index.schemaVersion === 4 && added.length);
	return (await decodeBody(index, read, added.map(i => index.blocks[i]), true, saved)).document;
}

export async function readCanvasRanges(index: CanvasDirectory, read: CanvasBlockReader, blocks: readonly Chunk[], saved?: NativeSnapshot, oldSlots?: readonly number[]) {
	const ranges = index.ranges;
	check(ranges);
	const plan = new Uint32Array(ranges.length * 2);
	const resident = new Set(oldSlots);
	const incremental = saved?.root.hasDirectory();
	const fresh: Chunk[] = [];
	let start = 0, prior = 0, cursor = 0;
	for (const [i, range] of ranges.entries()) {
		const count = range[0] - start;
		plan[i * 2] = count;
		if (blocks[cursor]?.[0] === index.blocks[i][0]) {
			if ((incremental || range.length === 5) && resident.has(i)) plan[i * 2 + 1] = prior + 2;
			else {
				fresh.push(index.blocks[i]);
				plan[i * 2 + 1] = 1;
			}
			cursor++;
		} else check(range.length === 5);
		if (resident.has(i)) prior += count;
		start = range[0];
	}
	check(cursor === blocks.length);
	return decodeBody(index, read, fresh, blocks.length !== index.blocks.length, undefined, { plan, saved });
}

export async function decodeCanvasPackage(index: CanvasDirectory, read: CanvasBlockReader, deferPages = false, blocks = index.blocks) {
	await loadCanvasRuntime();
	if (index.ranges && blocks.length !== index.blocks.length) return readCanvasRanges(index, read, blocks);
	const main = await decodeBody(index, read, blocks, blocks.length !== index.blocks.length);
	if (!index.pages) return main;
	const { document } = main;
	const frames = document.shapes.filter(frame => frame.kind === 'frame' && frame.sourcePage !== undefined);
	check(frames.length === index.pages.length && frames.every(frame => frame.kind === 'frame' && index.pages?.[frame.sourcePage!]?.[0] === frame.id));
	if (deferPages) return main;
	takeNativeRoot(document)?.free();
	const shapes: CanvasShape[] = [];
	for (const frame of document.shapes) {
		shapes.push(frame.kind === 'frame' && frame.sourcePage !== undefined ? await readCanvasPage(index, read, frame.sourcePage) : frame);
	}
	return readCanvasFile(serializeCanvasDocument({ ...document, shapes }));
}

type Tile = readonly [start: number, end: number, left: number, top: number, right: number, bottom: number];
type NativeRoot = ReturnType<InstanceType<ReturnType<typeof canvasRuntime>['CanvasStore']>['checkpoint']>;
const nativeRoots = new WeakMap<CanvasDocument, NativeRoot>();
const resolvedWindows = new WeakSet<CanvasDocument>();
export function isResolvedWindow(document: CanvasDocument): boolean { return resolvedWindows.has(document); }

export function takeNativeRoot(document: CanvasDocument): NativeRoot | undefined {
	const root = nativeRoots.get(document);
	nativeRoots.delete(document);
	return root;
}

/** Compose validated leaf runs in original paint order. The native root
 * and the immutable projection borrow exactly the same retained slots. */
export function windowCanvasTiles(index: CanvasDirectory, slots: readonly number[], saved: NativeSnapshot,
	oldSlots: readonly number[], added: readonly number[], incoming?: CanvasDocument): CanvasDocument {
	using source = incoming && takeNativeRoot(incoming);
	check(index.tiles && (!incoming || source));
	const start = index.tiles[0][0];
	const prior = NativeBoard.get(saved.document.shapes), incomingBoard = incoming && NativeBoard.get(incoming.shapes);
	const native = prior && (!incoming || incomingBoard) ? prior : undefined;
	const frame = start ? saved.document.shapes[0] : undefined;
	check(!start || frame?.kind === 'frame');
	const kept = native?.leaves ?? (frame?.kind === 'frame' ? frame.children : saved.document.shapes);
	const first = !native && incoming?.shapes[0];
	const fresh = native ? incomingBoard?.leaves ?? [] : start && first && first.kind === 'frame' ? first.children : incoming?.shapes ?? [];
	const selected = new Set(slots), old = new Set(oldSlots), extra = new Set(added);
	const leaves: (NativeLeaf | CanvasShape)[] = [], order: number[] = start ? [0] : [];
	let a = 0, b = 0;
	for (const [i, [begin, end]] of index.tiles.entries()) {
		const slot = i + 1, size = end - begin;
		if (selected.has(slot)) {
			check(old.has(slot) !== extra.has(slot));
			for (let j = 0; j < size; j++) {
				if (old.has(slot)) { leaves.push(kept[a + j]); order.push(start + a + j); }
				else { leaves.push(fresh[b + j]); order.push(~(start + b + j)); }
			}
		}
		if (old.has(slot)) a += size;
		if (extra.has(slot)) b += size;
	}
	check(a === kept.length && b === fresh.length);
	let doc: CanvasDocument;
	if (native) {
		const rows = leaves as NativeBoard['leaves'];
		const target = new NativeBoard(rows, native.template, rows.filter((row): row is Extract<CanvasShape, { kind: 'image'; }> => !(row instanceof NativeLeaf)));
		doc = native.rebase(target).document(saved.document);
	} else {
		const children = leaves as CanvasShape[];
		doc = documentFromShapes(frame?.kind === 'frame' ? [{ ...frame, children }] : children, saved.document, saved.document.assets);
	}
	nativeRoots.set(doc, saved.root.window(source ?? saved.root, Uint32Array.from(order)));
	return doc;
}

function tileBounds(root: NativeRoot, start: number, end: number): Tile {
	const [left, top, right, bottom] = root.tileBounds(start, end);
	return [start, end, left, top, right, bottom];
}

const directories = new WeakMap<readonly Range[], Float64Array>();

function rangeWords(ranges: readonly Range[]): Float64Array {
	let data = directories.get(ranges);
	if (!data) {
		data = new Float64Array(ranges.length * 5).fill(NaN);
		for (const [i, range] of ranges.entries()) data.set(range, i * 5);
		directories.set(ranges, data);
	}
	return data;
}

export function predictCanvasRanges(index: CanvasDirectory, resident: ReadonlySet<number>, old: CanvasBounds, view: CanvasBounds, elapsed: number): number[] {
	if (!index.ranges) return [];
	const motion = new Float64Array([old.x, old.y, old.width, old.height, view.x, view.y, view.width, view.height, elapsed]);
	const sizes = Uint32Array.from(index.blocks, (block, i) => resident.has(i) ? 0 : block[1]);
	return Array.from(canvasRuntime().CanvasArchive.predict(rangeWords(index.ranges), motion, sizes));
}

export function canvasTileIndices(index: CanvasDirectory, view?: CanvasBounds): number[] {
	if (index.ranges) {
		if (!view) return index.ranges.map((_, i) => i);
		return Array.from(canvasRuntime().CanvasArchive.visible(rangeWords(index.ranges), view.x, view.y, view.x + view.width, view.y + view.height));
	}
	const slots = [0];
	for (const [i, [, , x, y, right, bottom]] of (index.tiles ?? []).entries()) {
		if (!view || right >= view.x && bottom >= view.y && x <= view.x + view.width && y <= view.y + view.height) slots.push(i + 1);
	}
	return slots;
}

export function canvasBlockHashes(index?: CanvasDirectory): Set<string> {
	const hashes = new Set(index?.blocks.map(([hash]) => hash));
	for (const [, blocks] of index?.pages ?? []) for (const [hash] of blocks) hashes.add(hash);
	return hashes;
}

/** First independent paint slot. These boards have no derived sibling
 * geometry, so a position edit and a range save can both stay local. */
export function canvasBoardStart(doc: CanvasDocument, flat: readonly CanvasShape[], minimum = 128): number | undefined {
	if (isPagedCanvasMode(doc.mode) || doc.resources || flat.length < minimum || flat.length > 32768) return;
	const start = doc.shapes.length === 1 && flat[0]?.kind === 'frame' ? 1 : 0;
	for (let i = 0; i < flat.length; i++) {
		const shape = flat[i];
		if (shape.effects || shape.blendMode || shape.motion || shape.interactions || shape.sourceId || 'link' in shape) return;
		if (shape.kind === 'frame') {
			if (i >= start || shape.scene || shape.autoLayout || shape.instance || shape.component) return;
		} else if (shape.kind === 'path') {
			if (shape.network || shape.connector || shape.widthPoints || shape.strokeCap && shape.strokeCap !== 'butt') return;
		} else if (shape.kind !== 'rectangle' && shape.kind !== 'ellipse' && shape.kind !== 'image') return;
	}
	return start;
}

export interface NativeSnapshot {
	readonly document: CanvasDocument;
	readonly root: NativeRoot;
}

export interface PreviousPackage {
	readonly index: CanvasDirectory;
	readonly root?: NativeRoot;
	readonly slots?: readonly number[];
}

export function canPatchTiles(snapshot: NativeSnapshot, previous: PreviousPackage): boolean {
	const { index, root } = previous;
	if (!root || !snapshot.root.sameOrder(root)) return false;
	if (index.ranges && previous.slots) {
		let cursor = 0, next = 0;
		for (const [i, range] of index.ranges.entries()) {
			if (previous.slots[next] !== i) {
				if (range.length === 1) return false;
				continue;
			}
			const end = cursor + range[0] - (index.ranges[i - 1]?.[0] ?? 0);
			if (!snapshot.root.unchanged(root, cursor, end) && (range.length === 1 || !snapshot.root.independent(cursor, end))) return false;
			cursor = end;
			next++;
		}
		return next === previous.slots.length && cursor === flattenCanvasShapes(snapshot.document.shapes).length;
	}
	if (!index.tiles) return false;
	const first = index.tiles[0][0];
	return (!first || snapshot.root.unchanged(root, 0, first))
		&& (NativeBoard.get(snapshot.document.shapes)?.start ?? canvasBoardStart(snapshot.document, flattenCanvasShapes(snapshot.document.shapes), 0)) === first;
}

// A small fixed-length edit can travel with the conditional manifest
// write. Keep one bounded span against one immutable block, never a chain.
// Re-encoding the prior root must reproduce its exact verified digest.
async function tileDelta(before: Uint8Array, after: Uint8Array, base: Chunk, old?: Delta): Promise<Delta | undefined> {
	if (before.length !== after.length || base[1] !== before.length || old && old[0] !== base[0]) return;
	const a = new Uint32Array(before.buffer, before.byteOffset, before.length / 4);
	const b = new Uint32Array(after.buffer, after.byteOffset, after.length / 4);
	let first = 0, end = a.length;
	while (first < end && a[first] === b[first]) first++;
	if (first === end) return;
	while (a[end - 1] === b[end - 1]) end--;
	const offset = Math.min(first * 4, old?.[1] ?? Infinity);
	const last = Math.max(end * 4, old ? old[1] + old[2].length : 0);
	if (last - offset > maxDelta) return;
	const [prior, result] = await Promise.all([artifactDigest(before), artifactDigest(after)]);
	if (prior !== (old?.[3] ?? base[0])) return;
	return [base[0], offset, Array.from(after.subarray(offset, last)), result];
}

/** Pin a Rust root before starting any asynchronous hash or file operation. */
export async function encodeNativePackage(snapshot: NativeSnapshot, name: string, previous?: PreviousPackage) {
	const { document, root } = snapshot;
	const board = NativeBoard.get(document.shapes);
	const flat = board ? undefined : flattenCanvasShapes(document.shapes);
	const length = board?.length ?? flat!.length;
	const blocks = new Map<string, Uint8Array>();
	const tiles: Tile[] = [];
	const ranges: Range[] = [];
	const pages: (readonly [string, readonly Chunk[]])[] = [];
	const prior = canvasBlockHashes(previous?.index);
	const chunk = async (bytes: Uint8Array): Promise<Chunk> => {
		const hash = await artifactDigest(bytes);
		if (!prior.has(hash)) blocks.set(hash, bytes);
		return [hash, bytes.length];
	};
	const start = flat ? canvasBoardStart(document, flat) : length >= 128 && length <= 32768 ? board!.start : undefined;
	const runs = !previous?.slots && start === undefined && !isPagedCanvasMode(document.mode) && length >= 128 && length <= 32768 ? root.ranges() : undefined;
	const empty = new Uint32Array();
	const split = (bytes: Uint8Array) => {
		const parts: Promise<Chunk>[] = [];
		for (let i = 0; i < bytes.length; i += blockSize) parts.push(chunk(bytes.subarray(i, i + blockSize)));
		return parts;
	};
	const tasks: Promise<Chunk>[] = [];
	const oldDelta = previous?.index.delta;
	let delta: Delta | undefined, attempted = false;
	const tileChunk = async (first: number, end: number, slot: number): Promise<Chunk> => {
		const bytes = root.binary(first, end, undefined, empty);
		const base = previous?.index.blocks[slot];
		// Small tiles are cheaper to replace. Cap speculative comparison
		// work for bulk edits and keep the directory within its size limit.
		if (base && !attempted && bytes.length >= 32 * 1024 && bytes.length <= blockSize && previous?.root
			&& (!oldDelta || oldDelta[0] === base[0]) && root.sameOrder(previous.root)) {
			attempted = true;
			const before = previous.root.binary(first, end, undefined, empty);
			delta = await tileDelta(before, bytes, base, oldDelta);
			if (delta) return base;
		}
		return chunk(bytes);
	};
	if (previous?.slots && previous.index.ranges) {
		check(previous.root && canPatchTiles(snapshot, previous));
		const selected = new Set(previous.slots);
		let cursor = 0;
		for (const [i, range] of previous.index.ranges.entries()) {
			const end = cursor + range[0] - (previous.index.ranges[i - 1]?.[0] ?? 0);
			if (selected.has(i) && !root.unchanged(previous.root, cursor, end)) {
				const [, , left, top, right, bottom] = tileBounds(root, cursor, end);
				ranges.push([range[0], left, top, right, bottom]);
				tasks.push(tileChunk(cursor, end, i));
			} else {
				ranges.push(range);
				tasks.push(Promise.resolve(previous.index.blocks[i]));
			}
			if (selected.has(i)) cursor = end;
		}
	} else if (previous?.slots) {
		check(previous.index.tiles && previous.root && canPatchTiles(snapshot, previous));
		const selected = new Set(previous.slots);
		let cursor = previous.index.tiles[0][0];
		tasks.push(Promise.resolve(previous.index.blocks[0]));
		for (const [i, tile] of previous.index.tiles.entries()) {
			const [first, last] = tile;
			const end = cursor + last - first;
			if (selected.has(i + 1) && !root.unchanged(previous.root, cursor, end)) {
				const [, , left, top, right, bottom] = tileBounds(root, cursor, end);
				tiles.push([first, last, left, top, right, bottom]);
				tasks.push(tileChunk(cursor, end, i + 1));
			} else {
				tiles.push(tile);
				tasks.push(Promise.resolve(previous.index.blocks[i + 1]));
			}
			if (selected.has(i + 1)) cursor = end;
		}
		check(cursor === length);
	} else if (start !== undefined) {
		const sameFrame = !start || !!previous?.root && root.unchanged(previous.root, 0, start);
		const sameHeader = sameFrame && previous?.root && previous.index.documentId === document.documentId
			&& previous.index.tiles?.[0]?.[0] === start && root.sameOrder(previous.root);
		tasks.push(sameHeader ? Promise.resolve(previous.index.blocks[0]) : chunk(root.binary(0, start, document.documentId, empty)));
		for (let first = start; first < length; first += 64) {
			const end = Math.min(first + 64, length);
			const old = previous?.index.tiles?.[tiles.length];
			if (old && old[0] === first && old[1] === end && previous?.root && root.unchanged(previous.root, first, end)
				&& sameFrame) {
				tasks.push(Promise.resolve(previous.index.blocks[tiles.length + 1]));
				tiles.push(old);
			} else {
				tiles.push(tileBounds(root, first, end));
				tasks.push(tileChunk(first, end, tiles.length));
			}
		}
	} else if (runs?.length) {
		let first = 0;
		for (let i = 0; i < runs.length; i += 5) {
			const end = runs[i], slot = ranges.length;
			const old = previous?.index.ranges;
			const reuse = old && old[slot]?.[0] === end && (slot === 0 || old[slot - 1][0] === first)
				&& previous.root && root.unchanged(previous.root, first, end)
				&& (slot !== 0 || previous.index.documentId === document.documentId && root.sameOrder(previous.root));
			ranges.push(Number.isNaN(runs[i + 1]) ? [end] : [end, runs[i + 1], runs[i + 2], runs[i + 3], runs[i + 4]]);
			tasks.push(reuse ? Promise.resolve(previous.index.blocks[slot])
				: ranges[slot].length === 5 ? tileChunk(first, end, slot)
					: chunk(root.binary(first, end, first ? undefined : document.documentId, empty)));
			first = end;
		}
		check(first === length);
	} else {
		const deferred: number[] = [];
		if (flat && independentPages(document) && (flat.length >= 128 || flat.some(s => s.kind === 'path' && (bufferedPath(s)?.length ?? s.nodes.length * 6) >= 600))) {
			for (let i = 1; i < flat.length; i++) {
				const frame = flat[i];
				if (frame.kind !== 'frame' || frame === document.shapes[0] || frame.id === document.coverFrameId || !frame.children.length || !document.shapes.includes(frame)) continue;
				deferred.push(i);
				const end = i + 1 + flattenCanvasShapes(frame.children).length;
				pages.push([frame.id, await Promise.all(split(root.binary(i, end, document.documentId, empty)))]);
				i = end - 1;
			}
		}
		tasks.push(...split(root.binary(0, length, document.documentId, Uint32Array.from(deferred))));
	}
	const chunks = await Promise.all(tasks);
	if (!delta && oldDelta && chunks.some(block => block[0] === oldDelta[0] && previous?.index.blocks.includes(block))) delta = oldDelta;
	const index: CanvasDirectory = {
		schemaVersion: 4, documentId: document.documentId, mode: document.mode, name, createdAt: document.createdAt,
		hasContent: previous?.slots ? previous.index.hasContent : !!document.shapes.length, blocks: chunks, ...(delta && { delta }), ...(tiles.length ? { tiles } : {}), ...(ranges.length ? { ranges } : {}), ...(pages.length ? { pages } : {}),
	};
	const hashes = canvasBlockHashes(index);
	const retired = [...prior].filter(hash => !hashes.has(hash)).slice(0, 512);
	const directory = retired.length ? { ...index, retired } : index;
	const manifest = JSON.stringify(directory);
	check(canvasDirectory(manifest));
	return { manifest, index: directory, blocks };
}
