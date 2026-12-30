import { getSessionById, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import './media/sessionsTitleBarWidget.css';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { raceCancellation } from '../../../../base/common/async.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent } from '../../../../base/common/observable.js';
import { environment } from '../../../../base/common/platform.js';
import { getNLSLanguage, localize, localize2, onDidChangeLanguage } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { IMenuService, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService } from '../../../../platform/projects/common/projectService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IAgentSessionActionsService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { SHOW_SESSIONS_PICKER_COMMAND_ID } from '../../../../workbench/contrib/sessions/browser/sessionsActions.js';
import { sessionListProjectActions, sessionProjectOrganization } from '../../../../workbench/contrib/sessions/browser/views/sessionProjectActions.js';
import { conversationMenuActions, conversationMenuPresentation, sessionCopyOperations, type ConversationMenuOptions } from '../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { ISessionGroupsService } from '../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import { sessionNameLabel, validateSessionName } from '../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { buildAgentHostSessionWorkspace } from '../../../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { getAgentWindowMode } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { renderSessionWorkspaceTitle } from '../../../../workbench/services/sessions/browser/sessionWorkspaceTitle.js';
import { getSessionWorkspaceDisplayInfo } from '../../../../workbench/services/sessions/common/sessionWorkspaceDisplay.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { LocalChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import { fillChatReferenceDragData } from '../../../../workbench/contrib/sessions/browser/dnd.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { getSelectedChatListEntry, IChatListCatalog, type ChatListEntry } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { ISessionsConversationService } from '../../../../workbench/services/sessions/common/sessionsConversation.js';
import { IBlockedSessionsIndicatorService } from '../../../../workbench/contrib/sessions/browser/blockedSessions.js';
import { BlockedSessionsCIFixModel } from './blockedSessionsCIFixModel.js';
import { showBlockedSessionsList } from './blockedSessionsList.js';
import { canContinueProjectConversation, createProjectContinuationAction, projectContinuationTarget } from '../../../../workbench/contrib/sessions/browser/projectContinuation.js';

function renameTarget(selection: SessionsViewSelection | undefined): string | { untitledSessionId: string; } | undefined {
	if (selection?.kind === 'session') return selection.active.session.sessionId;
	if (selection) return { untitledSessionId: selection.session.untitledSessionId };
	return undefined;
}

function chatTitleKey(entry: ChatListEntry): string {
	return JSON.stringify([entry.id, entry.preferenceKey, entry.selectedThreadId]);
}

interface TitleRename {
	readonly key: string;
	readonly title: string;
	rename(title: string): Promise<void>;
}

/** Owns the window title state across command center menu rebuilds. */
export class SessionsTitleBarContribution extends Disposable {
	static readonly ID = 'sessions.contrib.titleBarWidget';
	readonly state;

	constructor(
		@IActionViewItemService items: IActionViewItemService,
		@ILayoutService layout: ILayoutService,
		@IContextKeyService contextKeys: IContextKeyService,
		@ISessionsService sessions: Pick<ISessionsService, '_serviceBrand' | 'codeHost'>,
		@ICustomViewService customViews: Pick<ICustomViewService, '_serviceBrand' | 'activeCustomView'>,
		@IChatListCatalog catalog: IChatListCatalog,
		@ISessionsConversationService conversation: Pick<ISessionsConversationService, '_serviceBrand' | 'hasDesktopChatSource'>,
		@IBlockedSessionsIndicatorService indicator: Pick<IBlockedSessionsIndicatorService, '_serviceBrand' | 'blockedSessions'>,
	) {
		super();
		const mode = observableFromEvent(this, contextKeys.onDidChangeContext, () => getAgentWindowMode(contextKeys));
		const desktopChat = mode.map(value => environment.runtime === 'electron' && value === 'chat');
		const activeChat = derived(reader => {
			if (!desktopChat.read(reader) || !conversation.hasDesktopChatSource.read(reader)) return undefined;
			return getSelectedChatListEntry(catalog, reader);
		});
		const presentation = derived(reader => {
			const selection = sessions.codeHost.selection.read(reader);
			const surface = mode.read(reader);
			const codeMode = surface === 'code';
			const useDesktopCatalog = desktopChat.read(reader);
			const entry = activeChat.read(reader);
			const count = useDesktopCatalog ? 0 : indicator.blockedSessions.read(reader).length;
			const covered = !!customViews.activeCustomView.read(reader) || (codeMode && conversation.hasDesktopChatSource.read(reader));
			const hasActions = useDesktopCatalog
				? !!(entry && (entry.rename || entry.setPinned || entry.archive || entry.sessionId || entry.remove || entry.copy))
				: count === 0 && (codeMode ? selection?.kind === 'session' : !!selection);
			const showConversationTitle = !!entry || hasActions;
			const hidden = covered || (useDesktopCatalog && !entry) || (codeMode && !hasActions && count === 0);
			const model = selection?.kind === 'session' && !entry ? selection.active.session : undefined;
			const sessionTitle = entry ? entry.title : model?.title.read(reader);
			return { selection, surface, entry, count, hasActions, showConversationTitle, hidden, model, sessionTitle };
		});
		this.state = { mode, desktopChat, activeChat, presentation };

		const windowRoot = layout.mainContainer;
		this._register(autorun(reader => {
			const { hidden, showConversationTitle, sessionTitle } = presentation.read(reader);
			windowRoot.classList.toggle('has-session-title', !hidden && showConversationTitle && !!sessionTitle?.trim());
		}));
		this._register(toDisposable(() => windowRoot.classList.remove('has-session-title')));
		this._register(items.register(Menus.CommandCenter, SHOW_SESSIONS_PICKER_COMMAND_ID, (action, options, instantiation) =>
			instantiation.createInstance(SessionsTitleBarWidget, action, options, this.state)));
		this._register(MenusRegistry.appendMenuItem(Menus.CommandCenter, {
			command: {
				id: SHOW_SESSIONS_PICKER_COMMAND_ID,
				title: localize2({ bundle: 'ash.sessions', key: 'command.ShowSessionsChatHistoryAction' }, 'Show Session History'),
			},
			group: 'navigation',
		}));
	}
}

/** Presents the active conversation and its available title actions. */
export class SessionsTitleBarWidget extends ActionViewItem {
	private readonly element: HTMLElement;
	private readonly titleButton: Button;
	private readonly moreButton: Button;

	constructor(
		action: IAction,
		options: ActionViewItemOptions,
		state: SessionsTitleBarContribution['state'],
		@ISessionsService sessions: ISessionsService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@IContextKeyService contextKeys: IContextKeyService,
		@ICommandService commands: ICommandService,
		@IHoverService hovers: IHoverService,
		@ILayoutService layout: ILayoutService,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextViewService contextViews: IContextViewService,
		@IChatSessionNavigationService navigation: IChatSessionNavigationService,
		@INotificationService notifications: INotificationService,
		@IAgentSessionActionsService sessionActions: IAgentSessionActionsService,
		@IContextMenuService contextMenus: IContextMenuService,
		@ISessionsListModelService listModel: ISessionsListModelService,
		@IBlockedSessionsIndicatorService indicator: IBlockedSessionsIndicatorService,
		@ISessionsManagementService management: ISessionsManagementService,
		@ISessionGroupsService groups: ISessionGroupsService,
		@IConfigurationService configuration: IConfigurationService,
		@IProjectService projects: IProjectService,
		@IMenuService menus: IMenuService,
	) {
		super(action, options);
		const fixes = instantiation.createInstance(BlockedSessionsCIFixModel);
		const blockedList = this._register(new MutableDisposable());
		const element = this.element = h(layout.mainContainer.ownerDocument, 'div', { className: 'ash-sessions-titlebar-widget' });
		const titleContainer = h(element.ownerDocument, 'div', { className: 'ash-sessions-titlebar-title' });
		element.append(titleContainer);
		const { mode, desktopChat, activeChat, presentation } = state;
		const activeKey = () => {
			const entry = activeChat.get();
			if (entry) return chatTitleKey(entry);
			const target = renameTarget(sessions.codeHost.selection.get());
			return desktopChat.get() || target === undefined ? undefined : JSON.stringify([mode.get(), target]);
		};
		const canAct = (entry: ChatListEntry) => !entry.disabled && !entry.actionsDisabled;
		const showAllSessions = () => { void commands.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID).catch(onUnexpectedError); };
		const button = this.titleButton = this._register(new Button(titleContainer, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			label: '',
			onClick: () => {
				if (indicator.blockedSessions.get().length) {
					if (button.element.getAttribute('aria-expanded') === 'true') {
						blockedList.clear();
						return;
					}
					blockedList.value = showBlockedSessionsList(contextViews, navigation, indicator, mode.get() === 'code' ? fixes : undefined, notifications, button.element, showAllSessions, instantiation);
					return;
				}
				showAllSessions();
			},
		}));
		button.element.classList.add('ash-titlebar-interactive-region');
		button.element.setAttribute('aria-haspopup', 'dialog');
		const conversationTitle = renderSessionWorkspaceTitle(titleContainer, this._store);
		conversationTitle.classList.add('ash-sessions-titlebar-conversation-title', 'ash-titlebar-interactive-region');
		const drag = this._register(new MutableDisposable());
		const dragResource = derived(reader => {
			const { entry, selection, hidden } = presentation.read(reader);
			const shown = entry ? sessions.compactPane.selection.read(reader) : selection;
			if (hidden || shown?.kind !== 'session' || (entry && entry.sessionId !== shown.active.session.sessionId)) return;
			return LocalChatSessionUri.forSession(shown.active.session.sessionId, shown.active.threadId);
		});
		this._register(autorun(reader => { conversationTitle.draggable = !!dragResource.read(reader); }));
		this._register(addDisposableListener(conversationTitle, 'dragstart', event => {
			const resource = dragResource.get();
			if (!resource || !event.dataTransfer) return;
			drag.value = fillChatReferenceDragData(event.dataTransfer, resource);
			event.dataTransfer.effectAllowed = 'copyMove';
		}));
		this._register(addDisposableListener(conversationTitle, 'dragend', () => drag.clear()));
		const buttonHover = this._register(hovers.setupHover({ target: button.element, content: undefined }));
		const edit = this._register(new MutableDisposable<InlineEditInputBox>());
		let editKey: string | undefined;
		const updateTitleVisibility = () => {
			const { showConversationTitle } = presentation.get();
			button.hidden = editKey !== undefined || showConversationTitle;
			conversationTitle.hidden = editKey !== undefined || !showConversationTitle;
		};
		const finishEdit = (restoreFocus: boolean) => {
			edit.clear();
			editKey = undefined;
			updateTitleVisibility();
			if (restoreFocus) this.focus();
		};
		const beginEdit = (target: TitleRename) => {
			if (edit.value?.isSaving) return;
			edit.clear();
			editKey = target.key;
			buttonHover.hide();
			updateTitleVisibility();
			edit.value = instantiation.createInstance(InlineEditInputBox, titleContainer, renameData({
				name: target.title, validate: validateSessionName, rename: target.rename, finish: finishEdit,
			}), { ...inlineRenameOptions, ariaLabel: sessionNameLabel, keepDraftOnBlurAfterError: true });
		};
		const beginSessionEdit = (target: NonNullable<ReturnType<typeof renameTarget>>) => {
			try {
				const captured = sessionActions.resolveTarget(target);
				beginEdit({
					key: JSON.stringify([mode.get(), target]), title: captured.title,
					rename: async title => sessionActions.renameSession((await captured.resolve()).sessionId, title),
				});
			} catch (error) {
				notifications.error(toErrorMessage(error));
			}
		};
		let activeMenu: { readonly key: string; readonly threadId?: string; } | undefined;
		const getMenuActions = async (token: CancellationToken): Promise<IAction[]> => {
			const key = activeKey();
			if (!key || element.hidden || moreButton.hidden) return [];
			const surface = mode.get();
			const selection = sessions.codeHost.selection.get();
			const active = selection?.kind === 'session' ? selection.active : undefined;
			activeMenu = { key, threadId: active?.threadId };
			let continuation: IAction | undefined;
			let projectMenu: ConversationMenuOptions['projectMenu'];
			const sessionId = desktopChat.get() ? activeChat.get()?.sessionId : active?.session.sessionId;
			if (sessionId && !getSessionById(management, sessionId)?.backendSessionId) {
				const revision = sessions.navigationRevision;
				const available = await raceCancellation(projects.list(surface).catch(() => undefined), token);
				if (token.isCancellationRequested || revision !== sessions.navigationRevision || activeKey() !== key) return [];
				if (available) {
					const local = available.filter(project => !project.archived);
					const members = local.filter(project => project.sessionIds?.includes(sessionId));
					const current = members.length === 1 ? members[0]!.id : undefined;
					projectMenu = sessionListProjectActions(commands, sessionProjectOrganization(commands, sessionId, current, local), async run => {
						try { await run(); } catch (error) { if (!isCancellationError(error)) notifications.error(toErrorMessage(error)); }
					});
					if (surface === 'code' && active && canContinueProjectConversation(active)) {
						const project = projectContinuationTarget(active, local);
						if (project) continuation = createProjectContinuationAction(active, project.id, commands);
					}
				}
			}
			return getSessionActions(surface, key, continuation, projectMenu);
		};
		const getRenameAction = (): (() => void) | undefined => {
			const entry = activeChat.get();
			if (entry) {
				const { rename } = entry;
				if (!rename || !canAct(entry)) return undefined;
				const key = chatTitleKey(entry);
				return () => {
					if (activeKey() === key) beginEdit({ key, title: entry.title, rename });
				};
			}
			if (desktopChat.get()) return undefined;
			const selection = sessions.codeHost.selection.get();
			if (mode.get() === 'code' && selection?.kind !== 'session') return undefined;
			const target = renameTarget(selection);
			if (target === undefined) return undefined;
			return () => beginSessionEdit(target);
		};
		const getSessionActions = (surface: 'chat' | 'code', key: string, continuation?: IAction, projectMenu?: ConversationMenuOptions['projectMenu']): IAction[] => {
			const entry = activeChat.get();
			const selection = sessions.codeHost.selection.get();
			let options: ConversationMenuOptions;
			if (desktopChat.get()) {
				if (!entry || !canAct(entry)) return [];
				options = {
					target: entry.sessionId ? { sessionId: entry.sessionId } : { catalogId: entry.id },
					catalog: entry, pinned: entry.pinned,
				};
			} else if (selection?.kind === 'session') {
				const { session, threadId } = selection.active;
				options = {
					target: { sessionId: session.sessionId, threadId }, continuation,
					pinned: listModel.isSessionPinned(session), copy: sessionCopyOperations(selection.active, commands),
				};
			} else if (surface === 'chat' && selection) {
				options = { target: { untitledSessionId: selection.session.untitledSessionId } };
			} else return [];
			const rename = getRenameAction();
			using context = contextKeys.createScoped(moreButton.element);
			const actions = conversationMenuActions(surface, menus, commands, context, management, groups, configuration, {
				...options, projectMenu, displayedSelection: desktopChat.get() ? sessions.compactPane.selection.get() : selection,
				groups: menus.getMenuActions(Menus.SessionTitleBarMore, undefined, context),
			});
			return actions.map(action => action instanceof Separator || action instanceof SubmenuAction ? action : {
				...action, run: () => {
					if (activeKey() !== key) return;
					if (action.id === 'agentSession.rename') return rename?.();
					return action.run();
				},
			});
		};
		const more = (surface: 'chat' | 'code') => surface === 'code'
			? localize('sessions.titlebar.moreSessionActions', 'More session actions')
			: localize('sessions.titlebar.moreChatActions', 'More chat actions');
		const moreButton = this.moreButton = this._register(new Button(element, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			icon: Lxicon.ellipsisLarge,
			iconOnly: true,
			label: more(mode.get()),
		}));
		moreButton.element.classList.add('ash-titlebar-interactive-region', 'ash-sessions-titlebar-more');
		const dropdown = this._register(new DropdownMenu(moreButton.element, getMenuActions, {
			showContextMenu: delegate => contextMenus.showContextMenu({
				...delegate, ...conversationMenuPresentation,
				iconPlacement: 'leading-with-trailing-check',
				submenuIconPlacement: 'none',
			}),
		}));
		const actions = h(element.ownerDocument, 'div', { className: 'ash-sessions-titlebar-conversation-actions' });
		element.append(actions);
		const titleToolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, actions, Menus.SessionTitleBar, {
			presentation: 'inherit-foreground',
			contextKeyService: contextKeys,
			menuOptions: { shouldForwardArgs: true },
			highlightToggledItems: true,
		}));
		this._register(addDisposableListener(moreButton.element, 'contextmenu', event => {
			stopEvent(event);
			dropdown.toggle();
		}));
		this._register(addDisposableListener(conversationTitle, 'contextmenu', stopEvent));
		this._register(addDisposableListener(conversationTitle, 'dblclick', () => getRenameAction()?.()));

		const language = observableFromEvent(this, onDidChangeLanguage, getNLSLanguage);
		const folders = observableFromEvent(this, workspace.onDidChangeWorkspaceFolders, () => workspace.getWorkspace().folders);
		this._register(autorun(reader => {
			language.read(reader);
			const surface = mode.read(reader);
			titleToolbar.setAriaLabel(surface === 'code' ? localize('sessions.list.sessionActions', 'Session actions') : localize('sessions.list.actions', 'Chat actions'));
			moreButton.setTitle(more(surface));
			blockedList.clear();
		}));
		this._register(autorun(reader => {
			language.read(reader);
			const { selection, surface, entry, count, hasActions, hidden, model, sessionTitle } = presentation.read(reader);
			const codeMode = surface === 'code';
			const target = renameTarget(selection);
			const key = entry ? chatTitleKey(entry) : target === undefined ? undefined : JSON.stringify([surface, target]);
			element.hidden = hidden;
			moreButton.hidden = !hasActions;
			moreButton.enabled = !entry || canAct(entry);
			conversationTitle.classList.toggle('editable', entry ? !!entry.rename && canAct(entry) : hasActions);
			updateTitleVisibility();
			const threadId = selection?.kind === 'session' ? selection.active.threadId : undefined;
			if (activeMenu && (element.hidden || key !== activeMenu.key || threadId !== activeMenu.threadId || moreButton.hidden || !moreButton.enabled)) {
				dropdown.hide();
				activeMenu = undefined;
			}
			if (edit.value && (element.hidden || count || editKey !== key)) {
				finishEdit(!element.hidden && edit.value.isSaving && edit.value.inputBox.hasFocus());
			}
			if (element.hidden) {
				blockedList.clear();
				buttonHover.hide();
				return;
			}
			if (entry) {
				conversationTitle.textContent = entry.title;
				moreButton.element.setAttribute('aria-label', localize('sessions.titlebar.chatActions', 'More chat actions ({0})', entry.title));
				return;
			}
			if (count) {
				const attention = count === 1
					? localize('sessions.blocked.one', '1 session requires attention')
					: localize('sessions.blocked.many', '{0} sessions require attention', count);
				button.icon = Lxicon.warning;
				button.label = attention;
				button.element.setAttribute('aria-label', attention);
				buttonHover.update(attention);
				return;
			}
			let label: string | undefined;
			let path: string | undefined;
			let branch: string | undefined;
			if (selection?.kind === 'session') {
				model?.chats.read(reader);
				const workspace = model?.getChat(selection.active.threadId)?.workspace.read(reader);
				const display = getSessionWorkspaceDisplayInfo(workspace);
				label = display?.label;
				path = display?.workingDirectoryPath;
			} else if (selection?.kind === 'untitled') {
				const target = selection.session.workspace;
				branch = selection.session.branchName;
				if (target.type === 'current') {
					const current = folders.read(reader);
					label = current.map(folder => folder.name).join(', ');
					path = current.map(folder => folder.uri.scheme === 'file' ? folder.uri.fsPath : folder.uri.toString()).join(' · ');
				} else if (target.type === 'multiple') {
					label = target.folders.map(folder => folder.label).join(', ');
					path = target.folders.map(folder => folder.target.root).join(' · ');
				} else {
					const display = getSessionWorkspaceDisplayInfo(buildAgentHostSessionWorkspace(target));
					label = display?.label;
					path = display?.workingDirectoryPath;
				}
			}
			const workspaceLabel = label || localize('sessions.titlebar.noWorkspace', 'No project folder');
			const contextLabel = branch ? localize('sessions.titlebar.branch', '{0} · {1}', workspaceLabel, branch) : workspaceLabel;
			button.icon = undefined;
			const title = selection?.kind === 'session' ? sessionTitle ?? selection.active.session.title.get()
				: selection?.session.automaticTitle ? localize('chat.title.new', 'New Chat') : selection?.session.title ?? contextLabel;
			button.label = contextLabel;
			button.element.setAttribute('aria-label', localize('sessions.titlebar.showHistory', 'Show Session History ({0})', contextLabel));
			conversationTitle.textContent = title;
			moreButton.element.setAttribute('aria-label', codeMode
				? localize('sessions.titlebar.sessionActions', 'More session actions ({0})', title)
				: localize('sessions.titlebar.chatActions', 'More chat actions ({0})', title));
			const workspaceDetails = path && branch ? localize('sessions.titlebar.branch', '{0} · {1}', path, branch) : path || contextLabel;
			const hoverContent = () => {
				const titleLabel = button.element.querySelector('.ash-button-label');
				return titleLabel && titleLabel.scrollWidth > titleLabel.clientWidth
					? title
					: workspaceDetails;
			};
			buttonHover.update(hoverContent);
		}));
	}

	override render(container: HTMLElement): void {
		container.classList.remove('icon');
		container.append(this.element);
	}

	override focus(): void {
		(this.moreButton.hidden || !this.moreButton.enabled ? this.titleButton : this.moreButton).focus();
	}

	override setTabbable(tabbable: boolean): void {
		this.titleButton.element.tabIndex = tabbable ? 0 : -1;
		this.moreButton.element.tabIndex = tabbable ? 0 : -1;
	}
}
