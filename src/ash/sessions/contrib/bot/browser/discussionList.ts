import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { InputBox, searchBoxOptions } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { findLast } from '../../../../base/common/arraysFind.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, autorunWithStore, observableSignalFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { renderChatMarkdownPlaintext } from '../../../../workbench/contrib/chat/browser/widget/chatMarkdownRichContent.js';
import { chatListItem } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { chatDraftStorageKey, hasNewChatDraftState, hasPendingChatDraft } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatService, type ThreadRead, type ThreadSnapshotHistory } from '../../../../workbench/services/chat/common/chatService.js';
import { botDraftId } from './bot.js';
import type { IBotItemAction } from './botActions.js';
import { DiscussionTree, type DiscussionItem } from './botList.js';
import { roleConversation } from './botsViewState.js';
import { IDiscussions, type Discussions } from './discussions.js';

/** A visible row reads only the history needed for its latest durable message. */
class BotMessagePreview extends Disposable {
	readonly text = observableValue<string | undefined>(this, undefined);
	readonly activity = observableValue<number>(this, 0);
	private revision = 0;
	private readonly refresh = this._register(new RunOnceScheduler(() => void this.load(), 100));

	constructor(readonly target: { readonly sessionId: string; readonly threadId: string; }, @IChatService private readonly chat: IChatService) {
		super();
		this._register(chat.onDidUpdateThread(event => {
			if (event.sessionId === target.sessionId && event.threadId === target.threadId && event.update.type === 'committed'
				&& ['itemCompleted', 'turnCompleted', 'turnFailed', 'turnInterrupted'].includes(event.update.event.type)) {
				this.activity.set(Date.now(), undefined);
				this.schedule();
			}
		}));
		this._register(chat.onDidBecomeReady(event => {
			if (!event || event.affectsSession(target.sessionId)) this.schedule();
		}));
		this.refresh.schedule(0);
	}

	updateActivity(activity: number | undefined): void {
		if (!activity || this.activity.get() >= activity) return;
		this.activity.set(activity, undefined);
		this.schedule();
	}

	private schedule(): void {
		this.revision++;
		this.refresh.schedule();
	}

	private async load(): Promise<void> {
		const revision = ++this.revision;
		const { sessionId, threadId } = this.target;
		const turnLimit = 3;
		let history: ThreadSnapshotHistory = { type: 'latest', turnLimit, previewToolResults: true };
		try {
			for (; ;) {
				const read = await this.chat.readThread(sessionId, threadId, history);
				if (this.isDisposed || revision !== this.revision) return;
				const { entries } = read.transcript;
				const message = lastConversationMessage(entries);
				if (message || !read.history?.hasOlderTurns || !read.history.oldestTurnId
					|| (history.type === 'before' && history.turnId === read.history.oldestTurnId)) {
					const text = message?.type === 'agentMessage'
						? renderChatMarkdownPlaintext(message.text.slice(0, 2048), true) : message?.text;
					this.text.set(text?.slice(0, 2048).replace(/\s+/gu, ' ').trim() || undefined);
					return;
				}
				history = { type: 'before', turnId: read.history.oldestTurnId, turnLimit, previewToolResults: true };
			}
		} catch {
			// Preview availability does not affect navigation to the conversation.
		}
	}
}

function lastConversationMessage(entries: ThreadRead['transcript']['entries']) {
	const entry = findLast(entries, entry => entry.type === 'item' && !entry.transient
		&& (entry.item.type === 'agentMessage' || entry.item.type === 'userMessage' || entry.item.type === 'userImage'
			|| entry.item.type === 'userImageAttachment' || entry.item.type === 'userAudioAttachment'));
	return entry?.type === 'item' ? chatListItem(entry.item) : undefined;
}

