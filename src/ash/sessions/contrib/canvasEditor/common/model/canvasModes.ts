import { structuralEquals } from '../../../../../base/common/equals.js';
import { isCanvasConnector } from './canvasConnectors.js';
import { documentFromShapes, type CanvasDocument, type CanvasOverride, type CanvasShape } from './canvasDocument.js';
import { canvasBindingResolver, getCanvasResourceCatalog, type CanvasResources } from './canvasResources.js';
import { mapCanvasSiblings, type CanvasShapeIndex } from './canvasShapes.js';
import type { CanvasTextMeasurer } from './canvasText.js';
import { resolveCanvasEditLayout } from './layout.js';

type Modes = NonNullable<CanvasResources['modes']>;

function affectsLayout(before: CanvasShape, after: CanvasShape): boolean {
	if (before.width !== after.width || before.height !== after.height || before.visible !== after.visible ||
		!structuralEquals(before.sizeLimits, after.sizeLimits)) return true;
	if (before.kind === 'frame' && after.kind === 'frame') return before.autoLayout !== after.autoLayout;
	return before.kind === 'text' && after.kind === 'text' && (before.text !== after.text || before.fontFamily !== after.fontFamily ||
		before.fontSize !== after.fontSize || before.fontWeight !== after.fontWeight || before.lineHeight !== after.lineHeight ||
		before.letterSpacing !== after.letterSpacing || !structuralEquals(before.textRuns, after.textRuns));
}

/** A mode edit preserves ownership, binding definitions and instance IDs. Use
 * the existing slot index to reach subscribers through their owning scopes. */
export function resolveCanvasMode(document: CanvasDocument, index: CanvasShapeIndex, ids: ReadonlySet<string>,
	collectionId: string, modeId: string, measureText?: CanvasTextMeasurer): CanvasDocument | undefined {
	const resources = document.resources;
	if (!resources) return;
	const catalog = getCanvasResourceCatalog(resources);
	const collection = catalog.collections.find(item => item.id === collectionId);
	if (!collection || modeId && !collection.modes.some(mode => mode.id === modeId)) return;
	const update = (modes: Modes = {}): Modes => {
		const next = { ...modes };
		if (modeId) next[collectionId] = modeId;
		else delete next[collectionId];
		return next;
	};
	const { flat, parents } = index.slots;
	const active = new Set<CanvasShape>();
	const copies = new Map<string, number[]>();
	const connectors: number[] = [];
	const include = (slot: number | undefined) => {
		while (slot !== undefined && !active.has(flat[slot])) {
			active.add(flat[slot]);
			slot = parents[slot];
		}
	};
	for (const i of index.slots.dependencies) {
		const shape = flat[i];
		if (shape.bindings || shape.styleBindings || shape.kind === 'text' && shape.textRuns?.some(run => run.styleId)) include(i);
		if (isCanvasConnector(shape)) connectors.push(i);
		const source = shape.sourceId ?? (shape.kind === 'frame' && shape.instance?.componentId);
		if (source && ids.size) {
			const peers = copies.get(source);
			if (peers) peers.push(i);
			else copies.set(source, [i]);
		}
	}

	// Inherited placements already carry the source bindings. Propagate only
	// this mode key, stopping at a per-key or whole-map instance override.
	const field: CanvasOverride = `variableModes:${collectionId}`;
	const edits = new Map<CanvasShape, CanvasShape>();
	const select = (slot: number, explicit: boolean) => {
		const shape = flat[slot];
		if (edits.has(shape) || (shape.variableModes?.[collectionId] ?? '') === modeId) return;
		const pinned = shape.overrides?.includes(field) || shape.overrides?.includes('variableModes');
		if (!explicit && pinned) return;
		include(slot);
		let next: CanvasShape = { ...shape, variableModes: update(shape.variableModes) };
		if (explicit && !pinned && (shape.sourceId || shape.kind === 'frame' && shape.instance)) {
			next = { ...next, overrides: [...(shape.overrides ?? []), field] };
		}
		edits.set(shape, next);
		for (const peer of copies.get(shape.id) ?? []) select(peer, ids.has(flat[peer].id));
	};
	for (const id of ids) {
		const slot = index.byId.get(id);
		if (slot !== undefined) select(slot, true);
	}
	if (ids.size ? !edits.size : (resources.modes?.[collectionId] ?? '') === modeId) return;

	const next = ids.size ? resources : { ...resources, modes: update(resources.modes) };
	const apply = canvasBindingResolver(resources, catalog);
	const dirty = new Set<string>();
	const resized = new Set<string>();
	const scopes = (shape: CanvasShape, inherited: Modes) => shape.variableModes ? { ...inherited, ...shape.variableModes } : inherited;
	const visit = (shape: CanvasShape, before: Modes, after: Modes): CanvasShape => {
		if (!active.has(shape)) return shape;
		let result = edits.get(shape) ?? shape;
		const oldModes = scopes(shape, before), modes = scopes(result, after);
		if ((oldModes[collectionId] ?? collection.defaultMode) !== (modes[collectionId] ?? collection.defaultMode)) {
			const resolved = apply(result, modes, oldModes);
			if (resolved !== result && !structuralEquals(result, resolved)) {
				if (affectsLayout(result, resolved)) {
					dirty.add(shape.id);
					resized.add(shape.id);
				}
				result = resolved;
			}
		}
		if (result.kind === 'frame' || result.kind === 'group') {
			const children = mapCanvasSiblings(result.children, child => visit(child, oldModes, modes));
			if (children !== result.children) {
				// Groups and fixed-size frames isolate the outer flow. Only hugging
				// can propagate a child's new allocation across another frame.
				const layout = result.kind === 'frame' && result.autoLayout;
				if (layout && children.some(child => child.layoutPositioning !== 'absolute' && resized.has(child.id))) {
					dirty.add(result.id);
					if (layout.width === 'hug' || layout.height === 'hug') resized.add(result.id);
				}
				result = { ...result, children };
			}
		}
		return result;
	};
	const before = resources.modes ?? {}, after = next.modes ?? {};
	const bound = mapCanvasSiblings(document.shapes, shape => visit(shape, before, after));
	const shapes = dirty.size ? resolveCanvasEditLayout(bound, document.shapes, measureText, dirty) : bound;
	return documentFromShapes(shapes, { ...document, resources: next }, document.assets, { index, connectors: dirty.size ? connectors : [] });
}
