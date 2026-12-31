import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { SessionsConversationKind } from './sessionsConversation.js';
import type { EditorOpenTarget } from '../../editor/common/editorService.js';
import type { AgentWindowMode } from '../../../../platform/native/common/nativeHost.js';

export type { AgentWindowMode } from '../../../../platform/native/common/nativeHost.js';

export const AGENT_WINDOW_CONTRIBUTION_ID = 'workbench.contrib.agentWindow';
export const AGENT_WINDOW_ENTRY_VISIBILITY_KEY = 'sessions.layout.entryVisibility';
export const AGENT_WINDOW_MODE_STORAGE_KEY = 'sessions.layout.windowMode';
export const OPEN_AGENT_WINDOW_MODE_COMMAND = 'sessions.open.mode';
export const OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND = 'sessions.open.mode.chat';
export const OPEN_AGENT_WINDOW_CODE_MODE_COMMAND = 'sessions.open.mode.code';

export function agentWindowStateKey(key: string, mode: AgentWindowMode | undefined): string {
	return mode ? `${key}.${mode}` : key;
}

export interface IConversationWorkingSet {
	readonly id: string;
	readonly draftId?: string;
	/** Conversation-specific auxiliary view, restored when this selection returns. */
	readonly detailsContainerId?: string;
	/** Native Chat threads participate in the session catalog. Extension entries may have no catalog owner. */
	readonly thread?: { readonly sessionId: string; readonly threadId: string; };
}

/** A page can switch working sets while the same editor remains mounted. */
export interface IPageWorkingSet {
	readonly id: string | undefined;
	readonly detailsContainerId?: string;
}

/** Features describe their shared hosts; resource categories and workspace models stay with the feature. */
export interface IAgentWindowEntry {
	readonly id: string;
	/** Documents default to Code and other content defaults to Chat. Shared entries can retain the current mode. */
	readonly agentWindowMode?: AgentWindowMode | 'current';
	readonly activityContext: string;
	readonly content: 'conversation' | 'documents' | 'editor';
	/** Selects a renderer for entries that host the session grid directly. */
	readonly conversationKind?: SessionsConversationKind;
	/** Model source registered with the Chat view factory. */
	readonly chatSource?: string;
	/** Source-owned chat identity for files, panel visibility and browser tabs, including draft promotion. */
	readonly browserContext?: IObservable<IConversationWorkingSet>;
	/** Selects the document's conversation or a separate draft when the user reveals Chat beside it. */
	readonly openDocumentConversation?: (resource: URI, signal: AbortSignal) => Promise<void>;
	/** Restores the editor’s conversation and returns its navigation context, or false if unavailable. */
	readonly prepareSession?: () => Promise<string | false>;
	/** Places the ordinary Chat view beside this editor and sets its initial visibility. */
	readonly sessionsVisibility?: 'visible' | 'optional';
	/** Overrides workspace navigation; omission uses the workspace sidebar or its registered default. */
	readonly sidebarContainerId?: string;
	readonly showEditorTabs?: boolean;
	/** Product documents can share a retained tool group without exposing navigation pages as tabs. */
	readonly editorTool?: 'artifacts';
	/** Remember the selected document on direct opens, tab switches and history replay. */
	readonly onDidActivateEditor?: (input: IResourceEditorInput) => void;
	/** An editor entry docks this view container in its EditorPart. */
	readonly detailsContainerId?: string;
	readonly pageWorkingSet?: IObservable<IPageWorkingSet>;
	readonly showDetailsByDefault?: boolean;
	readonly editorInput?: IResourceEditorInput;
	/** Update feature-owned restoration state after Save As changes the resource. */
	readonly onEditorInputReplaced?: (input: IResourceEditorInput, replacement: IResourceEditorInput) => void;
	readonly restoreCommand: string;
	/** Routes the window's New action to this entry's own conversation owner. */
	readonly newSessionCommand?: string;
	/** Defaults to the conversation for conversation entries and the editor for other entries. */
	readonly focus?: 'conversation' | 'sidebar' | 'editor';
}

// An in-process command argument, distinct from resource IDs and user-supplied command arguments.
export const pointerNavigation = Object.freeze({ preserveFocus: true });

