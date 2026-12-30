import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IChatWindow, IChatWindowContent, IChatWindowDraft, IChatWindowProvider } from '../../chatWindow/browser/chatWindow.js';
import type { ISessionsManagementService } from '../common/sessionsManagement.js';
import { getMainChat, isInlineFollowUp, sessionResource } from '../../../services/sessions/common/session.js';
import { type ISessionHostService, SessionChatWindowHost } from '../../../services/sessions/browser/sessionHost.js';
import type { SessionsViewSelection } from '../../../services/sessions/browser/visibleSessions.js';
import { resolveSessionThreadSelection } from './sessionActionsService.js';

/** Resolves resources against the host's retained views as drafts become durable chats. */
export class SessionsChatWindowProvider<TView> implements IChatWindowProvider {
	constructor(
		private readonly sessions: ISessionsManagementService,
		private readonly hosts: ISessionHostService,
		private readonly views: ReadonlyMap<string, TView>,
		private readonly getSelection: (view: TView) => SessionsViewSelection,
		private readonly createContent: (view: TView) => IChatWindowContent,
		readonly prepareChat: IChatWindowProvider['prepareChat'],
		readonly getChats?: IChatWindowProvider['getChats'],
	) { }

	bindWindow(window: IChatWindow, container: HTMLElement, _context: IContextKeyService): DisposableStore {
		const resources = new DisposableStore();
		this.registerWindowHost(window, container, resources);
		return resources;
	}

	protected registerWindowHost(window: IChatWindow, container: HTMLElement, resources: DisposableStore): SessionChatWindowHost {
		const host = new SessionChatWindowHost(window.windowId, id => this.sessions.getDraftSession(id));
		const catalog = observableSignalFromEvent(this, this.sessions.onDidChange);
		resources.add(autorun(reader => {
			const chat = window.chat.read(reader);
			const target = chat && readSessionChatResource(chat);
			if (target) catalog.read(reader);
			host.show(target && resolveSessionChat(this.sessions, target));
		}));
		resources.add(this.hosts.registerHost(host, container));
		return host;
	}

	private findView(chat: URI): TView | undefined {
		const key = chat.toString();
		for (const view of this.views.values()) {
			if (getSessionChatResource(this.getSelection(view)).toString() === key) return view;
		}
		return undefined;
	}

	resolveContent(chat: URI): IChatWindowContent | undefined {
		const view = this.findView(chat);
		return view === undefined ? undefined : this.createContent(view);
	}

	async createChat(chat: URI | undefined, isCurrent: () => boolean): Promise<IChatWindowDraft | undefined> {
		const source = chat && this.findView(chat);
		const parent = source === undefined ? undefined : this.getSelection(source);
		const target = parent?.kind === 'session' ? await this.sessions.resolveNewSessionTarget(parent.active.session) : parent?.session;
		if (!isCurrent()) return;
		const draft = this.sessions.createNewSession(undefined, target?.workspace, target?.providerId, false, undefined, target).composer!;
		return {
			resource: getSessionChatResource({ kind: 'untitled', session: draft }),
			discard: () => this.sessions.discardUntitledSession(draft.untitledSessionId, { onlyIfParked: true }),
		};
	}
}

export function getSessionChatWindowChoices(sessions: ISessionsManagementService, allThreads: boolean, choices = sessions.untitledSessions): ReturnType<NonNullable<IChatWindowProvider['getChats']>> {
	const drafts = choices.map(session => ({
		resource: getSessionChatResource({ kind: 'untitled', session }),
		title: session.title,
	}));
	const chats = sessions.getSessions().filter(session => session.isArchived.get() === false).flatMap(session => {
		const active = session.chats.get().filter(chat => !isInlineFollowUp(chat.origin.get()) && chat.isArchived.get() === false);
		const main = getMainChat(session, active);
		const available = allThreads ? active : [main ?? active[0]].filter(chat => chat !== undefined);
		return available.map(chat => ({
			resource: sessionResource('thread', session.sessionId, chat.threadId),
			title: chat.title.get() || session.title.get(),
			description: chat === main ? undefined : session.title.get(),
		}));
	});
	return [...drafts, ...chats];
}

export function getSessionChatResource(selection: SessionsViewSelection): URI {
	if (selection.kind === 'untitled') return sessionResource('draft', selection.session.untitledSessionId);
	const { session, threadId } = selection.active;
	const resource = sessionResource('thread', session.sessionId, threadId);
	// A side slot can retain its own view of the same thread as the main slot.
	return selection.sideThread ? resource.with({ fragment: 'sideThread' }) : resource;
}

/** Resolve an identity from a window resource or a menu opened before a catalog refresh. */
export function resolveSessionChat(sessions: ISessionsManagementService, target: unknown): SessionsViewSelection | undefined {
	if (!isRecord(target)) return;
	const draftId = target.draftId ?? target.untitledSessionId;
	if (typeof draftId === 'string') {
		const session = sessions.untitledSessions.find(candidate => candidate.untitledSessionId === draftId && candidate.mode !== 'chat');
		return session && { kind: 'untitled', session };
	}
	const selection = resolveSessionThreadSelection(sessions, target);
	return selection && target.sideThread === true ? { ...selection, sideThread: true } : selection;
}

export function readSessionChatResource(resource: URI): { readonly draftId: string; } | { readonly sessionId: string; readonly threadId: string; readonly sideThread?: true; } | undefined {
	if (resource.scheme !== 'ash-agent-session' || resource.authority) return undefined;
	const match = /^\/(draft|thread)\/([^/]+)$/u.exec(resource.path);
	if (!match) return undefined;
	let id: string;
	try { id = decodeURIComponent(match[2]!); } catch { return undefined; }
	if (match[1] === 'draft') return { draftId: id };
	const threadId = new URLSearchParams(resource.query).get('threadId');
	if (threadId) return { sessionId: id, threadId, ...(resource.fragment === 'sideThread' ? { sideThread: true } : {}) };
	return undefined;
}
