import type { CancellationToken } from '../../../base/common/cancellation.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { IAgentDecisionsRequest, IAgentDecisionsResult } from './agentDecisions.js';
import type { IConfigurationService } from '../../configuration/common/configuration.js';
import type { IPlaywrightService } from '../../browserView/common/playwrightService.js';
import type { IBrowserViewOwner, IBrowserViewNetwork } from '../../browserView/common/browserView.js';
import { Event } from '../../../base/common/event.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type * as Agent from './agent.js';
import type { IProjectService } from '../../projects/common/projectService.js';
import type { ISecretStorageStatusService } from '../../secrets/common/secrets.js';
import type { IMessageHistoryService } from '../../messageHistory/common/messageHistory.js';
import type { IExtensionBackendApi } from '../../extensions/common/extensionBackendApi.js';
import type { IWorkflowBackend } from '../../workflows/common/workflowService.js';
import type { ISymphonyBackend } from '../../symphony/common/symphonyService.js';
import type { IInstructionService } from '../../instructions/common/instructionService.js';
import type { IFileSearchService } from '../../search/common/fileSearch.js';
import type { IAssetService } from '../../assets/common/assetService.js';
import type { IPdfService } from '../../pdf/common/pdfService.js';
import type { IIssueReporterService } from '../../issue/common/issue.js';
import type { IGitHubService } from '../../github/common/githubService.js';
import type { ILocalGitService } from '../../git/common/localGitService.js';
import type { IBackupService } from '../../backup/common/backup.js';
import type { IArtifactCatalog } from '../../artifactCatalog/common/artifactCatalog.js';
import type { INetworkDiagnosticsService } from '../../networkDiagnostics/common/networkDiagnosticsService.js';
import type { IChannelService } from '../../collab/common/channelService.js';
import type { ICallService } from '../../call/common/callService.js';
import type { IApprovalEnvironmentService } from '../../approvalEnvironment/common/approvalEnvironmentService.js';
import type { ILearningService } from '../../learning/common/learningService.js';
import type { IMemoriesService } from '../../memories/common/memoriesService.js';
import type { IMemoryDiagnosticsService } from '../../memory/common/memoryDiagnosticsService.js';
import type { IAppServerApi, IResourceApi, IServerEventApi, IAppServerSkillApi, IAppServerHookApi } from './appServerApi.js';
import type { IExtensionApi } from '../../extensions/common/extensionApi.js';
import type { IFileApi } from '../../files/common/fileApi.js';
import type { ISyntaxApi } from '../../syntax/common/syntaxApi.js';
import type { IContentSearchConfigurationService } from '../../search/common/search.js';
import type { IContentSearchApi } from '../../search/common/searchApi.js';
import type { IAgentModelsService } from '../../models/common/agentModels.js';
import type { ILanguageServerService } from '../../language/common/languageServerService.js';
import type { ITerminalProcessService } from '../../terminal/common/terminal.js';
import type { ICollabApi } from '../../collab/common/collabApi.js';
import type { IConnectorApi } from '../../connectors/common/connectorApi.js';
import type { IToolSearchApi } from '../../toolSearch/common/toolSearchApi.js';
import type { ILanguageApi } from '../../language/common/languageApi.js';
import type { IPluginManagementApi } from '../../extensionManagement/common/pluginManagementApi.js';
import type { IExtensionHostApi } from '../../extensions/common/extensionHostApi.js';
import type { IExtensionManagementApi } from '../../extensionManagement/common/extensionManagementApi.js';
import type { IWorkspaceTrustApi } from '../../workspace/common/workspaceTrust.js';
import type { IAgentCapabilitiesService } from '../../agentCapabilities/common/agentCapabilitiesService.js';
import type { IAgentToolCatalogApi } from './agentToolCatalogApi.js';
import type { IMcpServerStatusService } from '../../mcp/common/mcpServerStatusService.js';
import type { IMcpServerManagementService } from '../../mcp/common/mcpServerManagementService.js';
import type { IAgentExecutionSettingsService } from './agentExecutionSettingsService.js';
import type { ITraceSettingsService } from '../../trace/common/traceSettingsService.js';
import type { IAccountApi } from '../../accounts/common/accountApi.js';
import type { ITurnChangesApi } from './agentTurnChanges.js';
import type { IAutomationBackendService } from '../../automations/common/automation.js';
import type { ITeamApi } from '../../teams/common/teamApi.js';
import type { IWorkspaceConfigurationFileApi } from '../../workspace/common/workspaceIpc.js';
import type { ITestExecutionService } from '../../testing/common/testExecutionService.js';

