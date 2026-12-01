import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { canceled } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { observableSignalFromEvent, type IReader } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IChatService, type ChatAgent } from '../../../../workbench/services/chat/common/chatService.js';
import { findAgentNode, type IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { IChatWidgetRequest } from '../../../browser/chatWidgetModel.js';
import { userBotConversationKey } from '../../../services/bot/common/agentBot.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { registerBotItemAction } from './botActions.js';
import { botDraftSelection, type BotSessionTarget, type IBotBehavior, type IBotEntry, type IBotHost, type IBotPageState } from './botRegistry.js';
import { IBotsViewState, type BotsViewState, roleConversation, roleConversationKey } from './botsViewState.js';

export async function pickBotAgent(quickInput: IQuickInputService, items: readonly (IQuickPickItem & { readonly agent: ChatAgent; })[],
	label: string, token: CancellationToken): Promise<ChatAgent | undefined> {
	if (token.isCancellationRequested) return undefined;
	using resources = new DisposableStore();
	const picker = resources.add(quickInput.createQuickPick<(typeof items)[number]>());
	picker.ariaLabel = picker.placeholder = label;
	picker.items = items;
	return await new Promise(resolve => {
		resources.add(picker.onDidHide(() => resolve(undefined)));
		resources.add(picker.onDidAccept(() => { resolve(picker.selectedItems[0]?.agent); picker.hide(); }));
		resources.add(token.onCancellationRequested(() => picker.hide()));
		picker.show();
	});
}

interface BotSessionRequest {
	readonly agent: ChatAgent;
	readonly title: string;
	readonly target: BotSessionTarget;
	readonly creationId: string;
}

/** The shared composer binds its first message to the chosen role, then uses normal Thread dispatch. */
export class RoleBot extends Disposable implements IBotBehavior {
	private readonly sessionsChanged;
	private readonly storageChanged;
	private pending: { readonly request: BotSessionRequest; active?: IActiveSessionThread; } | undefined;

	constructor(private readonly host: IBotHost, private readonly initialBot: IBotEntry,
		@IBotsViewState private readonly bots: BotsViewState,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
		@IChatService private readonly chat: IChatService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.sessionsChanged = observableSignalFromEvent(this, sessions.onDidChange);
		this.storageChanged = observableSignalFromEvent(this, storage.onDidChangeValue);
	}

	readState(reader: IReader): IBotPageState {
		this.sessionsChanged.read(reader);
		this.storageChanged.read(reader);
		const bot = this.bots.entries.read(reader).find(bot => bot.id === this.host.id) ?? this.initialBot;
		const active = roleConversation(this.sessions.sessions, this.storage, bot);
		const recipient = active?.session.agentTree && findAgentNode(active.session.agentTree, active.threadId)?.role?.name
			|| active?.session.title;
		return {
			conversation: {
				assistantName: bot.collection ? recipient : undefined,
				selection: active ? { kind: 'session', active } : botDraftSelection(bot.id, bot.title,
					bot.agent?.userDefined || bot.id === 'user' ? LOCAL_AGENT_HOST_PROVIDER_ID : this.sessions.activeUntitledSession?.providerId ?? this.sessions.active?.session.providerId),
				input: {
					replyOnly: true, inputLabel: !bot.collection ? localize('sessions.bots.messageRecipient', 'Message {0}', bot.title)
						: localize('sessions.bots.collectionInput', 'Write a message')
				},
				requestHandler: active ? undefined : { submitFirstRequest: request => this.sendFirst(bot, request) },
				createNewSession: () => {
					this.pending = undefined;
					this.storage.remove(roleConversationKey(bot), StorageScope.PROFILE);
					this.host.getChat()?.focus();
				},
			}
		};
	}

	private async sendFirst(bot: IBotEntry, { text, contexts, skills, signal, commandId }: IChatWidgetRequest): Promise<{ active: IActiveSessionThread; }> {
		const result = await this.host.runAction(async (isCurrent, token) => {
			// Keep the chosen recipient and session on a failed first send so Retry cannot start a second chat.
			const pending = this.pending ??= { request: await this.prepare(bot, isCurrent, token) };
			const active = pending.active ??= await this.create(pending.request, token);
			if (!isCurrent()) throw canceled();
			const { thread } = await this.chat.readThread(active.session.sessionId, active.threadId, { type: 'latest', turnLimit: 1 });
			if (!isCurrent()) throw canceled();
			await this.chat.startTurn({
				sessionId: active.session.sessionId, threadId: active.threadId, expectedSequence: thread.sequence,
				isNewSession: true, commandInterpretation: 'literal', modelRouting: 'auto', text, contexts, skills, signal, commandId
			});
			this.remember(bot, pending.request.agent, active);
			this.pending = undefined;
			return { active };
		}, { signal });
		if (!result) throw canceled();
		return result;
	}

	private async prepare(bot: IBotEntry, isCurrent: () => boolean, token: CancellationToken): Promise<BotSessionRequest> {
		const target = await this.sessions.resolveNewSessionTarget();
		if (!isCurrent()) throw canceled();
		const agent = bot.agent ?? await this.instantiation.invokeFunction(services => bot.pickAgent?.(services, target, token));
		if (!agent || !isCurrent()) throw canceled();
		return { agent, title: bot.collection ? agent.name : bot.title, target, creationId: generateUuid() };
	}

	private create({ agent, target, title, creationId }: BotSessionRequest, token: CancellationToken): Promise<IActiveSessionThread> {
		const providerId = agent.userDefined ? LOCAL_AGENT_HOST_PROVIDER_ID : target.providerId;
		return this.sessions.startNewSession(title, {
			providerId, workspace: providerId === target.providerId ? target.workspace : { type: 'current' },
			agent, creationId, creation: { kind: 'code', token },
		});
	}

	private remember(bot: IBotEntry, agent: ChatAgent, active: IActiveSessionThread): void {
		this.storage.store(roleConversationKey(bot), active.session.sessionId, StorageScope.PROFILE, StorageTarget.MACHINE);
		if (bot.collection && agent.userDefined) {
			this.storage.store(userBotConversationKey(agent.name), active.session.sessionId, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}
}

registerBotItemAction({
	id: 'sessions.bots.newConversation', label: localize('sessions.bots.newUserBotConversation', 'New Conversation'), group: 'navigation', order: 1,
	appliesTo: bot => !!bot.agent || !!bot.pickAgent,
	run: (services, context) => {
		services.get(IStorageService).remove(roleConversationKey(context.bot), StorageScope.PROFILE);
		context.openBot();
	},
});
