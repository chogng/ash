import type { INewChatViewOptions } from '../../../../workbench/contrib/sessions/browser/chat/newChatView.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { canceled } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableSignalFromEvent, type IReader } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IChatService, type ChatAgent } from '../../../../workbench/services/chat/common/chatService.js';
import { type IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { IChatWidgetRequest } from '../../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js';
import { sendThreadRequest, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { registerBotItemAction } from './botActions.js';
import { botDraftSelection, type BotSessionTarget, type IBotEntry, type IBotHost } from './bot.js';
import { IBotsViewState, type BotsViewState, roleConversation, roleConversationKey } from './botsViewState.js';

interface BotSessionRequest {
	readonly agent: ChatAgent;
	readonly title: string;
	readonly target: BotSessionTarget;
	readonly creationId: string;
}

/** The shared composer binds its first message to the chosen role, then uses normal Thread dispatch. */
export class RoleConversation extends Disposable {
	private readonly sessionsChanged;
	private readonly storageChanged;
	private pending: { readonly request: BotSessionRequest; active?: IActiveSessionThread; } | undefined;

	constructor(private readonly host: IBotHost, private readonly initialBot: IBotEntry,
		@IBotsViewState private readonly bots: BotsViewState,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
		@IChatService private readonly chat: IChatService,
	) {
		super();
		this.sessionsChanged = observableSignalFromEvent(this, sessions.onDidChange);
		this.storageChanged = observableSignalFromEvent(this, storage.onDidChangeValue);
	}

	readConversation(reader: IReader): Pick<INewChatViewOptions, 'selection' | 'input' | 'requestHandler' | 'createNewSession'> {
		this.sessionsChanged.read(reader);
		this.storageChanged.read(reader);
		const bot = this.bots.entries.read(reader).find(bot => bot.id === this.host.id) ?? this.initialBot;
		const active = roleConversation(this.sessions.sessions, this.storage, bot);
		return {
			selection: active ? { kind: 'session', active } : botDraftSelection(bot.id, bot.title,
				bot.target.providerId),
			input: {
				replyOnly: true, inputLabel: localize('sessions.bots.messageRecipient', 'Message {0}', bot.title)
			},
			requestHandler: active ? undefined : { submitFirstRequest: request => this.sendFirst(bot, request) },
			createNewSession: () => {
				this.pending = undefined;
				this.storage.store(roleConversationKey(bot), '', StorageScope.PROFILE, StorageTarget.MACHINE);
				this.host.getChat()?.focus();
			},
		};
	}

	private async sendFirst(bot: IBotEntry, { text, contexts, skills, signal, commandId }: IChatWidgetRequest): Promise<{ active: IActiveSessionThread; }> {
		const result = await this.host.runAction(async (isCurrent, token) => {
			// Keep the chosen recipient and session on a failed first send so Retry cannot start a second chat.
			const pending = this.pending ??= { request: { agent: bot.agent, title: bot.title, target: bot.target, creationId: generateUuid() } };
			const active = pending.active ??= await this.create(pending.request, token);
			if (!isCurrent()) throw canceled();
			const { thread } = await this.chat.readThread(active.session.sessionId, active.threadId, { type: 'latest', turnLimit: 1 });
			if (!isCurrent()) throw canceled();
			await sendThreadRequest(this.sessions, active.session.sessionId, active.threadId, {
				expectedSequence: thread.sequence,
				isNewSession: true, commandInterpretation: 'literal', modelRouting: 'auto', text, contexts, skills, signal, commandId
			});
			this.storage.store(roleConversationKey(bot), active.session.sessionId, StorageScope.PROFILE, StorageTarget.MACHINE);
			this.pending = undefined;
			return { active };
		}, { signal });
		if (!result) throw canceled();
		return result;
	}

	private create({ agent, target, title, creationId }: BotSessionRequest, token: CancellationToken): Promise<IActiveSessionThread> {
		const { providerId } = target;
		return this.sessions.startNewSession(title, {
			providerId, workspace: target.workspace,
			agent, creationId, creation: { devContainer: target.devContainer, token },
		});
	}

}

registerBotItemAction({
	id: 'sessions.bots.newConversation', label: localize2('sessions.bots.newUserBotConversation', 'New Session'), icon: Lxicon.addLarge, group: 'navigation', order: 1,
	appliesTo: () => true,
	run: (services, context) => {
		services.get(IStorageService).store(roleConversationKey(context.bot), '', StorageScope.PROFILE, StorageTarget.MACHINE);
		context.openBot();
	},
});
