import { VectorCommands, flattenCanvasVector } from './vectorCommands.js';
import { isCanvasVector, type CanvasBooleanOperation, type CanvasPathContour } from '../model/canvasVector.js';
import { TextCommands } from './textCommands.js';
import { updateCanvasText, scaleCanvasText } from '../model/canvasText.js';
import { mapInteractionActions } from '../model/canvasInteractions.js';
import { cloneSceneChart } from '../model/canvasSceneChart.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { canvasBounds, type CanvasFrame, toCanvasLocal, type CanvasPoint } from '../../../canvas/common/canvasGeometry.js';
import { getCanvasShapeEntries } from '../model/hitTest.js';
import { withManualCanvasSize } from '../model/layout.js';
import { flattenCanvasShapes, translateCanvasMotion, type CanvasAsset, type CanvasAutoLayout, type CanvasShape, type CanvasShapeGeometry } from '../model/canvasDocument.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { ResourceCommands } from './resourceCommands.js';
import { ComponentCommands } from './componentCommands.js';

/** Every document edit reaches the same atomic history boundary. */
export class DocumentCommands {
	public readonly components: ComponentCommands;
	public readonly text: TextCommands;
	public readonly vector: VectorCommands;
	public readonly resources: ResourceCommands;
	constructor(private readonly model: CanvasModel, private readonly getTargetFrame?: () => string | undefined) {
		this.vector = new VectorCommands(model);
		this.text = new TextCommands(model);
		this.components = new ComponentCommands(model);
		this.resources = new ResourceCommands(model);
	}

	public setBackground(background: string): void { this.model.setBackground(background); }

	public addShape(kind: 'rectangle' | 'ellipse' | 'text' | 'path', center: CanvasPoint, text = ''): string {
		const geometry: CanvasShapeGeometry = { id: generateUuid(), x: center.x - 60, y: center.y - 40, width: 120, height: 80, rotation: 0, fill: '#808080' };
		let shape: CanvasShape;
		if (kind === 'text') {
			shape = { ...geometry, kind, x: center.x - 120, width: 240, text, fontSize: 24, textAutoResize: 'width' };
		} else if (kind === 'path') {
			shape = {
				...geometry, kind, closed: false, strokeWidth: 2, nodes: [
					{ x: 0, y: 0.5, incoming: { x: 0, y: 0.5 }, outgoing: { x: 0.25, y: 0 } },
					{ x: 1, y: 0.5, incoming: { x: 0.75, y: 1 }, outgoing: { x: 1, y: 0.5 } },
				]
			};
		} else { shape = { ...geometry, kind }; }
		this.insertShape(shape);
		return shape.id;
	}

	public updateShape(shape: CanvasShape): void { this.updateShapes([shape]); }