/** Domain capabilities borrowed from one backend connection. The runtime owns their lifetime and recovery. */
export interface IAgentConnection {
	readonly _serviceBrand: undefined;
	/** Optional host capability for one-off classification outside a conversation. */
	askDecisions?(request: IAgentDecisionsRequest, token: CancellationToken): Promise<IAgentDecisionsResult>;
	readonly browserHost?: IAgentBrowserHostConnection;
	readonly tcp?: import('../../network/common/tcp.js').ITcpService;
	readonly workspaceConfigurationFiles?: IWorkspaceConfigurationFileApi;
	/** Connection-owned callback registrations and immutable context transfer leases. */
	readonly contextResourceHost?: IDisposable;
	/** Available when the host supplies profile-backed recovery storage. */
	readonly backup?: IBackupService;
	/** Profile-local catalogue support is supplied by the owning product host. */
	readonly artifactCatalog?: IArtifactCatalog;
	readonly assets: IAssetService;
	readonly pdf?: IPdfService;
	readonly projects: IProjectService;
	readonly testing: ITestExecutionService;
	readonly calls?: ICallService;
	readonly channels?: IChannelService;
	readonly agentVoice?: IAgentVoiceService;
	readonly automation?: IAutomationBackendService;
	readonly messageHistory?: IMessageHistoryService;
	readonly symphony?: ISymphonyBackend;
	readonly workflows?: IWorkflowBackend;
	readonly memoryDiagnostics?: IMemoryDiagnosticsService;
	readonly learning?: ILearningService;
	readonly memories?: IMemoriesService;
	readonly approvalEnvironment?: IApprovalEnvironmentService;
	readonly appServer: IAppServerApi;
	readonly accounts: IAccountApi;
	readonly completions: IAgentHostInputCompletionService;
	readonly session: IAgentSessionService;
	readonly teams: ITeamApi;
	readonly model: IAgentModelsService;
	readonly secretStorage: ISecretStorageStatusService;
	readonly thread: IAgentThreadService;
	readonly turn: IAgentTurnService;
	readonly turnChanges: ITurnChangesApi;
	readonly skills: IAppServerSkillApi;
	readonly instructions: IInstructionService;
	readonly languageServers: ILanguageServerService;
	readonly collab: ICollabApi;
	readonly resource: IResourceApi;
	readonly extensions: IExtensionApi;
	readonly extensionHost: IExtensionHostApi;
	readonly extensionBackend: IExtensionBackendApi;
	readonly fs: IFileApi;
	readonly syntax: ISyntaxApi;
	readonly language: ILanguageApi;
	readonly fileSearch: IFileSearchService;
	readonly contentSearch: IContentSearchApi;
	readonly contentSearchConfiguration: IContentSearchConfigurationService;
	readonly terminal: ITerminalProcessService;
	readonly events: IServerEventApi;
	readonly connectors: IConnectorApi;
	readonly plugins: IPluginManagementApi;
	readonly localGit: ILocalGitService;
	readonly extensionManagement: IExtensionManagementApi;
	readonly toolSearch: IToolSearchApi;
	readonly workspaceTrust: IWorkspaceTrustApi;
	readonly agentCapabilities: IAgentCapabilitiesService;
	readonly agentToolCatalog: IAgentToolCatalogApi;
	readonly mcpServerStatus: IMcpServerStatusService;
	readonly mcpServerManagement: IMcpServerManagementService;
	readonly traceSettings: ITraceSettingsService;
	readonly executionSettings: IAgentExecutionSettingsService;
	readonly networkDiagnostics: INetworkDiagnosticsService;
	readonly issueReporter: IIssueReporterService;
	readonly github: IGitHubService;
	readonly hooks: IAppServerHookApi;
}

export const IAgentConnection = createServiceIdentifier<IAgentConnection>('agentConnection');

export const CanvasesEnabledSettingId = 'chat.canvases.enabled';

