import type { TurnChangeSetSummary, TurnChangeDetails, ThreadChangesSummary, TurnChangeFileContents, TurnCommitSelection, TurnCommitPreview, TurnChangesUpdate } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import { URI } from '../../../../base/common/uri.js';
import { isPreferredNameContext } from '../../../../platform/chat/common/chatSettings.js';
import type { EditSuggestionId } from '../../../../editor/common/textModelEditSource.js';
import type { AgentInput, ArtifactIntent, CommandInterpretation } from '../../../../platform/agentHost/common/agent.js';
import type { AgentInteractionOffer, AgentReviewTarget, ChatHookRun, Turn, Thread, ThreadGoalUpdate, AgentInteractionDecision, ThreadUpdateEnvelope, ThreadTranscriptUpdateEnvelope, ThreadRead, ThreadSubscription, ThreadSnapshotHistory } from '../../../../platform/agentHost/common/agent.js';
export type {
	ChatImageAttachment,
	ChatAudioAttachment,
	ChatReasoningState,
	ChatToolSource,
	ChatToolCallBinding,
	ChatContentPart,
	ThreadItem,
	TurnStatus,
	TurnError,
	PlanStepStatus,
	PlanStep,
	PlanUpdate,
	Turn,
	ModelUsageTotal,
	ModelUsageSummary,
	ThreadGoalStatus,
	ThreadGoal,
	ThreadOrigin,
	Thread,
	ThreadGoalUpdate,
	UserInputOption,
	UserInputQuestion,
	RequestUserInput,
	ActionApprovalCapability,
	ActionApprovalRequest,
	DynamicToolCall,
	AgentRequest,
	AgentResponse,
	AgentInteractionDecision,
	TurnInteraction,
	ThreadCommittedEvent,
	ThreadUpdate,
	ThreadUpdateEnvelope,
	ThreadTranscriptEntry,
	LoadedTurnSkill,
	ChatHookRun,
	ThreadTranscriptSnapshot,
	ThreadTranscriptChange,
	ThreadTranscriptUpdateEnvelope,
	ThreadRead,
	ThreadSubscription,
	ThreadSnapshotHistory,
	ThreadHistoryBoundary,
} from '../../../../platform/agentHost/common/agent.js';
import type { ModelRef, AdvisorConfig, AdvisorSelection, ModelProviderCredentialStatus } from '../../../../platform/models/common/agentModels.js';
export type { ModelRef, AdvisorConfig, AdvisorSelection, ModelProviderCredentialStatus } from '../../../../platform/models/common/agentModels.js';
import type { Event } from '../../../../base/common/event.js';
import { PRODUCT_SLASH_COMMANDS, TASK_SLASH_COMMAND_NAMES } from '../../../../../../.build/protocol/typescript/ProductSlashCommands.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { SkillReference } from '../../../../platform/agentHost/common/appServerApi.js';
import type { ModelReasoningEffort } from './modelCatalog.js';
import type { ResolvedChatContext } from './chatContextService.js';
import type { QueuedMessage, QueueMessageTarget } from '../../../../platform/agentHost/common/agent.js';
export type { QueuedMessage, QueueMessageTarget } from '../../../../platform/agentHost/common/agent.js';

import type { ApprovalMode } from '../../../../platform/agentHost/common/approvalModes.js';

export type { ModelCatalogEntry } from './modelCatalog.js';

import type { SessionId, ThreadId, IMessageCheckpoint as ChatCheckpoint, AgentThreadHistoryState } from '../../../../platform/agentHost/common/agent.js';
export type { SessionId, ThreadId, IMessageCheckpoint as ChatCheckpoint } from '../../../../platform/agentHost/common/agent.js';
export { AgentThreadHistoryConflictError as ChatHistoryConflictError } from '../../../../platform/agentHost/common/agentService.js';
export { AgentThreadHistoryAnchorError as ChatHistoryAnchorError, AgentThreadNotFoundError as ChatThreadNotFoundError } from '../../../../platform/agentHost/common/agentService.js';

/** Identifies the reply that produced a document edit, independently of the visible Chat. */
export interface ChatEditSource {
	readonly threadId: ThreadId;
	readonly turnId: string;
	readonly sessionId?: SessionId;
	readonly codeBlockSuggestionId?: EditSuggestionId;
	readonly languageId?: string;
}

export type ChatEditOutcome = 'completed' | 'failed' | 'interrupted';

export interface RestoreChatCheckpointOptions {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly itemId: string;
	readonly boundary: 'before' | 'after';
	readonly historyOnly?: boolean;
	readonly title: string;
}

