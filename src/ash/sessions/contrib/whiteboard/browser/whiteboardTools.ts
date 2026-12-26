import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { canEditCanvas, canSelectTool, canvasEditor, canvasModeMenu, currentTool, whiteboard, type CanvasTarget } from '../../canvasEditor/browser/canvasEditorActions.js';
import type { CanvasEditorContributionContext, CanvasShapeDrag, ICanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import type { CanvasBounds } from '../../canvas/common/canvasGeometry.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasPathData } from '../../canvasEditor/common/model/canvasVector.js';
import { hitTestCanvasShapes } from '../../canvasEditor/common/model/hitTest.js';
import { connectionSelection, createConnector, WhiteboardConnections } from './whiteboardConnections.js';
import { createWhiteboardShape, shapeContours, shapeNames, whiteboardLabel, type WhiteboardShape } from './whiteboardShapes.js';
import { CanvasVideos } from '../../canvasEditor/browser/canvasVideos.js';
import './whiteboard.css';

const pickerId = 'sessions.artifacts.whiteboard.shapes';
const media = new MenuId('sessions.artifacts.whiteboard.media');
const toolbar = Menus.ArtifactFloatingToolbar;
registerAction2(class PickWhiteboardShape extends Action2 {
	constructor() {
		super({
			id: pickerId, title: localize2('sessions.design.shapeTools', 'Shape tools'), icon: Lxicon.shape,
			menu: { id: toolbar, group: 'navigation_1', order: 4, when: whiteboard },
			precondition: canSelectTool.isEqualTo(true), toggled: currentTool.isEqualTo(CanvasTool.Rectangle),
		});
	}
	override run(_accessor: ServicesAccessor, target?: CanvasTarget) {
		canvasEditor(target)?.getContribution<WhiteboardTools>('whiteboard')?.showPicker();
	}
});

MenusRegistry.appendMenuItems([
	{ id: toolbar, item: { submenu: media, title: localize2('sessions.artifacts.whiteboard.insertMedia', 'Insert media'), icon: Lxicon.image, group: 'navigation_1', order: 5, when: whiteboard } },
	{ id: toolbar, item: { submenu: canvasModeMenu, title: localize2('sessions.artifacts.canvasEditorModes', 'Editor modes'), icon: Lxicon.layers, group: 'navigation_1', order: 6, when: whiteboard } },
	{ id: media, item: { command: { id: 'sessions.design.importImage', title: localize2('sessions.artifacts.whiteboard.image', 'Image'), icon: Lxicon.image, precondition: canEditCanvas.isEqualTo(true) }, order: 0 } },
]);

registerAction2(class ImportWhiteboardVideo extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.whiteboard.video', title: localize2('sessions.artifacts.whiteboard.video', 'Video'), icon: Lxicon.play,
			menu: { id: media, order: 1 }, precondition: canEditCanvas.isEqualTo(true),
		});
	}
	override run(_accessor: ServicesAccessor, target?: CanvasTarget) {
		return canvasEditor(target)?.getContribution<WhiteboardTools>('whiteboard')?.importVideo();
	}
});

const columns = 5;

export class WhiteboardTools extends Disposable implements ICanvasEditorContribution {
	private readonly connections: WhiteboardConnections;
	private readonly videos: CanvasVideos;
	public readonly exportFormats = new Map([
		['png', () => this.context.runFileOperation(() => this.context.workingCopy.exportDocument('png'))],
	]);
	private shape: WhiteboardShape = 'rectangle';
	private pickerOpen = false;

	constructor(private readonly context: CanvasEditorContributionContext, @IContextViewService private readonly views: IContextViewService) {
		super();
		this.videos = this._register(new CanvasVideos(context));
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

	public importVideo() { return this.context.importVideo(); }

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

	public showPicker(): void {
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
			dropdownTrigger: anchor,
			closeOnTab: true,
			onHide: () => {
				this.pickerOpen = false;
				store.dispose();
			},
		});
		if (this.pickerOpen) {
			buttons[kinds.indexOf(this.shape)].focus();
		} else { store.dispose(); }
	}
}
