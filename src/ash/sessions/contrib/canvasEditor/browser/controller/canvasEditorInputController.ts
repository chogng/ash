import { canvasGradientPosition, canvasPaints, sampleCanvasPaint } from '../../common/model/canvasPaint.js';
import { canvasEffects } from '../../common/model/canvasEffects.js';
import { canvasWidthPointAt, canvasWidthLocation, nearestCanvasWidthLocation, snapCanvasWidthPosition, supportsCanvasVariableWidth } from '../../common/model/canvasVariableWidth.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { connectCanvasNetwork, canvasNetworkRegionAt, moveCanvasNetworkVertices, moveCanvasNetworkHandle, paintCanvasNetworkFromPath, splitCanvasNetworkEdge, toCanvasVectorNetwork, withCanvasVectorNetwork } from '../../common/model/canvasVectorNetwork.js';
import { getCanvasNetworkIntersections, getCanvasVectorContours, isCanvasVectorGeometryReady, loadCanvasVectorGeometry } from '../rendering/canvasVectorGeometry.js';
import { intersectCanvasNetwork, mergeCanvasNetworkVertices } from '../../common/model/canvasVectorTopology.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { localize } from '../../../../../nls.js';
import { canvasPathContours, canvasPathEditingContours, nearestCanvasPathSegment, moveCanvasPathNode, withCanvasPathContours } from '../../common/model/canvasVector.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { CanvasInputController, CanvasPointerAction, type CanvasInputParticipant, type CanvasPointerInput } from '../../../canvas/browser/canvasInputController.js';
import type { CanvasViewport } from '../../../canvas/common/canvasViewport.js';
import type { CanvasWorkingCopy } from '../canvasWorkingCopy.js';
import type { DocumentCommands } from '../../common/commands/documentCommands.js';
import { cubicBezierPoint, resizeCanvasFrame, toCanvasLocal, type CanvasPoint } from '../../../canvas/common/canvasGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { getCanvasShapeEntries, hitTestCanvasShapes } from '../../common/model/hitTest.js';
import { withManualCanvasSize } from '../../common/model/layout.js';
import type { CanvasSelection } from '../../common/canvasSelection.js';
import { CanvasTool } from '../../common/config/canvasEditorConfiguration.js';
import type { CanvasDrawingParticipant, CanvasInteraction } from '../canvasEditorBrowser.js';

type PathHandle = { readonly edge?: number; readonly contourIndex: number; readonly nodeIndex: number; readonly point: 'anchor' | 'incoming' | 'outgoing'; };
interface ShapeGesture {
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
	preview: readonly CanvasShape[];
}

interface InputHost {
	readonly viewport: HTMLElement;
	readonly domNode: HTMLElement;
	getTool(): CanvasTool;
	getInteraction(): CanvasInteraction;
	getFixedPage(): CanvasShape | undefined;
	readonly handleWheel: NonNullable<CanvasInputParticipant['handleWheel']>;
	getShapesForHitTesting(): readonly CanvasShape[];
	render(): void;
	applyTransform(): void;
	selectionChanged(): void;
	editText(id: string): void;
	finishText(): void;
}

/** Design owns hit targets and edits; shared canvas input owns coordinates and capture. */
export class CanvasEditorInputController extends Disposable implements CanvasInputParticipant {
	private gesture: ShapeGesture | undefined;
	private isDrawing = false;
	private penVertex: { id: string; index: number; } | undefined;
	private connecting = false;
	public selectionRect: { x: number; y: number; width: number; height: number; } | undefined;
	private readonly input: CanvasInputController;

