import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { SessionsConversationKind } from '../../sessions/common/sessionsConversation.js';
import type { EditorOpenTarget } from '../../../../workbench/services/editor/common/editorService.js';

/** Features describe their shared hosts; resource categories and workspace models stay with the feature. */
export interface ISessionsEntry {
	readonly id: string;
	/** Shared entries retain the current workspace mode, including on restoration. */
	readonly workspaceMode?: 'chat' | 'code' | 'current';
	readonly activityContext: string;
	readonly content: 'conversation' | 'documents' | 'editor';
	/** Selects a renderer for entries that host the session grid directly. */
	readonly conversationKind?: SessionsConversationKind;
	/** Model source registered with the Chat view factory. */
	readonly chatSource?: string;
	/** Stable, source-owned conversation identity for the optional browser working set. */
	readonly browserContext?: IObservable<string>;
	/** Selects the document's conversation or a separate draft when the user reveals Chat beside it. */
	readonly openDocumentConversation?: (resource: URI, signal: AbortSignal) => Promise<void>;
	/** Places the ordinary Chat view beside this editor and sets its initial visibility. */
	readonly conversation?: 'visible' | 'optional';
	/** Overrides workspace navigation; omission uses the workspace sidebar or its registered default. */
	readonly sidebarContainerId?: string;
	readonly showEditorTabs?: boolean;
	/** An editor entry docks this view container in its EditorPart. */
	readonly detailsContainerId?: string;
	readonly showDetailsByDefault?: boolean;
	readonly editorInput?: IResourceEditorInput;
	/** Update feature-owned restoration state after Save As changes the resource. */
	readonly onEditorInputReplaced?: (input: IResourceEditorInput, replacement: IResourceEditorInput) => void;
	readonly restoreCommand: string;
	/** Routes the window's New action to this entry's own conversation owner. */
	readonly newSessionCommand?: string;
	/** Use the shared conversation Part's draft state or supply the state of an entry-owned composer. */
	readonly newDraft?: 'conversation' | IObservable<boolean>;
	readonly focus: 'conversation' | 'sidebar' | 'editor';
}

export interface ISessionsEntryOpenOptions {
	readonly source?: 'restore' | 'startup';
	readonly focus?: 'conversation';
}

export interface ISessionsSidebarFile {
	readonly rowId: string;
	/** Omitted for the Chat sidebar. */
	readonly sidebarContainerId?: string;
}

export interface ISessionsSidebarFileOpenOptions extends ISessionsSidebarFile {
	readonly signal: AbortSignal;
	readonly restoreFocus: () => void;
}

export interface ISessionsEntryService extends IDisposable {
	/** The committed browser working-set identity; undefined outside a supported Chat entry. */
	readonly conversationBrowserContext: IObservable<string | undefined>;
	/** Browser tabs retained beside the active compact Chat entry. */
	readonly conversationEditors: readonly IResourceEditorInput[];
	isConversationEditor(resource: URI, activeOnly?: boolean): boolean;
	/** Keeps browser creation and editor opening inside the active Chat composition transaction. */
	openConversationBrowser(open: (target: EditorOpenTarget) => Promise<void>): Promise<void>;
	/** Opens a search result in the invoking Files group or the current conversation's Files group. */
	openSessionWorkspaceFile(resource: URI, groupId: number | undefined, isCurrent: () => boolean): Promise<void>;
	/** The sidebar item associated with the visible active editor in the main window. */
	readonly activeSidebarFile: IObservable<ISessionsSidebarFile | undefined>;
	/** Opens a file in the invoking sidebar's editor group and associates the tab with its row. */
	openSidebarFile(input: IResourceEditorInput, options: ISessionsSidebarFileOpenOptions): Promise<void>;
	/** Reveals the conversation source in the invoking product entry. Returns false when that entry has been left. */
	openSidebarConversation(entry: ISessionsEntry, sidebarContainerId: string, signal: AbortSignal): Promise<boolean>;
	/** Closes one tab in the current conversation through its owning editor group. */
	closeConversationEditor(input: IResourceEditorInput): Promise<void>;
	/** Saves the restored editor layout after startup attaches retained tool editors. */
	checkpointEditorLayout(): Promise<void>;
	readonly newSessionCommand?: string;
	setConversationVisible(visible: boolean, options?: { readonly preserveFocus?: boolean; }): Promise<void>;
	/** Initialize retained content after its editor is created and when history revisits the entry. Restoration preserves any covering Custom View and its focus. */
	openEntry(entry: ISessionsEntry, initialize?: () => ISessionsEntry, options?: ISessionsEntryOpenOptions): Promise<void>;
	/** Wait for a covering page's editor and sidebar to finish opening or returning. */
	whenCustomViewReady(): Promise<void>;
	replaceEditorResource(sourceGroupId: number, input: IResourceEditorInput, replacement: IResourceEditorInput): Promise<void>;
	restore(): Promise<void>;
}

export const ISessionsEntryService = createServiceIdentifier<ISessionsEntryService>('sessionsEntryService');
