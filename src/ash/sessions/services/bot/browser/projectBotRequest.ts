import { createUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IChatService, StartTurnOptions, Thread } from '../../../../workbench/services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { getProjectBotMetadata, projectBotHandle, type ProjectBot } from '../common/projectBot.js';

export function resolveProjectBotMention(
	text: string, hasContext: boolean, listBots: () => Promise<readonly ProjectBot[]>,
): Promise<{ readonly bot: ProjectBot; readonly message: string; } | undefined> | undefined {
	const mention = /^\s*@([^\s@]+)(?:\s+([\s\S]*))?$/u.exec(text);
	if (!mention) return undefined;
	const handle = mention[1]!;
	const message = mention[2] ?? '';
	return listBots().then(bots => {
		const matches = bots.filter(bot => {
			const candidate = projectBotHandle(bot);
			return handle.toLowerCase() === candidate.toLowerCase() || handle === `${candidate}:${encodeURIComponent(bot.projectId)}`;
		});
		if (matches.length > 1) {
			throw new Error(localize('sessions.projectBots.ambiguous', 'Several projects have this Bot. Select a project Bot from the suggestions after typing @.'));
		}
		const bot = matches[0];
		if (!bot) return undefined;
		if (!message.trim() && !hasContext) {
			throw new Error(localize('sessions.projectBots.messageRequired', 'Enter a message after the Bot name.'));
		}
		return { bot, message };
	});
}

interface IProjectBotRequest {
	readonly bot: ProjectBot;
	readonly source: IActiveSessionThread;
	readonly thread: Thread;
	readonly message: string;
	readonly submission: StartTurnOptions;
	requireCurrent(): void;
}

/** Dispatches a Project action or starts a task for the addressed member. */
export async function submitProjectBotRequest(
	sessions: ISessionsManagementService, chat: IChatService,
	{ bot, source, thread, message, submission, requireCurrent }: IProjectBotRequest,
): Promise<void> {
	const handlerId = bot.kind === 'action' ? bot.id : getProjectBotMetadata(bot.member.role).handler;
	const commandId = submission.commandId ?? `project-bot-${createUuid()}`;
	if (handlerId) {
		const handler = sessions.getProjectBotRequestHandler(handlerId);
		if (!handler) throw projectBotUnavailable();
		handler.validate?.(submission);
		requireCurrent();
		await handler.submit(source, thread, { text: message, commandId, requireCurrent });
		return;
	}
	if (bot.kind !== 'member' || !sessions.forkProjectBot) throw projectBotUnavailable();
	const destination = await sessions.forkProjectBot(source, bot, thread.sequence, `${commandId}-bot`);
	requireCurrent();
	const { thread: next } = await chat.readThread(destination.sessionId, destination.threadId, { type: 'latest', turnLimit: 1 });
	requireCurrent();
	const prefixLength = submission.text.length - message.length;
	const contexts = submission.contexts?.map(context => {
		if (!context.reference) return context;
		const { start, end } = context.reference;
		return { ...context, reference: start < prefixLength ? undefined : { start: start - prefixLength, end: end - prefixLength } };
	});
	await chat.startTurn({
		...submission, ...destination, text: message, contexts, commandId, source: undefined,
		expectedSequence: next.sequence, isNewSession: false, commandInterpretation: 'literal',
	});
}

function projectBotUnavailable(): Error {
	return new Error(localize('sessions.projectBots.forkUnavailable', 'Project Bots are unavailable in this task.'));
}