export function entryOpenOptions(source: unknown): IAgentWindowEntryOpenOptions | undefined {
	if (source === pointerNavigation) return pointerNavigation;
	return source === 'restore' || source === 'link' ? { source } : undefined;
}

export interface IAgentWindowEntryOpenOptions {
	/** Keep the invoking control focused while the entry and its views are composed. */
	readonly preserveFocus?: boolean;
	readonly source?: 'restore' | 'startup' | 'link';
	/** Defaults to the conversation for conversation entries and the editor for other entries. */
	readonly focus?: 'conversation';
}

export interface IAgentWindowSidebarFile {
	readonly rowId: string;
	/** Omitted for the Chat sidebar. */
	readonly sidebarContainerId?: string;
}

export interface IAgentWindowSidebarFileOpenOptions extends IAgentWindowSidebarFile {
	readonly signal: AbortSignal;
	readonly restoreFocus: () => void;
}

export interface IAgentWindowService extends IDisposable {
	readonly _serviceBrand: undefined;
	/** Serialize with navigation and skip the operation if the invoking entry has changed. */
	runForCurrentEntry(operation: () => Promise<void>): Promise<void>;
	/** Reveal the mode's conversation in the current window. */
	open(mode: AgentWindowMode): Promise<void>;
	/** The committed browser working-set identity; undefined outside a supported Chat entry. */
	readonly conversationBrowserContext: IObservable<IConversationWorkingSet | undefined>;
	/** Browser tabs retained beside the active compact Chat entry. */
	readonly conversationEditors: readonly IResourceEditorInput[];
	isConversationEditor(resource: URI, activeOnly?: boolean): boolean;
	isConversationBrowserGroup(groupId: number, activeOnly?: boolean): boolean;
	/** Captures the conversation's browser group before opening an asynchronous page. */
	resolveConversationBrowserTarget(): { readonly groupId: number; } | undefined;
	/** Keeps browser creation and editor opening inside the active Chat composition transaction. */
	openConversationBrowser(open: (target: EditorOpenTarget) => Promise<void>): Promise<void>;
	/** Opens a search result in the invoking Files group or the current conversation's Files group. */
	openSessionWorkspaceFile(resource: URI, groupId: number | undefined, isCurrent: () => boolean): Promise<void>;
	/** The sidebar item associated with the visible active editor in the main window. */
	readonly activeSidebarFile: IObservable<IAgentWindowSidebarFile | undefined>;
	/** Opens a file in the invoking sidebar's editor group and associates the tab with its row. */
	openSidebarFile(input: IResourceEditorInput, options: IAgentWindowSidebarFileOpenOptions): Promise<void>;
	/** Reveals the conversation source in the invoking product entry. Returns false when that entry has been left. */
	openSidebarConversation(entry: IAgentWindowEntry, sidebarContainerId: string, signal: AbortSignal): Promise<boolean>;
	/** Closes one tab in the current conversation through its owning editor group. */
	closeConversationEditor(input: IResourceEditorInput): Promise<void>;
	readonly newSessionCommand?: string;
	/** Only a tab strip opened alongside Chat has a conversation owner. */
	readonly activeArtifactOwner?: IConversationWorkingSet['thread'] | { readonly untitledSessionId: string; };
	setConversationVisible(visible: boolean, options?: { readonly preserveFocus?: boolean; readonly hideEditor?: boolean; }): Promise<void>;
	/** Initialize retained content after its editor is created and when history revisits the entry. Restoration preserves any covering Custom View and its focus. */
	openEntry(entry: IAgentWindowEntry, initialize?: () => IAgentWindowEntry, options?: IAgentWindowEntryOpenOptions): Promise<void>;
	/** Wait for a covering page's editor and sidebar to finish opening or returning. */
	whenCustomViewReady(): Promise<void>;
	replaceEditorResource(sourceGroupId: number, input: IResourceEditorInput, replacement: IResourceEditorInput): Promise<void>;
	restore(): Promise<void>;
}

export const IAgentWindowService = createServiceIdentifier<IAgentWindowService>('agentWindowService');
