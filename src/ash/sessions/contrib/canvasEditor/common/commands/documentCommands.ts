import { createLayer, transformLayers, wrapLayers } from './layerCommands.js';
import { formatCanvasText, type CanvasTextToggle, replaceCanvasText, type CanvasTextRun, type CanvasTextShape, type CanvasTextStyle, updateCanvasText } from '../model/canvasText.js';
import { defaultInteractionTransition, canvasObjectLink, canvasLinkAction } from '../model/canvasInteractions.js';
import { VectorCommands, flattenCanvasVector } from './vectorCommands.js';
import { isCanvasVector, type CanvasBooleanOperation, type CanvasPathContour } from '../model/canvasVector.js';
import { canvasRuntime, canvasInput } from '../engine/canvasRuntime.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { type CanvasFrame, type CanvasPoint } from '../canvasGeometry.js';
import { withManualCanvasSize } from '../model/layout.js';
import { offsetCanvasShape, translateCanvasMotion, type CanvasAsset, type CanvasShape } from '../model/canvasDocument.js';
import { flattenCanvasShapes, mapCanvasShapes } from '../model/canvasShapes.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { ResourceCommands } from './resourceCommands.js';
import { ComponentCommands } from './componentCommands.js';

/** Every document edit reaches the same atomic history boundary. */
export class DocumentCommands {
	public readonly components: ComponentCommands;
	public readonly vector: VectorCommands;
	public readonly resources: ResourceCommands;
	constructor(readonly model: CanvasModel, private readonly getTargetFrame?: () => string | undefined) {
		this.vector = new VectorCommands(this);
		this.components = new ComponentCommands(model);
		this.resources = new ResourceCommands(model);
	}

	public setBackground(background: string): void { this.model.setBackground(background); }

	public addShape(kind: 'rectangle' | 'ellipse' | 'text' | 'path', center: CanvasPoint, text = ''): string {
		const shape = createLayer(kind, center, text);
		this.insertShape(shape);
		return shape.id;
	}

	public updateShape(shape: CanvasShape): void { this.updateShapes([shape]); }

	public getTextShape(id: string): CanvasTextShape | undefined {
		const shape = this.model.getShapeEntry(id)?.shape;
		return shape?.kind === 'text' ? shape : undefined;
	}

	private editText(id: string, update: (shape: CanvasTextShape) => CanvasTextShape, undoGroup?: object): void {
		const shape = this.getTextShape(id);
		if (shape && !this.model.isLocked(id)) this.model.replaceShape(update(shape), undefined, undoGroup);
	}

	public replaceText(id: string, start: number, end: number, text: string, style?: CanvasTextStyle, undoGroup?: object, runs?: readonly CanvasTextRun[]): void {
		this.editText(id, shape => replaceCanvasText(shape, start, end, text, style, runs), undoGroup);
	}

	public toggleTextFormat(id: string, start: number, end: number, format: CanvasTextToggle): void {
		this.editText(id, shape => formatCanvasText(shape, start, end, format));
	}

	public formatText(id: string, start: number, end: number, style: CanvasTextStyle, styleId?: string): void {
		this.editText(id, shape => formatCanvasText(shape, start, end, style, styleId));
	}

	public setObjectLink(shape: CanvasShape, href: string | undefined): void {
		const link = canvasObjectLink(shape);
		if (!link || link.href === href || shape.locked) return;
		const action = href === undefined ? undefined : canvasLinkAction(href);
		if (href !== undefined && !action) return;
		const input = { type: 'link', interactions: shape.interactions ?? [], action, id: generateUuid(), transition: defaultInteractionTransition };
		const interactions = JSON.parse(canvasRuntime().layerCommand(canvasInput(input)));
		this.updateShape({ ...shape, interactions: interactions.length ? interactions : undefined });
	}

	public insertShape(shape: CanvasShape, assets: readonly CanvasAsset[] = this.model.value.assets): void {
		const frame = shape.kind === 'frame' ? undefined : this.model.insertionFrame(shape, this.getTargetFrame?.());
		if (frame?.shape.kind !== 'frame') { this.model.applyEdit([...this.model.value.shapes, shape], assets); return; }
		if (this.model.isLocked(frame.shape.id)) return;
		const [child] = transformLayers([shape], frame.parentScale, undefined, frame.world, true);
		this.model.replaceShape({ ...frame.shape, children: [...frame.shape.children, child] }, assets);
	}

