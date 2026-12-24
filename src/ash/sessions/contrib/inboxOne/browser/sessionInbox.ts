import { sidebarFooterActions } from '../../../browser/parts/sidebarFooter.js';
import { addDisposableListener, getWindow, h, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition, ContextViewFocusRestore, ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { equals } from '../../../../base/common/arrays.js';
import { findLast } from '../../../../base/common/arraysFind.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableFromEvent, observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IAgentSessionsService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { IInboxNotificationsService, InboxNotificationActionKind, InboxNotificationsSortMode, InboxTab, isPullRequestNotificationKind, type IInboxNotificationItem } from '../../../../workbench/contrib/sessions/common/inboxNotificationsService.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChatListCatalog } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import './media/sessionInbox.css';

const title = localize({ bundle: 'ash.sessions', key: 'sessions.inbox.title' }, 'Inbox');
const dismissedTitle = localize({ bundle: 'ash.sessions', key: 'sessions.inbox.dismissed' }, 'Dismissed Notifications');
const holdTitle = localize({ bundle: 'ash.sessions', key: 'sessions.inbox.onHold' }, 'Sessions on Hold');
const doneTitle = localize({ bundle: 'ash.sessions', key: 'sessions.inbox.done' }, 'Done Sessions');

type InboxView = 'attention' | 'dismissed' | InboxTab.OnHold | InboxTab.Done;
const viewTitles: Record<InboxView, string> = {
	attention: title,
	dismissed: dismissedTitle,
	[InboxTab.OnHold]: holdTitle,
	[InboxTab.Done]: doneTitle,
};

export interface ISessionInbox {
	showInbox(): void;
	createActionViewItem(action: IAction, options: ActionViewItemOptions): ActionViewItem;
}

export const ISessionInbox = createDecorator<ISessionInbox>('sessionInbox');

/** Projects conversations that need attention into the sidebar or Activity Bar footer. */
export class SessionInbox extends Disposable implements ISessionInbox {
	private button: Button | undefined;
	private readonly mode: IObservable<'chat' | 'code'>;
	private readonly opening = this._register(new MutableDisposable());
	private panel: HTMLElement | undefined;
	private readonly view = observableValue<InboxView>(this, 'attention');
	private renderedItems: readonly IInboxNotificationItem[] = [];

	constructor(
		@IAgentWorkbenchLayoutService private readonly layout: IAgentWorkbenchLayoutService,
		@IInboxNotificationsService private readonly inbox: IInboxNotificationsService,
		@IAgentSessionsService private readonly agentSessions: IAgentSessionsService,
		@IChatListCatalog private readonly chatCatalog: IChatListCatalog,
		@ISessionsService private readonly sessions: ISessionsService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IContextViewService private readonly contextViews: IContextViewService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		const sidebarVisible = observableFromEvent(this, layout.onDidChangePartVisibility, () => layout.isPartVisible('sidebar'));
		const modeKey = new Set([AgentWindowModeContext.key]);
		const mode = this.mode = observableFromEvent(this, listener => contextKeys.onDidChangeContext(event => {
			if (event.affectsSome(modeKey)) listener(event);
		}), () => contextKeys.getValue<AgentWindowMode>(AgentWindowModeContext.key) ?? 'chat');
		const attentionDemand = this._register(new MutableDisposable<IDisposable>());
		this._register(autorun(reader => {
			if (sidebarVisible.read(reader)) {
				// The footer still shows a live badge when the popover is closed.
				attentionDemand.value ??= this.inbox.acquireSessionAttention();
			} else {
				attentionDemand.clear();
			}
		}));
		this._register(autorun(reader => {
			const view = this.view.read(reader);
			const items = this.getItems(view, reader);
			const busy = view === 'attention' && this.inbox.isLoading.read(reader);
			if (this.panel) {
				if (this.panel.getAttribute('aria-busy') !== String(busy) || !equals(this.renderedItems, items, (left, right) =>
					left.id === right.id && left.title === right.title && left.description === right.description)) {
					this.render(this.panel, items, busy);
				}
			}
		}));
		this._register(autorun(reader => {
			mode.read(reader);
			sidebarVisible.read(reader);
			if (this.panel) this.contextViews.hide();
		}));
		this._register(toDisposable(() => { if (this.panel) this.contextViews.hide(); }));
	}

	showInbox(): void {
		if (this.panel) return;
		if (!this.layout.isPartVisible('sidebar')) this.layout.showPart('sidebar');
		if (this.layout.isPartVisible('sidebar')) this.show();
	}

