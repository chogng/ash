import { splitCubicBezier, cubicBezierPoint, polygonWinding, type CanvasPoint } from '../canvasGeometry.js';
import { isCanvasColor } from './canvasPaint.js';
import { isRecord } from '../../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { CanvasPathNode } from './canvasDocument.js';
import { canvasEndpointStyles, type CanvasEndpoint } from './canvasShapes.js';
import type { CanvasPath, CanvasPathContour } from './canvasVector.js';

/** Edges own their handles. A junction is one vertex, regardless of its degree. */
export interface CanvasVectorNetwork {
	readonly vertices: readonly (CanvasPoint & { readonly mirroring?: CanvasPathNode['mirroring']; readonly cornerRadius?: number; readonly endpoint?: CanvasEndpoint; })[];
	readonly edges: readonly { readonly id: string; readonly start: number; readonly end: number; readonly outgoing: CanvasPoint; readonly incoming: CanvasPoint; }[];
	/** Canonical boundary keys identify regions whose fill was removed with the paint tool. */
	readonly unfilledRegions?: readonly string[];
	readonly regionFills?: Readonly<Record<string, string>>;
}
export interface CanvasVectorRegion {
	readonly key: string;
	readonly contour: CanvasPathContour;
	readonly filled: boolean;
	readonly area: number;
}

