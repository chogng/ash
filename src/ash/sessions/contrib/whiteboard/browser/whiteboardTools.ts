import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { CustomCanvasTools } from '../../canvasEditor/browser/canvasEditorActions.js';
import { renderCanvasShapePicker } from '../../canvasEditor/browser/widget/canvasShapePicker.js';
import type { ICanvasEditor, CanvasShapeDrag, ICanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { CanvasTool } from '../../canvasEditor/common/canvasKinds.js';
import type { CanvasBounds } from '../../canvasEditor/common/canvasGeometry.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasPathData } from '../../canvasEditor/common/model/canvasVector.js';
import { hitTestCanvasShapes } from '../../canvasEditor/common/model/hitTest.js';
import type { ShapeEntry } from '../../canvasEditor/common/model/canvasShapes.js';
import { connectionSelection, createConnector, WhiteboardConnections } from './whiteboardConnections.js';
import { createWhiteboardShape, shapeContours, shapeNames, whiteboardLabel, type WhiteboardShape } from './whiteboardShapes.js';
import { CanvasVideos } from '../../canvasEditor/browser/canvasVideos.js';
import './whiteboard.css';

export const pickerId = 'sessions.artifacts.whiteboard.shapes';

export class WhiteboardTools extends Disposable implements ICanvasEditorContribution {
	private readonly connections: WhiteboardConnections;
	private readonly videos: CanvasVideos;
	public readonly exportFormats = new Map([
		['png', () => this.context.runFileOperation(() => this.context.workingCopy.exportDocument('png'))],
	]);
	private shape: WhiteboardShape = 'rectangle';
	private pickerOpen = false;

	constructor(private readonly context: ICanvasEditor, @IContextViewService private readonly views: IContextViewService,
		@IContextKeyService contextKeys: IContextKeyService) {
		super();
		CustomCanvasTools.bindTo(contextKeys).set(true);
		this.videos = this._register(new CanvasVideos(context));
		this.connections = this._register(new WhiteboardConnections(context));
		this._register(toDisposable(() => this.hidePicker()));
		this._register(addDisposableListener(context.canvasDomNode, 'dblclick', event => {
			if ((event.target as Element).closest('[contenteditable]') || context.currentTool !== CanvasTool.Select || context.interaction !== 'edit') { return; }
			const shapes = context.workingCopy.model.value.shapes;
			const point = context.toDesignPoint(event);
			const shape = hitTestCanvasShapes(shapes, point);
			const cell = shape?.kind === 'group' && shape.children.length > 2 ? hitTestCanvasShapes(shapes, point, true) : undefined;
			const label = cell?.kind === 'text' ? cell : shape && whiteboardLabel(shape);
			if (shape && label) {
				event.preventDefault();
				event.stopImmediatePropagation();
				context.text.edit(label.id, shape.id);
			}
		}, true));
		this._register(addDisposableListener(context.domNode, 'keydown', event => {
			if (event.target !== context.domNode || context.workingCopy.isBusy || context.interaction !== 'edit') { return; }
			if (event.key === 'Escape' && context.currentTool === CanvasTool.Rectangle) {
				context.setTool(CanvasTool.Select);
				event.preventDefault();
			}
			if (context.selection.ids.size !== 1 || !['Enter', 'F2'].includes(event.key)) { return; }
			const shape = context.workingCopy.model.value.shapes.find(shape => context.selection.ids.has(shape.id));
			const label = shape && whiteboardLabel(shape);
			if (shape && label) { event.preventDefault(); context.text.edit(label.id, shape.id); }
		}));
	}

	public importVideo() { return this.context.importMedia('video'); }

	public createShape(bounds: CanvasBounds, kind?: 'rectangle' | 'ellipse', drag?: CanvasShapeDrag): CanvasShape {
		if (!kind && this.shape === 'elbow' && drag) {
			const model = this.context.workingCopy.model;
			const from = hitTestCanvasShapes(model.value.shapes, drag.start);
			const to = hitTestCanvasShapes(model.value.shapes, drag.end);
			if (from && to && from.id !== to.id && from.kind !== 'frame' && to.kind !== 'frame') {
				const pair = connectionSelection(model, new Set([from.id, to.id]));
				if (pair) { return createConnector(...pair); }
			}
		}
		return createWhiteboardShape(kind ?? this.shape, bounds, drag);
	}

	public afterRender(scale: number, _shapes: readonly CanvasShape[], entries: readonly ShapeEntry[]): void {
		this.videos.update(scale, entries);
		if (this.context.workingCopy.isBusy) { this.hidePicker(); }
		this.connections.update(scale);
	}

	public setVisible(visible: boolean): void {
		if (!visible) { this.hidePicker(); this.connections.cancel(); this.videos.close(); }
	}

	private hidePicker(): void {
		if (this.pickerOpen) { this.views.hide(); }
	}

	public showPicker(): void {
		const { ownerDocument } = this.context;
		const anchor = this.context.toolbar.actions.getActionAnchor(pickerId);
		if (!anchor || this.context.workingCopy.isBusy) { return; }
		if (this.pickerOpen) { this.hidePicker(); return; }
		const content = h(ownerDocument, 'div', { className: 'ash-whiteboard-shapes', attributes: { role: 'toolbar', 'aria-label': localize('sessions.design.shapeTools', 'Shape tools') } });
		const kinds = Object.keys(shapeNames) as WhiteboardShape[];
		const { store, focus } = renderCanvasShapePicker(content, {
			items: kinds.map(id => ({ id, label: shapeNames[id].value, tooltip: shapeNames[id].value, checked: id === this.shape, enabled: true })),
			columns: 5, navigation: 'wrap',
			createIcon: (owner, { id: kind }) => {
				const height = kind === 'terminal' ? 10 : kind === 'database' || kind === 'diamond' || kind === 'ellipse' ? 18 : 15;
				const width = kind === 'database' || kind === 'person' || kind === 'document' ? 14 : 18;
				const d = canvasPathData(shapeContours(kind, width, height), { x: (22 - width) / 2, y: (22 - height) / 2, width, height });
				return svg(owner, 'svg', { attributes: { viewBox: '0 0 22 22', 'aria-hidden': 'true' } }, svg(owner, 'path', { attributes: { d } }));
			},
			onPick: ({ id }) => {
				this.hidePicker();
				this.shape = id;
				this.context.setTool(CanvasTool.Rectangle);
				this.context.focus();
			},
			onCancel: () => this.hidePicker(),
		});
		this.pickerOpen = this.views.show({
			anchor, content, anchorPosition: AnchorPosition.Above, gap: 8, presentation: 'menu',
			dropdownTrigger: anchor,
			closeOnTab: true,
			onHide: () => {
				this.pickerOpen = false;
				store.dispose();
			},
		});
		if (this.pickerOpen) {
			focus();
		} else { store.dispose(); }
	}
}
