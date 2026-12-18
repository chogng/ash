import { moveCanvasNetworkVertices, removeCanvasNetworkVertices, splitCanvasNetworkEdge, toCanvasVectorNetwork, withCanvasVectorNetwork } from '../model/canvasVectorNetwork.js';
import { mergeCanvasNetworkVertices, simplifyCanvasNetwork } from '../model/canvasVectorTopology.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { flattenCanvasShapes, type CanvasEndpoint, type CanvasPathNode, type CanvasShape } from '../model/canvasDocument.js';
import { canvasWidthLocation, nearestCanvasWidthLocation, supportsCanvasVariableWidth } from '../model/canvasVariableWidth.js';
import { canvasPathContours, canvasShapeContours, splitCanvasPathSegment, withCanvasPathContours, type CanvasPath, type CanvasPathContour } from '../model/canvasVector.js';

/** Path topology edits commit once, preserving the layer identity and its component override boundary. */
export class VectorCommands {
	constructor(private readonly model: CanvasModel) { }
	public replace(shape: CanvasShape, contours: readonly CanvasPathContour[], outline = false): void {
		if (!contours.length) { return; }
		this.update(flattenCanvasVector(shape, contours, outline));
	}

	public convert(shape: CanvasShape): void {
		if (shape.kind === 'rectangle' || shape.kind === 'ellipse') { this.replace(shape, canvasShapeContours(shape)); }
	}
	public update(path: CanvasPath): void {
		const before = flattenCanvasShapes(this.model.value.shapes).find(shape => shape.id === path.id);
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
		const visit = (shape: CanvasShape): CanvasShape => shape.id === path.id ? path : shape.kind === 'group' || shape.kind === 'frame' ? { ...shape, children: shape.children.map(visit) } : shape;
		this.model.applyEdit(this.model.value.shapes.map(visit));
	}
	public setEndpoints(path: CanvasPath, endpoints: readonly { contour: number; index: number; }[], style: CanvasEndpoint | undefined): void {
		const selected = (ci: number, index: number) => endpoints.some(endpoint => endpoint.contour === ci && endpoint.index === index);
		const edit = style === undefined ? path : { ...path, widthPoints: undefined };
		if (edit.network) { this.update(withCanvasVectorNetwork(edit, { ...edit.network, vertices: edit.network.vertices.map((node, index) => selected(0, index) ? { ...node, endpoint: style } : node) })); }
		else { this.update(withCanvasPathContours(edit, canvasPathContours(edit).map((contour, ci) => ({ ...contour, nodes: contour.nodes.map((node, index) => selected(ci, index) ? { ...node, endpoint: style } : node) })))); }
	}