	public addFrame(center: CanvasPoint): string {
		const frame = createLayer('frame', center);
		this.insertShape(frame);
		return frame.id;
	}

	public updateShapes(shapes: readonly CanvasShape[], assets?: readonly CanvasAsset[], undoGroup?: object): void {
		const update = (current: CanvasShape, shape = current): CanvasShape | undefined => {
			if (current.locked && shape.locked) return undefined;
			if (shape.kind === 'text' && current.kind === 'text' && shape.text !== current.text && shape.textRuns === current.textRuns) {
				shape = { ...shape, textRuns: updateCanvasText(current, shape.text).textRuns };
			}
			// Moving the base object carries its animation. Editing keyframes supplies a new motion value.
			return shape !== current && shape.motion && shape.motion === current.motion
				? { ...shape, motion: translateCanvasMotion(shape.motion, current, shape) } : shape;
		};
		if (shapes.length === 1) {
			const [shape] = shapes;
			const current = this.model.getShapeEntry(shape.id)?.shape;
			if (!current || this.model.isLocked(shape.id, false)) return;
			const next = update(current, shape);
			if (next) this.model.replaceShape(next, assets, undoGroup);
			return;
		}
		const updates = new Map(shapes.map(shape => [shape.id, shape]));
		this.model.applyEdit(mapCanvasShapes(this.model.value.shapes, current => update(current, updates.get(current.id))), assets, undefined, undoGroup);
	}

	public updateGeometry(shape: CanvasShape, field: keyof CanvasFrame, value: number): void {
		let updated = { ...shape, [field]: value };
		if (field === 'width' || field === 'height') {
			updated = withManualCanvasSize(updated, field);
		}
		this.updateShape(updated);
	}

	private selectedEntries(ids: ReadonlySet<string>) {
		return this.model.selectionPlan(ids).editable.map(slot => this.model.shapeEntries[slot]);
	}

	/** Allocate IDs before copying so a whole subtree can be inserted with other changes in one edit. */
	public createObjectCloner(shapes: readonly CanvasShape[], offset: CanvasPoint) {
		const sources = shapes.filter(shape => !(shape.kind === 'frame' && shape.component?.kind === 'main'));
		const layers = flattenCanvasShapes(sources);
		const ids = Object.fromEntries(layers.map(shape => [shape.id, generateUuid()]));
		const links = layers.flatMap(shape => {
			const textRuns = shape.kind === 'text' && shape.textRuns?.some(run => run.style.textLink) ? shape.textRuns : undefined;
			const connector = shape.kind === 'path' ? shape.connector : undefined;
			const scene = shape.kind === 'frame' ? shape.scene : undefined;
			return shape.interactions || textRuns || connector || scene ? [{ id: shape.id, interactions: shape.interactions, textRuns, connector, scene }] : [];
		});
		const remapped = new Map<string, Partial<CanvasShape>>();
		if (links.length) {
			const records: typeof links = JSON.parse(canvasRuntime().copyLinks(canvasInput(links), canvasInput(ids)));
			for (const record of records) remapped.set(record.id, { ...record, ...('connector' in record && { connector: record.connector ?? undefined }) });
		}
		const clone = (shape: CanvasShape): CanvasShape => {
			const { comments: _comments, commentsResolved: _resolved, commentsStartedBy: _startedBy, ...source } = shape;
			return { ...source, ...remapped.get(shape.id), id: ids[shape.id], ...('children' in shape && { children: shape.children.map(clone) }) } as CanvasShape;
		};
		return (shape: CanvasShape): CanvasShape => {
			const copy = shape.kind === 'frame' && shape.component?.kind === 'main' ? this.components.makeInstance(shape) : clone(shape);
			return offsetCanvasShape(copy, offset.x, offset.y);
		};
	}

	/** Size variants are independent root frames, separate from component variants. */
	public sizeVariantFrame(ids: ReadonlySet<string>): Extract<CanvasShape, { kind: 'frame'; }> | undefined {
		const plan = this.model.selectionPlan(ids);
		const frame = plan.sizes && this.model.shapeEntries[plan.editable[0]].shape;
		return frame && frame.kind === 'frame' ? frame : undefined;
	}

