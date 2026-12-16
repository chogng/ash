import { ISessionsListModelService } from '../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { Disposable } from '../../base/common/lifecycle.js';
import { Event } from '../../base/common/event.js';
import { localize } from '../../nls.js';
import { URI } from '../../base/common/uri.js';
import type { ISessionsService } from '../../workbench/contrib/sessions/browser/sessionsService.js';
import { ICommandService } from '../../platform/commands/common/commands.js';
import type { IAgentSessionsService } from '../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import type { IAgentSession, IAgentSessionsModel } from '../../workbench/contrib/chat/browser/agentSessions/agentSessionsModel.js';
import { getInProgressSessionDescription } from '../../workbench/contrib/chat/browser/chatSessions/chatSessionDescription.js';
import { ChatEditorInput } from '../../workbench/contrib/chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ISessionGroupsService } from '../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsManagementService } from '../../workbench/contrib/sessions/common/sessionsManagement.js';
import { isInlineFollowUp, type ISession } from '../../workbench/services/sessions/common/session.js';
import { sessionManagementLabel } from './sessionManagementLabels.js';

/** Opaque catalog identity; opening always returns to the host's captured Session/Thread target. */
export function sessionResource(kind: 'draft' | 'session' | 'thread', id: string, threadId?: string): URI {
	return URI.from({ scheme: 'ash-agent-session', path: `/${kind}/${encodeURIComponent(id)}`, query: threadId === undefined ? '' : new URLSearchParams({ threadId }).toString() });
}

/** Projects the existing owner once for both presentations, retaining no second catalog or selection. */
export class ChatHistoryModel extends Disposable implements IAgentSessionsService, IAgentSessionsModel {
	readonly model: IAgentSessionsModel = this;
	private records = new WeakMap<ISession, { active: boolean; selected?: string; record: IAgentSession; }>();
	private membership: Map<string, IAgentSession['group']> | undefined;
	readonly onDidChangeSessions: Event<void>;

	constructor(
		private readonly view: Pick<ISessionsService, 'savedDrafts' | 'openUntitledSession'> | undefined,
		@ISessionsManagementService private readonly owner: ISessionsManagementService,
		@ISessionsListModelService private readonly listModel: ISessionsListModelService,
		@ISessionGroupsService private readonly groups: ISessionGroupsService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		const presentationChanged = Event.any(groups.onDidChange, listModel.onDidChange);
		this._register(presentationChanged(() => {
			this.records = new WeakMap();
			this.membership = undefined;
		}));
		this.onDidChangeSessions = Event.any(owner.onDidChange, presentationChanged, this.view?.savedDrafts.onDidChange ?? Event.None);
	}

	get state(): IAgentSessionsModel['state'] {
		return this.owner.state === 'loading' ? 'loading' : this.owner.state === 'error' ? 'error' : 'ready';
	}

	get error(): string | undefined { return this.owner.error; }
	refresh(): Promise<void> { return this.owner.refresh(); }
	hasMore(archived: boolean): boolean { return this.owner.hasMoreSessions?.(archived) ?? false; }
	async loadMore(archived: boolean): Promise<void> { await this.owner.loadMoreSessions?.(archived); }

	getSession(resource: URI): IAgentSession | undefined {
		if (resource.scheme !== 'ash-agent-session') return undefined;
		const [, kind, encoded] = resource.path.split('/');
		if (!encoded) return undefined;
		const key = resource.toString();
		if (kind === 'draft') return this.drafts().find(record => record.resource.toString() === key);
		if (kind !== 'session' && kind !== 'thread') return undefined;
		let id: string;
		try { id = decodeURIComponent(encoded); } catch { return undefined; }
		const session = this.owner.getSession ? this.owner.getSession(id) : this.owner.sessions.find(candidate => candidate.sessionId === id);
		const record = session && this.project(session);
		if (record?.resource.toString() === key) return record;
		return record?.children?.find(child => child.resource.toString() === key);
	}

