import { NativeBoard, NativeLeaf, NativeRange } from './canvasNativeBoard.js';
import { isRecord } from '../../../../../base/common/types.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { artifactDigest } from '../../../artifact/common/artifactDigest.js';
import { CanvasWorkspaceId } from '../canvasKinds.js';
import { canvasRuntime } from '../engine/canvasRuntime.js';
import { placeCanvasFrame, type CanvasBounds } from '../canvasGeometry.js';
import { bufferedPath, NativePath } from './canvasPathBuffer.js';
import { flattenCanvasShapes, getCanvasShapeEntries, type ShapeEntry } from './canvasShapes.js';
import { documentFromShapes, readCanvasFile, readCanvasHeader, serializeCanvasDocument, type CanvasDocument, type CanvasShape } from './canvasDocument.js';

// The small commit record is also the catalog projection. Object geometry
// and path controls are binary, never duplicated in the commit record.
export type Chunk = readonly [digest: string, bytes: number];
export interface CanvasDirectory {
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
const axes = ['x', 'y', 'width', 'height', 'rotation'] as const;
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function check(ok: unknown): asserts ok {
	if (!ok) throw new TypeError('Invalid canvas package');
}

export function canvasDirectory(content: string): CanvasDirectory | undefined {
	// Older manifests may be many megabytes. Avoid parsing their graph twice.
	if (content.length > 128 * 1024) return undefined;
	const index = JSON.parse(content);
	if (index?.schemaVersion !== 3 && index?.schemaVersion !== 4) return undefined;
	check(typeof index.documentId === 'string' && isUUID(index.documentId) && Object.values(CanvasWorkspaceId).includes(index.mode)
		&& typeof index.name === 'string' && typeof index.hasContent === 'boolean'
		&& (index.createdAt === undefined || Number.isFinite(index.createdAt) && index.createdAt >= 0)
		&& Array.isArray(index.blocks) && index.blocks.length > 0 && index.blocks.length <= maxSize / blockSize + 1
		&& Object.keys(index).every(key => ['schemaVersion', 'documentId', 'mode', 'name', 'createdAt', 'hasContent', 'blocks', 'pages', 'tiles', 'retired'].includes(key)));
	if (index.tiles !== undefined) {
		check(index.schemaVersion === 4 && !index.pages && index.mode !== CanvasWorkspaceId.Slides
			&& Array.isArray(index.tiles) && index.tiles.length === index.blocks.length - 1 && index.tiles.length > 0);
		let end = 0;
		for (const tile of index.tiles) {
			check(Array.isArray(tile) && tile.length === 6 && tile.every(Number.isFinite)
				&& Number.isSafeInteger(tile[0]) && Number.isSafeInteger(tile[1]) && tile[0] === (end || Math.min(1, tile[0])) && tile[0] >= 0
				&& tile[1] > tile[0] && tile[1] <= 0xffffffff && tile[4] >= tile[2] && tile[5] >= tile[3]);
			end = tile[1];
		}
	}
	if (index.retired !== undefined) check(index.schemaVersion === 4 && Array.isArray(index.retired) && index.retired.length <= 1024
		&& index.retired.every((key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)));
	const all = [...index.blocks];
	if (index.pages !== undefined) {
		check(index.mode === CanvasWorkspaceId.Slides && Array.isArray(index.pages) && index.pages.length > 0 && index.pages.length <= 128);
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
function readProjection(bytes: Uint8Array, fields: Uint32Array, strings: string[], partial: boolean, saved?: CanvasDocument, compact = true): ReturnType<typeof readCanvasHeader> {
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
			case 12:
			case 13: {
				const id = value(), x = value(), y = value(), width = value(), height = value(), rotation = value(), fill = value();
				return { id, x, y, width, height, rotation, fill, kind: field >>> 28 === 12 ? 'rectangle' : 'ellipse' };
			}
			case 11: {
				// Fixed scalar order from Reader::project_leaf. Zero means no
				// subpaths property, one means an explicitly empty array.
				const id = value() as string, x = value() as number, y = value() as number;
				const width = value() as number, height = value() as number, rotation = value() as number;
				const fill = value() as string, fillRule = value() as 'evenodd' | 'nonzero' | null;
				const closed = value() as boolean, strokeWidth = value() as number;
				const counts = [fields[next++]];
				for (let i = 1; i < n; i++) counts.push(fields[next++]);
				return new NativePath({ id, x, y, width, height, rotation, fill, ...(fillRule && { fillRule }) }, closed, strokeWidth, counts, !!n);
			}
			default: throw new TypeError('Invalid canvas field');
		}
	}
	let header: unknown, first: Record<string, unknown> | undefined;
	const rows: Record<string, unknown>[] = [], leaves: (NativeLeaf | number)[] = [];
	const ids: string[] = [];
	const fallback = () => readProjection(bytes, fields, strings, partial, saved, false);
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
			if (compact && tag >= 11 && tag <= 13) {
				range ??= new NativeRange(fields, strings, new DataView(new Uint8Array(bytes.subarray(base, start)).buffer), base, values);
				const leaf = new NativeLeaf(range, next, control);
				leaves.push(leaf);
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
				else if (row.kind !== 'frame' || rows.length || leaves.length || saved || Object.keys(row).some(key =>
					!['id', 'x', 'y', 'width', 'height', 'rotation', 'fill', 'kind', 'clip', 'children', 'name', 'locked', 'visible', 'opacity'].includes(key))) return fallback();
			}
			rows.push(row);
			first ??= row;
			if (row !== first || row.kind !== 'frame') ids.push(row.id);
		}
		if (compact) check(control === values.length);
		base = start + size;
	}
	check(cursor === fields[0] * 8);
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
	if (compact && (header.resources !== undefined || artifact.mode === CanvasWorkspaceId.Slides ||
		first?.kind === 'frame' && (!Array.isArray(artifact.roots) || artifact.roots.length !== 1))) return fallback();
	artifact.objects = {};
	if (partial || compact) {
		if (first?.kind === 'frame') {
			check(partial || Array.isArray(first.children));
			first.children = ids;
		}
		else artifact.roots = ids;
	}
	// Rust has validated every compact scalar, control and ownership edge.
	// The host schema still owns header, frame and image validation.
	const parsed = readCanvasHeader(header, compact ? [] : controls, rows);
	if (!compact) return parsed;
	const roots = parsed.document.shapes;
	const frame = roots[0]?.kind === 'frame' ? roots[0] : undefined;
	const images = (frame?.children ?? roots) as readonly Extract<CanvasShape, { kind: 'image'; }>[];
	const board = new NativeBoard(leaves.map(leaf => typeof leaf === 'number' ? images[leaf] : leaf), frame && { ...frame, children: [] }, images);
	return { ...parsed, document: board.document(parsed.document) };
}