/** An Agent role that can start a new Code conversation. */
export type ChatAgent = {
	readonly name: string;
	readonly description: string;
} & ChatAgentSource;

type ChatAgentSource =
	| { readonly sourceId: string; readonly builtIn?: never; readonly userDefined?: never; }
	| { readonly sourceId?: never; readonly builtIn: true; readonly userDefined?: never; }
	| { readonly sourceId?: never; readonly builtIn?: never; readonly userDefined: true; };
export type DirectoryChatAgent = Extract<ChatAgent, { readonly sourceId: string; }>;

export type { ApprovalMode } from '../../../../platform/agentHost/common/approvalModes.js';

export interface SlashCommandDefinition {
	readonly name: string;
	readonly description: string;
	readonly argumentMode: 'none' | 'optional';
	readonly argumentHint?: string;
}

/** Shared product metadata; execution bindings remain with each client. */
export const ProductSlashCommands: Readonly<Record<keyof typeof PRODUCT_SLASH_COMMANDS, SlashCommandDefinition>> = PRODUCT_SLASH_COMMANDS;

export type TaskSlashCommandName = typeof TASK_SLASH_COMMAND_NAMES[number];

export function isTaskSlashCommandName(name: unknown): name is TaskSlashCommandName {
	return TASK_SLASH_COMMAND_NAMES.some(command => command === name);
}

/** Task commands use the ordinary submission path, including attachments and queueing. */
export function isTaskSlashCommand(text: string): boolean {
	const command = text.trimStart().split(/\s/, 1)[0];
	return command.startsWith('/') && isTaskSlashCommandName(command.slice(1));
}

/** Applies the host's default command to plain input and keeps attachment spans aligned. */
export function applyDefaultTaskCommand(text: string, command: TaskSlashCommandName | undefined, contexts: readonly ResolvedChatContext[] = []): { text: string; contexts: readonly ResolvedChatContext[]; } {
	if (command === undefined || isTaskSlashCommand(text)) return { text, contexts };
	const prefix = `/${command} `;
	return {
		text: prefix + text,
		contexts: contexts.map(context => context.reference ? {
			...context,
			reference: { start: context.reference.start + prefix.length, end: context.reference.end + prefix.length },
		} : context),
	};
}

export interface SkillSelectorDefinition {
	readonly name: string;
	/** Manual suggestions only. Exact references and skill activation use the full catalog. */
	readonly hidden?: boolean;
	readonly displayName?: string;
	readonly description: string;
	readonly source: string;
	readonly skill: SkillReference;
}

/** Current context estimate and execution capacity, independently of accumulated billing usage. */
export interface ChatContextUsage {
	readonly estimatedTokens: number;
	readonly contextWindow?: number;
	readonly autoCompactAt?: number;
	readonly model?: ModelRef;
	readonly latestRequestTokens?: number;
	readonly categories: readonly {
		readonly category: 'systemPrompt' | 'systemTools' | 'memoryFiles' | 'skills' | 'conversation';
		readonly tokens: number;
	}[];
}

/** The same admissible input boundary Core uses to decide automatic compaction. */
export function getContextInputBudget(usage: ChatContextUsage): number | undefined {
	const budget = usage.autoCompactAt ?? usage.contextWindow;
	return budget !== undefined && budget > 0 ? budget : undefined;
}

/** User-facing Hook feedback; process evidence remains in Agent Debug Logs. */
export interface IChatHookPart {
	readonly kind: 'hook';
	/** The owning transcript's typed run, including status and Turn/tool identity. */
	readonly run: ChatHookRun;
}

export const enum ChatRequestQueueKind {
	Queued = 'queued',
	Steering = 'steering',
}

/** Captured origin, cancellation and idempotency of one composer submission. */
export interface ChatSubmissionOptions {
	/** Ask for research and source verification for this message only. */
	readonly deepSearch?: boolean;
	/** An explicit choice; absence keeps the owning composer's automatic dispatch policy. */
	readonly queue?: ChatRequestQueueKind;
	readonly signal?: AbortSignal;
	readonly source?: { readonly sessionId: SessionId; readonly threadId: ThreadId; };
	readonly commandId?: string;
}

/** The submitting surface knows the thread history before dispatch. These flags stay in the renderer. */
interface ChatRequestOrigin {
	readonly isNewSession?: boolean;
	readonly isNewChat?: boolean;
}

