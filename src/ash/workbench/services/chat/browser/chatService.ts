import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { configuredChatToolScope } from '../common/chatToolScope.js';
import { ChatAIDisabledSettingId, ChatPreferredNameSettingId, preferredNameInput } from '../../../../platform/chat/common/chatSettings.js';
import type { AskInlineOptions, ChatAttachmentKind, ChatContextUsage, IChatRequestSubmittedEvent, IChatThreadActionEvent, RewriteChatRequestOptions, StartReviewOptions } from '../common/chatService.js';
import { getAcceptedChatRequest, isTaskSlashCommand } from '../common/chatService.js';
import type { AgentInteractionOffer, AgentInput, CommandInterpretation, ThreadRead, ThreadSnapshotHistory } from '../../../../platform/agentHost/common/agent.js';
import { localize } from '../../../../nls.js';
import { findLast } from '../../../../base/common/arraysFind.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Emitter } from '../../../../base/common/event.js';
import { canceled, onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IAppServerApi } from '../../../../platform/agentHost/common/appServerApi.js';
import { IAgentSessionService, IAgentThreadService, IAgentTurnService } from '../../../../platform/agentHost/common/agentService.js';
import { IAgentModelsService } from '../../../../platform/models/common/agentModels.js';
import { ITurnChangesApi } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import type { QueuedMessage, QueueMessageTarget, ModelRef, SessionId, ThreadId } from '../common/chatService.js';
import type { AdvisorConfig, ChatSubmissionOptions, ChatInteractionOfferChange, ConfigureAdvisorOptions, ConsultAdvisorOptions, CompactContextOptions, IChatService, InterruptTurnOptions, ResolveInteractionOptions, SlashCommandDefinition, StartTurnOptions, SteerTurnOptions, Thread, ThreadGoalUpdate, ThreadItem, ThreadSubscription, ThreadTranscriptEntry, ThreadTranscriptSnapshot, ThreadTranscriptUpdateEnvelope, ThreadUpdate, ThreadUpdateEnvelope } from '../common/chatService.js';
import type { TurnChangeDetails, TurnChangeSetSummary, TurnCommitSelection, TurnCommitPreview, TurnChangesUpdate } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import { parseChatToolSelection, type ResolvedChatContext } from '../common/chatContextService.js';
import type { ChatCheckpoint, RestoreChatCheckpointOptions } from '../common/chatService.js';
import type { ThreadChangesSummary, TurnChangeFileContents } from '../../../../platform/agentHost/common/agentTurnChanges.js';

interface SharedThreadSubscription {
	readonly generation: number;
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
	readonly owners: Set<object>;
	readonly pending: Set<Promise<ThreadSubscription>>;
	offer?: AgentInteractionOffer;
	offerExpiry?: ReturnType<typeof setTimeout>;
}
/** App Server-backed implementation of the frontend Chat service. */
export class ChatService extends Disposable implements IChatService {
	declare readonly _serviceBrand: undefined;
	private readonly submitted = this._register(new Emitter<IChatRequestSubmittedEvent>());
	readonly onDidSubmitRequest = this.submitted.event;
	private readonly threadAction = this._register(new Emitter<IChatThreadActionEvent>());
	readonly onDidRunThreadAction = this.threadAction.event;
	private readonly _onDidChangeInteractionOffer = this._register(new Emitter<ChatInteractionOfferChange>());
	readonly onDidChangeInteractionOffer = this._onDidChangeInteractionOffer.event;
	private readonly _onDidChangeSession = this._register(new Emitter<{ readonly sessionId: SessionId; readonly agentTreeChanged: boolean; }>());
	private readonly _onDidUpdateThread = this._register(new Emitter<ThreadUpdateEnvelope>());
	private readonly _onDidUpdateThreadTranscript = this._register(new Emitter<ThreadTranscriptUpdateEnvelope>());
	private readonly _onDidUpdateGoal = this._register(new Emitter<ThreadGoalUpdate>());
	private readonly _onDidBecomeReady = this._register(new Emitter<void>());
	private readonly _onDidUpdateTurnChanges = this._register(new Emitter<TurnChangesUpdate>());
	private readonly _onDidChangeQueue = this._register(new Emitter<Parameters<Parameters<IChatService['onDidChangeQueue']>[0]>[0]>());
	private readonly threadSubscriptions = new Map<string, SharedThreadSubscription>();

	readonly onDidChangeSession = this._onDidChangeSession.event;
	readonly onDidUpdateThread = this._onDidUpdateThread.event;
	readonly onDidUpdateThreadTranscript = this._onDidUpdateThreadTranscript.event;
	readonly onDidUpdateGoal = this._onDidUpdateGoal.event;
	readonly onDidBecomeReady = this._onDidBecomeReady.event;
	readonly onDidUpdateTurnChanges = this._onDidUpdateTurnChanges.event;
	readonly onDidChangeQueue = this._onDidChangeQueue.event;