	get sessions(): readonly IAgentSession[] {
		const records = this.drafts();
		for (const session of this.owner.sessions) {
			const record = this.project(session);
			if (record) records.push(record);
		}
		return records;
	}

	private drafts(): IAgentSession[] {
		return (this.view?.savedDrafts.get() ?? this.owner.untitledSessions).map(draft => ({
			id: `draft:${draft.untitledSessionId}`, resource: sessionResource('draft', draft.untitledSessionId),
			label: draft.title.trim() || localize('chat.title.new', 'New Chat'), description: '', kind: 'draft', target: { untitledSessionId: draft.untitledSessionId },
			active: this.owner.activeUntitledSession?.untitledSessionId === draft.untitledSessionId,
			isArchived: () => false, isPinned: () => false,
			getEditorInput: () => new ChatEditorInput(`untitled:${draft.untitledSessionId}`, draft.title),
			open: () => {
				if (this.view) return this.view.openUntitledSession(draft.untitledSessionId, { reveal: 'code' });
				this.owner.selectUntitledSession(draft.untitledSessionId);
			},
		}));
	}

	private project(session: ISession): IAgentSession | undefined {
		const selected = this.owner.active?.session.sessionId === session.sessionId ? this.owner.active.threadId : undefined;
		const active = !this.owner.activeUntitledSession && selected !== undefined;
		const cached = this.records.get(session);
		if (cached && cached.active === active && cached.selected === selected) return cached.record;
		if (!this.membership) {
			this.membership = new Map();
			for (const group of this.groups.getGroups()) {
				for (const id of group.sessionIds) if (!this.membership.has(id)) this.membership.set(id, group);
			}
		}
		const archived = session.status === 'archived';
		const chats = session.chats.filter(chat => chat.status === 'active' && !isInlineFollowUp(chat.origin));
		const chat = chats.find(chat => chat.threadId === selected) ?? chats.find(chat => chat.origin.type === 'root') ?? chats[0];
		if (!archived && !chat) return undefined;
		const resource = sessionResource('session', session.sessionId);
		const label = session.title.trim();
		const pinned = this.listModel.isSessionPinned(session);
		const activity = getInProgressSessionDescription(chat?.management ?? session.management);
		const record: IAgentSession = {
			id: `${archived ? 'archived' : 'session'}:${session.sessionId}`, resource, label,
			description: [session.providerLabel, activity ?? session.workspace?.root].filter(Boolean).join(' · '),
			providerLabel: session.providerLabel, kind: 'session',
			target: { sessionId: session.sessionId, threadId: chat?.threadId }, active, inProgress: activity !== undefined,
			group: this.membership.get(session.sessionId),
			isArchived: () => archived, isPinned: () => pinned,
			getEditorInput: () => new ChatEditorInput(`session:${session.sessionId}`, session.title),
			open: () => {
				if (archived) return this.commands.executeCommand<void>('agentSession.restore', session.sessionId);
				this.owner.selectThread(session.sessionId, chat!.threadId);
			},
			children: archived ? undefined : chats.map(thread => ({
				id: `thread:${session.sessionId}/${thread.threadId}`, resource: sessionResource('thread', session.sessionId, thread.threadId),
				label: thread.origin.type === 'root' ? label : thread.title?.trim() || label,
				description: getInProgressSessionDescription(thread.management) ?? (thread.management?.status === 'idle' ? '' : sessionManagementLabel(thread.management) ?? ''),
				kind: 'session', target: { sessionId: session.sessionId, threadId: thread.threadId },
				active: active && selected === thread.threadId, updatedAt: thread.updatedAt?.getTime(),
				parentSession: { resource, label }, isArchived: () => false, isPinned: () => pinned,
				open: () => { this.owner.selectThread(session.sessionId, thread.threadId); },
			})),
		};
		this.records.set(session, { active, selected, record });
		return record;
	}
}
