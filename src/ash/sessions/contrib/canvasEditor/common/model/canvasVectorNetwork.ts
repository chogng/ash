import { canvasRuntime } from '../engine/canvasRuntime.js';
import { isNonNegativeSafeInteger } from '../../../../../base/common/numbers.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import type { CanvasPoint } from '../canvasGeometry.js';
import { localize } from '../../../../../nls.js';
import { isCanvasColor } from './canvasPaint.js';
import { isRecord } from '../../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import type { CanvasPathNode } from './canvasDocument.js';
import { canvasSegments, isCanvasPoint, isCanvasVertex, reverseCanvasNodes, type CanvasVertex } from './canvasShapes.js';
import type { CanvasPath, CanvasPathContour } from './canvasVector.js';

/** Edges own their handles. A junction is one vertex, regardless of its degree. */
export interface CanvasVectorNetwork {
	readonly vertices: readonly CanvasVertex[];
	readonly edges: readonly { readonly id: string; readonly start: number; readonly end: number; readonly outgoing: CanvasPoint; readonly incoming: CanvasPoint; }[];
	/** Canonical boundary keys identify regions whose fill was removed with the paint tool. */
	readonly unfilledRegions?: readonly string[];
	readonly regionFills?: Readonly<Record<string, string>>;
}
interface CanvasVectorRegion {
	readonly key: string;
	readonly contour: CanvasPathContour;
	readonly filled: boolean;
	readonly area: number;
	readonly parent: number;
	readonly interior: CanvasPoint;
}

export function parseCanvasVectorNetwork(value: unknown): CanvasVectorNetwork {
	const fail = (): never => { throw new TypeError(localize('sessions.design.invalidNetwork', 'Invalid vector network')); };
	if (!isRecord(value) || Object.keys(value).some(key => !['vertices', 'edges', 'unfilledRegions', 'regionFills'].includes(key)) || !Array.isArray(value.vertices) || value.vertices.length < 2 || value.vertices.length > 10000 || !Array.isArray(value.edges) || !value.edges.length || value.edges.length > 10000) { return fail(); }
	const vertices = value.vertices;
	if (!vertices.every(isCanvasVertex)) return fail();
	const ids = new Set<string>();
	const edges = value.edges.map(edge => {
		if (!isRecord(edge) || Object.keys(edge).some(key => !['id', 'start', 'end', 'outgoing', 'incoming'].includes(key))
			|| typeof edge.id !== 'string' || !isUUID(edge.id) || ids.has(edge.id)
			|| !isNonNegativeSafeInteger(edge.start) || edge.start >= vertices.length
			|| !isNonNegativeSafeInteger(edge.end) || edge.end >= vertices.length || edge.start === edge.end
			|| !isCanvasPoint(edge.outgoing) || !isCanvasPoint(edge.incoming)) return fail();
		ids.add(edge.id);
		return { id: edge.id, start: edge.start, end: edge.end, outgoing: edge.outgoing, incoming: edge.incoming };
	});
	if (value.unfilledRegions !== undefined && (!Array.isArray(value.unfilledRegions) || value.unfilledRegions.length > 10000 || value.unfilledRegions.some(key => typeof key !== 'string' || key.length > 380000 || key.split(',').some(id => !ids.has(id))))) { return fail(); }
	const regionFills = value.regionFills;
	if (regionFills !== undefined && (!isRecord(regionFills) || Object.entries(regionFills).some(([key, fill]) => key.split(',').some(id => !ids.has(id)) || !isCanvasColor(fill)))) { return fail(); }
	if ([...(value.unfilledRegions as string[] ?? []), ...Object.keys(regionFills ?? {})].reduce((sum, key) => sum + key.length, 0) > edges.length * 150) { return fail(); }
	return { vertices, edges, ...(value.unfilledRegions ? { unfilledRegions: value.unfilledRegions as string[] } : {}), ...(regionFills ? { regionFills: regionFills as Record<string, string> } : {}) };
}
/** Incident edge indices in document order. A single edge identifies a tip, two a continuous stroke. */
const adjacency = new WeakCachedFunction((network: CanvasVectorNetwork) => {
	const edges: number[][] = network.vertices.map(() => []);
	for (const [i, edge] of network.edges.entries()) {
		edges[edge.start].push(i);
		edges[edge.end].push(i);
	}
	return edges;
});

export function canvasNetworkAdjacency(network: CanvasVectorNetwork): readonly (readonly number[])[] {
	return adjacency.get(network);
}

