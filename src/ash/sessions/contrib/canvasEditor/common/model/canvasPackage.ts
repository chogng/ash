import { isRecord } from '../../../../../base/common/types.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { artifactDigest } from '../../../artifact/common/artifactDigest.js';
import { CanvasWorkspaceId } from '../canvasKinds.js';
import { flattenCanvasShapes } from './canvasShapes.js';
import { readCanvasFile, readCanvasHeader, serializeCanvasDocument, type CanvasDocument, type CanvasShape } from './canvasDocument.js';

// The small commit record is also the catalog projection. Object geometry
// and path controls are binary, never duplicated in the commit record.
type Chunk = readonly [digest: string, bytes: number];
export interface CanvasDirectory {
	readonly schemaVersion: 3;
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
	if (index?.schemaVersion !== 3) return undefined;
	check(typeof index.documentId === 'string' && isUUID(index.documentId) && Object.values(CanvasWorkspaceId).includes(index.mode)
		&& typeof index.name === 'string' && typeof index.hasContent === 'boolean'
		&& (index.createdAt === undefined || Number.isFinite(index.createdAt) && index.createdAt >= 0)
		&& Array.isArray(index.blocks) && index.blocks.length > 0 && index.blocks.length <= maxSize / blockSize + 1
		&& Object.keys(index).every(key => ['schemaVersion', 'documentId', 'mode', 'name', 'createdAt', 'hasContent', 'blocks', 'pages'].includes(key)));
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

/** Convert the exact pinned writer snapshot. The writer's ordered object
 * table owns the frame order. Controls use validated tree traversal order. */
async function encodeBody({ header, reader }: ReturnType<typeof readCanvasFile>, output: Map<string, Uint8Array>) {
	const table = Object.values(objects(header));
	const frames = new Float64Array(table.length * axes.length);
	let cursor = 0;
	for (const row of table) {
		check(isRecord(row));
		for (const key of axes) {
			check(typeof row[key] === 'number');
			frames[cursor++] = row[key];
			row[key] = undefined;
		}
	}
	const meta = new TextEncoder().encode(JSON.stringify(header));
	const start = Math.ceil((16 + meta.byteLength) / 8) * 8;
	check(start + frames.byteLength + reader.length * 8 <= maxSize);
	const root = new Uint8Array(start + frames.byteLength);
	const view = new DataView(root.buffer);
	view.setUint32(0, magic, true);
	view.setUint32(4, meta.length, true);
	view.setUint32(8, table.length, true);
	view.setUint32(12, reader.length, true);
	root.set(meta, 16);
	doubles(root, start).set(frames);
	const data = new Uint8Array(reader.length * 8);
	reader.write(doubles(data, 0));
	if (!littleEndian) { swap(root.subarray(start)); swap(data); }
	const parts = [root];
	for (let i = 0; i < data.length; i += blockSize) parts.push(data.subarray(i, i + blockSize));
	const blocks = await Promise.all(parts.map(async part => [await artifactDigest(part), part.length] as const));
	for (const [i, [hash]] of blocks.entries()) output.set(hash, parts[i]);
	return blocks;
}

function independentPages(document: CanvasDocument): boolean {
	if (document.mode !== CanvasWorkspaceId.Slides || document.resources || document.assets.length || document.shapes.length < 2
		|| document.shapes.length > 129 || document.shapes.some(frame => frame.kind !== 'frame' || frame.sourcePage !== undefined || frame.autoLayout)) return false;
	return flattenCanvasShapes(document.shapes).every(shape => !shape.interactions && !shape.sourceId && !(shape.kind === 'frame' && (shape.instance || shape.component))
		&& !(shape.kind === 'path' && shape.connector) && !('link' in shape));
}

export async function encodeCanvasPackage(content: string, name: string) {
	let parsed = readCanvasFile(content);
	const { document } = parsed;
	const blocks = new Map<string, Uint8Array>();
	const pages: (readonly [string, readonly Chunk[]])[] = [];
	// The existing page reader handles independent slides. Keep linked pages,
	// imported placeholders and shared resources in one validated graph.
	if (content.length >= 64 * 1024 && independentPages(document)) {
		const roots: CanvasShape[] = [];
		for (const shape of document.shapes) {
			if (!roots.length || shape.id === document.coverFrameId || shape.kind !== 'frame' || !shape.children.length) {
				roots.push(shape);
				continue;
			}
			const page = readCanvasFile(serializeCanvasDocument({ ...document, coverFrameId: undefined, shapes: [shape] }));
			roots.push({ ...shape, children: [], sourcePage: pages.length });
			pages.push([shape.id, await encodeBody(page, blocks)]);
		}
		if (pages.length) parsed = readCanvasFile(serializeCanvasDocument({ ...document, shapes: roots }));
	}
	const index: CanvasDirectory = {
		schemaVersion: 3, documentId: document.documentId, mode: document.mode, name, createdAt: document.createdAt,
		hasContent: !!document.shapes.length, blocks: await encodeBody(parsed, blocks), ...(pages.length ? { pages } : {}),
	};
	const manifest = JSON.stringify(index);
	check(canvasDirectory(manifest));
	return { manifest, blocks };
}

export type CanvasBlockReader = (digest: string, size: number) => Promise<Uint8Array>;

/** The editor needs every contour for synchronous picking. Only editor
 * opens request the numeric blocks. Catalog reads stop at the directory. */
async function decodeBody(index: CanvasDirectory, read: CanvasBlockReader, blocks: readonly Chunk[]) {
	const fetch = async ([hash, size]: Chunk) => {
		const bytes = await read(hash, size);
		check(bytes.length === size && await artifactDigest(bytes) === hash);
		return bytes;
	};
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
	const [frame] = document.shapes;
	check(document.shapes.length === 1 && frame.kind === 'frame' && frame.id === page[0] && frame.sourcePage === undefined
		&& !document.assets.length && !document.resources);
	return frame;
}

export async function decodeCanvasPackage(index: CanvasDirectory, read: CanvasBlockReader, deferPages = false) {
	const main = await decodeBody(index, read, index.blocks);
	if (!index.pages) return main;
	const { document } = main;
	const frames = document.shapes.filter(frame => frame.kind === 'frame' && frame.sourcePage !== undefined);
	check(frames.length === index.pages.length && frames.every(frame => frame.kind === 'frame' && index.pages?.[frame.sourcePage!]?.[0] === frame.id));
	if (deferPages) return main;
	const shapes: CanvasShape[] = [];
	for (const frame of document.shapes) {
		shapes.push(frame.kind === 'frame' && frame.sourcePage !== undefined ? await readCanvasPage(index, read, frame.sourcePage) : frame);
	}
	return readCanvasFile(serializeCanvasDocument({ ...document, shapes }));
}