	private connectionEpoch = 0;

	constructor(
		@IAgentModelsService private readonly modelApi: IAgentModelsService,
		@IAgentSessionService sessionApi: IAgentSessionService,
		@IAgentThreadService private readonly threadApi: IAgentThreadService,
		@IAgentTurnService private readonly turnApi: IAgentTurnService,
		@ITurnChangesApi private readonly turnChangesApi: ITurnChangesApi,
		@IAppServerApi private readonly appServerApi: IAppServerApi,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this._register(sessionApi.onDidChangeSession(event => this._onDidChangeSession.fire(event)));
		this._register(threadApi.onDidOfferInteraction(offer => this.acceptInteractionOffer(offer)));
		this._register(threadApi.onDidUpdateThread(event => {
			this.retireCommittedInteraction(event);
			this._onDidUpdateThread.fire(event);
		}));
		this._register(threadApi.onDidUpdateThreadTranscript(event => this._onDidUpdateThreadTranscript.fire(event)));
		this._register(turnApi.onDidChangeQueue(target => this._onDidChangeQueue.fire(target && {
			affectsQueue: (sessionId, threadId) => target.sessionId === sessionId && (target.threadId === undefined || target.threadId === threadId),
		})));
		this._register(threadApi.onDidUpdateGoal(event => this._onDidUpdateGoal.fire(event)));
		this._register(turnChangesApi.onDidChange(event => this._onDidUpdateTurnChanges.fire(event)));
		const connection = appServerApi.onConnectionState((state) => {
			this.connectionEpoch++;
			if (state !== 'ready') {
				// Backend subscriptions belong to the connection that created them.
				const subscriptions = [...this.threadSubscriptions.values()];
				this.threadSubscriptions.clear();
				for (const subscription of subscriptions) this.retireInteractionOffer(subscription);
				return;
			}
			for (const [key, subscription] of this.threadSubscriptions) {
				if (subscription.generation !== appServerApi.connectionGeneration) {
					this.threadSubscriptions.delete(key);
					this.retireInteractionOffer(subscription);
				}
			}
			this._onDidBecomeReady.fire();
		});
		this._register(toDisposable(() => connection.dispose()));
		this._register(toDisposable(() => {
			for (const [key, subscription] of this.threadSubscriptions) {
				this.retireInteractionOffer(subscription);
				subscription.owners.clear();
				void this.releaseThreadSubscription(key, subscription).catch(onUnexpectedError);
			}
		}));
	}

	getInteractionOffer(sessionId: SessionId, threadId: ThreadId): AgentInteractionOffer | undefined {
		const subscription = this.threadSubscriptions.get(JSON.stringify([sessionId, threadId]));
		if (!subscription || subscription.owners.size === 0 || subscription.generation !== this.appServerApi.connectionGeneration) return undefined;
		if (subscription.offer?.interaction.deadline && subscription.offer.interaction.deadline.expiresAtUnixMs <= Date.now()) this.retireInteractionOffer(subscription);
		return subscription.offer;
	}

	private acceptInteractionOffer(offer: AgentInteractionOffer): void {
		const subscription = this.threadSubscriptions.get(JSON.stringify([offer.sessionId, offer.threadId]));
		if (this.isDisposed || !subscription || subscription.owners.size === 0 || subscription.generation !== offer.connectionGeneration || offer.connectionGeneration !== this.appServerApi.connectionGeneration) return;
		if (offer.interaction.deadline && offer.interaction.deadline.expiresAtUnixMs <= Date.now()) return;
		// Opening a Thread can replay its Session's pending request. A response in flight
		// holds the original offer by identity. Changed terms must still replace it.
		if (subscription.offer && structuralEquals(subscription.offer, offer)) return;
		clearTimeout(subscription.offerExpiry);
		subscription.offer = offer;
		this.scheduleInteractionExpiry(subscription);
		this._onDidChangeInteractionOffer.fire({ sessionId: offer.sessionId, threadId: offer.threadId, offer });
	}

	private scheduleInteractionExpiry(subscription: SharedThreadSubscription): void {
		const expires = subscription.offer?.interaction.deadline?.expiresAtUnixMs;
		if (expires === undefined) return;
		// Long deadlines exceed the carrier timer range; recheck the absolute deadline each time.
		subscription.offerExpiry = setTimeout(() => {
			if (expires <= Date.now()) this.retireInteractionOffer(subscription);
			else this.scheduleInteractionExpiry(subscription);
		}, Math.min(2_147_483_647, Math.max(0, expires - Date.now())));
	}

