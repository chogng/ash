import { addDisposableListener, isElement } from '../../../../../base/browser/dom.js';
import type { ContextMenuAnchor } from '../../../../../base/browser/contextmenu.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactContextMenu } from '../../../artifact/browser/artifactContextMenu.js';
import type { CanvasPoint } from '../../common/canvasGeometry.js';
import { canvasCanModify, canvasCanRetrySave } from './canvasObjectContext.js';
import type { CanvasEditorWidget } from './canvasEditorWidget.js';

export interface CanvasMenuTarget {
	readonly point?: CanvasPoint;
	readonly isCurrent: () => boolean;
}

export class CanvasContextMenu extends Disposable {
	private readonly menu: ArtifactContextMenu;

	constructor(
		private readonly editor: CanvasEditorWidget,
		services: IInstantiationService,
	) {
		super();
		this.menu = this._register(services.createInstance(ArtifactContextMenu, { getActionsContext: () => editor }));
		this._register(addDisposableListener(editor.canvasDomNode, 'contextmenu', event => this.onContextMenu(event)));
	}

	private onContextMenu(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		const { editor } = this;
		const anchor = { x: event.clientX, y: event.clientY, targetWindow: editor.ownerDocument.defaultView! };
		if (editor.workingCopy.isBusy) return this.show(anchor);
		if (!editor.isCanvasEditing) return;
		const point = editor.toDesignPoint(event);
		const hit = editor.hitTest(point);
		const id = hit?.id === editor.currentPage?.id ? undefined : hit?.id;
		const ids = editor.selection.ids;
		const handle = isElement(event.target) && event.target.closest('[data-canvas-resize]');
		if (id && !ids.has(id) && !handle) editor.selectShape(id);
		else if (!id && ids.size && !handle) editor.selectShapes([]);
		this.show(anchor, undefined, point);
	}

	/** Keep the editing overlay and its character range alive while the menu has focus. */
	showText(source: HTMLElement | MouseEvent): void {
		const { editor } = this;
		const { text } = editor;
		if (!editor.isCanvasEditing || !text.range || editor.workingCopy.isBusy) return;
		const isCurrent = editor.captureSelection();
		this.menu.show({
			menuId: Menus.CanvasTextContext, contextKeyService: this.editor.contextKeys, autoSelectFirstItem: isElement(source),
			anchor: isElement(source) ? source : { x: source.clientX, y: source.clientY, targetWindow: this.editor.ownerDocument.defaultView! },
			commandArg: { isCurrent } satisfies CanvasMenuTarget, restoreFocus: () => { if (isCurrent()) text.focus(); },
		});
	}

	show(anchor: ContextMenuAnchor, restoreFocus = () => this.editor.focus(), point?: CanvasPoint): void {
		const { workingCopy, contextKeys } = this.editor;
		if (!this.editor.canRun(undefined) || workingCopy.isRestoring) return;
		contextKeys.setContext(canvasCanRetrySave.key, workingCopy.needsSaveRetry);
		// A failed restore has no editable canvas yet. Keep only the recovery action available.
		if (workingCopy.isBusy) {
			if (workingCopy.needsSaveRetry) this.menu.show({
				contextKeyService: contextKeys, actions: [], anchor, restoreFocus, autoSelectFirstItem: isElement(anchor),
			});
			return;
		}
		if (!this.editor.isCanvasEditing) return;
		this.editor.finishEditing();
		this.editor.focus();
		const object = this.editor.selection.ids.size > 0;
		// Path and node commands depend on the live vector editing session.
		const actions = object && this.editor.canRun(canvasCanModify.isEqualTo(true)) ? this.editor.properties.getActions() : [];
		this.menu.show({
			menuId: object ? Menus.CanvasObjectContext : Menus.CanvasContext,
			contextKeyService: contextKeys, actions, anchor, restoreFocus, autoSelectFirstItem: isElement(anchor),
			commandArg: { point, isCurrent: this.editor.captureSelection() } satisfies CanvasMenuTarget,
		});
	}

	hide(): void {
		this.menu.hide();
	}
}