	public mergeNodes(path: CanvasPath, contour: number, indices: ReadonlySet<number>): number {
		const offset = path.network ? 0 : canvasPathContours(path).slice(0, contour).reduce((sum, value) => sum + value.nodes.length, 0);
		const selected = new Set([...indices].map(index => index + offset));
		const result = mergeCanvasNetworkVertices(toCanvasVectorNetwork(path), selected);
		if (result.network.edges.length) { this.update(withCanvasVectorNetwork(path, result.network)); }
		else { this.removeNodes(path, contour, new Set((path.network?.vertices ?? canvasPathContours(path)[contour]?.nodes ?? []).map((_, i) => i))); }
		return result.vertices.get([...selected][0]) ?? 0;
	}
	public healNodes(path: CanvasPath, contour: number, indices: ReadonlySet<number>): void {
		const offset = path.network ? 0 : canvasPathContours(path).slice(0, contour).reduce((sum, value) => sum + value.nodes.length, 0);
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
		else {
			const remove = (shapes: readonly CanvasShape[]): readonly CanvasShape[] => shapes.flatMap<CanvasShape>(shape => {
				if (shape.id === path.id) { return []; }
				if (shape.kind !== 'group' && shape.kind !== 'frame') { return [shape]; }
				const children = remove(shape.children);
				return shape.kind === 'group' && !children.length ? [] : [{ ...shape, children }];
			});
			this.model.applyEdit(remove(this.model.value.shapes));
		}
	}
	public reverse(path: CanvasPath, contour: number): void {
		if (path.network) { this.update(withCanvasVectorNetwork(path, { ...path.network, edges: path.network.edges.map(edge => ({ ...edge, start: edge.end, end: edge.start, incoming: edge.outgoing, outgoing: edge.incoming })) })); return; }
		const reversed = withCanvasPathContours(path, canvasPathContours(path).map((value, i) => i === contour ? { ...value, nodes: value.nodes.slice().reverse().map(node => ({ ...node, incoming: node.outgoing, outgoing: node.incoming })) } : value));
		this.update(remapWidthPoints(path, reversed));
	}
	public cut(path: CanvasPath, contour: number, index: number): void {
		if (path.network) {
			const vertices = [...path.network.vertices]; let first = true;
			const edges = path.network.edges.map(edge => {
				if (edge.start !== index && edge.end !== index) { return edge; }
				if (first) { first = false; return edge; }
				const next = vertices.push({ ...vertices[index] }) - 1;
				return { ...edge, start: edge.start === index ? next : edge.start, end: edge.end === index ? next : edge.end };
			});
			this.update(withCanvasVectorNetwork(path, { ...path.network, vertices, edges })); return;
		}
		const contours = canvasPathContours(path).flatMap((value, i) => {
			if (i !== contour) { return [value]; }
			// Cutting an anchor opens a loop, or creates two open contours that share its position.
			if (value.closed) { return [{ closed: false, nodes: [...value.nodes.slice(index), ...value.nodes.slice(0, index + 1)] }]; }
			return [value.nodes.slice(0, index + 1), value.nodes.slice(index)].filter(nodes => nodes.length >= 2).map(nodes => ({ closed: false, nodes }));
		});
		this.update(withCanvasPathContours(path, contours));
	}
	public join(path: CanvasPath, first: number, second: number): void {
		const contours = canvasPathContours(path), a = contours[first], b = contours[second];
		if (!a || !b || a.closed || b.closed) { return; }
		if (first === second) { this.editContour(path, first, value => ({ ...value, closed: true })); return; }
		const reverse = (nodes: readonly CanvasPathNode[]) => nodes.slice().reverse().map(node => ({ ...node, incoming: node.outgoing, outgoing: node.incoming }));
		const pairs = [a.nodes.length - 1, 0].flatMap(ai => [0, b.nodes.length - 1].map(bi => ({ ai, bi, distance: Math.hypot((a.nodes[ai].x - b.nodes[bi].x) * path.width, (a.nodes[ai].y - b.nodes[bi].y) * path.height) }))).sort((a, b) => a.distance - b.distance);
		const nearest = pairs[0], left = nearest.ai === 0 ? reverse(a.nodes) : [...a.nodes], right = nearest.bi === 0 ? [...b.nodes] : reverse(b.nodes);
		// Reorient complete contours before joining their nearest endpoints; preserve both cubic handles.
		if (nearest.distance < 1e-8) { left[left.length - 1] = { ...left.at(-1)!, outgoing: right[0].outgoing, mirroring: 'none' }; right.shift(); }
		const merged = { closed: false, nodes: [...left, ...right] };
		this.update(withCanvasPathContours(path, contours.flatMap((contour, index) => index === first ? [merged] : index === second ? [] : [contour])));
	}
	public setMirroring(path: CanvasPath, contour: number, indices: ReadonlySet<number>, mode: NonNullable<CanvasPathNode['mirroring']>): void {
		if (path.network) {
			const network = path.network; let edges = [...network.edges];
			for (const index of indices) {
				const incident = edges.map((edge, i) => ({ edge, i })).filter(({ edge }) => edge.start === index || edge.end === index);
				if (incident.length !== 2 || mode === 'none') { continue; }
				const [a, b] = incident, vertex = network.vertices[index], left = network.vertices[a.edge.start === index ? a.edge.end : a.edge.start], right = network.vertices[b.edge.start === index ? b.edge.end : b.edge.start];
				const dx = (right.x - left.x) / 6, dy = (right.y - left.y) / 6;
				edges = edges.map((edge, i) => i === a.i || i === b.i ? { ...edge, [edge.start === index ? 'outgoing' : 'incoming']: { x: vertex.x + dx * (i === a.i ? -1 : 1), y: vertex.y + dy * (i === a.i ? -1 : 1) } } : edge);
			}
			this.update(withCanvasVectorNetwork(path, { ...network, vertices: network.vertices.map((point, i) => indices.has(i) ? { ...point, mirroring: mode } : point), edges })); return;
		}
		this.editContour(path, contour, value => ({
			...value, nodes: value.nodes.map((node, index) => {
				if (!indices.has(index)) { return node; }
				if (mode === 'none') { return { ...node, mirroring: mode }; }
				const previous = value.nodes[index > 0 ? index - 1 : value.closed ? value.nodes.length - 1 : index], next = value.nodes[index < value.nodes.length - 1 ? index + 1 : value.closed ? 0 : index];
				let dx = (node.outgoing.x - node.x) * path.width, dy = (node.outgoing.y - node.y) * path.height;
				let length = Math.hypot(dx, dy);
				if (!length) { const divisor = !value.closed && (index === 0 || index === value.nodes.length - 1) ? 3 : 6; dx = (next.x - previous.x) * path.width / divisor; dy = (next.y - previous.y) * path.height / divisor; length = Math.hypot(dx, dy); }
				const incoming = mode === 'angle-length' ? length : Math.hypot((node.incoming.x - node.x) * path.width, (node.incoming.y - node.y) * path.height) || length;
				const ratio = length ? incoming / length : 0;
				return { ...node, mirroring: mode, outgoing: { x: node.x + dx / path.width, y: node.y + dy / path.height }, incoming: { x: node.x - dx * ratio / path.width, y: node.y - dy * ratio / path.height } };
			})
		}));
	}
	public corner(path: CanvasPath, contour: number, indices: ReadonlySet<number>): void {
		if (path.network) { const network = path.network; this.update(withCanvasVectorNetwork(path, { ...network, vertices: network.vertices.map((point, i) => indices.has(i) ? { ...point, mirroring: 'none' } : point), edges: network.edges.map(edge => ({ ...edge, outgoing: indices.has(edge.start) ? { x: network.vertices[edge.start].x, y: network.vertices[edge.start].y } : edge.outgoing, incoming: indices.has(edge.end) ? { x: network.vertices[edge.end].x, y: network.vertices[edge.end].y } : edge.incoming })) })); return; }
		this.editContour(path, contour, value => ({ ...value, nodes: value.nodes.map((node, index) => indices.has(index) ? { ...node, incoming: { x: node.x, y: node.y }, outgoing: { x: node.x, y: node.y }, mirroring: 'none' } : node) }));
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
