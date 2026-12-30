import type { Icon } from '../../../../../base/common/icon.js';
import { findLast } from '../../../../../base/common/arraysFind.js';
import type { MenuId } from '../../../../../platform/actions/common/actions.js';
import { isPreferredNameContext } from '../../../../../platform/chat/common/chatSettings.js';
import type { ChatMarkdownRichContent } from './chatMarkdownRichContent.js';
import type { FileSearchDirectory } from '../../../../../platform/search/common/fileSearch.js';
import type { IChatToolInvocation } from '../chatService/chatService.js';
import type { IChatHookPart, ChatContentPart, LoadedTurnSkill, PlanStepStatus, PlanUpdate, QueuedMessage, QueueMessageTarget, ThreadGoal, ThreadItem, ThreadTranscriptEntry, Turn, TurnError } from '../../../../services/chat/common/chatService.js';
import type { TurnChangeSetSummary } from '../../../../../platform/agentHost/common/agentTurnChanges.js';
import { getNLSLanguage, localize } from '../../../../../nls.js';
import { isChatResponseFeedbackTarget, type ChatResponseFeedbackTarget } from '../chatResponseFeedback.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { safeIntl } from '../../../../../base/common/date.js';
import type { ResponseCitation } from '../../../../../platform/agentHost/common/agent.js';
import { lastChatAgentReply, parseChatFollowupFooter } from './chatFollowup.js';
import { isWaitControl } from './chatPersistent.js';
import { isQuestionTool, questionIdContext } from './chatUserInput.js';

const messageTimeFormatter = new Lazy(() => safeIntl.DateTimeFormat(getNLSLanguage(), { dateStyle: 'medium', timeStyle: 'short' }).value);
const shortMessageTimeFormatter = new Lazy(() => safeIntl.DateTimeFormat(getNLSLanguage(), { timeStyle: 'short' }).value);

export function formatChatMessageTime(timestamp: number, format: 'full' | 'short' = 'full'): string {
	return (format === 'short' ? shortMessageTimeFormatter : messageTimeFormatter).value.format(timestamp);
}

/** Both Chat presentations describe the same backend-owned goal without translating user content. */
export function formatChatGoal(goal: ThreadGoal): string {
	const status: Record<ThreadGoal['status'], string> = {
		active: localize('chat.goal.active', 'Active'),
		paused: localize('chat.goal.paused', 'Paused'),
		blocked: localize('chat.goal.blocked', 'Blocked'),
		usageLimited: localize('chat.goal.usageLimited', 'Usage limit reached'),
		budgetLimited: localize('chat.goal.budgetLimited', 'Budget limit reached'),
		complete: localize('chat.goal.complete', 'Complete'),
	};
	const numbers = new Intl.NumberFormat(getNLSLanguage());
	const usage = goal.tokenBudget === null || goal.tokenBudget === undefined
		? localize('chat.goal.tokensUsed', '{0} tokens', numbers.format(goal.tokensUsed))
		: localize('chat.goal.tokenBudget', '{0}/{1} tokens', numbers.format(goal.tokensUsed), numbers.format(goal.tokenBudget));
	return localize('chat.goal.summary', 'Goal · {0} · {1} · {2}', status[goal.status], usage, goal.objective);
}

export type ChatTurnErrorAction =
	| { readonly type: 'retry'; readonly label: string; readonly turnId: string; }
	| { readonly type: 'chooseModel'; readonly label: string; }
	| { readonly type: 'openModelSettings'; readonly label: string; }
	| { readonly type: 'startNewChat'; readonly label: string; }
	| { readonly type: 'revise'; readonly label: string; };

interface ChatTurnErrorListItemOptions {
	readonly actionsEnabled?: boolean;
}

/** One render-ready committed or transient Thread item. */
export interface IChatToolGroup {
	readonly reasoning?: IChatListItem;
	readonly activity?: boolean;
	readonly calls: readonly (IChatToolInvocation & { readonly attachmentSource?: IChatListItem['attachmentSource']; })[];
	readonly card?: {
		readonly resource: string;
		readonly title: string;
		readonly detail: string;
		readonly icon: Icon;
		readonly command: string;
		readonly toolbar: MenuId;
		readonly args: readonly string[];
	};
}