/** Window-owned Canvas callbacks. App Server supplies task identity; extensions supply sources. */
export interface IAgentCanvasHost {
	listCanvases(sessionId: string, threadId: string, signal: AbortSignal): Promise<readonly IAgentCanvasDefinition[] | undefined>;
	openCanvasSource(request: IAgentCanvasOpenRequest, signal: AbortSignal): Promise<{ readonly url: string; readonly title?: string; readonly status?: string; }>;
	closeCanvasSource(threadId: string, targetId: string, signal: AbortSignal): Promise<void>;
	acceptCanvasOpen(request: { readonly sessionId: string; readonly threadId: string; readonly instanceId: string; }, state: { readonly id: string; readonly succeeded: boolean; }, source?: { readonly url: string; readonly title?: string; readonly status?: string; }): void;
}

export interface IAgentCanvasDefinition {
	readonly id: { readonly extensionId: string; readonly canvasId: string; };
	readonly displayName: string;
	readonly description: string;
	readonly requiresInput: boolean;
}

export interface IAgentCanvasOpenRequest {
	readonly sessionId: string;
	readonly threadId: string;
	readonly instanceId: string;
	readonly definition: { readonly extensionId: string; readonly canvasId: string; };
}

export interface IAgentSessionService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeSession: Event<Agent.AgentSessionChange>;
	readonly onDidDeleteSession: Event<Agent.SessionId>;
	/** Collects process logs from the runtime owning this Session, using connection-owned resources. */
	collectDebugLogs(params: Agent.SessionReadParams, signal?: AbortSignal): Promise<{
		readonly files: readonly {
			readonly name: string;
			readonly bytes: Uint8Array;
			readonly truncated: boolean;
		}[];
		readonly omittedFiles: number;
	}>;
	/** Optional runtime capability; cancellation belongs to the originating connection. */
	invokeRuntime?(providerId: string, request: Agent.SessionRuntimeRequest, signal: AbortSignal): Promise<Agent.SessionRuntimeResult>;
	canObserveRuntimeEngineAvailability?(): boolean;
	create(params: Agent.SessionCreateParams): Promise<Agent.SessionResult>;
	canChangeDirectory?(options?: { readonly replace: boolean; readonly multiple: boolean; }): boolean;
	canClearDirectory?(): boolean;
	/** Binds an unbound Session to a directory, or clears its current binding. */
	changeDirectory?(params: Agent.SessionMutationParams & { readonly root: string | null; readonly expectedRoot?: string; }): Promise<void>;
	addWorkspaceFolder?(sessionId: string, path: string, access?: 'workspace' | 'files'): Promise<void>;
	listWorkspaceFolders?(sessionId: string): Promise<readonly string[]>;
	saveEnvironmentProfile?(environmentId: string, variables: Readonly<Record<string, string>>): Promise<void>;
	readEnvironmentProfile?(environmentId: string): Promise<Readonly<Record<string, string>> | undefined>;
	listAgents(): Promise<Agent.AgentRoleListResult>;
	/** Includes packaged workflow roles for Settings, without changing selectable root definitions. */
	readRoleCatalog(): Promise<Agent.AgentRoleCatalog>;
	createUserRole?(role: { readonly name: string; readonly description: string; readonly prompt: string; }): Promise<void>;
	updateUserRole?(role: { readonly name: string; readonly expectedContentDigest: string; readonly description: string; readonly prompt: string; }): Promise<void>;
	deleteUserRole?(role: { readonly name: string; readonly expectedContentDigest: string; readonly coordinatorResponsibility: string; }): Promise<void>;
	read(params: Agent.SessionReadParams): Promise<Agent.SessionResult>;
	readCatalog(params: Agent.SessionReadParams): Promise<Agent.SessionCatalogReadResult>;
	/** Model groups per local calendar day, with an empty array for inactive days. */
	readDailyUsage(dayBoundariesUnixMs: readonly number[]): Promise<readonly Agent.DailyModelUsage[]>;
	/** Calls and historical reference costs for each retained session label. */
	readUsageBySession(dayBoundariesUnixMs: readonly number[]): Promise<Agent.SessionUsageReport>;
	/** Clear every date on the connection that returned the confirmed report. */
	clearProfileUsage(report: Agent.SessionUsageReport): Promise<number>;
	list(query?: Agent.SessionCatalogPage | { readonly includedSessionIds: readonly Agent.SessionId[]; }): Promise<Agent.SessionListResult>;
	/** Each consumer releases only its own interest in the connection's catalog. */
	subscribeCatalog(owner: object, page?: Agent.SessionCatalogPage): Promise<Agent.SessionListResult>;
	unsubscribeCatalog(owner: object): Promise<void>;
	subscribe(params: Agent.SessionReadParams & { readonly threadTurnLimit?: number; }): Promise<Agent.SessionSubscribeResult>;
	unsubscribe(params: Agent.SessionReadParams): Promise<void>;
	createThread(params: Agent.SessionOperationInput<'createThread'>): Promise<Agent.SessionThreadResult>;
	archiveThread(params: Agent.SessionOperationInput<'archiveThread'>): Promise<Agent.SessionResult>;
	archive(params: Agent.SessionOperationInput<'archive'>): Promise<Agent.SessionResult>;
	rename(params: Agent.SessionOperationInput<'rename'>): Promise<Agent.SessionResult>;
	allowHighMemory?(params: Agent.SessionOperationInput<'allowHighMemory'>): Promise<Agent.SessionResult>;
	delete(params: Agent.SessionOperationInput<'delete'>): Promise<void>;
	restore(params: Agent.SessionOperationInput<'restore'>): Promise<Agent.SessionResult>;
	stop(params: Agent.SessionOperationInput<'stop'>): Promise<Agent.SessionResult>;
}

