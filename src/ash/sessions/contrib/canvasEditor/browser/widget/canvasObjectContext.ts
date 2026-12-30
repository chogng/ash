import type { ContextMenuAnchor } from '../../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, isElement } from '../../../../../base/browser/dom.js';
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
import { ArtifactContextMenu, artifactDropdownProvider } from '../../../artifact/browser/artifactContextMenu.js';
import { canvasBounds, type CanvasFrame, type CanvasPoint } from '../../common/canvasGeometry.js';
import { CanvasTool } from '../../common/canvasKinds.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { type ShapeEntry, getCanvasImage } from '../../common/model/canvasShapes.js';
import { CanvasColorItem, CanvasSelectionToolbar, type ICanvasSelectionToolbarOptions } from './canvasSelectionToolbar.js';
import type { CanvasEditorWidget } from './canvasEditorWidget.js';
import { IAssetLibraryService } from '../../../assets/browser/assetLibraryService.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { canvasObjectLink } from '../../common/model/canvasInteractions.js';
import { canvasFillTarget, getCanvasDocumentOptions } from '../canvasDocumentOptions.js';

export const canvasObjectSelection = new RawContextKey<boolean>('sessions.canvas.objectSelection', false);
export const canvasObjectWorkspace = new RawContextKey<string>('sessions.canvas.objectWorkspace', '');
export const canvasCanSaveToLibrary = new RawContextKey<boolean>('sessions.canvas.canSaveToLibrary', false);
export const canvasCanLink = new RawContextKey<boolean>('sessions.canvas.canLinkObject', false);
export const canvasObjectLinked = new RawContextKey<boolean>('sessions.canvas.objectLinked', false);
export const canvasObjectType = new RawContextKey<string>('sessions.canvas.objectType', '');
export const canvasObjectFill = new RawContextKey<boolean>('sessions.canvas.objectFill', false);
export const canvasObjectStroke = new RawContextKey<boolean>('sessions.canvas.objectStroke', false);
export const canvasCanArrange = new RawContextKey<boolean>('sessions.canvas.canArrange', false);
export const canvasCanDistribute = new RawContextKey<boolean>('sessions.canvas.canDistribute', false);
export const canvasCanGroup = new RawContextKey<boolean>('sessions.canvas.canGroup', false);
export const canvasCanUngroup = new RawContextKey<boolean>('sessions.canvas.canUngroup', false);
export const canvasCanReorder = new RawContextKey<boolean>('sessions.canvas.canReorder', false);

export const canvasFillCommand = 'sessions.canvas.object.fill';

export const canvasEditable = new RawContextKey<boolean>('sessions.canvas.editable', false);
export const canvasHasSelection = new RawContextKey<boolean>('sessions.canvas.hasSelection', false);
export const canvasAIEnabled = new RawContextKey<boolean>('sessions.canvas.aiEnabled', false);
export const canvasCanComment = new RawContextKey<boolean>('sessions.canvas.canComment', false);
export const canvasCanPaintRegions = new RawContextKey<boolean>('sessions.canvas.canPaintRegions', false);
export const canvasEditingHandles = new RawContextKey<boolean>('sessions.canvas.editingHandles', false);
export const canvasCanModify = new RawContextKey<boolean>('sessions.canvas.canModify', false);
export const canvasCanLock = new RawContextKey<boolean>('sessions.canvas.canLock', false);
export const canvasLocked = new RawContextKey<boolean>('sessions.canvas.locked', false);
export const canvasCanScale = new RawContextKey<boolean>('sessions.canvas.canScale', false);
export const canvasCopied = new RawContextKey<boolean>('sessions.canvas.copied', false);
export const canvasPropertiesCopied = new RawContextKey<boolean>('sessions.canvas.propertiesCopied', false);
export const canvasCanSelectAll = new RawContextKey<boolean>('sessions.canvas.canSelectAll', false);
export const canvasCanReplace = new RawContextKey<boolean>('sessions.canvas.canReplace', false);
export const canvasHasContent = new RawContextKey<boolean>('sessions.canvas.hasContent', false);
export const canvasCanUndo = new RawContextKey<boolean>('sessions.canvas.canUndo', false);
export const canvasCanRedo = new RawContextKey<boolean>('sessions.canvas.canRedo', false);
export const canvasStandalone = new RawContextKey<boolean>('sessions.canvas.standalone', false);
export const canvasCanRetrySave = new RawContextKey<boolean>('sessions.canvas.canRetrySave', false);

