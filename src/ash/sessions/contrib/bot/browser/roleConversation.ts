import type { INewChatViewOptions } from '../../chat/browser/chatView.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { canceled } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableSignalFromEvent, type IReader } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IChatService, type ChatAgent } from '../../../../workbench/services/chat/common/chatService.js';
import { findAgentNode, type IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { IChatWidgetRequest } from '../../../browser/chatWidgetModel.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { registerBotItemAction } from './botActions.js';
import { botDraftSelection, type BotSessionTarget, type IBotEntry, type IBotHost } from './bot.js';
import { IBotsViewState, type BotsViewState, roleConversation, roleConversationKey } from './botsViewState.js';

export async function pickFolderRole(bot: IBotEntry, entries: readonly IBotEntry[], quickInput: IQuickInputService, token: CancellationToken): Promise<ChatAgent | undefined> {
	if (token.isCancellationRequested) return undefined;
	const personal = bot.id === 'user';
	const items = entries.flatMap(entry => entry.agent && (personal ? entry.agent.userDefined : entry.agent.sourceId)
		? [{ label: entry.title, description: entry.agent.sourceId, detail: entry.description, agent: entry.agent }] : []);
	if (!items.length) throw new Error(personal ? localize('sessions.bots.createRecipient', 'Create a Bot before sending this message.')
		: localize('sessions.bots.noWorkspaceAgents', 'No launchable agents are defined in this workspace.'));
	const label = personal ? localize('sessions.bots.chooseRecipient', 'Choose a Bot for this message')
		: localize('sessions.bots.chooseWorkspaceAgent', 'Choose an agent from this workspace');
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
export class RoleConversation extends Disposable {
	private readonly sessionsChanged;
	private readonly storageChanged;
	private pending: { readonly request: BotSessionRequest; active?: IActiveSessionThread; } | undefined;

	constructor(private readonly host: IBotHost, private readonly initialBot: IBotEntry,
		@IBotsViewState private readonly bots: BotsViewState,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IStorageService private readonly storage: IStorageService,
		@IChatService private readonly chat: IChatService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) {
		super();
		this.sessionsChanged = observableSignalFromEvent(this, sessions.onDidChange);
		this.storageChanged = observableSignalFromEvent(this, storage.onDidChangeValue);
	}

	readConversation(reader: IReader): Pick<INewChatViewOptions, 'selection' | 'input' | 'requestHandler' | 'createNewSession'> & { assistantName?: string; } {
		this.sessionsChanged.read(reader);
		this.storageChanged.read(reader);
		const bot = this.bots.entries.read(reader).find(bot => bot.id === this.host.id) ?? this.initialBot;
		const active = roleConversation(this.sessions.sessions, this.storage, bot);
		const recipient = active?.session.agentTree && findAgentNode(active.session.agentTree, active.threadId)?.role?.name
			|| active?.session.title;
		return {
			assistantName: bot.collection ? recipient : undefined,
			selection: active ? { kind: 'session', active } : botDraftSelection(bot.id, bot.title,
				bot.target.providerId),
			input: {
				replyOnly: true, inputLabel: !bot.collection ? localize('sessions.bots.messageRecipient', 'Message {0}', bot.title)
					: localize('sessions.bots.collectionInput', 'Write a message')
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
		const target = bot.target;
		if (!isCurrent()) throw canceled();
		const agent = bot.agent ?? await pickFolderRole(bot, this.bots.entries.get(), this.quickInput, token);
		if (!agent || !isCurrent()) throw canceled();
		return { agent, title: bot.collection ? agent.name : bot.title, target, creationId: generateUuid() };
	}

	private create({ agent, target, title, creationId }: BotSessionRequest, token: CancellationToken): Promise<IActiveSessionThread> {
		const { providerId } = target;
		return this.sessions.startNewSession(title, {
			providerId, workspace: target.workspace,
			agent, creationId, creation: { kind: 'code', devContainer: target.devContainer, token },
		});
	}

	private remember(bot: IBotEntry, agent: ChatAgent, active: IActiveSessionThread): void {
		this.storage.store(roleConversationKey(bot), active.session.sessionId, StorageScope.PROFILE, StorageTarget.MACHINE);
		if (bot.collection) {
			const recipient = this.bots.entries.get().find(entry => entry.agent?.name === agent.name
				&& entry.agent.sourceId === agent.sourceId && entry.agent.userDefined === agent.userDefined && entry.agent.builtIn === agent.builtIn);
			if (recipient) this.storage.store(roleConversationKey(recipient), active.session.sessionId, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}
}

registerBotItemAction({
	id: 'sessions.bots.newConversation', label: localize2('sessions.bots.newUserBotConversation', 'New Session'), icon: Lxicon.add, group: 'navigation', order: 1,
	appliesTo: () => true,
	run: (services, context) => {
		services.get(IStorageService).store(roleConversationKey(context.bot), '', StorageScope.PROFILE, StorageTarget.MACHINE);
		context.openBot();
	},
});
