import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorPosition, ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import type { CanvasToolLayout } from '../../canvasEditor/browser/canvasEditorActions.js';
import type { CanvasEditorContributionContext, CanvasShapeDrag, ICanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import type { CanvasBounds } from '../../canvas/common/canvasGeometry.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasPathData } from '../../canvasEditor/common/model/canvasVector.js';
import { hitTestCanvasShapes } from '../../canvasEditor/common/model/hitTest.js';
import { connectionSelection, createConnector, WhiteboardConnections } from './whiteboardConnections.js';
import { createWhiteboardShape, shapeContours, shapeNames, whiteboardLabel, type WhiteboardShape } from './whiteboardShapes.js';
import { WhiteboardVideos } from './whiteboardVideos.js';
import './whiteboard.css';

const pickerId = 'sessions.artifacts.whiteboard.shapes';
const columns = 5;

export class WhiteboardTools extends Disposable implements ICanvasEditorContribution {
	private readonly connections: WhiteboardConnections;
	private readonly videos: WhiteboardVideos;
	public readonly exportFormats = new Map([
		['png', () => this.context.runFileOperation(() => this.context.workingCopy.exportDocument('png'))],
	]);
	private shape: WhiteboardShape = 'rectangle';
	private pickerOpen = false;

	constructor(private readonly context: CanvasEditorContributionContext, @IContextViewService private readonly views: IContextViewService) {
		super();
		this.videos = this._register(new WhiteboardVideos(context));
		this.connections = this._register(new WhiteboardConnections(context));
		this._register(toDisposable(() => this.hidePicker()));
		this._register(addDisposableListener(context.canvasDomNode, 'dblclick', event => {
			if ((event.target as Element).closest('[contenteditable]') || context.getTool() !== CanvasTool.Select || context.getInteraction() !== 'edit') { return; }
			const shapes = context.workingCopy.model.value.shapes;
			const point = context.toDesignPoint(event);
			const shape = hitTestCanvasShapes(shapes, point);
			const cell = shape?.kind === 'group' && shape.children.length > 2 ? hitTestCanvasShapes(shapes, point, true) : undefined;
			const label = cell?.kind === 'text' ? cell : shape && whiteboardLabel(shape);
			if (shape && label) {
				event.preventDefault();
				event.stopImmediatePropagation();
				context.editText(label.id, shape.id);
			}
		}, true));
		this._register(addDisposableListener(context.editorDomNode, 'keydown', event => {
			if (event.target !== context.editorDomNode || context.workingCopy.isBusy || context.getInteraction() !== 'edit') { return; }
			if (event.key === 'Escape' && context.getTool() === CanvasTool.Rectangle) {
				context.setTool(CanvasTool.Select);
				event.preventDefault();
			}
			if (context.selection.ids.size !== 1 || !['Enter', 'F2'].includes(event.key)) { return; }
			const shape = context.workingCopy.model.value.shapes.find(shape => context.selection.ids.has(shape.id));
			const label = shape && whiteboardLabel(shape);
			if (shape && label) { event.preventDefault(); context.editText(label.id, shape.id); }
		}));
	}

	public getDocumentActions(): readonly IAction[] {
		const { workingCopy } = this.context;
		const video = localize('sessions.design.importVideo', 'Import video');
		const png = localize('sessions.design.exportPng', 'Export PNG');
		return [
			{ id: 'sessions.artifacts.whiteboard.video', label: video, tooltip: video, enabled: !workingCopy.isBusy && this.context.getInteraction() === 'edit', run: () => this.context.importVideo() },
			{ id: 'sessions.artifacts.whiteboard.exportPng', label: png, tooltip: png, enabled: !workingCopy.isBusy && workingCopy.model.value.shapes.length > 0, run: this.exportFormats.get('png')! },
		];
	}

	public readonly toolLayout: CanvasToolLayout = (tools, documents, modes) => {
		const shapes = localize('sessions.design.shapeTools', 'Shape tools');
		const image = documents.get('importImage')!;
		const video = localize('sessions.artifacts.whiteboard.video', 'Video');
		const options = localize('sessions.artifacts.canvasEditorModes', 'Editor modes');
		return [
			tools.get(CanvasTool.Select)!, tools.get(CanvasTool.Hand)!, tools.get(CanvasTool.Text)!, tools.get(CanvasTool.Pen)!,
			{ ...tools.get(CanvasTool.Rectangle)!, id: pickerId, label: shapes, tooltip: shapes, icon: Lxicon.shape, run: () => this.showPicker() },
			new ToolBarMenu('sessions.artifacts.whiteboard.media', localize('sessions.artifacts.whiteboard.insertMedia', 'Insert media'), [
				{ ...image, label: localize('sessions.artifacts.whiteboard.image', 'Image'), icon: Lxicon.image },
				{ id: 'sessions.artifacts.whiteboard.video', label: video, tooltip: video, icon: Lxicon.play, enabled: image.enabled, run: () => this.context.importVideo() },
			], Lxicon.image),
			new ToolBarMenu('sessions.artifacts.whiteboard.options', options, [documents.get('addFrame')!, ...modes], Lxicon.layers, { indicator: 'automatic' }),
		];
	};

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

	public afterRender(scale: number, shapes: readonly CanvasShape[]): void {
		this.videos.update(scale, shapes);
		if (this.context.workingCopy.isBusy) { this.hidePicker(); }
		this.connections.update(scale);
	}

	public setVisible(visible: boolean): void {
		if (!visible) { this.hidePicker(); this.connections.cancel(); this.videos.close(); }
	}

	private hidePicker(): void {
		if (this.pickerOpen) { this.views.hide(); }
	}

	private showPicker(): void {
		const { editorDomNode, ownerDocument } = this.context;
		const anchor = editorDomNode.querySelector<HTMLButtonElement>(`[data-action-id="${pickerId}"] button`)
			?? editorDomNode.querySelector<HTMLButtonElement>('.ash-floating-toolbar .ash-toolbar-more-actions button');
		if (!anchor || this.context.workingCopy.isBusy) { return; }
		if (this.pickerOpen) { this.hidePicker(); return; }
		const content = h(ownerDocument, 'div', { className: 'ash-whiteboard-shapes', attributes: { role: 'toolbar', 'aria-label': localize('sessions.design.shapeTools', 'Shape tools') } });
		const store = new DisposableStore();
		const kinds = Object.keys(shapeNames) as WhiteboardShape[];
		const buttons = kinds.map(kind => {
			const title = shapeNames[kind].value;
			const button = store.add(new Button(content, {
				label: '', ariaLabel: title, title, checked: kind === this.shape,
				onClick: () => {
					this.hidePicker();
					this.shape = kind;
					this.context.setTool(CanvasTool.Rectangle);
					this.context.focusCanvas();
				},
			})).element;
			const height = kind === 'terminal' ? 10 : kind === 'database' || kind === 'diamond' || kind === 'ellipse' ? 18 : 15;
			const width = kind === 'database' || kind === 'person' || kind === 'document' ? 14 : 18;
			const d = canvasPathData(shapeContours(kind, width, height), { x: (22 - width) / 2, y: (22 - height) / 2, width, height });
			button.append(svg(ownerDocument, 'svg', { attributes: { viewBox: '0 0 22 22', 'aria-hidden': 'true' } }, svg(ownerDocument, 'path', { attributes: { d } })));
			button.tabIndex = kind === this.shape ? 0 : -1;
			return button;
		});
		store.add(addDisposableListener(content, 'keydown', event => {
			const index = buttons.findIndex(button => button === event.target);
			const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, Home: -index, End: buttons.length - index - 1 };
			if (event.key === 'Tab') { this.hidePicker(); anchor.focus(); return; }
			if (index < 0 || !(event.key in steps)) { return; }
			event.preventDefault();
			event.stopPropagation();
			buttons[index].tabIndex = -1;
			const next = buttons[(index + steps[event.key] + buttons.length) % buttons.length];
			next.tabIndex = 0;
			next.focus();
		}));
		this.pickerOpen = this.views.show({
			anchor, content, anchorPosition: AnchorPosition.Above, gap: 8, presentation: 'menu',
			isTargetWithin: target => anchor.contains(target),
			onHide: reason => {
				this.pickerOpen = false;
				store.dispose();
				anchor.setAttribute('aria-expanded', 'false');
				if (reason === ContextViewHideReason.Escape) { anchor.focus(); }
			},
		});
		if (this.pickerOpen) {
			anchor.setAttribute('aria-expanded', 'true');
			buttons[kinds.indexOf(this.shape)].focus();
		} else { store.dispose(); }
	}
}