export function canvasNetworkContours(network: CanvasVectorNetwork): readonly CanvasPathContour[] {
	return network.edges.map(edge => ({
		closed: false, nodes: [
			{ ...network.vertices[edge.start], incoming: network.vertices[edge.start], outgoing: edge.outgoing },
			{ ...network.vertices[edge.end], incoming: edge.incoming, outgoing: network.vertices[edge.end] },
		]
	}));
}
export function canvasNetworkNodes(network: CanvasVectorNetwork): readonly CanvasPathNode[] {
	return network.vertices.map(point => ({ ...point, incoming: point, outgoing: point }));
}
export function toCanvasVectorNetwork(path: CanvasPath): CanvasVectorNetwork {
	if (path.network) { return path.network; }
	const vertices: CanvasVectorNetwork['vertices'][number][] = [], edges: CanvasVectorNetwork['edges'][number][] = [];
	for (const contour of [{ nodes: path.nodes, closed: path.closed }, ...(path.subpaths ?? [])]) {
		const offset = vertices.length;
		vertices.push(...contour.nodes.map(({ x, y, mirroring, cornerRadius, endpoint }) => ({ x, y, ...(mirroring ? { mirroring } : {}), ...(cornerRadius !== undefined ? { cornerRadius } : {}), ...(endpoint !== undefined ? { endpoint } : {}) })));
		for (let i = 0; i < contour.nodes.length - (contour.closed ? 0 : 1); i++) {
			const end = (i + 1) % contour.nodes.length;
			edges.push({ id: generateUuid(), start: offset + i, end: offset + end, outgoing: contour.nodes[i].outgoing, incoming: contour.nodes[end].incoming });
		}
	}
	return paintCanvasNetworkFromPath(path, { vertices, edges });
}
/** Re-evaluate the source fill rule on split faces; inserting intersections must not fill compound-path holes. */
export function paintCanvasNetworkFromPath(path: CanvasPath, network: CanvasVectorNetwork): CanvasVectorNetwork {
	const source = [{ nodes: path.nodes, closed: path.closed }, ...(path.subpaths ?? [])].filter(contour => contour.closed);
	const contours = source.map(contour => canvasSegments(contour));
	const controls = new Float64Array(contours.reduce((total, row) => total + row.length, 0));
	let offset = 0;
	for (const row of contours) { controls.set(row, offset); offset += row.length; }
	const { engine, regions } = regionsCache.get(network);
	const paints = engine.paint(controls, Uint32Array.from(contours, row => row.length / 8), path.fillRule === 'evenodd');
	const unfilledRegions: string[] = [];
	const regionFills: Record<string, string> = {};
	for (let i = 0; i < paints.length; i++) {
		const fill = source[paints[i] - 1]?.fill;
		if (paints[i] < 0) unfilledRegions.push(regions[i].key);
		else if (fill && fill !== path.fill) regionFills[regions[i].key] = fill;
	}
	const { unfilledRegions: _unfilled, regionFills: _colors, ...geometry } = network;
	return { ...geometry, ...(unfilledRegions.length ? { unfilledRegions } : {}), ...(Object.keys(regionFills).length ? { regionFills } : {}) };
}
/** Legacy contour fields are empty in network mode: geometry has exactly one owner. */
export function withCanvasVectorNetwork(path: CanvasPath, network: CanvasVectorNetwork): CanvasPath {
	const { subpaths: _subpaths, ...rest } = path;
	return { ...rest, nodes: [], closed: false, network };
}
export function moveCanvasNetworkVertices(network: CanvasVectorNetwork, indices: ReadonlySet<number>, dx: number, dy: number): CanvasVectorNetwork {
	const patches = canvasRuntime().moveNetwork(vertexRows.get(network), networkRows.get(network), Uint32Array.from(indices), dx, dy);
	return applyControls(network, patches);
}

export function setNetworkHandles(network: CanvasVectorNetwork, selected: ReadonlySet<number>, mode: NonNullable<CanvasVertex['mirroring']> | 'corner'): CanvasVectorNetwork {
	const patches = canvasRuntime().networkHandles(network.vertices.length, networkRows.get(network), Uint32Array.from(selected), mode);
	const mirroring = mode === 'corner' ? 'none' : mode;
	const vertices = network.vertices.map((point, i) => selected.has(i) ? { ...point, mirroring } : point);
	return applyControls(network, patches, vertices);
}