export interface IChatListItem {
	/** Execution directory of this reply, independent of the currently selected workspace. */
	readonly fileReferenceDirectory?: FileSearchDirectory;
	readonly feedbackSource?: ChatResponseFeedbackTarget;
	/** An intermediate part of a turn, with no response actions or time of its own. */
	readonly isResponseProgress?: boolean;
	readonly reasoningTurnId?: string;
	/** Completed turn represented by selectable reasoning or reply text. */
	readonly sideChatTurnId?: string;
	/** Client identity of the accepted request represented by this message or reply. */
	readonly requestClientId?: string;
	readonly canGiveModelFeedback?: boolean;
	readonly canForkAfterResponse?: boolean;
	/** Original accepted message for the final reply of the latest completed turn. */
	readonly retryRequestId?: string;
	readonly citations?: readonly ResponseCitation[];
	readonly plan?: PlanUpdate;
	readonly turnChanges?: TurnChangeSetSummary['statistics'];
	readonly loadedSkills?: readonly LoadedTurnSkill[];
	readonly queueTarget?: QueueMessageTarget;
	readonly historyRedoTarget?: { readonly sessionId: string; readonly threadId: string; readonly expectedSequence: number; };
	/** Initial accepted request identity; presentation entry IDs are not backend item IDs. */
	readonly requestSource?: { readonly sessionId: string; readonly threadId: string; readonly turnId: string; readonly itemId: string; };
	readonly canForkBeforeRequest?: boolean;
	readonly canRunAnotherVersion?: boolean;
	readonly canCompareResults?: boolean;
	readonly id: string;
	readonly type: ThreadItem['type'] | 'turnError' | 'turnInterrupted' | 'advisor' | 'hook' | 'skillLoad' | 'voiceTranscript' | 'queuedMessage' | 'historyRedo' | 'inlineFollowUp' | 'resourceStop' | 'workflowNotice';
	readonly noticeAction?: { readonly label: string; readonly run: () => Promise<void>; };
	readonly memoryAction?: { readonly label: string; readonly enabled: boolean; readonly run: () => Promise<void>; };
	readonly inlineFollowUp?: { readonly sessionId: string; readonly threadId: string; readonly parentThreadId: string; readonly sourceTurnId: string; readonly readOnly: boolean; };
	readonly content?: readonly ChatContentPart[];
	/** Resource already presented by the native creation card in this turn. */
	readonly createdArtifactResource?: string;
	/** Published files opened through the host's resource opener. */
	readonly files?: readonly { readonly resource: string; readonly label: string; }[];
	readonly markdown?: { readonly supportHtml: boolean; readonly richContent?: ChatMarkdownRichContent; readonly linkPolicy?: 'external'; };
	readonly attachmentSource?: { readonly sessionId: string; readonly threadId: string; readonly itemId: string; readonly kind: 'item' | 'toolResult'; };
	readonly hookPart?: IChatHookPart;
	readonly toolInvocation?: IChatToolInvocation;
	readonly toolGroup?: IChatToolGroup;
	readonly text: string;
	/** Unix milliseconds supplied by the owner of a sent message. */
	readonly timestamp?: number;
	/** Exact Core-accepted context body, independent of any current composer draft. */
	readonly contextText?: string;
	readonly contextSourceUrl?: string;
	readonly contextEntries?: readonly { readonly id: string; readonly label: string; readonly text: string; }[];
	readonly conversationLink?: { readonly label: string; readonly sessionId: string; readonly threadId: string; };
	readonly transient: boolean;
	readonly isError?: boolean;
	readonly label?: string;
	readonly detail?: string;
	readonly errorCode?: TurnError['code'];
	readonly action?: ChatTurnErrorAction;
	readonly secondaryAction?: ChatTurnErrorAction;
}

export interface ChatStreamingResponseUpdate {
	readonly previousText: string;
	readonly item: IChatListItem;
}

export type ChatArtifactActivity = 'docs' | 'sheet' | 'data' | 'slides' | 'design' | 'whiteboard' | 'motion';

export interface IChatWorkingProgress {
	readonly generation: number;
	readonly turnId: string | undefined;
	readonly activity: 'working' | 'thinking' | 'searching' | 'reading' | 'writing' | 'running' | 'approval' | 'input' | ChatArtifactActivity;
	readonly startedAt: number;
	readonly waitingSince: number | undefined;
}

const chatArtifactActivities = new Set<string>(['docs', 'sheet', 'data', 'slides', 'design', 'whiteboard', 'motion']);
const canvasArtifactActivities = new Set<string>(['slides', 'design', 'whiteboard', 'motion']);

function isChatArtifactActivity(value: unknown): value is ChatArtifactActivity {
	return typeof value === 'string' && chatArtifactActivities.has(value);
}

/** Reads a complete top-level string field from a complete or partially streamed JSON object. */
export function readStreamingTopLevelStringField(json: string, field: string): string | undefined {
	let i = 0;
	const n = json.length;
	const skipWhitespace = () => {
		while (i < n && (json[i] === ' ' || json[i] === '\t' || json[i] === '\n' || json[i] === '\r')) i++;
	};
	const readString = (): string | undefined => {
		if (i >= n || json[i] !== '"') return undefined;
		const start = i;
		i++;
		while (i < n) {
			const ch = json[i++];
			if (ch === '\\') {
				if (i >= n) return undefined;
				i++;
			} else if (ch === '"') {
				try { return JSON.parse(json.slice(start, i)) as string; } catch { return undefined; }
			}
		}
		return undefined;
	};
	const skipValue = (): boolean => {
		skipWhitespace();
		if (i >= n) return false;
		const ch = json[i];
		if (ch === '"') return readString() !== undefined;
		if (ch === '{' || ch === '[') {
			const stack: string[] = [ch];
			i++;
			while (i < n && stack.length) {
				const c = json[i];
				if (c === '"') {
					if (readString() === undefined) return false;
					continue;
				}
				i++;
				if (c === '{' || c === '[') stack.push(c);
				else if (c === '}' || c === ']') stack.pop();
			}
			return stack.length === 0;
		}
		while (i < n && json[i] !== ',' && json[i] !== '}' && json[i] !== ']' && json[i] !== ' ' && json[i] !== '\t' && json[i] !== '\n' && json[i] !== '\r') i++;
		return i < n;
	};

	skipWhitespace();
	if (i >= n || json[i] !== '{') return undefined;
	i++;
	while (i < n) {
		skipWhitespace();
		if (i >= n || json[i] === '}') return undefined;
		const key = readString();
		if (key === undefined) return undefined;
		skipWhitespace();
		if (i >= n || json[i] !== ':') return undefined;
		i++;
		skipWhitespace();
		if (key === field) return readString();
		if (!skipValue()) return undefined;
		skipWhitespace();
		if (i < n && json[i] === ',') {
			i++;
			continue;
		}
		return undefined;
	}
	return undefined;
}

function isAshArtifactTool(tool: IChatToolInvocation): boolean {
	return !!tool.call.binding?.sourceChain.some(source => source.type === 'product' && source.component === 'ash-app-tools');
}

