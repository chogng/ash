import type { FileSearchDirectory } from '../../search/common/fileSearch.js';
import type { SkillReference } from './appServerApi.js';
import type { URI } from '../../../base/common/uri.js';
import type { ModelRef, ModelReasoningEffort, AdvisorConfig, AdvisorSelection } from '../../models/common/agentModels.js';
import type { ApprovalMode } from './approvalModes.js';
import type { WorkspaceTrustPermission } from '../../workspace/common/workspaceTrust.js';

export type WorkbenchWindow = 'ide' | 'agentWindow';

export type CommandInterpretation = 'product' | 'literal';

export type TaskExecution = 'agent' | 'plan' | 'debug' | 'swarm' | 'ask';

export type SessionId = string;

export type ThreadId = string;

/** Code selected for a read-only reviewer Turn, independent of approval review. */
export type AgentReviewTarget =
	| { readonly type: 'uncommittedChanges'; }
	| { readonly type: 'stagedChanges'; }
	| { readonly type: 'baseBranch'; readonly branch: string; }
	| { readonly type: 'custom'; readonly instructions: string; };


export interface SessionMutationParams {
	readonly sessionId: string;
	readonly commandId: string;
}

export type SessionArchiveReason = 'projectRemoval';

export const artifactKinds = ['docs', 'slides', 'design', 'sheet', 'whiteboard', 'data', 'motion'] as const;
export type ArtifactIntent =
	| { readonly type: 'create'; readonly kind: typeof artifactKinds[number]; readonly assetGrant?: string; readonly designSystemGrant?: string; }
	| { readonly type: 'bound'; readonly kind: typeof artifactKinds[number]; readonly assetGrant?: string; readonly bindingId: string; readonly origin: 'chat' | 'code'; }
	| { readonly type: 'external'; readonly bindingId: string; };

export type AgentInput =
	| { readonly type: 'text'; readonly text: string; }
	| { readonly type: 'context'; readonly name: string; readonly content: string; readonly sourceUrl?: string; }
	| { readonly type: 'localAttachment'; readonly uri: string; readonly kind: 'file' | 'directory'; }
	| { readonly type: 'chatReference'; readonly name: string; readonly sessionId: SessionId; readonly threadId: ThreadId; }
	| { readonly type: 'toolSelection'; readonly deepSearch?: boolean; readonly artifact?: ArtifactIntent; readonly disabled: string[]; readonly allowed?: string[]; }
	| { readonly type: 'image'; readonly url: string; }
	| { readonly type: 'audio'; readonly url: string; }
	| { readonly type: 'imageAttachment'; readonly attachment: ChatImageAttachment; }
	| { readonly type: 'audioAttachment'; readonly attachment: ChatAudioAttachment; }
	| { readonly type: 'instruction'; readonly path: string; }
	| { readonly type: 'skill'; readonly skill: SkillReference; };

interface SessionOperations {
	readonly createThread: { readonly title: string; };
	readonly archiveThread: { readonly threadId: ThreadId; };
	readonly archive: { readonly reason?: SessionArchiveReason; };
	readonly rename: { readonly title: string; };
	readonly allowHighMemory: { readonly threadId: ThreadId; readonly stoppedAtUnixMs: number; };
	readonly delete: {};
	readonly restore: {};
	readonly stop: {};
	readonly configureAdvisor: {
		readonly threadId: string;
		readonly expectedSequence: number;
		readonly selection: AdvisorSelection;
	};
	readonly consultAdvisor: {
		readonly threadId: string;
		readonly expectedSequence: number;
		readonly question: string;
	};
	readonly startTurn: {
		readonly threadId: string;
		readonly expectedSequence: number;
		readonly commandInterpretation?: CommandInterpretation;
		readonly approvalMode?: ApprovalMode | null;
		readonly model?: ModelRef | null;
		readonly modelRouting?: 'auto';
		readonly reasoningEffort?: ModelReasoningEffort | null;
		readonly toolMode?: 'direct' | 'codeMode' | 'codeModeOnly' | null;
		readonly input: AgentInput[];
	};
	readonly askInline: Pick<SessionOperations['startTurn'], 'threadId' | 'approvalMode' | 'model' | 'modelRouting' | 'reasoningEffort' | 'input'> & {
		readonly sourceTurnId: string;
		readonly followUpThreadId?: string;
		readonly selection?: string;
	};
	readonly startReview: {
		readonly threadId: string;
		readonly expectedSequence: number;
		readonly target: AgentReviewTarget;
	};
	readonly compactContext: {
		readonly threadId: string;
		readonly expectedSequence: number;
		readonly retentionPrompt?: string | null;
	};
	readonly steerTurn: {
		readonly threadId: string;
		readonly expectedSequence: number;
		readonly turnId: string;
		readonly input: AgentInput[];
	};
	readonly interruptTurn: { readonly threadId: string; readonly expectedSequence: number; readonly turnId: string; };
	readonly resolveInteraction: {
		readonly threadId: string;
		readonly expectedSequence: number;
		readonly turnId: string;
		readonly requestId: string;
		readonly response: AgentInteractionDecision;
	};
}

export type SessionOperationInput<T extends keyof SessionOperations> = SessionMutationParams & SessionOperations[T];

export interface SessionReadParams {
	readonly sessionId: string;
}

export interface SessionWorktreeStart {
	readonly remote: string;
	readonly remoteIdentity: string;
	readonly reference: string;
	readonly commit: string;
}

export type SessionAccess = 'profile' | 'workspace';

export type AgentRoleSource = { readonly type: 'builtIn'; } | { readonly type: 'user'; } | { readonly type: 'directory'; readonly id: string; };

export type AgentRoleSelection =
	| { readonly type: 'default'; }
	| { readonly type: 'exact'; readonly name: string; readonly source: AgentRoleSource; };