export interface IAgentThreadService {
	readonly _serviceBrand: undefined;
	setRecapPresence?(params: Agent.SessionMutationParams & { readonly threadId: string; readonly surface: string; readonly focused: boolean | null; }): Promise<void>;
	generateActivityTitle?(params: { readonly sessionId: string; readonly threadId: string; readonly turnId: string; readonly toolItemIds: readonly string[]; readonly locale: string; }): Promise<{ active: string; completed: string; } | undefined>;
	generateRecap?(params: Agent.SessionMutationParams & { readonly threadId: string; }): Promise<string>;
	canCreateSideChat(sessionId: string, presentation?: 'inline'): boolean;
	createSideChat(params: Agent.SessionMutationParams & {
		readonly threadId: string; readonly sourceTurnId: string; readonly title: string; readonly selection?: string; readonly presentation?: 'inline';
	}): Promise<{ readonly sessionId: string; readonly threadId: string; }>;
	canMoveThreadToSession?(): boolean;
	moveThreadToSession?(params: Agent.SessionMutationParams & { readonly threadId: string; readonly destinationSessionId: string; }): Promise<void>;
	fork(params: Agent.SessionMutationParams & {
		readonly threadId: string;
		readonly title: string;
	} & ({ readonly target: 'thread'; } | {
		readonly target: 'projectBot'; readonly projectId: string; readonly memberId: string; readonly sourceSequence: number;
	} | {
		readonly target: 'session';
		readonly comparison?: { readonly sourceSequence: number; readonly agent: { readonly sourceId: string; readonly name: string; }; readonly branchName: string; };
	})): Promise<{ readonly sessionId: string; readonly threadId: string; }>;
	rewrite(params: Agent.SessionMutationParams & {
		readonly threadId: string;
		readonly beforeTurnId: string;
		readonly title: string;
		readonly input: readonly Agent.AgentInput[];
		readonly commandInterpretation?: Agent.CommandInterpretation | 'accepted';
	}, signal?: AbortSignal): Promise<{ readonly sessionId: string; readonly threadId: string; }>;
	rename(params: Agent.SessionMutationParams & { readonly threadId: string; readonly title: string; readonly source: 'manual' | 'automatic'; }): Promise<void>;
	/** Delivery grants are independent of historical committed events. */
	readonly onDidOfferInteraction: Event<Agent.AgentInteractionOffer>;
	readonly onDidChangeConnection: Event<void>;
	/** Domain notifications from this renderer's connection; disposing the listener releases it. */
	readonly onDidUpdateThread: Event<Agent.ThreadUpdateEnvelope>;
	readonly onDidUpdateThreadTranscript: Event<Agent.ThreadTranscriptUpdateEnvelope>;
	readonly onDidUpdateGoal: Event<Agent.ThreadGoalUpdate>;
	takeWebSearchAnswer(source: Agent.WebSearchSource, signal?: AbortSignal): Promise<Agent.GroundedWebAnswer | undefined>;
	readToolResultText(source: Agent.ToolResultTextSource, offset: number, signal?: AbortSignal): Promise<Agent.ToolResultTextPage>;
	readAttachment(source: Agent.AgentAttachmentSource, signal?: AbortSignal): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; }>;
	listAppTools(source: Agent.AgentAttachmentSource & { readonly contentIndex: number; }, signal?: AbortSignal): Promise<readonly Agent.AgentMcpAppTool[]>;
	invokeAppTool(source: Agent.AgentAttachmentSource & { readonly contentIndex: number; }, name: string, argumentsJson: string, signal?: AbortSignal): Promise<Extract<Agent.ThreadItem, { readonly type: 'toolResult'; }>>;
	readToolResource(source: Agent.AgentAttachmentSource & { readonly contentIndex: number; }, signal?: AbortSignal): Promise<Agent.AgentToolResource>;
	/** Reads through the original App provider; the URI grants no local filesystem access. */
	readAppResource(source: Agent.AgentAttachmentSource & { readonly contentIndex: number; }, uri: string, signal?: AbortSignal): Promise<Agent.AgentToolResource>;
	readHistoryState(params: { readonly sessionId: string; readonly threadId: string; }): Promise<Agent.AgentThreadHistoryState>;
	moveHistory(params: { readonly sessionId: string; readonly threadId: string; readonly expectedSequence: number; readonly direction: 'undo' | 'redo'; readonly commandId: string; }): Promise<void>;
	readContext(params: { readonly sessionId: string; readonly threadId: string; }): Promise<{ readonly context: Agent.AgentContextUsage; }>;
	checkpoints(params: {
		readonly sessionId: string;
		readonly threadId: string;
	}): Promise<readonly Agent.IMessageCheckpoint[]>;
	restoreMessage(params: Agent.IRestoreMessageOptions): Promise<{ readonly sessionId: string; readonly threadId: string; }>;
	readTrace(params: Agent.SessionTraceReadParams): Promise<Agent.SessionTraceReadResult>;
	readTraceDiagnostics(params: Agent.SessionTraceDiagnosticsReadParams): Promise<Agent.SessionTraceDiagnosticsReadResult>;
	readTracePayload(params: Agent.SessionTracePayloadReadParams): Promise<Agent.SessionTracePayloadReadResult>;
	readTraceGraph(params: Agent.SessionReadParams): Promise<Agent.SessionTraceGraphReadResult>;
	startWireLog(params: Agent.SessionWireLogParams): Promise<void>;
	stopWireLog(params: Agent.SessionWireLogParams): Promise<void>;
	readWireLog(params: Agent.SessionWireLogReadParams): Promise<Agent.AgentWireLogPage>;

	configureAdvisor(params: Agent.SessionOperationInput<'configureAdvisor'>): Promise<Agent.AdvisorConfigureResult>;
	read(params: { readonly sessionId: string; readonly threadId: string; readonly history?: Agent.ThreadSnapshotHistory; }): Promise<Agent.ThreadRead>;
	subscribe(params: {
		readonly sessionId: string;
		readonly threadId: string;
		readonly afterSequence: number;
		readonly history?: Agent.ThreadSnapshotHistory;
	}): Promise<Agent.ThreadSubscription>;
	unsubscribe(params: Agent.SessionReadParams & { readonly threadId: string; }): Promise<void>;
}

