import { transformLayers } from '../../../canvas/common/commands/layerCommands.js';
import { canvasRuntime, type CanvasAnchors } from '../../../canvas/common/engine/canvasRuntime.js';
import { GlobalPointerMoveMonitor, isPointerRelease } from '../../../../../base/browser/globalPointerMoveMonitor.js';
import { StandardWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import type { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';
import type { WasmCanvasScene } from '../../../canvas/common/engine/wasmCanvasScene.js';
import type { ICanvasEditorContribution } from '../canvasEditorBrowser.js';
import { FreehandStroke } from '../../../../../base/common/freehandStroke.js';
import { addCanvasGradientStop, canvasGradientPosition, getCanvasPaint, moveCanvasGradientHandle, moveCanvasGradientStop, withCanvasPaint } from '../../../canvas/common/model/canvasPaint.js';
import { canvasEffects } from '../../../canvas/common/model/canvasEffects.js';
import { canvasWidthPointAt, canvasWidthLocation, nearestCanvasWidthLocation, snapCanvasWidthPosition, supportsCanvasVariableWidth } from '../../../canvas/common/model/canvasVectorStroke.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { connectCanvasNetwork, canvasNetworkRegionAt, moveCanvasNetworkVertices, moveCanvasNetworkHandle, splitCanvasNetworkEdge, toCanvasVectorNetwork, withCanvasVectorNetwork } from '../../../canvas/common/model/canvasVectorNetwork.js';
import { getCanvasNetworkIntersections, intersectCanvasPath, isCanvasVectorGeometryReady, loadCanvasVectorGeometry } from '../../../canvas/browser/rendering/canvasVectorGeometry.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { localize } from '../../../../../nls.js';
import { canvasPathGeometry, canvasNodeOffset, canvasPathContours, canvasPathEditingContours, nearestCanvasPathSegment, moveCanvasPathNode, withCanvasPathContours } from '../../../canvas/common/model/canvasVector.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { cubicBezierPoint, type CanvasViewport, canvasPointBounds, isCanvasShapeClick, snapCanvasAngle, toCanvasLocal, type CanvasPoint } from '../../../canvas/common/canvasGeometry.js';
import type { CanvasPathNode, CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import type { CanvasTextShape } from '../../../canvas/common/model/canvasText.js';
import { withManualCanvasSize } from '../../../canvas/common/model/layout.js';
import { CanvasEditorMode, CanvasTool, type CanvasShapeTool } from '../../common/canvasEditorModes.js';

type PathHandle = { readonly edge?: number; readonly contourIndex: number; readonly nodeIndex: number; readonly point: 'anchor' | 'incoming' | 'outgoing'; };
type Drawing =
	| { kind: 'pen'; shape: CanvasShape; nodes: CanvasPathNode[]; }
	| { kind: 'freehand'; shape: CanvasShape; stroke: FreehandStroke; }
	| { kind: 'text'; shape: CanvasTextShape; start: CanvasPoint; }
	| { kind: 'shape'; shape: CanvasShape; tool: CanvasShapeTool; start: CanvasPoint; initial: CanvasShape; };

interface ShapeGesture {
	readonly scene?: WasmCanvasScene;
	readonly start: CanvasPoint;
	readonly shapes: readonly CanvasShape[];
	readonly resize?: CanvasPoint;
	readonly handle?: PathHandle;
	readonly gradientHandle?: { paintId: string; index?: number; stopId?: string; };
	readonly blurHandle?: { effectId: string; point: 'start' | 'end' | 'axis'; origin: CanvasPoint; };
	readonly widthHandle?: { id: string; point: 'center' | 'edge'; };
	readonly marquee?: boolean;
	readonly penVertex?: number;
	readonly connectionSource?: Extract<CanvasShape, { kind: 'path'; }>;
	mergeTarget?: number;
	anchors?: { points: readonly CanvasPoint[]; index: CanvasAnchors; };
	preview: readonly CanvasShape[];
}

const enum CanvasPointerAction {
	None = 'none',
	Handled = 'handled',
	Pan = 'pan',
	Edit = 'edit',
	Move = 'move',
}

interface CanvasPointerInput {
	readonly event: MouseEvent;
	readonly point: CanvasPoint;
	readonly world: CanvasPoint;
}

/** A drag previews an edit until capture ends. The document receives a single commit on release. */
export class CanvasEditorInputController extends Disposable {
	private readonly monitor = this._register(new GlobalPointerMoveMonitor());
	private readonly selection;
	private readonly commands;
	private readonly workingCopy;
	private gesture: ShapeGesture | undefined;
	private drawing?: Drawing;
	private penVertex: { id: string; index: number; } | undefined;
	private connecting = false;
	private pointerSequence = 0;
	public selectionRect: { x: number; y: number; width: number; height: number; } | undefined;

	constructor(private readonly editor: CanvasEditorWidget, private readonly camera: CanvasViewport, private readonly tools?: ICanvasEditorContribution) {
		super();
		const { canvasDomNode, workingCopy, commands, selection } = editor;
		this.workingCopy = workingCopy;
		this.commands = commands;
		this.selection = selection;
		this._register(toDisposable(() => this.cancelGesture()));
		this._register(addDisposableListener(canvasDomNode, 'wheel', event => this.handleWheel(event), { passive: false }));
		this._register(addDisposableListener(canvasDomNode, 'pointerdown', event => this.handlePointerDown(event)));
		this._register(addDisposableListener(canvasDomNode, 'contextmenu', event => {
			// macOS reports Control-click as a secondary click. In the width tool it means insertion without snapping.
			const path = this.selectedShape;
			if (!event.ctrlKey || !this.selection.editingWidth || path?.kind !== 'path' || !path.strokeWidth || !supportsCanvasVariableWidth(path) || this.workingCopy.isBusy || this.commands.components.isInstanceChild(path.id)) { return; }
			event.preventDefault(); event.stopPropagation();
			const placed = workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, editor.toDesignPoint(event)), scale = placed.width / path.width;
			const nearest = nearestCanvasWidthLocation(path, { x: local.x / scale, y: local.y / scale }, 8 / camera.scale / scale);
			if (!nearest || (path.widthPoints?.length ?? 0) >= 1000) { return; }
			const existing = path.widthPoints?.find(point => point.contour === nearest.contour && Math.abs(point.position - nearest.position) < 1e-6);
			const point = existing ?? { id: generateUuid(), ...nearest, ...canvasWidthPointAt(path, nearest.contour, nearest.position) };
			if (!existing) { this.commands.vector.update({ ...path, widthPoints: [...(path.widthPoints ?? []), point] }); }
			this.selection.selectWidth(point.id); editor.domNode.focus(); editor.render();
		}));
		this._register(addDisposableListener(canvasDomNode, 'dblclick', event => {
			if (this.drawing?.kind === 'pen') { this.finishDrawing(); event.preventDefault(); return; }
			const shape = editor.hitTest(editor.toDesignPoint(event), true);
			if (shape?.locked) return;
			if (shape?.kind === 'text') { event.preventDefault(); editor.editText(shape.id); }
			else if (!workingCopy.isPageBased && shape?.kind === 'path' && !shape.connector && !commands.components.isInstanceChild(shape.id)) { this.select([shape.id]); selection.editingVector = true; editor.render(); event.preventDefault(); }
		}));
		this._register(addDisposableListener(editor.domNode, 'keydown', (event: KeyboardEvent) => {
			if (event.target !== editor.domNode || event.defaultPrevented) return;
			if (this.penVertex && ['Escape', 'Enter'].includes(event.key)) { this.penVertex = undefined; event.preventDefault(); event.stopImmediatePropagation(); return; }
			if (event.key === 'Escape' && editor.isPlacementTool && !workingCopy.isBusy && editor.interaction === 'edit') {
				editor.setTool(CanvasTool.Select);
				event.preventDefault();
				return;
			}
			if (!this.drawing) return;
			if (this.drawing.kind === 'pen' && (event.key === 'Escape' || event.key === 'Enter')) this.finishDrawing();
			else if (event.key === 'Escape') this.cancelGesture();
			else return;
			event.preventDefault();
		}));
	}

	public get isGesturing(): boolean { return this.monitor.isMonitoring(); }
	public get draft(): CanvasShape | undefined { return this.drawing?.shape; }
	public get preview(): readonly CanvasShape[] { return this.gesture?.preview ?? []; }
	private get selectedShapes(): readonly CanvasShape[] { return this.selection.shapes; }
	private get selectedShape(): CanvasShape | undefined { return this.selection.singleShape; }
	private select(ids: readonly string[]): void { this.selection.set(ids); this.editor.announceSelection(); }

	private handleWheel(event: WheelEvent): void {
		const wheel = new StandardWheelEvent(event);
		const zoom = wheel.ctrlKey || wheel.metaKey;
		if (this.isGesturing || this.drawing || this.editor.handlePageWheel(wheel, zoom)) { wheel.stop(); return; }
		if (zoom) this.camera.zoomByWheel(this.editor.toViewportPoint(event), wheel.deltaY);
		else if (wheel.shiftKey && !wheel.deltaX && this.editor.currentPage) this.camera.panBy(-wheel.deltaY, 0);
		else this.camera.panBy(-wheel.deltaX, -wheel.deltaY);
		this.editor.applyInputTransform();
		wheel.stop();
	}

	private input(event: MouseEvent): CanvasPointerInput {
		const point = this.editor.toViewportPoint(event);
		return { event, point, world: this.camera.toWorld(point) };
	}

	private handlePointerDown(event: PointerEvent): void {
		if (event.defaultPrevented || !event.isPrimary || (event.button !== 0 && event.button !== 1) || this.isGesturing) return;
		const input = this.input(event);
		const sequence = ++this.pointerSequence;
		if (event.button === 0 && this.editor.currentTool === CanvasTool.Select && this.workingCopy.needsPoint(input.world)) {
			// Capture before awaiting I/O. A quick click can finish before the
			// curve arrives. Run the same picking, modifiers and drag code.
			event.preventDefault();
			const canvas = this.editor.canvasDomNode;
			let latest: MouseEvent | undefined, release: MouseEvent | undefined, started = false;
			this.monitor.startMonitoring(canvas, event.pointerId, event.buttons, move => {
				if (started) this.update(this.input(move));
				else latest = move;
			}, end => {
				canvas.classList.remove('moving');
				if (!isPointerRelease(end)) return this.cancelGesture();
				if (started) this.end(this.input(end));
				else release = end;
				end.preventDefault();
			}, event.pointerType);
			void this.workingCopy.loadBoard({ ...input.world, width: 0, height: 0 }).then(() => {
				if (this.isDisposed || sequence !== this.pointerSequence) return;
				if (this.workingCopy.isBusy || this.workingCopy.needsPoint(input.world)) return this.cancelGesture();
				const action = this.begin(input);
				if (action === CanvasPointerAction.None || action === CanvasPointerAction.Handled) {
					this.monitor.stopMonitoring(false);
					return;
				}
				started = true;
				this.editor.domNode.focus();
				canvas.classList.toggle('moving', !release && action === CanvasPointerAction.Move);
				if (latest) this.update(this.input(latest));
				if (release) this.end(this.input(release));
			}).catch(error => {
				if (this.isDisposed || sequence !== this.pointerSequence) return;
				this.cancelGesture();
				status(String(error));
			});
			return;
		}
		const action = this.begin(input);
		if (action === CanvasPointerAction.None) return;
		if (action !== CanvasPointerAction.Handled) {
			const { canvasDomNode } = this.editor;
			const pan = action === CanvasPointerAction.Pan;
			canvasDomNode.classList.toggle('panning', pan);
			canvasDomNode.classList.toggle('moving', action === CanvasPointerAction.Move);
			let last = input.point;
			this.monitor.startMonitoring(canvasDomNode, event.pointerId, event.buttons, move => {
				if (!pan) return this.update(this.input(move));
				const point = this.editor.toViewportPoint(move);
				this.camera.panBy(point.x - last.x, point.y - last.y);
				last = point;
				this.editor.applyInputTransform();
			}, end => {
				canvasDomNode.classList.remove('panning', 'moving');
				if (!isPointerRelease(end)) {
					this.cancelGesture();
					return;
				}
				if (!pan) this.end(this.input(end));
				end.preventDefault();
			}, event.pointerType);
		}
		this.editor.domNode.focus();
		event.preventDefault();
	}

	private async commitConnection(before: Extract<CanvasShape, { kind: 'path'; }>, after: Extract<CanvasShape, { kind: 'path'; }>, selected: number): Promise<void> {
		const version = this.workingCopy.model.version; this.connecting = true;
		try {
			await loadCanvasVectorGeometry();
			if (this.isDisposed || version !== this.workingCopy.model.version || this.selectedShape?.id !== before.id) { return; }
			const result = intersectCanvasPath(before, after.network);
			const continuation = this.penVertex;
			this.commands.vector.update(withCanvasVectorNetwork(after, result.network)); this.selection.selectNode(0, result.vertices.get(selected) ?? selected);
			if (continuation?.id === after.id) { this.penVertex = { id: after.id, index: result.vertices.get(continuation.index) ?? continuation.index }; }
			this.editor.render();
		} catch (error) { if (!this.isDisposed) { status(localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error))); } }
		finally { this.connecting = false; }
	}
	private async insertAtCrossing(path: Extract<CanvasShape, { kind: 'path'; }>, anchor: CanvasPoint, tolerance: number, nearest: { contour: number; segment: number; t: number; }): Promise<void> {
		const version = this.workingCopy.model.version;
		try {
			await loadCanvasVectorGeometry();
			if (this.isDisposed || version !== this.workingCopy.model.version || this.selectedShape?.id !== path.id || !this.selection.editingVector || this.editor.currentTool !== CanvasTool.Pen) { return; }
			const network = toCanvasVectorNetwork(path), hits = getCanvasNetworkIntersections(network, path.width, path.height).map(hit => {
				const edge = network.edges[hit.first.edge], point = cubicBezierPoint(network.vertices[edge.start], edge.outgoing, edge.incoming, network.vertices[edge.end], hit.first.time);
				return { hit, point, distance: Math.hypot((point.x - anchor.x) * path.width, (point.y - anchor.y) * path.height) };
			}).filter(hit => hit.distance <= tolerance).sort((a, b) => a.distance - b.distance);
			if (hits.length) {
				const point = hits[0].point, result = intersectCanvasPath(path, network, hits.filter(hit => Math.hypot((hit.point.x - point.x) * path.width, (hit.point.y - point.y) * path.height) < 1e-5).map(hit => hit.hit));
				this.commands.vector.update(withCanvasVectorNetwork(path, result.network));
				this.selection.selectNode(0, result.network.vertices.findIndex(vertex => Math.hypot((vertex.x - point.x) * path.width, (vertex.y - point.y) * path.height) < 1e-5));
				status(localize('sessions.design.networkIntersectionInserted', 'Inserted a shared intersection node.'));
			} else {
				this.selection.selectNode(path.network ? 0 : nearest.contour, path.network ? network.vertices.length : nearest.segment + 1);
				this.commands.vector.insertNode(path, nearest.contour, nearest.segment, nearest.t);
			}
			this.editor.render();
		} catch (error) { if (!this.isDisposed) { status(localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error))); } }
	}

	private begin(input: CanvasPointerInput): CanvasPointerAction {
		if (this.editor.interaction === 'none' || this.workingCopy.isBusy || this.connecting) { return CanvasPointerAction.None; }
		const { event, point, world } = input;
		this.editor.text.finish();
		const page = this.editor.currentPage;
		// Drawing starts on the page, but an existing object can be picked up outside it.
		if (page && (event.button === 1 || this.editor.currentTool !== CanvasTool.Select &&
			(world.x < page.x || world.y < page.y || world.x > page.x + page.width || world.y > page.y + page.height))) {
			if (event.button === 0) { this.select([]); this.editor.render(); }
			return CanvasPointerAction.Handled;
		}
		if (event.button === 0 && this.selection.editingBlur && this.selectedShape && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const shape = this.selectedShape;
			const effect = canvasEffects(shape).find(effect => effect.id === this.selection.effectId);
			const handle = (event.target as Element | null)?.closest?.('[data-blur-handle]')?.getAttribute('data-blur-handle');
			if (effect && 'progressive' in effect && effect.progressive && (handle === 'start' || handle === 'end' || handle === 'axis')) {
				const placed = this.workingCopy.model.getShapeEntry(shape.id)!.world;
				const local = toCanvasLocal(placed, world);
				if (handle !== 'axis') { this.selection.blurHandle = handle; }
				this.gesture = {
					start: point, shapes: [shape], preview: [shape],
					blurHandle: { effectId: effect.id, point: handle, origin: { x: local.x / placed.width, y: local.y / placed.height } }
				};
				this.editor.render();
				return CanvasPointerAction.Edit;
			}
		}
		if (event.button === 0 && this.selection.editingGradient && this.selectedShape && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const shape = this.selectedShape, paint = getCanvasPaint(shape, this.selection.paintId), target = event.target as Element | null;
			const handle = target?.closest?.('[data-gradient-handle]')?.getAttribute('data-gradient-handle'), stopId = target?.closest?.('[data-gradient-stop]')?.getAttribute('data-gradient-stop');
			if (paint && paint.type !== 'solid' && (handle !== null && handle !== undefined || stopId)) {
				this.selection.paintId = paint.id; if (stopId) { this.selection.gradientStopId = stopId; }
				this.gesture = { start: point, shapes: [shape], preview: [shape], gradientHandle: { paintId: paint.id, ...(stopId ? { stopId } : { index: Number(handle) }) } }; this.editor.render(); return CanvasPointerAction.Edit;
			}
			if (paint && paint.type !== 'solid' && target?.closest?.('[data-gradient-axis]')) {
				const placed = this.workingCopy.model.getShapeEntry(shape.id)!.world, local = toCanvasLocal(placed, world);
				const added = addCanvasGradientStop(paint, canvasGradientPosition(paint, { x: local.x / placed.width, y: local.y / placed.height }));
				if (!added) return CanvasPointerAction.Handled;
				const next = withCanvasPaint(shape, added.paint);
				this.selection.paintId = paint.id;
				this.selection.gradientStopId = added.stop.id;
				this.gesture = { start: point, shapes: [next], preview: [next], gradientHandle: { paintId: paint.id, stopId: added.stop.id } };
				this.editor.render();
				return CanvasPointerAction.Edit;
			}
		}

		if (this.editor.currentTool === CanvasTool.Text && event.button === 0) { const text = this.editor.hitTest(world, true); if (text?.kind === 'text') { this.editor.editText(text.id); return CanvasPointerAction.Handled; } }
		if (event.button === 0 && this.selection.editingWidth && this.selectedShape?.kind === 'path' && this.selectedShape.strokeWidth > 0 && supportsCanvasVariableWidth(this.selectedShape) && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const path = this.selectedShape, placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, world), scale = placed.width / path.width, target = event.target as Element;
			const id = target.getAttribute('data-width-point'), handle = target.getAttribute('data-width-handle');
			if (id && path.widthPoints?.some(point => point.id === id)) {
				if (event.shiftKey || !this.selection.widthPointIds.has(id)) { this.selection.selectWidth(id, event.shiftKey); }
				if (event.shiftKey) { this.editor.render(); return CanvasPointerAction.Handled; }
				this.gesture = { start: point, shapes: [path], preview: [path], widthHandle: { id, point: handle === 'center' ? 'center' : 'edge' } };
				return CanvasPointerAction.Edit;
			}
			const nearest = nearestCanvasWidthLocation(path, { x: local.x / scale, y: local.y / scale }, 8 / this.camera.scale / scale);
			if (nearest && (path.widthPoints?.length ?? 0) < 1000) {
				const position = event.ctrlKey ? nearest.position : snapCanvasWidthPosition(path, nearest.contour, nearest.position, 8 / this.camera.scale / scale);
				const existing = path.widthPoints?.find(point => point.contour === nearest.contour && Math.abs(point.position - position) < 1e-6);
				const widthPoint = existing ?? { id: generateUuid(), contour: nearest.contour, position, ...canvasWidthPointAt(path, nearest.contour, position) };
				const next = existing ? path : { ...path, widthPoints: [...(path.widthPoints ?? []), widthPoint] };
				this.selection.selectWidth(widthPoint.id);
				this.gesture = { start: point, shapes: [next], preview: [next], widthHandle: { id: widthPoint.id, point: 'edge' } };
				this.editor.render(); return CanvasPointerAction.Edit;
			}
			return CanvasPointerAction.Handled;
		}
		if (event.button === 0 && this.editor.currentTool === CanvasTool.Pen && !this.selection.paintingVector && this.selection.editingVector && this.selectedShape?.kind === 'path' && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const path = this.selectedShape, placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, world), scale = placed.width / path.width;
			const anchor = { x: local.x / placed.width, y: local.y / placed.height };
			let network = toCanvasVectorNetwork(path);
			const tolerance = 8 / this.camera.scale;
			const vertex = network.vertices.findIndex(point => Math.hypot((point.x - anchor.x) * placed.width, (point.y - anchor.y) * placed.height) <= tolerance);
			const active = this.penVertex?.id === path.id && this.penVertex.index < network.vertices.length ? this.penVertex.index : undefined;
			const nearest = vertex < 0 ? nearestCanvasPathSegment(path, { x: local.x / scale, y: local.y / scale }, tolerance / scale) : undefined;
			if (vertex >= 0) {
				if (active !== undefined && active !== vertex) {
					void this.commitConnection(path, withCanvasVectorNetwork(path, connectCanvasNetwork(network, active, vertex)), vertex);
					this.penVertex = undefined;
				} else { this.penVertex = { id: path.id, index: vertex }; }
				// Selecting a junction alone does not convert the document or create an undo step.
				if (path.network) { this.selection.selectNode(0, vertex); }
			} else if (nearest && active === undefined) {
				void this.insertAtCrossing(path, anchor, tolerance / scale, nearest);
			} else {
				const start = active ?? canvasNodeOffset(path, this.selection.contourIndex) + this.selection.nodeIndex;
				let end: number | CanvasPoint = anchor;
				if (nearest) {
					const edge = path.network ? nearest.contour : canvasPathContours(path).slice(0, nearest.contour).reduce((sum, contour) => sum + contour.nodes.length - (contour.closed ? 0 : 1), 0) + nearest.segment;
					end = network.vertices.length; network = splitCanvasNetworkEdge(network, edge, nearest.t);
				}
				network = connectCanvasNetwork(network, start, end);
				const next = typeof end === 'number' ? end : network.vertices.length - 1;
				this.penVertex = nearest ? undefined : { id: path.id, index: next };
				const nextPath = withCanvasVectorNetwork(path, network);
				if (typeof end !== 'number') {
					this.gesture = { start: point, shapes: [nextPath], preview: [nextPath], handle: { contourIndex: 0, nodeIndex: next, point: 'incoming', edge: network.edges.length - 1 }, penVertex: next, connectionSource: path };
					this.editor.render(); return CanvasPointerAction.Edit;
				}
				void this.commitConnection(path, nextPath, next);
			}
			this.editor.render(); return CanvasPointerAction.Handled;
		}
		const tool = this.editor.currentTool;
		if (event.button === 0 && !this.selection.paintingVector && this.editor.interaction === 'edit' && tool !== CanvasTool.Select && tool !== CanvasTool.Hand) {
			return this.beginDrawing(world, event.shiftKey, tool);
		}
		const target = event.target as Element;
		const path = this.selectedShape;
		const corner = target.getAttribute('data-canvas-resize');
		if (corner && event.button === 0 && !target.parentElement?.hidden && this.editor.interaction === 'edit' && this.editor.currentTool === CanvasTool.Select) {
			const shapes = this.selectedShapes;
			if (!shapes.length || shapes.length !== this.selection.ids.size || shapes.some(shape => shape.locked || shape.visible === false || (shape.kind === 'path' && shape.connector) || this.commands.components.isInstanceChild(shape.id))) return CanvasPointerAction.Handled;
			const resize = { x: corner.endsWith('w') ? -1 : 1, y: corner.startsWith('n') ? -1 : 1 };
			const scene = this.editor.beginSceneDrag(shapes);
			if (!scene) { this.editor.render(); return CanvasPointerAction.Handled; }
			this.gesture = { start: point, shapes, preview: shapes, resize, scene };
			this.editor.canvasDomNode.style.cursor = resize.x === resize.y ? 'nwse-resize' : 'nesw-resize';
			return CanvasPointerAction.Move;
		}
		if (event.button === 0 && (event.altKey || this.selection.paintingVector) && this.selection.editingVector && path?.kind === 'path' && path.network && !this.commands.components.isInstanceChild(path.id)) {
			const placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, world), region = canvasNetworkRegionAt(path.network, { x: local.x / placed.width, y: local.y / placed.height });
			if (region && !target.classList.contains('ash-sessions-design-path-handle')) {
				this.commands.vector.setRegionFilled(path, region.key, !region.filled);
				return CanvasPointerAction.Handled;
			}
		}
		if (this.editor.interaction === 'edit' && this.editor.currentTool === CanvasTool.Select && event.button === 0 && target.classList.contains('ash-sessions-design-path-handle') && path?.kind === 'path' && !this.commands.components.isInstanceChild(path.id)) {
			const handle: PathHandle = { contourIndex: Number(target.getAttribute('data-path-contour') ?? 0), nodeIndex: Number(target.getAttribute('data-path-node')), point: target.getAttribute('data-path-point') as PathHandle['point'], edge: target.hasAttribute('data-network-edge') ? Number(target.getAttribute('data-network-edge')) : undefined };
			if (event.shiftKey || !this.selection.nodeIndices.has(handle.nodeIndex) || this.selection.contourIndex !== handle.contourIndex) { this.selection.selectNode(handle.contourIndex, handle.nodeIndex, event.shiftKey); }
			this.selection.editingVector = true;
			if (event.shiftKey) { this.editor.render(); return CanvasPointerAction.Handled; }
			this.gesture = { start: point, shapes: [path], preview: [path], handle };
			this.editor.render();
			return CanvasPointerAction.Move;
		}
		const hit = event.button === 1 || this.editor.currentTool === CanvasTool.Hand ? undefined : this.editor.hitTest(world, event.ctrlKey || event.metaKey, isCanvasVectorGeometryReady());
		const shape = hit?.id === page?.id ? undefined : hit;
		if (this.editor.interaction === 'select' && shape) {
			this.select([shape.id]);
			this.editor.render();
			return CanvasPointerAction.Handled;
		}
		if (event.button === 0 && this.editor.currentTool === CanvasTool.Select && this.selection.editingVector && path?.kind === 'path' && (!shape || shape.id === path.id) && !this.commands.components.isInstanceChild(path.id)) {
			this.gesture = { start: world, shapes: [path], preview: [path], marquee: true };
			return CanvasPointerAction.Edit;
		}
		if (event.button === 0 && this.editor.currentTool !== CanvasTool.Hand) {
			if (event.shiftKey && shape) {
				this.selection.toggle(shape.id);
				this.editor.announceSelection();
				this.editor.render();
				return CanvasPointerAction.Handled;
			}
			if (!shape || !this.selection.ids.has(shape.id)) { this.select(shape ? [shape.id] : []); }
		}
		if (shape) {
			const shapes = this.selectedShapes.filter(shape => !shape.locked && !(shape.kind === 'path' && shape.connector) && !this.commands.components.isInstanceChild(shape.id));
			if (!shapes.length) { this.editor.render(); return CanvasPointerAction.Handled; }
			const scene = this.editor.beginSceneDrag(shapes);
			if (!scene) { this.editor.render(); return CanvasPointerAction.Handled; }
			this.gesture = { start: point, shapes, preview: shapes, scene };
		}
		this.editor.render();
		return shape ? CanvasPointerAction.Move : this.editor.isInfiniteCanvas ? CanvasPointerAction.Pan : CanvasPointerAction.Handled;
	}

	/** Only the pen draft survives a pointer release. Every drawing commits at most once. */
	private beginDrawing(point: CanvasPoint, shift: boolean, tool: CanvasTool.Pen | CanvasTool.Text | CanvasShapeTool): CanvasPointerAction {
		if (tool === CanvasTool.Pen) {
			const pen = this.drawing?.kind === 'pen' ? this.drawing : undefined;
			const nodes = pen?.nodes ?? [];
			if (nodes.length >= 2 && Math.hypot(point.x - nodes[0].x, point.y - nodes[0].y) <= 8 / this.camera.scale) {
				this.finishDrawing(true);
				return CanvasPointerAction.Handled;
			}
			if (shift && nodes.length) point = snapCanvasAngle(nodes.at(-1)!, point);
			const stroke = this.editor.currentMode === CanvasEditorMode.Draw ? new FreehandStroke(point) : undefined;
			if (!stroke) nodes.push({ ...point, incoming: point, outgoing: point });
			const shape = this.draftPath(stroke?.points ?? nodes, pen?.shape.id);
			this.drawing = stroke ? { kind: 'freehand', stroke, shape } : { kind: 'pen', nodes, shape };
		} else if (tool === CanvasTool.Text) {
			const shape: CanvasShape = {
				id: generateUuid(), ...point, width: 1, height: 1, rotation: 0, fill: '#808080',
				kind: 'text', text: localize('sessions.design.text', 'Text'), fontSize: 24, textAutoResize: 'width',
			};
			this.drawing = { kind: 'text', start: point, shape };
		} else {
			const shape = this.tools?.createShape?.({ ...point, width: 1, height: 1 }) ?? this.editor.createShape(point, tool);
			this.drawing = { kind: 'shape', tool, start: point, initial: shape, shape };
		}
		this.editor.renderShapes();
		return CanvasPointerAction.Edit;
	}

	private draftPath(points: readonly (CanvasPoint | CanvasPathNode)[], id = generateUuid()): CanvasShape {
		const geometry = canvasPathGeometry(points);
		if (geometry.nodes.length === 1) geometry.nodes.push(geometry.nodes[0]);
		return { id, kind: 'path', ...geometry, fill: '#808080', strokeWidth: 2, closed: false };
	}

	private updateDrawing({ world, event }: CanvasPointerInput, draft: Drawing): void {
		if (draft.kind === 'freehand') {
			if (!draft.stroke.append(world)) return;
			draft.shape = this.draftPath(draft.stroke.points, draft.shape.id);
		} else if (draft.kind === 'pen') {
			const node = draft.nodes.at(-1)!;
			const outgoing = event.shiftKey ? snapCanvasAngle(node, world) : world;
			const incoming = event.altKey ? node.incoming : { x: 2 * node.x - outgoing.x, y: 2 * node.y - outgoing.y };
			draft.nodes[draft.nodes.length - 1] = { ...node, incoming, outgoing, mirroring: event.altKey ? 'none' : 'angle-length' };
			draft.shape = this.draftPath(draft.nodes, draft.shape.id);
		} else {
			const { start } = draft;
			const bounds = canvasPointBounds([start, world], 1);
			if (draft.kind === 'text') {
				const { shape } = draft;
				const resize = Math.hypot(world.x - start.x, world.y - start.y) > 3;
				draft.shape = { ...shape, ...bounds, textAutoResize: resize ? 'none' : shape.textAutoResize };
			} else if (isCanvasShapeClick(bounds)) {
				draft.shape = draft.initial;
			} else {
				const drag = { start, end: world };
				draft.shape = this.tools?.createShape?.(bounds, undefined, drag) ?? this.editor.drawShape(draft.tool, draft.initial, bounds, drag);
			}
		}
		this.editor.renderShapes();
	}

	private finishDrawing(close = false): void {
		const draft = this.drawing;
		if (!draft) return;
		this.drawing = undefined;
		this.monitor.stopMonitoring(false);
		if ((draft.kind === 'pen' && draft.nodes.length < 2) || (draft.kind === 'freehand' && draft.stroke.points.length < 2)) {
			this.editor.renderShapes();
			return;
		}
		const shape = close && draft.shape.kind === 'path' ? { ...draft.shape, closed: true } : draft.shape;
		const created = shape.kind === 'text' && this.tools?.createText ? this.tools.createText(shape) : shape;
		this.commands.insertShape(created);
		if (this.editor.isPlacementTool) this.editor.setTool(CanvasTool.Select);
		this.editor.selectShape(created.id);
		if (created.kind === 'text') this.editor.text.edit(created.id);
	}

	private update(input: CanvasPointerInput): void {
		if (this.drawing) { this.updateDrawing(input, this.drawing); return; }
		const gesture = this.gesture!;
		const path = gesture.shapes[0];
		if (gesture.resize) {
			const delta = { x: (input.point.x - gesture.start.x) / this.camera.scale, y: (input.point.y - gesture.start.y) / this.camera.scale };
			const shape = gesture.shapes[0];
			const result = gesture.scene?.resize(this.editor.sceneVersion, delta, gesture.resize, shape.kind === 'group' || input.event.shiftKey);
			if (!result) { this.cancelGesture(); return; }
			const { bounds, siblings } = result;
			if (siblings) {
				gesture.preview = transformLayers(gesture.shapes, siblings.scale, siblings.pivot);
			} else {
				gesture.preview = [bounds.width === shape.width && bounds.height === shape.height ? shape : withManualCanvasSize({ ...shape, ...bounds }, 'both')];
			}
			this.editor.render();
			return;
		}
		if (gesture.blurHandle) {
			const handle = gesture.blurHandle, effects = canvasEffects(path);
			const effect = effects.find(effect => effect.id === handle.effectId);
			if (!effect || !('progressive' in effect) || !effect.progressive) { return; }
			const placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, input.world);
			const delta = { x: local.x / placed.width - handle.origin.x, y: local.y / placed.height - handle.origin.y };
			const progressive = { ...effect.progressive };
			for (const key of ['start', 'end'] as const) {
				if (handle.point === key || handle.point === 'axis') {
					progressive[key] = { x: progressive[key].x + delta.x, y: progressive[key].y + delta.y };
				}
			}
			if (input.event.shiftKey && handle.point !== 'axis') {
				const fixed = progressive[handle.point === 'start' ? 'end' : 'start'], moving = progressive[handle.point];
				progressive[handle.point] = snapCanvasAngle(fixed, moving, placed);
			}
			gesture.preview = [{ ...path, effects: effects.map(value => value.id === effect.id ? { ...effect, progressive } : value) }];
			this.editor.render();
			return;
		}
		if (gesture.gradientHandle) {
			const handle = gesture.gradientHandle;
			const paint = path.fills?.find(paint => paint.id === handle.paintId);
			if (!paint || paint.type === 'solid') return;
			const placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, input.world);
			let position = { x: local.x / placed.width, y: local.y / placed.height };
			let next;
			if (handle.stopId) {
				const fraction = canvasGradientPosition(paint, position);
				next = moveCanvasGradientStop(paint, handle.stopId, input.event.ctrlKey ? fraction : Math.round(fraction * 100) / 100);
			} else if (handle.index !== undefined) {
				if (input.event.shiftKey && handle.index !== 0) {
					position = snapCanvasAngle(paint.handles[0], position, placed, Math.PI / 12);
				}
				next = moveCanvasGradientHandle(paint, handle.index, position, true);
			}
			if (!next) return;
			gesture.preview = [withCanvasPaint(path, next)];
			this.editor.render();
			return;
		}

		if (gesture.widthHandle && path.kind === 'path') {
			const placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, input.world), scale = placed.width / path.width;
			const point = { x: local.x / scale, y: local.y / scale }, active = path.widthPoints!.find(point => point.id === gesture.widthHandle!.id)!;
			const location = canvasWidthLocation(path, active.contour, active.position)!;
			let deltaPosition = 0, deltaWidth = 0;
			if (gesture.widthHandle.point === 'center') {
				const nearest = nearestCanvasWidthLocation(path, point); if (!nearest || nearest.contour !== active.contour) { return; }
				const position = input.event.ctrlKey ? nearest.position : snapCanvasWidthPosition(path, active.contour, nearest.position, 8 / this.camera.scale / scale);
				deltaPosition = position - active.position;
			} else {
				let width = Math.abs((point.x - location.point.x) * location.normal.x + (point.y - location.point.y) * location.normal.y) * 2;
				if (!input.event.ctrlKey) { width = Math.round(width); }
				deltaWidth = width / path.strokeWidth - active.width;
			}
			gesture.preview = [{ ...path, widthPoints: path.widthPoints!.map(point => this.selection.widthPointIds.has(point.id) ? { ...point, position: Math.max(0, Math.min(1, point.position + deltaPosition)), width: Math.max(0, Math.min(10000, point.width + deltaWidth)), slope: deltaPosition || deltaWidth ? 0 : point.slope ?? 0 } : point) }];
		} else if (gesture.marquee && path.kind === 'path') {
			const placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const x = Math.min(gesture.start.x, input.world.x), y = Math.min(gesture.start.y, input.world.y), width = Math.abs(input.world.x - gesture.start.x), height = Math.abs(input.world.y - gesture.start.y);
			this.selectionRect = { x, y, width, height };
			this.selection.marquee(placed, canvasPathEditingContours(path)[this.selection.contourIndex]?.nodes ?? [], this.selectionRect);
		} else if (gesture.handle && path.kind === 'path') {
			const placed = this.workingCopy.model.getShapeEntry(path.id)!.world;
			const local = toCanvasLocal(placed, input.world);
			let position = { x: local.x / placed.width, y: local.y / placed.height };
			const handle = gesture.handle, contours = canvasPathEditingContours(path), contour = contours[handle.contourIndex], anchor = contour.nodes[handle.nodeIndex];
			gesture.mergeTarget = undefined;
			if (handle.point === 'anchor' && this.selection.nodeIndices.size === 1 && !input.event.altKey) {
				// Dragging only needs anchors. Delay network conversion and region painting until the drop.
				if (!gesture.anchors) {
					const points = contours.flatMap(contour => contour.nodes);
					const rows = new Float64Array(points.length * 2);
					for (let i = 0; i < points.length; i++) { rows[2 * i] = points[i].x; rows[2 * i + 1] = points[i].y; }
					gesture.anchors = { points, index: new (canvasRuntime().CanvasAnchors)(rows) };
				}
				const source = canvasNodeOffset(path, handle.contourIndex) + handle.nodeIndex;
				gesture.mergeTarget = gesture.anchors.index.nearest(source, position.x, position.y, placed.width, placed.height, 8 / this.camera.scale);
				if (gesture.mergeTarget !== undefined) position = gesture.anchors.points[gesture.mergeTarget];
			}
			if (input.event.shiftKey) position = snapCanvasAngle(anchor, position, path);
			if (path.network) {
				if (gesture.penVertex !== undefined) { position = { x: 2 * anchor.x - position.x, y: 2 * anchor.y - position.y }; }
				const network = handle.point === 'anchor' ? moveCanvasNetworkVertices(path.network, this.selection.nodeIndices, position.x - anchor.x, position.y - anchor.y) : moveCanvasNetworkHandle(path.network, handle.edge!, handle.point, position, path.width, path.height, input.event.altKey);
				gesture.preview = [withCanvasVectorNetwork(path, network)]; this.editor.render(); return;
			}
			const nodes = contour.nodes.map((node, index) => {
				if (handle.point === 'anchor' && this.selection.nodeIndices.has(index)) { return moveCanvasPathNode(node, 'anchor', { x: node.x + position.x - anchor.x, y: node.y + position.y - anchor.y }, path.width, path.height); }
				return index === handle.nodeIndex ? moveCanvasPathNode(node, handle.point, position, path.width, path.height, input.event.altKey) : node;
			});
			gesture.preview = [withCanvasPathContours(path, contours.map((value, index) => index === handle.contourIndex ? { ...value, nodes } : value))];
		} else if (gesture.scene) {
			const preview = gesture.scene.preview(this.editor.sceneVersion, gesture.shapes, {
				x: (input.point.x - gesture.start.x) / this.camera.scale, y: (input.point.y - gesture.start.y) / this.camera.scale,
			});
			if (!preview) { this.cancelGesture(); return; }
			if (preview.length === 1 && preview[0] === gesture.preview[0]) return;
			gesture.preview = preview;
		}
		this.editor.render();
	}

	private end(input: CanvasPointerInput): void {
		if (this.drawing) {
			this.updateDrawing(input, this.drawing);
			if (this.drawing?.kind !== 'pen') this.finishDrawing();
			return;
		}
		const gesture = this.gesture!;
		if (gesture.scene && !gesture.scene.endDrag(this.editor.sceneVersion)) {
			this.clearGesture();
			this.editor.render();
			return;
		}
		this.clearGesture();
		if (!gesture.marquee) {
			if (gesture.penVertex !== undefined) { this.selection.selectNode(0, gesture.penVertex); }
			const path = gesture.preview[0];
			if (gesture.mergeTarget !== undefined && gesture.handle && path.kind === 'path') {
				const index = this.commands.vector.mergeNodes(path, gesture.handle.contourIndex, new Set([gesture.handle.nodeIndex]), gesture.mergeTarget);
				this.selection.selectNode(0, index);
				status(localize('sessions.design.networkNodesMerged', 'Nodes merged. Undo restores the separate nodes.'));
			} else if (gesture.connectionSource && path.kind === 'path') { void this.commitConnection(gesture.connectionSource, path, gesture.penVertex!); }
			else { this.commands.updateShapes(gesture.preview); }
		}
		this.editor.render();
	}

	private clearGesture(): void {
		this.gesture?.anchors?.index.free();
		this.gesture?.scene?.cancelDrag();
		if (this.gesture?.resize) { this.editor.canvasDomNode.style.removeProperty('cursor'); }
		this.gesture = undefined;
		this.selectionRect = undefined;
	}

	public cancelGesture(): void {
		this.pointerSequence++;
		this.monitor.stopMonitoring(false);
		this.editor.canvasDomNode.classList.remove('panning', 'moving');
		this.penVertex = undefined;
		const hadGesture = !!(this.gesture || this.drawing);
		this.clearGesture();
		this.drawing = undefined;
		if (hadGesture && !this.isDisposed) this.editor.render();
	}
}