export interface SessionCreateParams {
	readonly agentId?: string;
	readonly access: SessionAccess;
	readonly deferCatalog?: true;
	readonly worktreeStart?: SessionWorktreeStart;
	readonly environmentVariables?: Readonly<Record<string, string>>;
	readonly commandId: string;
	readonly title: string;
	/** A new branch for this conversation's managed worktree; omitted keeps the default target. */
	readonly branchName?: string;
	readonly executionTarget:
	| { readonly type: 'local'; readonly root: string; }
	| { readonly type: 'ssh'; readonly host: string; readonly root: string; }
	| { readonly type: 'remote'; readonly authority: string; readonly root: string; }
	| { readonly type: 'provider'; readonly providerId: string; readonly workspace: string; readonly root: string; readonly hostAuthority?: string; }
	| null;
	readonly agent: AgentRoleSelection;
}

export interface AgentSessionActivity {
	readonly status: 'idle' | 'needsInput' | 'working' | 'readyForReview' | 'completed' | 'failed' | 'stopped';
	readonly statusChangedAtUnixMs: number;
	readonly readyResult?: { readonly turnId: string; readonly summary: string; } | null;
	readonly activity?: { readonly type: 'operation' | 'question' | 'failure'; readonly text: string; } | null;
	readonly summary?: string | null;
}

export interface SessionResourceStop {
	readonly threadId: ThreadId;
	readonly stoppedAtUnixMs: number;
	readonly usedGb: number;
	readonly installedGb: number;
	readonly lifted: boolean;
}

/** Invalidates a Session's catalog entry and, when needed, its execution tree. */
export interface AgentSessionChange {
	readonly resourceStops?: readonly SessionResourceStop[];
	readonly sessionId: SessionId;
	readonly agentTreeChanged: boolean;
}

export interface AgentSession {
	readonly access: SessionAccess;
	readonly sessionId: string;
	readonly source?: 'automation';
	readonly title: string;
	readonly status: 'active' | 'archived';
	readonly executionTarget?: SessionCreateParams['executionTarget'];
	readonly model?: ModelRef | null;
	readonly manager: AgentSessionActivity;
	readonly threads: readonly {
		readonly threadId: string;
		readonly title: string;
		readonly createdAtUnixMs?: number;
		readonly lastActivityAtUnixMs?: number;
		readonly recap?: string | null;
		readonly origin?: ThreadOrigin | null;
		readonly parentThreadId?: string | null;
		readonly forkedFromId?: string | null;
		readonly status: 'active' | 'archived';
		readonly manager?: AgentSessionActivity | null;
	}[];
}

export interface AgentExecutionNode {
	readonly threadId: string;
	readonly threadSequence: number;
	readonly title: string;
	readonly origin?: ThreadOrigin | null;
	readonly parentThreadId?: string | null;
	readonly forkedFromId?: string | null;
	readonly executionStatus: 'idle' | 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
	readonly currentTurnId?: string | null;
	readonly waitingReason?: 'approval' | 'userInput' | 'capability' | null;
	readonly usage: ModelUsageSummary;
	readonly goal?: ThreadGoal | null;
	readonly role?: { readonly name: string; readonly selectionReason: 'explicit' | 'automatic'; } | null;
	readonly result?: { readonly status: string; readonly summary: string; } | null;
	readonly joins?: readonly { readonly status: 'waiting' | 'satisfied'; }[];
	readonly children?: readonly AgentExecutionNode[];
}

interface AgentTree {
	readonly roots: readonly AgentExecutionNode[];
}

export interface SessionResult {
	readonly resourceStops?: readonly SessionResourceStop[];
	readonly session: AgentSession;
	readonly agentTree: AgentTree;
}

export interface SessionThreadResult {
	readonly session: AgentSession;
	readonly threadId: string;
}

export interface SessionListResult {
	readonly sessions: readonly AgentSession[];
	readonly nextCursor?: SessionCatalogCursor;
}

export interface SessionCatalogCursor {
	readonly statusChangedAtUnixMs: number;
	readonly sessionId: SessionId;
}

export interface SessionCatalogPage {
	readonly archived?: boolean;
	readonly search?: string;
	readonly limit: number;
	readonly after?: SessionCatalogCursor;
}

export interface SessionCatalogReadResult {
	readonly resourceStops?: readonly SessionResourceStop[];
	readonly session?: AgentSession | null;
}

export interface SessionSubscribeResult extends SessionResult {
	readonly threadSnapshots: readonly ThreadSubscription[];
}

export interface AgentRoleListResult {
	readonly agents: readonly {
		readonly name: string;
		readonly description: string;
		readonly source: AgentRoleSource;
	}[];
}

/** Validated source definitions for inspection; visibility does not grant launch permission. */
export interface AgentRoleDefinition {
	readonly name: string;
	readonly description: string;
	readonly source: AgentRoleListResult['agents'][number]['source'];
	readonly launch: 'any' | 'workflow' | 'delegation' | 'host';
	readonly callers: readonly string[];
	readonly delegates: readonly string[] | null;
	readonly resource?: URI;
	readonly contentDigest: string;
	readonly model: string | null;
	readonly tools: readonly string[] | null;
	readonly disallowedTools: readonly string[];
	readonly requiredTools: readonly string[];
	readonly delegationTools: readonly string[] | null;
	readonly disallowedDelegationTools: readonly string[];
	readonly requiredDelegationTools: readonly string[];
	readonly skills: readonly string[] | null;
	readonly requiredSkills: readonly string[];
	readonly instructions: readonly string[];
	readonly prompt: string;
}

export interface AgentRoleCatalog {
	/** The host adapter supplies the catalog owner when a window has multiple backends. */
	readonly providerId?: string;
	readonly agents: readonly AgentRoleDefinition[];
	readonly diagnostics: readonly string[];
}