export interface CanvasMenuTarget {
	readonly point?: CanvasPoint;
	readonly isCurrent: () => boolean;
}

/** Committed selection and capabilities shared by menus, toolbars and shortcuts. */
export class CanvasObjectContext extends Disposable {
	private readonly menu: ArtifactContextMenu;
	private readonly handles: HTMLElement;
	private toolbar?: CanvasSelectionToolbar;
	private picker?: ColorPicker;
	private version?: string;
	private page?: string;
	private targets: readonly CanvasShape[] = [];
	private editable = false;
	private readonly hasLibrary: boolean;

	constructor(private readonly editor: CanvasEditorWidget, private readonly services: IInstantiationService) {
		super();
		this.handles = h(editor.ownerDocument, 'div', { className: 'ash-canvas-resize-handles', properties: { hidden: true }, attributes: { 'aria-hidden': 'true' } },
			...['nw', 'ne', 'sw', 'se'].map(corner => h(editor.ownerDocument, 'span', { attributes: { 'data-canvas-resize': corner } })));
		editor.canvasDomNode.append(this.handles);
		this._register(toDisposable(() => this.handles.remove()));
		this.menu = this._register(services.createInstance(ArtifactContextMenu, { getActionsContext: () => editor }));
		this._register(addDisposableListener(editor.canvasDomNode, 'contextmenu', event => this.onContextMenu(event)));
		this.hasLibrary = !!services.getOptional(IAssetLibraryService);
		const { contextKeys, workingCopy } = editor;
		contextKeys.setContext(canvasObjectWorkspace.key, workingCopy.kind);
		contextKeys.setContext(canvasStandalone.key, !workingCopy.isPageBased && !workingCopy.artifactKind);
	}

	reset(): void {
		this.menu.hide();
		this.version = undefined;
		this.editable = false;
		this.targets = [];
		this.hide();
	}

	get current(): readonly CanvasShape[] | undefined {
		const { workingCopy, selection } = this.editor;
		if (!this.editable || !this.targets.length || this.version !== workingCopy.model.version || workingCopy.isBusy ||
			!selection.matches(this.targets)) return undefined;
		return this.targets;
	}

	setLink(href: string | undefined): void {
		const shape = this.current?.[0];
		if (shape && this.editor.contextKeys.getValue(canvasCanLink.key)) this.editor.commands.setObjectLink(shape, href);
	}

	update(entries: readonly ShapeEntry[], selected: readonly ShapeEntry[]): void {
		const changed = this.updateContext(entries, selected);
		if (changed) this.menu.hide();
		this.updateToolbar(selected, changed);
	}