	constructor(private readonly host: InputHost, private readonly workingCopy: CanvasWorkingCopy, private readonly commands: DocumentCommands, private readonly selection: CanvasSelection, private readonly camera: CanvasViewport, private readonly drawing: CanvasDrawingParticipant) {
		super();
		this.input = this._register(new CanvasInputController({ domNode: host.viewport, focus: () => host.domNode.focus(), applyTransform: () => host.applyTransform() }, camera, this));
		this._register(addDisposableListener(host.viewport, 'contextmenu', event => {
			// macOS reports Control-click as a secondary click. In the width tool it means insertion without snapping.
			const path = this.selectedShape;
			if (!event.ctrlKey || !this.selection.editingWidth || path?.kind !== 'path' || !path.strokeWidth || !supportsCanvasVariableWidth(path) || this.workingCopy.isBusy || this.commands.components.isInstanceChild(path.id)) { return; }
			event.preventDefault(); event.stopPropagation();
			const rect = host.viewport.getBoundingClientRect(), placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
			const local = toCanvasLocal(placed, camera.toWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top })), scale = placed.width / path.width;
			const nearest = nearestCanvasWidthLocation(path, { x: local.x / scale, y: local.y / scale }, 8 / camera.scale / scale);
			if (!nearest || (path.widthPoints?.length ?? 0) >= 1000) { return; }
			const existing = path.widthPoints?.find(point => point.contour === nearest.contour && Math.abs(point.position - nearest.position) < 1e-6);
			const point = existing ?? { id: generateUuid(), ...nearest, ...canvasWidthPointAt(path, nearest.contour, nearest.position) };
			if (!existing) { this.commands.vector.update({ ...path, widthPoints: [...(path.widthPoints ?? []), point] }); }
			this.selection.selectWidth(point.id); host.domNode.focus(); host.render();
		}));
		this._register(addDisposableListener(host.viewport, 'dblclick', event => {
			if (this.drawing.complete()) { event.preventDefault(); return; }
			const rect = host.viewport.getBoundingClientRect();
			const shape = hitTestCanvasShapes(host.getShapesForHitTesting(), camera.toWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top }), true);
			if (shape?.locked) return;
			if (shape?.kind === 'text') { event.preventDefault(); host.editText(shape.id); }
			else if (!workingCopy.isPageBased && shape?.kind === 'path' && !shape.connector && !commands.components.isInstanceChild(shape.id)) { this.select([shape.id]); selection.editingVector = true; host.render(); event.preventDefault(); }
		}));
		this._register(addDisposableListener(host.domNode, 'keydown', (event: KeyboardEvent) => {
			if (event.target === host.domNode && this.penVertex && ['Escape', 'Enter'].includes(event.key)) { this.penVertex = undefined; event.preventDefault(); event.stopImmediatePropagation(); return; }
			if (event.target !== host.domNode || !this.drawing.preview) { return; }
			if (event.key === 'Escape') { if (!this.drawing.complete()) { this.cancelGesture(); } event.preventDefault(); }
			else if (event.key === 'Enter' && this.drawing.complete()) { event.preventDefault(); }
		}));
	}

	public get isGesturing(): boolean { return this.input.isGesturing; }
	public get shiftWheelPansHorizontally(): boolean { return !!this.host.getFixedPage(); }
	public get preview(): readonly CanvasShape[] { return this.gesture?.preview ?? []; }
	private get selectedShapes(): readonly CanvasShape[] { return getCanvasShapeEntries(this.workingCopy.model.value.shapes).filter(entry => this.selection.ids.has(entry.shape.id) && !entry.ancestors.some(id => this.selection.ids.has(id))).map(entry => entry.shape); }
	private get selectedShape(): CanvasShape | undefined { return this.selection.ids.size === 1 ? this.selectedShapes[0] : undefined; }
	private select(ids: readonly string[]): void { this.selection.set(ids); this.host.selectionChanged(); }
	public readonly handleWheel: InputHost['handleWheel'] = (wheel, action) => !!this.drawing.preview || this.host.handleWheel(wheel, action);
	private async commitConnection(before: Extract<CanvasShape, { kind: 'path'; }>, after: Extract<CanvasShape, { kind: 'path'; }>, selected: number): Promise<void> {
		const version = this.workingCopy.model.version; this.connecting = true;
		try {
			await loadCanvasVectorGeometry();
			if (this.isDisposed || version !== this.workingCopy.model.version || this.selectedShape?.id !== before.id) { return; }
			const network = after.network!, result = intersectCanvasNetwork(network, getCanvasNetworkIntersections(network, after.width, after.height), toCanvasVectorNetwork(before));
			const continuation = this.penVertex;
			this.commands.vector.update(withCanvasVectorNetwork(after, result.network)); this.selection.selectNode(0, result.vertices.get(selected) ?? selected);
			if (continuation?.id === after.id) { this.penVertex = { id: after.id, index: result.vertices.get(continuation.index) ?? continuation.index }; }
			this.host.render();
		} catch (error) { if (!this.isDisposed) { status(localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error))); } }
		finally { this.connecting = false; }
	}
	private async insertAtCrossing(path: Extract<CanvasShape, { kind: 'path'; }>, anchor: CanvasPoint, tolerance: number, nearest: { contour: number; segment: number; t: number; }): Promise<void> {
		const version = this.workingCopy.model.version;
		try {
			await loadCanvasVectorGeometry();
			if (this.isDisposed || version !== this.workingCopy.model.version || this.selectedShape?.id !== path.id || !this.selection.editingVector || this.host.getTool() !== CanvasTool.Pen) { return; }
			const network = toCanvasVectorNetwork(path), hits = getCanvasNetworkIntersections(network, path.width, path.height).map(hit => {
				const edge = network.edges[hit.first.edge], point = cubicBezierPoint(network.vertices[edge.start], edge.outgoing, edge.incoming, network.vertices[edge.end], hit.first.time);
				return { hit, point, distance: Math.hypot((point.x - anchor.x) * path.width, (point.y - anchor.y) * path.height) };
			}).filter(hit => hit.distance <= tolerance).sort((a, b) => a.distance - b.distance);
			if (hits.length) {
				const point = hits[0].point, result = intersectCanvasNetwork(network, hits.filter(hit => Math.hypot((hit.point.x - point.x) * path.width, (hit.point.y - point.y) * path.height) < 1e-5).map(hit => hit.hit));
				this.commands.vector.update(withCanvasVectorNetwork(path, path.network ? result.network : paintCanvasNetworkFromPath(path, result.network)));
				this.selection.selectNode(0, result.network.vertices.findIndex(vertex => Math.hypot((vertex.x - point.x) * path.width, (vertex.y - point.y) * path.height) < 1e-5));
				status(localize('sessions.design.networkIntersectionInserted', 'Inserted a shared intersection node.'));
			} else {
				this.selection.selectNode(path.network ? 0 : nearest.contour, path.network ? network.vertices.length : nearest.segment + 1);
				this.commands.vector.insertNode(path, nearest.contour, nearest.segment, nearest.t);
			}
			this.host.render();
		} catch (error) { if (!this.isDisposed) { status(localize('sessions.design.vectorFailed', 'Could not calculate the vector: {0}', String(error))); } }
	}

	public begin(input: CanvasPointerInput): CanvasPointerAction {
		if (this.host.getInteraction() === 'none' || this.workingCopy.isBusy || this.connecting) { return CanvasPointerAction.None; }
		const { event, point, world } = input;
		this.host.finishText();
		const page = this.host.getFixedPage();
		// Drawing starts on the page, but an existing object can be picked up outside it.
		if (page && (event.button === 1 || this.host.getTool() !== CanvasTool.Select &&
			(world.x < page.x || world.y < page.y || world.x > page.x + page.width || world.y > page.y + page.height))) {
			if (event.button === 0) { this.select([]); this.host.render(); }
			return CanvasPointerAction.Handled;
		}
		if (event.button === 0 && this.selection.editingBlur && this.selectedShape && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const shape = this.selectedShape;
			const effect = canvasEffects(shape).find(effect => effect.id === this.selection.effectId);
			const handle = (event.target as Element | null)?.closest?.('[data-blur-handle]')?.getAttribute('data-blur-handle');
			if (effect && 'progressive' in effect && effect.progressive && (handle === 'start' || handle === 'end' || handle === 'axis')) {
				const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === shape.id)!.world;
				const local = toCanvasLocal(placed, world);
				if (handle !== 'axis') { this.selection.blurHandle = handle; }
				this.gesture = {
					start: point, shapes: [shape], preview: [shape],
					blurHandle: { effectId: effect.id, point: handle, origin: { x: local.x / placed.width, y: local.y / placed.height } }
				};
				this.host.render();
				return CanvasPointerAction.Edit;
			}
		}
		if (event.button === 0 && this.selection.editingGradient && this.selectedShape && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const shape = this.selectedShape, paints = canvasPaints(shape), paint = paints.find(paint => paint.id === this.selection.paintId) ?? paints[0], target = event.target as Element | null;
			const handle = target?.closest?.('[data-gradient-handle]')?.getAttribute('data-gradient-handle'), stopId = target?.closest?.('[data-gradient-stop]')?.getAttribute('data-gradient-stop');
			if (paint && paint.type !== 'solid' && (handle !== null && handle !== undefined || stopId)) {
				this.selection.paintId = paint.id; if (stopId) { this.selection.gradientStopId = stopId; }
				this.gesture = { start: point, shapes: [shape], preview: [shape], gradientHandle: { paintId: paint.id, ...(stopId ? { stopId } : { index: Number(handle) }) } }; this.host.render(); return CanvasPointerAction.Edit;
			}
			if (paint && paint.type !== 'solid' && target?.closest?.('[data-gradient-axis]')) {
				const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === shape.id)!.world, local = toCanvasLocal(placed, world);
				const position = Math.max(0, Math.min(1, canvasGradientPosition(paint, { x: local.x / placed.width, y: local.y / placed.height }))), color = '#' + sampleCanvasPaint(paint, position).map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');
				if (paint.stops.length >= 256) { return CanvasPointerAction.Handled; }
				const stop = { id: generateUuid(), position, color }, next = { ...shape, fills: paints.map(value => value.id === paint.id ? { ...paint, stops: [...paint.stops, stop].sort((a, b) => a.position - b.position) } : value) };
				this.selection.paintId = paint.id; this.selection.gradientStopId = stop.id; this.gesture = { start: point, shapes: [next], preview: [next], gradientHandle: { paintId: paint.id, stopId: stop.id } }; this.host.render(); return CanvasPointerAction.Edit;
			}
		}

		if (this.host.getTool() === CanvasTool.Text && event.button === 0) { const text = hitTestCanvasShapes(this.host.getShapesForHitTesting(), world, true); if (text?.kind === 'text') { this.host.editText(text.id); return CanvasPointerAction.Handled; } }
		if (event.button === 0 && this.selection.editingWidth && this.selectedShape?.kind === 'path' && this.selectedShape.strokeWidth > 0 && supportsCanvasVariableWidth(this.selectedShape) && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const path = this.selectedShape, placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
			const local = toCanvasLocal(placed, world), scale = placed.width / path.width, target = event.target as Element;
			const id = target.getAttribute('data-width-point'), handle = target.getAttribute('data-width-handle');
			if (id && path.widthPoints?.some(point => point.id === id)) {
				if (event.shiftKey || !this.selection.widthPointIds.has(id)) { this.selection.selectWidth(id, event.shiftKey); }
				if (event.shiftKey) { this.host.render(); return CanvasPointerAction.Handled; }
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
				this.host.render(); return CanvasPointerAction.Edit;
			}
			return CanvasPointerAction.Handled;
		}
		if (event.button === 0 && this.host.getTool() === CanvasTool.Pen && !this.selection.paintingVector && this.selection.editingVector && this.selectedShape?.kind === 'path' && !this.commands.components.isInstanceChild(this.selectedShape.id)) {
			const path = this.selectedShape, placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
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
				let start = active;
				if (start === undefined) {
					start = path.network ? this.selection.nodeIndex : canvasPathContours(path).slice(0, this.selection.contourIndex).reduce((sum, contour) => sum + contour.nodes.length, 0) + this.selection.nodeIndex;
				}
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
					this.host.render(); return CanvasPointerAction.Edit;
				}
				void this.commitConnection(path, nextPath, next);
			}
			this.host.render(); return CanvasPointerAction.Handled;
		}
		if (event.button === 0 && !this.selection.paintingVector && this.drawing.begin(world, { shift: event.shiftKey, alt: event.altKey, tolerance: 8 / this.camera.scale })) {
			this.isDrawing = this.drawing.preview !== undefined;
			return this.isDrawing ? CanvasPointerAction.Edit : CanvasPointerAction.Handled;
		}
		const target = event.target as Element;
		const path = this.selectedShape;
		const corner = target.getAttribute('data-canvas-resize');
		if (corner && event.button === 0 && path && !path.locked && this.host.getInteraction() === 'edit' && this.host.getTool() === CanvasTool.Select) {
			const resize = { x: corner.endsWith('w') ? -1 : 1, y: corner.startsWith('n') ? -1 : 1 };
			this.gesture = { start: point, shapes: [path], preview: [path], resize };
			this.host.viewport.style.cursor = resize.x === resize.y ? 'nwse-resize' : 'nesw-resize';
			return CanvasPointerAction.Move;
		}
		if (event.button === 0 && (event.altKey || this.selection.paintingVector) && this.selection.editingVector && path?.kind === 'path' && path.network && !this.commands.components.isInstanceChild(path.id)) {
			const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
			const local = toCanvasLocal(placed, world), region = canvasNetworkRegionAt(path.network, { x: local.x / placed.width, y: local.y / placed.height });
			if (region && !target.classList.contains('ash-sessions-design-path-handle')) {
				const unfilledRegions = new Set(path.network.unfilledRegions);
				if (region.filled) { unfilledRegions.add(region.key); } else { unfilledRegions.delete(region.key); }
				this.commands.vector.update(withCanvasVectorNetwork(path, { ...path.network, unfilledRegions: [...unfilledRegions] })); return CanvasPointerAction.Handled;
			}
		}
		if (this.host.getInteraction() === 'edit' && this.host.getTool() === CanvasTool.Select && event.button === 0 && target.classList.contains('ash-sessions-design-path-handle') && path?.kind === 'path' && !this.commands.components.isInstanceChild(path.id)) {
			const handle: PathHandle = { contourIndex: Number(target.getAttribute('data-path-contour') ?? 0), nodeIndex: Number(target.getAttribute('data-path-node')), point: target.getAttribute('data-path-point') as PathHandle['point'], edge: target.hasAttribute('data-network-edge') ? Number(target.getAttribute('data-network-edge')) : undefined };
			if (event.shiftKey || !this.selection.nodeIndices.has(handle.nodeIndex) || this.selection.contourIndex !== handle.contourIndex) { this.selection.selectNode(handle.contourIndex, handle.nodeIndex, event.shiftKey); }
			this.selection.editingVector = true;
			if (event.shiftKey) { this.host.render(); return CanvasPointerAction.Handled; }
			this.gesture = { start: point, shapes: [path], preview: [path], handle };
			this.host.render();
			return CanvasPointerAction.Move;
		}
		const hit = event.button === 1 || this.host.getTool() === CanvasTool.Hand ? undefined : hitTestCanvasShapes(this.host.getShapesForHitTesting(), world, event.ctrlKey || event.metaKey, isCanvasVectorGeometryReady() ? getCanvasVectorContours : undefined);
		const shape = hit?.id === page?.id ? undefined : hit;
		if (this.host.getInteraction() === 'select' && shape) {
			this.select([shape.id]);
			this.host.render();
			return CanvasPointerAction.Handled;
		}
		if (event.button === 0 && this.host.getTool() === CanvasTool.Select && this.selection.editingVector && path?.kind === 'path' && (!shape || shape.id === path.id) && !this.commands.components.isInstanceChild(path.id)) {
			this.gesture = { start: world, shapes: [path], preview: [path], marquee: true };
			return CanvasPointerAction.Edit;
		}
		if (event.button === 0 && this.host.getTool() !== CanvasTool.Hand) {
			if (event.shiftKey && shape) {
				this.selection.toggle(shape.id);
				this.host.selectionChanged();
				this.host.render();
				return CanvasPointerAction.Handled;
			}
			if (!shape || !this.selection.ids.has(shape.id)) { this.select(shape ? [shape.id] : []); }
		}
		if (shape) {
			const shapes = this.selectedShapes.filter(shape => !shape.locked && !(shape.kind === 'path' && shape.connector) && !this.commands.components.isInstanceChild(shape.id));
			if (!shapes.length) { this.host.render(); return CanvasPointerAction.Handled; }
			this.gesture = { start: point, shapes, preview: shapes };
		}
		this.host.render();
		return shape ? CanvasPointerAction.Move : page ? CanvasPointerAction.Handled : CanvasPointerAction.Pan;
	}

	public update(input: CanvasPointerInput): void {
		if (this.isDrawing) { this.drawing.update(input.world, { shift: input.event.shiftKey, alt: input.event.altKey }); return; }
		const gesture = this.gesture!;
		const path = gesture.shapes[0];
		if (gesture.blurHandle) {
			const handle = gesture.blurHandle, effects = canvasEffects(path);
			const effect = effects.find(effect => effect.id === handle.effectId);
			if (!effect || !('progressive' in effect) || !effect.progressive) { return; }
			const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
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
				const dx = (moving.x - fixed.x) * placed.width, dy = (moving.y - fixed.y) * placed.height;
				const distance = Math.hypot(dx, dy), angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4;
				progressive[handle.point] = { x: fixed.x + Math.cos(angle) * distance / placed.width, y: fixed.y + Math.sin(angle) * distance / placed.height };
			}
			gesture.preview = [{ ...path, effects: effects.map(value => value.id === effect.id ? { ...effect, progressive } : value) }];
			this.host.render();
			return;
		}
		if (gesture.gradientHandle) {
			const handle = gesture.gradientHandle, paints = canvasPaints(path), paint = paints.find(paint => paint.id === handle.paintId); if (!paint || paint.type === 'solid') { return; }
			const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world, local = toCanvasLocal(placed, input.world), position = { x: local.x / placed.width, y: local.y / placed.height };
			let next = paint;
			if (handle.stopId) { const fraction = Math.max(0, Math.min(1, canvasGradientPosition(paint, position))), snapped = input.event.ctrlKey ? fraction : Math.round(fraction * 100) / 100; next = { ...paint, stops: paint.stops.map(stop => stop.id === handle.stopId ? { ...stop, position: snapped } : stop).sort((a, b) => a.position - b.position) }; }
			else {
				const index = handle.index!, origin = paint.handles[0];
				if (input.event.shiftKey && index !== 0) { const dx = (position.x - origin.x) * placed.width, dy = (position.y - origin.y) * placed.height, length = Math.hypot(dx, dy), angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * Math.PI / 12; position.x = origin.x + Math.cos(angle) * length / placed.width; position.y = origin.y + Math.sin(angle) * length / placed.height; }
				const handles = paint.handles.map((point, i) => index === 0 ? { x: point.x + position.x - origin.x, y: point.y + position.y - origin.y } : i === index ? position : point) as unknown as typeof paint.handles;
				const [a, b, c] = handles; if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) < 1e-8 || handles.some(p => Math.abs(p.x) > 10000 || Math.abs(p.y) > 10000)) { return; } next = { ...paint, handles };
			}
			gesture.preview = [{ ...path, fills: paints.map(value => value.id === paint.id ? next : value) }]; this.host.render(); return;
		}

		if (gesture.widthHandle && path.kind === 'path') {
			const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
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
			const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
			const x = Math.min(gesture.start.x, input.world.x), y = Math.min(gesture.start.y, input.world.y), width = Math.abs(input.world.x - gesture.start.x), height = Math.abs(input.world.y - gesture.start.y);
			this.selectionRect = { x, y, width, height }; this.selection.nodeIndices.clear();
			const angle = placed.rotation * Math.PI / 180;
			for (const [index, node] of canvasPathEditingContours(path)[this.selection.contourIndex]?.nodes.entries() ?? []) {
				const dx = (node.x - .5) * placed.width, dy = (node.y - .5) * placed.height;
				const px = placed.x + placed.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle), py = placed.y + placed.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle);
				if (px >= x && px <= x + width && py >= y && py <= y + height) { this.selection.nodeIndices.add(index); }
			}
		} else if (gesture.handle && path.kind === 'path') {
			const placed = getCanvasShapeEntries(this.workingCopy.model.value.shapes).find(entry => entry.shape.id === path.id)!.world;
			const local = toCanvasLocal(placed, input.world);
			let position = { x: local.x / placed.width, y: local.y / placed.height };
			const handle = gesture.handle, contours = canvasPathEditingContours(path), contour = contours[handle.contourIndex], anchor = contour.nodes[handle.nodeIndex];
			gesture.mergeTarget = undefined;
			if (handle.point === 'anchor' && this.selection.nodeIndices.size === 1 && !input.event.altKey) {
				const network = toCanvasVectorNetwork(path), offset = path.network ? 0 : contours.slice(0, handle.contourIndex).reduce((sum, contour) => sum + contour.nodes.length, 0);
				const target = network.vertices.map((vertex, index) => ({ vertex, index, distance: Math.hypot((vertex.x - position.x) * placed.width, (vertex.y - position.y) * placed.height) })).filter(item => item.index !== offset + handle.nodeIndex && item.distance <= 8 / this.camera.scale).sort((a, b) => a.distance - b.distance)[0];
				if (target) { gesture.mergeTarget = target.index; position = target.vertex; }
			}
			if (input.event.shiftKey) {
				const dx = (position.x - anchor.x) * path.width, dy = (position.y - anchor.y) * path.height;
				const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4, length = Math.hypot(dx, dy);
				position = { x: anchor.x + Math.cos(angle) * length / path.width, y: anchor.y + Math.sin(angle) * length / path.height };
			}
			if (path.network) {
				if (gesture.penVertex !== undefined) { position = { x: 2 * anchor.x - position.x, y: 2 * anchor.y - position.y }; }
				const network = handle.point === 'anchor' ? moveCanvasNetworkVertices(path.network, this.selection.nodeIndices, position.x - anchor.x, position.y - anchor.y) : moveCanvasNetworkHandle(path.network, handle.edge!, handle.point, position, path.width, path.height, input.event.altKey);
				gesture.preview = [withCanvasVectorNetwork(path, network)]; this.host.render(); return;
			}
			const nodes = contour.nodes.map((node, index) => {
				if (handle.point === 'anchor' && this.selection.nodeIndices.has(index)) { return moveCanvasPathNode(node, 'anchor', { x: node.x + position.x - anchor.x, y: node.y + position.y - anchor.y }, path.width, path.height); }
				return index === handle.nodeIndex ? moveCanvasPathNode(node, handle.point, position, path.width, path.height, input.event.altKey) : node;
			});
			gesture.preview = [withCanvasPathContours(path, contours.map((value, index) => index === handle.contourIndex ? { ...value, nodes } : value))];
		} else {
			const entries = getCanvasShapeEntries(this.workingCopy.model.value.shapes);
			gesture.preview = gesture.shapes.map(shape => {
				const entry = entries.find(entry => entry.shape.id === shape.id)!;
				const angle = (entry.world.rotation - shape.rotation) * Math.PI / 180;
				const dx = (input.point.x - gesture.start.x) / this.camera.scale / entry.parentScale;
				const dy = (input.point.y - gesture.start.y) / this.camera.scale / entry.parentScale;
				const delta = { x: dx * Math.cos(angle) + dy * Math.sin(angle), y: dy * Math.cos(angle) - dx * Math.sin(angle) };
				if (gesture.resize) {
					// Groups (including tables) store a single scale for all children.
					const bounds = resizeCanvasFrame(shape, gesture.resize, delta, input.event.shiftKey || shape.kind === 'group');
					if (bounds.width === shape.width && bounds.height === shape.height) return shape;
					return withManualCanvasSize({ ...shape, ...bounds }, 'both');
				}
				return { ...shape, x: shape.x + delta.x, y: shape.y + delta.y };
			});
		}
		this.host.render();
	}

	public end(input: CanvasPointerInput): void {
		if (this.isDrawing) {
			this.drawing.update(input.world, { shift: input.event.shiftKey, alt: input.event.altKey });
			this.isDrawing = false;
			this.drawing.end();
			return;
		}
		const gesture = this.gesture!;
		this.clearGesture();
		if (!gesture.marquee) {
			if (gesture.penVertex !== undefined) { this.selection.selectNode(0, gesture.penVertex); }
			const path = gesture.preview[0];
			if (gesture.mergeTarget !== undefined && gesture.handle && path.kind === 'path') {
				const offset = path.network ? 0 : canvasPathContours(path).slice(0, gesture.handle.contourIndex).reduce((sum, contour) => sum + contour.nodes.length, 0);
				const result = mergeCanvasNetworkVertices(toCanvasVectorNetwork(path), new Set([offset + gesture.handle.nodeIndex, gesture.mergeTarget]), gesture.mergeTarget);
				if (result.network.edges.length) { this.commands.vector.update(withCanvasVectorNetwork(path, result.network)); this.selection.selectNode(0, result.vertices.get(gesture.mergeTarget)!); }
				else { this.commands.removeShapes(new Set([path.id])); }
				status(localize('sessions.design.networkNodesMerged', 'Nodes merged. Undo restores the separate nodes.'));
			} else if (gesture.connectionSource && path.kind === 'path') { void this.commitConnection(gesture.connectionSource, path, gesture.penVertex!); }
			else { this.commands.updateShapes(gesture.preview); }
		}
		this.host.render();
	}

	private clearGesture(): void {
		if (this.gesture?.resize) { this.host.viewport.style.removeProperty('cursor'); }
		this.gesture = undefined;
		this.selectionRect = undefined;
	}

	public cancel(): void {
		this.isDrawing = false; this.penVertex = undefined;
		const hadGesture = this.gesture !== undefined;
		this.clearGesture();
		this.drawing.cancel();
		if (hadGesture && !this.isDisposed) { this.host.render(); }
	}

	public cancelGesture(): void { this.penVertex = undefined; this.input.cancel(); }
}