	private retireInteractionOffer(subscription: SharedThreadSubscription): void {
		if (!subscription.offer) return;
		subscription.offer = undefined;
		clearTimeout(subscription.offerExpiry);
		subscription.offerExpiry = undefined;
		if (subscription.owners.size > 0) this._onDidChangeInteractionOffer.fire({ sessionId: subscription.sessionId, threadId: subscription.threadId });
	}

	private retireCommittedInteraction(update: ThreadUpdateEnvelope): void {
		if (update.update.type !== 'committed') return;
		const subscription = this.threadSubscriptions.get(JSON.stringify([update.sessionId, update.threadId]));
		const offer = subscription?.offer;
		if (!subscription || !offer) return;
		const event = update.update.event;
		switch (event.type) {
			case 'interactionResolved':
			case 'interactionCancelled':
				if (event.turnId === offer.turnId && event.requestId === offer.interaction.requestId) this.retireInteractionOffer(subscription);
				break;
			case 'turnCompleted':
			case 'turnFailed':
			case 'turnInterrupted':
				if (event.turnId === offer.turnId) this.retireInteractionOffer(subscription);
				break;
		}
	}

	async listSlashCommands(): Promise<readonly SlashCommandDefinition[]> {
		const commands = await this.appServerApi.getSlashCommands();
		const taskDescriptions: Readonly<Record<string, string>> = {
			ask: localize('chat.slash.ask', 'Answer a question without making changes'),
			plan: localize('chat.slash.plan', 'Investigate and propose a plan without making changes'),
			debug: localize('chat.slash.debug', 'Reproduce, diagnose, and fix a problem'),
			swarm: localize('chat.slash.swarm', 'Delegate independent work and verify the combined result'),
		};
		const definitions = commands.map(command => ({
			...command,
			description: Object.hasOwn(taskDescriptions, command.name) ? taskDescriptions[command.name] : command.description,
		}));
		if (this.threadApi.generateRecap && !definitions.some(command => command.name === 'recap')) {
			definitions.push({ name: 'recap', argumentMode: 'none', description: localize('chat.recap.commandDescription', 'Generate a recap of this session') });
		}
		return definitions;
	}

	async readCheckpoints(sessionId: SessionId, threadId: ThreadId): Promise<readonly ChatCheckpoint[]> {
		return this.threadApi.checkpoints({ sessionId, threadId });
	}

	async renameThread(sessionId: SessionId, threadId: ThreadId, title: string): Promise<void> {
		const epoch = this.connectionEpoch;
		await this.threadApi.rename({ sessionId, threadId, title, source: 'manual', commandId: generateUuid() });
		if (!this.isDisposed && epoch === this.connectionEpoch) this.threadAction.fire({ sessionId, threadId, action: 'renamed' });
	}

	async readHistoryState(sessionId: SessionId, threadId: ThreadId) {
		return this.threadApi.readHistoryState({ sessionId, threadId });
	}

	async rewriteRequest(options: RewriteChatRequestOptions): Promise<{ readonly sessionId: SessionId; readonly threadId: ThreadId; }> {
		this.assertAIEnabled();
		this.requireSubmissionOwner(options);
		const epoch = this.connectionEpoch;
		const { thread } = await this.readThread(options.sessionId, options.threadId);
		const turn = thread.turns.find(turn => turn.turnId === options.turnId);
		const request = turn && getAcceptedChatRequest(turn);
		if (!request || request.message.itemId !== options.itemId) {
			throw new Error(localize('chat.edit.unavailable', 'This request is no longer available for editing.'));
		}
		if (options.text === undefined) {
			const staleRetry = options.retryResponseId !== undefined && (turn !== thread.turns.at(-1)
				|| !turn || findLast(turn.items, item => item.type === 'agentMessage' && (item.phase == null || item.phase === 'final_answer'))?.itemId !== options.retryResponseId);
			if (staleRetry || thread.status !== 'active' || turn?.status !== 'completed' || turn.kind !== 'coding') {
				throw new Error(localize('chat.requestVersions.unavailable', 'This request is no longer available to run again.'));
			}
		}
		const input = request.input;
		if (options.text !== undefined) {
			const firstText = input.findIndex(item => item.type === 'text');
			input.splice(firstText, 1, ...messageInput(options.text, options.contexts));
		}
		applyPreferredName(input, this.configuration);
		applyToolScope(input, configuredChatToolScope(this.configuration));
		const commandInterpretation = options.text === undefined ? 'accepted'
			: isTaskSlashCommand(options.text) ? 'product' : options.commandInterpretation;
		if (this.isDisposed || epoch !== this.connectionEpoch) throw canceled();
		this.assertAIEnabled();
		this.requireSubmissionOwner(options);
		const result = await this.threadApi.rewrite({
			sessionId: options.sessionId, threadId: options.threadId, beforeTurnId: options.turnId,
			commandId: options.commandId, title: thread.title, input,
			...(commandInterpretation && { commandInterpretation }),
		}, options.signal);
		if (this.isDisposed || epoch !== this.connectionEpoch) throw canceled();
		return result;
	}