export function parseCanvasVectorNetwork(value: unknown): CanvasVectorNetwork {
	const fail = (): never => { throw new TypeError(localize('sessions.design.invalidNetwork', 'Invalid vector network')); };
	const point = (value: unknown): CanvasPoint => {
		if (!isRecord(value) || Object.keys(value).some(key => !['x', 'y'].includes(key)) || typeof value.x !== 'number' || !Number.isFinite(value.x) || typeof value.y !== 'number' || !Number.isFinite(value.y)) { return fail(); }
		return { x: value.x, y: value.y };
	};
	if (!isRecord(value) || Object.keys(value).some(key => !['vertices', 'edges', 'unfilledRegions', 'regionFills'].includes(key)) || !Array.isArray(value.vertices) || value.vertices.length < 2 || value.vertices.length > 10000 || !Array.isArray(value.edges) || !value.edges.length || value.edges.length > 10000) { return fail(); }
	const vertices = value.vertices.map(vertex => {
		if (!isRecord(vertex) || vertex.endpoint !== undefined && !canvasEndpointStyles.includes(vertex.endpoint as CanvasEndpoint) || vertex.cornerRadius !== undefined && (typeof vertex.cornerRadius !== 'number' || !Number.isFinite(vertex.cornerRadius) || vertex.cornerRadius < 0) || Object.keys(vertex).some(key => !['x', 'y', 'mirroring', 'cornerRadius', 'endpoint'].includes(key)) || vertex.mirroring !== undefined && !['none', 'angle', 'angle-length'].includes(String(vertex.mirroring))) { return fail(); }
		return { ...point({ x: vertex.x, y: vertex.y }), ...(vertex.mirroring ? { mirroring: vertex.mirroring as CanvasPathNode['mirroring'] } : {}), ...(vertex.cornerRadius !== undefined ? { cornerRadius: vertex.cornerRadius as number } : {}), ...(vertex.endpoint !== undefined ? { endpoint: vertex.endpoint as CanvasEndpoint } : {}) };
	}), ids = new Set<string>();
	const edges = value.edges.map(edge => {
		if (!isRecord(edge) || Object.keys(edge).some(key => !['id', 'start', 'end', 'outgoing', 'incoming'].includes(key)) || typeof edge.id !== 'string' || !isUUID(edge.id) || ids.has(edge.id) || !Number.isInteger(edge.start) || !Number.isInteger(edge.end) || Number(edge.start) < 0 || Number(edge.end) < 0 || Number(edge.start) >= vertices.length || Number(edge.end) >= vertices.length || edge.start === edge.end) { return fail(); }
		ids.add(edge.id);
		return { id: edge.id, start: Number(edge.start), end: Number(edge.end), outgoing: point(edge.outgoing), incoming: point(edge.incoming) };
	});
	if (value.unfilledRegions !== undefined && (!Array.isArray(value.unfilledRegions) || value.unfilledRegions.length > 10000 || value.unfilledRegions.some(key => typeof key !== 'string' || key.length > 380000 || key.split(',').some(id => !ids.has(id))))) { return fail(); }
	const regionFills = value.regionFills;
	if (regionFills !== undefined && (!isRecord(regionFills) || Object.entries(regionFills).some(([key, fill]) => key.split(',').some(id => !ids.has(id)) || !isCanvasColor(fill)))) { return fail(); }
	if ([...(value.unfilledRegions as string[] ?? []), ...Object.keys(regionFills ?? {})].reduce((sum, key) => sum + key.length, 0) > edges.length * 150) { return fail(); }
	return { vertices, edges, ...(value.unfilledRegions ? { unfilledRegions: value.unfilledRegions as string[] } : {}), ...(regionFills ? { regionFills: regionFills as Record<string, string> } : {}) };
}
export function freezeCanvasVectorNetwork(network: CanvasVectorNetwork): CanvasVectorNetwork {
	return Object.freeze({ vertices: Object.freeze(network.vertices.map(point => Object.freeze({ ...point }))), edges: Object.freeze(network.edges.map(edge => Object.freeze({ ...edge, incoming: Object.freeze({ ...edge.incoming }), outgoing: Object.freeze({ ...edge.outgoing }) }))), ...(network.unfilledRegions ? { unfilledRegions: Object.freeze([...network.unfilledRegions]) } : {}), ...(network.regionFills ? { regionFills: Object.freeze({ ...network.regionFills }) } : {}) });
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
	const others = network.edges.map((edge, i) => ({ edge, i })).filter(item => item.i !== index && (item.edge.start === vertexIndex || item.edge.end === vertexIndex));
	const mode = independent ? 'none' : vertex.mirroring ?? 'none';
	const other = others.length === 1 ? others[0] : undefined;
	const opposite = other?.edge.start === vertexIndex ? 'outgoing' : 'incoming';
	const dx = (target.x - vertex.x) * width, dy = (target.y - vertex.y) * height, length = Math.hypot(dx, dy);
	const ratio = mode === 'angle-length' ? 1 : other && length ? Math.hypot((other.edge[opposite].x - vertex.x) * width, (other.edge[opposite].y - vertex.y) * height) / length : 0;
	return { ...network, vertices: independent ? network.vertices.map((value, i) => i === vertexIndex ? { ...value, mirroring: 'none' } : value) : network.vertices, edges: network.edges.map((value, i) => i === index ? { ...value, [point]: target } : mode !== 'none' && other?.i === i ? { ...value, [opposite]: { x: vertex.x - dx * ratio / width, y: vertex.y - dy * ratio / height } } : value) };
}
export function connectCanvasNetwork(network: CanvasVectorNetwork, start: number, end: number | CanvasPoint): CanvasVectorNetwork {
	const vertices = typeof end === 'number' ? network.vertices : [...network.vertices, end];
	const target = typeof end === 'number' ? end : vertices.length - 1;
	if (start === target) { return network; }
	const incident = network.edges.filter(edge => edge.start === start || edge.end === start);
	const handle = incident.length === 1 ? incident[0].start === start ? incident[0].outgoing : incident[0].incoming : vertices[start];
	const outgoing = { x: 2 * vertices[start].x - handle.x, y: 2 * vertices[start].y - handle.y };
	const next = { ...network, vertices, edges: [...network.edges, { id: generateUuid(), start, end: target, outgoing, incoming: { x: vertices[target].x, y: vertices[target].y } }] };
	if (!network.unfilledRegions?.length && !network.regionFills) { return next; }
	// A chord subdivides the existing face; both pieces inherit its paint state.
	const regionFills: Record<string, string> = {};
	const unfilledRegions = canvasNetworkRegions(next).filter(region => {
		if (network.regionFills?.[region.key]) { regionFills[region.key] = network.regionFills[region.key]; }
		if (network.unfilledRegions?.includes(region.key)) { return true; }
		const previous = canvasNetworkRegionAt(network, interiorPoint(region.contour));
		if (previous && network.regionFills?.[previous.key]) { regionFills[region.key] = network.regionFills[previous.key]; }
		return previous?.filled === false;
	}).map(region => region.key);
	return { ...next, unfilledRegions, regionFills };
}
export function splitCanvasNetworkEdge(network: CanvasVectorNetwork, index: number, t: number): CanvasVectorNetwork {
	const edge = network.edges[index], a = network.vertices[edge.start], b = network.vertices[edge.end];
	const [left, right] = splitCubicBezier(a, edge.outgoing, edge.incoming, b, t);
	const next = { id: generateUuid(), start: network.vertices.length, end: edge.end, outgoing: right[1], incoming: right[2] };
	const splitKey = (key: string) => key.split(',').includes(edge.id) ? [...key.split(','), next.id].sort().join(',') : key;
	return { ...network, vertices: [...network.vertices, left[3]], edges: [...network.edges.map((value, i) => i === index ? { ...value, end: next.start, outgoing: left[1], incoming: left[2] } : value), next], unfilledRegions: network.unfilledRegions?.map(splitKey), ...(network.regionFills ? { regionFills: Object.fromEntries(Object.entries(network.regionFills).map(([key, fill]) => [splitKey(key), fill])) } : {}) };
}
export function removeCanvasNetworkVertices(network: CanvasVectorNetwork, indices: ReadonlySet<number>): CanvasVectorNetwork {
	const remap = new Map<number, number>();
	const vertices = network.vertices.filter((_, i) => { if (indices.has(i)) { return false; } remap.set(i, remap.size); return true; });
	const edges = network.edges.filter(edge => remap.has(edge.start) && remap.has(edge.end)).map(edge => ({ ...edge, start: remap.get(edge.start)!, end: remap.get(edge.end)! }));
	const ids = new Set(edges.map(edge => edge.id));
	return { vertices, edges, unfilledRegions: network.unfilledRegions?.filter(key => key.split(',').every(id => ids.has(id))), ...(network.regionFills ? { regionFills: Object.fromEntries(Object.entries(network.regionFills).filter(([key]) => key.split(',').every(id => ids.has(id)))) } : {}) };
}

