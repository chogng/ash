import { isNonNegativeSafeInteger } from '../../../../../base/common/numbers.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { cubicBezierPoint } from '../canvasBezier.js';
import { type CubicBezier as Cubic, flattenCubicBezier, projectToSegment, type CanvasPoint, splitCubicBezier, polygonWinding } from '../canvasGeometry.js';
import { localize } from '../../../../../nls.js';
import { isCanvasColor } from './canvasPaint.js';
import { isRecord } from '../../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import type { CanvasPathNode } from './canvasDocument.js';
import { isCanvasPoint, isCanvasVertex, reverseCanvasNodes, type CanvasVertex } from './canvasShapes.js';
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
	const source = [{ nodes: path.nodes, closed: path.closed }, ...(path.subpaths ?? [])]
		.filter(contour => contour.closed)
		.map(contour => ({ polygon: sampleContour(contour), fill: contour.fill }));
	const unfilledRegions: string[] = [];
	const regionFills: Record<string, string> = {};
	for (const region of canvasNetworkRegions(network)) {
		const point = interiorPoint(region.contour);
		let winding = 0;
		let fill: string | undefined;
		for (const contour of source) {
			const delta = polygonWinding(contour.polygon, point);
			winding += delta;
			if (delta % 2 !== 0) fill = contour.fill;
		}
		if (path.fillRule === 'evenodd' ? winding % 2 === 0 : winding === 0) unfilledRegions.push(region.key);
		else if (fill && fill !== path.fill) regionFills[region.key] = fill;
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
	const move = (point: CanvasPoint) => ({ ...point, x: point.x + dx, y: point.y + dy });
	return { ...network, vertices: network.vertices.map((point, i) => indices.has(i) ? move(point) : point), edges: network.edges.map(edge => ({ ...edge, outgoing: indices.has(edge.start) ? move(edge.outgoing) : edge.outgoing, incoming: indices.has(edge.end) ? move(edge.incoming) : edge.incoming })) };
}
export function moveCanvasNetworkHandle(network: CanvasVectorNetwork, index: number, point: 'incoming' | 'outgoing', target: CanvasPoint, width: number, height: number, independent = false): CanvasVectorNetwork {
	const edge = network.edges[index], vertexIndex = point === 'outgoing' ? edge.start : edge.end, vertex = network.vertices[vertexIndex];
	const incident = canvasNetworkAdjacency(network)[vertexIndex];
	const mode = independent ? 'none' : vertex.mirroring ?? 'none';
	const oppositeIndex = incident.length === 2 ? incident.find(i => i !== index) : undefined;
	const other = oppositeIndex !== undefined ? network.edges[oppositeIndex] : undefined;
	const opposite = other?.start === vertexIndex ? 'outgoing' : 'incoming';
	const dx = (target.x - vertex.x) * width, dy = (target.y - vertex.y) * height, length = Math.hypot(dx, dy);
	const ratio = mode === 'angle-length' ? 1 : other && length ? Math.hypot((other[opposite].x - vertex.x) * width, (other[opposite].y - vertex.y) * height) / length : 0;
	return { ...network, vertices: independent ? network.vertices.map((value, i) => i === vertexIndex ? { ...value, mirroring: 'none' } : value) : network.vertices, edges: network.edges.map((value, i) => i === index ? { ...value, [point]: target } : mode !== 'none' && oppositeIndex === i ? { ...value, [opposite]: { x: vertex.x - dx * ratio / width, y: vertex.y - dy * ratio / height } } : value) };
}
export function connectCanvasNetwork(network: CanvasVectorNetwork, start: number, end: number | CanvasPoint): CanvasVectorNetwork {
	const vertices = typeof end === 'number' ? network.vertices : [...network.vertices, end];
	const target = typeof end === 'number' ? end : vertices.length - 1;
	if (start === target) { return network; }
	const incident = canvasNetworkAdjacency(network)[start];
	const edge = incident.length === 1 ? network.edges[incident[0]] : undefined;
	const handle = edge ? edge.start === start ? edge.outgoing : edge.incoming : vertices[start];
	const outgoing = { x: 2 * vertices[start].x - handle.x, y: 2 * vertices[start].y - handle.y };
	const next = { vertices, edges: [...network.edges, { id: generateUuid(), start, end: target, outgoing, incoming: { x: vertices[target].x, y: vertices[target].y } }] };
	return retainPaint(network, next);
}
function splitEdge(vertices: CanvasVectorNetwork['vertices'], edge: Edge, middle: number, t: number) {
	const [left, right] = splitCubicBezier(vertices[edge.start], edge.outgoing, edge.incoming, vertices[edge.end], t);
	return {
		point: left[3],
		first: { ...edge, end: middle, outgoing: left[1], incoming: left[2] },
		second: { id: generateUuid(), start: middle, end: edge.end, outgoing: right[1], incoming: right[2] },
	};
}

