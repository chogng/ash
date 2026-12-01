import { canceled } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableSignalFromEvent, type IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { CONFIGURE_ADVISOR_COMMAND_ID } from '../../../../workbench/contrib/advisor/browser/advisor.js';
import { chatTranscriptListItems, type IChatListItem } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IChatService, type Thread } from '../../../../workbench/services/chat/common/chatService.js';
import { ISessionProviderScopeService } from '../../../browser/agentHost/sessionProviderScopeService.js';
import { ChatWidgetModel, type IChatWidgetRequest, type IChatWidgetRequestHandler } from '../../../browser/chatWidgetModel.js';
import { BotAgentRole } from '../../../services/bot/common/agentBot.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { registerBotItemAction } from './botActions.js';
import { botDraftSelection, BotRegistry, type IBotBehavior, type IBotHost, type IBotPageState } from './botRegistry.js';
import { activeCodeThread } from './botsViewState.js';

const advisorName = localize('sessions.bots.advisor', 'Advisor');
const advisorHistory = localize('sessions.bots.advisorHistory', 'Advisor history');

function validateConsultation({ contexts, skills }: Pick<IChatWidgetRequest, 'contexts' | 'skills'>): void {
	if (contexts?.length || skills?.length) {
		throw new Error(localize('sessions.projectBots.textOnly', 'Send this Bot a text message. It uses the context already in the task.'));
	}
}

async function consultAdvisor(chat: IChatService, thread: Thread, text: string): Promise<void> {
	if (thread.turns.some(turn => turn.status !== 'completed' && turn.status !== 'failed' && turn.status !== 'interrupted')) {
		throw new Error(localize('sessions.projectBots.advisorBusy', 'Wait for the current turn to finish before asking Advisor.'));
	}
	await chat.consultAdvisor({ sessionId: thread.sessionId, threadId: thread.threadId, expectedSequence: thread.sequence, question: text.trim() });
}

/** A consultation shares its source thread but owns a separate draft and displays only advice. */
class AdvisorChatModel extends ChatWidgetModel {
	// Streaming updates on the source thread must pass through this model's filtered timeline.
	override readonly onDidChangePresentation = this.onDidChange;

	override get items(): readonly IChatListItem[] {
		const consultations = new Set(this.thread?.turns.filter(turn => turn.kind === 'advisor').map(turn => turn.turnId));
		const consultationItems = new Set(this.transcriptEntries.filter(entry => entry.turnId && consultations.has(entry.turnId)).map(entry => entry.entryId));
		return chatTranscriptListItems(this.transcriptEntries, undefined, this.thread?.turns).flatMap((item): IChatListItem[] => {
			const manual = consultationItems.has(item.id);
			if (item.type === 'advisor') {
				// Automatic consultations have no separate user message. Keep their question with the advice.
				return [{ ...item, type: 'agentMessage', text: manual ? item.text : [item.text, item.detail].filter(Boolean).join('\n\n') }];
			}
			return manual && (item.type === 'userMessage' || item.type === 'turnError') ? [item] : [];
		});
	}

	protected override get supportsConversationChangeReview(): boolean { return false; }
	override get canInterrupt(): boolean { return false; }
	override get interaction(): undefined { return undefined; }
	override get goal(): undefined { return undefined; }
	override get backgroundShellSource(): undefined { return undefined; }
	override get inputState() {
		const state = super.inputState;
		return { ...state, inputBlocked: !this.sessionId || state.inputBlocked, queuedMessages: 0, pendingUserInputRequestId: undefined };
	}
	override async interrupt(): Promise<void> { }
}

class AdvisorBot extends Disposable implements IBotBehavior {
	private readonly sessionsChanged;
	private readonly requests: IChatWidgetRequestHandler = {
		validate: validateConsultation,
		submitFirstRequest: async () => { throw canceled(); },
		submitFollowUp: async (thread, { text, signal }) => {
			await requireAdvisor(this.scopes, thread.sessionId);
			const active = activeCodeThread(this.sessions);
			if (signal?.aborted || active?.session.sessionId !== thread.sessionId || active.threadId !== thread.threadId) throw canceled();
			await consultAdvisor(this.chatService, thread, text);
		},
	};