function artifactToolActivity(tool: IChatToolInvocation, boundArtifactKind: ChatArtifactActivity | undefined): IChatWorkingProgress['activity'] | undefined {
	if (!isAshArtifactTool(tool)) return undefined;
	const active = tool.streaming || tool.executionStarted || tool.output.length > 0;
	switch (tool.call.name) {
		case 'draft_design_system':
			return active ? 'design' : undefined;
		case 'list_design_systems':
		case 'search_artifact_assets':
		case 'read_bound_artifact':
		case 'read_bound_data':
			return !tool.streaming && (tool.executionStarted || tool.output.length > 0) ? 'reading' : undefined;
		case 'edit_bound_document':
			return active ? 'docs' : undefined;
		case 'edit_bound_sheet':
			return active ? 'sheet' : undefined;
		case 'edit_bound_data':
			return active ? 'data' : undefined;
		case 'edit_bound_canvas':
			if (!active) return undefined;
			return boundArtifactKind && canvasArtifactActivities.has(boundArtifactKind) ? boundArtifactKind : 'writing';
		case 'create_artifact': {
			if (!active) return undefined;
			const kind = readStreamingTopLevelStringField(tool.call.argumentsJson, 'kind');
			return isChatArtifactActivity(kind) ? kind : undefined;
		}
		default:
			return undefined;
	}
}

function workingActivity(turn: Turn | undefined, items: readonly IChatListItem[], boundArtifactKind?: ChatArtifactActivity): IChatWorkingProgress['activity'] {
	if (!turn) return 'working';
	if (turn.status === 'waitingForApproval') return 'approval';
	if (turn.status === 'waitingForUserInput') return turn.pendingInteraction?.kind === 'permissions' ? 'approval' : 'input';
	// Native Artifact creation and editing spend most of their time streaming arguments before a fast local save.
	// Ordinary tools keep execution evidence so queued or partial calls do not claim to be running yet.
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item.requestSource?.turnId === turn.turnId) break;
		const tool = item.toolInvocation;
		if (!tool || tool.call.turnId !== turn.turnId || tool.stopped || tool.result || tool.waitingFor) continue;
		const artifactActivity = artifactToolActivity(tool, boundArtifactKind);
		if (artifactActivity) return artifactActivity;
		if (tool.streaming || !(tool.executionStarted || tool.output.length)) continue;
		switch (tool.call.binding?.activity?.type) {
			case 'fileSearch': case 'search': case 'list': case 'fileList': return 'searching';
			case 'read': case 'fileRead': return 'reading';
			case 'edit': case 'fileEdit': return 'writing';
			case 'run': case 'command': return 'running';
			default: return 'working';
		}
	}
	const latest = findLast(items, item => item.type !== 'queuedMessage');
	return latest?.type === 'reasoning' && latest.transient && (!latest.reasoningTurnId || latest.reasoningTurnId === turn.turnId) ? 'thinking' : 'working';
}

/** A submitted draft keeps its clock when accepted. Restored turns start at their recorded request time. */
export function chatWorkingProgress(previous: IChatWorkingProgress | undefined, generation: number, turn: Turn | undefined, items: readonly IChatListItem[], now: number, boundArtifactKind?: ChatArtifactActivity): IChatWorkingProgress {
	const turnId = turn?.turnId;
	const activity = workingActivity(turn, items, boundArtifactKind);
	const same = previous?.generation === generation && (!previous.turnId || previous.turnId === turnId);
	if (same && previous.turnId === turnId && previous.activity === activity) return previous;
	const waiting = activity === 'approval' || activity === 'input';
	const waitingSince = same ? previous.waitingSince : undefined;
	const timestamp = !same && turnId ? findLast(items, item => item.requestSource?.turnId === turnId)?.timestamp : undefined;
	const startedAt = same
		? previous.startedAt + (!waiting && waitingSince !== undefined ? Math.max(0, now - waitingSince) : 0)
		: Math.min(timestamp ?? now, now);
	return { generation, turnId, activity, startedAt, waitingSince: waiting ? waitingSince ?? now : undefined };
}

export function inlineFollowUpItemId(threadId: string): string {
	return `inline-follow-up:${threadId}`;
}

/** Footer commands receive an untyped row argument from the command service. */
export function getCompletedChatResponseSource(value: unknown): ChatResponseFeedbackTarget | undefined {
	if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'agentMessage'
		|| !('transient' in value) || value.transient !== false || ('isError' in value && value.isError)
		|| ('isResponseProgress' in value && value.isResponseProgress)
		|| !('feedbackSource' in value) || !isChatResponseFeedbackTarget(value.feedbackSource)) return undefined;
	return value.feedbackSource;
}

/** Projects an existing transient text append independently of the rest of its turn. */
export function chatStreamingResponseUpdate(previous: ThreadTranscriptEntry | undefined, next: ThreadTranscriptEntry, fileReferenceDirectory?: FileSearchDirectory, groupResponsesByTurn = false): ChatStreamingResponseUpdate | undefined {
	if (previous?.type !== 'item' || next.type !== 'item' || previous.entryId !== next.entryId || previous.turnId !== next.turnId
		|| !previous.transient || !next.transient || previous.item.type !== 'agentMessage' || next.item.type !== 'agentMessage'
		|| previous.item.itemId !== next.item.itemId || !/\S/u.test(previous.item.text) || next.item.text.length <= previous.item.text.length
		|| !next.item.text.startsWith(previous.item.text)) return undefined;
	return {
		previousText: previous.item.text,
		item: { ...chatTranscriptListItem(next), fileReferenceDirectory, ...(groupResponsesByTurn && { isResponseProgress: true }) },
	};
}

/** Delivering messages belong to the running turn once accepted by Core. */
export function chatQueuedMessageListItems(queue: readonly QueuedMessage[]): readonly IChatListItem[] {
	return queue.filter(message => message.status !== 'delivering').map(message => {
		const { sessionId, threadId, commandId, revision } = message;
		return {
			id: `queue:${JSON.stringify([sessionId, threadId, commandId])}`,
			type: 'queuedMessage',
			queueTarget: { sessionId, threadId, commandId, expectedRevision: revision },
			text: message.text || localize('chat.queue.contextOnly', 'Message with attached context'),
			label: message.status === 'paused' ? localize('chat.queue.paused', 'Paused')
				: message.status === 'rejected' ? localize('chat.queue.rejected', 'Failed') : localize('chat.queue.pending', 'Queued'),
			detail: message.error ?? (message.contextCount ? localize('chat.queue.contextCount', '{0} attached inputs', message.contextCount) : undefined),
			isError: message.status === 'rejected',
			transient: false,
		};
	});
}