	private updateContext(entries: readonly ShapeEntry[], selected: readonly ShapeEntry[]): boolean {
		const { selection, workingCopy, commands, contextKeys: scope } = this.editor;
		// Entering a path or gradient can change the keyboard target without changing the model or selected IDs.
		scope.setContext(canvasEditingHandles.key, selection.editingHandles);
		const path = selection.editingVector && selection.singleShape;
		scope.setContext(canvasCanPaintRegions.key, !!path && path.kind === 'path' && !!path.network);
		const editable = this.editor.isCanvasEditing && !workingCopy.isBusy;
		const version = workingCopy.model.version;
		const page = this.editor.currentPage?.id;
		const changed = this.targets.length !== selected.length || !selection.matches(this.targets);
		if (!changed && this.page === page && this.version === version && this.editable === editable) return false;
		if (changed) this.hideToolbar();
		this.version = version;
		this.page = page;
		this.editable = editable;
		// Read commands from the committed model, never from a transient drag or paint preview.
		this.targets = selected.length ? this.editor.selectedShapes : [];
		const single = selected.length === 1 ? selected[0] : undefined;
		const shape = single && this.targets[0];
		const ancestors = new Set(selected.flatMap(item => item.ancestors));
		const blocked = selected.some(({ shape, parent }) => shape.visible === false || (workingCopy.isPageBased && !parent) || ancestors.has(shape.id)) ||
			ancestors.size > 0 && entries.some(({ shape }) => ancestors.has(shape.id) &&
				(shape.locked || shape.visible === false || shape.kind === 'frame' && shape.instance));
		const valid = editable && !blocked && selected.length > 0 && this.targets.length === selection.ids.size && selected.length === selection.ids.size;
		const locked = selected.some(item => item.shape.locked);
		const modify = valid && !locked;
		const siblings = selected.every(item => item.parent?.id === selected[0].parent?.id);
		const body = shape && canvasFillTarget(workingCopy.kind, shape);
		const labeled = body !== shape;
		const placeholder = shape?.kind === 'rectangle' && shape.imagePlaceholder;
		const media = shape && getCanvasImage(workingCopy.model.value, shape);
		const video = media?.version.video;
		const links = getCanvasDocumentOptions(workingCopy.kind)?.objectLinks;
		const link = links && modify && shape && shape.kind !== 'text' && !video && !placeholder &&
			(links === 'objects' || shape.kind === 'image') && !commands.components.isInstanceChild(shape.id)
			? canvasObjectLink(shape) : undefined;
		const type = !selected.length ? '' : !shape ? 'multiple' : labeled ? 'label' : placeholder ? 'placeholder' : video ? 'video' : shape.kind;
		scope.bufferChangeEvents(() => {
			scope.setContext(canvasEditable.key, editable);
			scope.setContext(canvasHasSelection.key, valid);
			// A lock prevents geometry edits but still allows discussion of the object.
			scope.setContext(canvasCanComment.key, selection.ids.size === 0
				? editable && (!workingCopy.isPageBased || !!page)
				: valid && !!single && !commands.components.isInstanceChild(single.shape.id));
			scope.setContext(canvasCanModify.key, modify);
			scope.setContext(canvasCanSaveToLibrary.key, this.hasLibrary && modify && (shape?.kind === 'text' ? !!shape.text.trim() : !!media && !video));
			scope.setContext(canvasCanLink.key, !!link);
			scope.setContext(canvasObjectLinked.key, !!link?.href);
			scope.setContext(canvasCanLock.key, valid && selected.every(item => item.parent?.kind !== 'group'));
			scope.setContext(canvasLocked.key, locked);
			scope.setContext(canvasObjectType.key, type);
			scope.setContext(canvasObjectFill.key, modify && !!body && !body.locked && !placeholder && body.kind !== 'image' && (body.kind !== 'group' || !!body.booleanOperation));
			scope.setContext(canvasObjectStroke.key, modify && body?.kind === 'path' && !body.locked);
			scope.setContext(canvasCanArrange.key, modify && commands.canArrange(selection.ids));
			scope.setContext(canvasCanDistribute.key, modify && selected.length >= 3 && commands.canArrange(selection.ids, 3));
			scope.setContext(canvasCanGroup.key, modify && !single && commands.canGroup(selection.ids));
			scope.setContext(canvasCanUngroup.key, modify && shape?.kind === 'group' && !shape.motion && !labeled);
			scope.setContext(canvasCanReorder.key, modify && selected.every(item => item.parent?.kind !== 'group'));
			scope.setContext(canvasCanScale.key, modify && siblings && selected.every(({ shape, parent }) => !(shape.kind === 'path' && shape.connector) &&
				(!!single || parent?.kind !== 'frame' || !parent.autoLayout || shape.layoutPositioning === 'absolute')));
			scope.setContext(canvasCanReplace.key, modify && siblings);
			scope.setContext(canvasCanSelectAll.key, this.editor.editableShapes.length > 0);
			scope.setContext(canvasHasContent.key, workingCopy.model.value.shapes.length > 0);
			scope.setContext(canvasCanUndo.key, workingCopy.model.canUndo);
			scope.setContext(canvasCanRedo.key, workingCopy.model.canRedo);
		});
		return true;
	}

	private menuAnchor(event: MouseEvent): ContextMenuAnchor {
		return { x: event.clientX, y: event.clientY, targetWindow: this.editor.ownerDocument.defaultView! };
	}

	private onContextMenu(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		const { editor } = this;
		const anchor = this.menuAnchor(event);
		if (editor.workingCopy.isBusy) return this.showContextMenu(anchor);
		if (!editor.isCanvasEditing) return;
		const point = editor.toDesignPoint(event);
		const hit = editor.hitTest(point);
		const id = hit?.id === editor.currentPage?.id ? undefined : hit?.id;
		const ids = editor.selection.ids;
		const handle = isElement(event.target) && event.target.closest('[data-canvas-resize]');
		if (id && !ids.has(id) && !handle) editor.selectShape(id);
		else if (!id && ids.size && !handle) editor.selectShapes([]);
		this.showContextMenu(anchor, undefined, point);
	}

