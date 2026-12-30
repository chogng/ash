import { h } from '../../../../../base/browser/dom.js';
import type { ColorPicker } from '../../../../../base/browser/ui/colorPicker/colorPicker.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Color } from '../../../../../base/common/color.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { createActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { artifactFloatingToolbarOptions } from '../../../artifact/browser/artifactToolbarActions.js';
import { artifactDropdownProvider } from '../../../artifact/browser/artifactContextMenu.js';
import { canvasBounds, type CanvasFrame } from '../../common/canvasGeometry.js';
import { CanvasTool } from '../../common/canvasKinds.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import type { ShapeEntry } from '../../common/model/hitTest.js';
import { CanvasColorItem } from './canvasColorPicker.js';
import type { CanvasEditorWidget } from './canvasEditorWidget.js';
import { CanvasSelectionToolbar, type ICanvasSelectionToolbarOptions } from './canvasSelectionToolbar.js';
import { canvasCanModify, canvasCanScale, canvasFillCommand, canvasObjectSelection, canvasObjectType } from './canvasObjectContext.js';

/** One editor owns the menu, the selection it addresses and the anchor for object comments. */
export class CanvasObjectToolbar extends Disposable {
	private readonly handles: HTMLElement;
	private toolbar?: CanvasSelectionToolbar;
	private picker?: ColorPicker;
	private targets: readonly CanvasShape[] = [];

	constructor(
		readonly editor: CanvasEditorWidget,
		private readonly services: IInstantiationService,
	) {
		super();
		this.handles = h(editor.ownerDocument, 'div', { className: 'ash-canvas-resize-handles', properties: { hidden: true }, attributes: { 'aria-hidden': 'true' } },
			...['nw', 'ne', 'sw', 'se'].map(corner => h(editor.ownerDocument, 'span', { attributes: { 'data-canvas-resize': corner } })));
		editor.canvasDomNode.append(this.handles);
		this._register(toDisposable(() => this.handles.remove()));
	}

	private createToolbar(): CanvasSelectionToolbar {
		const { editor, services } = this;
		const provider = artifactDropdownProvider(services.get(IContextMenuService));
		const picker = this.picker = this.editor.properties.createFillPicker('swatch');
		return this._register(services.createInstance(CanvasSelectionToolbar, editor, {
			menuId: Menus.CanvasObjectToolbar, actionContext: editor, className: 'ash-canvas-object-toolbar', gap: 10,
			ariaLabel: localize('sessions.artifacts.canvas.shapeToolbar', 'Shape formatting'),
			toolbarOptions: artifactFloatingToolbarOptions, horizontalInset: 8, contextMenuProvider: provider,
			responsiveBehavior: { overflowsLast: action => action.id === canvasFillCommand },
			actionViewItemProvider: (action, options) => {
				if (action.id === canvasFillCommand) return new CanvasColorItem(action, picker);
				if (action instanceof SubmenuItemAction) {
					return new DropdownMenuActionViewItem(action, action.actions, provider, { ...options, iconOnly: true, indicator: 'visible', compactIndicator: true });
				}
				return createActionViewItem(action, provider, { ...options, iconOnly: true });
			},
		} satisfies ICanvasSelectionToolbarOptions));
	}

	get current(): readonly CanvasShape[] | undefined {
		const { editor } = this;
		if (this.isDisposed || !this.targets.length || editor.interaction !== 'edit' || editor.currentTool !== CanvasTool.Select || !editor.getSelectionArea()) return undefined;
		return this.targets === editor.objectContext.current ? this.targets : undefined;
	}

	get selectionAnchor(): { anchor: HTMLElement; horizontalAnchor: HTMLElement; } | undefined {
		if (!this.toolbar || !this.current) return undefined;
		const bar = this.toolbar.element;
		const anchor = this.handles.hidden ? bar : this.handles;
		return { anchor, horizontalAnchor: bar.offsetWidth > anchor.getBoundingClientRect().width ? bar : anchor };
	}

	update(selected: readonly ShapeEntry[]): void {
		const { selection, contextKeys: scope } = this.editor;
		const targets = this.editor.objectContext.current;
		if (!targets || !this.editor.canRun(canvasCanModify.isEqualTo(true)) || this.editor.currentTool !== CanvasTool.Select ||
			selection.editingHandles || !this.editor.getSelectionArea()) return this.hide();

		const single = selected.length === 1 ? selected[0] : undefined;
		const frame = single?.world ?? { ...canvasBounds(selected.map(item => item.world)), rotation: 0 };
		this.updateHandles(this.editor.canRun(canvasCanScale.isEqualTo(true)) ? frame : undefined);
		if (single?.shape.kind === 'text') return this.hideToolbar();

		if (!selection.matches(this.targets)) this.hideToolbar();
		this.toolbar ??= this.createToolbar();
		if (targets !== this.targets) {
			this.targets = targets;
			scope.setContext(canvasObjectSelection.key, true);
			const type = scope.getValue<string>(canvasObjectType.key);
			this.toolbar.actions.setAriaLabel(type === 'image' ? localize('sessions.artifacts.canvas.imageToolbar', 'Image formatting')
				: type === 'multiple' || type === 'group' || type === 'label' || type === 'video' ? localize('sessions.artifacts.canvas.objectToolbar', 'Object formatting')
					: localize('sessions.artifacts.canvas.shapeToolbar', 'Shape formatting'));
		}
		this.toolbar.show(frame);
	}

	get fillColor(): string {
		return Color.Format.CSS.formatHexA(this.picker!.color, true);
	}

	async replaceImage(shape: CanvasShape): Promise<void> {
		const { editor } = this;
		const { selection, workingCopy } = editor;
		const target = shape.kind === 'image' ? { imageId: shape.id } : { placeholderId: shape.id };
		// Opening the file picker makes the working copy busy and hides the toolbar.
		const isCurrent = () => editor.canRun(undefined) && editor.interaction === 'edit' &&
			editor.currentTool === CanvasTool.Select && selection.ids.size === 1 && selection.ids.has(shape.id) &&
			editor.selectedShapes[0] === shape;
		await workingCopy.importMedia({ ...target, isCurrent }, 'image');
		if (editor.canRun(undefined) && selection.ids.has(shape.id)) editor.focus();
	}

	private updateHandles(frame: CanvasFrame | undefined): void {
		this.handles.hidden = !frame;
		if (!frame) return;
		const { scale, panX, panY } = this.editor.viewport;
		this.handles.style.width = frame.width * scale + 'px';
		this.handles.style.height = frame.height * scale + 'px';
		this.handles.style.transform = `translate(${panX + frame.x * scale}px, ${panY + frame.y * scale}px) rotate(${frame.rotation}deg)`;
	}

	hide(): void {
		this.updateHandles(undefined);
		this.hideToolbar();
	}

	private hideToolbar(): void {
		if (!this.targets.length) return;
		this.targets = [];
		this.toolbar?.hide();
		this.editor.contextKeys.setContext(canvasObjectSelection.key, false);
		this.picker?.cancel();
	}
}
