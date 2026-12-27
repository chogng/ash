import type { RequestUserInput, ThreadItem, Turn, TurnInteraction, UserInputOption } from '../../../../../platform/agentHost/common/agent.js';
import { isChatQuestionAnswerValid } from './chatQuestionValidation.js';

export const questionIdContext = 'question_id';

export function isQuestionTool(call: Extract<ThreadItem, { type: 'toolCall'; }>): boolean {
	return (call.name === 'request_user_input' || call.name === 'request_user_input_async')
		&& !!call.binding?.sourceChain.some(source => source.type === 'product' && source.component === 'ash-app-server');
}

interface AsyncQuestion {
	readonly callId: string;
	readonly interaction: TurnInteraction;
}

/** Project only committed product receipts. An async question never owns a pending interaction. */
function questions(turn: Turn): AsyncQuestion[] {
	const calls = new Map<string, string>();
	const answered = new Set<string>();
	const prompts: AsyncQuestion[] = [];
	for (const item of turn.items) {
		if (item.type === 'userMessage' && item.clientId) answered.add(item.clientId);
		if (item.type === 'toolCall' && item.name === 'request_user_input_async' && isQuestionTool(item)) {
			calls.set(item.toolCallId, item.itemId);
		}
		if (item.type !== 'toolResult' || item.isError || !calls.has(item.toolCallId) || item.text.length > 32768) continue;
		try {
			const result = JSON.parse(item.text);
			if (result?.accepted !== true || result.id !== item.toolCallId) continue;
			const request: RequestUserInput = result.request;
			if (request?.planReview || !Array.isArray(request?.questions) || request.questions.length !== 1) continue;
			const [q] = request.questions;
			if (!q?.required || typeof q.id !== 'string' || typeof q.question !== 'string') continue;
			if (q.options && (!Array.isArray(q.options) || q.options.length > 4 || q.options.some((option: UserInputOption) =>
				typeof option?.label !== 'string' || typeof option.description !== 'string'
				|| (option.preview && (typeof option.preview.kind !== 'string' || typeof option.preview.value !== 'string'))))) continue;
			prompts.push({
				callId: item.toolCallId,
				interaction: {
					requestId: 'answer-' + item.itemId, itemId: calls.get(item.toolCallId),
					request: { type: 'userInput', request },
				},
			});
		} catch { /* Incomplete or truncated tool output is not actionable. */ }
	}
	return prompts.filter(prompt => !answered.has(prompt.interaction.requestId));
}

/** Preserve the same form and draft while responses stream or a blocking request takes priority. */
export class ChatAsyncQuestions {
	private turn?: Turn;
	private pending: AsyncQuestion[] = [];
	private readonly dismissed = new Set<string>();

	current(turn: Turn | undefined): AsyncQuestion | undefined {
		if (turn !== this.turn) {
			if (turn?.turnId !== this.turn?.turnId) this.dismissed.clear();
			this.turn = turn;
			const previous = this.pending;
			this.pending = turn && turn.execution === 'agent' && (turn.status === 'running' || turn.status === 'completed')
				? questions(turn).map(q => previous.find(other => other.interaction.requestId === q.interaction.requestId) ?? q)
				: [];
		}
		return this.pending.find(q => !this.dismissed.has(q.interaction.requestId));
	}

	dismiss(id: string): void {
		this.dismissed.add(id);
	}
}

export function questionAnswer(prompt: AsyncQuestion, answers: Readonly<Record<string, { readonly value: string; }>>): string | undefined {
	const request = prompt.interaction.request;
	if (request.type !== 'userInput') return undefined;
	const [question] = request.request.questions;
	const value = answers[question.id]?.value;
	if (!value?.trim() || question.validation && !isChatQuestionAnswerValid(value, question.validation)) return undefined;
	return question.allowFreeForm || question.options?.some(option => option.label === value) ? value : undefined;
}
