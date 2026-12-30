import { addDisposableListener, svg } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasPoint } from '../../canvasEditor/common/canvasGeometry.js';
import type { ICanvasEditor } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { CanvasTool } from '../../canvasEditor/common/canvasKinds.js';
import { connectorRoute, isCanvasConnector } from '../../canvasEditor/common/model/canvasConnectors.js';
import { canvasPathGeometry, canvasPathData } from '../../canvasEditor/common/model/canvasVector.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasModel } from '../../canvasEditor/common/model/canvasModel.js';
import { WasmCanvasScene } from '../../canvasEditor/common/engine/wasmCanvasScene.js';
import { adjacentShape, whiteboardLabel } from './whiteboardShapes.js';

const directions = {
	ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
	ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
type Direction = keyof typeof directions;

function canConnect(shape: CanvasShape): boolean {
	return shape.visible !== false && !isCanvasConnector(shape);
}

export function connectionSelection(model: CanvasModel, ids: ReadonlySet<string>): [CanvasShape, CanvasShape] | undefined {
	if (ids.size !== 2) { return undefined; }
	const [from, to] = [...ids].map(id => model.getShapeEntry(id));
	if (!from || !to || !canConnect(from.world) || !canConnect(to.world) || from.ancestors.includes(to.shape.id) || to.ancestors.includes(from.shape.id)) { return undefined; }
	return [from.world, to.world];
}

export function connectShapes(model: CanvasModel, from: CanvasShape, to: CanvasShape, insertTarget = false): void {
	if (from.id === to.id || !canConnect(from) || !canConnect(to)) { return; }
	const shapes = model.value.shapes;
	if (shapes.some(shape => isCanvasConnector(shape) && shape.connector.from === from.id && shape.connector.to === to.id)) { return; }
	model.applyEdit([...shapes, ...(insertTarget ? [to] : []), createConnector(from, to)]);
}

export function createConnector(from: CanvasShape, to: CanvasShape): CanvasShape {
	return {
		id: generateUuid(), kind: 'path', fill: '#607087', strokeWidth: 2, strokeJoin: 'round', closed: false,
		connector: { from: from.id, to: to.id },
		...canvasPathGeometry(connectorRoute(from, to), undefined, 'triangle-arrow'),
	};
}

interface ConnectionDrag {
	readonly pointer: number;
	readonly start: CanvasPoint;
	readonly direction: Direction;
	readonly source: CanvasShape;
}

/** Port hit areas stay the same size at any zoom. Previews never enter the document. */
export class WhiteboardConnections extends Disposable {
	private readonly marks: SVGGElement;
	private readonly preview: SVGGElement;
	private drag: ConnectionDrag | undefined;
	private targets?: WasmCanvasScene;
	private scale = 1;
	private source: CanvasShape | undefined;

	constructor(private readonly context: ICanvasEditor) {
		super();
		const { ownerDocument, canvasDomNode, overlayDomNode, domNode, workingCopy } = context;
		this.marks = svg(ownerDocument, 'g', { attributes: { 'aria-hidden': 'true' } });
		this.preview = svg(ownerDocument, 'g', { className: 'ash-whiteboard-preview' });
		overlayDomNode.append(this.preview, this.marks);
		this._register(toDisposable(() => { this.cancel(); this.preview.remove(); this.marks.remove(); }));
		this._register(addDisposableListener(this.marks, 'pointerover', event => {
			const key = (event.target as SVGElement).dataset.direction as Direction;
			if (key && this.source && !this.drag) { this.showAdjacent(this.source, key); }
		}));
		this._register(addDisposableListener(this.marks, 'pointerout', () => {
			if (!this.drag) { this.preview.replaceChildren(); }
		}));
		this._register(addDisposableListener(this.marks, 'pointerdown', event => {
			const direction = (event.target as SVGElement).dataset.direction as Direction;
			if (!this.source || !direction || event.button !== 0 || this.drag || workingCopy.isBusy) { return; }
			event.preventDefault();
			event.stopPropagation();
			context.focus();
			this.drag = { pointer: event.pointerId, start: context.toDesignPoint(event), direction, source: this.source };
			canvasDomNode.setPointerCapture?.(event.pointerId);
		}));
		this._register(addDisposableListener(canvasDomNode, 'pointermove', event => {
			if (this.drag?.pointer !== event.pointerId || !this.drag) { return; }
			const point = context.toDesignPoint(event);
			const { direction, source, start } = this.drag;
			if (this.isClick(start, point)) { this.showAdjacent(source, direction); return; }
			const target = this.targetAt(point, source);
			this.preview.replaceChildren();
			const points = target ? connectorRoute(source, target) : [start, point];
			this.preview.append(svg(ownerDocument, 'polyline', { attributes: { points: points.map(p => `${p.x},${p.y}`).join(' '), 'vector-effect': 'non-scaling-stroke' } }));
			if (target) { this.outline(target, false); }
		}));
		this._register(addDisposableListener(canvasDomNode, 'pointerup', event => {
			if (this.drag?.pointer !== event.pointerId || !this.drag) { return; }
			const { source, start, direction } = this.drag;
			const point = context.toDesignPoint(event);
			const click = this.isClick(start, point);
			const target = click ? undefined : this.targetAt(point, source);
			this.cancel();
			if (click) { this.extend(source, direction); return; }
			if (target) { connectShapes(workingCopy.model, source, target); context.selectShape(target.id); }
		}));
		for (const event of ['pointercancel', 'lostpointercapture'] as const) {
			this._register(addDisposableListener(canvasDomNode, event, e => { if (this.drag?.pointer === e.pointerId) { this.cancel(); } }));
		}
		this._register(addDisposableListener(domNode, 'keydown', event => {
			if (event.target !== domNode) { return; }
			if (this.drag && event.key === 'Escape') { this.cancel(); event.preventDefault(); }
			else if (this.source && event.altKey && !event.ctrlKey && !event.metaKey && Object.hasOwn(directions, event.key)) {
				this.extend(this.source, event.key as Direction);
				event.preventDefault();
			}
		}));
		this._register(workingCopy.model.onDidChange(() => this.cancel()));
	}

	private isClick(start: CanvasPoint, point: CanvasPoint): boolean {
		return Math.hypot(point.x - start.x, point.y - start.y) * this.scale <= 4;
	}

	private targetAt(point: CanvasPoint, source: CanvasShape): CanvasShape | undefined {
		// Wires must not mask a drop target. Reuse the filtered index until cancellation or a model change.
		if (!this.targets) {
			const model = this.context.workingCopy.model;
			this.targets = new WasmCanvasScene();
			this.targets.update(model.value.shapes.filter(canConnect), model.version);
		}
		const target = this.targets.hit(point, false, false);
		if (!target || target.id === source.id || !canConnect(target)) { return undefined; }
		const entry = this.context.workingCopy.model.getShapeEntry(target.id);
		return entry && !entry.ancestors.includes(source.id) ? entry.world : undefined;
	}

	private next(source: CanvasShape, key: Direction) {
		const direction = directions[key];
		const shape = adjacentShape(source, direction.x, direction.y);
		const existing = this.targetAt({ x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 }, source);
		return { shape: existing ?? shape, insert: !existing };
	}

	private showAdjacent(source: CanvasShape, key: Direction): void {
		const { shape, insert } = this.next(source, key);
		this.preview.replaceChildren();
		this.outline(shape, insert);
	}

	private outline(shape: CanvasShape, ghost: boolean): void {
		const body = shape.kind === 'group' && whiteboardLabel(shape) ? shape.children[0] : shape;
		const attributes = {
			transform: `rotate(${shape.rotation} ${shape.x + shape.width / 2} ${shape.y + shape.height / 2})`,
			'vector-effect': 'non-scaling-stroke',
		};
		const className = ghost ? 'ash-whiteboard-ghost' : 'ash-whiteboard-target';
		const { ownerDocument } = this.context;
		this.preview.append(body.kind === 'path' && body.closed
			? svg(ownerDocument, 'path', { className, attributes: { ...attributes, d: canvasPathData([body, ...(body.subpaths ?? [])], { ...shape, height: body.height * shape.height / (shape.kind === 'group' ? shape.contentHeight : shape.height) }) } })
			: svg(ownerDocument, 'rect', { className, attributes: { ...attributes, x: String(shape.x), y: String(shape.y), width: String(shape.width), height: String(shape.height) } }));
	}

	private extend(source: CanvasShape, key: Direction): void {
		const { shape, insert } = this.next(source, key);
		connectShapes(this.context.workingCopy.model, source, shape, insert);
		this.context.selectShape(shape.id);
		this.context.ensureVisible(shape);
		this.context.focus();
	}

	public cancel(): void {
		this.targets?.dispose();
		this.targets = undefined;
		const drag = this.drag;
		this.drag = undefined;
		if (drag && this.context.canvasDomNode.hasPointerCapture?.(drag.pointer)) { this.context.canvasDomNode.releasePointerCapture(drag.pointer); }
		this.preview.replaceChildren();
	}

	public update(scale: number): void {
		const { workingCopy, selection, canvasDomNode } = this.context;
		const source = selection.ids.size === 1 && this.context.currentTool === CanvasTool.Select && this.context.interaction === 'edit' && !workingCopy.isBusy && !canvasDomNode.classList.contains('moving')
			? workingCopy.model.value.shapes.find(shape => selection.ids.has(shape.id) && canConnect(shape) && (shape.kind !== 'path' || shape.closed)) : undefined;
		if (this.source === source && this.scale === scale) { return; }
		this.cancel();
		this.source = source;
		this.scale = scale;
		this.marks.replaceChildren();
		if (!source) { return; }
		const occupied = new Set<Direction>();
		for (const wire of workingCopy.model.value.shapes) {
			if (!isCanvasConnector(wire)) { continue; }
			const node = wire.connector.from === source.id ? wire.nodes[0] : wire.connector.to === source.id ? wire.nodes.at(-1) : undefined;
			if (!node) { continue; }
			const dx = (wire.x + node.x * wire.width - source.x) / source.width - .5;
			const dy = (wire.y + node.y * wire.height - source.y) / source.height - .5;
			occupied.add(Math.abs(dx) > Math.abs(dy) ? dx < 0 ? 'ArrowLeft' : 'ArrowRight' : dy < 0 ? 'ArrowUp' : 'ArrowDown');
		}
		for (const [key, direction] of Object.entries(directions)) {
			const cx = source.x + source.width / 2 + direction.x * (source.width / 2 + 14 / scale);
			const cy = source.y + source.height / 2 + direction.y * (source.height / 2 + 14 / scale);
			const owner = this.context.ownerDocument;
			const group = svg(owner, 'g', { className: 'ash-whiteboard-port', attributes: { transform: `translate(${cx} ${cy}) scale(${1 / scale})` } });
			group.classList.toggle('occupied', occupied.has(key as Direction));
			group.append(
				svg(owner, 'circle', { attributes: { r: '11', 'data-direction': key, fill: 'transparent', 'pointer-events': 'all' } }),
				svg(owner, 'circle', { className: 'ash-whiteboard-dot', attributes: { r: '5' } }),
			);
			this.marks.append(group);
		}
	}
}