	async moveHistory(options: { readonly sessionId: SessionId; readonly threadId: ThreadId; readonly expectedSequence: number; readonly direction: 'undo' | 'redo'; }): Promise<void> {
		await this.threadApi.moveHistory({ ...options, commandId: generateUuid() });
	}

	async restoreCheckpoint(options: RestoreChatCheckpointOptions): Promise<{ readonly sessionId: SessionId; readonly threadId: ThreadId; }> {
		return this.threadApi.restoreMessage({ ...options, commandId: generateUuid() });
	}

	async readContextUsage(sessionId: SessionId, threadId: ThreadId): Promise<ChatContextUsage> {
		const { context } = await this.threadApi.readContext({ sessionId, threadId });
		return {
			estimatedTokens: context.estimatedTokens,
			contextWindow: context.allocation?.contextWindow,
			autoCompactAt: context.allocation?.autoCompactAt,
			model: context.model ?? undefined,
			latestRequestTokens: context.latestRequest?.usedTokens,
			categories: context.categories.map(({ category, tokens }) => ({ category, tokens })),
		};
	}

	async readThread(sessionId: SessionId, threadId: ThreadId, history?: ThreadSnapshotHistory): Promise<ThreadRead> {
		return this.threadApi.read({ sessionId, threadId, ...(history ? { history } : {}) });
	}

	async subscribeThread(sessionId: SessionId, threadId: ThreadId, afterSequence: number, owner: object, history?: ThreadSnapshotHistory): Promise<ThreadSubscription> {
		this.assertNotDisposed();
		const key = JSON.stringify([sessionId, threadId]);
		let subscription = this.threadSubscriptions.get(key);
		if (!subscription) {
			subscription = { generation: this.appServerApi.connectionGeneration, sessionId, threadId, owners: new Set(), pending: new Set() };
			this.threadSubscriptions.set(key, subscription);
		}
		subscription.owners.add(owner);
		const offeredBeforeSubscribe = subscription.offer;
		const pending = this.threadApi.subscribe({ sessionId, threadId, afterSequence, ...(history ? { history } : {}) });
		subscription.pending.add(pending);
		try {
			const result = await pending;
			if (this.isDisposed || subscription.generation !== this.appServerApi.connectionGeneration || this.threadSubscriptions.get(key) !== subscription) { throw canceled(); }
			// A notification arriving during this RPC can describe newer state than its snapshot.
			// Only an offer that predates the RPC can be retired by that snapshot.
			if (offeredBeforeSubscribe && subscription.offer === offeredBeforeSubscribe) {
				const turn = result.thread.turns.find(turn => turn.turnId === offeredBeforeSubscribe.turnId);
				// A waiting Turn can move to another request. An omitted Turn in a bounded window says nothing about its request.
				const offerRetired = turn
					? !['waitingForApproval', 'waitingForUserInput', 'waitingForCapability'].includes(turn.status)
					|| (turn.pendingInteraction != null && turn.pendingInteraction.requestId !== offeredBeforeSubscribe.interaction.requestId)
					: !result.history;
				if (offerRetired) this.retireInteractionOffer(subscription);
			}
			return result;
		} finally {
			subscription.pending.delete(pending);
		}
	}

	async unsubscribeThread(sessionId: SessionId, threadId: ThreadId, owner: object): Promise<void> {
		const key = JSON.stringify([sessionId, threadId]);
		const subscription = this.threadSubscriptions.get(key);
		if (!subscription || !subscription.owners.delete(owner) || subscription.owners.size > 0) return;
		// Hide authority immediately. Retain the still-open connection lease until release
		// settles so a same-connection reacquisition does not require a duplicate server offer.
		if (subscription.offer) this._onDidChangeInteractionOffer.fire({ sessionId, threadId });
		await this.releaseThreadSubscription(key, subscription);
	}

	private async releaseThreadSubscription(key: string, subscription: SharedThreadSubscription): Promise<void> {
		// A pane may close while subscribe is in flight. Release only after that request, and only if no other pane acquired it.
		await Promise.allSettled(subscription.pending);
		const state = await this.appServerApi.getConnectionState();
		if (subscription.owners.size > 0 || this.threadSubscriptions.get(key) !== subscription) return;
		this.threadSubscriptions.delete(key);
		this.retireInteractionOffer(subscription);
		if (state !== 'ready' || subscription.generation !== this.appServerApi.connectionGeneration) return;
		try {
			await this.threadApi.unsubscribe({ sessionId: subscription.sessionId, threadId: subscription.threadId });
		} catch (error) {
			// Window teardown can close the owning connection after the readiness check.
			// Disconnection already releases its subscriptions; active-connection failures still surface.
			if (subscription.generation === this.appServerApi.connectionGeneration && await this.appServerApi.getConnectionState() === 'ready') throw error;
		}
	}