const regionsCache = new WeakMap<CanvasVectorNetwork, readonly CanvasVectorRegion[]>();
/** Walk directed half-edges in angular order. Bridges appear twice and never create a filled face. */
export function canvasNetworkRegions(network: CanvasVectorNetwork): readonly CanvasVectorRegion[] {
	const cached = regionsCache.get(network); if (cached) { return cached; }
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
		const polygon = sampleContour({ nodes, closed: true });
		const area = polygon.reduce((sum, a, i) => { const b = polygon[(i + 1) % polygon.length]; return sum + a.x * b.y - b.x * a.y; }, 0);
		if (area <= 1e-12) { continue; }
		const key = boundary.filter(half => !boundary.includes(half ^ 1)).map(half => network.edges[half >> 1].id).sort().join(',');
		regions.push({ key, contour: { nodes, closed: true }, area, filled: !network.unfilledRegions?.includes(key) });
	}
	regionsCache.set(network, regions);
	return regions;
}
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

function contourContains(contour: CanvasPathContour, point: CanvasPoint): boolean {
	return polygonWinding(sampleContour(contour), point) % 2 !== 0;
}

export function canvasNetworkRegionAt(network: CanvasVectorNetwork, point: CanvasPoint): CanvasVectorRegion | undefined {
	return [...canvasNetworkRegions(network)].sort((a, b) => a.area - b.area).find(region => contourContains(region.contour, point));
}
/** Nested disconnected loops bound holes. Adjacent faces have equal shared boundaries, never holes. */
export function canvasNetworkFillContours(network: CanvasVectorNetwork): readonly CanvasPathContour[] {
	const regions = canvasNetworkRegions(network);
	const parent = regions.map(region => regions.filter(other => other.area > region.area && !region.key.split(',').some(id => other.key.split(',').includes(id)) && contourContains(other.contour, region.contour.nodes[0])).sort((a, b) => a.area - b.area)[0]);
	return regions.flatMap(region => region.filled ? [{ ...region.contour, ...(network.regionFills?.[region.key] ? { fill: network.regionFills[region.key] } : {}) }, ...regions.filter((_, i) => parent[i] === region).map(hole => ({ closed: true, ...(network.regionFills?.[region.key] ? { fill: network.regionFills[region.key] } : {}), nodes: hole.contour.nodes.slice().reverse().map(node => ({ ...node, incoming: node.outgoing, outgoing: node.incoming })) }))] : []);
}
/** Degree-two vertices remain continuous strokes, preserving joins and dash phase along each branch. */
export function canvasNetworkStrokeContours(network: CanvasVectorNetwork): readonly CanvasPathContour[] {
	const adjacent: number[][] = network.vertices.map(() => []);
	for (const [i, edge] of network.edges.entries()) { adjacent[edge.start].push(i); adjacent[edge.end].push(i); }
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
