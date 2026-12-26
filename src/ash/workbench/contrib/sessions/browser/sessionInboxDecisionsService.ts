import { raceCancellationError, TimeoutTimer } from '../../../../base/common/async.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { hash } from '../../../../base/common/hash.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, autorunWithStore, derived, observableFromEvent, observableSignalFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { agentDecisionErrorData } from '../../../../platform/agentHost/common/agentDecisions.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { IChatService } from '../../../services/chat/common/chatService.js';
import { type ISession, SessionStatus } from '../../../services/sessions/common/session.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { IInboxNotificationsService, InboxNotificationPriority } from '../common/inboxNotificationsService.js';
import { SESSIONS_LIST_INBOX_PRIORITIES_SETTING, SESSIONS_LIST_NEEDS_YOU_SETTING } from '../common/sessionConfig.js';
import { isInboxChat, isSameSessionInboxActivity } from '../common/sessionInbox.js';
import { buildInboxDecisionsRequest, getInboxPrioritiesFile, parseInboxFocusAreas, readInboxDecision, type IInboxFocusArea, type ISessionInboxDecision, type ISessionInboxDecisionsService } from '../common/sessionInboxDecisions.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionsListModelService } from './sessionsListModelService.js';

const hintKey = 'sessions.inboxDecisions.prioritiesHintDismissed';
const retryDelay = 300_000;
const historyTimeout = 15_000;
const decisionTimeout = 60_000;
const claimLifetime = historyTimeout + decisionTimeout + 15_000;

interface Answer extends ISessionInboxDecision {
	readonly activity?: string;
	readonly focusKey?: number;
}

interface Job {
	readonly session: ISession;
	readonly activity: string;
	readonly title: string;
	readonly needsYou: boolean;
	readonly areas: readonly IInboxFocusArea[];
	readonly focusKey?: number;
}

interface SharedState {
	answers: Map<string, Answer>;
	claim?: { owner: string; expires: number; };
}

// Keep the lease and answers in one atomic value. A peer can never observe a released
// lease before it sees the corresponding answer. No chat messages are persisted.
function decode(value: string | undefined): SharedState {
	const state: SharedState = { answers: new Map() };
	if (!value) return state;
	try {
		const data = JSON.parse(value);
		if (typeof data?.claim?.owner === 'string' && Number.isFinite(data.claim.expires)) state.claim = data.claim;
		if (Array.isArray(data?.answers)) {
			for (const pair of data.answers.slice(-200)) {
				if (!Array.isArray(pair)) continue;
				const [id, answer] = pair;
				if (typeof id === 'string' && typeof answer?.needsYou === 'boolean'
					&& (answer.activity === undefined || typeof answer.activity === 'string')
					&& (answer.focusKey === undefined || Number.isInteger(answer.focusKey))
					&& (answer.focusArea === undefined || typeof answer.focusArea === 'string')) state.answers.set(id, answer);
			}
		}
	} catch {
		// A malformed cache is treated as empty.
	}
	return state;
}

export function inboxPrioritiesFile(environment: IWorkbenchEnvironmentService): URI | undefined {
	if (!environment.userHome) return undefined;
	return getInboxPrioritiesFile(URI.joinPath(environment.userHome, '.copilot'));
}

export class SessionInboxDecisionsService extends Disposable implements ISessionInboxDecisionsService {
	declare readonly _serviceBrand: undefined;
	readonly decisions: IObservable<ReadonlyMap<string, ISessionInboxDecision>>;
	readonly hasPriorities: IObservable<boolean | undefined>;
	readonly prioritiesHintDismissed: IObservable<boolean>;

	private readonly areas = observableValue<readonly IInboxFocusArea[] | undefined>(this, undefined);
	private readonly jobs: IObservable<readonly Job[]>;
	private readonly key: string;
	private readonly busy = observableValue(this, false);
	private readonly wake = this._register(new TimeoutTimer());
	private readonly retryAt = new Map<string, number>();
	private readonly lifetime = new CancellationTokenSource();
	private pausedUntil = 0;

