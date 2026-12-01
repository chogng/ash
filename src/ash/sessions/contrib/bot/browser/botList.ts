import { h } from '../../../../base/browser/dom.js';
import { findLast } from '../../../../base/common/arraysFind.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, autorunWithStore, observableSignalFromEvent, observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultListStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { renderChatMarkdownPlaintext } from '../../../../workbench/contrib/chat/browser/widget/chatMarkdownRichContent.js';
import { chatListItem, chatTranscriptListItems } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { IChatService, type ThreadRead, type ThreadSnapshotHistory } from '../../../../workbench/services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import { showBotItemMenu, type IBotItemAction } from './botActions.js';
import { renderBotAvatar } from './botAvatar.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { botsTitle, type IBotThread } from './botRegistry.js';
import { activeCodeThread, IBotsViewState, type BotsViewState, roleConversation, userBotId } from './botsViewState.js';

type BotTreeItem =
	| { readonly kind: 'bot'; readonly id: string; readonly label: string; readonly icon: Icon; readonly avatar?: string; readonly preview?: string; }
	| { readonly kind: 'thread'; readonly id: string; readonly botId: string; readonly thread: IBotThread; };

function treeItemLabel(item: BotTreeItem): string {
	return item.kind === 'bot' ? item.label : item.thread.label;
}

/** A visible row reads only the history needed for its latest durable message. */
class BotMessagePreview extends Disposable {
	readonly text = observableValue<string | undefined>(this, undefined);
	private activity: number | undefined;
	private revision = 0;
	private readonly refresh = this._register(new RunOnceScheduler(() => void this.load(), 100));

	constructor(readonly target: { readonly sessionId: string; readonly threadId: string; }, private readonly advisor: boolean, @IChatService private readonly chat: IChatService) {
		super();
		this._register(chat.onDidUpdateThread(event => {
			if (event.sessionId === target.sessionId && event.threadId === target.threadId && event.update.type === 'committed'
				&& ['itemCompleted', 'turnCompleted', 'turnFailed', 'turnInterrupted'].includes(event.update.event.type)) this.schedule();
		}));
		this._register(chat.onDidBecomeReady(event => {
			if (!event || event.affectsSession(target.sessionId)) this.schedule();
		}));
		this.refresh.schedule(0);
	}

	updateActivity(activity: number | undefined): void {
		if (this.activity === activity) return;
		this.activity = activity;
		this.schedule();
	}

	private schedule(): void {
		this.revision++;
		this.refresh.schedule();
	}

