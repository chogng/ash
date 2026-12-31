import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { canvasRuntime } from '../engine/canvasRuntime.js';
import { wrapSelection } from './layerCommands.js';
import { NativeBoard } from '../model/canvasNativeBoard.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { canvasBounds } from '../canvasGeometry.js';
import { offsetCanvasShape, type CanvasOverride, type CanvasShape } from '../model/canvasDocument.js';
import { CanvasFrameSet, CanvasShapeIndex, canvasSlots, flattenCanvasShapes, mapCanvasShapes } from '../model/canvasShapes.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { canvasComponentLinkChecks, cloneCanvasVariant, pushCanvasOverrides, restoreCanvasMain, detachCanvasInstance, remapCanvasInstance, resetCanvasOverrides } from '../model/components.js';
import { getCanvasLibraryShapes } from '../model/canvasResources.js';

type Frame = Extract<CanvasShape, { kind: 'frame'; }>;

function isInstance(shape: CanvasShape): shape is Frame {
	return shape.kind === 'frame' && !!shape.instance;
}

const libraryIndex = new WeakCachedFunction((shapes: readonly CanvasShape[]) => new CanvasShapeIndex(canvasSlots(shapes)));
const mainFrames = new WeakCachedFunction((shapes: readonly CanvasShape[]) =>
	(CanvasFrameSet.get(shapes)?.slots.flat ?? flattenCanvasShapes(shapes))
		.filter((shape): shape is Frame => shape.kind === 'frame' && shape.component?.kind === 'main'));

function validVariants(set: Frame['component'], mains: readonly Frame['component'][]): boolean {
	return canvasRuntime().validCanvasRecord('variants', JSON.stringify({ set, mains }));
}