export function splitCanvasNetworkEdge(network: CanvasVectorNetwork, index: number, t: number): CanvasVectorNetwork {
	const { point, first, second } = splitEdge(network.vertices, network.edges[index], network.vertices.length, t);
	const edges = [...network.edges, second];
	edges[index] = first;
	const splitKey = (key: string) => {
		const ids = key.split(',');
		return ids.includes(first.id) ? keyFor([...ids, second.id]) : key;
	};
	return {
		vertices: [...network.vertices, point], edges,
		...(network.unfilledRegions && { unfilledRegions: network.unfilledRegions.map(splitKey) }),
		...(network.regionFills && { regionFills: Object.fromEntries(Object.entries(network.regionFills).map(([key, fill]) => [splitKey(key), fill])) }),
	};
}

export function removeCanvasNetworkVertices(network: CanvasVectorNetwork, indices: ReadonlySet<number>): CanvasVectorNetwork {
	const remap = new Map<number, number>();
	const vertices = network.vertices.filter((_, i) => { if (indices.has(i)) { return false; } remap.set(i, remap.size); return true; });
	const edges = network.edges.filter(edge => remap.has(edge.start) && remap.has(edge.end)).map(edge => ({ ...edge, start: remap.get(edge.start)!, end: remap.get(edge.end)! }));
	return keepNetworkEdges({ ...network, vertices }, edges);
}

export function removeCanvasNetworkEdge(network: CanvasVectorNetwork, index: number): CanvasVectorNetwork {
	if (!network.edges[index] || network.edges.length === 1) return network;
	return keepNetworkEdges(network, network.edges.filter((_, i) => i !== index));
}

function keepNetworkEdges(network: CanvasVectorNetwork, edges: readonly Edge[]): CanvasVectorNetwork {
	const ids = new Set(edges.map(edge => edge.id));
	const keep = (key: string) => key.split(',').every(id => ids.has(id));
	return {
		vertices: network.vertices, edges,
		...(network.unfilledRegions && { unfilledRegions: network.unfilledRegions.filter(keep) }),
		...(network.regionFills && { regionFills: Object.fromEntries(Object.entries(network.regionFills).filter(([key]) => keep(key))) }),
	};
}

export function canvasNetworkRegions(network: CanvasVectorNetwork): readonly CanvasVectorRegion[] {
	return regionsCache.get(network);
}

/** Walk directed half-edges in angular order. Bridges appear twice and never create a filled face. */
const regionsCache = new WeakCachedFunction((network: CanvasVectorNetwork) => {
	const outgoing: number[][] = network.vertices.map(() => []);
	const start = (half: number) => { const edge = network.edges[half >> 1]; return half % 2 ? edge.end : edge.start; };
	const end = (half: number) => { const edge = network.edges[half >> 1]; return half % 2 ? edge.start : edge.end; };
	const angle = (half: number) => {
		const edge = network.edges[half >> 1], a = network.vertices[start(half)], b = network.vertices[end(half)];
		const handle = half % 2 ? edge.incoming : edge.outgoing;
		return Math.atan2((handle.y === a.y && handle.x === a.x ? b.y : handle.y) - a.y, (handle.y === a.y && handle.x === a.x ? b.x : handle.x) - a.x);
	};
	for (let half = 0; half < network.edges.length * 2; half++) { outgoing[start(half)].push(half); }
	for (const list of outgoing) { list.sort((a, b) => angle(a) - angle(b)); }
	const visited = new Set<number>(), regions: CanvasVectorRegion[] = [];
	for (let first = 0; first < network.edges.length * 2; first++) {
		if (visited.has(first)) { continue; }
		const boundary: number[] = []; let half = first;
		while (!visited.has(half)) {
			visited.add(half); boundary.push(half);
			const list = outgoing[end(half)], reverse = list.indexOf(half ^ 1);
			half = list[(reverse + list.length - 1) % list.length];
		}
		if (half !== first) { continue; }
		const nodes: CanvasPathNode[] = boundary.map((half, i) => {
			const edge = network.edges[half >> 1], previous = boundary[(i + boundary.length - 1) % boundary.length], before = network.edges[previous >> 1];
			return { ...network.vertices[start(half)], outgoing: half % 2 ? edge.incoming : edge.outgoing, incoming: previous % 2 ? before.outgoing : before.incoming };
		});
		// Cubic sampling is used only to determine orientation; the actual boundary retains exact handles.
		const contour = { nodes, closed: true };
		const polygon = polygons.get(contour);
		const area = polygon.reduce((sum, a, i) => { const b = polygon[(i + 1) % polygon.length]; return sum + a.x * b.y - b.x * a.y; }, 0);
		if (area <= 1e-12) { continue; }
		const sides = new Set(boundary);
		const key = keyFor(boundary.filter(half => !sides.has(half ^ 1)).map(half => network.edges[half >> 1].id));
		regions.push({ key, contour, area, filled: !network.unfilledRegions?.includes(key) });
	}
	return regions;
});