/** The connection-owned capture was released, for example by a backend reconnect. */
export class AgentWireLogCaptureUnavailableError extends Error {
	constructor() { super('Wire capture is unavailable'); this.name = 'AgentWireLogCaptureUnavailableError'; }
}

export class AgentThreadHistoryConflictError extends Error {
	constructor() { super('Thread files changed after their checkpoint'); }
}

/** The requested pagination anchor is unavailable in the current Thread history. */
export class AgentThreadHistoryAnchorError extends Error { }

/** The requested thread itself is absent, independent of any history cursor. */
export class AgentThreadNotFoundError extends Error { }

/** The displayed queue revision is stale or has already entered delivery. */
export class AgentQueueConflictError extends Error { }

export interface IAgentTurnService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeQueue: Event<{ readonly sessionId: string; readonly threadId?: string; } | void>;
	enqueue(params: Agent.QueueEnqueueParams, signal?: AbortSignal): Promise<Agent.QueuedMessage>;
	listQueued(params: Agent.QueueListParams): Promise<Agent.QueueListResult>;
	editQueued(params: Agent.QueueMessageTarget, action: Agent.QueueMessageEdit, commandInterpretation?: Agent.CommandInterpretation): Promise<Agent.QueuedMessage>;
	cancelQueued(params: Agent.QueueMessageTarget): Promise<Agent.QueuedMessage>;
	consultAdvisor(params: Agent.SessionOperationInput<'consultAdvisor'>): Promise<Agent.TurnStartResult>;
	start(params: Agent.SessionOperationInput<'startTurn'>, signal?: AbortSignal): Promise<Agent.TurnStartResult>;
	askInline(params: Agent.SessionOperationInput<'askInline'>, signal?: AbortSignal): Promise<{ readonly sessionId: string; readonly threadId: string; }>;
	startReview(params: Agent.SessionOperationInput<'startReview'>): Promise<Agent.TurnStartResult>;
	compact(params: Agent.SessionOperationInput<'compactContext'>): Promise<Agent.TurnStartResult>;
	steer(params: Agent.SessionOperationInput<'steerTurn'>, signal?: AbortSignal): Promise<Agent.TurnSteerResult>;
	interrupt(params: Agent.SessionOperationInput<'interruptTurn'>): Promise<Agent.TurnInterruptResult>;
	resolveInteraction(params: Agent.SessionOperationInput<'resolveInteraction'>): Promise<Agent.TurnInteractionResolveResult>;
}