/** Projects the canonical durable plan owned by a Turn. */
export function chatPlanListItem(turn: Pick<Turn, 'turnId' | 'plan'>): IChatListItem | undefined {
	if (!turn.plan) return undefined;
	return chatPlanUpdateListItem(turn.turnId, turn.plan);
}

function chatPlanUpdateListItem(turnId: string, plan: PlanUpdate): IChatListItem {
	const steps = plan.steps.map((step) => {
		switch (step.status) {
			case 'completed': return `- [x] ${step.step}`;
			case 'inProgress': return `- [ ] **${localize('chat.plan.inProgress', 'In progress:')}** ${step.step}`;
			case 'pending': return `- [ ] ${step.step}`;
		}
	});
	return {
		id: `turn-plan:${turnId}`,
		type: 'plan',
		plan,
		text: [plan.explanation, ...steps].filter((value): value is string => Boolean(value)).join('\n\n'),
		transient: false,
	};
}

export function formatChatPlanStepStatus(status: PlanStepStatus): string {
	switch (status) {
		case 'completed': return localize('chat.plan.stepCompleted', 'Completed');
		case 'inProgress': return localize('chat.plan.stepInProgress', 'In progress');
		case 'pending': return localize('chat.plan.stepPending', 'Pending');
	}
}

/** Associates backend tool evidence within a Turn while preserving transcript order. */
export function chatTranscriptListItems(
	entries: readonly ThreadTranscriptEntry[],
	latestTurnId?: string,
	turns: readonly Turn[] = [],
	source?: {
		readonly sessionId: string;
		readonly threadId: string;
		readonly commandTerminals?: boolean;
		readonly isAshChat?: boolean;
		readonly groupResponsesByTurn?: boolean;
		readonly directoryForTurn?: (turn: Turn) => FileSearchDirectory | undefined;
	},
	forkHistory?: { readonly archived: boolean; readonly hasOlderTurns?: boolean; },
	changeSets: readonly TurnChangeSetSummary[] = [],
): readonly IChatListItem[] {
	const directoryForTurn = source?.directoryForTurn;
	const latestKind = latestTurnId ? turns.find(turn => turn.turnId === latestTurnId)?.kind : undefined;
	const canRecoverLatest = !forkHistory?.archived && (latestKind === undefined || latestKind === 'coding' || latestKind === 'review');
	const responseDirectories = directoryForTurn && new Map(turns.map(turn => [turn.turnId, directoryForTurn(turn)]));
	const completedTurns = new Map(turns.filter(turn => turn.status === 'completed').map(turn => [turn.turnId, turn]));
	const latest = latestTurnId && source?.groupResponsesByTurn && !forkHistory?.archived ? completedTurns.get(latestTurnId) : undefined;
	const retryRequest = latest?.kind === 'coding' ? latest.items.find(item => item.type === 'userMessage') : undefined;
	const turnChanges = new Map<string, TurnChangeSetSummary['statistics']>();
	for (const { turnId, captureState, statistics } of changeSets) {
		if (captureState !== 'sealed' || !statistics.files || !completedTurns.has(turnId)) continue;
		const previous = turnChanges.get(turnId);
		turnChanges.set(turnId, previous ? {
			files: previous.files + statistics.files,
			additions: previous.additions + statistics.additions,
			deletions: previous.deletions + statistics.deletions,
		} : statistics);
	}
	const skillsByTurn = new Map<string, LoadedTurnSkill[]>();
	for (const entry of entries) {
		if (entry.type !== 'skillLoad' || !completedTurns.has(entry.turnId)) continue;
		const skills = skillsByTurn.get(entry.turnId);
		if (skills) skills.push(entry.skill);
		else skillsByTurn.set(entry.turnId, [entry.skill]);
	}
	const requestClientIds = new Map<string, string>();
	const finalReplies = new Map<string, string>();
	for (const entry of entries) {
		if (entry.type !== 'item' || entry.transient) continue;
		if (entry.item.type === 'userMessage' && entry.item.clientId && !requestClientIds.has(entry.turnId)) {
			requestClientIds.set(entry.turnId, entry.item.clientId);
		}
		// A committed message can precede more tool calls. Providers without phases
		// use the last committed reply once the whole turn has completed.
		if (entry.item.type === 'agentMessage' && completedTurns.has(entry.turnId)
			&& (!source?.groupResponsesByTurn || entry.item.phase == null || entry.item.phase === 'final_answer')) {
			finalReplies.set(entry.turnId, entry.entryId);
		}
	}
	const editableRequests = new Map(turns
		.filter(turn => turn.kind === 'coding' || turn.kind === 'review')
		.map(turn => [turn.turnId, turn.items.find(item => item.type === 'userMessage')?.itemId]));
	const firstRequestTurn = forkHistory?.hasOlderTurns ? undefined : turns.find(turn => editableRequests.get(turn.turnId))?.turnId;
	// Call IDs are provider-owned and can be reused in another Turn. Keep presentation identity scoped.
	const key = (turnId: string, toolCallId: string) => JSON.stringify([turnId, toolCallId]);
	const toolCalls = new Map(entries.flatMap(entry => entry.type === 'item' && entry.item.type === 'toolCall' ? [[key(entry.turnId, entry.item.toolCallId), entry] as const] : []));
	const toolResults = new Map(entries.flatMap(entry => entry.type === 'item' && entry.item.type === 'toolResult' ? [[key(entry.turnId, entry.item.toolCallId), entry.item] as const] : []));
	const outputs = new Map<string, Extract<ThreadTranscriptEntry, { readonly type: 'toolOutput'; }>[]>();
	for (const entry of entries) {
		if (entry.type !== 'toolOutput') continue;
		const identity = key(entry.turnId, entry.toolCallId);
		const output = outputs.get(identity) ?? [];
		output.push(entry);
		outputs.set(identity, output);
	}
	const stoppedTurns = new Set(turns.filter(turn => turn.status === 'failed' || turn.status === 'interrupted' || turn.status === 'completed').map(turn => turn.turnId));
	for (const entry of entries) if (entry.type === 'turnError') stoppedTurns.add(entry.turnId);
	const persistentTurns = new Set(turns.filter(turn => turn.reasoningEffort === 'persistent').map(turn => turn.turnId));
	const startedCalls = new Set(turns.flatMap(turn => (turn.startedToolCallIds ?? []).map(callId => key(turn.turnId, callId))));
	// Parallel calls can be in different states. Only the interaction's exact Item is waiting.
	const pendingInteractions = new Map(turns.flatMap(turn => {
		const pending = turn.pendingInteraction;
		if (!pending?.itemId) return [];
		const waitingStatus = {
			approval: 'waitingForApproval', permissions: 'waitingForUserInput',
			toolResultReview: 'waitingForApproval',
			userInput: 'waitingForUserInput', dynamicTool: 'waitingForCapability',
		};
		return turn.status === waitingStatus[pending.kind] ? [[turn.turnId, pending] as const] : [];
	}));
	const calls = new Map(entries.flatMap(entry => entry.type === 'item' && entry.item.type === 'toolCall' && entry.item.name === 'advisor' ? [[key(entry.turnId, entry.item.toolCallId), entry] as const] : []));
	const results = new Set(entries.flatMap(entry => entry.type === 'item' && entry.item.type === 'toolResult' ? [key(entry.turnId, entry.item.toolCallId)] : []));
	const items = entries.flatMap<IChatListItem>(entry => {
		if (entry.type === 'item' && entry.item.type === 'userContext') {
			const context = entry.item;
			if (isPreferredNameContext(context)) return [];
			// The reference can point into the previous turn when an answer arrives after completion.
			if (!context.sourceUrl && context.name === questionIdContext && entries.some(e => e.type === 'item'
				&& e.item.type === 'toolCall' && e.item.toolCallId === context.content
				&& e.item.name === 'request_user_input_async' && isQuestionTool(e.item))) return [];
		}
		if (entry.type === 'toolOutput') {
			const call = toolCalls.get(key(entry.turnId, entry.toolCallId));
			if (call?.item.type === 'toolCall' && call.item.name !== 'advisor') return [];
		}
		if (entry.type === 'item' && entry.item.type === 'toolCall' && entry.item.name !== 'advisor') {
			const call = entry.item;
			const identity = key(entry.turnId, call.toolCallId);
			const result = toolResults.get(identity);
			const delivered = call.name === 'send_message_to_user_async' && result && !result.isError
				&& call.binding?.sourceChain.some(source => source.type === 'product' && source.component === 'ash-app-server');
			if (delivered) return [];
			if (persistentTurns.has(entry.turnId) && isWaitControl(call) && !result?.isError && pendingInteractions.get(entry.turnId)?.itemId !== call.itemId) return [];
			const output = outputs.get(identity) ?? [];
			const pending = pendingInteractions.get(entry.turnId);
			return [{
				id: entry.entryId, type: 'toolCall' as const,
				fileReferenceDirectory: source?.isAshChat ? responseDirectories?.get(entry.turnId) : undefined,
				text: [call.name, call.argumentsJson, ...output.map(value => `${value.stream}: ${value.text}`), result?.text].filter(Boolean).join('\n\n'),
				transient: !result && !stoppedTurns.has(entry.turnId), isError: result?.isError,
				toolInvocation: {
					call, result, output, streaming: entry.transient && !result && !stoppedTurns.has(entry.turnId), stopped: stoppedTurns.has(entry.turnId),
					...(source?.commandTerminals && call.name === 'shell-session' ? { commandTerminalSource: { sessionId: source.sessionId, threadId: source.threadId } } : {}),
					waitingFor: !result && !stoppedTurns.has(entry.turnId) && pending?.itemId === call.itemId ? pending.kind : undefined,
					executionStarted: startedCalls.has(identity),
				},
				...(source && result && (result.outputPreview || result.content?.some(part => part.type !== 'text')) ? { attachmentSource: { sessionId: source.sessionId, threadId: source.threadId, itemId: result.itemId, kind: 'toolResult' as const } } : {}),
			}];
		}
		if (entry.type === 'item' && entry.item.type === 'toolResult') {
			const call = toolCalls.get(key(entry.turnId, entry.item.toolCallId));
			if (call?.item.type === 'toolCall' && call.item.name !== 'advisor') return [];
		}
		if (entry.type === 'item' && entry.item.type === 'toolCall' && calls.has(key(entry.turnId, entry.item.toolCallId))) {
			if (results.has(key(entry.turnId, entry.item.toolCallId))) return [];
			return [{ id: entry.entryId, type: 'advisor' as const, text: localize('chat.advisor.consulting', 'Consulting the selected model…'), transient: entry.transient, label: localize('advisor.settings.title', 'Advisor') }];
		}
		if (entry.type === 'item' && entry.item.type === 'toolResult' && calls.has(key(entry.turnId, entry.item.toolCallId))) {
			const item = entry.item;
			let value: unknown;
			try { value = JSON.parse(item.text); } catch { /* Core policy/recovery errors are plain text tool results. */ }
			if (typeof value !== 'object' || value === null) return [{ ...chatListItem(item), id: entry.entryId, type: 'advisor' as const, label: localize('advisor.settings.title', 'Advisor') }];
			const result = value as Record<string, unknown>;
			const model = result.model as { provider?: unknown; model?: unknown; } | undefined;
			const modelLabel = typeof model?.provider === 'string' && typeof model.model === 'string' ? `${model.provider}/${model.model}` : localize('advisor.settings.title', 'Advisor');
			const advice = typeof result.advice === 'string' ? result.advice
				: typeof result.message === 'string' ? result.message
					: result.status === 'limitReached' ? localize('chat.advisor.limitReached', 'The advisor call limit for this Turn has been reached.')
						: localize('chat.advisor.noAdvice', 'No advice returned');
			const usage = result.usage as { inputTokens?: number; outputTokens?: number; } | undefined;
			const details = [
				typeof result.question === 'string' ? result.question : undefined,
				typeof result.sourceSequence === 'number' ? localize('chat.advisor.sequence', 'Session sequence {0}', result.sourceSequence) : undefined,
				usage ? localize('chat.advisor.tokens', 'Tokens: {0} input · {1} output',
					usage.inputTokens ?? localize('chat.advisor.unknown', 'unknown'),
					usage.outputTokens ?? localize('chat.advisor.unknown', 'unknown')) : undefined,
			].filter(Boolean).join(' · ');
			return [{ id: entry.entryId, type: 'advisor' as const, text: advice, transient: false, isError: item.isError, label: localize('chat.advisor.modelLabel', 'Advisor · {0}', modelLabel), detail: details }];
		}
		let item = chatTranscriptListItem(entry, { actionsEnabled: canRecoverLatest && entry.turnId === latestTurnId });
		if (source && entry.type === 'item' && !entry.transient && completedTurns.has(entry.turnId)
			&& (entry.item.type === 'reasoning' || entry.item.type === 'agentMessage')) {
			item = { ...item, sideChatTurnId: entry.turnId };
		}
		const fileReferenceDirectory = item.type === 'agentMessage' && entry.turnId !== undefined ? responseDirectories?.get(entry.turnId) : undefined;
		if (fileReferenceDirectory) item = { ...item, fileReferenceDirectory };
		const isFinalReply = finalReplies.get(entry.turnId ?? '') === entry.entryId;
		if (source?.groupResponsesByTurn && (item.type === 'reasoning' || (item.type === 'agentMessage' && !isFinalReply))) {
			item = { ...item, isResponseProgress: true, reasoningTurnId: item.type === 'reasoning' ? entry.turnId : undefined };
		}
		if (isFinalReply && entry.turnId !== undefined) {
			const loadedSkills = skillsByTurn.get(entry.turnId);
			if (loadedSkills) item = { ...item, loadedSkills };
		}
		if (source && entry.type === 'item' && entry.item.type === 'agentMessage' && !entry.transient && completedTurns.has(entry.turnId)) {
			const changes = isFinalReply ? turnChanges.get(entry.turnId) : undefined;
			const turn = completedTurns.get(entry.turnId);
			const followups = turn?.kind === 'coding' ? parseChatFollowupFooter(item.text) : undefined;
			const isFollowupSource = followups && turn && lastChatAgentReply(turn)?.itemId === entry.item.itemId;
			item = {
				...item,
				text: isFollowupSource ? followups.text : item.text,
				feedbackSource: { sessionId: source.sessionId, threadId: source.threadId, turnId: entry.turnId, itemId: entry.item.itemId },
				requestClientId: requestClientIds.get(entry.turnId) ?? completedTurns.get(entry.turnId)?.items.find(item => item.type === 'userMessage')?.clientId ?? undefined,
				canGiveModelFeedback: !!completedTurns.get(entry.turnId)?.model,
				canForkAfterResponse: !forkHistory?.archived,
				...(isFinalReply && entry.turnId === latestTurnId && retryRequest?.clientId && { retryRequestId: retryRequest.itemId }),
				...(changes ? { turnChanges: changes } : {}),
			};
		}
		if (source && entry.type === 'item' && entry.item.type === 'userMessage' && !entry.transient) {
			if (editableRequests.get(entry.turnId) === entry.item.itemId) {
				item = {
					...item,
					requestSource: { ...source, turnId: entry.turnId, itemId: entry.item.itemId },
					canForkBeforeRequest: !forkHistory?.archived && entry.turnId !== firstRequestTurn,
				};
			}
		}
		return source && entry.type === 'item' && item.content?.some(part => part.type !== 'text')
			? [{ ...item, attachmentSource: { sessionId: source.sessionId, threadId: source.threadId, itemId: entry.item.itemId, kind: entry.item.type === 'toolResult' ? 'toolResult' as const : 'item' as const } }] : [item];
	});
	if (!turns.some(turn => turn.status === 'interrupted')) return items;
	// A managed continuation replaces the ordinary interruption and retry affordance.
	const resumed = new Set<string>();
	for (let index = 1; index < turns.length; index++) {
		if (turns[index].resumedAfterRestart) {
			resumed.add(turns[index - 1].turnId);
		}
	}
	if (!source?.isAshChat && !resumed.size) return items;
	// A stopped turn can end in a successful tool call, with neither a reply nor an error entry.
	const interrupted = new Map(turns.filter(turn => turn.status === 'interrupted' && !turn.error && (source?.isAshChat || resumed.has(turn.turnId))).map(turn => [turn.turnId, turn]));
	const visible = new Set(items.map(item => item.id));
	const last = new Map<string, string>();
	for (const entry of entries) {
		if (entry.type === 'turnError') interrupted.delete(entry.turnId);
		if (entry.turnId && visible.has(entry.entryId)) last.set(entry.turnId, entry.entryId);
	}
	const after = new Map<string, IChatListItem>();
	for (const [turnId, turn] of interrupted) {
		const id = last.get(turnId);
		if (id) after.set(id, {
			id: 'interrupted:' + turnId, type: 'turnInterrupted', transient: false,
			text: resumed.has(turnId) ? localize('chat.tool.resumedAfterRestart', 'Resumed after server restart.') : localize('chat.tool.interrupted', 'Response interrupted.'),
			action: !resumed.has(turnId) && canRecoverLatest && turnId === latestTurnId && (turn.kind === 'coding' || turn.kind === 'review')
				? { type: 'retry', label: localize('chat.turnError.retry', 'Try again'), turnId } : undefined,
		});
	}
	return items.flatMap(item => after.has(item.id) ? [item, after.get(item.id)!] : [item]);
}

