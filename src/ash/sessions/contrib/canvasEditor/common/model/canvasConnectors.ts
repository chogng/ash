import { structuralEquals } from '../../../../../base/common/equals.js';
import type { CanvasPoint } from '../canvasGeometry.js';
import { canvasRuntime } from '../engine/canvasRuntime.js';
import { bufferedPath } from './canvasPathBuffer.js';
import type { CanvasShape } from './canvasDocument.js';
import { canvasPathGeometry, type CanvasPath } from './canvasVector.js';
import { CanvasShapeIndex, canvasSlots } from './canvasShapes.js';

export interface CanvasConnector {
	readonly from: string;
	readonly to: string;
}

export function isCanvasConnector(shape: CanvasShape): shape is CanvasPath & { readonly connector: CanvasConnector; } {
	return shape.kind === 'path' && !!shape.connector;
}

function endpoint(shape: CanvasShape): Float64Array {
	const result = [shape.x, shape.y, shape.width, shape.height, shape.rotation];
	const path = shape.kind === 'group' && shape.children.length === 2 && shape.children[1].kind === 'text' ? shape.children[0] : shape;
	if (path.kind !== 'path' || !path.closed) return new Float64Array(result);
	const outline = shape.kind === 'group' ? [shape.contentWidth, shape.contentHeight, path.x, path.y, path.width, path.height] : [1, 1, 0, 0, 1, 1];
	// Detailed paths attach to the bounding box. Read packed controls directly
	// for smaller symbols without materializing editor anchors.
	const block = bufferedPath(path);
	if (block) {
		if (block.length > 64 * 6) return new Float64Array(result);
		result.push(...outline);
		const values = block.span(block.length);
		let start = 0;
		for (const count of block.counts) {
			result.push(count, ...values.subarray(start, start + count * 6));
			start += count * 6;
		}
	} else {
		const contours = [path, ...(path.subpaths ?? [])].filter(contour => contour.closed);
		if (contours.reduce((n, contour) => n + contour.nodes.length, 0) > 64) return new Float64Array(result);
		result.push(...outline);
		for (const { nodes } of contours) {
			result.push(nodes.length);
			for (const node of nodes) result.push(node.x, node.y, node.incoming.x, node.incoming.y, node.outgoing.x, node.outgoing.y);
		}
	}
	return new Float64Array(result);
}

export function connectorRoute(from: CanvasShape, to: CanvasShape, parent?: CanvasShape, scale = 1): readonly CanvasPoint[] {
	const owner = parent ? Float64Array.of(parent.x, parent.y, parent.width, parent.height, parent.rotation, scale) : new Float64Array();
	const points = canvasRuntime().connectorRoute(endpoint(from), endpoint(to), owner);
	const route: CanvasPoint[] = [];
	for (let i = 0; i < points.length; i += 2) route.push({ x: points[i], y: points[i + 1] });
	return route;
}

export interface CanvasRouteChanges {
	readonly index: CanvasShapeIndex;
	readonly connectors: readonly number[];
}

// Mode edits cannot insert, remove or reparent a layer. Patch the old
// preorder for placement lookups without flattening untouched branches.
function changedSlots(shapes: readonly CanvasShape[], previous: CanvasShapeIndex) {
	const { slots, byId } = previous;
	const flat = slots.flat.slice();
	const visit = (items: readonly CanvasShape[]) => {
		for (const item of items) {
			const slot = byId.get(item.id)!;
			const old = flat[slot];
			if (item === old) continue;
			flat[slot] = item;
			if ('children' in item && 'children' in old && item.children !== old.children) visit(item.children);
		}
	};
	visit(shapes);
	return new CanvasShapeIndex({ ...slots, flat }, byId);
}

// Placement is relative to every owner. Moving a group can therefore
// invalidate a route even when neither endpoint object changed.
function affectedRoutes(previous: CanvasShapeIndex, current: CanvasShapeIndex, connectors: readonly number[]) {
	const { flat, parents } = previous.slots;
	const next = current.slots.flat;
	const moved = (slot: number | undefined): boolean => {
		for (let i = slot; i !== undefined; i = parents[i]) {
			const a = flat[i], b = next[i];
			if (a === b) continue;
			if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height || a.rotation !== b.rotation) return true;
			if (a.kind === 'group' && b.kind === 'group' && (a.contentWidth !== b.contentWidth || a.contentHeight !== b.contentHeight ||
				i === slot && a.children.length === 2 && a.children[1].kind === 'text' && a.children[0] !== b.children[0])) return true;
		}
		return false;
	};
	const affected = new Set<CanvasShape>();
	for (const slot of connectors) {
		const shape = flat[slot];
		if (!isCanvasConnector(shape)) continue;
		const { from, to } = shape.connector;
		if (!moved(previous.byId.get(from)) && !moved(previous.byId.get(to)) && !moved(slot)) continue;
		for (let i: number | undefined = slot; i !== undefined; i = parents[i]) affected.add(next[i]);
	}
	return affected;
}

/** Materialize the same path for drag previews, history, hit testing and export. */
export function resolveCanvasConnectors(shapes: readonly CanvasShape[], changes?: CanvasRouteChanges): readonly CanvasShape[] {
	const hasConnector = (shape: CanvasShape): boolean => isCanvasConnector(shape) || ((shape.kind === 'group' || shape.kind === 'frame') && shape.children.some(hasConnector));
	if (changes ? !changes.connectors.length : !shapes.some(hasConnector)) return shapes;
	const entries = changes ? changedSlots(shapes, changes.index) : new CanvasShapeIndex(canvasSlots(shapes));
	const affected = changes && affectedRoutes(changes.index, entries, changes.connectors);
	if (affected && !affected.size) return shapes;
	const siblings = (items: readonly CanvasShape[]): readonly CanvasShape[] => {
		let next: CanvasShape[] | undefined;
		for (let i = 0; i < items.length; i++) {
			const shape = resolve(items[i]);
			if (shape !== items[i]) next ??= items.slice(0, i);
			if (shape) next?.push(shape);
		}
		return next ?? items;
	};
	const resolve = (shape: CanvasShape): CanvasShape | undefined => {
		if (affected && !affected.has(shape)) return shape;
		if (shape.kind === 'frame' || shape.kind === 'group') {
			const children = siblings(shape.children);
			if (children === shape.children) return shape;
			return children.length || shape.kind === 'frame' ? { ...shape, children } : undefined;
		}
		if (!isCanvasConnector(shape)) { return shape; }
		if (shape.closed || shape.network || shape.subpaths) {
			// Explicit conversion to a different vector type ends automatic routing.
			const { connector: _connector, ...path } = shape;
			return path;
		}
		const from = entries.get(shape.connector.from)?.world, to = entries.get(shape.connector.to)?.world;
		if (!from || !to || isCanvasConnector(from) || isCanvasConnector(to)) { return undefined; }
		const entry = entries.get(shape.id)!;
		const parent = entry.parent && entries.get(entry.parent.id)!.world;
		const points = connectorRoute(from, to, parent, entry.parentScale);
		const geometry = canvasPathGeometry(points, shape.nodes[0]?.endpoint, shape.nodes.at(-1)?.endpoint);
		if (geometry.x === shape.x && geometry.y === shape.y && geometry.width === shape.width && geometry.height === shape.height &&
			geometry.rotation === shape.rotation && structuralEquals(geometry.nodes, shape.nodes)) return shape;
		return { ...shape, ...geometry };
	};
	return siblings(shapes);
}
