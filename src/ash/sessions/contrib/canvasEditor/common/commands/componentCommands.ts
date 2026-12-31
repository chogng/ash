import { wrapLayers } from './layerCommands.js';
import { NativeBoard } from '../model/canvasNativeBoard.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { canvasBounds } from '../canvasGeometry.js';
import { offsetCanvasShape, type CanvasOverride, type CanvasShape } from '../model/canvasDocument.js';
import { flattenCanvasShapes, mapCanvasShapes } from '../model/canvasShapes.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { canLinkCanvasComponents, cloneCanvasVariant, pushCanvasOverrides, restoreCanvasMain, detachCanvasInstance, remapCanvasInstance, resetCanvasOverrides } from '../model/components.js';
import { getCanvasLibraryShapes } from '../model/canvasResources.js';

type Frame = Extract<CanvasShape, { kind: 'frame'; }>;

function isInstance(shape: CanvasShape): shape is Frame {
	return shape.kind === 'frame' && !!shape.instance;
}

/** Component operations share the document model's single commit, inheritance and undo boundary. */
export class ComponentCommands {
	constructor(private readonly model: CanvasModel) { }
	private get shapes(): readonly CanvasShape[] { return this.model.value.shapes; }
	public isLocal(id: string): boolean { return !!this.model.getShapeEntry(id); }
	private get sources(): readonly CanvasShape[] { return [...this.shapes, ...getCanvasLibraryShapes(this.model.value.resources)]; }
	private find(id: string): CanvasShape | undefined { return this.model.getShapeEntry(id)?.shape ?? flattenCanvasShapes(getCanvasLibraryShapes(this.model.value.resources)).find(shape => shape.id === id); }
	public get mains(): readonly Frame[] { return NativeBoard.get(this.shapes) ? [] : flattenCanvasShapes([...this.shapes, ...getCanvasLibraryShapes(this.model.value.resources, true)]).filter((shape): shape is Frame => shape.kind === 'frame' && shape.component?.kind === 'main'); }
	public getInstance(id: string): Frame | undefined {
		const shape = this.model.getShapeEntry(id)?.shape;
		if (shape && isInstance(shape)) return shape;
		const parent = this.model.findAncestor(id, isInstance);
		return parent?.kind === 'frame' ? parent : undefined;
	}
	public isInstanceChild(id: string): boolean { return !!this.model.findAncestor(id, isInstance); }
	public getSet(id: string): Frame | undefined {
		if (NativeBoard.get(this.shapes)) return;
		const shape = this.find(id);
		if (shape?.kind === 'frame' && shape.component?.kind === 'set') { return shape; }
		return flattenCanvasShapes(this.sources).find((shape): shape is Frame => shape.kind === 'frame' && shape.component?.kind === 'set' && shape.children.some(child => child.id === id));
	}
	public getMain(id: string): Frame | undefined {
		const instance = this.getInstance(id);
		const source = instance?.instance ? this.find(instance.instance.componentId) : this.find(id);
		return source?.kind === 'frame' && source.component?.kind === 'main' ? source : undefined;
	}
	public canCreate(ids: ReadonlySet<string>): boolean { return this.model.selectionPlan(ids).component; }
	public create(ids: ReadonlySet<string>): string | undefined {
		if (!this.canCreate(ids)) return;
		const selected = this.model.getShapeEntries(ids).map(entry => entry.shape);
		const { existing, layer } = wrapLayers(selected, 'component', undefined, localize('sessions.design.component', 'Component'));
		if (existing) this.model.replaceShape(layer);
		else this.model.editOrder(selected.map(shape => shape.id), { type: 'wrap' }, () => [layer]);
		return layer.id;
	}
	public makeInstance(source: Frame): Frame {
		const { component: _component, sourceId: _source, overrides: _overrides, comments: _comments, commentsResolved: _resolved, commentsStartedBy: _startedBy, ...frame } = source;
		return { ...frame, id: generateUuid(), instance: { componentId: source.id }, children: [] };
	}
	public createInstance(id: string): string | undefined {
		let source = this.find(id);
		if (source?.kind === 'frame' && source.component?.kind === 'set') { source = [...source.children].sort((a, b) => a.y - b.y || a.x - b.x)[0]; }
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
		this.model.replaceShape(detachCanvasInstance(instance, this.sources));
	}
	public canSwap(id: string, componentId: string): boolean {
		const instance = this.find(id); const main = this.find(componentId);
		if (instance?.kind !== 'frame' || !instance.instance || main?.kind !== 'frame' || main.component?.kind !== 'main') { return false; }
		return canLinkCanvasComponents([main], id, key => this.find(key));
	}
	public swap(id: string, componentId: string): void {
		if (!this.canSwap(id, componentId)) { return; }
		const instance = this.find(id) as Frame; const main = this.find(componentId) as Frame;
		const previous = this.getMain(id);
		const set = this.getSet(main.id);
		const inheritedSource = instance.sourceId ? this.find(instance.sourceId) : undefined;
		let updated = remapCanvasInstance(instance, main, inheritedSource?.kind === 'frame' ? inheritedSource : previous, !!set && !!previous && this.getSet(previous.id)?.id === set.id);
		if (this.isInstanceChild(id)) { updated = { ...updated, overrides: [...new Set([...(updated.overrides ?? []), 'instance' as const])] }; }
		this.model.replaceShape(updated);
	}
	public canPush(id: string): boolean { return !!this.pushEdits(id); }
	public push(id: string): void {
		const shapes = this.pushEdits(id);
		if (shapes) { this.model.applyEdit(shapes); }
	}
	private pushEdits(id: string): readonly CanvasShape[] | undefined {
		const instance = this.find(id); const main = this.getMain(id);
		if (instance?.kind !== 'frame' || !instance.instance || !main || !this.isLocal(main.id) || this.isInstanceChild(id)) { return; }
		if (this.model.findAncestor(main.id, shape => shape.kind === 'frame' && shape.component?.kind === 'main')) return;
		const updates = new Map([[main.id, pushCanvasOverrides(instance, main)], [id, resetCanvasOverrides(instance)]]);
		const shapes = mapCanvasShapes(this.shapes, shape => updates.get(shape.id) ?? shape);
		// A nested swap can be valid in an instance but recursive when pushed into
		// its definition. Check the proposed graph before crossing the history boundary.
		return canLinkCanvasComponents(shapes) ? shapes : undefined;
	}
	public restore(id: string): string | undefined {
		const instance = this.find(id);
		if (instance?.kind !== 'frame' || !instance.instance || this.find(instance.instance.componentId)) { return undefined; }
		const main = restoreCanvasMain(instance, key => this.find(key));
		this.model.applyEdit([...this.shapes, main]);
		return main.id;
	}
	public canCombine(ids: ReadonlySet<string>): boolean {
		const entries = this.model.getShapeEntries(ids);
		return entries.length > 1 && entries.every(entry => !this.model.isLocked(entry.shape.id) && entry.parent?.id === entries[0].parent?.id && entry.shape.kind === 'frame' && entry.shape.component?.kind === 'main' && !this.getSet(entry.shape.id) && !this.isInstanceChild(entry.shape.id));
	}
	public combine(ids: ReadonlySet<string>): string | undefined {
		if (!this.canCombine(ids)) { return undefined; }
		const entries = this.model.getShapeEntries(ids);
		const set = makeSet(entries.map(entry => entry.shape as Frame));
		this.model.editOrder(entries.map(entry => entry.shape.id), { type: 'wrap' }, () => [set]);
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
			let suffix = set.children.length + 1;
			const value = (): string => localize('sessions.design.variantNumber', 'Variant {0}', suffix);
			while (set.children.some(child => child.kind === 'frame' && child.component?.kind === 'main' && child.component.variant?.[property] === value())) { suffix++; }
			copy = { ...copy, x: Math.max(0, ...set.children.map(child => child.x + child.width)) + 24, y: 24, component: { kind: 'main', variant: { ...main.component.variant, [property]: value() } } };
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
		if (set?.component?.kind !== 'set' || properties.length < 1 || properties.length > 32 || new Set(properties).size !== properties.length || properties.some(name => !name.trim() || name.length > 256)) { return false; }
		const children = set.children.map(child => {
			const main = child as Frame;
			const values = main.component?.kind === 'main' ? main.component.variant ?? {} : {};
			return { ...main, component: { kind: 'main' as const, variant: Object.fromEntries(properties.map(property => [property, values[renamed?.[1] === property ? renamed[0] : property] ?? localize('sessions.design.defaultVariantValue', 'Default')])) } };
		});
		const keys = children.map(child => JSON.stringify(properties.map(property => child.component.variant[property])));
		if (new Set(keys).size !== keys.length) { return false; }
		this.model.replaceShape({ ...set, component: { kind: 'set', properties }, children });
		return true;
	}
	public setVariantValue(id: string, property: string, value: string): boolean {
		const main = this.find(id); const set = this.getSet(id);
		if (main?.kind !== 'frame' || main.component?.kind !== 'main' || set?.component?.kind !== 'set' || !set.component.properties.includes(property) || !value.trim() || value.length > 256) { return false; }
		const variant = { ...main.component.variant, [property]: value };
		if (set.children.some(child => child.id !== id && child.kind === 'frame' && child.component?.kind === 'main' && set.component?.kind === 'set' && set.component.properties.every(key => child.component?.kind === 'main' && child.component.variant?.[key] === variant[key]))) { return false; }
		this.model.replaceShape({ ...main, component: { kind: 'main', variant } });
		return true;
	}
	public selectVariant(id: string, property: string, value: string): void {
		const main = this.getMain(id); const set = main ? this.getSet(main.id) : undefined;
		if (!main || set?.component?.kind !== 'set') { return; }
		const values = main.component?.kind === 'main' ? main.component.variant : undefined;
		const candidates = set.children.filter((child): child is Frame => child.kind === 'frame' && child.component?.kind === 'main' && child.component.variant?.[property] === value);
		const score = (child: Frame): number => Object.entries(values ?? {}).filter(([key, value]) => child.component?.kind === 'main' && child.component.variant?.[key] === value).length;
		candidates.sort((a, b) => score(b) - score(a));
		if (candidates[0]) { this.swap(id, candidates[0].id); }
	}
}

function makeSet(components: readonly Frame[]): Frame {
	const bounds = canvasBounds(components);
	const property = localize('sessions.design.variantProperty', 'State');
	return { ...bounds, id: generateUuid(), name: components[0].name || localize('sessions.design.componentSet', 'Component set'), kind: 'frame', rotation: 0, fill: '#ffffff00', clip: false, width: bounds.width + 48, height: bounds.height + 48, component: { kind: 'set', properties: [property] }, children: components.map((main, index) => ({ ...offsetCanvasShape(main, 24 - bounds.x, 24 - bounds.y), component: { kind: 'main', variant: { [property]: localize('sessions.design.variantNumber', 'Variant {0}', index + 1) } } })) };
}