function applyControls(network: CanvasVectorNetwork, patches: Float64Array, vertices = network.vertices.slice()): CanvasVectorNetwork {
	const edges = network.edges.slice();
	for (let i = 0; i < patches.length; i += 4) {
		const slot = patches[i], field = patches[i + 1], x = patches[i + 2], y = patches[i + 3];
		if (!field) vertices[slot] = { ...vertices[slot], x, y };
		else edges[slot] = { ...edges[slot], [field === 1 ? 'outgoing' : 'incoming']: { x, y } };
	}
	return { ...network, vertices, edges };
}
export function moveCanvasNetworkHandle(network: CanvasVectorNetwork, index: number, point: 'incoming' | 'outgoing', target: CanvasPoint, width: number, height: number, independent = false): CanvasVectorNetwork {
	const edge = network.edges[index], vertexIndex = point === 'outgoing' ? edge.start : edge.end, vertex = network.vertices[vertexIndex];
	const mode = independent ? 'none' : vertex.mirroring ?? 'none';
	const mirror = mode === 'none' ? undefined : canvasRuntime().oppositeHandle(network.vertices.length, networkRows.get(network), index,
		point === 'outgoing', Float64Array.of(target.x, target.y, width, height), mode === 'angle-length');
	const edges = network.edges.slice();
	edges[index] = { ...edge, [point]: target };
	if (mirror) edges[mirror[0]] = { ...edges[mirror[0]], [mirror[1] ? 'outgoing' : 'incoming']: { x: mirror[2], y: mirror[3] } };
	return { ...network, vertices: independent ? network.vertices.map((value, i) => i === vertexIndex ? { ...value, mirroring: 'none' } : value) : network.vertices, edges };
}

export function connectCanvasNetwork(network: CanvasVectorNetwork, start: number, end: number | CanvasPoint): CanvasVectorNetwork {
	const input = typeof end === 'number' ? network : { ...network, vertices: [...network.vertices, end] };
	return editNetwork(input, network, (points, edges) => canvasRuntime().connectNetwork(points, edges, start, typeof end === 'number' ? end : network.vertices.length)).network;
}

export function splitCanvasNetworkEdge(network: CanvasVectorNetwork, index: number, t: number): CanvasVectorNetwork {
	return editNetwork(network, network, (points, edges) => canvasRuntime().splitNetwork(points, edges, index, t), 'boundary').network;
}

export function removeCanvasNetworkVertices(network: CanvasVectorNetwork, indices: ReadonlySet<number>): CanvasVectorNetwork {
	return editNetwork(network, network, (points, edges) => canvasRuntime().removeNetwork(points, edges, Uint32Array.from(indices)), 'boundary').network;
}

export function removeCanvasNetworkEdge(network: CanvasVectorNetwork, index: number): CanvasVectorNetwork {
	return editNetwork(network, network, (points, edges) => canvasRuntime().removeNetwork(points, edges, new Uint32Array(), index), 'boundary').network;
}

export function canvasNetworkRegions(network: CanvasVectorNetwork): readonly CanvasVectorRegion[] {
	return regionsCache.get(network).regions;
}

export const networkRows = new WeakCachedFunction((network: CanvasVectorNetwork) => {
	const rows = new Float64Array(network.edges.length * 10);
	for (const [index, { start, end, incoming, outgoing }] of network.edges.entries()) {
		const a = network.vertices[start], b = network.vertices[end];
		rows.set([start, end, a.x, a.y, outgoing.x, outgoing.y, incoming.x, incoming.y, b.x, b.y], index * 10);
	}
	return rows;
});

/** Negative indices identify bridges. Their handles belong to the contour
 * while only the boundary edges contribute to its persistent paint key. */
const regionsCache = new WeakCachedFunction((network: CanvasVectorNetwork) => {
	const engine = new (canvasRuntime().CanvasRegions)(network.vertices.length, networkRows.get(network));
	const faces = engine.takeRows();
	const regions: CanvasVectorRegion[] = [];
	for (let offset = 0; offset < faces.length;) {
		const area = faces[offset++], count = faces[offset++], parent = faces[offset++];
		const interior = { x: faces[offset++], y: faces[offset++] };
		const boundary = faces.subarray(offset, offset + count);
		offset += count;
		const ids: string[] = [];
		const nodes: CanvasPathNode[] = [];
		const half = (index: number) => boundary[index] < 0 ? ~boundary[index] : boundary[index];
		for (let i = 0; i < count; i++) {
			const side = half(i), previous = half((i + count - 1) % count);
			const edge = network.edges[side >> 1], before = network.edges[previous >> 1];
			if (boundary[i] >= 0) ids.push(edge.id);
			nodes.push({ ...network.vertices[side % 2 ? edge.end : edge.start], outgoing: side % 2 ? edge.incoming : edge.outgoing, incoming: previous % 2 ? before.outgoing : before.incoming });
		}
		const key = keyFor(ids);
		regions.push({ key, parent, interior, contour: { nodes, closed: true }, area, filled: !network.unfilledRegions?.includes(key) });
	}
	return { regions, engine };
});