export class DiscussionList extends Disposable {
	private readonly search: InputBox;
	private readonly query = observableValue(this, '');
	constructor(
		container: HTMLElement, visible: IObservable<boolean>,
		runItemAction: (id: string, action: IBotItemAction, restoreFocus: () => void) => Promise<void>,
		@IDiscussions discussions: Discussions,
		@IInstantiationService instantiation: IInstantiationService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@ISessionsService sessionViews: ISessionsService,
		@IStorageService storage: IStorageService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		const bots = discussions.roles;
		const document = container.ownerDocument;
		const list = h(document, 'div', { className: 'ash-discussion-list' });
		container.append(list);
		const searchLabel = localize('sessions.discussions.search', 'Search members or Bots');
		const search = this.search = this._register(new InputBox(list, { ...searchBoxOptions(), type: 'search', placeholder: searchLabel, ariaLabel: searchLabel }));
		const query = this.query;
		this._register(addDisposableListener(search.inputElement, 'input', () => query.set(search.value.trim().toLocaleLowerCase(), undefined)));
		const open = (row: DiscussionItem) => {
			if (row.member) void discussions.openDirect(row.member).catch(error => notifications.error(toErrorMessage(error)));
			else discussions.open(row.id);
		};
		const first = this._register(instantiation.createInstance(DiscussionTree, list, visible, open, runItemAction));
		const second = this._register(instantiation.createInstance(DiscussionTree, list, visible, open, runItemAction));
		const empty = h(document, 'p', { className: 'ash-discussion-empty', attributes: { role: 'status' } });
		list.append(empty);
		let firstVisible = first;
		this._register(addDisposableListener(search.inputElement, 'keydown', event => {
			if (event.key === 'ArrowDown' && empty.hidden) { event.preventDefault(); firstVisible.focus(); }
			if (event.key === 'Escape' && search.value) {
				event.stopPropagation();
				search.value = '';
				query.set('', undefined);
			}
		}));
		const sessionsChanged = observableSignalFromEvent(this, sessions.onDidChange);
		const storageChanged = observableSignalFromEvent(this, listener => storage.onDidChangeValue(({ key }) => {
			if (key.startsWith('sessions.bots.') || key.startsWith(chatDraftStorageKey('')) || key.startsWith('sessions.discussions.draft.')) listener(key);
		}));
		const changed = observableSignalFromEvent(this, discussions.onDidChange);
		const previews = this._register(new DisposableMap<string, BotMessagePreview>());
		this._register(autorunWithStore((reader, store) => {
			if (visible.read(reader) && discussions.channels) store.add(discussions.channels.watch());
		}));
		this._register(autorun(reader => {
			if (!visible.read(reader)) { previews.clearAndDisposeAll(); return; }
			changed.read(reader);
			const contacts = discussions.contacts.read(reader);
			const active = bots.activeBot.read(reader);
			const entries = bots.entries.read(reader);
			const space = discussions.channels?.space;
			const label = localize('sessions.discussions.bots', 'Bots');
			const botRows = entries.map(bot => ({
				id: bot.id, label: bot.title, icon: bot.icon, avatar: bots.readAvatar(bot.id, reader) ?? bot.avatar,
			}));
			search.element.hidden = !contacts;
			empty.hidden = true;
			if (contacts) {
				const filter = query.read(reader);
				const matches = (name: string) => name.toLocaleLowerCase().includes(filter);
				const roles = botRows.filter((row, index) => matches(row.label) || matches(entries[index].agent.name));
				const people = space?.members.filter(m => m.id !== space.memberId && matches(m.name)).map(m => ({
					id: 'member:' + m.id, member: m.id, label: m.name, icon: Lxicon.account,
				})) ?? [];
				first.setItems(label, roles, active);
				second.setItems(localize('sessions.discussions.people', 'Space Members'), people, active);
				firstVisible = roles.length ? first : second;
				empty.hidden = !!(roles.length || people.length);
				empty.textContent = filter ? localize('sessions.discussions.noContacts', 'No matching contacts.') : localize('sessions.discussions.emptyContacts', 'Create a Bot or connect a discussion space.');
				return;
			}

			sessionsChanged.read(reader);
			storageChanged.read(reader);
			const rows: DiscussionItem[] = [];
			const draftLabel = localize('sessions.discussions.draft', 'Draft');
			const loaded = new Set<string>();
			for (const [index, bot] of entries.entries()) {
				const conversation = roleConversation(sessions.sessions, storage, bot);
				const draftId = conversation?.threadId ?? 'untitled:' + botDraftId(bot.id);
				const draft = hasNewChatDraftState(storage, draftId) || hasPendingChatDraft(storage, draftId);
				if (!conversation && !draft && !discussions.isPinned(bot.id)) continue;
				let preview: BotMessagePreview | undefined;
				let unread = false;
				if (conversation) {
					const { session, threadId } = conversation;
					loaded.add(bot.id);
					preview = previews.get(bot.id);
					if (!preview || preview.target.sessionId !== session.sessionId || preview.target.threadId !== threadId) {
						preview = instantiation.createInstance(BotMessagePreview, { sessionId: session.sessionId, threadId });
						previews.set(bot.id, preview);
					}
					const thread = session.chats.find(chat => chat.threadId === threadId);
					const updated = thread?.updatedAt?.getTime() ?? thread?.management?.statusChangedAtUnixMs;
					preview.updateActivity(updated);
					const viewed = sessionViews.getLastViewedAt(preview.target, reader);
					unread = bot.id !== active && !!updated && updated > (viewed ?? 0);
				}
				rows.push({ ...botRows[index], unread, activity: preview?.activity.read(reader), preview: draft ? draftLabel : preview?.text.read(reader) });
			}
			for (const [id] of previews) if (!loaded.has(id)) previews.deleteAndDispose(id);
			for (const room of discussions.entries) {
				const message = room.latest;
				const draft = discussions.draft(room.id).trim().slice(0, 120).replace(/\s+/gu, ' ');
				if (!message && !draft && !discussions.isPinned(room.id) && active !== room.id && room.channel && (room.direct || !room.memberIds)) continue;
				const sender = message?.bot ? discussions.title(message.bot) : message?.author;
				const text = message?.text.slice(0, 120).replace(/\s+/gu, ' ').trim();
				rows.push({
					id: room.id, label: room.name, icon: room.direct ? Lxicon.account : Lxicon.collab, activity: message?.timestamp,
					preview: draft ? localize('sessions.discussions.draftText', 'Draft · {0}', draft) : room.direct || !text ? text : localize('sessions.discussions.preview', '{0}: {1}', sender, text),
					unread: discussions.isUnread(room),
				});
			}
			rows.sort((a, b) => (b.activity ?? 0) - (a.activity ?? 0));
			if (!rows.length) {
				first.setItems(label, botRows.filter((row, index) => entries[index].agent.builtIn || row.id === active), active);
				second.setItems('', [], active);
				return;
			}
			const current = botRows.find(row => row.id === active);
			if (current && !rows.some(row => row.id === active) && discussions.chosen === active) rows.push(current);
			const pinned = rows.filter(row => discussions.isPinned(row.id));
			const recent = rows.filter(row => !discussions.isPinned(row.id));
			first.setItems(localize('sessions.discussions.pinned', 'Pinned'), pinned, active);
			second.setItems(localize('sessions.discussions.recent', 'Recent'), recent, active);
			// A channel snapshot can arrive before the Bot catalog restores its conversations.
			if (bots.target && !rows.some(row => row.id === active) && !discussions.chosen) {
				const target = (pinned[0] ?? recent[0]).id;
				queueMicrotask(() => {
					if (!this.isDisposed && visible.get() && !discussions.contacts.get() && !discussions.chosen && bots.activeBot.get() === active
						&& (discussions.find(target) || bots.entries.get().some(bot => bot.id === target))) discussions.open(target);
				});
			}
		}));
	}

	focusSearch(): void {
		this.query.set('', undefined);
		this.search.value = '';
		this.search.focus();
	}
}