/** Maps one backend-assembled transcript entry to Chat presentation. */
export function chatTranscriptListItem(entry: ThreadTranscriptEntry, options: TranscriptListItemOptions = {}): IChatListItem {
	switch (entry.type) {
		case 'voiceTranscript': return { id: entry.entryId, type: 'voiceTranscript', text: entry.transcript.text, transient: false, label: entry.transcript.speaker === 'user' ? localize('chat.voice.transcript.user', 'Your voice transcript') : localize('chat.voice.transcript.assistant', 'Voice reply transcript') };
		case 'skillLoad': return {
			id: entry.entryId, type: 'skillLoad', transient: false,
			label: localize('chat.skills.loadedActivity', 'Loaded Skill · {0}', entry.skill.name),
			text: formatLoadedSkillReason(entry.skill.reason),
		};
		case 'hookRun': return chatHookListItem(entry);
		case 'item': return { ...chatListItem(entry.item, entry.transient), id: entry.entryId, timestamp: entry.timestamp };
		case 'turnPlan': return { ...chatPlanUpdateListItem(entry.turnId, entry.plan), id: entry.entryId };
		case 'turnError': {
			const presentation = turnErrorPresentation(entry.turnId, entry.error);
			return {
				id: entry.entryId,
				type: 'turnError',
				text: turnErrorMessage(entry.error),
				transient: false,
				isError: true,
				label: presentation.label,
				detail: presentation.detail,
				errorCode: entry.error.code,
				action: options.actionsEnabled === false ? undefined : presentation.action,
				secondaryAction: options.actionsEnabled === false ? undefined : presentation.secondaryAction,
			};
		}
		case 'toolOutput': return {
			id: entry.entryId,
			type: 'toolResult',
			text: entry.text,
			transient: true,
			isError: entry.stream === 'stderr',
			label: entry.stream === 'stderr' ? localize('chat.transcript.toolStderr', 'Tool stderr') : localize('chat.transcript.toolStdout', 'Tool stdout'),
		};
	}
}

