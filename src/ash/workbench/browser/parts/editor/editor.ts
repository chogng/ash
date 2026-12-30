import type { EditorCloseDiscards, IResourceEditorInput, IEditorPane, IEditorIdentifier } from '../../../common/editor.js';
import type { IDimension } from '../../../../base/browser/dom.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import type { EditorTabsMode } from '../../../services/editor/common/editorConfiguration.js';
import type { EditorOpenOptions } from '../../../services/editor/common/editorService.js';
import type { EditorGroupId, EditorIdentifier, EditorInstanceId } from '../../../services/editor/common/editorState.js';
import type { SerializedEditorViewState } from '../../../services/editor/common/editorWorkingSet.js';
import type { ISaveEditorsOptions } from '../../../services/editor/common/editorService.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import type { Event } from '../../../../base/common/event.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';

/** Menu locations supplied by the product hosting an editor group. */
export interface IEditorGroupMenuIds {
	readonly headerPrimary?: MenuId;
	readonly headerLayout?: MenuId;
	readonly editorActions?: MenuId;
	readonly tabsBarAddTab?: MenuId;
}

export interface IEditorGroupEmptyState extends IDisposable {
	readonly element: HTMLElement;
	/** Returns whether the content accepted focus. */
	focus(): boolean;
}

export interface IEditorGroupEmptyStateContext {
	readonly document: Document;
	readonly groupId: EditorGroupId;
	readonly contextKeyService: IContextKeyService | undefined;
	readonly contextMenuProvider: IContextMenuProvider;
}

export interface IEditorGroupViewOptions {
	/** Minimum width of a leaf in the editor grid, before its outer insets. */
	readonly minimumWidth?: number;
	readonly menuIds?: IEditorGroupMenuIds;
	readonly tabListLabel?: string;
	/** A host may manage tab visibility independently of the file editor's tab setting. */
	readonly tabsMode?: EditorTabsMode;
	/** Embedded parts can reuse their host's tab actions for the clicked input. */
	readonly getTabActions?: (input: IResourceEditorInput) => readonly IAction[];
	/** Lets the host supply a control in place of the watermark for an empty group with title actions. */
	readonly createEmptyState?: (context: IEditorGroupEmptyStateContext, instantiationService: IInstantiationService) => IEditorGroupEmptyState;
	readonly showHeader?: boolean;
	/** Reveal the close action over the label without reserving a permanent action slot. */
	readonly overlayTabClose?: boolean;
	/** Keep whole tabs in view and offer the remaining tabs in a menu instead of scrolling. */
	readonly tabOverflow?: 'scroll' | 'menu';
	/** Whether the editor needs a toolbar below its separate tab row. */
	readonly showHeaderFor?: (editor: IResourceEditorInput | undefined) => boolean;
	/** Keep tabs and layout actions together, above the editor toolbar or in the window title bar. */
	readonly separateTabRow?: {
		minimumHostedTabWidth(tabHeight: number): number;
		/** Measure actions in the destination host, independent of the strip's current parent. */
		hostedActionsWidth(metrics: {
			readonly style: CSSStyleDeclaration;
			readonly button: number;
			readonly layout: number;
			readonly editor: number | undefined;
			readonly split: boolean;
		}): number;
	};
	/** Move the editor and layout actions with hosted tabs and collapse the local header. */
	readonly hostEditorActionsWithTabs?: (editor: IResourceEditorInput) => boolean;
	/** Host the active editor's dedicated toolbar alongside the group actions. */
	readonly showEditorToolbar?: boolean;
	/** Presentation of the lock indicator when the group is locked. */
	readonly lockIndicator?: 'visible' | 'hidden';
	/** Label for a visible group header with no editor and no tabs. */
	readonly emptyHeaderLabel?: string;
	readonly headerRowHeight?: IObservable<number | undefined>;
}

/** Shared presentation marker for editor tabs connected to their pane. */
export const CONNECTED_EDITOR_TABS_CLASS = 'ash-connected-editor-tabs';
export const CONNECTED_EDITOR_TABS_SELECTOR = `.${CONNECTED_EDITOR_TABS_CLASS}`;

/** A new group opens its incoming tabs in order. A retained group keeps pinning and focus history. */
export interface IEditorTabStripProjection {
	readonly inputs: readonly IResourceEditorInput[];
	readonly newGroup: boolean;
}

/** Browser host capabilities used by editor parts, separate from command operations. */
export interface IEditorGroupView extends IEditorGroup {
	readonly domNode: HTMLElement;
	readonly minimumWidth: number;
	readonly isOpening: boolean;
	readonly activePane: IEditorPane | undefined;
	readonly activeEditor: EditorIdentifier | undefined;
	getEditorIdentifier(instanceId: EditorInstanceId): EditorIdentifier | undefined;
	saveEditor(input: IResourceEditorInput, options?: ISaveEditorsOptions): Promise<IResourceEditorInput | undefined>;
	saveEditorViewState(input: IResourceEditorInput): SerializedEditorViewState | undefined;
	restoreEditorViewState(input: IResourceEditorInput, state: SerializedEditorViewState | undefined): boolean;
	/** An open for a move rejects on failure even when it displays an error page. */
	openEditor(input: IResourceEditorInput, options?: EditorOpenOptions, transferredInstanceId?: EditorInstanceId): Promise<IEditorPane>;
	reopenEditorWith(input: IResourceEditorInput, preferredEditorId: string, preserveFocus?: boolean): Promise<IEditorPane | undefined>;
	getEditorPane(input: IResourceEditorInput): IEditorPane | undefined;
	activateEditor(input: IResourceEditorInput): IEditorPane;
	confirmCloseEditor(input: IResourceEditorInput, closingGroups?: readonly EditorGroupId[], closingEditors?: readonly IEditorIdentifier[], discards?: EditorCloseDiscards): Promise<boolean>;
	replaceEditor(input: IResourceEditorInput, replacement: IResourceEditorInput, beforeClose?: (pane: IEditorPane) => Promise<void>): Promise<void>;
	moveEditorTo(input: IResourceEditorInput, target: IEditorGroupView, targetIndex: number): Promise<void>;
	setContent(content: Element): Promise<boolean>;
	setTitleVisible(visible: boolean): void;
	readonly onDidChange: Event<void>;
	/** Measure the current row or the tabs and active editor of a proposed split. */
	getSingleRowTabStripSize(projection?: IEditorTabStripProjection): IDimension | undefined;
	readonly tabsHosted: boolean;
	setTabStripHost(host: HTMLElement | undefined, headerHost?: HTMLElement): void;
	containsFocus(element: Element | null): boolean;
	layout(dimension: IDimension): void;
}