	private requireSubmissionOwner(options: ChatSubmissionOptions & { readonly sessionId: SessionId; readonly threadId: ThreadId; }): void {
		if (options.signal?.aborted || options.source && (options.source.sessionId !== options.sessionId || options.source.threadId !== options.threadId)) throw canceled();
	}

	private notifySubmitted(
		{ sessionId, threadId, expectedSequence, text, contexts }: Pick<StartTurnOptions, 'sessionId' | 'threadId' | 'expectedSequence'> & Partial<Pick<StartTurnOptions, 'text' | 'contexts'>>,
		isNewSession = false, isNewChat = false,
	): void {
		const attachmentCounts: Partial<Record<ChatAttachmentKind, number>> = {};
		for (const context of contexts ?? []) {
			if (context.kind === 'toolSelection') continue;
			const kind = context.kind ?? context.localAttachment?.kind ?? (context.chatReference ? 'chat' : 'context');
			attachmentCounts[kind] = (attachmentCounts[kind] ?? 0) + 1;
		}
		this.submitted.fire({
			sessionId, threadId, requestSequence: expectedSequence, isNewSession, isNewChat: isNewSession || isNewChat,
			...(text !== undefined && { queryLength: text.length }), ...(contexts?.length && { attachmentCounts }),
		});
	}

	async startTurn(options: StartTurnOptions): Promise<void> {
		this.assertAIEnabled();
		this.requireSubmissionOwner(options);
		const epoch = this.connectionEpoch;
		const input = turnInput(options, this.configuration);
		await this.turnApi.start({ commandId: options.commandId ?? commandId('turn'), sessionId: options.sessionId, threadId: options.threadId, expectedSequence: options.expectedSequence, commandInterpretation: options.commandInterpretation, toolMode: options.toolMode, approvalMode: options.approvalMode, model: options.model, ...(options.modelRouting && { modelRouting: options.modelRouting }), reasoningEffort: options.reasoningEffort, input }, options.signal);
		if (!this.isDisposed && epoch === this.connectionEpoch) this.notifySubmitted(options, options.isNewSession, options.isNewChat);
	}

	async askInline(options: AskInlineOptions): ReturnType<IChatService['askInline']> {
		this.assertAIEnabled();
		this.requireSubmissionOwner(options);
		return this.turnApi.askInline({
			commandId: options.commandId ?? commandId('inlineQuestion'), sessionId: options.sessionId, threadId: options.threadId,
			sourceTurnId: options.sourceTurnId, followUpThreadId: options.followUpThreadId, selection: options.selection, approvalMode: options.approvalMode,
			model: options.model, modelRouting: options.modelRouting, reasoningEffort: options.reasoningEffort, input: turnInput(options, this.configuration),
		}, options.signal);
	}

	async startReview({ isNewSession = true, isNewChat, ...options }: StartReviewOptions): Promise<void> {
		this.assertAIEnabled();
		const epoch = this.connectionEpoch;
		await this.turnApi.startReview({ ...options, commandId: options.commandId ?? commandId('review') });
		if (!this.isDisposed && epoch === this.connectionEpoch) {
			this.notifySubmitted(options, isNewSession, isNewChat);
		}
	}

	async queueTurn(options: StartTurnOptions): Promise<void> {
		this.assertAIEnabled();
		this.requireSubmissionOwner(options);
		const epoch = this.connectionEpoch;
		const generation = this.appServerApi.connectionGeneration;
		await this.turnApi.enqueue({ commandId: options.commandId ?? commandId('queued-turn'), sessionId: options.sessionId, threadId: options.threadId, commandInterpretation: options.commandInterpretation, toolMode: options.toolMode, model: options.model, ...(options.modelRouting && { modelRouting: options.modelRouting }), reasoningEffort: options.reasoningEffort, input: turnInput(options, this.configuration), approvalMode: options.approvalMode }, options.signal);
		if (this.isDisposed || epoch !== this.connectionEpoch || generation !== this.appServerApi.connectionGeneration) throw canceled();
		this.notifySubmitted(options);
	}

	async readQueue(sessionId: SessionId, threadId: ThreadId): Promise<readonly QueuedMessage[]> {
		const result = await this.turnApi.listQueued({ sessionId, threadId });
		return result.messages.filter(message => message.status !== 'started' && message.status !== 'cancelled');
	}