export function findAgentRoleDefinition(
	selection: Extract<AgentRoleSelection, { type: 'exact'; }>, definitions: readonly AgentRoleDefinition[],
): AgentRoleDefinition | undefined {
	const source = selection.source;
	return definitions.find(definition => definition.name === selection.name && definition.source.type === source.type
		&& (source.type !== 'directory' || definition.source.type === 'directory' && definition.source.id === source.id));
}

export interface TurnStartResult {
	readonly turnId: string;
	readonly sequence: number;
}

export interface TurnInterruptResult {
	readonly sequence: number;
}

export type TurnSteerResult = TurnStartResult;

export type TurnInteractionResolveResult = TurnInterruptResult;

export type AdvisorConfigureResult = TurnInterruptResult;

export interface QueueEnqueueParams extends SessionMutationParams {
	readonly commandInterpretation?: CommandInterpretation;
	readonly threadId: string;
	readonly model?: ModelRef | null;
	readonly modelRouting?: 'auto';
	readonly reasoningEffort?: ModelReasoningEffort | null;
	readonly toolMode?: SessionOperations['startTurn']['toolMode'];
	readonly approvalMode?: ApprovalMode;
	readonly input: AgentInput[];
}

export interface QueuedMessage {
	readonly deepSearch?: boolean;
	readonly steerTurnId?: string;
	readonly sessionId: string;
	readonly threadId: string;
	/** The durable enqueue command is also the message's stable identity. */
	readonly commandId: string;
	readonly revision: number;
	readonly status: 'pending' | 'paused' | 'delivering' | 'started' | 'rejected' | 'cancelled';
	readonly execution: TaskExecution;
	readonly text: string;
	/** Non-text input is retained by Core and never reconstructed by an editor. */
	readonly contextCount: number;
	readonly turnId?: string;
	readonly error?: string;
}

export interface QueueMessageTarget extends QueueListParams {
	readonly commandId: string;
	readonly expectedRevision: number;
}

export type QueueMessageEdit =
	| { readonly type: 'pause' | 'resume'; }
	| { readonly type: 'move'; readonly direction: 'up' | 'down'; }
	| { readonly type: 'replaceText'; readonly text: string; }
	| { readonly type: 'replaceTextWithDelivery'; readonly text: string; readonly delivery: { readonly type: 'queued' | 'immediate'; } | { readonly type: 'steering'; readonly turnId: string; }; }
	| { readonly type: 'send'; readonly turnId?: string; };

export interface QueueListParams extends SessionReadParams {
	readonly threadId: string;
}

export interface QueueListResult {
	readonly messages: readonly QueuedMessage[];
}

export interface SessionTraceReadParams extends SessionReadParams {
	readonly after: Record<string, number>;
	readonly limit: number;
}

export interface SessionTraceReadResult {
	readonly trace: unknown;
	readonly cursors: Record<string, number>;
	readonly hasMore: boolean;
}

export interface SessionTraceDiagnosticsReadParams extends SessionReadParams {
	readonly after: number;
	readonly limit: number;
}

export interface SessionTraceDiagnosticsReadResult {
	readonly diagnostics: unknown;
	readonly cursor: number;
	readonly hasMore: boolean;
}

export interface SessionTracePayloadReadParams extends SessionReadParams {
	readonly captureId: string;
	readonly payloadId: string;
}

export interface SessionTracePayloadReadResult {
	readonly payload: unknown;
}

export interface SessionTraceGraphReadResult {
	readonly graph: unknown;
}

export interface ChatImageAttachment {
	readonly contentDigest: string;
	readonly mediaType: 'png' | 'jpeg' | 'gif' | 'webP';
	readonly encodedBytes: number;
	readonly width: number;
	readonly height: number;
}

export interface ChatAudioAttachment {
	readonly contentDigest: string;
	readonly mediaType: 'wav' | 'mp3' | 'm4a' | 'webM' | 'ogg';
	readonly encodedBytes: number;
	readonly durationMs: number;
}

export interface ChatReasoningState {
	readonly scope: string;
	readonly item: unknown;
}

export type ChatToolSource =
	| { readonly type: 'product'; readonly component: string; }
	| {
		readonly type: 'plugin';
		readonly pluginId: string;
		readonly version: string;
		readonly packageDigest: string;
		readonly contributionId: string;
	}
	| {
		readonly type: 'mcp';
		readonly serverId: string;
		readonly remoteName: string;
		readonly catalogGeneration: number;
		readonly connectionGeneration: number;
	}
	| { readonly type: 'dynamic'; readonly name: string; }
	| { readonly type: 'extension' | 'system'; readonly id: string; };

export interface ChatToolCallBinding {
	readonly registryIncarnation?: string | null;
	readonly registryGeneration: number;
	readonly definitionDigest: string;
	readonly sourceChain: readonly ChatToolSource[];
	readonly activity?:
	| { readonly type: 'confirmation'; readonly presentation: ToolConfirmationPresentation; }
	| { readonly type: 'read' | 'search' | 'list' | 'edit'; readonly target: string; }
	| { readonly type: 'run'; }
	| { readonly type: 'fileRead'; readonly path: string; readonly offset: number; readonly limit: number; }
	| { readonly type: 'fileSearch' | 'fileList'; readonly pattern: string; readonly path: string; }
	| { readonly type: 'fileEdit'; readonly path: string; }
	| {
		readonly type: 'command';
		readonly program: string;
		readonly arguments: readonly string[];
		readonly workingDirectory: string;
	}
	| null;
	readonly caller:
	| { readonly type: 'direct'; }
	| {
		readonly type: 'codeMode';
		readonly parentToolCallId: string;
		readonly cellId: string;
		readonly runtimeCallId: string;
	};
}

