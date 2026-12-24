import { URI } from '../../base/common/uri.js';
import { ICommandService } from '../../platform/commands/common/commands.js';
import { SessionsRunCodeReviewCommandId } from '../common/configuration.js';
import { SessionModelSelection } from '../../workbench/contrib/sessions/browser/chat/sessionModelSelection.js';
import { findLastIdx } from '../../base/common/arraysFind.js';
import { equals } from '../../base/common/arrays.js';
import { ChatHistoryAnchorError, ChatRequestQueueKind, ChatThreadNotFoundError, isTaskSlashCommand } from '../../workbench/services/chat/common/chatService.js';
import { isCodeWorkflowSlashCommand } from '../../workbench/contrib/chat/common/slashCommands.js';
import { updateAdvisorConfig } from '../../workbench/services/chat/common/advisor.js';
import { raceCancellationError, RunOnceScheduler } from '../../base/common/async.js';
import { commitChatSession } from '../../workbench/contrib/chat/browser/chatSessions/chatSessionCommit.js';
import type { ChatContextUsage } from '../../workbench/services/chat/common/chatService.js';
import { SessionResourceProtection } from './sessionResourceProtection.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { IAgentSessionService } from '../../platform/agentHost/common/agentService.js';
import { IAgentExecutionSettingsService } from '../../platform/agentHost/common/agentExecutionSettingsService.js';
import { CancellationToken } from '../../base/common/cancellation.js';
import { IPromptsService } from '../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { toSkillSelectors } from '../../workbench/contrib/chat/common/skillSelectors.js';
import { ILanguageModelsService } from '../../workbench/contrib/chat/common/languageModels.js';
import { Emitter, Event } from '../../base/common/event.js';
import { canceled, isCancellationError } from '../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import type { AgentInteractionDecision, ChatAgent, ChatSubmissionOptions, IChatService, ModelCatalogEntry, SkillSelectorDefinition, SlashCommandDefinition, TaskSlashCommandName, Thread, ThreadGoal, ThreadTranscriptEntry, ThreadTranscriptUpdateEnvelope, ThreadUpdateEnvelope, Turn, TurnInteraction } from '../../workbench/services/chat/common/chatService.js';
import type { TurnChangeDetails, ThreadChangesSummary, TurnChangeSetSummary } from '../../platform/agentHost/common/agentTurnChanges.js';
import { localize } from '../../nls.js';
import type { SkillReference } from '../../platform/agentHost/common/appServerApi.js';
import type { ResolvedChatContext } from '../../workbench/services/chat/common/chatContextService.js';
import type { SessionHistoryBindingDiagnostic } from '../services/sessions/browser/sessionOpenTelemetryService.js';
import {
	chatExecutionWorkspace, findAgentNode, getChatSessionArtifacts, type ChatCreationKind,
	type IActiveSessionThread, type ISession, type IUntitledChatSession, type ModelRef, type SessionId, type ThreadId,
} from '../../workbench/services/sessions/common/session.js';
import { type ISessionsManagementService, hasSelectedCodeWorkspace } from '../../workbench/contrib/sessions/common/sessionsManagement.js';
import { chatQueuedMessageListItems, chatStreamingResponseUpdate, chatTranscriptListItems, inlineFollowUpItemId, type ChatStreamingResponseUpdate, type IChatListItem } from '../../workbench/contrib/chat/common/model/chatViewModel.js';
import { isInlineFollowUp } from '../../workbench/services/sessions/common/session.js';
import { ChatActivityTitles } from './chatActivityTitles.js';
import type { IChatToolGroup } from '../../workbench/contrib/chat/common/model/chatViewModel.js';
import { withSessionSubagentActivities } from './sessionSubagentActivity.js';
import { ChatHistoryRedoModel } from '../../workbench/contrib/chat/common/model/chatHistoryRedoModel.js';
import type { ChatInputState } from '../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import { modelRefIdentity, type ModelReasoningEffort } from '../../workbench/services/chat/common/modelCatalog.js';
import type { ApprovalMode } from '../../workbench/services/chat/common/chatService.js';
import { isModelReasoningEffort, type AgentModelDefaults, type ModelExecutionAvailability, type ModelSelectionAvailability } from '../../platform/models/common/agentModels.js';
import { observableValue } from '../../base/common/observable.js';
import type { IChatSessionHistoryStatus } from '../../platform/chat/common/chatSessionHistory.js';
import { configuredChatToolScope } from '../../workbench/services/chat/common/chatToolScope.js';
import { ChatAIDisabledSettingId } from '../../platform/chat/common/chatSettings.js';
import type { IBackgroundShellSource } from '../../platform/terminal/common/terminal.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import type { ThreadHistoryBoundary, ThreadRead, ThreadSnapshotHistory } from '../../workbench/services/chat/common/chatService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../platform/storage/common/storage.js';
import { codeConversationDefaultsSetting, codeConversationWorkspaceKey, lastCodeConversationModelKey, readLastCodeConversationModel, resolveCodeConversationModel, type CodeConversationDefaults, type CodeConversationModel } from '../common/codeConversationDefaults.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { agentHostTurnDirectory } from '../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { IContextKeyService } from '../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../common/contextkeys.js';
import { readChatRequestVersions } from './chatRequestVersions.js';
import { isNative } from '../../base/common/platform.js';
import { artifactSourceInstructions, boundArtifactContextName, getArtifactRequestContext, getChatCreationContext, isChatArtifactInstruction } from '../common/chatCreation.js';
import { getActiveArtifactBinding, EXTERNAL_DOCUMENT_SCHEME, recordCodeArtifactThread } from '../common/artifactSessionBinding.js';
import { ILanguageModelToolsService, type ILanguageModelToolCatalog } from '../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { artifactToolScope } from '../services/appTools/common/artifactTools.js';
import { readPendingCreationKind, readPendingTaskCommand, writePendingCreationKind, writePendingTaskCommand } from '../../workbench/contrib/sessions/common/newChatDraftState.js';
import { SessionArtifactType } from '../../platform/agentHost/common/sessionArtifacts.js';
import { IsSessionsWindowContext } from '../../workbench/common/contextkeys.js';
import type { AgentBot } from '../../workbench/contrib/sessions/common/agentBot.js';
import { agentDelegationContext, resolveAgentBotMention } from '../services/bot/browser/agentBotRequest.js';
import { createUuid } from '../../base/common/uuid.js';
import { CHAT_HISTORY_PAGE_TURNS } from './chatPresentation.js';

export type ChatWidgetState =
	| 'loading'
	| 'ready'
	| 'submitting'
	| 'error';

/** The local or durable identity currently displayed by a Chat pane. */
export type ChatWidgetSelection =
	| {
		readonly kind: 'session';
		readonly active: IActiveSessionThread;
	}
	| { readonly kind: 'untitled'; readonly session: IUntitledChatSession; };

export interface IChatWidgetRequest {
	readonly text: string;
	readonly skills?: readonly SkillReference[];
	readonly contexts?: readonly ResolvedChatContext[];
	readonly signal?: AbortSignal;
	readonly commandId?: string;
}

/** A host may bind a draft to a role before sending its first message. */
export interface IChatWidgetRequestHandler {
	submitFirstRequest(request: IChatWidgetRequest): Promise<{ readonly active: IActiveSessionThread; }>;
}

interface IChatWidgetModelOptions {
	readonly selection: ChatWidgetSelection;
	readonly recoverMissingThread?: (sessionId: SessionId, threadId: ThreadId) => boolean;
	readonly requestHandler?: IChatWidgetRequestHandler;
	readonly discoverAgentChoices?: boolean;
}

/**
 * State for one Chat tab, before or after it acquires a durable Thread.
 *
 * Canonical committed state is refreshed from `session/thread/read`. Transcript
 * entries arrive already assembled by App Server and are applied by stable ID.
 */
export class ChatWidgetModel extends Disposable {
	protected readonly chatService: IChatService;
	private readonly sessionService: ISessionsManagementService;
	private readonly resourceProtection?: SessionResourceProtection;
	private readonly recoverThread: IChatWidgetModelOptions['recoverMissingThread'];
	private readonly _onDidChange = this._register(new Emitter<ChatStreamingResponseUpdate | void>());
	private readonly historyBindingFinished = this._register(new Emitter<SessionHistoryBindingDiagnostic>());
	readonly onDidFinishHistoryBinding = this.historyBindingFinished.event;
	private readonly _onDidChangeComposer = this._register(new Emitter<void>());
	private _composerGeneration = 0;
	private materializingComposer: { readonly untitledSessionId: string; readonly generation: number; readonly threadId: ThreadId; } | undefined;
	private firstRequest: { readonly generation: number; readonly cancellation: AbortController; } | undefined;
	private voiceDraft: { readonly id: string; readonly generation: number; } | undefined;
	protected transcriptEntries: ThreadTranscriptEntry[] = [];
	private transcriptRevision = 0;
	private historyBoundary: ThreadHistoryBoundary | undefined;
	private olderHistoryRequest: Promise<void> | undefined;
	private olderHistoryError: string | undefined;
	private selection: ChatWidgetSelection;
	private readonly requests: IChatWidgetRequestHandler | undefined;
	private get requestHandler(): IChatWidgetRequestHandler | undefined {
		return this.selection.kind === 'untitled' ? this.requests : undefined;
	}
	private readonly artifactCatalog = this._register(new MutableDisposable<ILanguageModelToolCatalog>());
	private artifactCatalogSession?: string;
	private readonly toolsService?: ILanguageModelToolsService;
	private readonly artifactListener = this._register(new MutableDisposable());
	private _thread: Thread | undefined;
	private localCheckout: { readonly source: string; readonly root: string; } | undefined;
	private comparableVersionTurns = new Set<string>();
	private requestVersionRevision = 0;
	private readonly refreshRequestVersions = this._register(new RunOnceScheduler(() => void this.loadRequestVersions(), 100));
	private contextUsage: ChatContextUsage | undefined;
	private contextUsageRequest = 0;
	// Capacity is an auxiliary estimate. Coalesce durable-state bursts so rebuilding
	// context for the indicator does not compete with the actual model request.
	private readonly refreshContextUsage = this._register(new RunOnceScheduler(() => { void this.loadContextUsage(this.generation); }, 100));
	private _state: ChatWidgetState = 'loading';
	// A late local completion cannot release a newer operation's busy state.
	private stateRequest = 0;
	private _error: string | undefined;
	private readonly _historyStatus = observableValue<IChatSessionHistoryStatus | undefined>(this, undefined);
	private generation = 0;
	private readPending: number | undefined;
	private readRequest = 0;
	private threadRead: { readonly generation: number; promise: Promise<void>; invalidated: boolean; replaceHistory: boolean; } | undefined;
	private durableSequence = 0;
	private snapshotRequest = 0;
	private initializePromise: Promise<void> | undefined;
	private initialCatalogSetup: Promise<void> | undefined;
	private subscriptionThreadId: ThreadId | undefined;
	private subscriptionPromise: Promise<void> | undefined;
	private modelCatalog: readonly ModelCatalogEntry[] = [];
	private _models: readonly ModelCatalogEntry[] = [];
	private modelsError: string | undefined;
	private modelsGeneration = 0;
	private modelAvailability: { readonly model: ModelRef; readonly status: ModelExecutionAvailability; } | undefined;
	private modelAvailabilityRequest: ModelRef | undefined;
	private modelAvailabilityGeneration = 0;
	private defaults: AgentModelDefaults | undefined;
	private queue: Awaited<ReturnType<IChatService['readQueue']>> = [];
	private readonly historyRedo: ChatHistoryRedoModel;
	private queueGeneration = 0;
	private readonly threadModelSelection = new SessionModelSelection();
	private readonly defaultApprovalMode = observableValue<ApprovalMode | undefined>(this, undefined);
	private approvalGeneration = 0;
	private readonly selectedApprovalModes = observableValue<ReadonlyMap<string, ApprovalMode>>(this, new Map());
	// A New Chat's key is replaced with its Thread ID when the first message materializes it.
	private readonly selectedReasoningEfforts = new Map<string, { effort: ModelReasoningEffort | undefined; }>();
	private readonly recapViews = new Map<string, { sessionId: SessionId; threadId: ThreadId; focused: boolean; }>();
	private inlineFollowUpCatalog: readonly string[] = [];
	readonly supportsInlineFollowUps = true;
	private _slashCommands: readonly SlashCommandDefinition[] = [];
	private slashCatalogRequest = 0;
	private _skillSelectors: readonly SkillSelectorDefinition[] = [];
	private agentChoices: readonly ChatAgent[] | undefined;
	private agentChoicesRequest = 0;
	private skillCatalogGeneration = 0;
	private readonly skillSelectorsLoading = observableValue(this, false);
	private _changeSets: readonly TurnChangeSetSummary[] = [];
	private readonly changeDetails = new Map<string, TurnChangeDetails>();
	private readonly pendingChangeDetails = new Map<string, { readonly revision: number; readonly result: Promise<void>; }>();
	private changesGeneration = 0;
	private threadChanges: ThreadChangesSummary | undefined;
	private threadChangesError: string | undefined;
	private summaryRequest = 0;
	private summaryRead: { readonly generation: number; sequence: number; promise: Promise<void>; invalidated: boolean; } | undefined;

	readonly onDidChangePresentation = this._onDidChange.event;
	readonly onDidChange = Event.map(this.onDidChangePresentation, () => undefined);
	/** Navigation retires input synchronously, including A-B-A. First materialization keeps its composer. */
	readonly onDidChangeComposer: Event<void> = this._onDidChangeComposer.event;

	get composerGeneration(): number { return this._composerGeneration; }

	protected get useCodeModelDefaults(): boolean { return !this.requestHandler; }
	protected get initializeInConstructor(): boolean { return true; }
	/** Chat can still use captured files as artifacts without presenting a changes review. */
	protected get supportsConversationChangeReview(): boolean { return true; }
	protected get supportsChatCreation(): boolean { return false; }
	get commandInterpretation(): 'literal' | undefined { return this.requestHandler ? 'literal' : undefined; }
	protected get useSkillSelectors(): boolean { return this.commandInterpretation !== 'literal'; }
	protected get catalogsFollowSelection(): boolean { return true; }
	protected get snapshotHistory(): ThreadSnapshotHistory | undefined {
		return { type: 'latest', turnLimit: CHAT_HISTORY_PAGE_TURNS, previewToolResults: true };
	}
	protected get submissionApprovalMode(): ApprovalMode | undefined {
		return this.selectedApprovalModes.get().get(this.composerIdentity) ?? this._thread?.turns.at(-1)?.approvalMode;
	}

	/** Only the selected initiating draft can replace an incidental early catalog pane. */
	get materializingUntitledSessionId(): string | undefined {
		const composer = this.materializingComposer;
		return composer?.generation === this.composerGeneration && composer.threadId === this.threadId ? composer.untitledSessionId : undefined;
	}

