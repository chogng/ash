import type { ISessionGridPane } from '../../../services/sessions/browser/sessionGridPane.js';
import type { ISessionHost } from '../../../services/sessions/browser/sessionHost.js';
import type { Event } from '../../../../base/common/event.js';
import type { IObservable, IReader } from '../../../../base/common/observable.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { SessionsChatModelPreference, StoredChatSelection } from '../../../services/sessions/browser/sessionGridState.js';
import type { ISessionComposerState, ModelRef, SessionId, ThreadId } from '../../../services/sessions/common/session.js';
import type { SessionRecencyEntry } from '../../../services/sessions/browser/sessionsRecencyHistory.js';
import type { SessionsViewSelection } from '../../../services/sessions/browser/visibleSessions.js';
import type { SessionWorkspaceSelection } from '../../../services/sessions/common/workspaceSelection.js';

export type { SessionsChatModelPreference, StoredChatSelection } from '../../../services/sessions/browser/sessionGridState.js';

export interface IOpenSessionOptions {
	readonly reveal?: 'code';
}

/** Owns window-local visibility, active selection, and navigation history. */
export interface ISessionsService {
	readonly onDidChange: Event<void>;
	readonly codeHost: ISessionHost;
	readonly codePanes: IObservable<readonly ISessionGridPane[]>;
	readonly compactPane: ISessionGridPane;
	readonly gridHost: ISessionHost;
	readonly activePane: IObservable<ISessionGridPane | undefined>;
	readonly panes: IObservable<readonly ISessionGridPane[]>;
	/** Changes for explicit conversation and covering Custom View navigation. */
	readonly navigationRevision: number;
	/** Entry composition supplies replay operations; this service remains the sole history owner. */
	recordEntryNavigation(id: string, open: () => Promise<void>, conversation: boolean): void;
	readonly canNavigateBack: boolean;
	readonly canNavigateForward: boolean;
	readonly recentSessions: readonly SessionRecencyEntry[];
	/** Unsent input available to the window's search and history pickers. */
	readonly savedDrafts: IObservable<readonly ISessionComposerState[]>;
	readonly chatSelection: IObservable<(StoredChatSelection & { readonly recoveredFromThreadId?: ThreadId; }) | undefined>;
	restoreChatSelection(selection?: StoredChatSelection): Promise<void>;
	openChatDraft(model?: ModelRef, prepare?: (draftId: string) => void): void;
	/** Retire a confirmed missing thread only if the window is still displaying it. */
	recoverMissingThread(sessionId: SessionId, threadId: ThreadId, model?: ModelRef): boolean;
	selectChatThread(sessionId: SessionId, threadId: ThreadId): void;
	setChatModelPreference(preference: SessionsChatModelPreference): void;
	getLastViewedAt(entry: SessionRecencyEntry, reader?: IReader): number | undefined;
	markVisibleThreadViewed(entry: SessionRecencyEntry): void;
	initialize(): Promise<void>;
	openNewChatInSession(): Promise<void>;
	openThread(sessionId: SessionId, threadId: ThreadId, options?: IOpenSessionOptions & { readonly sideBySide?: boolean; }): Promise<void>;
	openSession(sessionId: SessionId, threadId: ThreadId, options?: IOpenSessionOptions): Promise<void>;
	openUntitledSession(untitledSessionId: string, options?: IOpenSessionOptions): Promise<void>;
	openNewSession(title?: string, options?: { readonly sideBySide?: boolean; readonly source?: 'restore'; readonly providerId?: string; readonly workspace?: SessionWorkspaceSelection; readonly devContainer?: boolean; readonly projectId?: string; readonly forkSource?: ISessionComposerState['forkSource']; }): ISessionComposerState;
	setChatSource(sourceId: string | undefined): void;
	activateSelection(selection: SessionsViewSelection, options?: { readonly source: 'restore'; }): void;
	closeVisibleSelection(selection: SessionsViewSelection): void;
	/** Release a displaced empty composer once no other surface needs it. */
	discardUnusedDraft(draftId: string): void;
	reopenLastClosedItem(): Promise<void>;
	openPreviousSession(): Promise<void>;
	openNextSession(): Promise<void>;
}

export const ISessionsService = createServiceIdentifier<ISessionsService>('sessionsService');
