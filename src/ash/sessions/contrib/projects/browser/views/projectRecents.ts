import type { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { addDisposableListener, getWindow, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { ContextViewHideReason } from '../../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { ToolBarPresentation } from '../../../../../base/browser/ui/toolbar/toolbar.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { cancelOnDispose, CancellationToken } from '../../../../../base/common/cancellation.js';
import { formatTimeAgo } from '../../../../../base/common/date.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, type IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun } from '../../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../../nls.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { SessionStatusIcon } from '../../../../../workbench/contrib/sessions/browser/sessionStatusIcon.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { conversationMenuActions, conversationMenuPresentation } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { ISessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { IChatWorkspaceListModel } from '../../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import type { SessionsCatalogRow } from '../../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import { sessionNameLabel, validateSessionName } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { sessionListProjectActions } from '../../../../../workbench/contrib/sessions/browser/views/sessionProjectActions.js';
import { IProjectDialogService } from '../projectDialogService.js';
import './recentChats.css';

interface RecentChatRow {
	readonly element: HTMLElement;
	readonly button: HTMLButtonElement;
	readonly heading: HTMLElement;
	readonly toolbarPresentation?: ToolBarPresentation;
	update(row: SessionsCatalogRow): void;
}

export type RecentChatRenderer = (initial: SessionsCatalogRow, time: HTMLTimeElement, onOpen: () => void, store: DisposableStore) => RecentChatRow;

interface RecentItem extends IDisposable {
	readonly element: HTMLElement;
	update(row: SessionsCatalogRow): void;
	updateTime(now: number): void;
}

export class ProjectRecents extends Disposable {
	constructor(
		parent: HTMLElement, id: string,
		@IChatWorkspaceListModel chats: IChatWorkspaceListModel,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = parent.ownerDocument;
		const label = localize('sessions.list.recents', 'Recents');
		const section = h(document, 'section', { className: 'ash-projects-recents', attributes: { 'aria-label': label } },
			h(document, 'h2', {}, label));
		parent.append(section);
		const items = h(document, 'div');
		section.append(items);
		const render: RecentChatRenderer = (_initial, time, onOpen, store) => {
			const item = h(document, 'div', { className: 'ash-project-recent' });
			store.add(toDisposable(() => item.remove()));
			const icon = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
			const status = store.add(instantiation.createInstance(SessionStatusIcon, icon));
			const title = h(document, 'span', { className: 'ash-project-recent-title' });
			const button = h(document, 'button', { properties: { type: 'button' } }, title);
			store.add(addDisposableListener(button, 'click', onOpen));
			const heading = h(document, 'div', { className: 'ash-project-recent-heading' }, icon, button);
			item.append(heading, time);
			return {
				element: item, button, heading,
				update(row) {
					title.textContent = row.title;
					status.setStatus(row.status);
				},
			};
		};
		const list = this._register(instantiation.createInstance(RecentChats, items, render));
		const moreButton = this._register(new MutableDisposable<Button>());
		this._register(autorun(reader => {
			const project = chats.snapshot.read(reader).sections.flatMap(section => section.projects).find(project => project.key === id);
			const more = project?.history ?? (project?.loadMore ? {
				label: localize({ bundle: 'ash.sessions', key: 'sessions.list.moreChats' }, 'Load more chats'), action: project.loadMore,
			} : undefined);
			section.hidden = !project?.rows.length && !more;
			list.setRows(project?.rows ?? []);
			moreButton.value = more ? new Button(section, { ...defaultButtonStyles, presentation: 'quiet', label: more.label, onClick: more.action }) : undefined;
		}));
	}
}

/** Keep chat identity, keyboard focus and the conversation menu across catalog updates. */
export class RecentChats extends Disposable {
	private readonly rows = this._register(new DisposableMap<string, RecentItem>());
	private readonly menu = this._register(new MutableDisposable<DisposableStore>());
	private readonly editing = this._register(new MutableDisposable<DisposableStore>());
	private readonly formatter = new Intl.RelativeTimeFormat(getNLSLanguage(), { numeric: 'auto' });

	constructor(
		private readonly section: HTMLElement,
		private readonly render: RecentChatRenderer,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IMenuService private readonly menus: IMenuService,
		@ICommandService private readonly commands: ICommandService,
		@IContextKeyService private readonly keys: IContextKeyService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionGroupsService private readonly groups: ISessionGroupsService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@INotificationService private readonly notifications: INotificationService,
		@IProjectDialogService private readonly dialogs: IProjectDialogService,
	) {
		super();
		const window = getWindow(section);
		const timer = window.setInterval(() => {
			const now = Date.now();
			for (const [, item] of this.rows) item.updateTime(now);
		}, 60_000);
		this._register(toDisposable(() => window.clearInterval(timer)));
	}

	setRows(entries: readonly SessionsCatalogRow[]): void {
		const activity = (row: SessionsCatalogRow) => row.updatedAt ?? row.createdAt ?? 0;
		const rows = new Map(entries.map(row => [row.id, row]));
		for (const key of this.rows.keys()) {
			if (!rows.has(key)) this.rows.deleteAndDispose(key);
		}
		let next = this.section.firstElementChild;
		for (const row of [...rows.values()].sort((a, b) => activity(b) - activity(a))) {
			const item = this.rows.get(row.id) ?? this.rows.set(row.id, this.createItem(row));
			item.update(row);
			if (next !== item.element) this.section.insertBefore(item.element, next);
			next = item.element.nextElementSibling;
		}
	}

	private createItem(initial: SessionsCatalogRow): RecentItem {
		const store = new DisposableStore();
		let row = initial;
		const time = h(this.section.ownerDocument, 'time');
		const view = this.render(initial, time, () => void row.open(), store);
		const { element: item, button: open, heading } = view;
		const label = localize('sessions.titlebar.moreChatActions', 'More chat actions');
		let dropdown: DropdownMenuActionViewItem;
		const toolbar = store.add(new WorkbenchToolBar(heading, this.contextMenus, {
			ariaLabel: initial.title, presentation: view.toolbarPresentation,
			actionViewItemProvider: (action, options) => dropdown = new DropdownMenuActionViewItem(action,
				token => this.getActions(row, view, token), {
				showContextMenu: delegate => this.showMenu(item, more, delegate),
			}, { ...options, iconOnly: true }),
		}));
		toolbar.setActions([{ id: 'sessions.list.more', label, tooltip: label, icon: Lxicon.ellipsisLarge, enabled: true, run: () => dropdown.show(true) }]);
		const more = toolbar.element.querySelector('button')!;
		const showContextMenu = async (event?: MouseEvent) => {
			const anchor = event ? { x: event.clientX, y: event.clientY, targetWindow: getWindow(item) } : open;
			const actions = await this.getActions(row, view, CancellationToken.None);
			if (actions.length) this.showMenu(item, open, {
				getAnchor: () => anchor, getActions: () => actions, autoSelectFirstItem: !event,
			});
		};
		store.add(addDisposableListener(item, 'contextmenu', event => {
			if (toolbar.element.hidden || item.querySelector('input')) return;
			event.preventDefault();
			event.stopPropagation();
			void showContextMenu(event);
		}));
		store.add(addDisposableListener(item, 'keydown', event => {
			if (toolbar.element.hidden || item.querySelector('input') || !(event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.target === more) dropdown.show(true);
			else void showContextMenu();
		}));
		const updateTime = (now: number) => {
			const timestamp = row.updatedAt ?? row.createdAt;
			time.hidden = timestamp === undefined;
			if (timestamp !== undefined) {
				time.dateTime = new Date(timestamp).toISOString();
				time.textContent = formatTimeAgo(timestamp, now, this.formatter) ?? this.formatter.format(0, 'second');
			}
		};
		return Object.assign(store, {
			element: item, updateTime,
			update: (current: SessionsCatalogRow) => {
				row = current;
				view.update(row);
				toolbar.setAriaLabel(row.title);
				open.disabled = !!row.disabled;
				open.ariaDescription = row.status?.label ?? row.statusLabel ?? null;
				toolbar.element.hidden = !!row.disabled || !!row.actionsDisabled;
				updateTime(Date.now());
			},
		});
	}

	private showMenu(item: HTMLElement, trigger: HTMLElement, delegate: IContextMenuDelegate): void {
		const menu = this.menu.value;
		if (!menu || menu.isDisposed || !item.isConnected) return delegate.onHide?.(true);
		const cancellationToken = cancelOnDispose(menu);
		if (delegate.cancellationToken) menu.add(delegate.cancellationToken.onCancellationRequested(() => menu.dispose()));
		this.contextMenus.showContextMenu({
			...delegate, ...conversationMenuPresentation, menuTarget: { element: item }, cancellationToken,
			onHide: (cancelled, reason) => {
				delegate.onHide?.(cancelled, reason);
				if (cancelled && reason !== ContextViewHideReason.OutsidePointer) trigger.focus();
			},
		});
	}

	private async getActions(row: SessionsCatalogRow, { element: item, button: open, heading }: RecentChatRow, token: CancellationToken): Promise<IAction[]> {
		const menu = this.menu.value = new DisposableStore();
		const controller = new AbortController();
		menu.add(toDisposable(() => controller.abort()));
		const restore = () => open.focus({ preventScroll: true });
		const report = (error: unknown) => {
			if (!isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		};
		try {
			using listener = token.onCancellationRequested(() => controller.abort());
			const navigation = await row.getActions?.(controller.signal);
			if (menu.isDisposed || controller.signal.aborted || !item.isConnected) return [];
			const project = row.organization()?.project;
			const creator = project?.creator;
			const projectMenu = project && sessionListProjectActions(this.commands, project, async run => {
				try { await run(); } catch (error) { report(error); } finally { restore(); }
			}, creator ? () => this.dialogs.showChatProjectDialog(item, restore, undefined, creator) : undefined);
			const context = menu.add(this.keys.createScoped(item));
			const actions = conversationMenuActions('chat', this.menus, this.commands, context, this.sessions, this.groups, this.configuration, {
				target: row.sessionId ? { sessionId: row.sessionId } : { catalogId: row.id },
				catalog: row, pinned: row.pinned, projectMenu, groups: [['navigation', navigation ?? []]],
			}).map(action => {
				const rename = row.rename;
				if (action.id !== 'agentSession.rename' || !rename) return action;
				return {
					...action, run: () => {
						if (!heading.isConnected) return;
						const edit = this.editing.value = new DisposableStore();
						edit.add(this.instantiation.createInstance(InlineEditInputBox, heading, renameData({
							name: row.title, rename, validate: row.validateRename ?? validateSessionName,
							finish: focus => {
								if (this.editing.value === edit) this.editing.clear();
								if (focus) restore();
							},
						}), { ...inlineRenameOptions, ariaLabel: sessionNameLabel }));
					}
				};
			});
			return actions;
		} catch (error) {
			if (!menu.isDisposed && !controller.signal.aborted) report(error);
			return [];
		}
	}
}