	createActionViewItem(action: IAction, options: ActionViewItemOptions): ActionViewItem {
		return new InboxActionViewItem(action, options, button => this.attachButton(button));
	}

	private attachButton(button: Button): IDisposable {
		if (this.panel) this.contextViews.hide();
		this.button = button;
		const store = new DisposableStore();
		const element = button.element;
		element.setAttribute('aria-haspopup', 'dialog');
		element.setAttribute('aria-expanded', 'false');
		store.add(this.contextKeys.createScoped(element)).createKey('sessionsInboxFocused', true);
		const dot = h(element.ownerDocument, 'span', { className: 'ash-sessions-inbox-dot' });
		dot.setAttribute('aria-hidden', 'true');
		element.append(dot);
		store.add(button.onDidClick(() => {
			if (this.panel) this.contextViews.hide();
			else this.show();
		}));
		store.add(addDisposableListener(element, 'contextmenu', event => this.showOptions(event, element)));
		store.add(addDisposableListener(element, 'keydown', event => {
			if (isContextMenuKey(event)) this.showOptions(event, element);
		}));
		store.add(autorun(reader => {
			const count = this.inbox.attentionCount.read(reader);
			dot.hidden = count === 0;
			element.setAttribute('aria-label', count
				? localize({ bundle: 'ash.sessions', key: 'sessions.inbox.count' }, 'Inbox, sessions needing attention: {0}', count)
				: title);
		}));
		store.add(toDisposable(() => {
			// Menu refresh can mount the replacement before disposing the previous view.
			if (this.button !== button) return;
			if (this.panel) this.contextViews.hide();
			this.button = undefined;
		}));
		return store;
	}

	private show(view: InboxView = 'attention', focusId?: string): void {
		const trigger = this.button;
		if (this.panel) this.contextViews.hide();
		// Show Inbox remains available from the command palette when its button is hidden.
		const button = trigger?.element;
		const footer = button?.closest('.ash-sessions-sidebar-footer') ?? this.layout.mainContainer.querySelector('[data-part="sidebar"]');
		if (!footer) return;
		const inRail = !!button && footer.parentElement?.classList.contains('side') === true;
		const panel = h(footer.ownerDocument, 'section', { className: 'ash-sessions-inbox' });
		panel.classList.toggle('ash-sessions-inbox-rail', inRail);
		panel.setAttribute('role', 'dialog');
		panel.setAttribute('aria-label', viewTitles[view]);
		panel.tabIndex = -1;
		this.view.set(view, undefined);
		const items = this.getItems(view);
		const rows = this.render(panel, items, view === 'attention' && this.inbox.isLoading.get());
		const context = this.contextKeys.createScoped(panel);
		context.createKey('sessionsInboxFocused', true);
		const updateWidth = () => {
			const { width } = footer.getBoundingClientRect();
			panel.style.width = `calc(${width}px - 2 * (var(--ash-spacing-size120) + var(--ash-strokeThickness)))`;
		};
		const resizeFrame = new MutableDisposable();
		if (!inRail) updateWidth();
		const resize = !inRail ? observeResize(footer, () => {
			// Updating the dialog also resizes the shared ContextView.
			resizeFrame.value = scheduleAtNextAnimationFrame(getWindow(footer), updateWidth);
		}) : undefined;
		this.panel = panel;
		trigger?.focus();
		if (this.contextViews.show({
			// Center across the sidebar while keeping the vertical anchor on the button.
			anchor: inRail ? button : {
				get left() {
					const { left, width } = footer.getBoundingClientRect();
					return left + width / 2;
				},
				get top() { return button?.getBoundingClientRect().top ?? footer.getBoundingClientRect().bottom; },
				width: 0,
				get height() { return button?.getBoundingClientRect().height ?? 0; },
			},
			anchorPosition: inRail ? AnchorPosition.Below : AnchorPosition.Above,
			anchorAlignment: inRail ? AnchorAlignment.Right : AnchorAlignment.Center,
			anchorAxisAlignment: inRail ? AnchorAxisAlignment.Horizontal : undefined,
			content: panel,
			presentation: 'dialog',
			focusRestore: ContextViewFocusRestore.Previous,
			isTargetWithin: target => button?.contains(target) ?? false,
			onHide: () => {
				context.dispose();
				resize?.dispose();
				resizeFrame.dispose();
				this.panel = undefined;
				this.renderedItems = [];
				trigger?.toggleClassName('active', false);
				button?.setAttribute('aria-expanded', 'false');
			},
		})) {
			trigger?.toggleClassName('active', true);
			button?.setAttribute('aria-expanded', 'true');
			const focused = focusId === undefined ? undefined : rows[items.findIndex(item => item.id === focusId)];
			(focused ?? rows[0] ?? panel).focus();
		}
	}

