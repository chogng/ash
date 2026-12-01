import { createUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IChatService, StartTurnOptions, Thread } from '../../../../workbench/services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { agentBotHandle, agentBotRole, qualifiedAgentBotHandle, type AgentBot } from '../common/agentBot.js';

export function resolveAgentBotMention(
	text: string, hasContext: boolean, listBots: () => Promise<readonly AgentBot[]>,
): Promise<{ readonly bot: AgentBot; readonly message: string; } | undefined> | undefined {
	const mention = /^\s*@([^\s@]+)(?:\s+([\s\S]*))?$/u.exec(text);
	if (!mention) return undefined;
	const handle = mention[1]!;
	const message = mention[2] ?? '';
	return listBots().then(bots => {
		const matches = bots.filter(bot => {
			const candidate = agentBotHandle(bot);
			return handle.toLowerCase() === candidate.toLowerCase() || handle === qualifiedAgentBotHandle(bot)
				|| bot.kind === 'member' && handle === `${candidate}:${encodeURIComponent(bot.projectId)}`;
		});
		if (matches.length > 1) {
			throw new Error(localize('sessions.projectBots.ambiguous', 'Several Agents use this name. Choose the intended Agent from the suggestions after typing @.'));
		}
		const bot = matches[0];
		if (!bot) return undefined;
		if (!message.trim() && !hasContext) {
			throw new Error(localize('sessions.projectBots.messageRequired', 'Enter a message after the Bot name.'));
		}
		return { bot, message };
	});
}

interface IAgentBotRequest {
	readonly bot: AgentBot;
	readonly source: IActiveSessionThread;
	readonly thread: Thread;
	readonly message: string;
	readonly submission: StartTurnOptions;
	requireCurrent(): void;
}

/** Drops only the addressing prefix and rebases inline references into the sent message. */
export function agentBotMessage(submission: Pick<StartTurnOptions, 'text' | 'contexts'>, message: string): Pick<StartTurnOptions, 'text' | 'contexts'> {
	const prefixLength = submission.text.length - message.length;
	const contexts = submission.contexts?.map(context => {
		if (!context.reference) return context;
		const { start, end } = context.reference;
		return { ...context, reference: start < prefixLength ? undefined : { start: start - prefixLength, end: end - prefixLength } };
	});
	return { text: message, contexts };
}

/** Sends a user request to the addressed Agent's Chat or host capability. */
export async function submitAgentBotRequest(
	sessions: ISessionsManagementService, chat: IChatService,
	{ bot, source, thread, message, submission, requireCurrent }: IAgentBotRequest,
): Promise<void> {
	const handler = sessions.getAgentBotRequestHandler(agentBotRole(bot));
	const commandId = submission.commandId ?? `agent-bot-${createUuid()}`;
	if (handler) {
		handler.validate?.(submission, thread);
		requireCurrent();
		await handler.submit(thread, { text: message, commandId, requireCurrent });
		return;
	}
	let destination: { readonly sessionId: string; readonly threadId: string; };
	if (bot.kind === 'member') {
		if (!sessions.forkProjectBot) throw agentBotUnavailable();
		destination = bot.member.agentId === thread.agentId ? { sessionId: thread.sessionId, threadId: thread.threadId }
			: await sessions.forkProjectBot(source, bot, thread.sequence, `${commandId}-bot`);
	} else {
		if (bot.launch !== 'any' || !sessions.startAgentBotConversation) throw agentBotUnavailable();
		const active = await sessions.startAgentBotConversation(source, bot, commandId, submission.signal);
		destination = { sessionId: active.session.sessionId, threadId: active.threadId };
	}
	requireCurrent();
	const { thread: next } = await chat.readThread(destination.sessionId, destination.threadId, { type: 'latest', turnLimit: 1 });
	requireCurrent();
	// A new role conversation resolves its own model and approval defaults.
	const roleDefaults = bot.kind === 'role'
		? { model: undefined, modelRouting: undefined, reasoningEffort: undefined, approvalMode: undefined }
		: undefined;
	await chat.startTurn({
		...submission, ...roleDefaults, ...destination, ...agentBotMessage(submission, message), commandId, source: undefined,
		expectedSequence: next.sequence, isNewSession: next.turns.length === 0, commandInterpretation: 'literal',
	});
}

function agentBotUnavailable(): Error {
	return new Error(localize('sessions.projectBots.forkUnavailable', 'The addressed Agent is unavailable in this conversation.'));
}