export type ToolConfirmationPresentation =
	| { readonly type: 'modifiedFiles'; readonly files: readonly { readonly path: string; readonly original?: string | null; readonly modified: string; }[]; }
	| { readonly type: 'agentFeedbackReview'; readonly message: string; }
	| { readonly type: 'extensionsInstall'; readonly extensions: readonly string[]; }
	| { readonly type: 'sandboxPrerequisite'; readonly dependencies: readonly string[]; readonly remediations: readonly string[]; }
	| { readonly type: 'authentication'; readonly provider: string; };

export type ToolResultPresentation =
	| { readonly type: 'sessionTarget'; readonly sessionId: string; readonly threadId: string; readonly label: string; }
	| { readonly type: 'automationConfigured'; readonly automationId: string; readonly label: string; };

export type ChatContentPart =
	| {
		readonly type: 'artifact'; readonly artifact: {
			readonly presentation?: ToolResultPresentation | null;
			readonly source: { readonly type: 'embeddedResource'; readonly uri: string; } | { readonly type: 'resourceLink'; readonly uri: string; } | { readonly type: 'mcpApp'; readonly uri: string; } | { readonly type: 'structuredResult'; } | { readonly type: 'viewMetadata'; };
			readonly mimeType: string;
			readonly data: { readonly type: 'text'; readonly text: string; } | { readonly type: 'bytes'; readonly bytes: Uint8Array; } | { readonly type: 'json'; readonly json: string; };
			readonly contentDigest: string;
			readonly truncated: boolean;
			readonly resourceMetadata?: string | null;
		};
	}
	| { readonly type: 'text'; readonly text: string; }
	| {
		readonly type: 'imageAttachment';
		readonly attachment: ChatImageAttachment;
		readonly detail: 'auto' | 'low' | 'high' | 'original';
	}
	| { readonly type: 'imageUrl'; readonly url: string; readonly detail: 'auto' | 'low' | 'high' | 'original'; }
	| { readonly type: 'audioAttachment'; readonly attachment: ChatAudioAttachment; }
	| { readonly type: 'audioUrl'; readonly url: string; };

type MessagePhase = 'commentary' | 'partial_answer' | 'final_answer' | { readonly other: string; };

/** User input clientId identifies the submitting command across all parts; legacy history may omit it. */
export type ResponseCitation =
	| { readonly type: 'web'; readonly url: string; readonly title: string; }
	| { readonly type: 'code'; readonly url: string; readonly license: string; readonly snippet: string; };

export type ThreadItem =
	| { readonly type: 'userMessage'; readonly clientId?: string | null; readonly itemId: string; readonly turnId: string; readonly text: string; }
	| {
		readonly type: 'userContext';
		readonly clientId?: string | null;
		readonly itemId: string;
		readonly turnId: string;
		readonly name: string;
		readonly content: string;
		readonly sourceUrl?: string | null;
	}
	| { readonly type: 'userImage'; readonly clientId?: string | null; readonly itemId: string; readonly turnId: string; readonly url: string; }
	| {
		readonly type: 'userImageAttachment';
		readonly clientId?: string | null;
		readonly itemId: string;
		readonly turnId: string;
		readonly attachment: ChatImageAttachment;
	}
	| {
		readonly type: 'userAudioAttachment';
		readonly clientId?: string | null;
		readonly itemId: string;
		readonly turnId: string;
		readonly attachment: ChatAudioAttachment;
	}
	| {
		readonly type: 'agentMessage';
		readonly itemId: string;
		readonly turnId: string;
		readonly text: string;
		readonly phase?: MessagePhase | null;
		readonly citations?: readonly ResponseCitation[] | null;
	}
	| {
		readonly type: 'reasoning';
		readonly itemId: string;
		readonly turnId: string;
		readonly text: string;
		readonly state: readonly ChatReasoningState[];
	}
	| { readonly type: 'plan'; readonly itemId: string; readonly turnId: string; readonly text: string; }
	| {
		readonly type: 'toolCall';
		readonly itemId: string;
		readonly turnId: string;
		readonly toolCallId: string;
		readonly name: string;
		readonly argumentsJson: string;
		readonly binding?: ChatToolCallBinding | null;
	}
	| {
		readonly type: 'toolResult';
		readonly outputPreview?: { readonly itemOrdinal: number; };
		readonly itemId: string;
		readonly turnId: string;
		readonly toolCallId: string;
		readonly text: string;
		readonly content?: readonly ChatContentPart[] | null;
		readonly isError: boolean;
	};

export type TurnStatus =
	| 'created'
	| 'running'
	| 'waitingForApproval'
	| 'waitingForUserInput'
	| 'waitingForCapability'
	| 'cancelling'
	| 'completed'
	| 'failed'
	| 'interrupted';

export interface TurnError {
	readonly code:
	| 'policyCircuitBreaker'
	| 'modelConfiguration'
	| 'modelRetired'
	| 'modelUnavailable'
	| 'providerCredentials'
	| 'rateLimited'
	| 'connectionFailed'
	| 'providerUnavailable'
	| 'providerHttp'
	| 'modelInvocationFailed'
	| 'contextOverflow'
	| 'providerAuth'
	| 'invalidRequest'
	| 'invalidResponse'
	| 'completionPersistenceFailed'
	| 'interactionDeadlineElapsed'
	| 'toolRepetition'
	| 'usageLimited'
	| 'worktreeCaptureFailed';
	readonly message: string;
	readonly retryable: boolean;
}

export type PlanStepStatus = 'pending' | 'inProgress' | 'completed';

export interface PlanStep {
	readonly step: string;
	readonly status: PlanStepStatus;
}

export interface PlanUpdate {
	readonly explanation?: string | null;
	readonly steps: readonly PlanStep[];
}

