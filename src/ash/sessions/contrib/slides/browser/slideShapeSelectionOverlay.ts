import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { toggleArtifactDetails } from '../../artifact/browser/artifactProperties.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import { canvasBounds } from '../../canvas/common/canvasGeometry.js';
import { canvasAlignmentOptions, canvasLayerOrderOptions } from '../../canvasEditor/browser/canvasEditorActions.js';
import type { CanvasEditorContributionContext } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import type { ShapeEntry } from '../../canvasEditor/common/model/hitTest.js';
import './media/slideShapeSelectionOverlay.css';

/** Handles receive canvas pointer capture. The toolbar sits outside the viewport so its buttons never start a drag. */
export class SlideShapeSelectionOverlay extends Disposable {
	private readonly handles: HTMLElement;
	private readonly toolbar: FloatingToolbar;

	constructor(
		private readonly context: CanvasEditorContributionContext,
		private readonly editor: CanvasEditorWidget,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
		@ICommandService commands: ICommandService,
	) {
		super();
		const { ownerDocument, canvasDomNode, selection } = context;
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
			ariaLabel: localize('sessions.artifacts.slides.shapeToolbar', 'Shape formatting'),
			compact: true, horizontalInset: 8, contextMenuProvider: provider,
			actionViewItemProvider: (action, options) => action instanceof SubmenuAction
				? new DropdownMenuActionViewItem(action, action.actions, provider, { ...options, iconOnly: true, indicator: action === align ? 'visible' : 'automatic', compactIndicator: true })
				: undefined,
		};
		this.toolbar = this._register(instantiation.createInstance(FloatingToolbar, canvasDomNode, options));
		const bar = this.toolbar.element;
		bar.hidden = true;
		bar.classList.add('ash-slide-shape-toolbar');
		this.toolbar.prependControl(editor.properties.createFillControl());
		this.toolbar.setActions([layers, new Separator(), align, new Separator(), {
			id: 'sessions.artifacts.slides.comment', label: localize({ bundle: 'ash.docs', key: 'addComment' }, 'Add comment'), tooltip: '', enabled: true,
			icon: Lxicon.shapeComment, run: () => {
				const [id] = selection.ids;
				if (id) editor.comments.open(id, this.handles, bar.offsetWidth > this.handles.getBoundingClientRect().width ? bar : this.handles);
			},
		}, {
				id: toggleArtifactDetails, label: localize('sessions.artifacts.slides.shapeProperties', 'Shape properties'), tooltip: '', enabled: true,
				icon: Lxicon.settings, run: () => commands.executeCommand(toggleArtifactDetails),
			}]);
		this._register(addDisposableListener(bar, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); context.focusCanvas(); }
		}));
	}

	private action(id: string, label: string, run: () => void): IAction {
		return { id: 'slides.' + id, label, tooltip: '', enabled: true, run: () => { run(); this.context.focusCanvas(); } };
	}

	update(entries: readonly ShapeEntry[]): void {
		const { viewport, canvasDomNode, selection, commands } = this.context;
		const selected = selection.ids.size === 1 ? entries.find(entry => selection.ids.has(entry.shape.id)) : undefined;
		const shape = selected?.world;
		const bar = this.toolbar.element;
		if (!shape || shape.visible === false ||
			selection.editingVector || selection.editingGradient || selection.editingBlur ||
			!(shape.kind === 'rectangle' && !shape.imagePlaceholder || shape.kind === 'ellipse' || shape.kind === 'path' && !shape.connector) ||
			commands.components.isInstanceChild(shape.id)) {
			if (bar.parentNode) {
				this.toolbar.actions.hideDropdown();
				bar.remove();
			}
			this.handles.hidden = true;
			return;
		}

		const { scale, panX, panY } = viewport;
		const x = panX + shape.x * scale, y = panY + shape.y * scale;
		const width = shape.width * scale, height = shape.height * scale;
		this.handles.hidden = false;
		this.handles.style.width = width + 'px';
		this.handles.style.height = height + 'px';
		this.handles.style.transform = `translate(${x}px, ${y}px) rotate(${shape.rotation}deg)`;
		if (canvasDomNode.classList.contains('moving')) return;

		const bounds = canvasBounds([shape]);
		const top = panY + bounds.y * scale, bottom = top + bounds.height * scale;
		const available = canvasDomNode.clientWidth;
		const limit = this.editor.toolbar.element.offsetTop;
		if (!bar.parentNode) this.editor.addOverlay(bar);
		bar.hidden = bottom < 0 || top > limit || panX + bounds.x * scale > available || panX + (bounds.x + bounds.width) * scale < 0;
		if (bar.hidden) return;
		const gap = 10;
		const left = Math.min(x + width / 2 - bar.offsetWidth / 2, available - bar.offsetWidth - gap);
		const lastTop = limit - bar.offsetHeight - gap;
		const preferred = bottom + gap <= lastTop ? bottom + gap : top - bar.offsetHeight - gap;
		bar.style.left = Math.round(Math.max(gap, left)) + 'px';
		bar.style.top = Math.round(Math.max(gap, Math.min(preferred, lastTop))) + 'px';
	}
}