	public createSizeVariants(ids: ReadonlySet<string>, sizes: readonly Pick<CanvasFrame, 'width' | 'height'>[]): readonly string[] {
		const frame = this.sizeVariantFrame(ids);
		if (!frame || !sizes.length) return [];
		const { shapes } = this.model.value;
		const placements = this.model.variantFrames(frame.id, sizes);
		const variants: CanvasShape[] = [];
		for (const [index, { width, height }] of sizes.entries()) {
			const [dx, x, y, contentWidth, contentHeight] = placements[index];
			const copy = this.createObjectCloner([frame], { x: dx, y: 0 })(frame);
			if (copy.kind !== 'frame') return [];
			const children: CanvasShape[] = copy.children.length ? [{
				id: generateUuid(), kind: 'group', x, y,
				width: contentWidth, height: contentHeight, rotation: 0, fill: frame.fill,
				contentWidth: frame.width, contentHeight: frame.height, children: copy.children,
			}] : [];
			variants.push({ ...copy, width, height, children, autoLayout: undefined, sizeLimits: undefined, sizing: undefined });
		}
		this.model.applyEdit([...shapes, ...variants]);
		return variants.map(variant => variant.id);
	}

	/** Replacement keeps the original layer position and is one undoable edit. */
	public pasteObjects(parentId: string | undefined, sources: readonly CanvasShape[], offset: CanvasPoint, replace: readonly CanvasShape[]): string[] {
		if (!sources.length || (parentId && (this.model.isLocked(parentId) || this.components.getInstance(parentId))) || replace.some(shape => this.model.isLocked(shape.id) || this.components.isInstanceChild(shape.id))) return [];
		const clone = this.createObjectCloner(sources, offset);
		const copies = sources.map(source => ({ ...clone(source), locked: undefined }));
		this.model.editOrder(replace.map(shape => shape.id), { type: 'replace', parent: parentId }, () => copies);
		return copies.map(copy => copy.id);
	}

	/** Place a root frame in one history step, leaving unrelated layers in their slots. */
	public placeFrame(id: string, targetId: string, side: 'before' | 'after', copy = false): string | undefined {
		const { shapes } = this.model.value;
		const frames = shapes.filter(shape => shape.kind === 'frame');
		const source = frames.findIndex(frame => frame.id === id);
		const target = frames.findIndex(frame => frame.id === targetId);
		if (source < 0 || target < 0 || this.model.isLocked(id)) return;
		const frame = frames[source];
		const clone = copy && this.createObjectCloner([frame], { x: 20, y: 20 })(frame);
		const changed = this.model.editOrder([id], { type: 'place', target: targetId, after: side === 'after', copy }, () => clone ? [clone] : []);
		return changed ? clone ? clone.id : id : undefined;
	}

	public duplicate(ids: ReadonlySet<string>): readonly string[] {
		const { variant, copies: slots } = this.model.selectionPlan(ids);
		if (variant !== null) {
			const id = this.components.addVariant(this.model.shapeEntries[variant].shape.id);
			return id ? [id] : [];
		}
		const sources = slots.map(slot => this.model.shapeEntries[slot].shape);
		const copies: string[] = [];
		const clone = this.createObjectCloner(sources, { x: 20, y: 20 });
		this.model.editOrder(sources.map(shape => shape.id), { type: 'duplicate' }, original => {
			const copy = clone(original!);
			copies.push(copy.id);
			return [copy];
		});
		return copies;
	}

	public reorder(ids: ReadonlySet<string>, order: 'front' | 'back' | 'forward' | 'backward'): void {
		const selected = this.selectedEntries(ids);
		this.model.editOrder(selected.map(entry => entry.shape.id), { type: order });
	}

	public canArrange(ids: ReadonlySet<string>, minimum = 1): boolean {
		const plan = this.model.selectionPlan(ids);
		return plan.editable.length >= minimum && (minimum === 1 ? plan.align : plan.distribute);
	}

	public align(ids: ReadonlySet<string>, axis: 'horizontal' | 'vertical', alignment: 'start' | 'center' | 'end'): void {
		if (!this.canArrange(ids)) { return; }
		const entries = this.selectedEntries(ids);
		const shapes = entries.map(entry => entry.shape);
		if (this.model.selectionPlan(ids).grid) {
			this.updateShapes(shapes.map(shape => ({ ...shape, gridCell: { ...shape.gridCell, [axis]: alignment } })));
			return;
		}
		this.arrange(shapes, axis, alignment);
	}