const samplesPerEdge = 24;

function sampleContour(contour: CanvasPathContour): CanvasPoint[] {
	return contour.nodes.flatMap((a, i) => {
		const b = contour.nodes[(i + 1) % contour.nodes.length];
		return Array.from({ length: samplesPerEdge }, (_, step) => cubicBezierPoint(a, a.outgoing, b.incoming, b, step / samplesPerEdge));
	});
}

/** Sample just inside the first edge of a positively oriented face. */
function interiorPoint(contour: CanvasPathContour): CanvasPoint {
	const [a, next] = contour.nodes;
	const b = cubicBezierPoint(a, a.outgoing, next.incoming, next, 1 / samplesPerEdge);
	const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy) || 1;
	return { x: (a.x + b.x) / 2 - dy / length * 1e-7, y: (a.y + b.y) / 2 + dx / length * 1e-7 };
}

const polygons = new WeakCachedFunction(sampleContour);

function contourContains(contour: CanvasPathContour, point: CanvasPoint): boolean {
	return polygonWinding(polygons.get(contour), point) % 2 !== 0;
}

export function canvasNetworkRegionAt(network: CanvasVectorNetwork, point: CanvasPoint): CanvasVectorRegion | undefined {
	let best: CanvasVectorRegion | undefined;
	for (const region of canvasNetworkRegions(network)) {
		if ((!best || region.area < best.area) && contourContains(region.contour, point)) best = region;
	}
	return best;
}
/** Nested disconnected loops bound holes. Adjacent faces have equal shared boundaries, never holes. */
export function canvasNetworkFillContours(network: CanvasVectorNetwork): readonly CanvasPathContour[] {
	const regions = canvasNetworkRegions(network);
	const parent = regions.map(region => regions.filter(other => other.area > region.area && !region.key.split(',').some(id => other.key.split(',').includes(id)) && contourContains(other.contour, region.contour.nodes[0])).sort((a, b) => a.area - b.area)[0]);
	return regions.flatMap(region => region.filled ? [{ ...region.contour, ...(network.regionFills?.[region.key] ? { fill: network.regionFills[region.key] } : {}) }, ...regions.filter((_, i) => parent[i] === region).map(hole => ({ closed: true, ...(network.regionFills?.[region.key] ? { fill: network.regionFills[region.key] } : {}), nodes: reverseCanvasNodes(hole.contour.nodes) }))] : []);
}
/** Degree-two vertices remain continuous strokes, preserving joins and dash phase along each branch. */
export function canvasNetworkStrokeContours(network: CanvasVectorNetwork): readonly CanvasPathContour[] {
	const adjacent = canvasNetworkAdjacency(network);
	const seen = new Set<number>(), contours: CanvasPathContour[] = [];
	const walk = (first: number, start: number) => {
		const nodes: CanvasPathNode[] = []; let index = first, vertex = start;
		while (!seen.has(index)) {
			seen.add(index); const edge = network.edges[index], forward = edge.start === vertex;
			const anchor = network.vertices[vertex], outgoing = forward ? edge.outgoing : edge.incoming;
			if (!nodes.length) { nodes.push({ ...anchor, ...(adjacent[vertex].length === 1 ? {} : { endpoint: undefined }), incoming: anchor, outgoing }); } else { nodes[nodes.length - 1] = { ...nodes.at(-1)!, outgoing }; }
			vertex = forward ? edge.end : edge.start;
			const end = network.vertices[vertex], incoming = forward ? edge.incoming : edge.outgoing;
			if (vertex === start) { nodes[0] = { ...nodes[0], incoming }; contours.push({ nodes, closed: true }); return; }
			nodes.push({ ...end, ...(adjacent[vertex].length === 1 ? {} : { endpoint: undefined }), incoming, outgoing: end });
			if (adjacent[vertex].length !== 2) { break; }
			index = adjacent[vertex].find(next => next !== index)!;
		}
		contours.push({ nodes, closed: false });
	};
	for (const [vertex, edges] of adjacent.entries()) { if (edges.length !== 2) { for (const edge of edges) { if (!seen.has(edge)) { walk(edge, vertex); } } } }
	for (const [i, edge] of network.edges.entries()) { if (!seen.has(i)) { walk(i, edge.start); } }
	return contours;
}