	constructor(chatService: IChatService, { selection, requestHandler, discoverAgentChoices, recoverMissingThread }: IChatWidgetModelOptions, sessionService: ISessionsManagementService, @IPromptsService private readonly skills: IPromptsService, @ILanguageModelsService private readonly languageModels: ILanguageModelsService, @IAgentExecutionSettingsService private readonly execution: IAgentExecutionSettingsService, @IConfigurationService private readonly configuration: IConfigurationService, @IStorageService private readonly storage: IStorageService, @ICommandService private readonly reviewCommands: ICommandService, @IContextKeyService private readonly contextKeys?: IContextKeyService, @IInstantiationService services?: IInstantiationService) {
		super();
		this.chatService = chatService;
		this.toolsService = services?.getOptional(ILanguageModelToolsService);
		const agentSessions = services?.getOptional(IAgentSessionService);
		if (agentSessions?.allowHighMemory) {
			this.resourceProtection = this._register(new SessionResourceProtection(agentSessions, () => this.sessionId, () => this._onDidChange.fire()));
		}
		this.historyRedo = this._register(new ChatHistoryRedoModel(chatService, () => this._onDidChange.fire()));
		this.sessionService = sessionService;
		this.recoverThread = recoverMissingThread;
		this.selection = selection;
		this.requests = requestHandler;
		this.agentChoices = discoverAgentChoices ? [] : undefined;
		this.observeSessionArtifacts();
		if (contextKeys) {
			const keys = new Set([AgentWindowModeContext.key]);
			this._register(contextKeys.onDidChangeContext(event => {
				// Only a Code draft without a workspace changes its input policy on mode switches.
				if (event.affectsSome(keys) && this.missingCodeWorkspace) {
					this._onDidChange.fire();
				}
			}));
		}
		this._register(sessionService.onDidChange(() => {
			if (this.isCodeConversation) this.refreshRequestVersions.schedule();
			const catalog = this.readInlineFollowUps().map(chat => JSON.stringify([chat.threadId, chat.title, chat.status]));
			if (catalog.length !== this.inlineFollowUpCatalog.length || catalog.some((entry, index) => entry !== this.inlineFollowUpCatalog[index])) {
				this.inlineFollowUpCatalog = catalog;
				this._onDidChange.fire();
			}
		}));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId)) this._onDidChange.fire();
		}));
		this._register(chatService.onDidUpdateThread((update) => this.acceptUpdate(update)));
		this._register(chatService.onDidUpdateThreadTranscript((update) => this.acceptTranscriptUpdate(update)));
		this._register(chatService.onDidUpdateGoal((update) => {
			if (update.threadId !== this.threadId || !this._thread) return;
			this._thread = { ...this._thread, goal: update.goal ?? null };
			this._onDidChange.fire();
		}));
		this._register(chatService.onDidChangeInteractionOffer(change => {
			if (change.sessionId === this.sessionId && change.threadId === this.threadId) this._onDidChange.fire();
		}));
		this._register(chatService.onDidBecomeReady(event => {
			const draftProviderId = this.selection.kind === 'untitled' ? this.selection.session.providerId : undefined;
			if (event && !event.affectsSession(this.activeSession?.session.sessionId, draftProviderId)) return;
			for (const [surface, view] of this.recapViews) {
				void this.reportRecapPresence(view.sessionId, view.threadId, surface, view.focused).catch(() => { });
			}
			void this.reconnect();
		}));
		this._register(execution.onDidChange(() => void this.loadDefaultApprovalMode()));
		this._register(this.languageModels.onDidChangeModels(() => {
			this.refreshModelAvailability(true);
			void this.loadModels();
		}));
		this._register(chatService.onDidChangeQueue(change => {
			const active = this.activeSession;
			if (active && (!change || change.affectsQueue(active.session.sessionId, active.threadId))) void this.loadQueue();
		}));
		this._register(this.skills.onDidChangeSkills(() => void this.loadSkillSelectors()));
		this._register(chatService.onDidUpdateTurnChanges((update) => {
			if (update.sessionId === this.sessionId && this.isCodeConversation) this.refreshRequestVersions.schedule();
			if (update.sessionId !== this.sessionId || update.threadId !== this.threadId) return;
			this.acceptChangeSets(update.changeSets);
			void this.refreshChanges();
		}));
		this._register(toDisposable(() => {
			this.generation++;
			this._composerGeneration++;
			const active = this.activeSession;
			if (active) void this.chatService.unsubscribeThread(active.session.sessionId, active.threadId, this);
			this._thread = undefined;
			this.transcriptEntries = [];
			this.transcriptRevision = 0;
			this.historyBoundary = undefined;
		}));
		if (this.initializeInConstructor) void this.initialize();
	}

	get state(): ChatWidgetState {
		return this._state;
	}

	get inputState(): ChatInputState {
		const pendingInteraction = activeTurn(this._thread)?.pendingInteraction;
		const active = this.activeSession;
		const forkSource = this.selection.kind === 'untitled' ? this.selection.session.forkSource : undefined;
		const agentSession = forkSource ? this.sessionService.sessions.find(session => session.sessionId === forkSource.sessionId) : active?.session;
		const agentThreadId = forkSource?.threadId ?? active?.threadId;
		const agentTree = agentSession?.agentTree;
		const modelUnavailableMessage = this.requestHandler ? undefined : this.modelUnavailableMessage;
		return {
			draftIdentity: { id: this.composerIdentity, generation: this.composerGeneration },
			draftReferenceProviderId: this.selection.kind === 'untitled' ? this.selection.session.providerId : undefined,
			queuedMessages: this.queue.filter(message => message.status !== 'rejected').length,
			phase: this._state,
			inputBlocked: this._thread?.status === 'archived' || modelUnavailableMessage !== undefined || this.requiresWorkspaceSelection || this.historyStatus !== undefined || this.configuration.getValue<boolean>(ChatAIDisabledSettingId),
			status: modelUnavailableMessage,
			aiDisabled: this.configuration.getValue<boolean>(ChatAIDisabledSettingId),
			error: this.historyStatus ? undefined : this.error,
			canInterrupt: this.canInterrupt,
			changes: this.threadChanges?.statistics,
			changesRevision: this.threadChanges?.revision,
			changesRepositories: this.threadChanges?.repositories,
			changesScope: this.supportsConversationChangeReview && this.selection.kind === 'session' ? 'conversation' : undefined,
			changesError: this.threadChangesError,
			contextUsage: this.contextUsage,
			approvalMode: this.selectedApprovalModes.get().get(this.composerIdentity) ?? this._thread?.turns.at(-1)?.approvalMode ?? this.defaultApprovalMode.get() ?? 'manual',
			models: this._models,
			canSelectModel: this.requestHandler ? false : undefined,
			modelsError: this.modelsError,
			slashCommands: this._slashCommands,
			skillSelectors: this._skillSelectors,
			skillSelectorsLoading: this.skillSelectorsLoading.get(),
			selectedModel: this.selectedModel,
			selectedModelEntry: this.selectedModelEntry,
			selectedReasoningEffort: this.selectedReasoningEffort,
			isAutomaticModel: this.isAutomaticModel,
			agentChoices: this.agentChoices,
			selectedAgent: this.selection.kind === 'untitled' && !forkSource ? this.selection.session.agent : undefined,
			selectedTaskCommand: this.selection.kind === 'untitled' ? this.selection.session.taskCommand
				: active && !this._thread?.turns.length ? readPendingTaskCommand(this.storage, active) : undefined,
			agentName: agentTree && agentThreadId ? findAgentNode(agentTree, agentThreadId)?.role?.name : undefined,
			canSelectAgent: this.selection.kind === 'untitled' && !forkSource,
			interaction: this.interaction,
			pendingUserInputRequestId: pendingInteraction?.kind === 'userInput' ? pendingInteraction.requestId : undefined,
		};
	}

	private get requiresWorkspaceSelection(): boolean {
		return this.contextKeys?.getValue(AgentWindowModeContext.key) === 'code' && this.missingCodeWorkspace;
	}

	private get missingCodeWorkspace(): boolean {
		if (this.selection.kind === 'session' || this.requestHandler || !this.isCodeConversation) return false;
		const { forkSource } = this.selection.session;
		if (forkSource) {
			const session = this.sessionService.sessions.find(candidate => candidate.sessionId === forkSource.sessionId);
			return !session || !chatExecutionWorkspace(session, session.chats.find(chat => chat.threadId === forkSource.threadId));
		}
		const { providerId, workspace } = this.selection.session;
		if (this.sessionService.hasDefaultSessionFolder && providerId === LOCAL_AGENT_HOST_PROVIDER_ID && workspace.type === 'current') return false;
		return !hasSelectedCodeWorkspace(this.selection.session);
	}

	get error(): string | undefined {
		return this.historyStatus?.message ?? this._error;
	}

	get historyStatus(): IChatSessionHistoryStatus | undefined {
		return this._historyStatus.get();
	}

	get olderHistory(): { readonly loading: boolean; readonly error?: string; } | undefined {
		return this.historyBoundary?.hasOlderTurns && this.historyBoundary.oldestTurnId
			? { loading: !!this.olderHistoryRequest, error: this.olderHistoryError }
			: undefined;
	}

	/** Older pages never replace the live cursor, execution state or interaction offer. */
	loadOlderHistory(): Promise<void> {
		if (this.isDisposed) return Promise.resolve();
		if (this.olderHistoryRequest) return this.olderHistoryRequest;
		const active = this.activeSession;
		const boundary = this.historyBoundary;
		if (!active || !boundary?.hasOlderTurns || !boundary.oldestTurnId) return Promise.resolve();
		const cursor = boundary.oldestTurnId;
		const generation = this.generation;
		const readPage = (turnId: string) => this.chatService.readThread(active.session.sessionId, active.threadId, { type: 'before', turnId, turnLimit: CHAT_HISTORY_PAGE_TURNS, previewToolResults: true });
		this.olderHistoryError = undefined;
		const pending = Promise.resolve().then(async () => {
			let pageBoundary = boundary;
			try {
				let page: ThreadRead;
				try {
					page = await readPage(cursor);
				} catch (error) {
					if (!(error instanceof ChatHistoryAnchorError) || this.isDisposed || generation !== this.generation) throw error;
					await this.refreshThread({ replaceHistory: true });
					if (this.isDisposed || generation !== this.generation) return;
					const refreshed = this.historyBoundary;
					if (!refreshed?.hasOlderTurns || !refreshed.oldestTurnId) return;
					pageBoundary = refreshed;
					if (refreshed.oldestTurnId === cursor) throw error;
					page = await readPage(refreshed.oldestTurnId);
				}
				if (this.isDisposed || generation !== this.generation || this.historyBoundary !== pageBoundary) return;
				if (!this._thread || page.thread.threadId !== active.threadId || page.thread.sequence < this.durableSequence) {
					this.scheduleRefresh();
					throw new Error(localize('chat.history.changed', 'Chat history changed. Try loading again.'));
				}
				const existing = new Set(this._thread.turns.map(turn => turn.turnId));
				this._thread = { ...this._thread, turns: [...page.thread.turns.filter(turn => !existing.has(turn.turnId)), ...this._thread.turns] };
				this.transcriptEntries = mergeTranscriptEntries(page.transcript.entries.map(cloneTranscriptEntry), this.transcriptEntries);
				this.historyBoundary = page.history;
				if (page.thread.sequence > this._thread.sequence) this.scheduleRefresh();
			} catch (error) {
				if (!this.isDisposed && generation === this.generation && this.historyBoundary === pageBoundary) {
					this.olderHistoryError = localize('chat.history.olderFailed', 'Could not load earlier messages: {0}', String(error));
				}
			} finally {
				if (!this.isDisposed && this.olderHistoryRequest === pending) {
					this.olderHistoryRequest = undefined;
					this._onDidChange.fire();
				}
			}
		});
		this.olderHistoryRequest = pending;
		this._onDidChange.fire();
		return pending;
	}

	get thread(): Thread | undefined {
		return this._thread;
	}

	get goal(): ThreadGoal | undefined {
		return this._thread?.goal ?? undefined;
	}

	get selectedSession(): ChatWidgetSelection {
		return this.selection;
	}

	get sessionId(): SessionId | undefined {
		return this.activeSession?.session.sessionId;
	}

	get toolScope() {
		const active = this.activeSession;
		return configuredChatToolScope(this.configuration, active ? this.captureToolScope(active).toolScope : undefined);
	}

	get canRestoreArchivedSession(): boolean {
		return this.activeSession?.session.status === 'archived';
	}

	get memoryNamespace(): 'chat' | 'code' {
		return this.session?.memoryNamespace ?? (this.supportsChatCreation ? 'chat' : 'code');
	}

	get session(): ISession | undefined {
		return this.selection.kind === 'session' ? this.selection.active.session : undefined;
	}

	get isNestedDraft(): boolean {
		return this.selection.kind === 'untitled' && this.selection.session.forkSource !== undefined;
	}

	get untitledSessionId(): string | undefined {
		return this.selection.kind === 'untitled' ? this.selection.session.untitledSessionId : undefined;
	}

	get creationKind(): ChatCreationKind | undefined {
		if (!this.supportsChatCreation) return undefined;
		if (this.selection.kind === 'untitled') return this.selection.session.creationKind;
		const pending = readPendingCreationKind(this.storage, this.selection.active);
		if (!pending) return undefined;
		const { session, threadId } = this.selection.active;
		return getActiveArtifactBinding(this.storage, session.sessionId, threadId) ? undefined : pending;
	}

	setCreationKind(kind: ChatCreationKind | undefined): boolean {
		if (!this.supportsChatCreation) return false;
		if (this.selection.kind === 'session') {
			if (!this.creationKind) return false;
			writePendingCreationKind(this.storage, this.selection.active, kind);
			this._onDidChange.fire();
			return true;
		}
		if (this.isNestedDraft) return false;
		if (!this.sessionService.setUntitledSessionCreationKind(this.selection.session.untitledSessionId, kind)) return false;
		this.refreshUntitledSelection();
		return this.creationKind === kind;
	}

	get welcomeDraftId(): string | undefined {
		return this.untitledSessionId ?? (this.voiceDraft?.generation === this.composerGeneration && !this.items.length ? this.voiceDraft.id : undefined);
	}

	get threadId(): ThreadId | undefined {
		return this.activeSession?.threadId;
	}

	get boundArtifactKind(): ChatCreationKind | undefined {
		const active = this.activeSession;
		if (!active) return undefined;
		const binding = getActiveArtifactBinding(this.storage, active.session.sessionId, active.threadId);
		return binding?.resource.scheme === EXTERNAL_DOCUMENT_SCHEME ? undefined : binding?.kind;
	}

	get models(): readonly ModelCatalogEntry[] {
		return this._models;
	}

	get slashCommands(): readonly SlashCommandDefinition[] {
		return this._slashCommands;
	}

	get skillSelectors(): readonly SkillSelectorDefinition[] {
		return this._skillSelectors;
	}

	get selectedModel(): ModelRef | undefined {
		return this.selection.kind === 'untitled'
			? this.readDraftModel(this.selection.session).model ?? undefined
			: this.threadModelSelection.resolveModel(this.selection.active, this._thread);
	}

	get isAutomaticModel(): boolean {
		return this.selection.kind === 'untitled'
			? !this.selectedModel
			: this.threadModelSelection.isAutomatic(this.selection.active.threadId, this._thread);
	}

	private get selectedModelEntry(): ModelCatalogEntry | undefined {
		const selected = this.selectedModel;
		// Picker visibility applies to new choices. An active model still needs its metadata.
		return selected && this.modelCatalog.find(entry => sameModel(entry.model, selected));
	}

	private get modelUnavailableMessage(): string | undefined {
		const availability = this.modelAvailability;
		const model = this.selectedModel;
		if (!model || this.isAutomaticModel) return undefined;
		const entry = this.selectedModelEntry;
		const name = entry?.displayName ?? model.model;
		const checked = availability && sameModel(availability.model, model) ? availability.status : undefined;
		// A saved choice can outlive its picker entry. Respect a confirmed alternate route.
		const status = (!checked || checked === 'unknown') && entry && missingDiscoveredContext(entry) ? 'contextUnavailable' : checked;
		switch (status) {
			case 'retired':
				return localize({ bundle: 'ash.sessions', key: 'sessions.code.modelRetired' }, '{0} has been retired. Choose another model to send.', name);
			case 'modelUnavailable':
				return localize({ bundle: 'ash.sessions', key: 'sessions.code.modelUnavailable' }, '{0} is unavailable. Choose another model to send.', name);
			case 'connectionUnavailable':
				return localize({ bundle: 'ash.sessions', key: 'sessions.code.modelConnectionUnavailable' }, 'The connection for {0} is unavailable. Reconnect or choose another model to send.', name);
			case 'contextUnavailable':
				return localize({ bundle: 'ash.sessions', key: 'sessions.code.modelContextUnavailable' }, '{0} has no usable context window. Check model settings or choose another model.', name);
			case undefined:
			case 'unknown':
			case 'ready':
				return undefined;
		}
	}

	get selectedReasoningEffort(): ModelReasoningEffort | undefined {
		if (this.isAutomaticModel) return undefined;
		const effort = this.preferredReasoningEffort();
		return effort && this.selectedModelEntry?.supportedReasoningEfforts?.some(option => option.effort === effort) ? effort : undefined;
	}

	/** Keep the preference across reconnects. Only the selected effort is safe to send. */
	protected preferredReasoningEffort(): ModelReasoningEffort | undefined {
		if (this.selection.kind === 'untitled') return this.readDraftModel(this.selection.session).effort;
		const selection = this.selectedReasoningEfforts.get(this.composerIdentity);
		if (selection) return selection.effort;
		return this._thread?.turns.at(-1)?.reasoningEffort ?? undefined;
	}

	private get supportsCommandTerminals(): boolean {
		const provider = this.selection.kind === 'session' ? this.selection.active.session.providerId : this.selection.session.providerId;
		return isNative && (!provider || provider === LOCAL_AGENT_HOST_PROVIDER_ID);
	}

	get backgroundShellSource(): IBackgroundShellSource | undefined {
		const thread = this._thread;
		return this.supportsCommandTerminals && thread && thread.status !== 'archived'
			? { sessionId: thread.sessionId, threadId: thread.threadId }
			: undefined;
	}

	private readonly activityTitles = new ChatActivityTitles();

	protected createdArtifactCard(_turnId: string): IChatToolGroup['card'] { return undefined; }

	presentTranscript(items: readonly IChatListItem[]): readonly IChatListItem[] {
		if (!this.groupResponsesByTurn) return items;
		const thread = this.thread;
		const service = this.configuration.getValue<boolean>(ChatAIDisabledSettingId) ? undefined : this.chatService;
		return this.activityTitles.present(items, thread, service, () => {
			if (!this.isDisposed && this.thread?.threadId === thread?.threadId && this.thread?.sessionId === thread?.sessionId) this.notifyPresentationChanged();
		}, turnId => this.createdArtifactCard(turnId));
	}

	private get groupResponsesByTurn(): boolean {
		return this.supportsChatCreation || this.isCodeConversation;
	}

	get items(): readonly IChatListItem[] {
		const thread = this._thread;
		const latestTurnId = thread?.turns.at(-1)?.turnId;
		const source = thread && {
			sessionId: thread.sessionId, threadId: thread.threadId, commandTerminals: this.supportsCommandTerminals, isAshChat: this.supportsChatCreation,
			groupResponsesByTurn: this.groupResponsesByTurn,
			directoryForTurn: (turn: Turn) => agentHostTurnDirectory(thread.sessionId, turn.directory),
		};
		const visibleEntries = this.transcriptEntries.filter(entry => entry.type !== 'item' || entry.item.type !== 'userContext'
			|| entry.item.sourceUrl || !isChatArtifactInstruction(entry.item.name));
		let transcript = withSessionSubagentActivities(chatTranscriptListItems(visibleEntries, latestTurnId, thread?.turns, source, {
			archived: thread?.status === 'archived', hasOlderTurns: this.historyBoundary?.hasOlderTurns,
		}, this.supportsConversationChangeReview ? this._changeSets : undefined), this.session, thread?.threadId);
		if (thread && this.session) {
			const files = new Map<string, { resource: string; label: string; }[]>();
			for (const artifact of getChatSessionArtifacts(this.session, thread.threadId, 'reply')) {
				if (!artifact.isArtifact || artifact.type !== SessionArtifactType.File || !artifact.uri || !artifact.itemId) continue;
				const group = files.get(artifact.itemId) ?? [];
				group.push({ resource: artifact.uri, label: artifact.label });
				files.set(artifact.itemId, group);
			}
			if (files.size) transcript = transcript.map(item => {
				const outputs = item.feedbackSource && files.get(item.feedbackSource.itemId);
				return outputs ? { ...item, files: outputs } : item;
			});
		}
		if (thread && this.session && thread.turns.some(turn => turn.directory)) {
			const chat = this.session.chats.find(chat => chat.threadId === thread.threadId);
			const current = chatExecutionWorkspace(this.session, chat);
			if (!current || current.authorityId === 'local') {
				// Until the catalog hydrates the chat, the session folder can differ from its checkout.
				const root = chat?.workspace === undefined && this.localCheckout && current?.root === this.localCheckout.source
					? this.localCheckout.root : current?.root;
				transcript = withWorkspaceChanges(transcript, thread.turns, root);
			}
		}
		if (thread && this.isCodeConversation && (this._changeSets.length || this.comparableVersionTurns.size)) {
			const captured = new Map<string, boolean>();
			for (const change of this._changeSets) {
				if (change.threadId !== thread.threadId) continue;
				captured.set(change.turnId, captured.get(change.turnId) !== false && change.captureState === 'sealed' && change.terminalState === 'completed');
			}
			const replayableTurns = new Set(thread.turns.filter(turn => turn.kind === 'coding'
				&& turn.items.find(item => item.type === 'userMessage')?.clientId).map(turn => turn.turnId));
			transcript = transcript.map(item => {
				const request = item.requestSource;
				if (request && thread.status === 'active' && replayableTurns.has(request.turnId) && captured.get(request.turnId)) return { ...item, canRunAnotherVersion: true };
				if (item.feedbackSource && !item.isResponseProgress && this.comparableVersionTurns.has(item.feedbackSource.turnId)) return { ...item, canCompareResults: true };
				return item;
			});
		}
		if (thread) transcript = this.withInlineFollowUps(transcript, thread);
		if (thread && this.resourceProtection) {
			transcript = this.resourceProtection.withStops(transcript, thread.sessionId, thread.threadId,
				thread.status === 'archived' || this.canRestoreArchivedSession || this.configuration.getValue<boolean>(ChatAIDisabledSettingId) === true);
		}
		const redo = this.historyRedo.item(thread);
		const queued = this.queue.length && thread?.status === 'active' ? chatQueuedMessageListItems(this.queue) : [];
		return redo || queued.length ? [...transcript, ...(redo ? [redo] : []), ...queued] : transcript;
	}

	private readInlineFollowUps() {
		const active = this.activeSession;
		if (!active) return [];
		const session = this.sessionService.sessions.find(candidate => candidate.sessionId === active.session.sessionId) ?? active.session;
		return session.chats.filter(chat => isInlineFollowUp(chat.origin) && chat.origin.parentThreadId === active.threadId);
	}

	private withInlineFollowUps(items: readonly IChatListItem[], thread: Thread): readonly IChatListItem[] {
		const followUps = this.readInlineFollowUps();
		if (!followUps.length) return items;
		const anchors = new Map<string, IChatListItem>();
		for (const item of items) {
			const turnId = item.feedbackSource?.turnId ?? item.sideChatTurnId ?? item.requestSource?.turnId;
			if (turnId) anchors.set(turnId, item);
		}
		const byAnchor = new Map<IChatListItem, IChatListItem[]>();
		for (const { origin, threadId, title, status } of followUps) {
			if (!isInlineFollowUp(origin)) continue;
			const anchor = anchors.get(origin.sourceTurnId);
			if (!anchor) continue;
			const rows = byAnchor.get(anchor) ?? [];
			rows.push({
				id: inlineFollowUpItemId(threadId), type: 'inlineFollowUp', text: title ?? '', transient: false,
				inlineFollowUp: {
					sessionId: thread.sessionId, threadId, parentThreadId: thread.threadId, sourceTurnId: origin.sourceTurnId,
					readOnly: thread.status === 'archived' || status === 'archived' || this.configuration.getValue<boolean>(ChatAIDisabledSettingId) === true,
				},
			});
			byAnchor.set(anchor, rows);
		}
		return items.flatMap(item => [item, ...(byAnchor.get(item) ?? [])]);
	}

	protected get isCodeConversation(): boolean {
		// In the Sessions window the base model backs Code; Chat supplies its own model.
		return this.contextKeys?.getValue(IsSessionsWindowContext.key) === true;
	}

	private async loadRequestVersions(): Promise<void> {
		const threadId = this.threadId;
		const session = this.sessionService.sessions.find(candidate => candidate.sessionId === this.sessionId);
		const revision = ++this.requestVersionRevision;
		const pairs = this.isCodeConversation && session && threadId ? await readChatRequestVersions(this.chatService, session, threadId) : [];
		if (this.isDisposed || this.requestVersionRevision !== revision || threadId !== this.threadId || (session && session.sessionId !== this.sessionId)) return;
		const turns = new Set(pairs.flatMap(({ original, alternate }) => original.threadId === threadId ? [original.turnId] : [alternate.turnId]));
		if (turns.size === this.comparableVersionTurns.size && [...turns].every(turnId => this.comparableVersionTurns.has(turnId))) return;
		this.comparableVersionTurns = turns;
		this._onDidChange.fire();
	}

	get interaction(): TurnInteraction | undefined {
		const active = this.activeSession;
		if (!active) return undefined;
		const offer = this.chatService.getInteractionOffer(active.session.sessionId, active.threadId);
		return offer?.interaction;
	}

	get agentTree() {
		return this.activeSession?.session.agentTree ?? [];
	}

	get changeSets(): readonly TurnChangeSetSummary[] {
		return this._changeSets;
	}

	turnChangeDetails(changeSetId: string): TurnChangeDetails | undefined {
		return this.changeDetails.get(changeSetId);
	}

	requestTurnChangeDetails(changeSet: TurnChangeSetSummary): TurnChangeDetails | undefined {
		const details = this.turnChangeDetails(changeSet.changeSetId);
		if (details?.summary.revision === changeSet.revision) return details;
		void this.loadChangeDetails(changeSet);
		return undefined;
	}

	async generateChangeMessage(changeSet: TurnChangeSetSummary): Promise<void> {
		const owner = this.requireChangeOwner();
		const operation = this.captureOperation();
		const changes = await this.chatService.generateTurnChangeMessage(owner.sessionId, owner.threadId, changeSet.changeSetId, changeSet.revision);
		this.requireCurrentOperation(operation);
		this.acceptChangeSets(changes);
	}

	async updateChangeDraft(changeSet: TurnChangeSetSummary, message: string): Promise<void> {
		const owner = this.requireChangeOwner();
		const operation = this.captureOperation();
		const changes = await this.chatService.updateTurnChangeDraft(owner.sessionId, owner.threadId, changeSet.changeSetId, changeSet.revision, message);
		this.requireCurrentOperation(operation);
		this.acceptChangeSets(changes);
		const updated = this._changeSets.find(candidate => candidate.changeSetId === changeSet.changeSetId);
		if (updated) await this.loadChangeDetails(updated);
	}

	async discardChanges(): Promise<void> {
		const owner = this.requireChangeOwner();
		const operation = this.captureOperation();
		const expectedRevision = Math.max(0, ...this._changeSets.map((changeSet) => changeSet.revision));
		const changes = await this.chatService.discardThreadChanges(owner.sessionId, owner.threadId, expectedRevision);
		this.requireCurrentOperation(operation);
		this.acceptChangeSets(changes);
	}

	get canInterrupt(): boolean {
		if (activeTurn(this._thread)) return true;
		return this.selection.kind === 'untitled' && this._state === 'submitting'
			&& this.sessionService.untitledSessions.some(draft => draft.untitledSessionId === this.untitledSessionId && draft.devContainer);
	}

	/** History recovery can settle independently of model and skill discovery. */
	get pendingHistoryBinding(): Promise<void> | undefined { return this.subscriptionPromise; }

	async initialize(): Promise<void> {
		if (!this.initializePromise) {
			this.initializePromise = this._initialize();
		}
		return this.initializePromise;
	}

	async selectThread(active: IActiveSessionThread): Promise<void> {
		if (this.selection.kind === 'untitled') {
			const draft = this.selection.session;
			const promoted = this.sessionService.materializedSessions.get().get(draft.untitledSessionId);
			if (promoted?.sessionId === active.session.sessionId && promoted.threadId === active.threadId) {
				this.adoptUntitledSession(draft, active);
				await this.subscribe(active);
				return;
			}
		}
		const current = this.activeSession;
		if (!current || active.session.sessionId !== current.session.sessionId) {
			throw new Error(`ChatWidgetModel cannot select a Thread from another Session: ${active.session.sessionId}`);
		}
		// Remounting an unchanged catalog entry already has the right model and rows.
		if (current.threadId === active.threadId && current.session === active.session) return;
		const previousThreadId = current.threadId;
		const previousModel = current.session.model;
		if (previousThreadId !== active.threadId) {
			this._historyStatus.set(undefined);
			this.durableSequence = 0;
			this.snapshotRequest = 0;
			this._composerGeneration++;
			this._onDidChangeComposer.fire();
		}
		this.selection = { kind: 'session', active };
		this.observeSessionArtifacts();
		// Catalog hydration changes metadata; reselecting the same conversation must not
		// erase a failed history read or start another read beside initialization/Retry.
		if (previousThreadId === active.threadId) {
			if (!sameModel(previousModel, active.session.model)) void this.loadModels();
			this._onDidChange.fire();
			return;
		}
		if (previousThreadId !== active.threadId) {
			void this.chatService.unsubscribeThread(current.session.sessionId, previousThreadId, this);
		}
		await this.subscribe(active);
	}

	selectUntitledSession(session: IUntitledChatSession): void {
		if (this.selection.kind !== 'untitled' || this.selection.session.untitledSessionId !== session.untitledSessionId) {
			throw new Error(`ChatWidgetModel cannot select another Untitled Chat Session: ${session.untitledSessionId}`);
		}
		const sameProvider = this.selection.session.providerId === session.providerId;
		this.selection = { kind: 'untitled', session };
		if (!sameProvider && this.agentChoices) {
			this.agentChoices = [];
			void this.refreshAgentChoices();
		}
		this.observeSessionArtifacts();
		if (sameProvider) this.applyDefaultNewChatModel();
		this._onDidChange.fire();
		void this.loadModels();
	}

	/** A retained editor can rebind its single slot while a grid pane keeps one Session. */
	protected bindSelection(selection: ChatWidgetSelection): void {
		if (selection.kind === 'untitled' && selection.session.untitledSessionId === this.untitledSessionId) {
			if (selection.session !== (this.selection.kind === 'untitled' && this.selection.session)) {
				this.selection = selection;
				this.observeSessionArtifacts();
				this._onDidChange.fire();
			}
			return;
		}
		if (selection.kind === 'session' && selection.active.session.sessionId === this.sessionId && selection.active.threadId === this.threadId) {
			if (selection.active.session !== this.session) void this.selectThread(selection.active);
			return;
		}
		const previous = this.activeSession;
		this._composerGeneration++;
		this._onDidChangeComposer.fire();
		this.generation++;
		if (previous) void this.chatService.unsubscribeThread(previous.session.sessionId, previous.threadId, this);
		this.selection = selection;
		this.observeSessionArtifacts();
		this.subscriptionThreadId = undefined;
		this.subscriptionPromise = undefined;
		this.initializePromise = undefined;
		this.durableSequence = 0;
		this.snapshotRequest = 0;
		this._historyStatus.set(undefined);
		this.resetThreadPresentation(false);
		void this.initialize();
	}

	protected restoreThreadModel(model: ModelRef | undefined, effort: ModelReasoningEffort | undefined): void {
		const id = this.threadId;
		if (!id) return;
		if (model) {
			this.threadModelSelection.select(id, model);
			this.selectedReasoningEfforts.set(id, { effort });
		} else {
			this.threadModelSelection.clear(id);
			this.selectedReasoningEfforts.delete(id);
		}
		this.refreshModelAvailability();
		this._onDidChange.fire();
	}

	protected notifyPresentationChanged(): void { this._onDidChange.fire(); }

	/** Presentations own draft defaults. Materialization carries that choice into the durable Thread. */
	protected readDraftModel(draft: IUntitledChatSession): CodeConversationModel {
		return { model: draft.model ?? null, effort: draftReasoningEffort(draft) };
	}

	protected selectDraftModel(draft: IUntitledChatSession, model: ModelRef | undefined, effort: ModelReasoningEffort | undefined): void {
		this.sessionService.setUntitledSessionModel(draft.untitledSessionId, model, effort ?? null);
		this.refreshUntitledSelection();
	}

	protected selectDraftEffort(draft: IUntitledChatSession, effort: ModelReasoningEffort | undefined): void {
		this.sessionService.setUntitledSessionReasoningEffort(draft.untitledSessionId, effort ?? null);
		this.refreshUntitledSelection();
	}

	async selectModel(model: ModelRef): Promise<void> {
		if (!this._models.some(entry => modelRefIdentity(entry.model) === modelRefIdentity(model))) {
			throw new Error(localize('chat.modelPicker.unavailable', 'The selected model is not available'));
		}
		this.setConversationModel(model);
	}

	async selectAutomaticModel(): Promise<void> {
		this.setConversationModel(undefined);
	}

	private setConversationModel(model: ModelRef | undefined): void {
		if (this.isDisposed || this.requestHandler) return;
		const effort = model && sameModel(model, this.selectedModel) ? this.preferredReasoningEffort() : this.rememberedEffort(model);
		this.rememberConversationModel(model);
		if (this.selection.kind === 'untitled') {
			this.selectDraftModel(this.selection.session, model, effort);
		} else {
			this.selectedReasoningEfforts.set(this.composerIdentity, { effort });
			this.threadModelSelection.select(this.selection.active.threadId, model);
		}
		this.refreshModelAvailability();
		this._onDidChange.fire();
	}

	async selectReasoningEffort(effort: ModelReasoningEffort | undefined): Promise<void> {
		const model = this.selectedModel;
		if (!model || this.isAutomaticModel) throw new Error('Select a model before setting its thinking effort');
		const entry = this.selectedModelEntry;
		if (!entry || (effort !== undefined && !entry.supportedReasoningEfforts?.some(option => option.effort === effort))) {
			throw new Error('The selected model does not support this thinking effort');
		}
		if (this.isDisposed) return;
		this.rememberEffort(model, effort);
		this.rememberConversationModel(model);
		if (this.selection.kind === 'untitled') {
			this.selectDraftEffort(this.selection.session, effort);
		} else {
			this.selectedReasoningEfforts.set(this.composerIdentity, { effort });
			this._onDidChange.fire();
		}
	}

	async listAgents(): Promise<readonly ChatAgent[]> {
		return this.sessionService.listAgents(this.selection.kind === 'untitled' ? this.selection.session.providerId : undefined);
	}

	async refreshAgentChoices(): Promise<void> {
		if (!this.agentChoices || this.selection.kind !== 'untitled' || this.selection.session.forkSource) return;
		const request = ++this.agentChoicesRequest;
		const agents = await this.listAgents().catch(() => []);
		if (this.isDisposed || this.selection.kind !== 'untitled' || this.agentChoicesRequest !== request) return;
		if (equals(this.agentChoices, agents, (a, b) => a.name === b.name && a.sourceId === b.sourceId && a.description === b.description)) return;
		this.agentChoices = agents;
		this._onDidChange.fire();
	}

	async listAgentBots(): Promise<readonly AgentBot[]> {
		if (!this.isCodeConversation) return [];
		const target = this.selection.kind === 'untitled'
			? { projectId: this.selection.session.projectId, providerId: this.selection.session.providerId }
			: { sessionId: this.selection.active.session.sessionId };
		return this.sessionService.listAgentBots?.(target) ?? [];
	}

	selectAgent(agent: ChatAgent | undefined, taskCommand?: TaskSlashCommandName): void {
		if (this.selection.kind !== 'untitled') throw new Error('Start a new Chat to select an Agent');
		const current = this.selection.session.agent;
		if (this.selection.session.taskCommand === taskCommand && current?.name === agent?.name && current?.sourceId === agent?.sourceId
			&& current?.builtIn === agent?.builtIn && current?.userDefined === agent?.userDefined) return;
		const untitledSessionId = this.selection.session.untitledSessionId;
		this.sessionService.setUntitledSessionAgent(untitledSessionId, agent, taskCommand);
		const session = this.sessionService.untitledSessions.find(candidate => candidate.untitledSessionId === untitledSessionId)!;
		this.selection = { kind: 'untitled', session };
		this.observeSessionArtifacts();
		this._onDidChange.fire();
	}

	async send(text: string, skills?: readonly SkillReference[], contexts?: readonly ResolvedChatContext[], options?: ChatSubmissionOptions): Promise<void> {
		await this.submitMessage(text, skills, contexts, options);
	}

	sendInBackground(text: string, skills: readonly SkillReference[] | undefined, contexts: readonly ResolvedChatContext[], signal?: AbortSignal): Promise<IActiveSessionThread | undefined> {
		if (this.requestHandler || this.selection.kind !== 'untitled' || this.selection.session.forkSource) throw canceled();
		return this.submitMessage(text, skills, contexts, { signal }, this.selection.session.untitledSessionId);
	}

	private async delegationSkills(active: IActiveSessionThread, required: readonly string[], selected?: readonly SkillReference[]): Promise<readonly SkillReference[] | undefined> {
		const sessionId = active.session.sessionId;
		if (!active.session.agentTree) await this.sessionService.prepareThread(sessionId, active.threadId);
		const tree = this.sessionService.sessions.find(session => session.sessionId === sessionId)?.agentTree ?? active.session.agentTree;
		const caller = tree && findAgentNode(tree, active.threadId);
		// A role or child inherits a frozen skill ceiling. Its tool call reports an unavailable target.
		if (!caller || caller.role) return selected;
		const catalog = await this.skills.findAgentSkills(CancellationToken.None, sessionId);
		const skills = [...(selected ?? [])];
		for (const reference of required) {
			const matches = catalog.filter(skill => skill.enabled && skill.compatible && (reference === skill.id.name || reference === `${skill.id.source}/${skill.id.name}`));
			if (matches.length !== 1) throw new Error(localize('sessions.projectBots.skillUnavailable', 'Delegation requires the available Skill {0}.', reference));
			const skill = matches[0]!;
			if (!skills.some(item => item.id.source === skill.id.source && item.id.name === skill.id.name)) {
				skills.push({ id: skill.id, version: { type: 'pinnedDigest', digest: skill.contentDigest } });
			}
		}
		return skills;
	}

	private async submitMessage(text: string, skills?: readonly SkillReference[], contexts?: readonly ResolvedChatContext[], options?: ChatSubmissionOptions, backgroundDraftId?: string): Promise<IActiveSessionThread | undefined> {
		if (!text.trim() && !contexts?.length) return;
		this.assertAIEnabled();
		this.assertWorkspaceSelected();
		const draft = !this.requestHandler && this.selection.kind === 'untitled' && !this.selection.session.forkSource ? this.selection.session : undefined;
		const preparation = draft ? { generation: this.composerGeneration, cancellation: new AbortController() } : undefined;
		if (preparation && this.firstRequest?.generation === preparation.generation) throw canceled();
		const signal = preparation && options?.signal ? AbortSignal.any([preparation.cancellation.signal, options.signal])
			: preparation?.cancellation.signal ?? options?.signal;
		const operation = this.captureOperation({ ...options, signal });
		if (preparation) this.firstRequest = preparation;
		const creationKind = this.creationKind;
		const stateRequest = ++this.stateRequest;
		let modelBlock: Error | undefined;
		try {
			this.requireCurrentOperation(operation);
			await this.initialize();
			this.requireCurrentOperation(operation);
			if (this.historyStatus) throw new Error(this.historyStatus.message);
			if (this._thread?.status === 'archived') {
				throw new Error(this.supportsChatCreation
					? localize('chatReadOnlyBanner.archivedMessage', 'This chat is archived.')
					: localize('chatReadOnlyBanner.archivedSession', 'This session is archived.'));
			}
			this.assertAIEnabled();
			const mention = resolveAgentBotMention(text, !!contexts?.length, () => this.listAgentBots());
			const addressed = mention && await this.awaitOperationPreparation(mention, operation);
			if (addressed) contexts = [...(contexts ?? []), agentDelegationContext(addressed)];
			if (this.requestHandler) {
				this.setState('submitting');
				this.requireCurrentOperation(operation);
				const { active } = await this.requestHandler.submitFirstRequest({ text, skills, contexts, signal: operation.signal, commandId: options?.commandId });
				this.requireCurrentOperation(operation);
				// Preserve the composer's generation while retiring its accepted draft.
				this.selection = { kind: 'session', active };
				operation.identity = active.threadId;
				this.observeSessionArtifacts();
				await Promise.all([this.subscribe(active), this.loadCatalogs()]);
				return;
			}
			const currentThread = this._thread;
			const roleHandler = !addressed && this.isCodeConversation && currentThread && this.activeSession?.threadId === currentThread.threadId
				? this.sessionService.getThreadRequestHandler?.(currentThread) : undefined;
			if (roleHandler && currentThread) {
				if (options?.source && (options.source.sessionId !== currentThread.sessionId || options.source.threadId !== currentThread.threadId)) throw canceled();
				roleHandler.validate?.({ contexts, skills }, currentThread);
				this.setState('submitting');
				this.requireCurrentOperation(operation);
				await roleHandler.submit(currentThread, {
					text, commandId: options?.commandId ?? createUuid(),
				});
				if (this.isCurrentOperation(operation)) await this.refreshThread();
				else this.recoverCancelledSubmission(operation, stateRequest);
				return;
			}
			const automatic = this.isAutomaticModel;
			const model = automatic ? undefined : this.selectedModel;
			// Availability refreshes in the background. App Server resolves the captured model for the Turn.
			const unavailable = this.modelUnavailableMessage;
			if (unavailable) {
				modelBlock = new Error(unavailable);
				throw modelBlock;
			}
			// Once accepted, this request keeps its model even if the picker changes during preparation.
			const reasoningEffort = this.selectedReasoningEffort;
			this.setState('submitting');
			this.requireCurrentOperation(operation);
			let active: IActiveSessionThread;
			let thread: Thread | undefined;
			if (draft) {
				active = await this.sessionService.materializeUntitledSession(draft.untitledSessionId, operation.signal, { deferCatalog: true, folderTitle: text });
				this.requireCurrentOperation(operation);
				try {
					thread = (await this.chatService.readThread(active.session.sessionId, active.threadId, { type: 'latest', turnLimit: 1 })).thread;
				} catch (error) {
					if (error instanceof ChatThreadNotFoundError) {
						this.sessionService.invalidatePreparedThread(draft.untitledSessionId, active);
					}
					throw error;
				}
				if (thread.turns.length > 0) {
					if (!backgroundDraftId) await this.commitDraft(draft, operation.generation, async () => active);
					throw new Error(localize('sessions.chat.backgroundSend.alreadyStarted', 'This session already has a request. Open it from the session list to continue.'));
				}
			} else {
				active = await this.ensureActiveSession(operation.signal);
				if (this.isDisposed || operation.signal?.aborted || operation.generation !== this.composerGeneration || active.session.sessionId !== this.sessionId || active.threadId !== this.threadId) throw canceled();
				// Materializing a foreground composer changes its identity to the durable Thread.
				operation.identity = active.threadId;
				if (this._thread?.threadId !== active.threadId) await this.subscribe(active);
				thread = this._thread;
			}
			this.requireCurrentOperation(operation);
			if (!thread || thread.threadId !== active.threadId) {
				throw new Error('Chat Thread is not available');
			}
			if (options?.signal?.aborted || options?.source && (active.session.sessionId !== options.source.sessionId || active.threadId !== options.source.threadId)) throw canceled();
			if (addressed?.requiredSkills?.length && thread.origin.type === 'root') {
				skills = await this.awaitOperationPreparation(this.delegationSkills(active, addressed.requiredSkills, skills), operation);
			}
			const turn = activeTurn(thread);
			let selection = this.captureToolScope(active, creationKind);
			if (selection.catalog) {
				const readers = await this.awaitOperationPreparation(selection.catalog.refresh().then(() => true, () => false), operation);
				selection = this.captureToolScope(active, creationKind, readers);
			}
			const { boundArtifact, toolScope } = selection;
			const local = (active.session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID) === LOCAL_AGENT_HOST_PROVIDER_ID;
			const pending = local && !boundArtifact ? creationKind : undefined;
			if (!boundArtifact && !pending && local) {
				const preparation = this.prepareLocalChat?.(active.session.sessionId, active.threadId);
				if (preparation) await this.awaitOperationPreparation(preparation, operation);
			}
			// Resolve the installed revision in this session. Custom skills with the same name never substitute for the bundled guide.
			if ((boundArtifact?.kind ?? pending) === 'data' && thread.origin.type === 'root' && !skills?.length
				&& (!turn || options?.queue === ChatRequestQueueKind.Queued)) {
				const catalog = await this.awaitOperationPreparation(this.skills.findAgentSkills(CancellationToken.None, active.session.sessionId).catch(() => []), operation);
				const guide = catalog.find(skill => skill.id.source === 'builtin:skill-source:ash-release'
					&& skill.id.name === 'ash-data-dashboard' && skill.enabled && skill.compatible);
				if (guide) skills = [{ id: guide.id, version: { type: 'pinnedDigest', digest: guide.contentDigest } }];
			}
			const artifactContext = boundArtifact ? {
				name: boundArtifactContextName,
				content: boundArtifact.resource.scheme === EXTERNAL_DOCUMENT_SCHEME
					? 'This chat is bound to a confirmed external document. Read the current snapshot and its editing instructions before answering. For edits use the returned revision, then read again to verify. Only report a save when the provider confirms it. If disconnected, ask the user to reconnect through the plugin.'
					: `This Session is bound to an editable Ash ${boundArtifact.kind} artifact. For creation or revision requests, read the open artifact, then apply edits to it with the provided tools and the returned revision. Preserve existing content outside the requested changes. Read the artifact again if the revision changed. Only report a change after the editor confirms it was saved. For questions, read the artifact and answer without editing.${this.supportsChatCreation ? artifactSourceInstructions : ''}`,
			} : pending ? getArtifactRequestContext(pending) : thread.turns.length === 0 && creationKind ? getChatCreationContext(creationKind) : undefined;
			const taskCommand = isTaskSlashCommand(text);
			const startsSeparateTurn = taskCommand || this.commandInterpretation !== 'literal' && isCodeWorkflowSlashCommand(text);
			const request = {
				isNewSession: thread.turns.length === 0,
				sessionId: active.session.sessionId,
				threadId: active.threadId,
				expectedSequence: thread.sequence,
				// Reference offsets belong to the exact composer text, including leading whitespace.
				text,
				// An unknown/default choice stays with the backend authority; only conversation choices override it.
				approvalMode: this.submissionApprovalMode,
				model,
				...(automatic && { modelRouting: 'auto' as const }),
				reasoningEffort,
				contexts: artifactContext ? [...(contexts ?? []), artifactContext] : contexts,
				toolScope,
				...((boundArtifact || pending) && { toolMode: 'direct' as const }),
				signal: operation.signal,
				commandId: options?.commandId,
				source: options?.source,
				...(!taskCommand && this.commandInterpretation && { commandInterpretation: this.commandInterpretation }),
				skills,
			};
			const startsCodeThread = request.isNewSession && this.isCodeConversation && !boundArtifact
				&& (active.session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID) === LOCAL_AGENT_HOST_PROVIDER_ID;
			const startTurn = async () => {
				if (pending) writePendingCreationKind(this.storage, active, pending);
				await this.chatService.startTurn(request);
				if (startsCodeThread) recordCodeArtifactThread(this.storage, request.sessionId, request.threadId);
			};
			if (draft) {
				await startTurn();
				if (backgroundDraftId) {
					this.sessionService.completeBackgroundSend(backgroundDraftId, active);
					if (this.isCurrentTarget(operation)) this.setState('ready');
					return active;
				}
				try {
					await this.commitDraft(draft, operation.generation, async () => active);
				} catch (error) {
					if (!isCancellationError(error)) throw error;
				} finally {
					if (!pending || getActiveArtifactBinding(this.storage, active.session.sessionId, active.threadId)) writePendingCreationKind(this.storage, active, undefined);
					writePendingTaskCommand(this.storage, active, undefined);
				}
				// The host may accept a dispatched request before Stop can take effect.
				if (preparation?.cancellation.signal.aborted && operation.generation === this.composerGeneration) await this.interrupt();
				return;
			}
			const needsNewTurn = !!turn && (startsSeparateTurn || turn.kind !== 'coding' && turn.kind !== 'review' || turn.execution !== 'agent' || !!skills?.length);
			if (turn && options?.queue === ChatRequestQueueKind.Steering && needsNewTurn && !startsSeparateTurn) {
				throw new Error(localize('chat.steer.incompatible', 'The current request has a different task command, Skill or task type. Add this message to the queue instead.'));
			}
			if (turn && (options?.queue === ChatRequestQueueKind.Queued || needsNewTurn)) {
				// A frozen Turn keeps its approach. A new approach gets its own durable submission.
				await this.chatService.queueTurn(request);
				if (!this.isCurrentOperation(operation)) { this.recoverCancelledSubmission(operation, stateRequest); return; }
				await this.loadQueue();
			} else if (turn) {
				if (!isSteerableTurn(turn)) throw new Error(localize('chat.steer.unavailable', 'The current request cannot accept steering. Add this message to the queue instead.'));
				await this.chatService.steerTurn({ ...request, turnId: turn.turnId });
			} else {
				await startTurn();
				if (!pending && thread.turns.length === 0 && readPendingCreationKind(this.storage, active)) {
					writePendingCreationKind(this.storage, active, undefined);
				}
				if (thread.turns.length === 0 && readPendingTaskCommand(this.storage, active)) {
					writePendingTaskCommand(this.storage, active, undefined);
				}
			}
			if (!this.isCurrentOperation(operation)) { this.recoverCancelledSubmission(operation, stateRequest); return; }
			await this.refreshThread();

		} catch (error) {
			if (modelBlock && error === modelBlock) throw error;
			if (!this.isCurrentTarget(operation) || stateRequest !== this.stateRequest) throw error;
			if (this.requestHandler && this._state !== 'submitting') throw error;
			if (operation.signal?.aborted || isCancellationError(error)) {
				if (this._state === 'submitting') this.setState('ready');
				throw error;
			}
			if (this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) {
				this.setState(this.historyStatus ? 'error' : 'ready');
				throw error;
			}
			this.setError(error);
			throw error;
		} finally {
			if (this.firstRequest === preparation) this.firstRequest = undefined;
		}
	}

	/** Voice obtains a durable owner through the same draft materialization as typed input. */
	async prepareConversation(signal?: AbortSignal): Promise<{ readonly sessionId: SessionId; readonly threadId: ThreadId; }> {
		this.assertAIEnabled();
		const operation = this.captureOperation({ signal });
		await this.awaitOperationPreparation(this.initialize(), operation);
		this.requireCurrentOperation(operation);
		const active = await this.ensureActiveSession(signal, true);
		if (this.isDisposed || signal?.aborted || operation.generation !== this.composerGeneration || active.threadId !== this.threadId || active.session.sessionId !== this.sessionId) throw canceled();
		return { sessionId: active.session.sessionId, threadId: active.threadId };
	}

	selectApprovalMode(mode: ApprovalMode): void {
		this.selectedApprovalModes.set(new Map(this.selectedApprovalModes.get()).set(this.composerIdentity, mode));
		this._onDidChange.fire();
	}

	private get composerIdentity(): string {
		return this.selection.kind === 'untitled' ? this.selection.session.untitledSessionId : this.selection.active.threadId;
	}

	reportRecapPresence(sessionId: SessionId, threadId: ThreadId, surface: string, focused: boolean | null): Promise<void> {
		if (focused === null) this.recapViews.delete(surface);
		else this.recapViews.set(surface, { sessionId, threadId, focused });
		return this.chatService.setRecapPresence?.(sessionId, threadId, surface, focused) ?? Promise.resolve();
	}

	async executeServerCommand(name: string, argumentsText: string, submissionSignal?: AbortSignal): Promise<void | string> {
		this.assertAIEnabled();
		if (this.commandInterpretation !== 'literal' && this.isCodeConversation && name === 'review') {
			const operation = this.captureOperation({ signal: submissionSignal });
			const active = await this.ensureActiveSession(submissionSignal);
			if (this.isDisposed || submissionSignal?.aborted || operation.generation !== this.composerGeneration
				|| active.session.sessionId !== this.sessionId || active.threadId !== this.threadId) throw canceled();
			const chat = active.session.chats.find(chat => chat.threadId === active.threadId);
			if (!chat || !chatExecutionWorkspace(active.session, chat)) {
				throw new Error(localize('sessions.git.reviewNeedsConversation', 'Open a Code session with a working directory before running /review.'));
			}
			await this.reviewCommands.executeCommand(SessionsRunCodeReviewCommandId, URI.from({
				scheme: 'ash-session', path: `/${active.session.sessionId}`,
				query: new URLSearchParams({ thread: active.threadId }).toString(),
			}), argumentsText, submissionSignal);
			return;
		}
		if (this.commandInterpretation !== 'literal' && name === 'recap') {
			const operation = this.captureOperation({ signal: submissionSignal });
			const active = this.activeSession;
			if (!active || !this.chatService.generateRecap) throw new Error(localize('chat.recap.needsConversation', 'Finish a turn before using /recap.'));
			const recap = await this.chatService.generateRecap(active.session.sessionId, active.threadId);
			this.requireCurrentOperation(operation);
			return recap;
		}
		if (this.commandInterpretation !== 'literal' && !this.activeSession) {
			if (name === 'compact') throw new Error(localize('chat.compact.needsHistory', 'Send a message in this session before compacting context.'));
			if (name === 'team') {
				const verb = argumentsText.trim().split(/\s/u, 1)[0];
				// These actions address work or history in an existing conversation.
				if (!verb || ['status', 'resume', 'cancel', 'accept', 'revise'].includes(verb)) {
					throw new Error(localize('chat.workflow.needsConversation', 'Open a session with an existing task before running this workflow command.'));
				}
			}
		}
		if (this.commandInterpretation === 'literal' || (name !== 'compact' && name !== 'advisor')) {
			const text = `/${name}${argumentsText ? ` ${argumentsText}` : ''}`;
			await this.send(text, undefined, undefined, { signal: submissionSignal });
			return;
		}
		const operation = this.captureOperation({ signal: submissionSignal });
		const stateRequest = ++this.stateRequest;
		try {
			this.setState('submitting');
			this.requireCurrentOperation(operation);
			const argument = argumentsText.trim();
			const isModelSelection = /^[^/\s]+\/\S+$/.test(argument);
			const isAdvisorConfigArgument = argument === 'off' || argument === 'clear' || isModelSelection;
			if (name === 'advisor' && isAdvisorConfigArgument) {
				const current = await this.awaitOperationPreparation(this.chatService.readAdvisorDefault(), operation);
				this.requireCurrentOperation(operation);
				if (argument === 'clear') {
					await this.chatService.saveAdvisorDefault(updateAdvisorConfig(current, { type: 'clear' }));
					this.requireCurrentOperation(operation);
				} else if (argument === 'off') {
					if (current) await this.chatService.saveAdvisorDefault(updateAdvisorConfig(current, { type: 'setEnabled', enabled: false }));
					this.requireCurrentOperation(operation);
				} else {
					const models = await this.awaitOperationPreparation(this.languageModels.listAdvisorModels(), operation);
					this.requireCurrentOperation(operation);
					const chosen = models.find(entry => `${entry.model.provider}/${entry.model.model}` === argument);
					if (!chosen) throw new Error(localize('chat.advisor.modelUnavailable', 'Advisor model is unavailable: {0}', argument));
					const config = updateAdvisorConfig(current, { type: 'selectModel', model: chosen });
					await this.chatService.saveAdvisorDefault(config);
					this.requireCurrentOperation(operation);
				}
				if (stateRequest === this.stateRequest) this.setState('ready');
				return;
			}
			const advisorDefault = name === 'advisor' ? await this.awaitOperationPreparation(this.chatService.readAdvisorDefault(), operation) : null;
			this.requireCurrentOperation(operation);
			if (name === 'advisor' && !argument) throw new Error(localize('chat.advisor.questionRequired', 'Enter a question after /advisor'));
			if (name === 'advisor' && this.selection.kind === 'untitled' && (!advisorDefault || !advisorDefault.enabled)) {
				throw new Error(localize('chat.advisor.configure', 'Configure an advisor model in Chat Settings before asking for a second opinion'));
			}
			const active = await this.ensureActiveSession(operation.signal);
			if (this.isDisposed || operation.generation !== this.composerGeneration || active.session.sessionId !== this.sessionId || active.threadId !== this.threadId) throw canceled();
			operation.identity = active.threadId;
			if (this._thread?.threadId !== active.threadId) {
				await this.awaitOperationPreparation(this.subscribe(active), operation);
				this.requireCurrentOperation(operation);
			}
			const thread = this._thread;
			if (!thread || thread.threadId !== active.threadId) {
				throw new Error('Chat Thread is not available');
			}
			if (name === 'advisor') {
				const options = { sessionId: active.session.sessionId, threadId: active.threadId, expectedSequence: thread.sequence, isNewSession: thread.turns.length === 0 };
				if (activeTurn(thread)) throw new Error(localize('chat.advisor.turnActive', 'Wait for the active Turn to finish before starting a consultation'));
				if (!advisorDefault || !advisorDefault.enabled) throw new Error(localize('chat.advisor.configure', 'Configure an advisor model in Chat Settings before asking for a second opinion'));
				await this.chatService.consultAdvisor({ ...options, question: argument });
				this.requireCurrentOperation(operation);
				await this.refreshThread();
				this.requireCurrentOperation(operation);
				return;
			}
			if (activeTurn(thread)) {
				throw new Error(localize('chat.compact.waitForTurn', 'Wait for the active turn to finish before compacting context.'));
			}
			if (!thread.turns.length) {
				throw new Error(localize('chat.compact.needsHistory', 'Send a message in this session before compacting context.'));
			}
			await this.chatService.compactContext({
				sessionId: active.session.sessionId,
				threadId: active.threadId,
				expectedSequence: thread.sequence,
				...(argumentsText.trim() ? { retentionPrompt: argumentsText.trim() } : {}),
			});
			this.requireCurrentOperation(operation);
			await this.refreshThread();
			this.requireCurrentOperation(operation);
		} catch (error) {
			if (!this.isCurrentTarget(operation) || stateRequest !== this.stateRequest) throw error;
			if (operation.signal?.aborted || isCancellationError(error)) { this.recoverCancelledSubmission(operation, stateRequest); throw error; }
			this.setError(error);
			throw error;
		}
	}

	private assertAIEnabled(): void {
		if (this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) {
			throw new Error(localize('chat.ai.disabled.message', 'AI features are disabled. Turn off Disable AI features in Settings to send messages.'));
		}
	}

	async retryFailedTurn(turnId: string): Promise<void> {
		const turns = this._thread?.turns ?? [];
		const turn = turns.at(-1);
		const interrupted = this.supportsChatCreation && turn?.status === 'interrupted' && !turn.error;
		if (turn?.turnId !== turnId || this._thread?.status !== 'active' || (!interrupted && (turn.status !== 'failed' || !turn.error?.retryable)) || turn.kind !== 'coding' && turn.kind !== 'review') {
			throw new Error('Only the latest retryable failed Turn can be retried');
		}
		const command = turn.execution === 'agent' ? '' : `/${turn.execution} `;
		await this.send(`${command}Try again.`);
	}

	async interrupt(): Promise<void> {
		if (this.selection.kind === 'untitled' && this._state === 'submitting') {
			if (this.firstRequest?.generation === this.composerGeneration) this.firstRequest.cancellation.abort();
			else this.sessionService.cancelUntitledSessionPreparation(this.selection.session.untitledSessionId);
			return;
		}
		const thread = this._thread;
		const turn = activeTurn(thread);
		if (!thread || !turn) return;
		const operation = this.captureOperation();
		const stateRequest = ++this.stateRequest;
		const isCurrent = () => stateRequest === this.stateRequest && this.isCurrentOperation(operation) && activeTurn(this._thread)?.turnId === turn.turnId;
		try {
			this.setState('submitting');
			// Stopping existing work remains permitted when the preference blocks new AI requests.
			if (!this.isCurrentOperation(operation)) { throw canceled(); }
			await this.chatService.interruptTurn({
				sessionId: thread.sessionId,
				threadId: thread.threadId,
				turnId: turn.turnId,
				expectedSequence: thread.sequence,
			});
			if (!isCurrent()) return;
			await this.refreshThread();

		} catch (error) {
			if (isCurrent()) this.setError(error);
			throw error;
		}
	}

	async resolveInteraction(response: AgentInteractionDecision, expectedRequestId?: string): Promise<void> {
		const thread = this._thread;
		const offer = thread ? this.chatService.getInteractionOffer(thread.sessionId, thread.threadId) : undefined;
		const interaction = offer?.interaction;
		if (!thread || !offer || !interaction) return;
		if (expectedRequestId !== undefined && interaction.requestId !== expectedRequestId) { throw canceled(); }
		if ((response.type === 'cancelUserInput' ? 'userInput' : response.type) !== interaction.request.type) {
			throw new Error('Interaction response kind does not match request');
		}
		const operation = this.captureOperation();
		const stateRequest = ++this.stateRequest;
		const isCurrent = () => stateRequest === this.stateRequest && this.isCurrentOperation(operation) && this.chatService.getInteractionOffer(thread.sessionId, thread.threadId) === offer;
		try {
			this.setState('submitting');
			this.requireCurrentOperation(operation);
			if (this.chatService.getInteractionOffer(thread.sessionId, thread.threadId) !== offer) throw canceled();
			await this.chatService.resolveInteraction({
				sessionId: thread.sessionId,
				threadId: thread.threadId,
				turnId: offer.turnId,
				requestId: interaction.requestId,
				// The committed notification can arrive before the presentation snapshot
				// catches up. The offer still targets one exact pending request.
				expectedSequence: this.durableSequence,
				response,
			});
			const currentOffer = this.chatService.getInteractionOffer(thread.sessionId, thread.threadId);
			if (!this.isCurrentOperation(operation) || stateRequest !== this.stateRequest || currentOffer && currentOffer !== offer) return;
			await this.refreshThread();

		} catch (error) {
			if (isCurrent()) this.setError(error);
			throw error;
		}
	}

	private async _initialize(): Promise<void> {
		if (this.selection.kind === 'untitled' && this.requestHandler) {
			this.setState('ready');
			return;
		}
		if (this.selection.kind === 'untitled' && !this.catalogsFollowSelection) {
			// The draft is already editable. First send still awaits its provider's setup.
			this.setState('ready');
			await this.initializeCatalogs();
			return;
		}
		this.setState('loading');
		if (this.selection.kind === 'untitled') {
			await this.loadCatalogs();
			if (!this.isDisposed && this.selection.kind === 'untitled') {
				this.setState('ready');
			}
			return;
		}
		await Promise.all([this.subscribe(this.selection.active), this.initializeCatalogs()]);
	}

	private initializeCatalogs(): Promise<void> {
		if (this.catalogsFollowSelection) return this.loadCatalogs();
		if (this.initialCatalogSetup) {
			this.refreshModelAvailability();
			return this.initialCatalogSetup;
		}
		return this.initialCatalogSetup = this.loadCatalogs().then(() => {
			if (this.modelsError !== undefined || this.defaultApprovalMode.get() === undefined) this.initialCatalogSetup = undefined;
		});
	}

	private async loadDefaultApprovalMode(): Promise<void> {
		const generation = ++this.approvalGeneration;
		try {
			const snapshot = await this.execution.read();
			if (this.isDisposed || generation !== this.approvalGeneration) return;
			this.defaultApprovalMode.set(snapshot.settings.approvalMode);
			this._onDidChange.fire();
		} catch { /* A disconnected composer retains its last known default until reconnect. */ }
	}

	private async loadCatalogs(): Promise<void> {
		void this.refreshAgentChoices();
		// Initialization waits for all sources, but each publishes its own result as it settles.
		await Promise.allSettled([
			this.loadModels(),
			this.loadSlashCommands(),
			this.loadSkillSelectors(),
			this.loadDefaultApprovalMode(),
		]);
	}

	private async loadSlashCommands(): Promise<void> {
		if (this.commandInterpretation === 'literal') return;
		const request = ++this.slashCatalogRequest;
		const commands = await this.chatService.listSlashCommands();
		if (this.isDisposed || request !== this.slashCatalogRequest) return;
		this._slashCommands = this.isCodeConversation && !commands.some(command => command.name === 'review') ? [
			...commands,
			{ name: 'review', description: localize('sessions.git.reviewCommand', 'Review changes in the working directory'), argumentMode: 'optional' },
		] : commands;
		this._onDidChange.fire();
	}

	private async loadModels(): Promise<void> {
		const generation = ++this.modelsGeneration;
		try {
			const [models] = await Promise.all([this.languageModels.listModelCatalog(), this.loadModelDefaults()]);
			if (this.isDisposed || generation !== this.modelsGeneration) return;
			this.acceptModelCatalog(models);
			this._onDidChange.fire();
		} catch (error) {
			if (this.isDisposed || generation !== this.modelsGeneration) return;
			this.modelsError = String(error);
			this._onDidChange.fire();
		}
		this.refreshModelAvailability();
	}

	private async loadModelDefaults(): Promise<void> {
		if (!this.useCodeModelDefaults) return;
		try {
			const defaults = await this.languageModels.readModelDefaults();
			if (!this.isDisposed) this.defaults = defaults;
		} catch { /* Keep the last backend snapshot until the connection recovers. */ }
	}

	private acceptModelCatalog(catalog: readonly ModelCatalogEntry[]): void {
		this.modelCatalog = catalog;
		this._models = catalog.filter(entry => !missingDiscoveredContext(entry) && this.languageModels.isModelVisible(entry.model));
		this.modelsError = undefined;
		this.applyDefaultNewChatModel();
	}

	private refreshModelAvailability(force = false): void {
		const model = this.isAutomaticModel ? undefined : this.selectedModel;
		if (!model || this.isDisposed) {
			this.modelAvailabilityGeneration++;
			this.modelAvailabilityRequest = undefined;
			this.modelAvailability = undefined;
			return;
		}
		if (!force && (sameModel(this.modelAvailabilityRequest, model) || sameModel(this.modelAvailability?.model, model))) return;
		if (!sameModel(this.modelAvailability?.model, model)) this.modelAvailability = undefined;
		const generation = ++this.modelAvailabilityGeneration;
		this.modelAvailabilityRequest = model;
		void this.checkModelAvailability(model, generation).finally(() => {
			if (generation === this.modelAvailabilityGeneration) this.modelAvailabilityRequest = undefined;
		});
	}

	private async checkModelAvailability(model: ModelRef, generation: number): Promise<void> {
		let availability: ModelSelectionAvailability;
		try {
			availability = await this.languageModels.readModelAvailability(model);
		} catch {
			// A failed check does not prove that a model is unavailable.
			return;
		}
		if (this.isDisposed || generation !== this.modelAvailabilityGeneration
			|| this.isAutomaticModel || !sameModel(model, this.selectedModel)) return;
		const previous = this.modelAvailability?.status;
		const status = availability.selected;
		if (status === 'unknown' && previous) return;
		this.modelAvailability = { model, status };
		if (this.useCodeModelDefaults && status !== 'unknown' && status !== 'ready' && availability.defaultAvailability === 'ready'
			&& availability.configuredDefault && !sameModel(model, availability.configuredDefault) && this.selection.kind === 'untitled') {
			const draft = this.selection.session;
			if (draft.modelDefaults && draft.modelSelectionKind !== 'manual' && !draft.forkSource) {
				this.sessionService.setUntitledSessionDefaultModel(draft.untitledSessionId, availability.configuredDefault, { workspace: draft.modelDefaults.workspace }, model);
				this.refreshUntitledSelection();
			}
		}
		if (previous !== status) this._onDidChange.fire();
	}

	protected applyDefaultNewChatModel(): void {
		if (!this.useCodeModelDefaults || this.selection.kind !== 'untitled' || !this.modelCatalog.length) return;
		const draft = this.selection.session;
		const workspace = codeConversationWorkspaceKey(draft.workspace) ?? null;
		if (draft.modelDefaults?.workspace === workspace) return;
		const settings = this.configuration.getValue<CodeConversationDefaults>(codeConversationDefaultsSetting);
		const defaults = resolveCodeConversationModel(settings, workspace, this.lastConversationModel());
		const model = defaults.model ?? undefined;
		this.sessionService.setUntitledSessionDefaultModel(draft.untitledSessionId, model, { workspace, effort: defaults.effort });
		this.refreshUntitledSelection();
	}

	private get modelHost(): string {
		const provider = this.selection.kind === 'untitled' ? this.selection.session.providerId : this.selection.active.session.providerId;
		return provider ?? LOCAL_AGENT_HOST_PROVIDER_ID;
	}

	private effortKey(model: ModelRef): string {
		const surface = this.useCodeModelDefaults ? 'code' : 'chat';
		return `sessions.${surface}.reasoningEffort.${JSON.stringify([this.modelHost, model.provider, model.model])}`;
	}

	protected rememberedEffort(model: ModelRef | null | undefined): ModelReasoningEffort | undefined {
		if (!model) return undefined;
		const value = this.storage.get(this.effortKey(model), StorageScope.PROFILE);
		// selectedReasoningEffort checks the current catalog on every read, including after reconnects.
		return isModelReasoningEffort(value) ? value : undefined;
	}

	private rememberEffort(model: ModelRef, effort: ModelReasoningEffort | undefined): void {
		if (effort === undefined) this.storage.remove(this.effortKey(model), StorageScope.PROFILE);
		else this.storage.store(this.effortKey(model), effort, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private lastConversationModel(): CodeConversationModel {
		const last = readLastCodeConversationModel(this.storage, this.modelHost);
		if (last) {
			// Older profiles stored the last Code model and effort as a single pair.
			if (last.model && last.effort) {
				this.rememberEffort(last.model, last.effort);
				this.rememberConversationModel(last.model);
			}
			return { model: last.model, effort: this.rememberedEffort(last.model) };
		}
		const model = this.languageModels.getDefaultNewChatModel(this._models) ?? null;
		if (this.defaults) this.rememberConversationModel(model ?? undefined);
		return { model, effort: this.rememberedEffort(model) };
	}

	private rememberConversationModel(model: ModelRef | undefined): void {
		if (this.useCodeModelDefaults) this.storage.store(lastCodeConversationModelKey(this.modelHost), JSON.stringify({ model: model ?? null }), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private refreshUntitledSelection(): void {
		if (this.selection.kind !== 'untitled') return;
		const previous = this.selection.session;
		const session = this.sessionService.untitledSessions.find(candidate => candidate.untitledSessionId === previous.untitledSessionId);
		if (!session || session === previous) return;
		this.selection = { kind: 'untitled', session };
		this.observeSessionArtifacts();
		this._onDidChange.fire();
	}

	private async loadSkillSelectors(): Promise<void> {
		if (!this.useSkillSelectors) return;
		const generation = ++this.skillCatalogGeneration;
		const sessionId = this.sessionId;
		this.skillSelectorsLoading.set(true);
		this._onDidChange.fire();
		try {
			const catalog = await this.skills.findAgentSkills(CancellationToken.None, sessionId);
			if (this.isDisposed || generation !== this.skillCatalogGeneration || sessionId !== this.sessionId) return;
			this._skillSelectors = toSkillSelectors(catalog);
		} catch {
			// Keep the last valid catalog when a transient refresh fails.
		} finally {
			if (!this.isDisposed && generation === this.skillCatalogGeneration && sessionId === this.sessionId) {
				this.skillSelectorsLoading.set(false);
				this._onDidChange.fire();
			}
		}
	}

	private async subscribe(active: IActiveSessionThread, reconnected = false): Promise<void> {
		if (
			!reconnected &&
			this.subscriptionThreadId === active.threadId &&
			this.subscriptionPromise
		) {
			return this.subscriptionPromise;
		}
		this.subscriptionThreadId = active.threadId;
		const promise = this.performSubscribe(active);
		this.subscriptionPromise = promise;
		try {
			await promise;
		} finally {
			if (this.subscriptionPromise === promise) {
				this.subscriptionThreadId = undefined;
				this.subscriptionPromise = undefined;
			}
		}
	}

	private resetThreadPresentation(sameThread: boolean): void {
		if (!sameThread) {
			this._thread = undefined;
			this.localCheckout = undefined;
			this.transcriptEntries = [];
			this.historyBoundary = undefined;
		}
		this.olderHistoryRequest = undefined;
		this.olderHistoryError = undefined;
		this.contextUsage = undefined;
		this.contextUsageRequest++;
		this.refreshContextUsage.cancel();
		this.transcriptRevision = 0;
		this._changeSets = [];
		this.threadChanges = undefined;
		this.threadChangesError = undefined;
		this.summaryRequest++;
		this.queue = [];
		this.queueGeneration++;
		this.historyRedo.reset();
		this.changeDetails.clear();
		this.pendingChangeDetails.clear();
		this.changesGeneration++;
	}

	private async performSubscribe(active: IActiveSessionThread): Promise<void> {
		void this.resourceProtection?.bind(active.session.sessionId);
		const started = performance.now();
		let subscribedAt: number | undefined;
		let reconciliationMs: number | undefined;
		let outcome: SessionHistoryBindingDiagnostic['outcome'] = 'superseded';
		const generation = ++this.generation;
		const oldThreadId = this._thread?.threadId;
		const request = ++this.readRequest;
		this.resetThreadPresentation(oldThreadId === active.threadId);
		this.setState('loading');
		if (oldThreadId && oldThreadId !== active.threadId) {
			void this.chatService.unsubscribeThread(active.session.sessionId, oldThreadId, this);
		}
		try {
			const subscribed = await this.chatService.subscribeThread(active.session.sessionId, active.threadId, this.durableSequence, this, this.snapshotHistory);
			subscribedAt = performance.now();
			if (this.isDisposed || generation !== this.generation) return;
			const result = { ...await this.bridgeHistoryGap(subscribed, generation), updates: subscribed.updates };
			if (this.isDisposed || generation !== this.generation) return;
			const snapshot = this.acceptThreadSnapshot(result, request, active.session.privateWorkspace ?? active.session.workspace);
			const currentThread = this.thread;
			this.refreshContextUsage.schedule();
			for (const update of result.updates) {
				if (update.durableSequence > (currentThread?.sequence ?? this.durableSequence)) {
					this.acceptUpdate(update);
				}
			}
			if (snapshot.thread) { this._historyStatus.set(undefined); this.setState('ready'); }
			else if (snapshot.transcript) this._onDidChange.fire();
			reconciliationMs = Math.round(performance.now() - subscribedAt);
			if (snapshot.thread || snapshot.transcript) outcome = 'bound';
			void this.loadTurnChanges(generation);
			void this.loadQueue();
			if (currentThread?.status === 'active') void this.historyRedo.refresh(currentThread.sessionId, currentThread.threadId);
		} catch (error) {
			if (this.isDisposed || generation !== this.generation || request !== this.readRequest) return;
			outcome = isCancellationError(error) ? 'cancelled' : 'failed';
			this.setHistoryError(error, 'history');
		} finally {
			this.historyBindingFinished.fire({
				outcome, durationMs: Math.round(performance.now() - started),
				subscriptionMs: subscribedAt === undefined ? undefined : Math.round(subscribedAt - started),
				reconciliationMs,
			});
		}
	}

	private acceptUpdate(update: ThreadUpdateEnvelope): void {
		const selectedThreadId = this._thread?.threadId ?? this.threadId;
		if (!selectedThreadId) return;
		if (update.threadId !== selectedThreadId || update.sessionId !== this.sessionId) return;
		if (update.update.type !== 'committed') return;
		this.durableSequence = Math.max(this.durableSequence, update.durableSequence);
		if (update.update.event.type === 'voiceTranscriptRecorded' && this._thread && update.durableSequence === this._thread.sequence + 1) {
			// Speech changes the journal boundary, never execution state or model inputs.
			this._thread = { ...this._thread, sequence: update.durableSequence };
			return;
		}
		if (update.update.event.type === 'threadHistoryMoved') {
			void this.historyRedo.refresh(update.sessionId, update.threadId);
			// Retire the old checkpoint synchronously, before the replacement snapshot arrives.
			this.summaryRequest++;
			this.threadChanges = undefined;
			this.threadChangesError = undefined;
			this.changesGeneration++;
			this._changeSets = [];
			this.changeDetails.clear();
			this.pendingChangeDetails.clear();
			void this.loadTurnChanges(this.generation);
			this._onDidChange.fire();
		}
		if (update.update.event.type === 'turnAccepted') this.historyRedo.reset();
		this.scheduleRefresh();
	}

	private async reconnect(): Promise<void> {
		const active = this.activeSession;
		this.refreshModelAvailability(true);
		await Promise.all([
			active ? this.subscribe(active, true) : Promise.resolve(),
			this.loadCatalogs(),
		]);
	}

	private async loadContextUsage(threadGeneration: number): Promise<void> {
		const active = this.activeSession;
		if (!active) return;
		const request = ++this.contextUsageRequest;
		try {
			const usage = await this.chatService.readContextUsage(active.session.sessionId, active.threadId);
			if (this.isDisposed || threadGeneration !== this.generation || request !== this.contextUsageRequest) return;
			this.contextUsage = usage;
			this._onDidChange.fire();
		} catch {
			if (this.isDisposed || threadGeneration !== this.generation || request !== this.contextUsageRequest) return;
			// An unavailable estimate must not leave a previous thread's capacity visible.
			this.contextUsage = undefined;
			this._onDidChange.fire();
		}
	}

	private async loadQueue(): Promise<void> {
		const active = this.activeSession;
		if (!active) return;
		const generation = ++this.queueGeneration;
		try {
			const queue = await this.chatService.readQueue(active.session.sessionId, active.threadId);
			if (this.isDisposed || generation !== this.queueGeneration || active.threadId !== this.threadId) return;
			this.queue = queue;
			this._onDidChange.fire();
		} catch (error) {
			if (!this.isDisposed && generation === this.queueGeneration) this.setError(error);
		}
	}

	refreshChanges(): Promise<void> {
		const owner = this.activeSession;
		if (!this.supportsConversationChangeReview || !owner || this.isDisposed) return Promise.resolve();
		const generation = this.generation;
		if (this.summaryRead?.generation === generation) {
			if (this.durableSequence > this.summaryRead.sequence) this.summaryRead.invalidated = true;
			return this.summaryRead.promise;
		}
		const read = { generation, sequence: this.durableSequence, promise: Promise.resolve(), invalidated: false };
		this.summaryRead = read;
		read.promise = (async () => {
			do {
				read.invalidated = false;
				read.sequence = this.durableSequence;
				await this.readChangesSummary(owner, generation);
				// Durable history may advance while its summary is being read. Request
				// one fresh summary instead of concurrent reads whose results will be discarded.
			} while (!this.isDisposed && generation === this.generation && (read.invalidated || this.durableSequence > read.sequence));
		})().finally(() => { if (this.summaryRead === read) this.summaryRead = undefined; });
		return read.promise;
	}

	private async readChangesSummary(owner: IActiveSessionThread, generation: number): Promise<void> {
		const request = ++this.summaryRequest;
		try {
			const summary = await this.chatService.readThreadChanges(owner.session.sessionId, owner.threadId);
			if (this.isDisposed || generation !== this.generation || request !== this.summaryRequest || summary.sequence < this.durableSequence) return;
			this.threadChanges = summary;
			this.threadChangesError = undefined;
		} catch {
			if (this.isDisposed || generation !== this.generation || request !== this.summaryRequest) return;
			this.threadChanges = undefined;
			this.threadChangesError = localize('chat.changes.loadFailed', 'Changes are unavailable. Open Changes to retry.');
		}
		this._onDidChange.fire();
	}

	private async loadTurnChanges(threadGeneration: number): Promise<void> {
		const owner = this.activeSession;
		if (!owner) return;
		const changesGeneration = ++this.changesGeneration;
		const previous = this._changeSets;
		try {
			const changeSets = await this.chatService.listTurnChanges(owner.session.sessionId, owner.threadId);
			if (this.isDisposed || threadGeneration !== this.generation || changesGeneration !== this.changesGeneration) return;
			if (this._changeSets === previous) {
				this._changeSets = changeSets;
			} else {
				// Preserve notifications delivered during the list request, even when the
				// initial list was captured before those edits arrived.
				const updates = this._changeSets;
				this._changeSets = changeSets;
				this.mergeChangeSets(updates);
			}
			if (this.isCodeConversation) this.refreshRequestVersions.schedule();
			this._onDidChange.fire();
		} catch {
			// Changes are auxiliary to the transcript; the next notification or reconnect retries them.
		}
	}

	private acceptChangeSets(updates: readonly TurnChangeSetSummary[]): void {
		this.mergeChangeSets(updates);
		this._onDidChange.fire();
	}

	private mergeChangeSets(updates: readonly TurnChangeSetSummary[]): void {
		const byId = new Map(this._changeSets.map((changeSet) => [changeSet.changeSetId, changeSet]));
		for (const update of updates) {
			const previous = byId.get(update.changeSetId);
			if (!previous || update.revision >= previous.revision) byId.set(update.changeSetId, update);
		}
		this._changeSets = [...byId.values()];
	}

	private loadChangeDetails(changeSet: TurnChangeSetSummary): Promise<void> | undefined {
		const owner = this.activeSession;
		const { changeSetId, revision } = changeSet;
		if (this.isDisposed || !owner || owner.session.sessionId !== changeSet.sessionId || owner.threadId !== changeSet.threadId
			|| changeSet.captureState === 'discarded' || this.changeDetails.get(changeSetId)?.summary.revision === revision) return;
		const pending = this.pendingChangeDetails.get(changeSetId);
		if (pending && pending.revision >= revision) return pending.result;
		const generation = this.generation;
		const result = this.chatService.readTurnChange(owner.session.sessionId, owner.threadId, changeSetId).then(details => {
			if (this.isDisposed || generation !== this.generation || this.pendingChangeDetails.get(changeSetId)?.result !== result) return;
			const current = this._changeSets.find(candidate => candidate.changeSetId === changeSetId);
			if (current?.captureState === 'discarded' || current?.revision !== details.summary.revision
				|| details.summary.threadId !== owner.threadId || details.summary.sessionId !== owner.session.sessionId) return;
			this.changeDetails.set(changeSetId, details);
			this._onDidChange.fire();
		}, () => {
			// A failed file-list read leaves the summary available for the next request.
		}).finally(() => {
			if (this.pendingChangeDetails.get(changeSetId)?.result === result) this.pendingChangeDetails.delete(changeSetId);
		});
		this.pendingChangeDetails.set(changeSetId, { revision, result });
		return result;
	}

	private acceptTranscriptUpdate(update: ThreadTranscriptUpdateEnvelope): void {
		const selectedThreadId = this._thread?.threadId ?? this.threadId;
		if (!selectedThreadId || update.threadId !== selectedThreadId || update.sessionId !== this.sessionId) return;
		if (update.revision <= this.transcriptRevision) return;
		const isNext = update.revision === this.transcriptRevision + 1;
		const resetsTransientState = update.changes.some((change) => change.type === 'clearTransient');
		if (!isNext && !resetsTransientState) {
			this.scheduleRefresh();
			return;
		}
		let streamingResponse: ChatStreamingResponseUpdate | undefined;
		for (const change of update.changes) {
			switch (change.type) {
				case 'appendAgentText':
				case 'upsert': {
					const entryId = change.type === 'upsert' ? change.entry.entryId : change.entryId;
					const index = findLastIdx(this.transcriptEntries, entry => entry.entryId === entryId);
					const previous = this.transcriptEntries[index];
					let entry: ThreadTranscriptEntry;
					if (change.type === 'upsert') {
						entry = cloneTranscriptEntry(change.entry);
					} else {
						if (previous?.type !== 'item' || !previous.transient || previous.item.type !== 'agentMessage') {
							this.scheduleRefresh();
							return;
						}
						entry = { ...previous, item: { ...previous.item, text: previous.item.text + change.text } };
					}
					if (index < 0) this.transcriptEntries.push(entry);
					else {
						if (update.changes.length === 1) {
							const turn = this._thread?.turns.at(-1);
							const workspace = turn && turn.turnId === entry.turnId ? agentHostTurnDirectory(update.sessionId, turn.directory) : undefined;
							streamingResponse = chatStreamingResponseUpdate(previous, entry, workspace, this.groupResponsesByTurn);
						}
						this.transcriptEntries[index] = entry;
					}
					break;
				}
				case 'remove': {
					const removed = new Set(change.entryIds);
					this.transcriptEntries = this.transcriptEntries.filter((entry) => !removed.has(entry.entryId));
					break;
				}
				case 'clearTransient':
					this.transcriptEntries = this.transcriptEntries.filter((entry) => !isTransientTranscriptEntry(entry));
					break;
			}
		}
		this.transcriptRevision = update.revision;
		this._onDidChange.fire(streamingResponse);
	}

	private scheduleRefresh(): void {
		const generation = this.generation;
		if (this.readPending === generation) return;
		this.readPending = generation;
		queueMicrotask(() => {
			if (this.readPending === generation) this.readPending = undefined;
			if (this.isDisposed || generation !== this.generation) return;
			void this.refreshThread();
		});
	}

	private refreshThread({ replaceHistory = false } = {}): Promise<void> {
		if (this.isDisposed || !this.activeSession) return Promise.resolve();
		const generation = this.generation;
		if (this.threadRead?.generation === generation) {
			this.threadRead.invalidated = true;
			this.threadRead.replaceHistory ||= replaceHistory;
			// The pending result may still advance state, but its failure no longer
			// describes the refresh requested after this notification or mutation.
			this.readRequest++;
			return this.threadRead.promise;
		}
		const read = { generation, promise: Promise.resolve(), invalidated: false, replaceHistory };
		this.threadRead = read;
		read.promise = (async () => {
			try {
				do {
					read.invalidated = false;
					const replaceHistory = read.replaceHistory;
					read.replaceHistory = false;
					await this.readThreadSnapshot(replaceHistory);
					// Retire the original read before issuing one replacement for the
					// accumulated updates. Writes keep their own execution and result.
				} while (!this.isDisposed && generation === this.generation && read.invalidated);
			} finally {
				if (this.threadRead === read) this.threadRead = undefined;
			}
		})();
		return read.promise;
	}

	private async readThreadSnapshot(replaceHistory: boolean): Promise<void> {
		const active = this.activeSession;
		if (!active) return;
		const threadId = active.threadId;
		const generation = this.generation;
		const request = ++this.readRequest;
		try {
			let result = await this.chatService.readThread(active.session.sessionId, threadId, this.snapshotHistory);
			if (this.isDisposed || generation !== this.generation) return;
			if (!replaceHistory) result = await this.bridgeHistoryGap(result, generation);
			if (
				this.isDisposed ||
				generation !== this.generation ||
				(request !== this.readRequest && result.thread.sequence <= (this._thread?.sequence ?? 0) && result.transcript.revision <= this.transcriptRevision) ||
				result.thread.threadId !== this.threadId
			) return;
			const snapshot = this.acceptThreadSnapshot(result, request, active.session.privateWorkspace ?? active.session.workspace, { refresh: true, replaceHistory });
			if (!snapshot.thread) { if (snapshot.transcript) this._onDidChange.fire(); return; }
			this.refreshContextUsage.schedule();
			this._error = undefined;
			this._historyStatus.set(undefined);
			this._state = 'ready';
			this._onDidChange.fire();
		} catch (error) {
			if (!this.isDisposed && generation === this.generation && request === this.readRequest) {
				this.setHistoryError(error, 'live');
			}
		}
	}

	protected recoverMissingThread(): boolean {
		return !!this.sessionId && !!this.threadId && !!this.recoverThread?.(this.sessionId, this.threadId);
	}

	private setHistoryError(error: unknown, kind: IChatSessionHistoryStatus['kind']): void {
		const active = this.activeSession;
		if (!active || isCancellationError(error)) return;
		if (error instanceof ChatThreadNotFoundError && this.recoverMissingThread()) return;
		const generation = this.generation;
		let recovery: Promise<void> | undefined;
		const chat = this.supportsChatCreation;
		const status: IChatSessionHistoryStatus = {
			kind,
			message: kind === 'history'
				? chat
					? localize('chat.history.loadFailed', 'Could not load chat history: {0}', String(error))
					: localize('chat.history.sessionLoadFailed', 'Could not load session history: {0}', String(error))
				: chat
					? localize('chat.history.updateFailed', 'Could not refresh this chat: {0}', String(error))
					: localize('chat.history.sessionUpdateFailed', 'Could not refresh this session: {0}', String(error)),
			action: {
				label: chat
					? localize('chat.history.retry', 'Retry loading chat')
					: localize('chat.history.sessionRetry', 'Retry loading session'),
				run: () => {
					if (recovery) return recovery;
					// A retained action must never recover a different selection or a newer connection.
					if (this.isDisposed || generation !== this.generation || this.historyStatus !== status) return Promise.resolve();
					this.setState('loading');
					recovery = kind === 'history' ? this.subscribe(active) : this.refreshThread();
					return recovery;
				},
			},
		};
		this._historyStatus.set(status);
		this.setState('error');
	}

	/** Hydration and refresh obey the same sequence floor; streaming revisions advance independently. */
	private acceptThreadSnapshot(result: ThreadRead, request: number, source: ISession['workspace'], { refresh = false, replaceHistory = false } = {}): { readonly thread: boolean; readonly transcript: boolean; } {
		const sequence = this._thread?.sequence ?? 0;
		const thread = result.thread.sequence >= this.durableSequence && (result.thread.sequence > sequence || result.thread.sequence === sequence && request >= this.snapshotRequest);
		const incoming = new Set(result.thread.turns.map(turn => turn.turnId));
		// A rejected anchor means the loaded prefix may have been retired by a history move.
		const overlap = replaceHistory ? -1 : this._thread?.turns.findIndex(turn => incoming.has(turn.turnId)) ?? -1;
		const prefix = result.history && overlap > 0 ? this._thread!.turns.slice(0, overlap) : [];
		if (thread) {
			const turns = [...prefix, ...result.thread.turns];
			if (turns.length && !this._thread?.turns.length && this.selection.kind === 'session') {
				writePendingTaskCommand(this.storage, this.selection.active, undefined);
			}
			this._thread = { ...result.thread, turns };
			this.localCheckout = source?.authorityId === 'local' && result.directory?.type === 'local'
				? { source: source.root, root: result.directory.root } : undefined;
			this.refreshModelAvailability();
			if (!prefix.length) this.historyBoundary = result.history;
			this.durableSequence = Math.max(this.durableSequence, result.thread.sequence);
			this.snapshotRequest = Math.max(this.snapshotRequest, request);
			void this.refreshChanges();
		}
		// A bounded stale snapshot cannot describe Turns already added past its tail.
		// Recover with a fresh window rather than erasing their transcript entries.
		const transcript = result.transcript.revision >= this.transcriptRevision && (thread || !result.history);
		if (!thread && result.history && (result.thread.sequence < this.durableSequence || result.transcript.revision > this.transcriptRevision)) {
			if (!refresh) this.scheduleRefresh();
			else if (!this.threadRead?.invalidated) {
				// A response alone must not keep the refresh loop alive when the
				// backend repeatedly returns a checkpoint behind our known history.
				this.setHistoryError(new Error(localize('chat.history.changed', 'Chat history changed. Try loading again.')), 'live');
			}
		}
		if (transcript) {
			const retained = new Set(prefix.map(turn => turn.turnId));
			const retainedItems = new Set(prefix.flatMap(turn => turn.items.map(item => item.itemId)));
			const entries = this.transcriptEntries.filter(entry => entry.type === 'voiceTranscript'
				? prefix.length > 0 && (!entry.transcript.afterItemId || retainedItems.has(entry.transcript.afterItemId))
				: retained.has(entry.turnId));
			this.transcriptEntries = mergeTranscriptEntries(entries, result.transcript.entries.map(cloneTranscriptEntry));
			this.transcriptRevision = result.transcript.revision;
		}
		return { thread, transcript };
	}

	private observeSessionArtifacts(): void {
		this.artifactListener.value = this.session?.artifacts?.onDidChange(() => this._onDidChange.fire());
	}

	/** Reconnection can skip more than one window. Fill that gap in bounded reads before
	 * joining an already loaded prefix, so no middle Turns silently disappear. */
	private async bridgeHistoryGap(snapshot: ThreadRead, generation: number): Promise<ThreadRead> {
		if (snapshot.thread.sequence < this.durableSequence) return snapshot;
		const existing = new Set(this._thread?.turns.map(turn => turn.turnId));
		const pages: ThreadRead[] = [snapshot];
		let oldest = snapshot;
		while (existing.size && oldest.history?.hasOlderTurns && oldest.history.oldestTurnId
			&& !oldest.thread.turns.some(turn => existing.has(turn.turnId))) {
			const cursor = oldest.history.oldestTurnId;
			const page = await this.chatService.readThread(snapshot.thread.sessionId, snapshot.thread.threadId, { type: 'before', turnId: cursor, turnLimit: CHAT_HISTORY_PAGE_TURNS, previewToolResults: true });
			if (this.isDisposed || generation !== this.generation) return snapshot;
			if (page.thread.sequence < snapshot.thread.sequence || page.history?.oldestTurnId === cursor) {
				throw new Error(localize('chat.history.changed', 'Chat history changed. Try loading again.'));
			}
			pages.push(page);
			oldest = page;
		}
		if (pages.length === 1) return snapshot;
		pages.reverse();
		return {
			...snapshot,
			thread: { ...snapshot.thread, turns: pages.flatMap(page => page.thread.turns) },
			transcript: { ...snapshot.transcript, entries: mergeTranscriptEntries([], pages.flatMap(page => page.transcript.entries)) },
			history: oldest.history,
		};
	}

	private setState(state: ChatWidgetState, error?: string): void {
		this._state = state;
		this._error = error;
		this._onDidChange.fire();
	}

	private setError(error: unknown): void {
		if (this.historyStatus) {
			this.setState('error');
			return;
		}
		this.setState(
			'error',
			error instanceof Error ? error.message : 'Chat is unavailable.',
		);
	}

	private get activeSession(): IActiveSessionThread | undefined {
		return this.selection.kind === 'session' ? this.selection.active : undefined;
	}

	protected prepareLocalChat?: (sessionId: string, threadId: string) => Promise<void> | undefined;

	private captureToolScope({ session, threadId }: IActiveSessionThread, pending = this.creationKind, useReaders = true) {
		if ((session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID) !== LOCAL_AGENT_HOST_PROVIDER_ID) {
			return {};
		}
		const boundArtifact = getActiveArtifactBinding(this.storage, session.sessionId, threadId);
		const external = boundArtifact?.resource.scheme === EXTERNAL_DOCUMENT_SCHEME;
		if (this.artifactCatalogSession !== session.sessionId || external || !(boundArtifact || pending)) {
			this.artifactCatalog.clear();
			this.artifactCatalogSession = session.sessionId;
		}
		if (useReaders && this.supportsChatCreation && !external && (boundArtifact || pending)
			&& !this.artifactCatalog.value && this.toolsService?.isAvailable) {
			this.artifactCatalog.value = this.toolsService.createSessionCatalog(session.sessionId);
		}
		const catalog = useReaders ? this.artifactCatalog.value : undefined;
		const toolScope = external
			? { allowed: boundArtifact.documentTools ?? [], disabled: ['tool_search'] }
			: artifactToolScope(boundArtifact?.kind, pending, this.supportsChatCreation, catalog?.getAllToolsIncludingDisabled());
		return { boundArtifact, toolScope, catalog };
	}

	private requireChangeOwner(): { readonly sessionId: SessionId; readonly threadId: ThreadId; } {
		const active = this.activeSession;
		if (!active) throw new Error('Turn changes require a durable Session and Thread');
		return { sessionId: active.session.sessionId, threadId: active.threadId };
	}


	private captureOperation(options?: ChatSubmissionOptions): { readonly generation: number; identity: string; readonly signal?: AbortSignal; } {
		if (options?.source && (options.source.sessionId !== this.sessionId || options.source.threadId !== this.threadId)) throw canceled();
		return { generation: this.composerGeneration, identity: this.composerIdentity, signal: options?.signal };
	}


	private async awaitOperationPreparation<T>(pending: Promise<T>, operation: ReturnType<ChatWidgetModel['captureOperation']>): Promise<T> {
		const result = operation.signal ? await raceCancellationError(pending, operation.signal) : await pending;
		this.requireCurrentOperation(operation);
		return result;
	}

	private isCurrentTarget(operation: ReturnType<ChatWidgetModel['captureOperation']>): boolean {
		return !this.isDisposed && operation.generation === this.composerGeneration && operation.identity === this.composerIdentity;
	}

	private isCurrentOperation(operation: ReturnType<ChatWidgetModel['captureOperation']>): boolean {
		return !operation.signal?.aborted && this.isCurrentTarget(operation);
	}

	private recoverCancelledSubmission(operation: ReturnType<ChatWidgetModel['captureOperation']>, stateRequest: number): void {
		if (operation.signal?.aborted && stateRequest === this.stateRequest && this.isCurrentTarget(operation) && this._state === 'submitting') this.setState('ready');
	}

	private requireCurrentOperation(operation: ReturnType<ChatWidgetModel['captureOperation']>): void {
		this.assertAIEnabled();
		if (!this.isCurrentOperation(operation)) throw canceled();
	}

	private async ensureActiveSession(signal?: AbortSignal, forVoice = false): Promise<IActiveSessionThread> {
		this.assertWorkspaceSelected();
		if (this.selection.kind === 'session') return this.selection.active;
		if (this.requestHandler) throw canceled();
		const untitledSession = this.selection.session;
		return this.commitDraft(untitledSession, this.composerGeneration,
			() => this.sessionService.materializeUntitledSession(untitledSession.untitledSessionId, signal), forVoice);
	}

	private commitDraft(untitledSession: IUntitledChatSession, generation: number, resolve: () => Promise<IActiveSessionThread>, forVoice = false): Promise<IActiveSessionThread> {
		return commitChatSession({
			resolve,
			isCurrent: () => !this.isDisposed && this.composerGeneration === generation,
			adopt: created => {
				// Voice needs a durable Thread before listening, even though the composer is still empty.
				if (forVoice) this.voiceDraft = { id: untitledSession.untitledSessionId, generation };
				// Catalog notifications may create a durable pane before the create response.
				const composer = untitledSession.mode === 'chat' || this.sessionService.activeUntitledSession?.untitledSessionId === untitledSession.untitledSessionId
					? { untitledSessionId: untitledSession.untitledSessionId, generation, threadId: created.threadId }
					: undefined;
				this.materializingComposer = composer;
				this.adoptUntitledSession(untitledSession, created);
				return toDisposable(() => {
					if (this.materializingComposer === composer) this.materializingComposer = undefined;
				});
			},
			promote: created => this.sessionService.promoteUntitledSession(untitledSession.untitledSessionId, created),
			subscribe: created => this.subscribe(created),
		});
	}

	private assertWorkspaceSelected(): void {
		if (this.requiresWorkspaceSelection) {
			throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.code.workspaceRequired' }, 'Choose a project before sending.'));
		}
	}

	/** Keep this composer's choices when organization gives its draft a durable identity. */
	private adoptUntitledSession(untitledSession: IUntitledChatSession, created: IActiveSessionThread): void {
		const currentDraft = this.sessionService.untitledSessions.find(draft => draft.untitledSessionId === untitledSession.untitledSessionId) ?? untitledSession;
		const draftModel = this.readDraftModel(currentDraft);
		if (currentDraft.taskCommand) writePendingTaskCommand(this.storage, created, currentDraft.taskCommand);
		this.selection = { kind: 'session', active: created };
		this.observeSessionArtifacts();
		// The durable Session may authorize directory Skills absent from the untitled catalog.
		this._skillSelectors = [];
		void this.loadSkillSelectors();
		const approvalModes = new Map(this.selectedApprovalModes.get());
		const approvalMode = approvalModes.get(untitledSession.untitledSessionId);
		if (approvalMode) approvalModes.set(created.threadId, approvalMode);
		approvalModes.delete(untitledSession.untitledSessionId);
		this.selectedApprovalModes.set(approvalModes);
		this.selectedReasoningEfforts.set(created.threadId, { effort: draftModel.effort });
		this.threadModelSelection.select(created.threadId, draftModel.model ?? undefined);
	}

}

function draftReasoningEffort(draft: IUntitledChatSession): ModelReasoningEffort | undefined {
	return draft.reasoningEffortSelection === undefined ? draft.modelDefaults?.effort : draft.reasoningEffortSelection ?? undefined;
}

function activeTurn(thread: Thread | undefined): Turn | undefined {
	return [...(thread?.turns ?? [])].reverse().find(
		(turn) =>
			turn.status === 'created' ||
			turn.status === 'running' ||
			turn.status === 'waitingForApproval' ||
			turn.status === 'waitingForUserInput' ||
			turn.status === 'waitingForCapability' ||
			turn.status === 'cancelling',
	);
}

function isSteerableTurn(turn: Turn): boolean {
	return (turn.kind === 'coding' || turn.kind === 'review') && (turn.status === 'running' || turn.status === 'waitingForApproval' || turn.status === 'waitingForUserInput');
}

function missingDiscoveredContext(entry: ModelCatalogEntry): boolean {
	return entry.discovered === true && entry.contextWindow === null;
}

function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
	return left?.provider === right?.provider && left?.model === right?.model;
}

function cloneTranscriptEntry(entry: ThreadTranscriptEntry): ThreadTranscriptEntry {
	switch (entry.type) {
		case 'voiceTranscript': return { ...entry, transcript: { ...entry.transcript } };
		case 'skillLoad': return { ...entry, skill: { ...entry.skill } };
		case 'hookRun': return { ...entry, run: { ...entry.run, status: { ...entry.run.status } } };
		case 'item': return { ...entry, item: { ...entry.item } };
		case 'turnPlan': return { ...entry, plan: { explanation: entry.plan.explanation, steps: entry.plan.steps.map((step) => ({ ...step })) } };
		case 'turnError': return { ...entry, error: { ...entry.error } };
		case 'toolOutput': return { ...entry };
	}
}

/** Project effective changes from accepted turns. Repeated switches before sending collapse to the current folder. */
function withWorkspaceChanges(items: readonly IChatListItem[], turns: readonly Turn[], current: string | undefined): readonly IChatListItem[] {
	const changes = new Map<string | undefined, IChatListItem>();
	for (const [index, turn] of turns.entries()) {
		const next = turns[index + 1];
		const root = next ? next.directory?.root : current;
		if (root === turn.directory?.root) continue;
		changes.set(next?.turnId, {
			type: 'workspaceChange', id: 'workspace:' + turn.turnId, transient: false,
			text: root ?? localize({ bundle: 'ash.sessions', key: 'sessions.directory.removed' }, 'Working directory removed.'),
		});
	}
	if (!changes.size) return items;
	const result: IChatListItem[] = [];
	for (const item of items) {
		const turnId = item.requestSource?.turnId ?? item.feedbackSource?.turnId;
		const marker = turnId && changes.get(turnId);
		if (marker) {
			result.push(marker);
			changes.delete(turnId);
		}
		result.push(item);
	}
	const pending = changes.get(undefined);
	if (pending) result.push(pending);
	return result;
}

/** Stable IDs deduplicate speech and overlaps. Callers clone incoming entries only,
 * retaining the owned prefix without copying every previously loaded page. */
function mergeTranscriptEntries(older: readonly ThreadTranscriptEntry[], newer: readonly ThreadTranscriptEntry[]): ThreadTranscriptEntry[] {
	const entries = new Map(older.map(entry => [entry.entryId, entry]));
	for (const entry of newer) entries.set(entry.entryId, entry);
	return [...entries.values()];
}

function isTransientTranscriptEntry(entry: ThreadTranscriptEntry): boolean {
	return entry.type === 'toolOutput' || entry.type === 'item' && entry.transient;
}