	public distribute(ids: ReadonlySet<string>, axis: 'horizontal' | 'vertical'): void {
		if (this.canArrange(ids, 3)) this.arrange(this.selectedEntries(ids).map(entry => entry.shape), axis);
	}

	private arrange(shapes: readonly CanvasShape[], axis: 'horizontal' | 'vertical', alignment?: 'start' | 'center' | 'end'): void {
		const positions = this.model.arrange(shapes.map(shape => shape.id), axis, alignment);
		const position = axis === 'horizontal' ? 'x' : 'y';
		this.updateShapes(shapes.map((shape, i) => ({ ...shape, [position]: positions[i] })));
	}

	public canAddAutoLayout(ids: ReadonlySet<string>): boolean { return this.model.selectionPlan(ids).layout; }

	public addAutoLayout(ids: ReadonlySet<string>): string | undefined {
		if (!this.canAddAutoLayout(ids)) return;
		const children = this.selectedEntries(ids).map(entry => entry.shape);
		const { existing, layer } = wrapLayers(children, 'layout');
		if (existing) this.updateShape(layer);
		else this.model.editOrder(children.map(shape => shape.id), { type: 'wrap' }, () => [layer]);
		return layer.id;
	}

	public canGroup(ids: ReadonlySet<string>): boolean { return this.model.selectionPlan(ids).group; }
	public canCombine(ids: ReadonlySet<string>): boolean { return this.model.selectionPlan(ids).combine; }

	public group(ids: ReadonlySet<string>, booleanOperation?: CanvasBooleanOperation): string | undefined { return this.combine(ids, booleanOperation); }

	public flatten(ids: ReadonlySet<string>, contours: (shape: CanvasShape) => readonly CanvasPathContour[], converted?: ReadonlyMap<string, CanvasShape>): string | undefined {
		if (!this.canGroup(ids) || (converted ? [...ids].some(id => !converted.get(id) || !isCanvasVector(converted.get(id)!)) : !this.canCombine(ids))) { return undefined; }
		return this.combine(ids, 'union', contours, converted);
	}

	private combine(ids: ReadonlySet<string>, booleanOperation?: CanvasBooleanOperation, contours?: (shape: CanvasShape) => readonly CanvasPathContour[], converted?: ReadonlyMap<string, CanvasShape>): string | undefined {
		if (!this.canGroup(ids) || (booleanOperation && !converted && !this.canCombine(ids))) { return undefined; }
		const entries = this.model.getShapeEntries(ids);
		const children = entries.map(entry => converted?.get(entry.shape.id) ?? entry.shape);
		const { layer: group } = wrapLayers(children, 'group', booleanOperation);
		const paths = contours?.(group);
		if (paths && !paths.length) { return undefined; }
		const combined = paths ? flattenCanvasVector(group, paths) : group;
		this.model.editOrder(children.map(shape => shape.id), { type: 'wrap' }, () => [combined]);
		return group.id;
	}

	public scaleObjects(shapes: readonly CanvasShape[], scale: number): void {
		if (!shapes.length || !Number.isFinite(scale) || scale <= 0 || scale === 1) return;
		this.updateShapes(transformLayers(shapes, scale));
	}

	public ungroup(id: string): readonly string[] {
		const entry = this.model.getShapeEntry(id);
		const group = entry?.shape;
		if (group?.kind !== 'group' || !this.model.selectionPlan(new Set([id])).ungroup) return [];
		const children = transformLayers(group.children, group.width / group.contentWidth, undefined, group);
		this.model.editOrder([id], { type: 'replace', parent: entry!.parent?.id }, () => children);
		return children.map(child => child.id);
	}

	public removeShapes(ids: ReadonlySet<string>): void {
		const edits = this.selectedEntries(ids)
			.map(entry => ({ type: 'remove' as const, id: entry.shape.id }));
		if (!edits.length) return;
		using write = this.model.prepareToolEdit(this.model.version, this.model.value.mode, edits, new Map());
		this.model.commitEdit(write);
	}
}

export function scaleObject(shape: CanvasShape, scale: number, center: CanvasPoint = { x: 0, y: 0 }): CanvasShape {
	return transformLayers([shape], scale, center)[0];
}