	async getPendingRequests(sessionId: SessionId, threadId: ThreadId): Promise<readonly QueuedMessage[]> {
		return (await this.readQueue(sessionId, threadId)).filter(message => message.status !== 'delivering');
	}

	async pausePendingRequest(target: QueueMessageTarget) {
		this.assertAIEnabled();
		return this.turnApi.editQueued(target, { type: 'pause' });
	}

	async resumePendingRequest(target: QueueMessageTarget) {
		// Cancelling an editor restores already admitted work, including after AI is disabled.
		return this.turnApi.editQueued(target, { type: 'resume' });
	}

	async movePendingRequest(target: QueueMessageTarget, direction: 'up' | 'down') {
		this.assertAIEnabled();
		return this.turnApi.editQueued(target, { type: 'move', direction });
	}

	async editPendingRequest(target: QueueMessageTarget, text: string, queue?: import('../common/chatService.js').ChatRequestQueueKind, commandInterpretation?: CommandInterpretation) {
		this.assertAIEnabled();
		if (queue === 'queued') {
			return this.turnApi.editQueued(target, { type: 'replaceTextWithDelivery', text, delivery: { type: 'queued' } }, commandInterpretation);
		}
		if (queue === 'steering') {
			const thread = await this.readThread(target.sessionId, target.threadId, { type: 'latest', turnLimit: 1 });
			const active = thread.thread.turns.find(turn => ['created', 'running', 'waitingForApproval', 'waitingForUserInput', 'waitingForCapability', 'cancelling'].includes(turn.status));
			return this.turnApi.editQueued(target, { type: 'replaceTextWithDelivery', text, delivery: active ? { type: 'steering', turnId: active.turnId } : { type: 'queued' } }, commandInterpretation);
		}
		return this.turnApi.editQueued(target, { type: 'replaceText', text }, commandInterpretation);
	}

	async removePendingRequest(target: QueueMessageTarget) {
		return this.turnApi.cancelQueued(target);
	}

	async steerPendingRequest(target: QueueMessageTarget, turnId: string): Promise<void> {
		this.assertAIEnabled();
		await this.turnApi.editQueued(target, { type: 'send', turnId });
	}

	async sendPendingRequestImmediately(target: QueueMessageTarget, text?: string, commandInterpretation?: CommandInterpretation): Promise<void> {
		this.assertAIEnabled();
		const generation = this.connectionEpoch;
		const { thread } = await this.readThread(target.sessionId, target.threadId);
		const active = thread.turns.find(turn => ['created', 'running', 'waitingForApproval', 'waitingForUserInput', 'waitingForCapability', 'cancelling'].includes(turn.status));
		if (this.isDisposed || generation !== this.connectionEpoch) throw canceled();
		this.assertAIEnabled();
		// Keep identity, frozen input and FIFO ownership in Core. Promotion precedes
		// interruption so another queued message cannot claim the newly idle thread.
		await this.turnApi.editQueued(target, text === undefined ? { type: 'send' } : { type: 'replaceTextWithDelivery', text, delivery: { type: 'immediate' } }, commandInterpretation);
		if (!active) return;
		if (this.isDisposed || generation !== this.connectionEpoch) throw canceled();
		try {
			await this.interruptTurn({ sessionId: target.sessionId, threadId: target.threadId, turnId: active.turnId, expectedSequence: thread.sequence });
		} catch (error) {
			// Completion may race the exact-turn interrupt. Never stop a successor.
			if (this.isDisposed || generation !== this.connectionEpoch) throw error;
			const current = await this.readThread(target.sessionId, target.threadId);
			if (current.thread.turns.some(turn => turn.turnId === active.turnId && ['created', 'running', 'waitingForApproval', 'waitingForUserInput', 'waitingForCapability', 'cancelling'].includes(turn.status))) throw error;
		}
	}

	async configureAdvisor(options: ConfigureAdvisorOptions): Promise<void> {
		await this.threadApi.configureAdvisor({ commandId: commandId('advisor-config'), ...options });
	}

	async consultAdvisor(options: ConsultAdvisorOptions): Promise<void> {
		this.assertAIEnabled();
		const epoch = this.connectionEpoch;
		const { isNewSession, isNewChat, ...request } = options;
		await this.turnApi.consultAdvisor({ commandId: commandId('advisor-ask'), ...request });
		if (!this.isDisposed && epoch === this.connectionEpoch) this.notifySubmitted({ ...options, text: options.question }, isNewSession, isNewChat);
	}

	readAdvisorDefault(): Promise<AdvisorConfig | null> {
		return this.modelApi.readAdvisorDefault();
	}

	saveAdvisorDefault(advisor: AdvisorConfig | null): Promise<void> {
		return this.modelApi.setAdvisorDefault({ commandId: commandId('advisor-default'), advisor });
	}