export function canvasNetworkRegionAt(network: CanvasVectorNetwork, point: CanvasPoint): CanvasVectorRegion | undefined {
	const { engine, regions } = regionsCache.get(network);
	const index = engine.pick(point.x, point.y);
	return index === undefined ? undefined : regions[index];
}

export function canvasNetworkFillContours(network: CanvasVectorNetwork): readonly CanvasPathContour[] {
	const { engine, regions } = regionsCache.get(network);
	const rows = engine.fills(Uint8Array.from(regions, region => Number(region.filled)));
	let fill: string | undefined;
	return Array.from(rows, index => {
		if (index >= 0) fill = network.regionFills?.[regions[index].key];
		const contour = index >= 0 ? regions[index].contour : { closed: true, nodes: reverseCanvasNodes(regions[~index].contour.nodes) };
		return fill ? { ...contour, fill } : contour;
	});
}

export function canvasNetworkStrokeContours(network: CanvasVectorNetwork): readonly CanvasPathContour[] {
	const adjacent = canvasNetworkAdjacency(network);
	const runs = canvasRuntime().networkStrokes(network.vertices.length, networkRows.get(network));
	const contours: CanvasPathContour[] = [];
	for (let i = 0; i < runs.length;) {
		const length = runs[i++], closed = length < 0;
		const nodes: CanvasPathNode[] = [];
		const anchor = (index: number) => adjacent[index].length === 1 ? network.vertices[index] : { ...network.vertices[index], endpoint: undefined };
		for (let j = 0; j < Math.abs(length); j++) {
			const side = runs[i++], edge = network.edges[side >> 1];
			const a = anchor(side % 2 ? edge.end : edge.start);
			const b = anchor(side % 2 ? edge.start : edge.end);
			const outgoing = side % 2 ? edge.incoming : edge.outgoing;
			const incoming = side % 2 ? edge.outgoing : edge.incoming;
			if (!j) nodes.push({ ...a, incoming: a, outgoing });
			else nodes[j] = { ...nodes[j], outgoing };
			if (closed && j === -length - 1) nodes[0] = { ...nodes[0], incoming };
			else nodes.push({ ...b, incoming, outgoing: b });
		}
		contours.push({ nodes, closed });
	}
	return contours;
}

type Vertex = CanvasVectorNetwork['vertices'][number];
type Edge = CanvasVectorNetwork['edges'][number];
export interface CanvasVectorIntersection { readonly first: { readonly edge: number; readonly time: number; }; readonly second: { readonly edge: number; readonly time: number; }; }
interface CanvasNetworkEdit { readonly network: CanvasVectorNetwork; readonly vertices: ReadonlyMap<number, number>; }
const keyFor = (ids: Iterable<string>) => [...new Set(ids)].sort().join(',');

/** Boundary identity survives edge replacement. Newly subdivided faces inherit the paint beneath them. */
function retainPaint(before: CanvasVectorNetwork, after: CanvasVectorNetwork, replacements?: ReadonlyMap<string, readonly string[]>): CanvasVectorNetwork {
	if (!before.unfilledRegions?.length && !Object.keys(before.regionFills ?? {}).length) { return after; }
	const remap = (key: string) => replacements ? keyFor(key.split(',').flatMap(id => replacements.get(id) ?? [id])) : key;
	const empty = new Set(before.unfilledRegions?.map(remap)), colors = new Map(Object.entries(before.regionFills ?? {}).map(([key, color]) => [remap(key), color]));
	const unfilledRegions: string[] = [], regionFills: Record<string, string> = {};
	for (const region of canvasNetworkRegions(after)) {
		const previous = canvasNetworkRegionAt(before, region.interior);
		if (empty.has(region.key) || previous?.filled === false) { unfilledRegions.push(region.key); }
		const color = colors.get(region.key) ?? (previous ? before.regionFills?.[previous.key] : undefined);
		if (color) { regionFills[region.key] = color; }
	}
	return { ...after, ...(unfilledRegions.length ? { unfilledRegions } : {}), ...(Object.keys(regionFills).length ? { regionFills } : {}) };
}

function unchangedNetwork(network: CanvasVectorNetwork): CanvasNetworkEdit {
	return { network, vertices: new Map(network.vertices.map((_, i) => [i, i])) };
}

const vertexRows = new WeakCachedFunction((network: CanvasVectorNetwork) => {
	const points = new Float64Array(network.vertices.length * 2);
	for (const [index, { x, y }] of network.vertices.entries()) {
		points[2 * index] = x;
		points[2 * index + 1] = y;
	}
	return points;
});

