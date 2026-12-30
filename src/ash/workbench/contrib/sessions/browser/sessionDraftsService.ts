import { Event } from '../../../../base/common/event.js';
import { derived, observableSignalFromEvent, type IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { sessionDraftInputId } from '../../../services/sessions/common/chatWorkspace.js';
import type { ISessionComposerState } from '../../../services/sessions/common/session.js';
import { chatDraftStorageKey, hasNewChatDraftState, readNewChatDraftPreview, writeNewChatDraftState } from '../common/newChatDraftState.js';
import { hasSessionDraftContent, type ISavedSessionDraftTarget, type SessionDraftInput } from '../common/savedSessionDrafts.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import type { IOpenSessionOptions, ISessionsService } from './sessionsService.js';
import type { IPendingSessionItem, IPendingSessionSection } from './views/pendingSessions.js';

export const ISessionDraftsService = createServiceIdentifier<ISessionDraftsService>('sessionDraftsService');

export interface ISessionDraftsService {
	readonly _serviceBrand: undefined;
	readonly enabled: IObservable<boolean>;
	readonly drafts: IObservable<readonly IPendingSessionItem[]>;
	readonly sections: IObservable<readonly IPendingSessionSection[]>;
	/** Input or focus changes independent of the management service's catalog event. */
	readonly onDidChangeInputs: Event<void>;
	save(input: SessionDraftInput, target: ISavedSessionDraftTarget): ISessionComposerState;
	open(id: string, options?: IOpenSessionOptions): Promise<void>;
}

/** The IDE lists its untitled editors. The Agent Window lists parked inputs from both composers. */
export class SessionDraftsService implements ISessionDraftsService {
	declare readonly _serviceBrand: undefined;
	readonly drafts: IObservable<readonly IPendingSessionItem[]>;
	readonly sections: IObservable<readonly IPendingSessionSection[]>;
	readonly onDidChangeInputs: Event<void>;

	constructor(
		private readonly view: Pick<ISessionsService, 'editingDraftId' | 'openUntitledSession'> | undefined,
		readonly enabled: IObservable<boolean>,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
	) {
		const catalogChanged = observableSignalFromEvent(this, sessions.onDidChange);
		const prefixes = [chatDraftStorageKey('untitled:'), chatDraftStorageKey('ash-chat:untitled:')];
		const inputChanged: Event<void> = view ? listener => storage.onDidChangeValue(event => {
			if (event.scope !== StorageScope.WORKSPACE) return;
			const prefix = prefixes.find(key => event.key.startsWith(key));
			if (prefix && event.key.slice(prefix.length) !== view.editingDraftId.get()) listener();
		}) : Event.None;
		this.onDidChangeInputs = view ? Event.any(inputChanged, view.editingDraftId.onDidChange) : Event.None;
		const inputsChanged = observableSignalFromEvent(this, inputChanged);
		this.drafts = derived(reader => {
			catalogChanged.read(reader);
			inputsChanged.read(reader);
			const editing = view?.editingDraftId.read(reader);
			const items: IPendingSessionItem[] = [];
			for (const draft of sessions.untitledSessions) {
				const id = draft.untitledSessionId;
				const inputId = sessionDraftInputId(draft);
				if (view && (id === editing || !hasNewChatDraftState(storage, inputId))) continue;
				const title = draft.title.trim() || (draft.mode === 'chat' || !view
					? localize('chat.title.new', 'New Chat') : localize('chat.sessions.new', 'New Session'));
				items.push({ pendingSession: true, kind: 'draft', id, title, draft, open: options => this.open(id, options) });
			}
			return items;
		});
		this.sections = derived(reader => {
			if (!enabled.read(reader)) return [];
			const items = this.drafts.read(reader).map(item => {
				if (!view) return item;
				const preview = readNewChatDraftPreview(storage, sessionDraftInputId(item.draft));
				return preview === undefined ? item : { ...item, title: preview || localize('chat.input.stagedFiles', 'Attachments') };
			});
			return items.length ? [{ id: 'drafts', label: localize('chat.sessions.drafts', 'Drafts'), items }] : [];
		});
	}

	save(input: SessionDraftInput, target: ISavedSessionDraftTarget): ISessionComposerState {
		if (!hasSessionDraftContent(input)) throw new Error('Cannot save an empty session draft');
		const { workspace, providerId, mode, projectId } = target;
		const draft = this.sessions.createNewSession(undefined, workspace, providerId, false, undefined, { mode, projectId }).composer!;
		try {
			writeNewChatDraftState(this.storage, input, sessionDraftInputId(draft));
			return draft;
		} catch (error) {
			this.sessions.discardUntitledSession(draft.untitledSessionId, { onlyIfParked: true });
			throw error;
		}
	}

	async open(id: string, options?: IOpenSessionOptions): Promise<void> {
		// Search and history results can outlive a promotion, discard or switch to the draft.
		const item = this.drafts.get().find(item => item.id === id);
		if (!item) return;
		if (this.view) await this.view.openUntitledSession(id, item.draft.mode === 'chat' ? undefined : options ?? { reveal: 'code' });
		else this.sessions.selectUntitledSession(id);
	}
}