	async setRecapPresence(sessionId: SessionId, threadId: ThreadId, surface: string, focused: boolean | null): Promise<void> {
		await this.threadApi.setRecapPresence?.({ sessionId, threadId, surface, focused, commandId: commandId('recap-presence') });
	}

	async generateActivityTitle(sessionId: SessionId, threadId: ThreadId, turnId: string, toolItemIds: readonly string[], locale: string) {
		this.assertAIEnabled();
		return this.threadApi.generateActivityTitle?.({ sessionId, threadId, turnId, toolItemIds, locale });
	}

	async generateRecap(sessionId: SessionId, threadId: ThreadId): Promise<string> {
		const recap = await this.threadApi.generateRecap?.({ sessionId, threadId, commandId: commandId('recap') });
		if (!recap) throw new Error(localize('chat.recap.unavailable', 'A recap is unavailable. Finish a turn and check the recap model in Agents settings.'));
		return recap;
	}

	async compactContext(options: CompactContextOptions): Promise<void> {
		this.assertAIEnabled();
		await this.turnApi.compact({
			commandId: commandId('compact'),
			sessionId: options.sessionId,
			threadId: options.threadId,
			expectedSequence: options.expectedSequence,
			retentionPrompt: options.retentionPrompt,
		});
	}

	async steerTurn(options: SteerTurnOptions): Promise<void> {
		this.assertAIEnabled();
		this.requireSubmissionOwner(options);
		const epoch = this.connectionEpoch;
		const input = messageInput(options.text, options.contexts);
		applyPreferredName(input, this.configuration);
		await this.turnApi.steer({
			commandId: options.commandId ?? commandId('steer'),
			sessionId: options.sessionId,
			threadId: options.threadId,
			turnId: options.turnId,
			expectedSequence: options.expectedSequence,
			input,
		}, options.signal);
		if (!this.isDisposed && epoch === this.connectionEpoch) this.notifySubmitted(options);
	}

	async interruptTurn(options: InterruptTurnOptions): Promise<void> {
		await this.turnApi.interrupt({ commandId: commandId('interrupt'), ...options });
	}

	private assertAIEnabled(): void {
		if (this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) {
			throw new Error(localize('chat.ai.disabled.message', 'AI features are disabled. Turn off Disable AI features in Settings to send messages.'));
		}
	}

	async resolveInteraction(options: ResolveInteractionOptions): Promise<void> {
		await this.turnApi.resolveInteraction({ commandId: commandId('interaction'), ...options, response: options.response });
	}

	async listTurnChanges(sessionId: SessionId, threadId: ThreadId): Promise<readonly TurnChangeSetSummary[]> {
		const result = await this.turnChangesApi.list({ sessionId, threadId });
		return result.changeSets;
	}

	async readThreadChanges(sessionId: SessionId, threadId: ThreadId): Promise<ThreadChangesSummary> {
		return this.turnChangesApi.summary({ sessionId, threadId });
	}

	async readThreadChangeFile(sessionId: SessionId, threadId: ThreadId, revision: string, repositoryId: string, path: string): Promise<TurnChangeFileContents> {
		return this.turnChangesApi.summaryFile({ sessionId, threadId, revision, repositoryId, path });
	}

	async readTurnChange(sessionId: SessionId, threadId: ThreadId, changeSetId: string): Promise<TurnChangeDetails> {
		return this.turnChangesApi.read({ sessionId, threadId, changeSetId });
	}

	async readTurnChangeFile(sessionId: SessionId, threadId: ThreadId, changeSetId: string, path: string) {
		return this.turnChangesApi.readFile({ sessionId, threadId, changeSetId, path });
	}

	async generateTurnChangeMessage(sessionId: SessionId, threadId: ThreadId, changeSetId: string, expectedRevision: number): Promise<readonly TurnChangeSetSummary[]> {
		this.assertAIEnabled();
		const result = await this.turnChangesApi.generateMessage({ commandId: commandId('turn-changes-message'), sessionId, threadId, changeSetId, expectedRevision });
		return result.changeSets;
	}

	async updateTurnChangeDraft(sessionId: SessionId, threadId: ThreadId, changeSetId: string, expectedRevision: number, message: string): Promise<readonly TurnChangeSetSummary[]> {
		const result = await this.turnChangesApi.updateDraft({ commandId: commandId('turn-changes-draft'), sessionId, threadId, changeSetId, expectedRevision, message });
		return result.changeSets;
	}

	async prepareTurnCommit(sessionId: SessionId, threadId: ThreadId, selections: readonly TurnCommitSelection[], message: string): Promise<TurnCommitPreview> {
		return this.turnChangesApi.prepareCommit({ commandId: commandId('turn-changes-prepare'), sessionId, threadId, selections, message });
	}