function independentPages(document: CanvasDocument): boolean {
	if (document.mode !== CanvasWorkspaceId.Slides || document.resources || document.assets.length || document.shapes.length < 2
		|| document.shapes.length > 129 || document.shapes.some(frame => frame.kind !== 'frame' || frame.sourcePage !== undefined || frame.autoLayout)) return false;
	return flattenCanvasShapes(document.shapes).every(shape => !shape.interactions && !shape.sourceId && !(shape.kind === 'frame' && (shape.instance || shape.component))
		&& !(shape.kind === 'path' && shape.connector) && !('link' in shape));
}

export type CanvasBlockReader = (digest: string, size: number) => Promise<Uint8Array>;

/** Decode verified ranges in paint order. A sparse projection needs only
 * the header and candidate blocks. Catalog reads stop at the directory. */
async function decodeBody(index: CanvasDirectory, read: CanvasBlockReader, blocks: readonly Chunk[], partial = false, saved?: NativeSnapshot) {
	const fetch = async ([hash, size]: Chunk) => {
		const bytes = await read(hash, size);
		check(bytes.length === size && await artifactDigest(bytes) === hash);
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
		const archive = saved ? CanvasArchive.leaves(bytes, saved.root) : new CanvasArchive(bytes, partial);
		try {
			const parsed = readProjection(bytes, archive.projection(), archive.strings().split('\0'), partial, saved?.document);
			const doc = parsed.document;
			check(parsed.cacheable && doc.documentId === index.documentId && doc.mode === index.mode && doc.createdAt === index.createdAt
				&& (partial || !!doc.shapes.length === index.hasContent));
			nativeRoots.set(doc, archive.checkpoint());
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

export async function decodeCanvasPackage(index: CanvasDirectory, read: CanvasBlockReader, deferPages = false, blocks = index.blocks) {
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

function tileGeometry(entries: readonly ShapeEntry[], slot: number, board?: NativeBoard) {
	const leaf = board?.leaves[slot - board.start];
	if (board && leaf instanceof NativeLeaf) {
		const local = board.positions.get(slot) ?? leaf.frame;
		const world = board.frame ? placeCanvasFrame(board.frame, local, 1) : local;
		return { world, parentScale: 1, path: leaf.kind === 'path' ? leaf : undefined };
	}
	const { shape, worldFrame, parentScale } = entries[slot];
	return { world: worldFrame ?? entries[slot].world, parentScale, path: shape.kind === 'path' ? shape : undefined };
}

/** A block covers a contiguous paint range. Include the hull of all control
 * points, not just the layer frame. A cubic cannot leave that hull. */
function tileBounds(entries: readonly ShapeEntry[], start: number, end: number, board?: NativeBoard): Tile {
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (let i = start; i < end; i++) {
		const { world, parentScale, path: shape } = tileGeometry(entries, i, board);
		const { x, y, width, height, rotation } = world;
		let rx = .5, ry = .5, pad = 0;
		if (shape) {
			pad = (4 * shape.strokeWidth + 4) * parentScale;
			const path = shape instanceof NativeLeaf ? shape : bufferedPath(shape);
			if (path) {
				const length = path.length;
				for (let n = 0; n < length; n += 2) {
					rx = Math.max(rx, Math.abs(path.at(n) - .5));
					ry = Math.max(ry, Math.abs(path.at(n + 1) - .5));
				}
			} else if (!(shape instanceof NativeLeaf)) {
				for (const contour of [shape, ...shape.subpaths ?? []]) for (const node of contour.nodes) {
					for (const p of [node, node.incoming, node.outgoing]) {
						rx = Math.max(rx, Math.abs(p.x - .5));
						ry = Math.max(ry, Math.abs(p.y - .5));
					}
				}
			}
		}
		const sin = Math.abs(Math.sin(rotation * Math.PI / 180)), cos = Math.abs(Math.cos(rotation * Math.PI / 180));
		const dx = cos * width * rx + sin * height * ry + pad + 1;
		const dy = sin * width * rx + cos * height * ry + pad + 1;
		left = Math.min(left, x + width / 2 - dx);
		right = Math.max(right, x + width / 2 + dx);
		top = Math.min(top, y + height / 2 - dy);
		bottom = Math.max(bottom, y + height / 2 + dy);
	}
	return [start, end, Math.floor(left), Math.floor(top), Math.ceil(right), Math.ceil(bottom)];
}

export function canvasTileIndices(index: CanvasDirectory, view?: CanvasBounds): number[] {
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
	if (doc.mode === CanvasWorkspaceId.Slides || doc.resources || flat.length < minimum || flat.length > 32768) return;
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
	if (!root || !index.tiles || !snapshot.root.sameOrder(root)) return false;
	const first = index.tiles[0][0];
	return (!first || snapshot.root.unchanged(root, 0, first))
		&& (NativeBoard.get(snapshot.document.shapes)?.start ?? canvasBoardStart(snapshot.document, flattenCanvasShapes(snapshot.document.shapes), 0)) === first;
}

/** Pin a Rust root before starting any asynchronous hash or file operation. */
export async function encodeNativePackage(snapshot: NativeSnapshot, name: string, previous?: PreviousPackage) {
	const { document, root } = snapshot;
	const board = NativeBoard.get(document.shapes);
	const flat = board ? undefined : flattenCanvasShapes(document.shapes);
	const length = board?.length ?? flat!.length;
	const blocks = new Map<string, Uint8Array>();
	const tiles: Tile[] = [];
	const pages: (readonly [string, readonly Chunk[]])[] = [];
	const prior = canvasBlockHashes(previous?.index);
	const chunk = async (bytes: Uint8Array): Promise<Chunk> => {
		const hash = await artifactDigest(bytes);
		if (!prior.has(hash)) blocks.set(hash, bytes);
		return [hash, bytes.length];
	};
	const start = flat ? canvasBoardStart(document, flat) : length >= 128 && length <= 32768 ? board!.start : undefined;
	const empty = new Uint32Array();
	const split = (bytes: Uint8Array) => {
		const parts: Promise<Chunk>[] = [];
		for (let i = 0; i < bytes.length; i += blockSize) parts.push(chunk(bytes.subarray(i, i + blockSize)));
		return parts;
	};
	const tasks: Promise<Chunk>[] = [];
	if (previous?.slots) {
		check(previous.index.tiles && previous.root && canPatchTiles(snapshot, previous));
		const selected = new Set(previous.slots);
		let cursor = previous.index.tiles[0][0];
		tasks.push(Promise.resolve(previous.index.blocks[0]));
		let entries: readonly ShapeEntry[] | undefined;
		for (const [i, tile] of previous.index.tiles.entries()) {
			const [first, last] = tile;
			const end = cursor + last - first;
			if (selected.has(i + 1) && !root.unchanged(previous.root, cursor, end)) {
				entries ??= getCanvasShapeEntries(document.shapes);
				const [, , left, top, right, bottom] = tileBounds(entries, cursor, end, board);
				tiles.push([first, last, left, top, right, bottom]);
				tasks.push(chunk(root.binary(cursor, end, undefined, empty)));
			} else {
				tiles.push(tile);
				tasks.push(Promise.resolve(previous.index.blocks[i + 1]));
			}
			if (selected.has(i + 1)) cursor = end;
		}
		check(cursor === length);
	} else if (start !== undefined) {
		tasks.push(chunk(root.binary(0, start, document.documentId, empty)));
		let entries: readonly ShapeEntry[] | undefined;
		for (let first = start; first < length; first += 64) {
			const end = Math.min(first + 64, length);
			const old = previous?.index.tiles?.[tiles.length];
			if (old && old[0] === first && old[1] === end && previous?.root && root.unchanged(previous.root, first, end)
				&& (!start || root.unchanged(previous.root, 0, start))) {
				tasks.push(Promise.resolve(previous.index.blocks[tiles.length + 1]));
				tiles.push(old);
			} else {
				entries ??= getCanvasShapeEntries(document.shapes);
				tiles.push(tileBounds(entries, first, end, board));
				tasks.push(chunk(root.binary(first, end, undefined, empty)));
			}
		}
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
	const index: CanvasDirectory = {
		schemaVersion: 4, documentId: document.documentId, mode: document.mode, name, createdAt: document.createdAt,
		hasContent: previous?.slots ? previous.index.hasContent : !!document.shapes.length, blocks: await Promise.all(tasks), ...(tiles.length ? { tiles } : {}), ...(pages.length ? { pages } : {}),
	};
	const hashes = canvasBlockHashes(index);
	const retired = [...prior].filter(hash => !hashes.has(hash)).slice(0, 512);
	const directory = retired.length ? { ...index, retired } : index;
	const manifest = JSON.stringify(directory);
	check(canvasDirectory(manifest));
	return { manifest, index: directory, blocks };
}