function editNetwork(network: CanvasVectorNetwork, paint: CanvasVectorNetwork, submit: (points: Float64Array, edges: Float64Array) => Float64Array | undefined, paintMode: 'boundary' | 'faces' | 'preserve' = 'faces'): CanvasNetworkEdit {
	let rows: Float64Array | undefined;
	try {
		rows = submit(vertexRows.get(network), networkRows.get(network));
	} catch (error) {
		if (error instanceof Error && error.message === 'networkComplexity') {
			throw new Error(localize('sessions.design.networkComplexity', 'This edit exceeds the vector point or segment limit. Simplify the path first.'));
		}
		throw error;
	}
	if (!rows) return unchangedNetwork(network);
	const mapping = new Map<number, number>();
	let i = 0;
	for (; i < network.vertices.length; i++) if (rows[i] >= 0) mapping.set(i, rows[i]);
	const vertices: Vertex[] = [], edges: Edge[] = [];
	const vertexCount = rows[i++];
	while (vertices.length < vertexCount) {
		const source = rows[i++], x = rows[i++], y = rows[i++];
		const old = network.vertices[source];
		vertices.push(!old ? { x, y } : old.x === x && old.y === y ? old : { ...old, x, y });
	}
	const edgeCount = rows[i++];
	while (edges.length < edgeCount) {
		const source = rows[i++], start = rows[i++], end = rows[i++];
		edges.push({
			id: source < 0 ? generateUuid() : network.edges[source].id, start, end,
			outgoing: { x: rows[i++], y: rows[i++] }, incoming: { x: rows[i++], y: rows[i++] }
		});
	}
	if (paintMode === 'preserve') return { network: { ...network, vertices, edges }, vertices: mapping };
	const result = { vertices, edges };
	if (!paint.unfilledRegions?.length && !paint.regionFills) return { network: result, vertices: mapping };
	const replacements = new Map<string, string[]>();
	for (const edge of network.edges) {
		const ids: string[] = [];
		for (let count = rows[i++]; count > 0; count--) ids.push(edges[rows[i++]].id);
		replacements.set(edge.id, ids);
	}
	if (paintMode === 'boundary') {
		const keys = (key: string) => {
			const parts = key.split(',').map(id => replacements.get(id));
			return parts.every(part => part?.length) ? [keyFor(parts.flat() as string[])] : [];
		};
		const regionFills = paint.regionFills && Object.fromEntries(Object.entries(paint.regionFills).flatMap(([key, color]) => keys(key).map(id => [id, color])));
		return { network: { ...result, ...(regionFills && { regionFills }), ...(paint.unfilledRegions && { unfilledRegions: paint.unfilledRegions.flatMap(keys) }) }, vertices: mapping };
	}
	return { network: retainPaint(paint, result, replacements), vertices: mapping };
}

export function cutCanvasNetwork(network: CanvasVectorNetwork, index: number): CanvasVectorNetwork {
	return editNetwork(network, network, (points, edges) => canvasRuntime().cutNetwork(points, edges, index), 'preserve').network;
}

export function mergeCanvasNetworkVertices(network: CanvasVectorNetwork, indices: ReadonlySet<number>, target?: number): CanvasNetworkEdit {
	if (indices.size < 2) return unchangedNetwork(network);
	return editNetwork(network, network, (points, edges) => canvasRuntime().mergeNetwork(points, edges, Uint32Array.from(indices), target));
}

export function intersectCanvasNetwork(network: CanvasVectorNetwork, intersections: readonly CanvasVectorIntersection[], paintSource = network): CanvasNetworkEdit {
	if (!intersections.length) return unchangedNetwork(network);
	const hits = new Float64Array(intersections.length * 4);
	for (const [index, { first, second }] of intersections.entries()) hits.set([first.edge, first.time, second.edge, second.time], 4 * index);
	return editNetwork(network, paintSource, (points, edges) => canvasRuntime().intersectNetwork(points, edges, hits));
}

/** Apply the returned merges in order. Both edge IDs refer to the input
 * network, including when a retained edge is merged again on a later pass. */
export function simplifyCanvasNetwork(network: CanvasVectorNetwork, width: number, height: number, tolerance: number, heal?: ReadonlySet<number>): CanvasNetworkEdit {
	if (!heal && tolerance <= 0) return unchangedNetwork(network);
	return editNetwork(network, network, (points, edges) => canvasRuntime().simplifyNetwork(points, edges, width, height, tolerance, heal && Uint32Array.from(heal)));
}
