import { canvasRuntime } from '../engine/canvasRuntime.js';
import { cutCanvasNetwork, setNetworkHandles, moveCanvasNetworkVertices, removeCanvasNetworkVertices, splitCanvasNetworkEdge, toCanvasVectorNetwork, withCanvasVectorNetwork, mergeCanvasNetworkVertices, simplifyCanvasNetwork } from '../model/canvasVectorNetwork.js';
import type { DocumentCommands } from './documentCommands.js';
import type { CanvasPathNode, CanvasShape } from '../model/canvasDocument.js';
import { reverseCanvasNodes, type CanvasEndpoint } from '../model/canvasShapes.js';
import { canvasWidthLocation, nearestCanvasWidthLocation, supportsCanvasVariableWidth } from '../model/canvasVectorStroke.js';
import { setContourHandles, canvasNodeOffset, canvasPathContours, canvasShapeContours, splitCanvasPathSegment, withCanvasPathContours, type CanvasPath, type CanvasPathContour } from '../model/canvasVector.js';

/** Path topology edits commit once, preserving the layer identity and its component override boundary. */
export class VectorCommands {
	constructor(private readonly document: DocumentCommands) { }
	public replace(shape: CanvasShape, contours: readonly CanvasPathContour[], outline = false): void {
		if (!contours.length) { return; }
		this.update(flattenCanvasVector(shape, contours, outline));
	}

	public convert(shape: CanvasShape): void {
		if (shape.kind === 'rectangle' || shape.kind === 'ellipse') { this.replace(shape, canvasShapeContours(shape)); }
	}
	public update(path: CanvasPath): void {
		const before = this.document.model.getShapeEntry(path.id)?.shape;
		if (path.widthPoints?.length && !supportsCanvasVariableWidth(path)) { path = { ...path, widthPoints: undefined }; }
		else if (before?.kind === 'path' && before.widthPoints?.length && path.widthPoints === before.widthPoints) {
			// Topology changes can reorder contours. Keep width points at their geometric positions on the new path.
			const signature = (value: CanvasPath) => value.network ? value.network.edges.map(edge => `${edge.start}:${edge.end}`).join(',') : canvasPathContours(value).map(contour => `${contour.closed}:${contour.nodes.length}`).join(';');
			if (signature(before) !== signature(path)) {
				path = remapWidthPoints(before, path);
			}
		}
		if (path.widthPoints?.length) {
			// Figma's dynamic strokes are centered and remove arrow tips when a width profile is applied.
			const clean = <T extends { readonly endpoint?: CanvasEndpoint; }>(node: T): T => node.endpoint?.includes('arrow') || node.endpoint === 'reverse-triangle' ? { ...node, endpoint: undefined } : node;
			path = { ...path, strokeAlignment: 'center', nodes: path.nodes.map(clean), ...(path.subpaths ? { subpaths: path.subpaths.map(contour => ({ ...contour, nodes: contour.nodes.map(clean) })) } : {}), ...(path.network ? { network: { ...path.network, vertices: path.network.vertices.map(clean) } } : {}) };
		}
		this.document.model.replaceShape(path);
	}
	public setEndpoints(path: CanvasPath, endpoints: readonly { contour: number; index: number; }[], style: CanvasEndpoint | undefined): void {
		const selected = (ci: number, index: number) => endpoints.some(endpoint => endpoint.contour === ci && endpoint.index === index);
		const edit = style === undefined ? path : { ...path, widthPoints: undefined };
		if (edit.network) { this.update(withCanvasVectorNetwork(edit, { ...edit.network, vertices: edit.network.vertices.map((node, index) => selected(0, index) ? { ...node, endpoint: style } : node) })); }
		else { this.update(withCanvasPathContours(edit, canvasPathContours(edit).map((contour, ci) => ({ ...contour, nodes: contour.nodes.map((node, index) => selected(ci, index) ? { ...node, endpoint: style } : node) })))); }
	}

	public setRegionFilled(path: CanvasPath, key: string, filled: boolean): void {
		if (!path.network) return;
		const unfilledRegions = new Set(path.network.unfilledRegions);
		if (filled) unfilledRegions.delete(key);
		else unfilledRegions.add(key);
		this.update(withCanvasVectorNetwork(path, { ...path.network, unfilledRegions: [...unfilledRegions] }));
	}