interface TranscriptListItemOptions {
	readonly actionsEnabled?: boolean;
}

/** Projects one durable Turn failure as a conversation item. */
export function chatTurnErrorListItem(turn: Turn, options: ChatTurnErrorListItemOptions = {}): IChatListItem | undefined {
	if (turn.status !== 'failed') return undefined;
	const error = turn.error ?? undefined;
	const presentation = error ? turnErrorPresentation(turn.turnId, error) : undefined;
	const actionsEnabled = options.actionsEnabled !== false && (turn.kind === 'coding' || turn.kind === 'review');
	return {
		id: `turn-error:${turn.turnId}`,
		type: 'turnError',
		text: error ? turnErrorMessage(error) : localize('chat.turnError.failed', 'Turn failed'),
		transient: false,
		isError: true,
		label: presentation?.label,
		detail: presentation?.detail,
		errorCode: error?.code,
		action: actionsEnabled ? presentation?.action : undefined,
		secondaryAction: actionsEnabled ? presentation?.secondaryAction : undefined,
	};
}

/** Older transcripts also carry the CLI wording. Preserve all other provider messages verbatim. */
function turnErrorMessage(error: TurnError): string {
	if (error.code !== 'modelConfiguration') return error.message;
	switch (error.message) {
		case 'Configure the model context window in /config before sending a message.':
			return localize('chat.turnError.configuration.missingWindow', 'The context window for this model is unknown.');
		case 'Adjust the context window, output limit, or compaction threshold in /config to leave room for input.':
			return localize('chat.turnError.configuration.invalidBudget', 'The current context window, output limit, and compaction threshold leave no room for input.');
		case 'Model or provider configuration is missing or invalid':
			return localize('chat.turnError.configuration.invalid', 'The model or provider configuration is missing or invalid.');
		default:
			return error.message;
	}
}