	constructor(
		@IAgentConnection private readonly host: IAgentConnection,
		@IConfigurationService configuration: IConfigurationService,
		@IChatEntitlementService entitlement: IChatEntitlementService,
		@IInboxNotificationsService inbox: IInboxNotificationsService,
		@ISessionsManagementService catalog: ISessionsManagementService,
		@ISessionsListModelService list: ISessionsListModelService,
		@IChatService private readonly chat: IChatService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@IWorkbenchEnvironmentService environment: IWorkbenchEnvironmentService,
		@IFileService files: IFileService,
	) {
		super();
		this._register(toDisposable(() => this.lifetime.dispose(true)));
		this.key = 'sessions.inboxDecisions.' + profiles.currentProfile.id;
		const stored = observableFromEvent(this, listener => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.APPLICATION && event.key === this.key) listener(event);
		}), () => decode(storage.get(this.key, StorageScope.APPLICATION)));
		this.prioritiesHintDismissed = observableFromEvent(this, listener => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === hintKey) listener(event);
		}), () => storage.getBoolean(hintKey, StorageScope.PROFILE, false));

		const hidden = observableFromEvent(this, entitlement.onDidChangeSentiment, () => entitlement.sentiment.hidden);
		const available = derived(reader => !hidden.read(reader) && !!host.askDecisions);
		const needsYou = observableConfigValue<boolean>(SESSIONS_LIST_NEEDS_YOU_SETTING, false, configuration);
		const priorities = observableConfigValue<boolean>(SESSIONS_LIST_INBOX_PRIORITIES_SETTING, false, configuration);
		this.hasPriorities = this.areas.map(areas => areas === undefined ? undefined : areas.length > 0);
		this._register(autorunWithStore((reader, store) => {
			this.areas.set(undefined, undefined);
			if (!available.read(reader) || !priorities.read(reader)) return;
			const file = inboxPrioritiesFile(environment);
			if (!file) return;
			let generation = 0;
			const reload = async () => {
				const current = ++generation;
				let areas: readonly IInboxFocusArea[] | undefined;
				try {
					const { bytes } = await files.readFileBytes(file, { size: 32 * 1024 });
					if (bytes.length <= 32 * 1024) areas = parseInboxFocusAreas(new TextDecoder().decode(bytes));
				} catch (error) {
					if (toFileSystemProviderErrorCode(error instanceof Error ? error : undefined) === FileSystemProviderErrorCode.FileNotFound) areas = [];
				}
				if (current === generation) this.areas.set(areas, undefined);
			};
			store.add(toDisposable(() => generation++));
			try {
				store.add(files.watch(dirname(file)));
			} catch (error) {
				if (!(error instanceof Error) || toFileSystemProviderErrorCode(error) !== FileSystemProviderErrorCode.FileNotFound) throw error;
			}
			store.add(files.onDidChangeFiles(event => { if (event.affects(file)) void reload(); }));
			void reload();
		}));

		const listingChanged = observableSignalFromEvent(this, list.onDidChange);
		const plan = derived(reader => {
			const decisions = new Map<string, ISessionInboxDecision>();
			const jobs: Job[] = [];
			if (!available.read(reader) || (!needsYou.read(reader) && !priorities.read(reader))) return { decisions, jobs };
			const areas = priorities.read(reader) ? this.areas.read(reader) ?? [] : [];
			const areasKey = areas.length ? hash(JSON.stringify(areas)) : undefined;
			const askForReply = needsYou.read(reader);
			listingChanged.read(reader);
			const answers = stored.read(reader).answers;
			const candidates = inbox.sessionRows.read(reader).flatMap(row => {
				const session = catalog.getSession(row.sessionId);
				if (!session || session.isArchived.read(reader) || !list.isSessionListed(session)) return [];
				const status = session.status.read(reader);
				if (status === SessionStatus.Untitled || row.inboxState?.kind === 'done' && row.inboxState.isHistoricalCompletion) return [];
				const canAsk = askForReply && !row.inboxState && status === SessionStatus.Completed && row.priority === InboxNotificationPriority.Later;
				return [{ row, session, canAsk, time: session.updatedAt.read(reader)?.getTime() ?? row.timestamp }];
			}).sort((a, b) => Number(b.row.active) - Number(a.row.active) || b.time - a.time);
			let remaining = 30;
			for (const [index, { row, session, canAsk }] of candidates.entries()) {
				const title = session.title.read(reader);
				const answer = answers.get(session.sessionId);
				const current = answer?.activity !== undefined && isSameSessionInboxActivity(answer.activity, row.activity);
				const focusKey = index < 30 && areasKey !== undefined ? hash([title, areasKey]) : undefined;
				if (answer) {
					const focusArea = areas.find(area => area.name === answer.focusArea)?.name;
					decisions.set(session.sessionId, { needsYou: canAsk && current && answer.needsYou, ...(focusArea ? { focusArea } : {}) });
				}
				const ask = canAsk && remaining-- > 0 && !current;
				const match = focusKey !== undefined && answer?.focusKey !== focusKey;
				if (ask || match) jobs.push({ session, title, activity: row.activity, needsYou: ask, areas: match ? areas : [], focusKey: match ? focusKey : undefined });
			}
			return { decisions, jobs };
		});
		this.decisions = plan.map(value => value.decisions);
		this.jobs = plan.map(value => value.jobs);

		const tick = observableValue(this, 0);
		this._register(autorun(reader => {
			available.read(reader);
			priorities.read(reader);
			needsYou.read(reader);
			this.pausedUntil = 0;
			tick.set(tick.get() + 1, undefined);
		}));
		this._register(autorun(reader => {
			tick.read(reader);
			this.wake.cancel();
			if (this.busy.read(reader) || !available.read(reader) || inbox.isLoading.read(reader)) return;
			const jobs = this.jobs.read(reader);
			if (!jobs.length) return;
			const now = Date.now();
			const blocked = Math.max(this.pausedUntil, stored.read(reader).claim?.expires ?? 0);
			const job = jobs.find(item => (this.retryAt.get(item.session.sessionId) ?? 0) <= now);
			if (blocked > now || !job) {
				const due = blocked > now ? blocked : Math.min(...jobs.map(item => this.retryAt.get(item.session.sessionId)!));
				this.wake.cancelAndSet(() => tick.set(tick.get() + 1, undefined), Math.min(0x7fffffff, due - now));
				return;
			}
			this.busy.set(true, undefined);
			void this.run(job).catch(() => { this.pausedUntil = Date.now() + retryDelay; }).finally(() => {
				if (!this.isDisposed) this.busy.set(false, undefined);
			});
		}));
	}

	dismissPrioritiesHint(): void {
		this.storage.store(hintKey, true, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private async save(expected: string | undefined, state: SharedState): Promise<boolean> {
		const value = JSON.stringify({ claim: state.claim, answers: [...state.answers].slice(-200) });
		if (this.storage.compareAndSwapApplicationSharedValue) {
			return this.storage.compareAndSwapApplicationSharedValue(this.key, expected, value);
		}
		if (this.storage.get(this.key, StorageScope.APPLICATION) !== expected) return false;
		this.storage.store(this.key, value, StorageScope.APPLICATION, StorageTarget.MACHINE);
		return true;
	}

	private async run(job: Job): Promise<void> {
		const id = job.session.sessionId;
		const raw = this.storage.get(this.key, StorageScope.APPLICATION);
		const state = decode(raw);
		if (state.claim && state.claim.expires > Date.now()) return;
		const claim = { owner: generateUuid(), expires: Date.now() + claimLifetime };
		if (!await this.save(raw, { ...state, claim })) {
			// Some hosts deliver the updated snapshot after reporting a lost comparison.
			if (this.storage.get(this.key, StorageScope.APPLICATION) === raw) this.pausedUntil = Date.now() + 1000;
			return;
		}
		let answer: Answer | undefined;
		const valid = () => !this.isDisposed && this.jobs.get().some(next =>
			next.session.sessionId === id && next.title === job.title && isSameSessionInboxActivity(next.activity, job.activity)
			&& next.needsYou === job.needsYou && next.focusKey === job.focusKey);
		try {
			if (!valid()) return;
			let lastMessage: string;
			try {
				lastMessage = await this.withTimeout(historyTimeout, () => this.lastMessage(job.session));
				this.retryAt.delete(id);
			} catch {
				this.retryAt.set(id, Date.now() + 60_000);
				return;
			}
			if (!valid() || Date.now() + decisionTimeout >= claim.expires) return;
			const request = buildInboxDecisionsRequest({ title: job.title, lastMessage }, job);
			let result: ISessionInboxDecision = { needsYou: false };
			if (request) {
				try {
					const response = await this.withTimeout(decisionTimeout, token => this.host.askDecisions!(request, token));
					result = readInboxDecision(response, job.areas);
				} catch (error) {
					const data = agentDecisionErrorData(error);
					if (data?.kind !== 'invalidRequest' && data?.kind !== 'tooLarge') {
						const delay = data?.retryAfterMs ?? (data?.kind === 'overloaded' ? 2000 : data?.kind === 'unauthenticated' ? 60_000
							: data?.kind === 'rateLimited' ? 30_000 : retryDelay);
						this.pausedUntil = Date.now() + Math.max(1000, delay);
						return;
					}
				}
			}
			if (!valid()) return;
			const previous = state.answers.get(id);
			answer = {
				needsYou: job.needsYou ? result.needsYou : previous?.needsYou ?? false,
				activity: job.needsYou ? job.activity : previous?.activity,
				focusKey: job.focusKey ?? previous?.focusKey,
				focusArea: job.areas.length ? result.focusArea : previous?.focusArea,
			};
		} finally {
			for (let attempt = 0; attempt < 3; attempt++) {
				const expected = this.storage.get(this.key, StorageScope.APPLICATION);
				const latest = decode(expected);
				if (latest.claim?.owner !== claim.owner) break;
				delete latest.claim;
				if (answer) {
					latest.answers.delete(id);
					latest.answers.set(id, answer);
				}
				if (await this.save(expected, latest)) break;
			}
		}
	}

	private async withTimeout<T>(ms: number, operation: (token: CancellationToken) => Promise<T>): Promise<T> {
		const cancel = new CancellationTokenSource(this.lifetime.token);
		const timer = new TimeoutTimer(() => cancel.cancel(), ms);
		try {
			return await raceCancellationError(operation(cancel.token), cancel.token);
		} finally {
			timer.dispose();
			cancel.dispose();
		}
	}

	private async lastMessage(session: ISession): Promise<string> {
		const latest = session.chats.get().filter(chat => isInboxChat(chat)).map(chat => ({
			chat, time: Math.max(chat.updatedAt.get()?.getTime() ?? 0, chat.management.get()?.statusChangedAtUnixMs ?? 0),
		})).sort((a, b) => b.time - a.time)[0]?.chat;
		if (!latest) return '';
		const { thread, transcript } = await this.chat.readThread(session.sessionId, latest.threadId, { type: 'latest', turnLimit: 1, previewToolResults: true });
		const turn = thread.turns.at(-1);
		if (!turn || turn.status !== 'completed') return '';
		for (let i = transcript.entries.length - 1; i >= 0; i--) {
			const entry = transcript.entries[i];
			if (entry.type === 'item' && entry.turnId === turn.turnId && !entry.transient && entry.item.type === 'agentMessage'
				&& (entry.item.phase == null || entry.item.phase === 'final_answer')) return entry.item.text.trim();
		}
		return '';
	}
}