	/** The drag target is already in network coordinates and may belong to a different contour. */
	public mergeNodes(path: CanvasPath, contour: number, indices: ReadonlySet<number>, target?: number): number {
		const offset = canvasNodeOffset(path, contour);
		const selected = new Set([...indices].map(index => index + offset));
		if (target !== undefined) selected.add(target);
		const result = mergeCanvasNetworkVertices(toCanvasVectorNetwork(path), selected, target);
		if (result.network.edges.length) { this.update(withCanvasVectorNetwork(path, result.network)); }
		else this.document.removeShapes(new Set([path.id]));
		return result.vertices.get([...selected][0]) ?? 0;
	}
	public healNodes(path: CanvasPath, contour: number, indices: ReadonlySet<number>): void {
		const offset = canvasNodeOffset(path, contour);
		const network = toCanvasVectorNetwork(path), result = simplifyCanvasNetwork(network, path.width, path.height, 1, new Set([...indices].map(index => index + offset)));
		if (result.network !== network) { this.update(withCanvasVectorNetwork(path, result.network)); }
	}
	public editContour(path: CanvasPath, index: number, edit: (contour: CanvasPathContour) => CanvasPathContour): void {
		if (path.network) {
			const before = path.network.vertices, after = edit({ nodes: before.map(point => ({ ...point, incoming: point, outgoing: point })), closed: false }).nodes;
			let network = path.network;
			for (let i = 0; i < before.length; i++) { if (after[i] && (after[i].x !== before[i].x || after[i].y !== before[i].y)) { network = moveCanvasNetworkVertices(network, new Set([i]), after[i].x - before[i].x, after[i].y - before[i].y); } }
			this.update(withCanvasVectorNetwork(path, network)); return;
		}
		this.update(withCanvasPathContours(path, canvasPathContours(path).map((contour, i) => i === index ? edit(contour) : contour)));
	}
	public insertNode(path: CanvasPath, contour: number, segment: number, t = .5): void {
		if (path.network) { this.update(withCanvasVectorNetwork(path, splitCanvasNetworkEdge(path.network, contour, t))); return; }
		this.editContour(path, contour, value => splitCanvasPathSegment(value, segment, t));
	}
	public removeNodes(path: CanvasPath, contour: number, indices: ReadonlySet<number>): void {
		if (path.network) {
			const network = removeCanvasNetworkVertices(path.network, indices);
			if (network.edges.length) { this.update(withCanvasVectorNetwork(path, network)); return; }
		}
		const contours = path.network ? [] : canvasPathContours(path).flatMap((value, index) => {
			if (index !== contour) { return [value]; }
			const nodes = value.nodes.filter((_, i) => !indices.has(i));
			return nodes.length >= 2 ? [{ ...value, nodes }] : [];
		});
		if (contours.length) { this.update(withCanvasPathContours(path, contours)); }
		else this.document.removeShapes(new Set([path.id]));
	}
	public reverse(path: CanvasPath, contour: number): void {
		if (path.network) { this.update(withCanvasVectorNetwork(path, { ...path.network, edges: path.network.edges.map(edge => ({ ...edge, start: edge.end, end: edge.start, incoming: edge.outgoing, outgoing: edge.incoming })) })); return; }
		const reversed = withCanvasPathContours(path, canvasPathContours(path).map((value, i) => i === contour ? { ...value, nodes: reverseCanvasNodes(value.nodes) } : value));
		this.update(remapWidthPoints(path, reversed));
	}
	public cut(path: CanvasPath, contour: number, index: number): void {
		if (path.network) {
			this.update(withCanvasVectorNetwork(path, cutCanvasNetwork(path.network, index)));
			return;
		}
		const contours = canvasPathContours(path).flatMap((value, i) => {
			if (i !== contour) return [value];
			const ranges = canvasRuntime().cutContour(value.nodes.length, value.closed, index);
			if (!ranges.length) return [value];
			const pieces: CanvasPathContour[] = [];
			for (let k = 0; k < ranges.length; k += 4) {
				const nodes = value.nodes.slice(ranges[k], ranges[k + 1]).concat(value.nodes.slice(ranges[k + 2], ranges[k + 3]));
				pieces.push({ closed: false, nodes });
			}
			return pieces;
		});
		this.update(withCanvasPathContours(path, contours));
	}
	public join(path: CanvasPath, first: number, second: number): void {
		const contours = canvasPathContours(path), a = contours[first], b = contours[second];
		if (!a || !b || a.closed || b.closed) { return; }
		if (first === second) { this.editContour(path, first, value => ({ ...value, closed: true })); return; }
		const ends = [a.nodes[0], a.nodes.at(-1)!, b.nodes[0], b.nodes.at(-1)!];
		const [reverseLeft, reverseRight, fuse] = canvasRuntime().joinContours(Float64Array.from(ends.flatMap(p => [p.x, p.y])), path.width, path.height);
		const left = reverseLeft ? reverseCanvasNodes(a.nodes) : [...a.nodes];
		const right = reverseRight ? reverseCanvasNodes(b.nodes) : [...b.nodes];
		if (fuse) { left[left.length - 1] = { ...left.at(-1)!, outgoing: right[0].outgoing, mirroring: 'none' }; right.shift(); }
		const merged = { closed: false, nodes: [...left, ...right] };
		this.update(withCanvasPathContours(path, contours.flatMap((contour, index) => index === first ? [merged] : index === second ? [] : [contour])));
	}
	public setMirroring(path: CanvasPath, contour: number, indices: ReadonlySet<number>, mode: NonNullable<CanvasPathNode['mirroring']>): void {
		this.handles(path, contour, indices, mode);
	}
	public corner(path: CanvasPath, contour: number, indices: ReadonlySet<number>): void {
		this.handles(path, contour, indices, 'corner');
	}
	private handles(path: CanvasPath, contour: number, indices: ReadonlySet<number>, mode: NonNullable<CanvasPathNode['mirroring']> | 'corner'): void {
		if (path.network) this.update(withCanvasVectorNetwork(path, setNetworkHandles(path.network, indices, mode)));
		else this.editContour(path, contour, value => setContourHandles(value, indices, path.width, path.height, mode));
	}
}