/** Component operations share the document model's single commit, inheritance and undo boundary. */
export class ComponentCommands {
	constructor(private readonly model: CanvasModel) { }
	private get shapes(): readonly CanvasShape[] { return this.model.value.shapes; }
	public isLocal(id: string): boolean { return !!this.model.getShapeEntry(id); }
	private get library() { return getCanvasLibraryShapes(this.model.value.resources); }
	private entry(id: string) {
		return this.model.getShapeEntry(id) ?? libraryIndex.get(this.library).get(id);
	}
	private find(id: string): CanvasShape | undefined { return this.entry(id)?.shape; }
	public get mains(): readonly Frame[] {
		if (NativeBoard.get(this.shapes)) return [];
		const local = mainFrames.get(this.shapes);
		const enabled = getCanvasLibraryShapes(this.model.value.resources, true);
		return enabled.length ? [...local, ...mainFrames.get(enabled)] : local;
	}
	public getInstance(id: string): Frame | undefined {
		const shape = this.model.getShapeEntry(id)?.shape;
		if (shape && isInstance(shape)) return shape;
		const parent = this.model.findAncestor(id, isInstance);
		return parent?.kind === 'frame' ? parent : undefined;
	}
	public isInstanceChild(id: string): boolean { return !!this.model.findAncestor(id, isInstance); }
	public getSet(id: string): Frame | undefined {
		if (NativeBoard.get(this.shapes)) return;
		const entry = this.entry(id);
		if (entry?.shape.kind === 'frame' && entry.shape.component?.kind === 'set') return entry.shape;
		const parent = entry?.parent;
		return parent?.kind === 'frame' && parent.component?.kind === 'set' ? parent : undefined;
	}
	public getMain(id: string): Frame | undefined {
		const instance = this.getInstance(id);
		const source = instance?.instance ? this.find(instance.instance.componentId) : this.find(id);
		return source?.kind === 'frame' && source.component?.kind === 'main' ? source : undefined;
	}
	public create(ids: ReadonlySet<string>): string | undefined {
		return wrapSelection(this.model, ids, 'component', localize('sessions.design.component', 'Component'));
	}
	public makeInstance(source: Frame): Frame {
		const { component: _component, sourceId: _source, overrides: _overrides, comments: _comments, commentsResolved: _resolved, commentsStartedBy: _startedBy, ...frame } = source;
		return { ...frame, id: generateUuid(), instance: { componentId: source.id }, children: [] };
	}
	public createInstance(id: string): string | undefined {
		let source = this.find(id);
		if (source?.kind === 'frame' && source.component?.kind === 'set') {
			source = source.children.reduce<CanvasShape | undefined>((first, child) =>
				!first || child.y < first.y || child.y === first.y && child.x < first.x ? child : first, undefined);
		}
		if (source?.kind !== 'frame' || source.component?.kind !== 'main') { return undefined; }
		const anchor = this.getSet(source.id) ?? source;
		const world = this.model.getShapeEntry(anchor.id)?.world ?? { x: 40, y: 0, width: source.width, height: 0 };
		const instance = { ...this.makeInstance(source), x: world.x, y: world.y + world.height + 40 };
		this.model.applyEdit([...this.shapes, instance]);
		return instance.id;
	}
	public reset(id: string, field?: CanvasOverride): void {
		const shape = this.find(id);
		if (!shape || !this.getInstance(id)) { return; }
		this.model.replaceShape(resetCanvasOverrides(shape, field));
	}
	public detach(id: string): void {
		const instance = this.find(id);
		if (instance?.kind !== 'frame' || !instance.instance || this.isInstanceChild(id)) { return; }
		this.model.replaceShape(detachCanvasInstance(instance, [...this.shapes, ...this.library]));
	}
	public swapTargets(id: string, mains: readonly Frame[] = this.mains): readonly Frame[] {
		const instance = this.find(id);
		if (instance?.kind !== 'frame' || !instance.instance) return [];
		// A main can only reach an existing instance through its owning main.
		if (!this.model.findAncestor(id, shape => shape.kind === 'frame' && shape.component?.kind === 'main')) return mains;
		const allowed = canvasComponentLinkChecks(mains, id, key => this.find(key));
		return mains.filter((_, i) => allowed[i]);
	}
	public swap(id: string, componentId: string): void {
		const main = this.find(componentId);
		if (main?.kind !== 'frame' || main.component?.kind !== 'main' || !this.swapTargets(id, [main]).length) return;
		const instance = this.find(id) as Frame;
		const previous = this.getMain(id);
		const set = this.getSet(main.id);
		const inheritedSource = instance.sourceId ? this.find(instance.sourceId) : undefined;
		let updated = remapCanvasInstance(instance, main, inheritedSource?.kind === 'frame' ? inheritedSource : previous, !!set && !!previous && this.getSet(previous.id)?.id === set.id);
		if (this.isInstanceChild(id)) { updated = { ...updated, overrides: [...new Set([...(updated.overrides ?? []), 'instance' as const])] }; }
		this.model.replaceShape(updated);
	}
	public preparePush(id: string): (() => void) | undefined {
		const instance = this.find(id); const main = this.getMain(id);
		if (instance?.kind !== 'frame' || !instance.instance || !main || !this.isLocal(main.id) || this.isInstanceChild(id)) { return; }
		if (this.model.findAncestor(main.id, shape => shape.kind === 'frame' && shape.component?.kind === 'main')) return;
		const updates = new Map([[main.id, pushCanvasOverrides(instance, main)], [id, resetCanvasOverrides(instance)]]);
		const shapes = mapCanvasShapes(this.shapes, shape => updates.get(shape.id) ?? shape);
		// A nested swap can be valid in an instance but recursive when pushed into
		// its definition. Check the proposed graph before crossing the history boundary.
		if (canvasComponentLinkChecks(shapes).includes(0)) return;
		const version = this.model.version;
		return () => {
			if (this.model.version === version) this.model.applyEdit(shapes);
		};
	}
	public restore(id: string): string | undefined {
		const instance = this.find(id);
		if (instance?.kind !== 'frame' || !instance.instance || this.find(instance.instance.componentId)) { return undefined; }
		const main = restoreCanvasMain(instance, key => this.find(key));
		this.model.applyEdit([...this.shapes, main]);
		return main.id;
	}
	public combine(ids: ReadonlySet<string>): string | undefined {
		const { componentSet, editable } = this.model.selectionPlan(ids);
		if (!componentSet) return;
		const entries = this.model.shapeEntries;
		const mains = editable.map(slot => entries[slot].shape as Frame);
		const set = makeSet(mains);
		this.model.editOrder(mains.map(main => main.id), { type: 'wrap' }, () => [set]);
		return set.id;
	}
	public addVariant(id: string): string | undefined {
		const set = this.getSet(id);
		const source = this.find(id);
		const main = source?.kind === 'frame' && source.component?.kind === 'main' ? source : set?.children[0];
		if (main?.kind !== 'frame' || main.component?.kind !== 'main') { return undefined; }
		let copy = cloneCanvasVariant(main);
		if (set?.component?.kind === 'set') {
			const property = set.component.properties[0];
			const names = new Set<string>();
			let right = 0;
			for (const child of set.children) {
				right = Math.max(right, child.x + child.width);
				const value = child.kind === 'frame' && child.component?.kind === 'main' && child.component.variant?.[property];
				if (value) names.add(value);
			}
			let suffix = set.children.length;
			let name: string;
			do { name = localize('sessions.design.variantNumber', 'Variant {0}', ++suffix); } while (names.has(name));
			copy = { ...copy, x: right + 24, y: 24, component: { kind: 'main', variant: { ...main.component.variant, [property]: name } } };
			this.model.replaceShape({ ...set, width: copy.x + copy.width + 24, height: Math.max(set.height, copy.height + 48), children: [...set.children, copy] });
		} else {
			copy = offsetCanvasShape(copy, main.width + 24, 0);
			const container = makeSet([main, copy]);
			const parentId = this.model.getShapeEntry(main.id)?.parent?.id;
			this.model.editSiblings(parentId, shapes => shapes.map(shape => shape.id === main.id ? container : shape));
		}
		return copy.id;
	}
	public setProperties(id: string, properties: readonly string[], renamed?: readonly [string, string]): boolean {
		const set = this.getSet(id);
		if (set?.component?.kind !== 'set') return false;
		const children = set.children.map(child => {
			const main = child as Frame;
			const values = main.component?.kind === 'main' ? main.component.variant ?? {} : {};
			return { ...main, component: { kind: 'main' as const, variant: Object.fromEntries(properties.map(property => [property, values[renamed?.[1] === property ? renamed[0] : property] ?? localize('sessions.design.defaultVariantValue', 'Default')])) } };
		});
		const component = { kind: 'set' as const, properties };
		if (!validVariants(component, children.map(child => child.component))) return false;
		this.model.replaceShape({ ...set, component, children });
		return true;
	}
	public setVariantValue(id: string, property: string, value: string): boolean {
		const main = this.find(id); const set = this.getSet(id);
		if (main?.kind !== 'frame' || main.component?.kind !== 'main' || set?.component?.kind !== 'set') return false;
		const component = { kind: 'main' as const, variant: { ...main.component.variant, [property]: value } };
		const mains = set.children.map(child => child.id === id ? component : (child as Frame).component);
		if (!validVariants(set.component, mains)) return false;
		this.model.replaceShape({ ...main, component });
		return true;
	}
	public selectVariant(id: string, property: string, value: string): void {
		const main = this.getMain(id); const set = main ? this.getSet(main.id) : undefined;
		if (!main || set?.component?.kind !== 'set') { return; }
		const variants = set.children.map(child => child.kind === 'frame' && child.component?.kind === 'main' ? child.component.variant : undefined);
		const index: number | null = JSON.parse(canvasRuntime().layerCommand(JSON.stringify({
			type: 'matchVariant', current: main.component?.kind === 'main' ? main.component.variant : {}, variants, property, value,
		})));
		if (index !== null) this.swap(id, set.children[index].id);
	}
}

function makeSet(components: readonly Frame[]): Frame {
	const bounds = canvasBounds(components);
	const property = localize('sessions.design.variantProperty', 'State');
	return { ...bounds, id: generateUuid(), name: components[0].name || localize('sessions.design.componentSet', 'Component set'), kind: 'frame', rotation: 0, fill: '#ffffff00', clip: false, width: bounds.width + 48, height: bounds.height + 48, component: { kind: 'set', properties: [property] }, children: components.map((main, index) => ({ ...offsetCanvasShape(main, 24 - bounds.x, 24 - bounds.y), component: { kind: 'main', variant: { [property]: localize('sessions.design.variantNumber', 'Variant {0}', index + 1) } } })) };
}
