import { canvasRuntime } from '../engine/canvasRuntime.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import type { CanvasPoint } from '../canvasGeometry.js';
import { canvasPathStrokeContours, type CanvasPath, type CanvasPathContour, canvasPathContours, splitCanvasPathSegment } from './canvasVector.js';
import { canvasNetworkAdjacency } from './canvasVectorNetwork.js';
import { canvasSegments, reverseCanvasNodes, type CanvasEndpoint } from './canvasShapes.js';

/** Endpoint identity follows its anchor through reversal and network conversion, not the traversal order. */
export function canvasPathEndpoints(path: CanvasPath): readonly { contour: number; index: number; style: CanvasEndpoint; explicit: boolean; point: CanvasPoint; direction: CanvasPoint; }[] {
	const endpoint = (contour: number, index: number, points: readonly CanvasPoint[], style?: CanvasEndpoint) => {
		const [x, y] = canvasRuntime().endpointDirection(Float64Array.from(points.flatMap(point => [point.x, point.y])), path.width, path.height);
		return { contour, index, point: points[0], explicit: style !== undefined, style: style ?? path.strokeCap ?? 'butt', direction: { x, y } };
	};
	if (path.network) {
		const { vertices, edges } = path.network;
		const incident = canvasNetworkAdjacency(path.network);
		return vertices.flatMap((point, index) => {
			if (incident[index].length !== 1) { return []; }
			const edge = edges[incident[index][0]], start = edge.start === index;
			return [endpoint(0, index, [point, start ? edge.outgoing : edge.incoming, start ? edge.incoming : edge.outgoing, vertices[start ? edge.end : edge.start]], point.endpoint)];
		});
	}
	return canvasPathContours(path).flatMap((contour, ci) => contour.closed || contour.nodes.length < 2 ? [] : [0, contour.nodes.length - 1].map(index => {
		const start = index === 0, node = contour.nodes[index], neighbor = contour.nodes[start ? 1 : index - 1];
		return endpoint(ci, index, [node, start ? node.outgoing : node.incoming, start ? neighbor.incoming : neighbor.outgoing, neighbor], node.endpoint);
	}));
}

/** Open subpaths remain centered; a closed contour's fill rule determines its interior, including holes. */
export function canvasStrokeLayers(path: CanvasPath): readonly { contours: readonly CanvasPathContour[]; width: number; alignment: 'center' | 'inside' | 'outside'; }[] {
	const variable = !!path.widthPoints?.length;
	const alignment = path.strokeAlignment ?? 'center';
	const width = path.strokeWidth;
	const closedWidth = canvasRuntime().alignedStrokeWidth(width, alignment !== 'center', variable);
	const contours = canvasPathStrokeContours(path).flatMap(contour => {
		const trimmed = variable ? contour : trimArrowStroke(contour, path.width, path.height, width);
		return trimmed ? [trimmed] : [];
	});
	if (closedWidth === undefined) return [{ contours, width, alignment: 'center' }];
	return [
		{ contours: contours.filter(contour => contour.closed), width: closedWidth, alignment },
		{ contours: contours.filter(contour => !contour.closed), width, alignment: 'center' as const },
	].filter(layer => layer.contours.length);
}

/** Filled endpoint outlines are shared by SVG, hit testing, booleans and Outline stroke. */
export function canvasEndpointContours(path: CanvasPath): readonly CanvasPathContour[] {
	if (!path.strokeWidth || path.widthPoints?.length) { return []; }
	return canvasPathEndpoints(path).flatMap(endpoint => {
		if (path.dashArray?.length && !endpoint.explicit) { return []; }
		const { point, direction, style } = endpoint;
		if (style === 'butt') return [];
		const input = Float64Array.of(point.x, point.y, direction.x, direction.y, path.width, path.height, path.strokeWidth);
		const rows = canvasRuntime().endpointContour(style, input);
		const nodes = [];
		for (let i = 0; i < rows.length; i += 6) {
			nodes.push({ x: rows[i], y: rows[i + 1], incoming: { x: rows[i + 2], y: rows[i + 3] }, outgoing: { x: rows[i + 4], y: rows[i + 5] } });
		}
		return [{ closed: true, nodes }];
	});
}


/** The line stops inside a solid tip, so a thick butt end cannot protrude from its point.
 * Only a split parameter is sampled; the remaining body keeps the exact original cubic. */
function trimArrowStroke(contour: CanvasPathContour, width: number, height: number, weight: number): CanvasPathContour | undefined {
	if (contour.closed) { return contour; }
	const inset = (style: CanvasEndpoint | undefined) => style ? canvasRuntime().endpointInset(style, weight) : 0;
	const start = inset(contour.nodes[0]?.endpoint), end = inset(contour.nodes.at(-1)?.endpoint);
	if (!start && !end) { return contour; }
	const trim = (contour: CanvasPathContour, inset: number): CanvasPathContour | undefined => {
		if (!inset) return contour;
		const cut = canvasRuntime().trimStroke(canvasSegments(contour), width, height, inset);
		if (cut) return { ...contour, nodes: splitCanvasPathSegment(contour, cut[0], cut[1]).nodes.slice(cut[0] + 1) };
		return undefined;
	};
	const reverse = (contour: CanvasPathContour): CanvasPathContour => ({ ...contour, nodes: reverseCanvasNodes(contour.nodes) });
	const first = trim(contour, start); if (!first) { return undefined; }
	if (!end) { return first; }
	const last = trim(reverse(first), end); return last ? reverse(last) : undefined;
}

