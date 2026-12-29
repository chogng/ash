import { RunOnceScheduler } from '../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ChatConfiguration, ChatNotificationMode } from '../../../../workbench/contrib/chat/common/constants.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { isInlineFollowUp, type IChat, type ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

type NotificationKind = 'needsInput' | 'completed' | 'failed';
type Occurrence =
	| { readonly kind: NotificationKind; readonly id: string; }
	| { readonly kind: 'resultReady'; readonly id: string; readonly summary: string; };
type NotificationState = { readonly current?: string; readonly ready?: string; };

function getOccurrence(session: ISession, chat: IChat, useSessionStatus: boolean): Occurrence | undefined {
	const thread = chat.management.get();
	if (thread?.status === 'working' && thread.readyResult) {
		return { kind: 'resultReady', id: JSON.stringify(['resultReady', thread.readyResult.turnId]), summary: thread.readyResult.summary };
	}
	const management = thread ?? (useSessionStatus ? session.management.get() : undefined);
	if (!management) return;
	let kind: NotificationKind;
	switch (management.status) {
		case 'needsInput': kind = 'needsInput'; break;
		case 'failed': kind = 'failed'; break;
		case 'readyForReview':
		case 'completed':
			if (chat.executionStatus.get() === 'queued' || chat.executionStatus.get() === 'running') return;
			kind = 'completed';
			break;
		default: return;
	}
	return { kind, id: JSON.stringify([kind, management.statusChangedAtUnixMs]) };
}

function notificationBody(occurrence: Occurrence): string {
	switch (occurrence.kind) {
		case 'resultReady': return occurrence.summary.trim().replace(/\s+/g, ' ');
		case 'needsInput': return localize({ bundle: 'ash.sessions', key: 'sessions.notification.needsInput' }, 'Your input is needed.');
		case 'failed': return localize({ bundle: 'ash.sessions', key: 'sessions.notification.failed' }, 'Session failed.');
		case 'completed': return localize({ bundle: 'ash.sessions', key: 'sessions.notification.completed' }, 'Session completed.');
	}
}

export class SessionsWindowNotifier extends Disposable {
	static readonly ID = 'workbench.contrib.sessionsWindowNotifier';
	private previous = new Map<string, NotificationState>();
	private readonly pending = this._register(new DisposableMap<string, DisposableStore>());

	constructor(
		@ISessionsManagementService private readonly catalog: ISessionsManagementService,
		@IHostService private readonly host: IHostService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
		@ILogService private readonly log: ILogService,
	) {
		super();
		this.update();
		this._register(catalog.onDidChange(() => this.update()));
	}

	private update(): void {
		if (this.catalog.state === 'error') {
			this.previous.clear();
			this.pending.clearAndDisposeAll();
			return;
		}
		if (this.catalog.state === 'loading') return;
		const previous = this.previous;
		const current = new Map<string, NotificationState>();
		this.previous = current;
		for (const session of this.catalog.sessions) {
			// Automation runs already have their own notification producer and result destination.
			if (session.isArchived.get() !== false || session.source === 'automation') continue;
			const chats = session.chats.get().filter(chat => chat.isArchived.get() === false && chat.origin.get().type !== 'agentSpawn' && !isInlineFollowUp(chat.origin.get()));
			for (const chat of chats) {
				const key = JSON.stringify([session.sessionId, chat.threadId]);
				const occurrence = getOccurrence(session, chat, chats.length === 1);
				const last = previous.get(key);
				// A confirmation may temporarily hide the ready result of the same Turn.
				current.set(key, { current: occurrence?.id, ready: occurrence?.kind === 'resultReady' ? occurrence.id : last?.ready });
				if (last?.current === occurrence?.id) continue;
				this.pending.deleteAndDispose(key);
				if (occurrence?.kind === 'resultReady' && last?.ready === occurrence.id) continue;
				if (occurrence && last && this.getMode(occurrence.kind) !== ChatNotificationMode.Off) {
					this.schedule(key, session, chat, occurrence);
				}
			}
		}
		for (const key of previous.keys()) {
			if (!current.has(key)) this.pending.deleteAndDispose(key);
		}
	}

	private getMode(kind: Occurrence['kind']): ChatNotificationMode {
		const setting = kind === 'needsInput' ? ChatConfiguration.NotifyWindowOnConfirmation : ChatConfiguration.NotifyWindowOnResponseReceived;
		return this.configuration.getValue<ChatNotificationMode>(setting) ?? ChatNotificationMode.WindowNotFocused;
	}

	private schedule(key: string, session: ISession, chat: IChat, occurrence: Occurrence): void {
		const lifetime = new DisposableStore();
		const token = cancelOnDispose(lifetime);
		const send = async (): Promise<void> => {
			try {
				const mode = this.getMode(occurrence.kind);
				if (mode === ChatNotificationMode.Off) return;
				const title = localize({ bundle: 'ash.sessions', key: 'sessions.notification.title' }, 'Session: {0}', chat.title.get()?.trim() || session.title.get());
				const result = await this.host.showToast({
					id: generateUuid(),
					dedupeKey: JSON.stringify([key, occurrence.id]),
					title: title.replace(/\s+/g, ' ').slice(0, 256),
					body: notificationBody(occurrence),
					onlyWhenUnfocused: mode === ChatNotificationMode.WindowNotFocused,
				}, token);
				if (result.clicked && !token.isCancellationRequested) {
					await this.navigation.openConversation(session.sessionId, chat.threadId);
				}
			} catch (error) {
				if (!token.isCancellationRequested) this.log.warn('[SessionsWindowNotifier] Toast failed', error);
			} finally {
				if (this.pending.get(key) === lifetime) this.pending.deleteAndDispose(key);
			}
		};
		// A queued follow-up can restart the conversation shortly after the previous response.
		const scheduler = lifetime.add(new RunOnceScheduler(() => { void send(); }, occurrence.kind === 'completed' ? 1500 : 0));
		this.pending.set(key, lifetime);
		scheduler.schedule();
	}
}