	private render(panel: HTMLElement, items: readonly IInboxNotificationItem[], loading: boolean): HTMLButtonElement[] {
		this.renderedItems = items;
		panel.setAttribute('aria-busy', String(loading));
		const document = panel.ownerDocument;
		const view = this.view.get();
		const heading = h(document, 'h2', viewTitles[view]);
		const focused = panel.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.inboxEntry : undefined;
		const rows = items.map(item => {
			const row = h(document, 'button', { className: 'ash-sessions-inbox-row', properties: { type: 'button' } });
			row.dataset.inboxEntry = view === 'attention' && !isPullRequestNotificationKind(item.kind) ? item.chatResource?.toString() ?? item.id : item.id;
			row.append(h(document, 'span', item.title), h(document, 'span', { className: 'ash-sessions-inbox-status' }, item.description));
			row.onclick = () => {
				if (item.actions.some(action => action.primary && action.kind === InboxNotificationActionKind.OpenSession)) {
					void this.open(item, view).catch(onUnexpectedError);
				}
			};
			row.oncontextmenu = event => this.showItemActions(event, row, item);
			row.onkeydown = event => { if (isContextMenuKey(event)) this.showItemActions(event, row, item); };
			return row;
		});
		const empty = view === 'dismissed'
			? localize({ bundle: 'ash.sessions', key: 'sessions.inbox.noDismissed' }, 'No dismissed notifications.')
			: loading ? localize('sessions.empty.loading', 'Loading sessions')
				: view === 'attention' ? localize({ bundle: 'ash.sessions', key: 'sessions.inbox.empty' }, 'No sessions need your attention.')
					: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.noSessions' }, 'No sessions in this view.');
		panel.replaceChildren(heading, ...(rows.length ? rows : [h(document, 'p', empty)]));
		if (focused) (rows.find(row => row.dataset.inboxEntry === focused) ?? rows[0] ?? panel).focus();
		return rows;
	}

	private getItems(view: InboxView, reader?: IReader): readonly IInboxNotificationItem[] {
		if (view === 'dismissed') return this.inbox.dismissedNotifications.read(reader);
		const rows = this.inbox.sessionRows.read(reader);
		if (view !== 'attention') return rows.filter(row => row.tab === view);
		const attention = this.inbox.sessionAttention.read(reader);
		const notificationIds = new Set([...attention.values()].flatMap(entry => entry.notificationIds));
		const suppressed = new Set(rows.filter(row => row.tab === InboxTab.OnHold || row.tab === InboxTab.Done).map(row => row.id));
		return this.inbox.notifications.read(reader).filter(item =>
			notificationIds.has(item.id) && item.sessionResource && !suppressed.has(item.sessionResource.toString()));
	}

	private async open(item: IInboxNotificationItem, view: InboxView): Promise<void> {
		if (!item.chatResource || !this.getItems(view).some(entry => entry.id === item.id)) return;
		const projection = this.agentSessions.getSession(item.chatResource);
		const target = projection?.target;
		if (!projection || !target || !('sessionId' in target) || !target.threadId || projection.isArchived()) return;
		const chatMode = this.mode.get() === 'chat';
		const chatEntry = chatMode ? findLast(this.chatCatalog.sources.flatMap(source => source.snapshot.get().entries),
			entry => entry.sessionId === target.sessionId) : undefined;
		if (chatMode && !chatEntry) return;
		if (this.panel) this.contextViews.hide();
		const controller = new AbortController();
		const opening = this.opening.value = toDisposable(() => controller.abort());
		try {
			if (chatEntry) await chatEntry.open(controller.signal, target.threadId);
			else await this.sessions.openSession(target.sessionId, target.threadId, { reveal: 'code' });
		} finally {
			if (this.opening.value === opening) this.opening.clear();
		}
	}

	private showOptions(event: MouseEvent | KeyboardEvent, anchor: HTMLElement): void {
		const sort = this.inbox.sortMode.get();
		const sortActions = [
			[InboxNotificationsSortMode.Priority, localize({ bundle: 'ash.sessions', key: 'sessions.inbox.sortPriority' }, 'Sort by Priority')],
			[InboxNotificationsSortMode.Recency, localize({ bundle: 'ash.sessions', key: 'sessions.inbox.sortRecency' }, 'Sort by Recency')],
		] as const;
		const historyViews = ['dismissed', InboxTab.OnHold, InboxTab.Done] as const;
		this.showMenu(event, anchor, [
			...sortActions.map(([mode, label]) => ({
				id: mode, label, tooltip: '', enabled: true, checked: mode === sort,
				run: () => { this.inbox.setSortMode(mode); this.show(); },
			})),
			...historyViews.map(view => ({
				id: view, label: viewTitles[view], tooltip: '', enabled: this.getItems(view).length > 0,
				run: () => this.show(view),
			})),
			new Separator(), ...sidebarFooterActions(this.storage),
		]);
	}