export function supportsCanvasVariableWidth(path: CanvasPath): boolean {
	if (path.dashArray?.length) { return false; }
	return !path.network || canvasNetworkAdjacency(path.network).every(edges => edges.length <= 2);
}

/** Sampling and outline generation use the same compact design-pixel stream. */
const contourSamples = new WeakCachedFunction((path: CanvasPath) => new WeakCachedFunction(({ nodes, closed }: CanvasPathContour) => {
	if (!nodes.length) return new Float64Array();
	const controls = [nodes[0].x * path.width, nodes[0].y * path.height];
	for (let i = 0; i < nodes.length - (closed ? 0 : 1); i++) {
		const a = nodes[i].outgoing, b = nodes[(i + 1) % nodes.length];
		controls.push(a.x * path.width, a.y * path.height, b.incoming.x * path.width, b.incoming.y * path.height, b.x * path.width, b.y * path.height);
	}
	return canvasRuntime().strokeSamples(Float64Array.from(controls));
}));

export function canvasWidthLocation(path: CanvasPath, contour: number, position: number): { point: CanvasPoint; normal: CanvasPoint; length: number; } | undefined {
	const value = canvasPathStrokeContours(path)[contour];
	const row = value && canvasRuntime().strokeLocation(contourSamples.get(path).get(value), position);
	if (!row) return undefined;
	return { point: { x: row[0], y: row[1] }, normal: { x: row[2], y: row[3] }, length: row[4] };
}

export function nearestCanvasWidthLocation(path: CanvasPath, point: CanvasPoint, tolerance = Infinity): { contour: number; position: number; } | undefined {
	let best: { contour: number; position: number; } | undefined;
	for (const [contour, value] of canvasPathStrokeContours(path).entries()) {
		const hit = canvasRuntime().nearestStroke(contourSamples.get(path).get(value), point.x, point.y, tolerance);
		if (hit) {
			best = { contour, position: hit[0] };
			tolerance = hit[1];
		}
	}
	return best;
}

const targetsCache = new WeakCachedFunction((_path: CanvasPath) => new Map<number, Float64Array>());

export function snapCanvasWidthPosition(path: CanvasPath, contour: number, position: number, tolerance: number): number {
	const contours = canvasPathStrokeContours(path);
	const value = contours[contour], length = value && contourSamples.get(path).get(value).at(-1);
	if (!length) return position;
	const cache = targetsCache.get(path);
	let targets = cache.get(contour);
	if (!targets) {
		const paths = contours.map(item => contourSamples.get(path).get(item));
		const counts = Uint32Array.from(paths, row => row.length / 3);
		const samples = new Float64Array(paths.reduce((size, row) => size + row.length, 0));
		let offset = 0;
		for (const row of paths) { samples.set(row, offset); offset += row.length; }
		const anchors = Float64Array.from(value.nodes.flatMap(node => [node.x * path.width, node.y * path.height]));
		const widths = Float64Array.from(path.widthPoints?.filter(point => point.contour === contour) ?? [], point => point.position);
		targets = canvasRuntime().widthTargets(samples, counts, contour, anchors, widths);
		cache.set(contour, targets);
	}
	return canvasRuntime().snapWidth(targets, position, length, tolerance);
}

const widthsCache = new WeakCachedFunction((_path: CanvasPath) => new Map<number, Float64Array>());
function widthStops(path: CanvasPath, contour: number): Float64Array {
	const cache = widthsCache.get(path);
	let stops = cache.get(contour);
	if (!stops) {
		const rows = [];
		for (const point of path.widthPoints ?? []) if (point.contour === contour) rows.push(point.position, point.width, point.slope ?? 0);
		stops = canvasRuntime().widthStops(Float64Array.from(rows), !!canvasPathStrokeContours(path)[contour]?.closed);
		cache.set(contour, stops);
	}
	return stops;
}

export function canvasWidthAt(path: CanvasPath, contour: number, position: number): number { return canvasWidthPointAt(path, contour, position).width * path.strokeWidth; }

export function canvasWidthPointAt(path: CanvasPath, contour: number, position: number): { width: number; slope: number; } {
	const [width, slope] = canvasRuntime().widthAt(widthStops(path, contour), position);
	return { width, slope };
}

export function canvasVariableStrokeContours(path: CanvasPath): readonly CanvasPathContour[] {
	return outlines.get(path);
}

const outlines = new WeakCachedFunction((path: CanvasPath): readonly CanvasPathContour[] => {
	if (!path.widthPoints?.length || !path.strokeWidth || !supportsCanvasVariableWidth(path)) return [];
	const result: CanvasPathContour[] = [];
	for (const [index, value] of canvasPathStrokeContours(path).entries()) {
		const rows = canvasRuntime().strokeOutline(contourSamples.get(path).get(value), widthStops(path, index), path.strokeWidth, value.closed, path.strokeJoin ?? 'miter', path.strokeCap ?? 'butt');
		for (let i = 0; i < rows.length;) {
			const count = rows[i++], nodes = [];
			for (let j = 0; j < count; j++) {
				const point = { x: rows[i++] / path.width, y: rows[i++] / path.height };
				nodes.push({ ...point, incoming: point, outgoing: point });
			}
			result.push({ closed: true, nodes });
		}
	}
	return result;
});