/** Strip container-only fields while keeping shared layer metadata when geometry becomes a path. */
export function flattenCanvasVector(shape: CanvasShape, contours: readonly CanvasPathContour[], outline = false): CanvasPath {
	const { kind: _kind, ...geometry } = shape;
	// Copy shared properties explicitly: container fields must not leak into the persisted path contract.
	const path: CanvasPath = {
		id: geometry.id, kind: 'path', x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height, rotation: geometry.rotation, fill: outline && shape.kind === 'path' ? shape.stroke ?? shape.fill : shape.fill,
		fills: outline ? undefined : geometry.fills, blendMode: geometry.blendMode, name: geometry.name, visible: geometry.visible, opacity: geometry.opacity, effects: geometry.effects, constraints: geometry.constraints, sizing: geometry.sizing, sizeLimits: geometry.sizeLimits, layoutPositioning: geometry.layoutPositioning, gridCell: geometry.gridCell, motion: geometry.motion, interactions: geometry.interactions, flowStart: geometry.flowStart, scrollPosition: geometry.scrollPosition, bindings: geometry.bindings ? Object.fromEntries(Object.entries(geometry.bindings).filter(([key]) => key !== 'strokeWidth' && !(outline && shape.kind === 'path' && shape.stroke && key === 'fill'))) : undefined, styleBindings: outline && shape.kind === 'path' && shape.stroke && geometry.styleBindings ? Object.fromEntries(Object.entries(geometry.styleBindings).filter(([key]) => key !== 'fill')) : geometry.styleBindings, variableModes: geometry.variableModes,
		nodes: contours[0].nodes, closed: contours[0].closed, subpaths: contours.slice(1), strokeWidth: 0, fillRule: 'nonzero',
	};
	return Object.fromEntries(Object.entries(path).filter(([, value]) => value !== undefined)) as unknown as CanvasPath;
}

/** Retain profile placement across topology changes; ordinary anchor movement keeps fractional positions. */
function remapWidthPoints(before: CanvasPath, after: CanvasPath): CanvasPath {
	if (!before.widthPoints?.length) { return after; }
	return { ...after, widthPoints: before.widthPoints.flatMap(point => { const location = canvasWidthLocation(before, point.contour, point.position); const next = location && nearestCanvasWidthLocation(after, location.point); const target = next && canvasWidthLocation(after, next.contour, next.position); const direction = location && target && location.normal.x * target.normal.x + location.normal.y * target.normal.y < 0 ? -1 : 1; return next ? [{ ...point, ...next, ...(point.slope !== undefined ? { slope: point.slope * direction } : {}) }] : []; }) };
}