export interface StartTurnOptions extends ChatSubmissionOptions, ChatRequestOrigin {
	/** The owning surface may narrow the frozen Turn catalog without replacing the user's disabled tools. */
	readonly toolScope?: { readonly artifact?: ArtifactIntent; readonly threadId?: ThreadId; readonly allowed?: readonly string[]; readonly disabled?: readonly string[]; };
	/** The owning surface may require ordinary model tool calls for this Turn. */
	readonly toolMode?: 'direct';
	/** Literal messages bypass product slash-command interpretation, including queued delivery. */
	readonly commandInterpretation?: CommandInterpretation;
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly expectedSequence: number;
	readonly text: string;
	readonly approvalMode?: ApprovalMode;
	readonly model?: ModelRef;
	readonly modelRouting?: 'auto';
	/** Overrides this Turn's model effort without changing the user's model settings. */
	readonly reasoningEffort?: ModelReasoningEffort;
	readonly contexts?: readonly ResolvedChatContext[];
	readonly skills?: readonly SkillReference[];
}

export interface AskInlineOptions extends Omit<StartTurnOptions, 'expectedSequence' | 'commandInterpretation' | keyof ChatRequestOrigin | 'queue'> {
	readonly sourceTurnId: string;
	readonly followUpThreadId?: string;
	readonly selection?: string;
}

export interface StartReviewOptions extends ChatRequestOrigin {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly expectedSequence: number;
	readonly commandId?: string;
	readonly target: AgentReviewTarget;
}
export interface ConfigureAdvisorOptions { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly expectedSequence: number; readonly selection: AdvisorSelection; }
export interface ConsultAdvisorOptions extends ChatRequestOrigin { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly expectedSequence: number; readonly question: string; }
export interface CompactContextOptions { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly expectedSequence: number; readonly retentionPrompt?: string; }
export interface SteerTurnOptions extends ChatSubmissionOptions { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly turnId: string; readonly expectedSequence: number; readonly text: string; readonly contexts?: readonly ResolvedChatContext[]; }
export interface InterruptTurnOptions { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly turnId: string; readonly expectedSequence: number; }
export interface ResolveInteractionOptions extends InterruptTurnOptions { readonly requestId: string; readonly response: AgentInteractionDecision; }

// Path lists are immutable capture snapshots shared by preview, file rows and multi-diff.
const turnPathIndexes = new WeakMap<readonly string[], ReadonlySet<string>>();

export function hasTurnChangePath(paths: readonly string[], path: string): boolean {
	if (paths.length < 2) { return paths[0] === path; }
	let index = turnPathIndexes.get(paths);
	if (!index) {
		index = new Set(paths);
		turnPathIndexes.set(paths, index);
	}
	return index.has(path);
}

export function canPreviewTurnChange(summary: TurnChangeSetSummary, path: string): boolean {
	return summary.captureState === 'sealed'
		&& summary.commitState !== 'queued'
		&& summary.commitState !== 'committing'
		&& summary.commitState !== 'recovering'
		&& !hasTurnChangePath(summary.committedPaths, path)
		&& (summary.commitState !== 'recoveryUnavailable' || !hasTurnChangePath(summary.conflictPaths, path));
}

/** Stable review identity for one file in an exact conversation checkpoint. */
export function createThreadChangeFileResource(sessionId: string, threadId: string, revision: string, repositoryId: string, path: string): URI {
	return URI.from({
		scheme: 'ash-thread-change', path: `/${threadId}/${repositoryId}/${path}`,
		query: new URLSearchParams({ session: sessionId, thread: threadId, revision, repository: repositoryId }).toString(),
	});
}

export interface IChatThreadActionEvent {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly action: 'renamed' | 'commitInvoked';
}

export type ChatAttachmentKind = 'file' | 'directory' | 'image' | 'audio' | 'instruction' | 'chat' | 'context';

export interface IChatRequestSubmittedEvent {
	/** Aggregates only. Never retain the query, attachment names, or their contents. */
	readonly queryLength?: number;
	readonly attachmentCounts?: Readonly<Partial<Record<ChatAttachmentKind, number>>>;
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly isNewSession: boolean;
	readonly isNewChat: boolean;
	/** The submitting composer's journal revision fences replies arriving after a newer cross-window request. */
	readonly requestSequence: number;
}

/** Frontend Chat operations, catalogs, and Thread update lifecycle. */
export interface ChatInteractionOfferChange {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly offer?: AgentInteractionOffer;
}