	constructor(_host: IBotHost,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IChatService private readonly chatService: IChatService,
	) {
		super();
		this.sessionsChanged = observableSignalFromEvent(this, sessions.onDidChange);
	}

	readState(reader: IReader): IBotPageState {
		this.sessionsChanged.read(reader);
		const active = activeCodeThread(this.sessions);
		const sourceTitle = active?.session.chats.find(chat => chat.threadId === active.threadId)?.title ?? active?.session.title;
		return {
			welcome: active ? localize('sessions.bots.advisorWelcome', 'Ask for a second opinion about this conversation.') : undefined,
			conversation: {
				label: advisorHistory, model: AdvisorChatModel, selection: active ? { kind: 'session', active } : botDraftSelection('advisor', advisorName), requestHandler: this.requests,
				createNewSession: () => { }, input: {
					replyOnly: true, draftScope: 'advisor', inputLabel: sourceTitle
						? localize('sessions.bots.messageAdvisorAbout', 'Message Advisor about {0}', sourceTitle) : localize('sessions.bots.messageAdvisor', 'Message Advisor')
				},
			},
		};
	}
}

BotRegistry.register({
	id: 'advisor', title: advisorName, icon: Lxicon.commentDiscussion, avatar: '🦊',
	description: localize('sessions.bots.selectAdvisorConversation', 'Open a Code conversation to ask Advisor for a second opinion.'),
	behavior: AdvisorBot,
});

registerWorkbenchContribution('sessions.contrib.bots.advisor', WorkbenchPhase.BlockRestore, accessor => {
	const chat = accessor.get(IChatService);
	return accessor.get(ISessionsManagementService).registerAgentBotRequestHandler(BotAgentRole.Advisor, {
		validate: validateConsultation,
		submit: (thread, { text }) => consultAdvisor(chat, thread, text),
	});
});

async function requireAdvisor(scopes: ISessionProviderScopeService, sessionId: string): Promise<void> {
	const scope = scopes.getScope(sessionId);
	const config = await scope.services.chat.readAdvisorDefault();
	scope.assertCurrent();
	if (!config?.enabled) {
		throw new Error(localize('sessions.bots.advisorDisabled', 'Choose an Advisor model with Configure Advisor before asking a question.'));
	}
}

registerBotItemAction({
	id: 'sessions.bots.configureAdvisor', label: localize('sessions.bots.configureAdvisor', 'Configure Advisor'), group: '2_appearance', order: 2,
	appliesTo: bot => bot.id === 'advisor',
	run: async services => { await services.get(ICommandService).executeCommand(CONFIGURE_ADVISOR_COMMAND_ID); },
});
registerBotItemAction({
	id: 'sessions.bots.askAdvisor', label: localize('sessions.bots.askAdvisor', 'Ask Advisor'), group: '1_bot', order: 1,
	appliesTo: bot => bot.id === 'advisor', enabled: services => !!activeCodeThread(services.get(ISessionsManagementService)),
	run: async (services, { isCurrent, token, openBot }) => {
		const scopes = services.get(ISessionProviderScopeService);
		const quickInput = services.get(IQuickInputService);
		const chat = services.get(IChatService);
		const active = activeCodeThread(services.get(ISessionsManagementService));
		if (!active) return;
		const sessionId = active.session.sessionId;
		const threadId = active.threadId;
		await requireAdvisor(scopes, sessionId);
		if (!isCurrent()) return;
		const question = await quickInput.input({
			title: localize('sessions.bots.askAdvisor', 'Ask Advisor'),
			placeHolder: localize('sessions.bots.advisorQuestion', 'Enter a question about the current Code conversation'),
			validateInput: async value => value.trim() ? undefined : localize('sessions.bots.advisorQuestionRequired', 'Enter a question.'),
		}, token);
		if (!question?.trim() || !isCurrent()) return;
		const { thread } = await chat.readThread(sessionId, threadId, { type: 'latest', turnLimit: 1 });
		if (!isCurrent()) return;
		await consultAdvisor(chat, thread, question);
		if (isCurrent()) openBot();
	},
});
