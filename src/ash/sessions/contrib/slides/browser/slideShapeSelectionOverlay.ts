import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { toggleArtifactDetails } from '../../artifact/browser/artifactProperties.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import { canvasBounds } from '../../canvas/common/canvasGeometry.js';
import { canvasAlignmentOptions, canvasLayerOrderOptions } from '../../canvasEditor/browser/canvasEditorActions.js';
import type { CanvasEditorContributionContext } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import type { ShapeEntry } from '../../canvasEditor/common/model/hitTest.js';
import { rulerInset } from './slideRulers.js';
import type { SlidesView } from './slidesView.js';
import { SlideTextToolbar } from './slideTextToolbar.js';
import './media/slideShapeSelectionOverlay.css';

/** Handles receive canvas pointer capture. The toolbar sits outside the viewport so its buttons never start a drag. */
export class SlideShapeSelectionOverlay extends Disposable {
	private readonly handles: HTMLElement;
	private readonly toolbar: FloatingToolbar;
	private readonly text: SlideTextToolbar;
	private selection: { toolbar: FloatingToolbar; shape: ShapeEntry['world']; } | undefined;

	constructor(
		private readonly context: CanvasEditorContributionContext,
		private readonly editor: CanvasEditorWidget,
		private readonly view: SlidesView,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
		@ICommandService commands: ICommandService,
	) {
		super();
		const { ownerDocument, canvasDomNode, selection } = context;
		const fitArea = context.editorDomNode.querySelector<HTMLElement>('.ash-canvas-page-fit') ?? canvasDomNode;
		this.handles = h(ownerDocument, 'div', { className: 'ash-slide-shape-handles', properties: { hidden: true }, attributes: { 'aria-hidden': 'true' } },
			...['nw', 'ne', 'sw', 'se'].map(corner => h(ownerDocument, 'span', { attributes: { 'data-canvas-resize': corner } })));
		canvasDomNode.append(this.handles);
		this._register(toDisposable(() => this.handles.remove()));

		const provider = artifactDropdownProvider(menus);
		const layers = new SubmenuAction('slides.layers', localize('sessions.design.layers', 'Layers'),
			canvasLayerOrderOptions.map(([order, label]) => this.action(order, label, () => context.commands.reorder(selection.ids, order))), Lxicon.layers);
		const align = new SubmenuAction('slides.align', localize('sessions.artifacts.slides.align', 'Align'),
			canvasAlignmentOptions.map(([axis, alignment, label]) => this.action(axis + alignment, label, () => context.commands.align(selection.ids, axis, alignment))), Lxicon.alignLeft);

		const options: IFloatingToolbarOptions = {
			menuId: Menus.SlidesShapeToolbar,
			ariaLabel: localize('sessions.artifacts.slides.shapeToolbar', 'Shape formatting'),
			horizontalInset: 8, contextMenuProvider: provider,
			actionViewItemProvider: (action, options) => action instanceof SubmenuAction
				? new DropdownMenuActionViewItem(action, action.actions, provider, { ...options, iconOnly: true, indicator: action === align ? 'visible' : 'automatic', compactIndicator: true })
				: undefined,
		};
		this.toolbar = this._register(instantiation.createInstance(FloatingToolbar, fitArea, options));
		const bar = this.toolbar.element;
		bar.hidden = true;
		bar.classList.add('ash-slide-selection-toolbar', 'ash-slide-shape-toolbar');
		this.toolbar.prependControl(editor.properties.createFillControl('swatch'));
		const comment: IAction = {
			id: 'sessions.artifacts.slides.comment', label: localize({ bundle: 'ash.docs', key: 'addComment' }, 'Add comment'), tooltip: '', enabled: true,
			icon: Lxicon.shapeComment, run: () => {
				const [id] = selection.ids;
				if (id) editor.comments.open(id, this.handles, bar.offsetWidth > this.handles.getBoundingClientRect().width ? bar : this.handles);
			},
		};
		const properties: IAction = {
			id: toggleArtifactDetails, label: localize('sessions.artifacts.slides.shapeProperties', 'Shape properties'), tooltip: '', enabled: true,
			icon: Lxicon.settings, run: () => commands.executeCommand(toggleArtifactDetails),
		};
		this.toolbar.setActions([layers, new Separator(), align, new Separator(), comment, properties]);
		this.text = this._register(instantiation.createInstance(SlideTextToolbar, context, editor.text, fitArea, [
			{
				...comment, run: () => {
					const [id] = selection.ids;
					if (id) editor.comments.open(id, this.text.toolbar.element);
				}
			},
			{ ...properties, label: localize('sessions.artifacts.slides.textProperties', 'Text properties') },
		]));
		this._register(observeResize([bar, this.text.toolbar.element], () => {
			if (this.selection) this.position(this.selection.toolbar, this.selection.shape);
		}));
		this._register(addDisposableListener(bar, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); context.focusCanvas(); }
		}));
	}

	private action(id: string, label: string, run: () => void): IAction {
		return { id: 'slides.' + id, label, tooltip: '', enabled: true, run: () => { run(); this.context.focusCanvas(); } };
	}

	update(entries: readonly ShapeEntry[]): void {
		const { viewport, selection, commands } = this.context;
		const selected = selection.ids.size === 1 ? entries.find(entry => selection.ids.has(entry.shape.id)) : undefined;
		const shape = selected?.world;
		// A slide is the root frame. Only its objects have resize handles, independently of their toolbar.
		const resizable = shape && !!selected.parent && !shape.locked && shape.visible !== false && !(shape.kind === 'path' && shape.connector) &&
			!selection.editingVector && !selection.editingGradient && !selection.editingBlur && !commands.components.isInstanceChild(shape.id);
		const isText = resizable && shape.kind === 'text';
		const isShape = resizable && (shape.kind === 'rectangle' && !shape.imagePlaceholder || shape.kind === 'ellipse' || shape.kind === 'path');
		this.selection = isText || isShape ? { toolbar: isText ? this.text.toolbar : this.toolbar, shape } : undefined;
		this.text.update(isText ? shape.id : undefined);
		if (!isText) this.text.toolbar.element.remove();
		if (!isShape && this.toolbar.element.parentNode) {
			this.toolbar.actions.hideDropdown();
			this.toolbar.element.remove();
		}
		this.handles.hidden = !resizable;
		if (!resizable) return;
		const { scale, panX, panY } = viewport;
		this.handles.style.width = shape.width * scale + 'px';
		this.handles.style.height = shape.height * scale + 'px';
		this.handles.style.transform = `translate(${panX + shape.x * scale}px, ${panY + shape.y * scale}px) rotate(${shape.rotation}deg)`;
		if (this.selection) this.position(this.selection.toolbar, shape);
	}

	private position(toolbar: FloatingToolbar, shape: ShapeEntry['world']): void {
		const { canvasDomNode, viewport: { scale, panX, panY } } = this.context;
		if (canvasDomNode.classList.contains('moving')) return;
		const bar = toolbar.element;
		const bounds = canvasBounds([shape]);
		const top = panY + bounds.y * scale, bottom = top + bounds.height * scale;
		const area = this.view.selectionArea;
		if (!area) return;
		const mounting = !bar.parentNode || bar.hidden;
		if (!bar.parentNode) this.editor.addOverlay(bar);
		bar.hidden = bottom < area.top || top > area.bottom || panX + bounds.x * scale > area.right || panX + (bounds.x + bounds.width) * scale < area.left;
		if (bar.hidden) return;
		if (mounting) toolbar.actions.relayout();
		const gap = shape.kind === 'text' ? 8 : 10;
		const center = panX + (shape.x + shape.width / 2) * scale;
		const left = center - bar.offsetWidth / 2;
		const lastTop = area.bottom - bar.offsetHeight - gap;
		let preferred = bottom + gap <= lastTop ? bottom + gap : top - bar.offsetHeight - gap;
		// In a narrow stage the row above a selection may already be occupied by the ruler.
		if (area.rulerTop !== undefined && preferred < area.rulerTop + rulerInset + gap && preferred + bar.offsetHeight > area.rulerTop - gap) {
			const above = area.rulerTop - bar.offsetHeight - gap;
			preferred = above >= area.top + gap ? above : area.rulerTop + rulerInset + gap;
		}
		bar.style.left = Math.round(Math.max(area.left + 8, Math.min(left, area.right - bar.offsetWidth - 8))) + 'px';
		bar.style.top = Math.round(Math.max(area.top + gap, Math.min(preferred, lastTop))) + 'px';
	}
}