export type RewriteChatRequestOptions = {
	readonly signal?: AbortSignal;
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly turnId: string;
	readonly itemId: string;
	readonly commandId: string;
} & ({
	readonly text: string;
	readonly contexts?: readonly ResolvedChatContext[];
	readonly commandInterpretation?: CommandInterpretation;
} | {
	/** Replay the accepted submission, without borrowing text from the rendered row. */
	readonly text?: undefined;
	/** A footer retry is valid only while this reply is still the latest one. */
	readonly retryResponseId?: string;
	readonly contexts?: undefined;
	readonly commandInterpretation?: undefined;
});

export function getAcceptedChatRequest(turn: Turn) {
	const message = turn.items.find(item => item.type === 'userMessage');
	if (message?.type !== 'userMessage' || !message.clientId) return undefined;
	const input: AgentInput[] = [];
	// Submission identity separates the accepted request from later steering.
	for (const item of turn.items) {
		if (!('clientId' in item) || item.clientId !== message.clientId) continue;
		switch (item.type) {
			case 'userMessage': input.push({ type: 'text', text: item.text }); break;
			case 'userContext':
				// A rewrite gets the current profile when submitted.
				if (!isPreferredNameContext(item)) input.push({ type: 'context', name: item.name, content: item.content, ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}) });
				break;
			case 'userImage': input.push({ type: 'image', url: item.url }); break;
			case 'userImageAttachment': input.push({ type: 'imageAttachment', attachment: item.attachment }); break;
			case 'userAudioAttachment': input.push({ type: 'audioAttachment', attachment: item.attachment }); break;
		}
	}
	return { message, input };
}