type Vertex = CanvasVectorNetwork['vertices'][number];
type Edge = CanvasVectorNetwork['edges'][number];
export interface CanvasVectorIntersection { readonly first: { readonly edge: number; readonly time: number; }; readonly second: { readonly edge: number; readonly time: number; }; }
interface CanvasNetworkEdit { readonly network: CanvasVectorNetwork; readonly vertices: ReadonlyMap<number, number>; }
const distance = (a: CanvasPoint, b: CanvasPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const keyFor = (ids: Iterable<string>) => [...new Set(ids)].sort().join(',');
function equivalentEdges(a: Edge, b: Edge, vertices: CanvasVectorNetwork['vertices']): boolean {
	const forward = a.start === b.start && a.end === b.end, reverse = a.start === b.end && a.end === b.start;
	if (!forward && !reverse) { return false; }
	if (distance(a.outgoing, forward ? b.outgoing : b.incoming) < 1e-9 && distance(a.incoming, forward ? b.incoming : b.outgoing) < 1e-9) { return true; }
	// Collinear cubics may describe the same line with different parameter speeds after subdivision.
	return [a.outgoing, a.incoming, b.outgoing, b.incoming].every(point => projectToSegment(point, vertices[a.start], vertices[a.end]).distance < 1e-10);
}

/** Boundary identity survives edge replacement. Newly subdivided faces inherit the paint beneath them. */
function retainPaint(before: CanvasVectorNetwork, after: CanvasVectorNetwork, replacements?: ReadonlyMap<string, readonly string[]>): CanvasVectorNetwork {
	if (!before.unfilledRegions?.length && !Object.keys(before.regionFills ?? {}).length) { return after; }
	const remap = (key: string) => replacements ? keyFor(key.split(',').flatMap(id => replacements.get(id) ?? [id])) : key;
	const empty = new Set(before.unfilledRegions?.map(remap)), colors = new Map(Object.entries(before.regionFills ?? {}).map(([key, color]) => [remap(key), color]));
	const unfilledRegions: string[] = [], regionFills: Record<string, string> = {};
	for (const region of canvasNetworkRegions(after)) {
		const previous = canvasNetworkRegionAt(before, interiorPoint(region.contour));
		if (empty.has(region.key) || previous?.filled === false) { unfilledRegions.push(region.key); }
		const color = colors.get(region.key) ?? (previous ? before.regionFills?.[previous.key] : undefined);
		if (color) { regionFills[region.key] = color; }
	}
	return { ...after, ...(unfilledRegions.length ? { unfilledRegions } : {}), ...(Object.keys(regionFills).length ? { regionFills } : {}) };
}

function unchangedNetwork(network: CanvasVectorNetwork): CanvasNetworkEdit {
	return { network, vertices: new Map(network.vertices.map((_, i) => [i, i])) };
}

function checkNetworkSize(vertices: number, edges: number): void {
	if (vertices > 10000 || edges > 10000) {
		throw new Error(localize('sessions.design.networkComplexity', 'This edit exceeds the vector point or segment limit. Simplify the path first.'));
	}
}

/** Joining anchors and inserting crossings both remap edges. Only edges with the same endpoints can overlap. */
function rebuildNetwork(
	network: CanvasVectorNetwork, vertices: Vertex[], mapping: ReadonlyMap<number, number>,
	segments: (edge: Edge, index: number) => readonly Edge[], paint = network,
): CanvasVectorNetwork {
	const edges: Edge[] = [];
	const pairs = new Map<string, Edge[]>();
	const replacements = new Map<string, string[]>();
	const add = (edge: Edge): string => {
		const { start, end } = edge;
		const pair = Math.min(start, end) + ':' + Math.max(start, end);
		const candidates = pairs.get(pair);
		const same = candidates?.find(other => equivalentEdges(edge, other, vertices));
		if (same) return same.id;
		if (candidates) candidates.push(edge);
		else pairs.set(pair, [edge]);
		edges.push(edge);
		return edge.id;
	};
	for (const [index, original] of network.edges.entries()) {
		const ids: string[] = [];
		for (const segment of segments(original, index)) {
			const start = mapping.get(segment.start)!, end = mapping.get(segment.end)!;
			const edge = { ...segment, start, end };
			if (start !== end) ids.push(add(edge));
			else if (distance(vertices[start], edge.outgoing) + distance(vertices[end], edge.incoming) >= 1e-10) {
				// Keep a curved loop editable by giving it a second anchor.
				const { point, first, second } = splitEdge(vertices, edge, vertices.length, .5);
				vertices.push(point);
				ids.push(add(first), add(second));
			}
		}
		replacements.set(original.id, ids);
	}
	checkNetworkSize(vertices.length, edges.length);
	return retainPaint(paint, { vertices, edges }, replacements);
}

/** Coalesce anchors, carrying their incident handles. Curved loops retain a second anchor; only zero-length edges disappear. */
export function mergeCanvasNetworkVertices(network: CanvasVectorNetwork, indices: ReadonlySet<number>, target?: number): CanvasNetworkEdit {
	const selected = [...indices].filter(index => !!network.vertices[index]);
	if (selected.length < 2) { return unchangedNetwork(network); }
	const anchor = target === undefined ? selected.reduce((sum, i) => ({ x: sum.x + network.vertices[i].x / selected.length, y: sum.y + network.vertices[i].y / selected.length }), { x: 0, y: 0 }) : network.vertices[target];
	const keep = Math.min(...selected), mapping = new Map<number, number>(), vertices: Vertex[] = [];
	for (let i = 0; i < network.vertices.length; i++) { if (!indices.has(i) || i === keep) { mapping.set(i, vertices.length); vertices.push(i === keep ? anchor : network.vertices[i]); } }
	for (const i of selected) { mapping.set(i, mapping.get(keep)!); }
	const translate = (point: CanvasPoint, old: number) => {
		const previous = network.vertices[old], current = vertices[mapping.get(old)!];
		return previous === current ? point : { x: point.x + current.x - previous.x, y: point.y + current.y - previous.y };
	};
	const result = rebuildNetwork(network, vertices, mapping, edge => [{
		...edge, outgoing: translate(edge.outgoing, edge.start), incoming: translate(edge.incoming, edge.end),
	}]);
	return { network: result, vertices: mapping };
}

/** Split exact cubics at every hit before identifying shared anchors, so crossing order cannot change the geometry. */
export function intersectCanvasNetwork(network: CanvasVectorNetwork, intersections: readonly CanvasVectorIntersection[], paintSource = network): CanvasNetworkEdit {
	if (!intersections.length) { return unchangedNetwork(network); }
	const vertices = [...network.vertices], parents = vertices.map((_, i) => i), cuts = new Map<number, { time: number; vertex: number; }[]>();
	const root = (index: number): number => { while (parents[index] !== index) { parents[index] = parents[parents[index]]; index = parents[index]; } return index; };
	const locate = ({ edge: index, time }: CanvasVectorIntersection['first']) => {
		const edge = network.edges[index];
		if (time <= 1e-8) { return edge.start; } if (time >= 1 - 1e-8) { return edge.end; }
		const entries = cuts.get(index) ?? [], same = entries.find(cut => Math.abs(cut.time - time) < 1e-8); if (same) { return same.vertex; }
		const vertex = vertices.length; vertices.push(cubicBezierPoint(network.vertices[edge.start], edge.outgoing, edge.incoming, network.vertices[edge.end], time)); parents.push(vertex);
		entries.push({ time, vertex }); cuts.set(index, entries); return vertex;
	};
	for (const hit of intersections) { const a = root(locate(hit.first)), b = root(locate(hit.second)); parents[Math.max(a, b)] = Math.min(a, b); }
	checkNetworkSize(vertices.length, network.edges.length + vertices.length - network.vertices.length);
	const mapping = new Map<number, number>(), compact: Vertex[] = [];
	for (let i = 0; i < vertices.length; i++) { const representative = root(i); if (!mapping.has(representative)) { mapping.set(representative, compact.length); compact.push(vertices[representative]); } mapping.set(i, mapping.get(representative)!); }
	const result = rebuildNetwork(network, compact, mapping, (edge, index) => {
		const points = cuts.get(index);
		if (!points) return [edge];
		const segments: Edge[] = [];
		let previous = 0;
		for (const cut of points.sort((a, b) => a.time - b.time)) {
			const { first, second } = splitEdge(vertices, edge, cut.vertex, (cut.time - previous) / (1 - previous));
			segments.push(first);
			edge = second;
			previous = cut.time;
		}
		return [...segments, edge];
	}, paintSource);
	return { network: result, vertices: new Map(network.vertices.map((_, i) => [i, mapping.get(i)!])) };
}

function fitCurve(points: readonly CanvasPoint[], incoming: CanvasPoint, outgoing: CanvasPoint): Cubic {
	const a = points[0], b = points.at(-1)!;
	const unit = (dx: number, dy: number) => { const length = Math.hypot(dx, dy) || 1; return { x: dx / length, y: dy / length }; };
	const startHandle = distance(incoming, a) > 1e-10 ? incoming : points[1], endHandle = distance(outgoing, b) > 1e-10 ? outgoing : points.at(-2)!;
	const start = unit(startHandle.x - a.x, startHandle.y - a.y), end = unit(endHandle.x - b.x, endHandle.y - b.y);
	const lengths = [0]; for (let i = 1; i < points.length; i++) { lengths.push(lengths[i - 1] + distance(points[i - 1], points[i])); }
	const total = lengths.at(-1)! || 1; let aa = 0, ab = 0, bb = 0, ax = 0, bx = 0;
	for (let i = 0; i < points.length; i++) {
		const t = lengths[i] / total, u = 1 - t, left = 3 * u * u * t, right = 3 * u * t * t;
		const x = points[i].x - a.x * (u ** 3 + left) - b.x * (right + t ** 3), y = points[i].y - a.y * (u ** 3 + left) - b.y * (right + t ** 3);
		aa += left * left; ab += left * right * (start.x * end.x + start.y * end.y); bb += right * right; ax += left * (start.x * x + start.y * y); bx += right * (end.x * x + end.y * y);
	}
	const det = aa * bb - ab * ab, fallback = distance(a, b) / 3;
	const alpha = det > 1e-12 ? (ax * bb - bx * ab) / det : fallback, beta = det > 1e-12 ? (bx * aa - ax * ab) / det : fallback;
	return [a, { x: a.x + start.x * Math.max(0, Math.min(total, alpha)), y: a.y + start.y * Math.max(0, Math.min(total, alpha)) }, { x: b.x + end.x * Math.max(0, Math.min(total, beta)), y: b.y + end.y * Math.max(0, Math.min(total, beta)) }, b];
}
function reuniteCurve(left: Cubic, right: Cubic): Cubic | undefined {
	const before = distance(left[2], left[3]), after = distance(right[0], right[1]), t = before / (before + after);
	if (!(t > 1e-8 && t < 1 - 1e-8)) { return undefined; }
	const control = (a: CanvasPoint, b: CanvasPoint, scale: number) => ({ x: a.x + (b.x - a.x) / scale, y: a.y + (b.y - a.y) / scale });
	const curve: Cubic = [left[0], control(left[0], left[1], t), control(right[3], right[2], 1 - t), right[3]];
	// Recover an exact subdivision before trying an approximation; this also retains endpoint tangents.
	for (let i = 0; i <= 8; i++) {
		const u = i / 8;
		if (distance(cubicBezierPoint(...curve, u * t), cubicBezierPoint(...left, u)) > 1e-7 || distance(cubicBezierPoint(...curve, t + u * (1 - t)), cubicBezierPoint(...right, u)) > 1e-7) { return undefined; }
	}
	return curve;
}

/** Simplify only degree-two anchors. Original samples, not the previous approximation, bound cumulative error in design pixels. */
export function simplifyCanvasNetwork(network: CanvasVectorNetwork, width: number, height: number, tolerance: number, heal?: ReadonlySet<number>): CanvasNetworkEdit {
	if (!heal && tolerance <= 0) { return unchangedNetwork(network); }
	const pixels = (p: CanvasPoint) => ({ x: p.x * width, y: p.y * height }), normalized = (p: CanvasPoint) => ({ x: p.x / width, y: p.y / height });
	const edges = new Map(network.edges.map(edge => [edge.id, edge])), incident = network.vertices.map(() => new Set<string>()), samples = new Map<string, CanvasPoint[]>(), replacements = new Map(network.edges.map(edge => [edge.id, [edge.id]]));
	const precision = Math.max(.001, Math.min(.05, tolerance / 8));
	for (const edge of edges.values()) { incident[edge.start].add(edge.id); incident[edge.end].add(edge.id); samples.set(edge.id, flattenCubicBezier([network.vertices[edge.start], edge.outgoing, edge.incoming, network.vertices[edge.end]].map(pixels) as unknown as Cubic, precision)); }
	const removed = new Set<number>();
	for (let pass = 0; pass < 3; pass++) {
		let changed = false;
		for (let vertex = 0; vertex < network.vertices.length; vertex++) {
			if (incident[vertex].size !== 2 || heal && !heal.has(vertex)) { continue; }
			const [first, second] = [...incident[vertex]].map(id => edges.get(id)!);
			const a = first.start === vertex ? first.end : first.start, b = second.start === vertex ? second.end : second.start;
			if (a === b) { continue; } // Keep a real loop, never collapse it to an unsupported self-edge.
			const left = first.end === vertex ? samples.get(first.id)! : samples.get(first.id)!.slice().reverse(), right = second.start === vertex ? samples.get(second.id)! : samples.get(second.id)!.slice().reverse();
			const points = [...left, ...right.slice(1)]; if (points.length > 4096) { continue; }
			// Subdivide straight samples too, otherwise two-segment corners have no interior error probes.
			const dense = points.flatMap((point, i) => i ? [{ x: (point.x + points[i - 1].x) / 2, y: (point.y + points[i - 1].y) / 2 }, point] : [point]);
			const startHandle = pixels(first.end === vertex ? first.outgoing : first.incoming), endHandle = pixels(second.start === vertex ? second.incoming : second.outgoing);
			const curve = reuniteCurve([pixels(network.vertices[a]), startHandle, pixels(first.end === vertex ? first.incoming : first.outgoing), pixels(network.vertices[vertex])], [pixels(network.vertices[vertex]), pixels(second.start === vertex ? second.outgoing : second.incoming), endHandle, pixels(network.vertices[b])]) ?? fitCurve(dense, startHandle, endHandle);
			if (!heal) {
				const approximation = flattenCubicBezier(curve, precision);
				const within = (from: readonly CanvasPoint[], to: readonly CanvasPoint[]) => from.every(point => to.slice(1).some((end, i) => projectToSegment(point, to[i], end).distance <= Math.max(0, tolerance - precision * 2)));
				if (!within(dense, approximation) || !within(approximation, dense)) { continue; }
			}
			const edge: Edge = { id: first.id, start: a, end: b, outgoing: normalized(curve[1]), incoming: normalized(curve[2]) };
			edges.set(first.id, edge); edges.delete(second.id); samples.set(first.id, points); samples.delete(second.id);
			incident[a].delete(first.id); incident[a].delete(second.id); incident[a].add(edge.id); incident[b].delete(first.id); incident[b].delete(second.id); incident[b].add(edge.id); incident[vertex].clear(); removed.add(vertex); changed = true;
			for (const [id, values] of replacements) { replacements.set(id, values.map(value => value === second.id ? first.id : value)); }
		}
		if (!changed) { break; }
	}
	if (!removed.size) { return unchangedNetwork(network); }
	const mapping = new Map<number, number>(), vertices = network.vertices.filter((_, i) => { if (removed.has(i)) { return false; } mapping.set(i, mapping.size); return true; });
	const result = { vertices, edges: [...edges.values()].map(edge => ({ ...edge, start: mapping.get(edge.start)!, end: mapping.get(edge.end)! })) };
	return { network: retainPaint(network, result, replacements), vertices: mapping };
}
