import type { IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { IAgentDecisionsRequest, IAgentDecisionsResult } from '../../../../platform/agentHost/common/agentDecisions.js';
import { MODEL_ROUTER_DEFAULT_DECISION_MODEL } from '../../../../platform/agentHost/common/modelRouterConfig.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export const ISessionInboxDecisionsService = createServiceIdentifier<ISessionInboxDecisionsService>('sessionInboxDecisionsService');
export const EDIT_INBOX_PRIORITIES_COMMAND_ID = 'sessions.inbox.editPriorities';
export const HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID = 'sessions.inbox.hidePrioritiesHint';
export const INBOX_DECISIONS_PURPOSE = 'vscode.inbox.triage';

export interface ISessionInboxDecision {
	readonly needsYou: boolean;
	readonly focusArea?: string;
}

export interface ISessionInboxDecisionsService {
	readonly _serviceBrand: undefined;
	/** Current answers keyed by session ID. */
	readonly decisions: IObservable<ReadonlyMap<string, ISessionInboxDecision>>;
	/** Undefined while disabled or before the priorities file has been read. */
	readonly hasPriorities: IObservable<boolean | undefined>;
	readonly prioritiesHintDismissed: IObservable<boolean>;
	dismissPrioritiesHint(): void;
}

export interface IInboxFocusArea {
	readonly name: string;
	readonly description: string;
}

export interface IInboxDecisionContext {
	readonly title: string;
	readonly lastMessage: string;
}

export interface IInboxDecisionQuestions {
	readonly needsYou: boolean;
	readonly areas: readonly IInboxFocusArea[];
}

export function getInboxPrioritiesFile(home: URI): URI {
	return URI.joinPath(home, 'inbox.md');
}

export function getInboxDecisionReason(decision: ISessionInboxDecision | undefined): string | undefined {
	if (decision?.focusArea !== undefined) {
		return decision.needsYou
			? localize({ bundle: 'ash.sessions', key: 'sessions.inbox.responseAndPriority' }, 'The last message may need a reply. This session matches the priority “{0}”.', decision.focusArea)
			: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.priorityMatch' }, 'This session matches the priority “{0}”.', decision.focusArea);
	}
	return decision?.needsYou ? localize({ bundle: 'ash.sessions', key: 'sessions.inbox.responseNeeded' }, 'The last message may need a reply.') : undefined;
}

function limit(text: string, max: number): string {
	return text.length <= max ? text : text.slice(0, max - 1) + '…';
}

/** Use the shallowest headings below an optional document title. Nested sections describe their parent. */
export function parseInboxFocusAreas(text: string): IInboxFocusArea[] {
	const lines = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/);
	const headings: { index: number; depth: number; name: string; }[] = [];
	let fence: string | undefined;
	for (const [index, line] of lines.entries()) {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence) {
			if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
			continue;
		}
		if (marker) {
			fence = marker;
			continue;
		}
		const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
		if (!heading) continue;
		const name = heading[2].replace(/\s+#+\s*$/, '').trim();
		if (name) headings.push({ index, depth: heading[1].length, name });
	}
	const title = headings.length > 1 && headings.filter(h => h.depth === 1).length === 1;
	const depth = headings.reduce((level, h) => title && h.depth === 1 ? level : Math.min(level, h.depth), 7);
	const result: IInboxFocusArea[] = [];
	for (const [position, heading] of headings.entries()) {
		if (heading.depth !== depth) continue;
		let end = position + 1;
		while (end < headings.length && headings[end].depth > depth) end++;
		const body = lines.slice(heading.index + 1, headings[end]?.index).join('\n').trim();
		result.push({ name: limit(heading.name, 100), description: limit(body, 500) });
		if (result.length === 10) break;
	}
	return result;
}

export function buildInboxDecisionsRequest(context: IInboxDecisionContext, questions: IInboxDecisionQuestions): IAgentDecisionsRequest | undefined {
	const prompts: IAgentDecisionsRequest['questions'] = [];
	if (questions.needsYou && /[?？؟][\s*_'”’")\]]*$/u.test(context.lastMessage)) {
		prompts.push({
			kind: 'boolean', name: 'needsYou',
			instructions: 'Does the final question in lastMessage require the user to reply? Ignore the title and earlier questions.',
			whenTrue: 'The agent is waiting for a specific answer, choice or confirmation.',
			whenFalse: 'The ending is a quotation, example, rhetorical question or general offer of further help.',
		});
	}
	if (questions.areas.length) {
		const options = questions.areas.map(({ name, description }, index) => ({
			value: String(index), description: description ? name + ': ' + description : name,
		}));
		options.push({ value: 'none', description: 'None of these priorities.' });
		prompts.push({ kind: 'choice', name: 'focusArea', instructions: 'Which listed priority best describes the work in this session?', options });
	}
	if (!prompts.length) return undefined;
	const { title, lastMessage } = context;
	return {
		model: MODEL_ROUTER_DEFAULT_DECISION_MODEL,
		purpose: INBOX_DECISIONS_PURPOSE,
		timeoutMs: 10_000,
		context: { kind: 'json', value: { title, lastMessage: lastMessage.length > 4000 ? '…' + lastMessage.slice(-4000) : lastMessage } },
		questions: prompts,
	};
}

export function readInboxDecision(result: IAgentDecisionsResult, areas: readonly IInboxFocusArea[]): ISessionInboxDecision {
	const needsYou = result.answers.some(answer => answer.name === 'needsYou' && answer.kind === 'boolean' && answer.probability >= 0.7);
	for (const answer of result.answers) {
		if (answer.name === 'focusArea' && answer.kind === 'choice' && !answer.tied && answer.confidence >= 0.6) {
			const area = areas.find((_, index) => String(index) === answer.value);
			if (area) return { needsYou, focusArea: area.name };
		}
	}
	return { needsYou };
}
