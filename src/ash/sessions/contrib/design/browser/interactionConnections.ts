import { interactionScrollTargets } from '../common/interactionScroll.js';
import { interactionVariants, flattenInteractionActions, interactionFrames, interactionScrollScope } from '../../canvasEditor/common/model/canvasInteractions.js';
import { findLast } from '../../../../base/common/arraysFind.js';
import { type CanvasFrame, toCanvasLocal, type CanvasPoint } from '../../canvasEditor/common/canvasGeometry.js';
import type { InteractionCommands } from '../common/interactionCommands.js';
import { addDisposableListener, svg } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import type { ICanvasEditor } from '../../canvasEditor/browser/canvasEditorBrowser.js';

/** The canvas retains its coordinate system; this contribution only owns connection marks and its drag. */
export class InteractionConnections extends Disposable {
	private readonly marks: SVGGElement;
	private start: CanvasPoint | undefined;
	private pointer: number | undefined;
	private draggedIds: ReadonlySet<string> = new Set();
	private scale = 1;
	private enabled = false;
	private end: CanvasPoint | undefined;
	constructor(private readonly context: ICanvasEditor, commands: InteractionCommands, private readonly focusProperties: (interactionId?: string) => void) {
		super();
		this.marks = svg(context.ownerDocument, 'g', { className: 'ash-interaction-connections' });
		context.overlayDomNode.append(this.marks);
		this._register(addDisposableListener(this.marks, 'pointerdown', event => {
			const wire = (event.target as Element).closest<SVGElement>('[data-interaction-id]');
			if (wire && !context.workingCopy.isBusy) { event.preventDefault(); event.stopPropagation(); const id = wire.dataset.interactionSource!; const interaction = wire.dataset.interactionId!; context.selectShape(id); this.focusProperties(interaction); return; }
			const handle = (event.target as Element).closest('[data-interaction-handle]');
			if (!handle || event.button !== 0 || !this.enabled || context.workingCopy.isBusy) { return; }
			event.preventDefault(); event.stopPropagation();
			this.pointer = event.pointerId;
			this.draggedIds = new Set(context.selection.ids);
			this.start = { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) };
			this.end = this.start;
			context.canvasDomNode.setPointerCapture?.(event.pointerId);
		}));
		this._register(addDisposableListener(context.canvasDomNode, 'pointermove', event => {
			if (event.pointerId !== this.pointer) { return; }
			event.preventDefault(); event.stopImmediatePropagation(); this.end = context.toDesignPoint(event); this.render();
		}, true));
		this._register(addDisposableListener(context.canvasDomNode, 'pointerup', event => {
			if (event.pointerId !== this.pointer) { return; }
			event.preventDefault(); event.stopImmediatePropagation();
			const point = context.toDesignPoint(event);
			const model = context.workingCopy.model;
			const targets = new Set([...this.draggedIds].flatMap(id => interactionScrollTargets(model.value.shapes, id, false).map(shape => shape.id)));
			const contains = (frame: CanvasFrame) => {
				const local = toCanvasLocal(frame, point);
				return local.x >= 0 && local.y >= 0 && local.x <= frame.width && local.y <= frame.height;
			};
			const target = findLast(model.shapeEntries, ({ world, ancestors }) => {
				if (world.visible === false || !contains(world)) return false;
				const screen = world.kind === 'frame' && (world.component?.kind === 'main' || !ancestors.length && !world.component);
				if (!screen && !targets.has(world.id)) return false;
				return ancestors.every(id => {
					const parent = model.getShapeEntry(id)!.world;
					return parent.visible !== false && (parent.kind !== 'frame' || !parent.clip || contains(parent));
				});
			});
			const ids = this.draggedIds; this.cancel();
			if (target && !context.workingCopy.isBusy) { commands.connect(ids, target.shape.id); this.focusProperties(); }
		}, true));
		this._register(addDisposableListener(context.canvasDomNode, 'pointercancel', () => this.cancel()));
		this._register(addDisposableListener(context.canvasDomNode, 'lostpointercapture', () => this.cancel()));
		this._register(addDisposableListener(context.ownerDocument, 'keydown', event => { if (this.pointer !== undefined && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); this.cancel(); } }, true));
		this._register(context.workingCopy.model.onDidChange(() => this.cancel()));
	}
	public update(scale: number, enabled: boolean): void { this.scale = scale; this.enabled = enabled; if (!enabled) { this.cancel(); } this.render(); }
	public cancel(): void {
		const pointer = this.pointer; this.pointer = undefined; this.start = undefined; this.end = undefined;
		if (pointer !== undefined && this.context.canvasDomNode.hasPointerCapture?.(pointer)) { this.context.canvasDomNode.releasePointerCapture(pointer); }
		this.render();
	}
	private render(): void {
		this.marks.replaceChildren();
		if (!this.enabled) { return; }
		const model = this.context.workingCopy.model;
		const shapes = model.value.shapes;
		const frames = interactionFrames(shapes);
		const ownerDocument = this.context.ownerDocument;
		const wire = (from: CanvasPoint, to: CanvasPoint, source?: string, interaction?: string): void => {
			const bend = Math.max(48 / this.scale, Math.abs(to.x - from.x) / 2);
			this.marks.append(svg(ownerDocument, 'path', { className: source ? 'ash-interaction-wire' : '', attributes: { ...(source ? { 'data-interaction-source': source, 'data-interaction-id': interaction! } : {}), d: `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}` } }));
			this.marks.append(svg(ownerDocument, 'path', { attributes: { d: `M ${to.x - 6 / this.scale} ${to.y - 4 / this.scale} L ${to.x} ${to.y} L ${to.x - 6 / this.scale} ${to.y + 4 / this.scale}` } }));
		};
		for (const { shape, world } of model.shapeEntries) {
			if (shape.visible === false) { continue; }
			const angle = world.rotation * Math.PI / 180;
			const from = { x: world.x + world.width / 2 + world.width / 2 * Math.cos(angle), y: world.y + world.height / 2 + world.width / 2 * Math.sin(angle) };
			for (const interaction of shape.interactions ?? []) {
				for (const action of flattenInteractionActions(interaction.actions)) {
					const target = action.action === 'changeTo' || action.action === 'scrollTo' ? action.destination && model.getShapeEntry(action.destination)?.world : frames.find(frame => frame.id === action.destination);
					if (target) { wire(from, { x: target.x, y: target.y + target.height / 2 }, shape.id, interaction.id); }
				}
			}
			if (this.context.selection.ids.has(shape.id) && (interactionScrollScope(shapes, shape.id) || interactionVariants(shapes, shape.id).length)) {
				this.marks.append(svg(ownerDocument, 'circle', { className: 'ash-interaction-handle', attributes: { 'data-interaction-handle': shape.id, cx: `${from.x}`, cy: `${from.y}`, r: `${6 / this.scale}` } }));
			}
			if (shape.flowStart) {
				const label = svg(ownerDocument, 'text', { attributes: { x: `${world.x}`, y: `${world.y - 12 / this.scale}`, 'font-size': `${12 / this.scale}` } }); label.textContent = shape.flowStart; this.marks.append(label);
			}
		}
		if (this.start && this.end) { wire(this.start, this.end); }
	}
	public override dispose(): void { this.cancel(); this.marks.remove(); super.dispose(); }
}