	async readTurnCommit(sessionId: SessionId, threadId: ThreadId, commitId: string): Promise<TurnCommitPreview> {
		return this.turnChangesApi.readCommit({ sessionId, threadId, commitId });
	}

	async readTurnCommitFile(sessionId: SessionId, threadId: ThreadId, commitId: string, path: string) {
		return this.turnChangesApi.readCommitFile({ sessionId, threadId, commitId, path });
	}

	async commitTurnChange(sessionId: SessionId, threadId: ThreadId, commitId: string): Promise<readonly TurnChangeSetSummary[]> {
		const api = this.turnChangesApi;
		this.threadAction.fire({ sessionId, threadId, action: 'commitInvoked' });
		const result = await api.commit({ commandId: commandId('turn-changes-commit'), sessionId, threadId, commitId });
		return result.changeSets;
	}

	async discardThreadChanges(sessionId: SessionId, threadId: ThreadId, expectedRevision: number): Promise<readonly TurnChangeSetSummary[]> {
		const result = await this.turnChangesApi.discardThread({ commandId: commandId('turn-changes-discard'), sessionId, threadId, expectedRevision, confirmed: true });
		return result.changeSets;
	}


}

function toContextInput(context: ResolvedChatContext): AgentInput {
	if (context.localAttachment) {
		return { type: 'localAttachment', ...context.localAttachment };
	}
	if (context.chatReference) {
		return { type: 'chatReference', name: context.name, ...context.chatReference };
	}
	if (context.kind === 'audio') { return { type: 'audio', url: context.content }; }
	if (context.kind === 'image') { return { type: 'image', url: context.content }; }
	if (context.kind === 'instruction') { return { type: 'instruction', path: context.content }; }
	if (context.kind === 'toolSelection') {
		return { type: 'toolSelection', disabled: parseChatToolSelection(context.content) };
	}
	return { type: 'context', name: context.name, content: context.content, ...(context.sourceUrl ? { sourceUrl: context.sourceUrl } : {}) };
}

function turnInput(options: Pick<StartTurnOptions, 'skills' | 'text' | 'contexts' | 'toolScope' | 'deepSearch'>, configuration: IConfigurationService): AgentInput[] {
	const input = messageInput(options.text, options.contexts);
	applyPreferredName(input, configuration);
	applyToolScope(input, configuredChatToolScope(configuration, options.toolScope), options.deepSearch);
	return [...(options.skills ?? []).map(skill => ({ type: 'skill' as const, skill })), ...input];
}

function applyPreferredName(input: AgentInput[], configuration: IConfigurationService): void {
	const name = configuration.getValue<string | undefined>(ChatPreferredNameSettingId)?.trim();
	if (name && input.length) input.unshift(preferredNameInput(name));
}

function applyToolScope(input: AgentInput[], scope: StartTurnOptions['toolScope'], deepSearch?: boolean): void {
	if (scope || deepSearch) {
		const index = input.findIndex(item => item.type === 'toolSelection');
		const previous = input[index];
		const disabled = previous?.type === 'toolSelection' ? previous.disabled : [];
		const scoped: AgentInput = {
			type: 'toolSelection', disabled: [...new Set([...disabled, ...(scope?.disabled ?? [])])],
			...(deepSearch && { deepSearch: true }),
			...(scope?.artifact && { artifact: scope.artifact }),
			...(scope?.allowed && { allowed: [...scope.allowed] }),
		};
		input.splice(index < 0 ? 0 : index, index < 0 ? 0 : 1, scoped);
	}
}

function messageInput(text: string, contexts: readonly ResolvedChatContext[] = []): AgentInput[] {
	// Contexts without a composer position, including older drafts, retain their prefix placement.
	const input = contexts.filter(context => !context.reference && !context.sourceUrl).map(toContextInput);
	const linked = contexts.filter(context => context.sourceUrl).map(toContextInput);
	const inline = contexts.filter(context => context.reference).sort((a, b) => a.reference!.start - b.reference!.start);
	let offset = 0;
	for (const context of inline) {
		const { start, end } = context.reference!;
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < offset || end <= start || end > text.length) {
			throw new Error(localize('chat.context.invalidReference', 'An attachment position no longer matches this message. Remove the attachment and add it again.'));
		}
		const before = text.slice(offset, start);
		// Core rejects empty text items. Preserve meaningful spans verbatim, but omit whitespace-only gaps.
		if (before.trim()) input.push({ type: 'text', text: before });
		// Linked context is shown before the message, regardless of its composer label position.
		if (!context.sourceUrl) input.push(toContextInput(context));
		offset = end;
	}
	const after = text.slice(offset);
	if (after.trim()) input.push({ type: 'text', text: after });
	return [...linked, ...input];
}

function commandId(kind: string): string { return `desktop-${kind}-${generateUuid()}`; }
