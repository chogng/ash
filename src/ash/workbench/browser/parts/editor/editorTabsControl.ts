import type { IResourceEditorInput } from '../../../common/editor.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import type { ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import './media/editortabscontrol.css';
import type { TabListDropPosition } from '../../../../base/browser/ui/tablist/tabList.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { h } from '../../../../base/browser/dom.js';
import type { EditorInstanceId } from '../../../services/editor/common/editorState.js';
import { isPointerDragEvent, type PointerDragEvent } from '../../../../base/browser/ui/dnd/pointerDnd.js';
import { containsExternalEditorDrop } from './editorDropData.js';
import { isEditorTabCopyRequested, type EditorTabDropEffect } from './editorTabDragAndDrop.js';

/** One open Editor presented by an EditorTabsControl. */
export interface EditorTabDescriptor {
	readonly instanceId: EditorInstanceId;
	readonly input: IResourceEditorInput;
	readonly panelId: string;
	readonly tabId: string;
	readonly preview?: boolean;
	readonly sticky?: boolean;
	readonly isDirty?: boolean;
	readonly hasExternalChange?: boolean;
	readonly closeActionKeybinding?: ResolvedKeybinding;
}

/** Callbacks through which an Editor tab presentation requests group-level mutations. */
export interface EditorTabsDelegate {
	readonly tabListLabel?: string;
	readonly overflowMenu?: IContextMenuProvider;
	readonly overflowResizeTargets?: readonly HTMLElement[];
	activate(input: IResourceEditorInput): void;
	select?(input: IResourceEditorInput, modifiers: { readonly toggle: boolean; readonly range: boolean; }): boolean;
	preview(input: IResourceEditorInput): void;
	close(input: IResourceEditorInput): void;
	showContextMenu?(input: IResourceEditorInput, event: MouseEvent | KeyboardEvent, tab: HTMLElement): void;
	pinEditor(input: IResourceEditorInput): void;
	unstickEditor(input: IResourceEditorInput): void;
	startDrag(input: IResourceEditorInput): void;
	isDragging(): boolean;
	getDragOperation?(copyRequested: boolean): EditorTabDropEffect;
	drop(target: IResourceEditorInput | undefined, position: TabListDropPosition, copyRequested?: boolean): void;
	dropExternal(event: DragEvent, target: IResourceEditorInput | undefined, position: TabListDropPosition): void;
	endDrag(): void;
}

/** The strip and its trailing Add Tab action accept the same native and local transfers. */
export function getEditorTabDropEffect(delegate: EditorTabsDelegate, event: DragEvent | PointerDragEvent): EditorTabDropEffect {
	if (delegate.isDragging()) return delegate.getDragOperation?.(isEditorTabCopyRequested(event)) ?? 'move';
	return !isPointerDragEvent(event) && containsExternalEditorDrop(event) ? 'copy' : 'none';
}

/** Common lifecycle contract implemented by each Editor tab presentation mode. */
export abstract class EditorTabsControl extends Disposable {
	readonly domNode: HTMLDivElement;

	protected constructor(container: HTMLElement) {
		super();
		this.domNode = h(container.ownerDocument, 'div');
		this.domNode.className = 'ash-editor-tabs-control';
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
	}

	updateWorkingCopy(_editor: EditorTabDescriptor): void { }

	abstract setEditors(editors: readonly EditorTabDescriptor[], activeInput: IResourceEditorInput | undefined, selectedIds?: ReadonlySet<EditorInstanceId>): void;
}

export function editorInputKey(input: IResourceEditorInput): string {
	return input.editorId ? JSON.stringify([input.resource.toString(), input.editorId]) : input.resource.toString();
}