export interface Turn {
	readonly deepSearch?: boolean;
	/** Execution directory at acceptance, when recorded by the Thread owner. */
	readonly directory?: SessionCreateParams['executionTarget'];
	readonly kind: 'coding' | 'review' | 'advisor' | 'shell' | 'tool' | 'contextCompaction';
	readonly turnId: string;
	readonly status: TurnStatus;
	readonly execution: TaskExecution;
	readonly resumedAfterRestart?: boolean;
	readonly approvalMode: ApprovalMode;
	readonly model?: ModelRef | null;
	readonly modelRouting?: 'selected' | 'fallback' | 'reused' | 'upgraded';
	readonly reasoningEffort?: ModelReasoningEffort | null;
	readonly plan?: PlanUpdate | null;
	/** Durable execution-start evidence; results and pending interactions take precedence. */
	readonly startedToolCallIds?: readonly string[] | null;
	/** Readable wait metadata; only an owner-directed offer grants access to the actionable request. */
	readonly pendingInteraction?: {
		readonly requestId: string;
		readonly itemId?: string | null;
		readonly kind: AgentRequest['type'];
		readonly deadline?: { readonly expiresAtUnixMs: number; } | null;
	} | null;
	readonly usage: ModelUsageSummary;
	readonly items: readonly ThreadItem[];
	readonly error?: TurnError | null;
}

export interface ModelUsageTotal {
	readonly reported: number;
	readonly complete: boolean;
}

export type ModelUsagePurpose = 'conversation' | 'activityTitle' | 'threadTitle' | 'threadRecap' | 'dreaming';

/** Servers predating background usage only report conversation calls. */
export interface ModelUsageGroup {
	readonly purpose?: ModelUsagePurpose;
	readonly provider: string | null;
	readonly model: string | null;
	readonly usage: ModelUsageSummary;
}

export type DailyModelUsage = readonly ModelUsageGroup[];

export interface SessionUsageReport {
	readonly canClear: boolean;
	readonly sessions: readonly {
		readonly label: {
			readonly id: string;
			readonly createdAtUnixMs: number;
			readonly status: 'active' | 'archived' | 'deleted';
			readonly deletedAtUnixMs: number | null;
		} | null;
		readonly usage: ModelUsageSummary;
		readonly referenceCost: {
			readonly knownAmounts: readonly { readonly currency: string; readonly picoUnits: string; }[];
			readonly complete: boolean;
		};
	}[];
}

export interface ModelUsageSummary {
	readonly modelInvocations: number;
	readonly inputTokens: ModelUsageTotal;
	readonly outputTokens: ModelUsageTotal;
	readonly cachedInputTokens: ModelUsageTotal;
	readonly cacheWriteInputTokens: ModelUsageTotal;
	readonly reasoningTokens: ModelUsageTotal;
}

export type ThreadGoalStatus = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';

export interface ThreadGoal {
	readonly threadId: ThreadId;
	readonly goalId: string;
	readonly objective: string;
	readonly status: ThreadGoalStatus;
	readonly tokenBudget?: number | null;
	readonly tokensUsed: number;
}

export type ThreadOrigin =
	| { readonly type: 'root'; }
	| { readonly type: 'fork'; readonly parentThreadId: ThreadId; readonly parentSequence: number; }
	| { readonly type: 'teamMember'; readonly parentThreadId: ThreadId; readonly parentSequence: number; }
	| { readonly type: 'comparison'; readonly parentThreadId: ThreadId; readonly parentSequence: number; }
	| {
		readonly type: 'sideChat'; readonly parentThreadId: ThreadId; readonly parentSequence: number;
		readonly sourceTurnId: string; readonly contextThreadId: ThreadId; readonly contextSequence: number;
		readonly presentation?: 'sideBySide' | 'inline' | null;
		readonly selection?: string | null;
	}
	| {
		readonly type: 'message';
		readonly parentThreadId: ThreadId;
		readonly parentSequence: number;
		readonly itemId: string;
		readonly boundary: 'before' | 'after';
	}
	| { readonly type: 'rewind'; readonly parentThreadId: ThreadId; readonly beforeTurnId: string; }
	| {
		readonly type: 'agentSpawn';
		readonly parentThreadId: ThreadId;
		readonly parentSequence: number;
		readonly delegationId: string;
	}
	| { readonly type: 'replacement'; readonly sourceThreadId: ThreadId; readonly sourceSequence: number; };

export interface Thread {
	readonly advisor: AdvisorSelection;
	readonly agentId: string;
	readonly origin: ThreadOrigin;
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly title: string;
	readonly status: 'active' | 'archived';
	readonly sequence: number;
	readonly usage: ModelUsageSummary;
	readonly goal?: ThreadGoal | null;
	readonly turns: readonly Turn[];
}

export interface ThreadGoalUpdate {
	readonly threadId: ThreadId;
	readonly goal?: ThreadGoal;
}

export interface UserInputPreview {
	readonly kind: string;
	readonly value: string;
}

export interface UserInputOption {
	readonly preview?: UserInputPreview | null;
	readonly label: string;
	readonly description: string;
}

export interface UserInputQuestion {
	readonly id: string;
	readonly header: string;
	readonly question: string;
	/** Legacy wire questions default to required at the adapter boundary. */
	readonly required: boolean;
	readonly options?: readonly UserInputOption[];
	readonly allowFreeForm: boolean;
	readonly validation?: UserInputValidation | null;
}

export interface UserInputValidation {
	readonly type: 'string' | 'number' | 'integer';
	readonly min: string | null;
	readonly max: string | null;
}

export interface RequestUserInput {
	readonly questions: readonly UserInputQuestion[];
	readonly planReview?: {
		readonly markdown: string;
		readonly decisionQuestionId: string;
		readonly approveValue: string;
		readonly reviseValue: string;
		readonly feedbackQuestionId: string;
	} | null;
}

export interface ActionApprovalCapability {
	readonly kind:
	| 'fileRead'
	| 'fileWrite'
	| 'processSpawn'
	| 'network'
	| 'credentialUse'
	| 'externalMutation'
	| 'systemConfiguration'
	| 'userInterface';
	readonly scope: string;
}