	/** Keep the editing overlay and its character range alive while the menu has focus. */
	showText(source: HTMLElement | MouseEvent): void {
		const { editor } = this;
		const { text, contextKeys } = editor;
		if (!editor.isCanvasEditing || !text.range || editor.workingCopy.isBusy) return;
		const isCurrent = editor.captureSelection();
		this.menu.show({
			menuId: Menus.CanvasTextContext, contextKeyService: contextKeys, autoSelectFirstItem: isElement(source),
			anchor: isElement(source) ? source : this.menuAnchor(source),
			commandArg: { isCurrent } satisfies CanvasMenuTarget, restoreFocus: () => { if (isCurrent()) text.focus(); },
		});
	}

	showContextMenu(anchor: ContextMenuAnchor, restoreFocus = () => this.editor.focus(), point?: CanvasPoint): void {
		const { editor } = this;
		const { workingCopy, contextKeys } = editor;
		if (!editor.canRun(undefined) || workingCopy.isRestoring) return;
		contextKeys.setContext(canvasCanRetrySave.key, workingCopy.needsSaveRetry);
		// A failed restore has no editable canvas yet. Keep only the recovery action available.
		if (workingCopy.isBusy) {
			if (workingCopy.needsSaveRetry) this.menu.show({
				contextKeyService: contextKeys, actions: [], anchor, restoreFocus, autoSelectFirstItem: isElement(anchor),
			});
			return;
		}
		if (!editor.isCanvasEditing) return;
		editor.finishEditing();
		editor.focus();
		const object = editor.selection.ids.size > 0;
		// Path and node commands depend on the live vector editing session.
		const actions = object && editor.canRun(canvasCanModify.isEqualTo(true)) ? editor.properties.getActions() : [];
		this.menu.show({
			menuId: object ? Menus.CanvasObjectContext : Menus.CanvasContext,
			contextKeyService: contextKeys, actions, anchor, restoreFocus, autoSelectFirstItem: isElement(anchor),
			commandArg: { point, isCurrent: editor.captureSelection() } satisfies CanvasMenuTarget,
		});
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

	get toolbarSelection(): readonly CanvasShape[] | undefined {
		const { editor } = this;
		if (!editor.canRun(canvasObjectSelection.isEqualTo(true)) || editor.interaction !== 'edit' ||
			editor.currentTool !== CanvasTool.Select || !editor.getSelectionArea()) return undefined;
		return this.current;
	}

	get selectionAnchor(): { anchor: HTMLElement; horizontalAnchor: HTMLElement; } | undefined {
		if (!this.toolbar || !this.toolbarSelection) return undefined;
		const bar = this.toolbar.element;
		const anchor = this.handles.hidden ? bar : this.handles;
		return { anchor, horizontalAnchor: bar.offsetWidth > anchor.getBoundingClientRect().width ? bar : anchor };
	}

	private updateToolbar(selected: readonly ShapeEntry[], changed: boolean): void {
		const { selection, contextKeys: scope } = this.editor;
		if (!this.current || !this.editor.canRun(canvasCanModify.isEqualTo(true)) || this.editor.currentTool !== CanvasTool.Select ||
			selection.editingHandles || !this.editor.getSelectionArea()) return this.hide();

		const single = selected.length === 1 ? selected[0] : undefined;
		const frame = single?.world ?? { ...canvasBounds(selected.map(item => item.world)), rotation: 0 };
		this.updateHandles(this.editor.canRun(canvasCanScale.isEqualTo(true)) ? frame : undefined);
		if (single?.shape.kind === 'text') return this.hideToolbar();

		this.toolbar ??= this.createToolbar();
		if (changed || !scope.getValue(canvasObjectSelection.key)) {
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

	private updateHandles(frame: CanvasFrame | undefined): void {
		this.handles.hidden = !frame;
		if (!frame) return;
		const { scale, panX, panY } = this.editor.viewport;
		this.handles.style.width = frame.width * scale + 'px';
		this.handles.style.height = frame.height * scale + 'px';
		this.handles.style.transform = `translate(${panX + frame.x * scale}px, ${panY + frame.y * scale}px) rotate(${frame.rotation}deg)`;
	}

	private hide(): void {
		this.updateHandles(undefined);
		this.hideToolbar();
	}

	private hideToolbar(): void {
		const { contextKeys } = this.editor;
		if (!contextKeys.getValue(canvasObjectSelection.key)) return;
		contextKeys.setContext(canvasObjectSelection.key, false);
		this.toolbar?.hide();
		this.picker?.cancel();
	}
}
