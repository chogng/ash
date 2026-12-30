import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { FreehandStroke } from '../../../../../base/common/freehandStroke.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { CanvasPoint } from '../../common/canvasGeometry.js';
import type { CanvasPathNode, CanvasShape } from '../../common/model/canvasDocument.js';
import type { ICanvasEditor, ICanvasEditorContribution } from '../canvasEditorBrowser.js';
import { CanvasEditorMode, CanvasTool } from '../../common/canvasKinds.js';

/** Drafts stay outside history; completing a shape or stroke commits exactly one edit. */
export class CanvasDrawingController extends Disposable {
	private readonly changeEmitter = this._register(new Emitter<void>());
	public readonly onDidChange = this.changeEmitter.event;
	private start: CanvasPoint | undefined;
	private nodes: { x: number; y: number; incoming: CanvasPoint; outgoing: CanvasPoint; mirroring?: CanvasPathNode['mirroring']; }[] = [];
	private draft: CanvasShape | undefined;
	private isPen = false;
	private freehand: FreehandStroke | undefined;

	constructor(private readonly host: ICanvasEditor, private readonly tools?: ICanvasEditorContribution) {
		super();
	}

	public get preview(): CanvasShape | undefined { return this.draft; }

	public cancel(): void {
		const hadDraft = !!this.draft;
		this.start = undefined;
		this.draft = undefined;
		this.nodes = [];
		this.isPen = false;
		this.freehand = undefined;
		if (hadDraft && !this.isDisposed) { this.changeEmitter.fire(); }
	}

	public begin(point: CanvasPoint, modifiers?: { shift: boolean; alt: boolean; tolerance: number; }): boolean {
		const tool = this.host.currentTool;
		if (this.host.interaction !== 'edit' || [CanvasTool.Select, CanvasTool.Hand].includes(tool)) { return false; }
		if (this.isPen && this.nodes.length >= 2 && Math.hypot(point.x - this.nodes[0].x, point.y - this.nodes[0].y) <= (modifiers?.tolerance ?? 8)) {
			if (this.draft?.kind === 'path') { this.draft = { ...this.draft, closed: true }; }
			this.finish(); return true;
		}
		if (modifiers?.shift && this.isPen && this.nodes.length) { point = this.constrain(this.nodes.at(-1)!, point); }
		this.start = point;
		this.isPen = tool === CanvasTool.Pen && this.host.currentMode === CanvasEditorMode.Design;
		this.freehand = tool === CanvasTool.Pen && this.host.currentMode === CanvasEditorMode.Draw ? new FreehandStroke(point) : undefined;
		if (tool === CanvasTool.Text) {
			this.draft = { id: generateUuid(), kind: 'text', ...point, width: 1, height: 1, rotation: 0, fill: '#808080', text: localize('sessions.design.text', 'Text'), fontSize: 24, textAutoResize: 'width' };
		} else if (tool === CanvasTool.Pen) {
			if (!this.freehand) this.nodes.push({ ...point, incoming: point, outgoing: point });
			this.updatePath();
		} else {
			this.draft = this.tools?.createShape?.({ ...point, width: 1, height: 1 }, tool === CanvasTool.Ellipse ? 'ellipse' : undefined)
				?? { id: generateUuid(), kind: tool === CanvasTool.Rectangle ? 'rectangle' : 'ellipse', ...point, width: 1, height: 1, rotation: 0, fill: '#808080' };
		}
		this.changeEmitter.fire();
		return true;
	}

	public update(point: CanvasPoint, modifiers?: { shift: boolean; alt: boolean; }): void {
		if (this.freehand) {
			if (!this.freehand.append(point)) return;
			this.updatePath();
		} else if (this.isPen) {
			const node = this.nodes.at(-1)!;
			if (modifiers?.shift) { point = this.constrain(node, point); }
			node.outgoing = point;
			if (!modifiers?.alt) { node.incoming = { x: 2 * node.x - point.x, y: 2 * node.y - point.y }; }
			node.mirroring = modifiers?.alt ? 'none' : 'angle-length';
			this.updatePath();
		} else if (this.draft && this.start) {
			const bounds = { x: Math.min(this.start.x, point.x), y: Math.min(this.start.y, point.y), width: Math.max(1, Math.abs(point.x - this.start.x)), height: Math.max(1, Math.abs(point.y - this.start.y)) };
			this.draft = this.draft.kind !== 'text' && this.tools?.createShape
				? this.tools.createShape(bounds, this.host.currentTool === CanvasTool.Ellipse ? 'ellipse' : undefined, { start: this.start, end: point })
				: { ...this.draft, ...bounds };
		}
		if (this.draft?.kind === 'text' && this.start && Math.hypot(point.x - this.start.x, point.y - this.start.y) > 3) { this.draft = { ...this.draft, textAutoResize: 'none' }; }
		this.changeEmitter.fire();
	}

	public end(): void { if (!this.isPen) { this.finish(); } }

	public complete(): boolean {
		if (!this.isPen) { return false; }
		this.finish();
		return true;
	}

	private updatePath(): void {
		// A stable local box keeps the draft independent of canvas zoom.
		const source = this.freehand?.points.map(point => ({ ...point, incoming: point, outgoing: point, mirroring: undefined })) ?? this.nodes;
		const points = source.flatMap(node => [node, node.incoming, node.outgoing]);
		const x = Math.min(...points.map(point => point.x));
		const y = Math.min(...points.map(point => point.y));
		const width = Math.max(1, Math.max(...points.map(point => point.x)) - x);
		const height = Math.max(1, Math.max(...points.map(point => point.y)) - y);
		const normalize = (point: CanvasPoint): CanvasPoint => ({ x: (point.x - x) / width, y: (point.y - y) / height });
		const nodes: CanvasPathNode[] = source.map(node => ({ ...normalize(node), incoming: normalize(node.incoming), outgoing: normalize(node.outgoing), mirroring: node.mirroring }));
		if (nodes.length === 1) { nodes.push(nodes[0]); }
		this.draft = { id: this.draft?.id ?? generateUuid(), kind: 'path', x, y, width, height, rotation: 0, fill: '#808080', strokeWidth: 2, closed: false, nodes };
	}

	private constrain(origin: CanvasPoint, target: CanvasPoint): CanvasPoint {
		const angle = Math.round(Math.atan2(target.y - origin.y, target.x - origin.x) / (Math.PI / 4)) * Math.PI / 4;
		const distance = Math.hypot(target.x - origin.x, target.y - origin.y);
		return { x: origin.x + Math.cos(angle) * distance, y: origin.y + Math.sin(angle) * distance };
	}

	private finish(): void {
		const shape = this.preview;
		const custom = this.tools?.createShape && [CanvasTool.Rectangle, CanvasTool.Ellipse].includes(this.host.currentTool);
		const canCommit = shape && (custom || shape.kind !== 'path' || (this.freehand?.points.length ?? this.nodes.length) >= 2);
		this.cancel();
		if (canCommit) {
			this.host.commands.insertShape(shape.kind === 'text' && this.tools?.createText ? this.tools.createText(shape) : shape);
			if (custom || (shape.kind === 'text' && this.tools?.createText)) { this.host.setTool(CanvasTool.Select); }
			this.host.selectShape(shape.id);
			if (shape.kind === 'text') { this.host.text.edit(shape.id); }
		}
	}
}