function turnErrorPresentation(turnId: string, error: TurnError): { readonly label: string; readonly detail: string; readonly action?: ChatTurnErrorAction; readonly secondaryAction?: ChatTurnErrorAction; } {
	const retryAction = (): ChatTurnErrorAction | undefined => error.retryable
		? { type: 'retry', label: localize('chat.turnError.retry', 'Try again'), turnId } : undefined;
	const retry = (label: string, detail: string) => ({ label, detail, action: retryAction() });
	const chooseModel = (): ChatTurnErrorAction => ({ type: 'chooseModel', label: localize('chat.turnError.chooseModel', 'Choose another model') });
	switch (error.code) {
		case 'policyCircuitBreaker':
			return {
				label: localize('chat.policyCircuitBreaker.label', 'Automatic review stopped this turn'),
				detail: localize('chat.policyCircuitBreaker.detail', 'Repeated actions were rejected. Review the reason before requesting a safer approach.'),
			};
		case 'connectionFailed':
			return retry(localize('chat.turnError.connection.label', 'Could not connect to the model provider'), localize('chat.turnError.connection.detail', 'Check the network connection and try again.'));
		case 'providerUnavailable':
		case 'providerHttp':
		case 'modelInvocationFailed':
			return retry(localize('chat.turnError.model.label', 'Model error'), localize('chat.turnError.model.detail', 'The model request may have failed temporarily.'));
		case 'contextOverflow':
			return {
				label: localize('chat.turnError.context.label', 'Context limit'),
				detail: localize('chat.turnError.context.detail', 'Automatic context recovery was exhausted. Start a new chat or send a smaller request.'),
				action: { type: 'startNewChat', label: localize('chat.turnError.startNewChat', 'Start new chat') },
			};
		case 'modelConfiguration':
			return {
				label: localize('chat.turnError.configuration.label', 'Model configuration'),
				detail: localize('chat.turnError.configuration.detail', 'Check the model settings or choose another model.'),
				action: chooseModel(),
				secondaryAction: { type: 'openModelSettings', label: localize('chat.turnError.openModelSettings', 'Open model settings') },
			};
		case 'modelRetired':
		case 'modelUnavailable':
			return {
				label: error.code === 'modelRetired'
					? localize('chat.turnError.modelRetired.label', 'Model retired')
					: localize('chat.turnError.modelUnavailable.label', 'Model unavailable'),
				detail: localize('chat.turnError.modelUnavailable.detail', 'Choose an available model to continue.'),
				action: chooseModel(),
			};
		case 'providerCredentials':
		case 'providerAuth':
			return {
				label: localize('chat.turnError.auth.label', 'Authentication'),
				detail: localize('chat.turnError.auth.detail', 'Choose a model with working credentials before sending another message.'),
				action: chooseModel(),
			};
		case 'invalidRequest':
			return revisePresentation(localize('chat.turnError.request.label', 'Invalid request'), localize('chat.turnError.request.detail', 'Revise the request or choose a different model.'));
		case 'invalidResponse':
			return retry(localize('chat.turnError.response.label', 'Invalid response'), localize('chat.turnError.response.detail', 'The model returned a response Ash could not use.'));
		case 'completionPersistenceFailed':
			return retry(localize('chat.turnError.save.label', 'Save failed'), localize('chat.turnError.save.detail', 'The Turn completion could not be saved. Review the session before retrying.'));
		case 'interactionDeadlineElapsed':
			return retry(localize('chat.turnError.expired.label', 'Interaction expired'), localize('chat.turnError.expired.detail', 'The requested interaction expired before it received a response.'));
		case 'toolRepetition':
			return revisePresentation(localize('chat.turnError.repetition.label', 'Repeated tool failure'), localize('chat.turnError.repetition.detail', 'The same tool and arguments failed five times. Ask Ash to use a different approach or explain the blocker.'));
		case 'rateLimited':
			return {
				label: localize('chat.turnError.rateLimit.label', 'Rate limit'),
				detail: localize('chat.turnError.rateLimit.detail', 'The provider is limiting requests. Wait for the limit to clear or choose another model.'),
				action: retryAction() ?? chooseModel(),
				secondaryAction: error.retryable ? chooseModel() : undefined,
			};
		case 'usageLimited':
			return {
				label: localize('chat.turnError.usage.label', 'Usage limit'),
				detail: localize('chat.turnError.usage.detail', "The model provider's usage limit was reached. Choose another model to continue."),
				action: chooseModel(),
			};
		case 'worktreeCaptureFailed':
			return retry(localize('chat.turnError.capture.label', 'Worktree capture failed'), localize('chat.turnError.capture.detail', 'The Turn could not create its immutable worktree baseline, so write tools were not allowed.'));
	}
}

