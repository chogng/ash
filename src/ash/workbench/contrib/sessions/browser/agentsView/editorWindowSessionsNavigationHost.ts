import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { SavedSSHConversationHost } from '../agentHost/savedSSHConversationHost.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { OpenSessionLink } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { SessionConversationLinks } from '../agentHost/sessionConversationLinks.js';
import { isInlineFollowUp, parseSessionIdentity, sessionIdentity } from '../../../../services/sessions/common/session.js';
import { IEditorWindowSessionsPresenterService } from '../editorWindow/editorWindowSessionsPresenter.js';
import { ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID, SSH_AGENT_HOST_PROVIDER_PREFIX } from '../../common/agentHostSessionsProvider.js';
import { localize } from '../../../../../nls.js';
import type { IOpenAgentsWindowOptions } from '../../../../../platform/native/common/nativeHost.js';
import type { ChatContextAttachment, ChatDraftMedia } from '../../../../services/chat/common/chatContextService.js';
import type { IChatSessionNavigationService, IPreparedChatConversation } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { IChatService, type ChatAgent } from '../../../../services/chat/common/chatService.js';
import type { ToolResultPresentation } from '../../../../../platform/agentHost/common/agent.js';

/** Routes editor window commands through the selected conversation and its provider. */
export class EditorWindowSessionsNavigationHost extends Disposable implements IChatSessionNavigationService {
	declare readonly _serviceBrand: undefined;
	private readonly links: SessionConversationLinks;
	private readonly linkLifetime = new AbortController();

	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionHostService private readonly hosts: ISessionHostService,
		@IEditorWindowSessionsPresenterService private readonly presenter: IEditorWindowSessionsPresenterService,
		@IChatService private readonly chat: IChatService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this._register(toDisposable(() => this.linkLifetime.abort()));
		this.links = instantiation.createInstance(SessionConversationLinks, LOCAL_AGENT_HOST_PROVIDER_ID);
	}

	captureConnection(sessionId: string) { return this.links.captureConnection(sessionId); }

	prepareConversationLink(sessionId: string, threadId: string): Promise<OpenSessionLink> {
		return this.links.prepare(sessionId, threadId);
	}
	prepareConversation(sessionId: string, threadId: string): Promise<IPreparedChatConversation> {
		return this.links.prepareConversation(sessionId, threadId);
	}

	async openConversationLink(address: OpenSessionLink): Promise<void> {
		const { sessionId, threadId } = await this.links.open(address, this.sessions, {
			connectMissingHost: async (providerId, assertCurrent) => {
				if (!providerId.startsWith(SSH_AGENT_HOST_PROVIDER_PREFIX)) return false;
				return this.instantiation.createInstance(SavedSSHConversationHost).connect(providerId, assertCurrent, this.linkLifetime.signal);
			},
		});
		await this.presenter.focusChat(sessionId, threadId);
	}

	async openToolResult(sourceSessionId: string, target: ToolResultPresentation, signal: AbortSignal): Promise<void> {
		if (signal.aborted || target.type !== 'sessionTarget' || !this.sessions.sessions.some(session => session.sessionId === sourceSessionId)) {
			throw new Error(localize('chat.tool.resultUnavailable', 'This result is unavailable on its originating host.'));
		}
		const revision = this.revision;
		const { providerId } = parseSessionIdentity(sourceSessionId, LOCAL_AGENT_HOST_PROVIDER_ID);
		const sessionId = sessionIdentity(providerId, target.sessionId, LOCAL_AGENT_HOST_PROVIDER_ID);
		const threadId = sessionIdentity(providerId, target.threadId, LOCAL_AGENT_HOST_PROVIDER_ID);
		await this.chat.readThread(sessionId, threadId);
		if (signal.aborted || revision !== this.revision) return;
		await this.openConversation(sessionId, threadId);
	}

	async createNewConversation(options?: { readonly focus?: boolean; readonly providerId?: string; readonly agent?: ChatAgent; }): Promise<boolean> {
		if (options?.providerId !== undefined && options.providerId !== LOCAL_AGENT_HOST_PROVIDER_ID) throw new Error(localize({ bundle: 'ash.workbench', key: 'agentHosts.conversationUnavailable' }, 'This session belongs to another Agent host.'));
		return this.presenter.openComposer({ ...options, focus: options?.focus ?? false });
	}

	get revision(): number { return this.sessions.navigationRevision; }

	captureActiveDraft(): Promise<{ readonly draft: NonNullable<IOpenAgentsWindowOptions['draft']>; clear(): void; } | undefined> {
		return this.presenter.captureActiveDraft();
	}

	async appendToActiveDraft(text: string, media?: ChatDraftMedia, context?: ChatContextAttachment): Promise<void> {
		await this.presenter.appendToActiveDraft(text, media, context);
	}

	getActiveConversation(): { readonly sessionId: string; readonly threadId: string; } | undefined {
		const host = this.hosts.getFocusedHost();
		if (host) {
			const content = host.content.get();
			return content.kind === 'chat' ? { sessionId: content.session.sessionId, threadId: content.chat.threadId } : undefined;
		}
		// Commands can run before the Chat view has mounted.
		const active = this.sessions.activeUntitledSession ? undefined : this.sessions.active;
		return active ? { sessionId: active.session.sessionId, threadId: active.threadId } : undefined;
	}

	getConversations(): ReturnType<IChatSessionNavigationService['getConversations']> {
		return this.sessions.sessions.filter(session => session.isArchived.get() === false).flatMap(session =>
			session.chats.get().filter(chat => chat.isArchived.get() === false && !isInlineFollowUp(chat.origin.get())).map(chat => ({
				providerId: session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID,
				providerLabel: session.providerLabel.get(),
				memoryNamespace: session.memoryNamespace,
				sessionId: session.sessionId,
				threadId: chat.threadId,
				title: chat.title.get() ? `${session.title.get()} · ${chat.title.get()}` : session.title.get() || localize('sessions.list.untitled', 'Untitled Session'),
			})));
	}

	getConversationsForReference(options?: { readonly includeArchived?: boolean; }): ReturnType<NonNullable<IChatSessionNavigationService['getConversationsForReference']>> {
		return this.sessions.sessions.filter(session => options?.includeArchived || session.isArchived.get() === false).flatMap(session =>
			session.chats.get().filter(chat => (options?.includeArchived || chat.isArchived.get() === false) && !isInlineFollowUp(chat.origin.get())).map(chat => ({
				providerId: session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID,
				providerLabel: session.providerLabel.get(),
				sessionId: session.sessionId,
				threadId: chat.threadId,
				title: chat.title.get() ?? session.title.get(),
				updatedAt: chat.updatedAt.get()?.getTime(),
			})));
	}

	async openConversation(sessionId: string, threadId: string, providerId?: string): Promise<void> {
		if (providerId !== undefined && providerId !== parseSessionIdentity(sessionId, LOCAL_AGENT_HOST_PROVIDER_ID).providerId) {
			throw new Error(localize({ bundle: 'ash.workbench', key: 'agentHosts.conversationUnavailable' }, 'This session belongs to another Agent host.'));
		}
		await this.presenter.openChat(sessionId, threadId);
	}

	async startVoiceConversation(): Promise<void> {
		await this.presenter.startVoiceConversation();
	}
}
