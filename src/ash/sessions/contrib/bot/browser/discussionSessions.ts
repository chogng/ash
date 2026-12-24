import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorunWithStore, derived, observableFromEvent, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionsListModelService, type ISessionsListRecentItem } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { chatDraftStorageKey, hasNewChatDraftState, hasPendingChatDraft } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { botDraftId, discussionsTitle } from './bot.js';
import { conversationPrefix, roleConversation } from './botsViewState.js';
import { discussionDraftPrefix, IDiscussions, type Discussions } from './discussions.js';

export class DiscussionSessions extends Disposable {
	constructor(
		@IDiscussions discussions: Discussions,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@ISessionsListModelService list: ISessionsListModelService,
		@IContextKeyService contexts: IContextKeyService,
		@IStorageService storage: IStorageService,
		@ILogService log: ILogService,
	) {
		super();
		const code = observableFromEvent(this, contexts.onDidChangeContext, () => contexts.getValue(AgentWindowModeContext.key) === 'code');
		const ready = observableFromEvent(this, sessions.onDidChange, () => sessions.primaryCatalogReady);
		const roles = discussions.roles;
		this._register(autorunWithStore((reader, store) => {
			if (!code.read(reader)) return;
			if (discussions.channels) store.add(discussions.channels.watch());
			if (ready.read(reader)) void roles.refreshRoles().catch(error => log.warn('Could not load Bots', error));
		}));
		const changed = observableSignalFromEvent(this, discussions.onDidChange);
		const catalog = observableFromEvent(this, sessions.onDidChange, () => sessions.sessions);
		const draftPrefix = chatDraftStorageKey('untitled:' + botDraftId(''));
		const drafts = observableSignalFromEvent(this, listener => storage.onDidChangeValue(({ key }) => {
			if (key.startsWith(conversationPrefix) || key.startsWith(draftPrefix) || key.startsWith(discussionDraftPrefix)) listener(key);
		}));
		this._register(list.registerRecentItems(derived(reader => {
			if (!code.read(reader)) return [];
			changed.read(reader);
			const available = catalog.read(reader);
			drafts.read(reader);
			const active = discussions.active.read(reader);
			const rows: ISessionsListRecentItem[] = [];
			const actions = (id: string) => {
				const pinned = discussions.isPinned(id);
				const setPinned = (value: boolean) => discussions.update(id, { pinned: value });
				const label = pinned ? localize('sessions.discussions.unpin', 'Unpin') : localize('sessions.discussions.pin', 'Pin');
				return {
					pinned, setPinned, selected: id === active, open: () => discussions.open(id),
					getActions: () => [{
						id: 'sessions.discussions.pin', label, tooltip: label, enabled: true,
						icon: pinned ? Lxicon.pinFilled : Lxicon.pin, run: () => setPinned(!pinned),
					}],
				};
			};
			for (const bot of roles.entries.read(reader)) {
				const saved = roleConversation(available, storage, bot);
				const draftId = 'untitled:' + botDraftId(bot.id);
				const draft = !saved && (hasNewChatDraftState(storage, draftId) || hasPendingChatDraft(storage, draftId));
				if (!saved && !draft && !discussions.isPinned(bot.id) && active !== bot.id) continue;
				const openedAt = discussions.openedAt(bot.id) ?? 0;
				rows.push({
					mode: 'code', id: 'bot:' + bot.id, sessionId: saved?.session.sessionId, title: bot.title,
					description: draft ? localize('sessions.discussions.draft', 'Draft') : bot.description,
					sidebarIcon: bot.icon, createdAt: openedAt, updatedAt: openedAt, ...actions(bot.id),
				});
			}
			for (const room of discussions.entries) {
				const message = room.latest;
				const draft = discussions.draft(room.id).trim().slice(0, 120).replace(/\s+/gu, ' ');
				if (!message && !draft && !discussions.isPinned(room.id) && active !== room.id && room.channel && (room.direct || !room.memberIds)) continue;
				const sender = message?.bot ? discussions.title(message.bot) : message?.author;
				const text = message?.text.slice(0, 120).replace(/\s+/gu, ' ').trim();
				const preview = draft ? localize('sessions.discussions.draftText', 'Draft · {0}', draft)
					: room.direct || !text ? text : localize('sessions.discussions.preview', '{0}: {1}', sender, text);
				const unread = discussions.isUnread(room) ? localize('sessions.discussions.unread', 'Unread') : undefined;
				const createdAt = room.createdAt ?? discussions.history(room.id)[0]?.timestamp ?? message?.timestamp ?? discussions.openedAt(room.id) ?? 0;
				rows.push({
					mode: 'code', id: room.id, title: room.name, description: [preview || discussionsTitle.value, unread].filter(Boolean).join(', '),
					sidebarIcon: room.direct ? Lxicon.account : Lxicon.collab,
					status: unread ? { kind: 'static', icon: Lxicon.circleFilled, label: unread } : undefined,
					createdAt, updatedAt: message?.timestamp ?? createdAt, ...actions(room.id),
				});
			}
			return rows;
		})));
	}
}