export interface IChatService {
	readonly _serviceBrand: undefined;
	/** Sends the accepted or edited request from its checkpoint in a separate Thread. */
	rewriteRequest(options: RewriteChatRequestOptions): Promise<{ readonly sessionId: SessionId; readonly threadId: ThreadId; }>;
	renameThread(sessionId: SessionId, threadId: ThreadId, title: string): Promise<void>;
	/** Only accepted local submissions establish window activity; broadcasts never establish ownership. */
	readonly onDidSubmitRequest: Event<IChatRequestSubmittedEvent>;
	readonly onDidRunThreadAction: Event<IChatThreadActionEvent>;
	/** Current connection delivery authority; committed history does not grant this lease. */
	getInteractionOffer(sessionId: SessionId, threadId: ThreadId): AgentInteractionOffer | undefined;
	readonly onDidChangeInteractionOffer: Event<ChatInteractionOfferChange>;
	readHistoryState(sessionId: SessionId, threadId: ThreadId): Promise<AgentThreadHistoryState>;
	moveHistory(options: { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly expectedSequence: number; readonly direction: 'undo' | 'redo'; }): Promise<void>;
	readCheckpoints(sessionId: SessionId, threadId: ThreadId): Promise<readonly ChatCheckpoint[]>;
	/** Creates an independent Thread and directory from the backend's immutable checkpoint. */
	restoreCheckpoint(options: RestoreChatCheckpointOptions): Promise<{ readonly sessionId: SessionId; readonly threadId: ThreadId; }>;
	/** Session invalidation also discovers Threads that have not yet been subscribed. */
	readonly onDidChangeSession: Event<{ readonly sessionId: SessionId; readonly agentTreeChanged: boolean; }>;
	readonly onDidUpdateThread: Event<ThreadUpdateEnvelope>;
	readonly onDidUpdateThreadTranscript: Event<ThreadTranscriptUpdateEnvelope>;
	readonly onDidUpdateGoal: Event<ThreadGoalUpdate>;
	/** A routed service identifies the conversations whose host became ready. */
	readonly onDidBecomeReady: Event<void | { affectsSession(sessionId?: SessionId, draftProviderId?: string): boolean; }>;
	readonly onDidUpdateTurnChanges: Event<TurnChangesUpdate>;
	readonly onDidChangeQueue: Event<void | { affectsQueue(sessionId: SessionId, threadId: ThreadId): boolean; }>;
	listSlashCommands(): Promise<readonly SlashCommandDefinition[]>;
	readThread(sessionId: SessionId, threadId: ThreadId, history?: ThreadSnapshotHistory): Promise<ThreadRead>;
	readContextUsage(sessionId: SessionId, threadId: ThreadId): Promise<ChatContextUsage>;
	/** The owner retains the subscription across refreshes/reconnects until explicitly released. */
	subscribeThread(sessionId: SessionId, threadId: ThreadId, afterSequence: number, owner: object, history?: ThreadSnapshotHistory): Promise<ThreadSubscription>;
	unsubscribeThread(sessionId: SessionId, threadId: ThreadId, owner: object): Promise<void>;
	startTurn(options: StartTurnOptions): Promise<void>;
	askInline(options: AskInlineOptions): Promise<{ readonly sessionId: string; readonly threadId: string; }>;
	startReview(options: StartReviewOptions): Promise<void>;
	queueTurn(options: StartTurnOptions): Promise<void>;
	/** Pending, paused, delivering and rejected messages in the backend's queue order. */
	readQueue(sessionId: SessionId, threadId: ThreadId): Promise<readonly QueuedMessage[]>;
	getPendingRequests(sessionId: SessionId, threadId: ThreadId): Promise<readonly QueuedMessage[]>;
	pausePendingRequest(target: QueueMessageTarget): Promise<QueuedMessage>;
	resumePendingRequest(target: QueueMessageTarget): Promise<QueuedMessage>;
	movePendingRequest(target: QueueMessageTarget, direction: 'up' | 'down'): Promise<QueuedMessage>;
	editPendingRequest(target: QueueMessageTarget, text: string, queue?: ChatRequestQueueKind, commandInterpretation?: CommandInterpretation): Promise<QueuedMessage>;
	removePendingRequest(target: QueueMessageTarget): Promise<QueuedMessage>;
	/** Promote the original queued input to this exact turn without interrupting it. */
	steerPendingRequest(target: QueueMessageTarget, turnId: string): Promise<void>;
	/** Promote the durable message before interrupting the captured active task. */
	sendPendingRequestImmediately(target: QueueMessageTarget, text?: string, commandInterpretation?: CommandInterpretation): Promise<void>;
	setRecapPresence?(sessionId: SessionId, threadId: ThreadId, surface: string, focused: boolean | null): Promise<void>;
	generateActivityTitle?(sessionId: SessionId, threadId: ThreadId, turnId: string, toolItemIds: readonly string[], locale: string): Promise<{ active: string; completed: string; } | undefined>;
	generateRecap?(sessionId: SessionId, threadId: ThreadId): Promise<string>;
	compactContext(options: CompactContextOptions): Promise<void>;
	configureAdvisor(options: ConfigureAdvisorOptions): Promise<void>;
	consultAdvisor(options: ConsultAdvisorOptions): Promise<void>;
	readAdvisorDefault(): Promise<AdvisorConfig | null>;
	saveAdvisorDefault(advisor: AdvisorConfig | null): Promise<void>;
	steerTurn(options: SteerTurnOptions): Promise<void>;
	interruptTurn(options: InterruptTurnOptions): Promise<void>;
	resolveInteraction(options: ResolveInteractionOptions): Promise<void>;
	listTurnChanges(sessionId: SessionId, threadId: ThreadId): Promise<readonly TurnChangeSetSummary[]>;
	readThreadChanges(sessionId: SessionId, threadId: ThreadId): Promise<ThreadChangesSummary>;
	readThreadChangeFile(sessionId: SessionId, threadId: ThreadId, revision: string, repositoryId: string, path: string): Promise<TurnChangeFileContents>;
	readTurnChange(sessionId: SessionId, threadId: ThreadId, changeSetId: string): Promise<TurnChangeDetails>;
	readTurnChangeFile(sessionId: SessionId, threadId: ThreadId, changeSetId: string, path: string): Promise<TurnChangeFileContents>;
	generateTurnChangeMessage(sessionId: SessionId, threadId: ThreadId, changeSetId: string, expectedRevision: number): Promise<readonly TurnChangeSetSummary[]>;
	updateTurnChangeDraft(sessionId: SessionId, threadId: ThreadId, changeSetId: string, expectedRevision: number, message: string): Promise<readonly TurnChangeSetSummary[]>;
	prepareTurnCommit(sessionId: SessionId, threadId: ThreadId, selections: readonly TurnCommitSelection[], message: string): Promise<TurnCommitPreview>;
	readTurnCommit(sessionId: SessionId, threadId: ThreadId, commitId: string): Promise<TurnCommitPreview>;
	readTurnCommitFile(sessionId: SessionId, threadId: ThreadId, commitId: string, path: string): Promise<TurnChangeFileContents>;
	commitTurnChange(sessionId: SessionId, threadId: ThreadId, commitId: string): Promise<readonly TurnChangeSetSummary[]>;
	discardThreadChanges(sessionId: SessionId, threadId: ThreadId, expectedRevision: number): Promise<readonly TurnChangeSetSummary[]>;
}

export const IChatService = createServiceIdentifier<IChatService>('chatService');