export type ActionApprovalDecision = 'approveOnce' | 'approveForSession' | 'approveFileWriteForSession' | 'approveCommandPrefixForSession' | 'approveAndSaveRule' | 'decline';

export interface ActionApprovalRiskAssessment {
	readonly riskLevel: 'low' | 'medium' | 'high' | 'critical';
	readonly reason: string;
}

export interface ActionApprovalRequest {
	readonly riskAssessment?: ActionApprovalRiskAssessment | null;
	readonly allowedDecisions?: readonly ActionApprovalDecision[];
	readonly command?: { readonly program: string; readonly arguments: readonly string[]; } | null;
	readonly sessionCommandPrefix?: { readonly program: string; readonly arguments: readonly string[]; } | null;
	/** Captured sandbox enforcement evidence; an ordinary failed command is not a denial. */
	readonly sandboxDenial?: {
		readonly reason: string;
		readonly replaySafety: 'safeToRetry' | 'mayHaveSideEffects';
		readonly output: {
			readonly exitStatus: { readonly type: 'code'; readonly code: number; } | { readonly type: 'terminated'; };
			readonly stdout: string;
			readonly stderr: string;
			readonly aggregatedOutput: string;
		};
	} | null;
	readonly reason: string;
	readonly capabilities: readonly ActionApprovalCapability[];
}

export interface DynamicToolCall {
	readonly callId: string;
	readonly name: string;
	readonly definitionDigest: string;
	readonly arguments: unknown;
}

export interface RequestedDirectoryGrant {
	readonly path: string;
	readonly permissions: readonly WorkspaceTrustPermission[];
}

export interface PermissionResponse {
	readonly duration: 'turn' | 'session';
	readonly directories: readonly RequestedDirectoryGrant[];
	readonly networkHosts: readonly string[];
}

export interface PermissionRequest extends PermissionResponse {
	readonly environmentId: string;
	readonly reason: string;
}

export interface ToolResultReviewRequest {
	readonly toolCallId: string;
	readonly toolName: string;
	readonly review: {
		readonly reason: string;
		readonly content: readonly ChatContentPart[];
		readonly isError: boolean;
	};
}

export type AgentRequest =
	| { readonly type: 'approval'; readonly request: ActionApprovalRequest; }
	| { readonly type: 'permissions'; readonly request: PermissionRequest; }
	| { readonly type: 'toolResultReview'; readonly request: ToolResultReviewRequest; }
	| { readonly type: 'userInput'; readonly request: RequestUserInput; }
	| { readonly type: 'dynamicTool'; readonly call: DynamicToolCall; };

export type AgentInteractionDecision = AgentResponse | { readonly type: 'cancelUserInput'; };

export type AgentResponse =
	| { readonly type: 'toolResultReview'; readonly response: { readonly decision: 'share' | 'skip'; }; }
	| { readonly type: 'approval'; readonly response: { readonly decision: ActionApprovalDecision; }; }
	| { readonly type: 'permissions'; readonly response: PermissionResponse; }
	| {
		readonly type: 'userInput';
		readonly response: { readonly answers: Readonly<Record<string, { readonly value: string; }>>; };
	}
	| {
		readonly type: 'dynamicTool';
		readonly response: {
			readonly callId: string;
			readonly content: readonly (
				| { readonly type: 'text'; readonly text: string; }
				| { readonly type: 'image'; readonly dataUrl: string; }
			)[];
			readonly success: boolean;
		};
	};

export interface TurnInteraction {
	readonly requestId: string;
	readonly itemId?: string | null;
	readonly request: AgentRequest;
	readonly deadline?: { readonly expiresAtUnixMs: number; } | null;
}

/** An actionable interaction offered exclusively to this renderer connection. */
export interface AgentInteractionOffer {
	readonly connectionGeneration: number;
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly turnId: string;
	readonly interaction: TurnInteraction;
}

export type ThreadCommittedEvent =
	| { readonly type: 'toolExecutionStarted'; readonly turnId: string; readonly toolCallId: string; }
	| { readonly type: 'interactionResolved' | 'interactionCancelled'; readonly turnId: string; readonly requestId: string; }
	| { readonly type: 'turnCompleted' | 'turnFailed' | 'turnInterrupted'; readonly turnId: string; }
	| { readonly type: 'interactionRequested'; readonly interaction: TurnInteraction; }
	| {
		readonly type:
		| 'threadCreated'
		| 'sessionCatalogVisibilityChanged'
		| 'threadTitleChanged'
		| 'threadRecapUpdated'
		| 'advisorConfigured'
		| 'modelProvidersMigrated'
		| 'threadArchived'
		| 'threadRestored'
		| 'threadMovedToSession'
		| 'threadDirectoryChanged'
		| 'goalCreated'
		| 'goalUpdated'
		| 'goalCleared'
		| 'voiceTranscriptRecorded'
		| 'userGoalChanged'
		| 'turnExecutionBound'
		| 'agentContextSeedCommitted'
		| 'historyPrefixBound'
		| 'threadHistoryMoved'
		| 'historyImported'
		| 'forkHistoryImported'
		| 'forkTurnImported'
		| 'forkHistoryImportCompleted'
		| 'contextCheckpointCommitted'
		| 'contextOverflowRecoveryCommitted'
		| 'turnAccepted'
		| 'turnSkillsLoaded'
		| 'turnStarted'
		| 'turnSkillsLoaded'
		| 'turnPermissionPolicyChanged'
		| 'turnSteered'
		| 'turnSteerDelivered'
		| 'turnExecutionAttempted'
		| 'modelUsageRecorded'
		| 'modelInvocationRecorded'
		| 'modelResponseEvaluated'
		| 'itemCompleted'
		| 'planUpdated'
		| 'hookRunUpdated'
		| 'toolExecutionEscalated'
		| 'turnCancelling'
		| 'delegationRequested'
		| 'delegationStarted'
		| 'delegationCancellationRequested'
		| 'agentCancellationReceived'
		| 'delegationResultProduced'
		| 'delegationResultReceived'
		| 'agentMessageSent'
		| 'agentMessageReceived'
		| 'agentJoinRequested'
		| 'agentJoinSatisfied'
		| 'voiceTranscriptRecorded';
	};