function revisePresentation(label: string, detail: string): { readonly label: string; readonly detail: string; readonly action: ChatTurnErrorAction; } {
	return { label, detail, action: { type: 'revise', label: localize('chat.turnError.revise', 'Change approach') } };
}

/** Maps a Chat Thread item without interpreting untrusted content. */
export function chatListItem(item: ThreadItem, transient = false): IChatListItem {
	switch (item.type) {
		case 'userMessage':
			return { id: item.itemId, type: item.type, text: item.text, transient, requestClientId: item.clientId ?? undefined };
		case 'agentMessage':
			return { id: item.itemId, type: item.type, text: item.text, transient, citations: item.citations ?? undefined };
		case 'reasoning':
		case 'plan':
			return {
				id: item.itemId,
				type: item.type,
				text: item.text,
				transient,
			};
		case 'userContext':
			return {
				id: item.itemId,
				type: item.type,
				text: item.name,
				contextText: item.content,
				contextSourceUrl: item.sourceUrl ?? undefined,
				transient,
			};
		case 'userImage': return { id: item.itemId, type: item.type, text: localize('chat.media.image', 'Image'), transient, content: [{ type: 'imageUrl', url: item.url, detail: 'auto' }] };
		case 'userImageAttachment': return { id: item.itemId, type: item.type, text: localize('chat.media.image', 'Image'), transient, content: [{ type: 'imageAttachment', attachment: item.attachment, detail: 'auto' }] };
		case 'userAudioAttachment':
			return {
				id: item.itemId,
				type: item.type,
				text: localize('chat.media.audioDuration', 'Audio ({0} seconds)', Math.ceil(item.attachment.durationMs / 1000)),
				content: [{ type: 'audioAttachment', attachment: item.attachment }],
				transient,
			};
		case 'toolCall':
			return {
				id: item.itemId,
				type: item.type,
				text: `${item.name}\n${item.argumentsJson}`,
				transient,
			};
		case 'toolResult':
			return {
				id: item.itemId,
				type: item.type,
				text: item.text,
				transient,
				isError: item.isError,
				content: item.content ?? undefined,
			};
	}
}

/** Describes the trigger using the same vocabulary in activity and reply details. */
export function formatLoadedSkillReason(reason: LoadedTurnSkill['reason']): string {
	return reason === 'explicit'
		? localize('chat.skills.explicit', 'Manually selected')
		: localize('chat.skills.automatic', 'Automatically selected');
}

/** Converts one Hook outcome for both Chat presentations. */
export function chatHookListItem(entry: Extract<ThreadTranscriptEntry, { readonly type: 'hookRun'; }>): IChatListItem {
	const run = entry.run;
	const reason = run.status.type === 'denied' || run.status.type === 'cancelled' ? run.status.reason : run.status.type === 'failed' ? run.status.message : '';
	return {
		id: entry.entryId,
		type: 'hook',
		text: reason,
		transient: run.status.type === 'running',
		isError: run.status.type === 'denied' || run.status.type === 'failed',
		hookPart: { kind: 'hook', run },
	};
}