	private showItemActions(event: MouseEvent | KeyboardEvent, row: HTMLElement, item: IInboxNotificationItem): void {
		const view = this.view.get();
		const session = this.inbox.sessionRows.get().find(row => row.id === item.sessionResource?.toString());
		const actions = item.actions.filter(action => view !== 'dismissed' || action.kind === InboxNotificationActionKind.OpenSession);
		const markDone = view === 'attention' && session?.actions.find(action => action.kind === InboxNotificationActionKind.MarkDone);
		const runTriage = (update: () => void): void => {
			const before = this.getItems(view);
			const index = before.findIndex(entry => entry.id === item.id);
			if (index < 0) {
				return;
			}
			update();
			// A session action can remove multiple notifications from either side of this row.
			const remaining = new Set(this.getItems('attention').map(entry => entry.id));
			const survives = (entry: IInboxNotificationItem): boolean => remaining.has(entry.id);
			const focus = before.slice(index).find(survives) ?? findLast(before.slice(0, index), survives);
			this.show('attention', focus?.id);
		};
		const open: IAction[] = [];
		const state: IAction[] = [];
		const dismiss: IAction[] = [];
		for (const action of [...actions, ...(markDone ? [markDone] : [])]) {
			const group = action.kind === InboxNotificationActionKind.OpenSession ? open
				: action.kind === InboxNotificationActionKind.Dismiss ? dismiss : state;
			group.push({
				id: action.id, label: action.label, tooltip: '', enabled: true,
				run: () => {
					if (action.kind === InboxNotificationActionKind.OpenSession) {
						return this.open(item, view);
					}
					if (action.kind === InboxNotificationActionKind.Dismiss) {
						runTriage(() => this.inbox.dismissNotification(item.id, item));
					} else if (session && action.kind === InboxNotificationActionKind.MarkDone) {
						runTriage(() => this.inbox.markSessionDone(session));
					}
				},
			});
		}
		if (session && (view === 'attention' || view === InboxTab.OnHold)) {
			const held = session.tab === InboxTab.OnHold;
			state.push({
				id: 'holdSession',
				label: held ? localize({ bundle: 'ash.sessions', key: 'sessions.inbox.resume' }, 'Resume Session')
					: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.hold' }, 'Put Session on Hold'),
				tooltip: '', enabled: true,
				run: () => runTriage(() => this.inbox.setSessionOnHold(session, !held)),
			});
		}
		this.showMenu(event, row, Separator.join(open, state, dismiss), { iconPlacement: 'none', autoSelectFirstItem: event.type === 'keydown' });
	}

	private showMenu(event: MouseEvent | KeyboardEvent, anchor: HTMLElement, actions: readonly IAction[], presentation: Pick<IContextMenuDelegate, 'iconPlacement' | 'autoSelectFirstItem'> = { autoSelectFirstItem: true }): void {
		event.preventDefault();
		event.stopPropagation();
		// The menu replaces the popover, so keep an anchor independent of its rows.
		const { left, bottom } = anchor.getBoundingClientRect();
		const targetWindow = getWindow(anchor);
		this.contextMenus.showContextMenu({
			getAnchor: () => ({ x: left, y: bottom, targetWindow }),
			getActions: () => actions,
			...presentation,
			onHide: (cancelled, reason) => {
				if (cancelled && reason === ContextViewHideReason.Escape) this.button?.focus();
			},
		});
	}
}

class InboxActionViewItem extends ActionViewItem {
	private button!: Button;

	constructor(action: IAction, options: ActionViewItemOptions, private readonly attachButton: (button: Button) => IDisposable) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		this.button = this.createButton(container, { label: this.action.label, icon: Lxicon.inbox, iconOnly: true, title: this.action.label });
		this.button.element.classList.add('ash-sessions-inbox-button');
		this._register(this.attachButton(this.button));
	}

	override focus(): void { this.button.focus(); }
	override setTabbable(tabbable: boolean): void { this.button.element.tabIndex = tabbable ? 0 : -1; }
}

function isContextMenuKey(event: KeyboardEvent): boolean {
	return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}
