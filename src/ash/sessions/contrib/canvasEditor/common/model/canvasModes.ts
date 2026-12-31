import { structuralEquals } from '../../../../../base/common/equals.js';
import type { CanvasStore } from '../engine/canvasRuntime.js';
import { documentFromShapes, type CanvasDocument, type CanvasOverride, type CanvasShape } from './canvasDocument.js';
import { canvasBindingResolver, getCanvasResourceCatalog, type CanvasResources } from './canvasResources.js';
import { mapCanvasSiblings, type CanvasShapeIndex } from './canvasShapes.js';
import type { CanvasTextMeasurer } from './canvasText.js';
import { resolveCanvasEditLayout } from './layout.js';

type Modes = NonNullable<CanvasResources['modes']>;

/** A mode edit preserves ownership, binding definitions and instance IDs. Use
 * the existing slot index to reach subscribers through their owning scopes. */
export function resolveCanvasMode(store: CanvasStore, base: string, document: CanvasDocument, index: CanvasShapeIndex, ids: ReadonlySet<string>,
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
	const { flat, dependencies } = index.slots;
	const plan: { active: number[]; edits: [number, boolean][]; connectors: number[]; layout: string[]; } = JSON.parse(
		store.modePlan(base, JSON.stringify([...ids]), Uint32Array.from(dependencies), collectionId, modeId));
	const active = new Map(plan.active.map(slot => [flat[slot], slot]));
	const field: CanvasOverride = `variableModes:${collectionId}`;
	const edits = new Map<CanvasShape, CanvasShape>();
	for (const [slot, pin] of plan.edits) {
		const shape = flat[slot];
		edits.set(shape, {
			...shape, variableModes: update(shape.variableModes),
			...(pin && { overrides: [...(shape.overrides ?? []), field] }),
		});
	}
	if (ids.size ? !edits.size : (resources.modes?.[collectionId] ?? '') === modeId) return;

	const next = ids.size ? resources : { ...resources, modes: update(resources.modes) };
	const apply = canvasBindingResolver(resources, catalog);
	const changed: number[] = [];
	const scopes = (shape: CanvasShape, inherited: Modes) => shape.variableModes ? { ...inherited, ...shape.variableModes } : inherited;
	const visit = (shape: CanvasShape, before: Modes, after: Modes): CanvasShape => {
		if (!active.has(shape)) return shape;
		let result = edits.get(shape) ?? shape;
		const oldModes = scopes(shape, before), modes = scopes(result, after);
		if ((oldModes[collectionId] ?? collection.defaultMode) !== (modes[collectionId] ?? collection.defaultMode)) {
			const resolved = apply(result, modes, oldModes);
			if (resolved !== result && !structuralEquals(result, resolved)) {
				if (plan.layout.some(key => !structuralEquals(Reflect.get(result, key), Reflect.get(resolved, key)))) changed.push(active.get(shape)!);
				result = resolved;
			}
		}
		if (result.kind === 'frame' || result.kind === 'group') {
			const children = mapCanvasSiblings(result.children, child => visit(child, oldModes, modes));
			if (children !== result.children) result = { ...result, children };
		}
		return result;
	};
	const before = resources.modes ?? {}, after = next.modes ?? {};
	const bound = mapCanvasSiblings(document.shapes, shape => visit(shape, before, after));
	const dirty = new Set(changed.length ? Array.from(store.modeLayout(base, Uint32Array.from(changed)), slot => flat[slot].id) : []);
	const shapes = dirty.size ? resolveCanvasEditLayout(bound, document.shapes, measureText, dirty) : bound;
	return documentFromShapes(shapes, { ...document, resources: next }, document.assets, { index, store, base, connectors: dirty.size ? plan.connectors : [] });
}