export const IAgentSessionService = createServiceIdentifier<IAgentSessionService>('agentSessionService');

export const IAgentThreadService = createServiceIdentifier<IAgentThreadService>('agentThreadService');

export const IAgentTurnService = createServiceIdentifier<IAgentTurnService>('agentTurnService');

/** The connection owns voice media. Chat owns the UI and Core owns transcripts and tasks. */
export const IAgentVoiceService = createServiceIdentifier<IAgentVoiceService>('agentVoiceService');

export interface IAgentVoiceService {
	readonly _serviceBrand: undefined;
	readonly isAvailable: boolean;
	readonly state: Agent.AgentVoiceSessionState | undefined;
	readonly onDidChange: Event<void>;
	readonly onDidRequestTask: Event<Agent.AgentVoiceTaskRequest>;
	getOptions(): Promise<readonly Agent.AgentVoiceConnectionChoice[]>;
	/** Requests access on hosts that manage microphone permission before starting native media. */
	requestMicrophoneAccess?(): Promise<void>;
	start(source: Agent.AgentVoiceSource, selection: Agent.AgentVoiceSelection, signal?: AbortSignal): Promise<Agent.AgentVoiceSessionState>;
	stop(): Promise<void>;
	interrupt(): Promise<void>;
	/** Closes microphone capture and model input while retaining playback and the conversation. */
	setMuted(muted: boolean): Promise<void>;
	setInputMode(mode: Agent.AgentVoiceInputMode): Promise<void>;
	/** Each gesture has a unique ID. The transport renews its lease until the matching release. */
	pttDown(id: string): Promise<void>;
	/** A delayed release for an older gesture cannot end the current hold. */
	pttUp(id: string): Promise<void>;
	rejectTask(request: Agent.AgentVoiceTaskRequest): Promise<void>;
}

/** The renderer protocol owner binds a secondary connection without exposing its transport client. */
export interface IAgentBrowserHostConnection {
	register(playwright: IPlaywrightService, configuration: IConfigurationService, canvases: IAgentCanvasHost, scope: IAgentBrowserHostScope, resolveNetwork: (owner: IBrowserViewOwner) => IBrowserViewNetwork | undefined): IDisposable;
}

export interface IAgentBrowserHostScope {
	readonly providerId: string;
	toFrontendIdentity(backendId: string): string;
	toBackendIdentity(frontendId: string): string | undefined;
}

/** Host-owned discovery; the input editor owns presentation, edits and context admission. */
export interface IAgentHostInputCompletionService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeConnection: Event<void>;
	getAllTriggerCharacters?(): readonly string[];
	getTriggerCharacters(sessionId?: string, draftProviderId?: string): readonly string[];
	complete(request: Agent.AgentHostInputCompletionRequest, signal: AbortSignal, draftProviderId?: string): Promise<readonly Agent.AgentHostInputCompletionItem[]>;
}
export const IAgentHostInputCompletionService = createServiceIdentifier<IAgentHostInputCompletionService>('agentHostInputCompletionService');

async function unavailable(): Promise<never> {
	throw new Error('Voice chat is unavailable on this host');
}

export const NullAgentVoiceService: IAgentVoiceService = {
	_serviceBrand: undefined,
	isAvailable: false,
	state: undefined,
	onDidChange: Event.None,
	onDidRequestTask: Event.None,
	getOptions: async () => [],
	start: unavailable,
	stop: async () => { },
	interrupt: async () => { },
	setMuted: async () => { },
	setInputMode: async () => { },
	pttDown: async () => { },
	pttUp: async () => { },
	rejectTask: async () => { },
};