	private async load(): Promise<void> {
		const revision = ++this.revision;
		const { sessionId, threadId } = this.target;
		const turnLimit = this.advisor ? 20 : 3;
		let history: ThreadSnapshotHistory = { type: 'latest', turnLimit, previewToolResults: true };
		try {
			for (; ;) {
				const read = await this.chat.readThread(sessionId, threadId, history);
				if (this.isDisposed || revision !== this.revision) return;
				const { entries } = read.transcript;
				const message = this.advisor
					? findLast(chatTranscriptListItems(entries, undefined, read.thread.turns), item => item.type === 'advisor' && !item.transient)
					: lastConversationMessage(entries);
				if (message || this.advisor || !read.history?.hasOlderTurns || !read.history.oldestTurnId
					|| (history.type === 'before' && history.turnId === read.history.oldestTurnId)) {
					const text = message?.type === 'agentMessage' || message?.type === 'advisor'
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

function threadNodeId(botId: string, { session, threadId }: IActiveSessionThread): string {
	return JSON.stringify([botId, session.sessionId, threadId]);
}

export class BotList extends Disposable {
	constructor(
		container: HTMLElement, visible: IObservable<boolean>,
		runItemAction: (id: string, action: IBotItemAction, restoreFocus: () => void) => Promise<void>,
		@IBotsViewState bots: BotsViewState,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contexts: IContextKeyService,
		@IInstantiationService instantiation: IInstantiationService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IStorageService storage: IStorageService,
	) {
		super();
		const document = container.ownerDocument;
		const previewLoads = this._register(new DisposableMap<string, BotMessagePreview>());
		const previews = observableValue<ReadonlyMap<string, BotMessagePreview>>(this, new Map());
		const sessionsChanged = observableSignalFromEvent(this, sessions.onDidChange);
		const storageChanged = observableSignalFromEvent(this, storage.onDidChangeValue);
		this._register(autorun(reader => {
			const next = new Map<string, BotMessagePreview>();
			const addPreview = (id: string, { session, threadId }: IActiveSessionThread): void => {
				let preview = previewLoads.get(id);
				if (preview?.target.sessionId !== session.sessionId || preview.target.threadId !== threadId) {
					preview = instantiation.createInstance(BotMessagePreview, { sessionId: session.sessionId, threadId }, id === 'advisor');
					previewLoads.set(id, preview);
				}
				preview.updateActivity(session.chats.find(chat => chat.threadId === threadId)?.updatedAt?.getTime());
				next.set(id, preview);
			};
			if (visible.read(reader)) {
				sessionsChanged.read(reader);
				storageChanged.read(reader);
				for (const bot of bots.groups) {
					const thread = bot.navigation?.preview.read(reader);
					if (thread) addPreview(bot.id, thread);
				}
				const active = activeCodeThread(sessions);
				if (active) addPreview('advisor', active);
				for (const bot of bots.entries.read(reader)) {
					if (!bot.agent) continue;
					const conversation = roleConversation(sessions.sessions, storage, bot);
					if (conversation) addPreview(bot.id, conversation);
				}
			}
			for (const [id] of previewLoads) {
				if (!next.has(id)) previewLoads.deleteAndDispose(id);
			}
			const previous = previews.get();
			if (previous.size !== next.size || [...next].some(([id, preview]) => previous.get(id) !== preview)) previews.set(next);
		}));
		const tree = this._register(new WorkbenchObjectTree<BotTreeItem>(container, {
			configurationService: configuration,
			ariaLabel: botsTitle.value,
			styles: {
				...defaultListStyles,
				listHoverBackground: 'var(--ash-sessions-sidebar-hover-background)',
				listActiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listInactiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listActiveSelectionForeground: 'var(--ash-foreground)',
			},
			scrolling: 'external',
			indent: 24,
			multipleSelectionSupport: false,
			expandOnlyOnTwistieClick: false,
			expandOnDoubleClick: false,
			modelOptions: { identityProvider: { getId: item => item.id } },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: treeItemLabel },
			accessibilityProvider: {
				getAriaLabel: item => {
					const label = treeItemLabel(item);
					const detail = item.kind === 'thread' ? item.thread.detail : item.preview;
					return detail ? `${label}, ${detail}` : label;
				},
			},
			getHeight: item => item.kind === 'bot' ? 64 : 40,
			renderElement: item => {
				const label = h(document, 'span', { className: 'ash-bots-tree-label' }, treeItemLabel(item));
				if (item.kind === 'bot') {
					const leading = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
					renderBotAvatar(leading, item.avatar, item.icon);
					const labels = h(document, 'div', { className: 'ash-bots-tree-labels' }, label);
					if (item.preview) labels.append(h(document, 'span', { className: 'ash-bots-message-preview', properties: { title: item.preview } }, item.preview));
					return h(document, 'div', { className: 'ash-bots-tree-group' }, leading, labels);
				}
				const detail = h(document, 'span', { className: 'ash-bots-thread-detail', attributes: { 'aria-hidden': 'true' } }, item.thread.detail);
				return h(document, 'span', { className: 'ash-bots-tree-thread' }, label, detail);
			},
		}));
		tree.domNode.classList.add('ash-bots-tree');

		const menuContext = this._register(contexts.createScoped(tree.element));
		this._register(autorunWithStore((reader, store) => {
			if (!visible.read(reader)) return;
			const token = cancelOnDispose(store);
			store.add(tree.onContextMenu(({ element, anchor, browserEvent }) => {
				if (element?.kind !== 'bot') return;
				const bot = bots.entries.get().find(entry => entry.id === element.id);
				if (!bot) return;
				browserEvent.preventDefault();
				browserEvent.stopPropagation();
				const row = document.getElementById(tree.element.getAttribute('aria-activedescendant') ?? '');
				const group = row?.querySelector<HTMLElement>('.ash-bots-tree-group');
				const restoreFocus = () => {
					if (token.isCancellationRequested) return;
					const target = tree.isCollapsed(bot.id) === undefined ? bots.activeBot.get() : bot.id;
					if (tree.isCollapsed(target) !== undefined) tree.setFocus(target);
					tree.domFocus();
				};
				instantiation.invokeFunction(services => showBotItemMenu(services, menuContext, bot, async action => {
					if (!token.isCancellationRequested) await runItemAction(bot.id, action, restoreFocus);
				}, {
					getAnchor: () => anchor, menuTarget: group ? { element: group } : undefined, cancellationToken: token,
					onHide: (cancelled, reason) => { if (cancelled && (reason === undefined || reason === ContextViewHideReason.Escape)) restoreFocus(); },
				}));
			}));
		}));

		const syncSelection = (reader?: IReader): void => {
			// Focus can move through the tree before the user opens a conversation.
			const active = bots.activeBot.read(reader);
			const navigation = bots.groups.find(bot => bot.id === active)?.navigation;
			const thread = navigation?.selection.read(reader);
			const childId = thread && tree.isCollapsed(active) === false ? threadNodeId(active, thread) : undefined;
			const selected = childId && tree.isCollapsed(childId) !== undefined ? childId : active;
			tree.setSelection(tree.isCollapsed(selected) === undefined ? [] : [selected]);
		};
		const open = (item: BotTreeItem): void => {
			if (item.kind === 'thread') {
				bots.groups.find(bot => bot.id === item.botId)?.navigation?.select(item.thread);
				bots.activeBot.set(item.botId, undefined);
			} else {
				bots.activeBot.set(item.id, undefined);
			}
		};
		this._register(tree.onDidChangeCollapseState(() => syncSelection()));
		this._register(tree.onDidAccept(({ element, node }) => {
			open(element);
			if (element.kind === 'bot' && node.collapsible) tree.toggleCollapsed(element.id);
		}));
		this._register(tree.onPointer(({ element, browserEvent }) => {
			if (browserEvent.button === 0) open(element);
		}));
		this._register(tree.onDidChangeSelection(({ browserEvent }) => {
			if (browserEvent) syncSelection();
		}));
		this._register(autorun(reader => {
			const messages = previews.read(reader);
			const botItem = (id: string, label: string, icon: Icon, fallback?: string): BotTreeItem => ({
				kind: 'bot', id, label, icon, avatar: bots.readAvatar(id, reader) ?? fallback, preview: messages.get(id)?.text.read(reader),
			});
			const personalBots = bots.userBots.read(reader)
				.map(role => ({ element: botItem(userBotId(role.name), role.name, Lxicon.bot) }));
			const groups = bots.groups.map(bot => {
				const element = botItem(bot.id, bot.title, bot.icon, bot.avatar);
				if (bot.navigation) {
					return {
						element,
						children: bot.navigation.threads.read(reader).map((thread): { element: BotTreeItem; } => ({
							element: { kind: 'thread', id: threadNodeId(bot.id, thread), botId: bot.id, thread },
						})),
					};
				}
				return bot.id === 'user' ? { element, children: personalBots } : { element };
			});
			const active = bots.activeBot.read(reader);
			tree.setChildren(groups);
			if (!tree.focus) tree.setFocus(tree.isCollapsed(active) !== undefined ? active : bots.defaultBot);
			syncSelection(reader);
		}));
	}
}