export type ThreadUpdate =
	| { readonly type: 'committed'; readonly event: ThreadCommittedEvent; }
	| { readonly type: 'itemStarted'; readonly item: ThreadItem; }
	| {
		readonly type: 'itemDelta';
		readonly itemId: string;
		readonly delta:
		| { readonly type: 'toolCallArguments'; readonly toolCallId: string; readonly name: string; readonly arguments: string; }
		| { readonly type: 'agentMessage' | 'reasoning' | 'plan'; readonly text: string; }
		| { readonly type: 'agentMessagePhase'; readonly phase: MessagePhase | null; };
	}
	| {
		readonly type: 'toolOutputDelta';
		readonly turnId: string;
		readonly toolCallId: string;
		readonly stream: 'stdout' | 'stderr';
		readonly text: string;
	};

export interface ThreadUpdateEnvelope {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly durableSequence: number;
	readonly streamCursor?: { readonly streamInstanceId: string; readonly sequence: number; } | null;
	readonly update: ThreadUpdate;
}

/** Speech retained by Core independently of execution Turns and their instruction roles. */
export interface AgentVoiceTranscript {
	readonly itemId: string;
	readonly voiceSessionId: string;
	readonly mediaEpoch: number;
	readonly speaker: 'user' | 'assistant';
	readonly text: string;
	readonly startMs: number;
	readonly endMs: number;
	readonly afterItemId: string | null;
}

export interface LoadedTurnSkill {
	readonly name: string;
	readonly source: string;
	readonly reason: 'explicit' | 'automatic';
}

export type ThreadTranscriptEntry =
	| { readonly type: 'skillLoad'; readonly entryId: string; readonly turnId: string; readonly skill: LoadedTurnSkill; }
	| { readonly type: 'voiceTranscript'; readonly entryId: string; readonly turnId?: undefined; readonly transcript: AgentVoiceTranscript; }
	| { readonly type: 'hookRun'; readonly entryId: string; readonly turnId: string; readonly run: ChatHookRun; }
	| {
		readonly type: 'item';
		readonly entryId: string;
		readonly turnId: string;
		readonly item: ThreadItem;
		readonly transient: boolean;
		readonly timestamp?: number;
	}
	| { readonly type: 'turnPlan'; readonly entryId: string; readonly turnId: string; readonly plan: PlanUpdate; }
	| { readonly type: 'turnError'; readonly entryId: string; readonly turnId: string; readonly error: TurnError; }
	| {
		readonly type: 'toolOutput';
		readonly entryId: string;
		readonly turnId: string;
		readonly toolCallId: string;
		readonly stream: 'stdout' | 'stderr';
		readonly text: string;
	};

export interface ChatHookRun {
	readonly runId: string;
	readonly hookId: string;
	readonly event: string;
	readonly status:
	| { readonly type: 'running' | 'continued'; }
	| { readonly type: 'denied' | 'cancelled'; readonly reason: string; }
	| { readonly type: 'failed'; readonly message: string; };
	readonly startedAtUnixMs: number;
	readonly durationMs: number;
	readonly turnId: string | null;
	readonly toolCallId: string | null;
	readonly toolName: string | null;
}

export interface ThreadTranscriptSnapshot {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly durableSequence: number;
	readonly revision: number;
	readonly entries: readonly ThreadTranscriptEntry[];
}

export type ThreadTranscriptChange =
	| { readonly type: 'appendAgentText'; readonly entryId: string; readonly text: string; }
	| { readonly type: 'upsert'; readonly entry: ThreadTranscriptEntry; }
	| { readonly type: 'remove'; readonly entryIds: readonly string[]; }
	| { readonly type: 'clearTransient'; };

export interface ThreadTranscriptUpdateEnvelope {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly durableSequence: number;
	readonly revision: number;
	readonly changes: readonly ThreadTranscriptChange[];
}

/** A bounded, chronological Turn window. Omission preserves full-history callers. */
export type ThreadSnapshotHistory =
	| { readonly type: 'latest'; readonly turnLimit: number; readonly previewToolResults?: boolean; }
	| { readonly type: 'before'; readonly turnId: string; readonly turnLimit: number; readonly previewToolResults?: boolean; };

export interface ThreadHistoryBoundary {
	readonly hasOlderTurns: boolean;
	readonly oldestTurnId?: string | null;
}

export interface ThreadRead {
	readonly thread: Thread;
	readonly directory?: SessionCreateParams['executionTarget'];
	readonly transcript: ThreadTranscriptSnapshot;
	readonly history?: ThreadHistoryBoundary;
}

export interface ThreadSubscription extends ThreadRead {
	readonly updates: readonly ThreadUpdateEnvelope[];
}

export type SessionRuntimeRequest =
	| { readonly operation: 'list'; }
	| { readonly operation: 'probe' | 'checkWorkspaceConfiguration' | 'prepare' | 'stop' | 'remove'; readonly workspace: string; }
	| { readonly operation: 'waitForAvailability'; readonly workspace: string; readonly available: boolean; }
	| { readonly operation: 'observeEngineAvailability'; readonly available?: boolean; };

export type SessionRuntimeResult =
	| { readonly type: 'targets'; readonly targets: readonly NonNullable<SessionCreateParams['executionTarget']>[]; }
	| { readonly type: 'availability'; readonly available: boolean; }
	| { readonly type: 'availabilityWatchUnsupported'; }
	| { readonly type: 'target'; readonly target: NonNullable<SessionCreateParams['executionTarget']>; }
	| { readonly type: 'released'; };