	public insertShape(shape: CanvasShape, assets: readonly CanvasAsset[] = this.model.value.assets): void {
		const target = this.getTargetFrame?.();
		const center = { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
		const frame = shape.kind === 'frame' ? undefined : getCanvasShapeEntries(this.model.value.shapes).filter(entry => entry.shape.kind === 'frame' && !entry.shape.instance && entry.shape.component?.kind !== 'set' && !this.components.isInstanceChild(entry.shape.id)).reverse().find(entry => {
			if (target) { return entry.shape.id === target; }
			const point = toCanvasLocal(entry.world, center);
			return point.x >= 0 && point.y >= 0 && point.x <= entry.world.width && point.y <= entry.world.height;
		});
		if (!frame) { this.model.applyEdit([...this.model.value.shapes, shape], assets); return; }
		const position = toCanvasLocal(frame.world, center);
		const scale = frame.world.width / frame.shape.width;
		let child = { ...shape, x: (position.x - shape.width / 2) / scale, y: (position.y - shape.height / 2) / scale, width: shape.width / scale, height: shape.height / scale, rotation: shape.rotation - frame.world.rotation };
		if (child.kind === 'text') { child = scaleCanvasText(child, 1 / scale); }
		if (child.kind === 'path') { child = { ...child, strokeWidth: child.strokeWidth / scale }; }
		if (shape.motion) {
			child.motion = {
				...shape.motion, keyframes: shape.motion.keyframes.map(keyframe => {
					const position = toCanvasLocal(frame.world, { x: keyframe.x + shape.width / 2, y: keyframe.y + shape.height / 2 });
					return { ...keyframe, x: (position.x - shape.width / 2) / scale, y: (position.y - shape.height / 2) / scale, rotation: keyframe.rotation - frame.world.rotation };
				})
			};
		}
		const insert = (current: CanvasShape): CanvasShape => {
			if (current.id === frame.shape.id && current.kind === 'frame') { return { ...current, children: [...current.children, child] }; }
			return current.kind === 'frame' || current.kind === 'group' ? { ...current, children: current.children.map(insert) } : current;
		};
		this.model.applyEdit(this.model.value.shapes.map(insert), assets);
	}

	public addFrame(center: CanvasPoint): string {
		const frame: CanvasShape = { id: generateUuid(), kind: 'frame', x: center.x - 320, y: center.y - 240, width: 640, height: 480, rotation: 0, fill: '#ffffff', clip: true, children: [] };
		this.insertShape(frame);
		return frame.id;
	}

	public updateShapes(shapes: readonly CanvasShape[], assets?: readonly CanvasAsset[], undoGroup?: object): void {
		const updates = new Map(shapes.map(shape => [shape.id, shape]));
		const update = (current: CanvasShape): CanvasShape => {
			let shape = updates.get(current.id) ?? current;
			if (current.locked && shape.locked) return current;
			if (shape.kind === 'text' && current.kind === 'text' && shape.text !== current.text && shape.textRuns === current.textRuns) { shape = { ...shape, textRuns: updateCanvasText(current, shape.text).textRuns }; }
			if (shape.kind === 'frame' || shape.kind === 'group') { shape = { ...shape, children: shape.children.map(update) }; }
			// Moving the base object carries its animation; editing keyframes supplies a new motion value.
			if (shape.motion && shape.motion === current.motion) {
				return { ...shape, motion: translateCanvasMotion(shape.motion, current, shape) };
			}
			return shape;
		};
		this.model.applyEdit(this.model.value.shapes.map(update), assets, undefined, undoGroup);
	}

	public updateGeometry(shape: CanvasShape, field: keyof CanvasFrame, value: number): void {
		let updated = { ...shape, [field]: value };
		if (field === 'width' || field === 'height') {
			updated = withManualCanvasSize(updated, field);
		}
		if (shape.kind === 'group' && (field === 'width' || field === 'height')) {
			// The file format represents rotation and uniform group scale, so resizing keeps its aspect ratio.
			updated = { ...updated, width: value * (field === 'height' ? shape.contentWidth / shape.contentHeight : 1), height: value * (field === 'width' ? shape.contentHeight / shape.contentWidth : 1) };
		}
		this.updateShape(updated);
	}

	/** Root selections exclude descendants so a selected subtree is never edited twice. */
	private selectedEntries(ids: ReadonlySet<string>) {
		return getCanvasShapeEntries(this.model.value.shapes).filter(entry => !entry.shape.locked && ids.has(entry.shape.id) && !entry.ancestors.some(id => ids.has(id)));
	}

	/** Allocate IDs before copying so a whole subtree can be inserted with other changes in one edit. */
	public createObjectCloner(shapes: readonly CanvasShape[], offset: CanvasPoint) {
		const sources = shapes.filter(shape => !(shape.kind === 'frame' && shape.component?.kind === 'main'));
		const cloneIds = new Map(flattenCanvasShapes(sources).map(shape => [shape.id, generateUuid()]));
		const clone = (shape: CanvasShape): CanvasShape => {
			// A review thread belongs to its original object, even when duplicating its parent.
			const { comments: _comments, commentsResolved: _resolved, commentsStartedBy: _startedBy, ...source } = shape;
			const copy = { ...source, id: cloneIds.get(shape.id)!, ...(shape.interactions ? { interactions: shape.interactions.map(interaction => ({ ...interaction, actions: mapInteractionActions(interaction.actions, action => ({ ...action, ...(action.destination ? { destination: cloneIds.get(action.destination) ?? action.destination } : {}) })) })) } : {}) };
			if (copy.kind === 'path' && copy.connector) {
				const from = cloneIds.get(copy.connector.from), to = cloneIds.get(copy.connector.to);
				// A copied wire without its objects is an independent, editable path.
				return { ...copy, connector: from && to ? { from, to } : undefined };
			}
			if (copy.kind === 'frame' && copy.scene) {
				const { portrait, chart } = copy.scene;
				const scene = {
					...copy.scene,
					...(chart && { chart: cloneSceneChart(chart, cloneIds) }),
					...(portrait && { portrait: portrait.map(item => ({ ...item, id: cloneIds.get(item.id) ?? item.id })) }),
				};
				return { ...copy, scene, children: copy.children.map(clone) };
			}
			return copy.kind === 'frame' || copy.kind === 'group' ? { ...copy, children: copy.children.map(clone) } : copy;
		};
		const translate = (point: CanvasPoint) => ({ x: point.x + offset.x, y: point.y + offset.y });
		return (shape: CanvasShape): CanvasShape => {
			const copy = shape.kind === 'frame' && shape.component?.kind === 'main' ? this.components.makeInstance(shape) : clone(shape);
			return {
				...copy, ...translate(copy),
				...(copy.motion ? { motion: { ...copy.motion, keyframes: copy.motion.keyframes.map(frame => ({ ...frame, ...translate(frame) })) } } : {}),
			};
		};
	}

	/** Replacement keeps the original layer position and is one undoable edit. */
	public pasteObjects(parentId: string, sources: readonly CanvasShape[], offset: CanvasPoint, replace: readonly CanvasShape[]): string[] {
		if (!sources.length || replace.some(shape => shape.locked || this.components.isInstanceChild(shape.id))) return [];
		const clone = this.createObjectCloner(sources, offset);
		const copies = sources.map(source => ({ ...clone(source), locked: undefined }));
		const replaced = new Set(replace.map(shape => shape.id));
		this.editSiblings(parentId, siblings => {
			if (!replace.length) return [...siblings, ...copies];
			return siblings.flatMap<CanvasShape>(shape => shape.id === replace[0].id ? copies : replaced.has(shape.id) ? [] : [shape]);
		});
		return copies.map(copy => copy.id);
	}

	/** Place a root frame in one history step, leaving unrelated layers in their slots. */
	public placeFrame(id: string, targetId: string, side: 'before' | 'after', copy = false): string | undefined {
		const { shapes } = this.model.value;
		const frames = shapes.filter(shape => shape.kind === 'frame');
		const source = frames.findIndex(frame => frame.id === id);
		const target = frames.findIndex(frame => frame.id === targetId);
		if (source < 0 || target < 0) return;
		const gap = target + (side === 'after' ? 1 : 0);
		const frame = frames[source];
		if (copy) {
			const clone = this.createObjectCloner([frame], { x: 20, y: 20 })(frame);
			const next = [...shapes];
			next.splice(shapes.indexOf(frames[target]) + (side === 'after' ? 1 : 0), 0, clone);
			this.model.applyEdit(next);
			return clone.id;
		}
		const destination = gap > source ? gap - 1 : gap;
		if (source === destination) return;
		frames.splice(source, 1);
		frames.splice(destination, 0, frame);
		let index = 0;
		this.model.applyEdit(shapes.map(shape => shape.kind === 'frame' ? frames[index++] : shape));
		return id;
	}

	public duplicate(ids: ReadonlySet<string>): readonly string[] {
		const entries = this.selectedEntries(ids);
		if (entries.length === 1 && entries[0].parent?.kind === 'frame' && entries[0].parent.component?.kind === 'set') {
			const id = this.components.addVariant(entries[0].shape.id);
			return id ? [id] : [];
		}
		const sources = entries.filter(entry => !this.components.isInstanceChild(entry.shape.id) && (entry.parent?.kind !== 'frame' || entry.parent.component?.kind !== 'set')).map(entry => entry.shape);
		const selected = new Set(sources.map(shape => shape.id));
		const copies: string[] = [];
		const clone = this.createObjectCloner(sources, { x: 20, y: 20 });
		const duplicate = (shapes: readonly CanvasShape[]): readonly CanvasShape[] => shapes.flatMap<CanvasShape>(shape => {
			if (selected.has(shape.id)) {
				const copy = clone(shape);
				copies.push(copy.id);
				return [shape, copy];
			}
			return [shape.kind === 'frame' ? { ...shape, children: duplicate(shape.children) } : shape];
		});
		this.model.applyEdit(duplicate(this.model.value.shapes));
		return copies;
	}

	public reorder(ids: ReadonlySet<string>, order: 'front' | 'back' | 'forward' | 'backward'): void {
		const selected = new Set(this.selectedEntries(ids).filter(entry => !this.components.isInstanceChild(entry.shape.id)).map(entry => entry.shape.id));
		const reorder = (shapes: readonly CanvasShape[]): readonly CanvasShape[] => {
			const result = shapes.map(shape => shape.kind === 'frame' && !selected.has(shape.id) ? { ...shape, children: reorder(shape.children) } : shape);
			if (order === 'front') { return [...result.filter(shape => !selected.has(shape.id)), ...result.filter(shape => selected.has(shape.id))]; }
			if (order === 'back') { return [...result.filter(shape => selected.has(shape.id)), ...result.filter(shape => !selected.has(shape.id))]; }
			if (order === 'forward') {
				for (let index = result.length - 2; index >= 0; index--) {
					if (selected.has(result[index].id) && !selected.has(result[index + 1].id)) { [result[index], result[index + 1]] = [result[index + 1], result[index]]; }
				}
			} else {
				for (let index = 1; index < result.length; index++) {
					if (selected.has(result[index].id) && !selected.has(result[index - 1].id)) { [result[index], result[index - 1]] = [result[index - 1], result[index]]; }
				}
			}
			return result;
		};
		this.model.applyEdit(reorder(this.model.value.shapes));
	}

	public canArrange(ids: ReadonlySet<string>, minimum = 1): boolean {
		const entries = this.selectedEntries(ids);
		const layout = entries[0]?.parent?.kind === 'frame' ? entries[0].parent.autoLayout : undefined;
		return entries.length >= minimum && entries.every(entry => entry.parent?.id === entries[0].parent?.id && !this.components.isInstanceChild(entry.shape.id)) && (!layout || entries.every(entry => entry.shape.layoutPositioning === 'absolute') || (minimum === 1 && layout?.direction === 'grid')) && (entries.length > 1 || !!entries[0].parent);
	}

	public align(ids: ReadonlySet<string>, axis: 'horizontal' | 'vertical', alignment: 'start' | 'center' | 'end'): void {
		if (!this.canArrange(ids)) { return; }
		const entries = this.selectedEntries(ids);
		const shapes = entries.map(entry => entry.shape);
		if (entries[0].parent?.kind === 'frame' && entries[0].parent.autoLayout?.direction === 'grid' && entries.some(entry => entry.shape.layoutPositioning !== 'absolute')) {
			this.updateShapes(shapes.map(shape => ({ ...shape, gridCell: { ...shape.gridCell, [axis]: alignment } })));
			return;
		}
		const parent = entries[0].parent;
		const bounds = shapes.length === 1 ? { x: 0, y: 0, width: parent?.kind === 'group' ? parent.contentWidth : parent!.width, height: parent?.kind === 'group' ? parent.contentHeight : parent!.height } : canvasBounds(shapes);
		const position = axis === 'horizontal' ? 'x' : 'y';
		const size = axis === 'horizontal' ? 'width' : 'height';
		const fraction = alignment === 'center' ? 0.5 : alignment === 'end' ? 1 : 0;
		this.updateShapes(shapes.map(shape => {
			const box = canvasBounds([shape]);
			return { ...shape, [position]: shape[position] + bounds[position] + bounds[size] * fraction - box[position] - box[size] * fraction };
		}));
	}

	public distribute(ids: ReadonlySet<string>, axis: 'horizontal' | 'vertical'): void {
		if (!this.canArrange(ids, 3)) { return; }
		const position = axis === 'horizontal' ? 'x' : 'y';
		const size = axis === 'horizontal' ? 'width' : 'height';
		const shapes = this.selectedEntries(ids).map(entry => ({ shape: entry.shape, bounds: canvasBounds([entry.shape]) })).sort((a, b) => a.bounds[position] - b.bounds[position]);
		const first = shapes[0].bounds;
		const last = shapes.at(-1)!.bounds;
		const gap = (last[position] + last[size] - first[position] - shapes.reduce((sum, item) => sum + item.bounds[size], 0)) / (shapes.length - 1);
		let cursor = first[position];
		this.updateShapes(shapes.map(({ shape, bounds }) => {
			const updated = { ...shape, [position]: shape[position] + cursor - bounds[position] };
			cursor += bounds[size] + gap;
			return updated;
		}));
	}

	public canAddAutoLayout(ids: ReadonlySet<string>): boolean {
		const entries = this.selectedEntries(ids);
		return entries.length > 0 && entries.every(entry => entry.parent?.id === entries[0].parent?.id && !this.components.isInstanceChild(entry.shape.id) && (entry.parent?.kind !== 'frame' || entry.parent.component?.kind !== 'set') && !(entry.shape.kind === 'frame' && entry.shape.component?.kind === 'set'));
	}

	public addAutoLayout(ids: ReadonlySet<string>): string | undefined {
		if (!this.canAddAutoLayout(ids)) { return undefined; }
		const entries = this.selectedEntries(ids);
		const children = entries.map(entry => entry.shape);
		const layout: CanvasAutoLayout = { direction: 'horizontal', gap: 12, padding: { top: 12, right: 12, bottom: 12, left: 12 }, align: 'start', justify: 'start', width: 'hug', height: 'hug' };
		if (children.length === 1 && children[0].kind === 'frame') {
			const frame = children[0];
			this.updateShape({ ...frame, autoLayout: frame.autoLayout ?? { ...layout, width: 'fixed', height: 'fixed' } });
			return frame.id;
		}
		const bounds = canvasBounds(children);
		const id = generateUuid();
		const frame: CanvasShape = {
			...bounds, id, kind: 'frame', rotation: 0, fill: '#ffffff00', clip: false, autoLayout: layout,
			children: children.map(shape => ({ ...shape, x: shape.x - bounds.x, y: shape.y - bounds.y, ...(shape.motion ? { motion: { ...shape.motion, keyframes: shape.motion.keyframes.map(keyframe => ({ ...keyframe, x: keyframe.x - bounds.x, y: keyframe.y - bounds.y })) } } : {}) })),
		};
		const selected = new Set(children.map(shape => shape.id));
		this.editSiblings(entries[0].parent?.id, siblings => siblings.flatMap(shape => shape.id === children.at(-1)!.id ? [frame] : selected.has(shape.id) ? [] : [shape]));
		return id;
	}

	public canGroup(ids: ReadonlySet<string>): boolean {
		const entries = getCanvasShapeEntries(this.model.value.shapes).filter(entry => ids.has(entry.shape.id));
		return entries.length >= 2 && entries.every(entry => !entry.shape.locked && entry.parent?.id === entries[0].parent?.id && !this.components.isInstanceChild(entry.shape.id) && (entry.parent?.kind !== 'frame' || entry.parent.component?.kind !== 'set'));
	}

	public canCombine(ids: ReadonlySet<string>): boolean {
		return this.canGroup(ids) && getCanvasShapeEntries(this.model.value.shapes).filter(entry => ids.has(entry.shape.id)).every(entry => isCanvasVector(entry.shape));
	}

	public group(ids: ReadonlySet<string>, booleanOperation?: CanvasBooleanOperation): string | undefined { return this.combine(ids, booleanOperation); }

	public flatten(ids: ReadonlySet<string>, contours: (shape: CanvasShape) => readonly CanvasPathContour[], converted?: ReadonlyMap<string, CanvasShape>): string | undefined {
		if (!this.canGroup(ids) || (converted ? [...ids].some(id => !converted.get(id) || !isCanvasVector(converted.get(id)!)) : !this.canCombine(ids))) { return undefined; }
		return this.combine(ids, 'union', contours, converted);
	}

	private combine(ids: ReadonlySet<string>, booleanOperation?: CanvasBooleanOperation, contours?: (shape: CanvasShape) => readonly CanvasPathContour[], converted?: ReadonlyMap<string, CanvasShape>): string | undefined {
		if (!this.canGroup(ids) || (booleanOperation && !converted && !this.canCombine(ids))) { return undefined; }
		const entries = getCanvasShapeEntries(this.model.value.shapes).filter(entry => ids.has(entry.shape.id));
		const children = entries.map(entry => converted?.get(entry.shape.id) ?? entry.shape);
		const bounds = canvasBounds(children);
		const appearance = booleanOperation === 'subtract' ? children[0] : children.at(-1)!;
		const group: CanvasShape = {
			...bounds,
			id: generateUuid(),
			kind: 'group',
			rotation: 0,
			fill: appearance.fill,
			...(booleanOperation ? { booleanOperation, ...(appearance.fills ? { fills: appearance.fills } : {}), ...(appearance.blendMode ? { blendMode: appearance.blendMode } : {}), ...(appearance.opacity !== undefined ? { opacity: appearance.opacity } : {}), ...(appearance.effects ? { effects: appearance.effects } : {}), ...(appearance.bindings ? { bindings: Object.fromEntries(Object.entries(appearance.bindings).filter(([key]) => key === 'fill' || key === 'opacity')) } : {}), ...(appearance.styleBindings ? { styleBindings: Object.fromEntries(Object.entries(appearance.styleBindings).filter(([key]) => key === 'fill' || key === 'effect')) } : {}) } : {}),
			contentWidth: bounds.width,
			contentHeight: bounds.height,
			children: children.map(shape => ({
				...shape, x: shape.x - bounds.x, y: shape.y - bounds.y,
				...(shape.motion ? { motion: { ...shape.motion, keyframes: shape.motion.keyframes.map(frame => ({ ...frame, x: frame.x - bounds.x, y: frame.y - bounds.y })) } } : {}),
			})),
		};
		const paths = contours?.(group);
		if (paths && !paths.length) { return undefined; }
		const combined = paths ? flattenCanvasVector(group, paths) : group;
		// The group takes the frontmost selected position; unselected objects keep their relative order.
		const front = children.at(-1)!.id;
		this.editSiblings(entries[0].parent?.id, shapes => shapes.flatMap<CanvasShape>(shape => {
			if (shape.id === front) { return [combined]; }
			return ids.has(shape.id) ? [] : [shape];
		}));
		return group.id;
	}

	public scaleObjects(shapes: readonly CanvasShape[], scale: number): void {
		if (!shapes.length || !Number.isFinite(scale) || scale <= 0 || scale === 1) return;
		const bounds = canvasBounds(shapes);
		const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
		this.updateShapes(shapes.map(shape => scaleObject(shape, scale, center)));
	}

	public ungroup(id: string): readonly string[] {
		const entry = getCanvasShapeEntries(this.model.value.shapes).find(entry => entry.shape.id === id);
		const group = entry?.shape;
		if (group?.kind !== 'group' || group.locked || group.motion || this.components.isInstanceChild(id)) { return []; }
		// Uniform group scaling keeps children representable without shear after ungrouping.
		const scale = group.width / group.contentWidth;
		const radians = group.rotation * Math.PI / 180;
		const children = group.children.map((child): CanvasShape => {
			const dx = (child.x + child.width / 2) * scale - group.width / 2;
			const dy = (child.y + child.height / 2) * scale - group.height / 2;
			const geometry = {
				...child,
				x: group.x + group.width / 2 + dx * Math.cos(radians) - dy * Math.sin(radians) - child.width * scale / 2,
				y: group.y + group.height / 2 + dx * Math.sin(radians) + dy * Math.cos(radians) - child.height * scale / 2,
				width: child.width * scale,
				height: child.height * scale,
				rotation: child.rotation + group.rotation,
			};
			if (child.motion) {
				geometry.motion = {
					...child.motion, keyframes: child.motion.keyframes.map(frame => {
						const dx = (frame.x + child.width / 2) * scale - group.width / 2;
						const dy = (frame.y + child.height / 2) * scale - group.height / 2;
						return {
							...frame,
							x: group.x + group.width / 2 + dx * Math.cos(radians) - dy * Math.sin(radians) - child.width * scale / 2,
							y: group.y + group.height / 2 + dx * Math.sin(radians) + dy * Math.cos(radians) - child.height * scale / 2,
							rotation: frame.rotation + group.rotation,
						};
					})
				};
			}
			if (geometry.kind === 'text') { return scaleCanvasText(geometry, scale); }
			if (geometry.kind === 'path') { return { ...geometry, strokeWidth: geometry.strokeWidth * scale }; }
			if (geometry.kind === 'frame') { return { ...geometry, children: geometry.children.map(item => scaleObject(item, scale)) }; }
			return geometry;
		});
		this.editSiblings(entry!.parent?.id, shapes => shapes.flatMap(shape => shape.id === id ? children : [shape]));
		return children.map(child => child.id);
	}

	private editSiblings(parentId: string | undefined, edit: (shapes: readonly CanvasShape[]) => readonly CanvasShape[]): void {
		const update = (shape: CanvasShape): CanvasShape => {
			if (shape.kind !== 'frame' && shape.kind !== 'group') { return shape; }
			return { ...shape, children: shape.id === parentId ? edit(shape.children) : shape.children.map(update) };
		};
		this.model.applyEdit(parentId === undefined ? edit(this.model.value.shapes) : this.model.value.shapes.map(update));
	}

	public removeShapes(ids: ReadonlySet<string>): void {
		const removable = new Set(this.selectedEntries(ids).map(entry => entry.shape.id).filter(id => !this.components.isInstanceChild(id)));
		const remove = (shapes: readonly CanvasShape[]): readonly CanvasShape[] => shapes.filter(shape => !removable.has(shape.id)).flatMap<CanvasShape>(shape => { if (shape.kind !== 'frame' && shape.kind !== 'group') { return [shape]; } const children = remove(shape.children); return shape.kind === 'group' && !children.length ? [] : [{ ...shape, children }]; });
		this.model.applyEdit(remove(this.model.value.shapes));
	}
}

// Frames have independent child coordinates. Groups already scale their contents.
export function scaleObject(shape: CanvasShape, scale: number, center: CanvasPoint = { x: 0, y: 0 }): CanvasShape {
	const position = (point: CanvasPoint) => ({ x: center.x + (point.x - center.x) * scale, y: center.y + (point.y - center.y) * scale });
	const scaled = {
		...shape, ...position(shape), width: shape.width * scale, height: shape.height * scale,
		...(shape.motion ? { motion: { ...shape.motion, keyframes: shape.motion.keyframes.map(frame => ({ ...frame, ...position(frame) })) } } : {}),
	};
	if (scaled.kind === 'frame') return { ...scaled, children: scaled.children.map(child => scaleObject(child, scale)) };
	if (scaled.kind === 'text') return scaleCanvasText(scaled, scale);
	if (scaled.kind === 'path') return { ...scaled, strokeWidth: scaled.strokeWidth * scale };
	return scaled;
}