/** A backend-owned message boundary and its file restoration availability. */
export interface IMessageCheckpoint {
	readonly itemId: string;
	readonly turnId: string;
	readonly sourceThreadId: string;
	readonly files: 'git' | 'directory' | 'noFiles' | 'unavailable';
	readonly unavailableReason?: string;
}

export interface IRestoreMessageOptions {
	readonly sessionId: string;
	readonly threadId: string;
	readonly itemId: string;
	readonly boundary: 'before' | 'after';
	readonly historyOnly?: boolean;
	readonly title: string;
	readonly commandId: string;
}

/** Identifies a single delivery. Search suggestions are never part of the transcript. */
export interface WebSearchSource {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly turnId: string;
	readonly toolCallId: string;
}

export interface GroundedWebAnswer {
	readonly text: string;
	readonly sources: readonly { readonly title: string; readonly url: string; }[];
	readonly suggestionsHtml: string;
}

export interface ToolResultTextSource {
	readonly sessionId: string;
	readonly threadId: string;
	readonly turnId: string;
	readonly itemId: string;
	readonly itemOrdinal: number;
}

export interface ToolResultTextPage {
	readonly text: string;
	readonly nextOffset?: number;
}

/** Locates a stored media part without exposing a backend path or accepting a storage digest. */
export interface AgentAttachmentSource {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly itemId: string;
	readonly contentIndex?: number;
}

/** Validated external origins for one source-owned App document. */
export interface AgentMcpAppCsp {
	readonly connectDomains: readonly string[];
	readonly resourceDomains: readonly string[];
	readonly frameDomains: readonly string[];
	readonly baseUriDomains: readonly string[];
}

export interface AgentToolResource {
	readonly bytes: Uint8Array;
	readonly mimeType: string;
	readonly appCsp?: AgentMcpAppCsp;
	readonly encoding?: 'text' | 'binary';
	readonly resourceMetadata?: string | null;
}

/** Original public MCP Tool contract for a source-bound App catalog. */
export interface AgentMcpAppTool extends Readonly<Record<string, unknown>> {
	readonly name: string;
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface AgentThreadHistoryState {
	readonly sequence: number;
	readonly canUndo: boolean;
	readonly canRedo: boolean;
}

export interface AgentContextUsage {
	readonly estimatedTokens: number;
	readonly allocation?: { readonly contextWindow: number; readonly autoCompactAt: number; } | null;
	readonly model?: ModelRef | null;
	readonly latestRequest?: { readonly usedTokens: number; } | null;
	readonly categories: readonly { readonly category: 'systemPrompt' | 'systemTools' | 'memoryFiles' | 'skills' | 'conversation'; readonly tokens: number; }[];
}

export interface AgentVoiceSource { readonly sessionId: string; readonly threadId: string; }

export interface AgentVoiceSelection { readonly connectionId: string; readonly modelId?: string; readonly voice?: string; }

export type AgentVoiceInputMode = 'openMic' | 'pushToTalk';

export interface AgentVoiceModelChoice { readonly modelId: string; readonly defaultVoice: string; readonly voices: readonly string[]; }

export interface AgentVoiceConnectionChoice { readonly connectionId: string; readonly name: string; readonly defaultModel: string; readonly models: readonly AgentVoiceModelChoice[]; }

export interface AgentVoiceSessionState extends AgentVoiceSource {
	readonly resourceId: string;
	readonly mediaEpoch: number;
	readonly sequence: number;
	readonly state: 'connecting' | 'connected' | 'stopping' | 'ended' | 'failed';
	readonly inputMode: AgentVoiceInputMode;
	readonly muted: boolean;
	/** True only after the capture source and model input have acknowledged the policy. */
	readonly listening: boolean;
	readonly inputSequence: number;
	readonly usageMilliseconds: number;
	readonly error?: string;
}

export interface AgentVoiceTaskRequest extends AgentVoiceSource {
	readonly resourceId: string;
	readonly mediaEpoch: number;
	readonly delegationId: string;
	readonly commandId: string;
	readonly transcript: string;
}

/** Session selects the provider connection; capture includes every session on that connection. */
export interface SessionWireLogParams extends SessionReadParams {
	readonly captureId: string;
}
export interface SessionWireLogReadParams extends SessionWireLogParams {
	readonly after: number;
	readonly limit: number;
}
/** Evidence observed at the backend transport boundary, never reconstructed from model events. */
export interface AgentWireLogFrame {
	readonly sequence: number;
	readonly timestampMs: number;
	readonly direction: 'clientToServer' | 'serverToClient';
	readonly kind: 'request' | 'notification' | 'response';
	readonly requestId: string | null;
	readonly method: string | null;
	readonly requestSequence: number | null;
	readonly elapsedMs: number | null;
	readonly isError: boolean;
	readonly byteLength: number;
	readonly truncated: boolean;
	readonly raw: string;
}
export interface AgentWireLogPage {
	readonly captureId: string;
	readonly connectionId: string;
	readonly recording: boolean;
	readonly frames: readonly AgentWireLogFrame[];
	readonly cursor: number;
	readonly hasMore: boolean;
	readonly droppedFrames: number;
}

/** Input coordinates are UTF-16 offsets, matching text models across product hosts. */
export interface AgentHostInputCompletionRequest {
	readonly text: string;
	readonly offset: number;
	readonly sessionId?: string;
	readonly threadId?: string;
	readonly directories: readonly FileSearchDirectory[];
}

export interface AgentHostInputCompletionItem {
	readonly label: string;
	readonly insertText: string;
	readonly start: number;
	readonly end: number;
	readonly detail?: string;
	readonly preselect: boolean;
	readonly value: { readonly kind: 'command'; } | { readonly kind: 'skill'; readonly skill: SkillReference; }
	| { readonly kind: 'resource'; readonly resource: URI; readonly isDirectory: boolean; };
}
