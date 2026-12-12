import { Menus } from '../../../browser/menus.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import './media/sessionsTitleBarWidget.css';
import { addDisposableListener, getActiveElement, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { raceCancellation } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent } from '../../../../base/common/observable.js';
import { environment } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { getChatSessionArchiveActionPresentation, getChatSessionArchiveActionWording } from '../../../../platform/chat/common/sessionArchiveActions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService } from '../../../../platform/projects/common/projectService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IAgentSessionActionsService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { SHOW_SESSIONS_PICKER_COMMAND_ID } from './sessionsActions.js';
import { createConversationCopyMenu, createSessionItemActions, createSessionWorkspaceActions } from '../../../browser/agentSessionsModel.js';
import { renderInlineRenameInput, showInlineRenameInput } from '../../../browser/parts/titlebar/inlineRenameInput.js';
import { buildAgentHostSessionWorkspace } from '../../../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { chatExecutionWorkspace } from '../../../../workbench/services/sessions/common/session.js';
import { getSessionWorkspaceDisplayInfo } from '../../../../workbench/services/sessions/common/sessionWorkspaceDisplay.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { getSelectedChatListEntry, IChatListCatalog, type ChatListEntry } from '../../chat/browser/chatListModel.js';
import { ISessionsConversationService } from '../../../services/sessions/common/sessionsConversation.js';
import { IBlockedSessionsIndicatorService } from '../../../../workbench/contrib/sessions/browser/blockedSessions.js';
import { BlockedSessionsCIFixModel } from './blockedSessionsCIFixModel.js';
import { showBlockedSessionsList } from './blockedSessionsList.js';
import { canContinueProjectConversation, createProjectContinuationAction, projectContinuationTarget } from './projectContinuation.js';

function renameTarget(selection: SessionsViewSelection | undefined): string | { untitledSessionId: string; } | undefined {
	if (selection?.kind === 'session') return selection.active.session.sessionId;
	if (selection) return { untitledSessionId: selection.session.untitledSessionId };
	return undefined;
}

function chatTitleKey(entry: ChatListEntry): string {
	return JSON.stringify([entry.id, entry.preferenceKey]);
}

interface TitleRename {
	readonly key: string;
	readonly title: string;
	rename(title: string): Promise<void>;
}

/** Presents the active conversation and its available title actions. */
export class SessionsTitleBarWidget extends ActionViewItem {
	private readonly element: HTMLElement;
	private readonly titleButton: Button;
	private readonly moreButton: Button;

	constructor(
		action: IAction,
		options: ActionViewItemOptions,
		@ISessionsService sessions: ISessionsService,
		@ICustomViewService customViews: ICustomViewService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@IContextKeyService contextKeys: IContextKeyService,
		@ICommandService commands: ICommandService,
		@IHoverService hovers: IHoverService,
		@ILayoutService layout: ILayoutService,
		@IInstantiationService instantiation: IInstantiationService,
		@IQuickInputService quickInput: IQuickInputService,
		@IChatSessionNavigationService navigation: IChatSessionNavigationService,
		@INotificationService notifications: INotificationService,
		@IAgentSessionActionsService sessionActions: IAgentSessionActionsService,
		@IContextMenuService contextMenus: IContextMenuService,
		@ISessionsListModelService listModel: ISessionsListModelService,
		@IBlockedSessionsIndicatorService indicator: IBlockedSessionsIndicatorService,
		@ISessionsManagementService management: ISessionsManagementService,
		@IChatListCatalog catalog: IChatListCatalog,
		@ISessionsConversationService conversation: ISessionsConversationService,
		@IConfigurationService configuration: IConfigurationService,
		@IProjectService projects: IProjectService,
	) {
		super(action, options);
		const fixes = instantiation.createInstance(BlockedSessionsCIFixModel);
		const picker = this._register(new MutableDisposable());
		const element = this.element = h(layout.mainContainer.ownerDocument, 'div', { className: 'ash-sessions-titlebar-widget' });
		const titleContainer = h(element.ownerDocument, 'div', { className: 'ash-sessions-titlebar-title' });
		element.append(titleContainer);
		const modeKey = AgentWindowModeContext.key;
		const modeKeys = new Set([modeKey]);
		const mode = observableFromEvent<'chat' | 'code'>(this, listener => contextKeys.onDidChangeContext(event => {
			if (event.affectsSome(modeKeys)) listener(event);
		}), () => contextKeys.getValue(modeKey) === 'code' ? 'code' : 'chat');
		const desktopChat = mode.map(value => environment.runtime === 'electron' && value === 'chat');
		const activeChat = derived(reader => {
			if (!desktopChat.read(reader) || !conversation.hasDesktopChatSource.read(reader)) return undefined;
			return getSelectedChatListEntry(catalog, reader);
		});
		const activeKey = () => {
			const entry = activeChat.get();
			if (entry) return chatTitleKey(entry);
			const target = renameTarget(sessions.activeSelection);
			return desktopChat.get() || target === undefined ? undefined : JSON.stringify([mode.get(), target]);
		};
		const canAct = (entry: ChatListEntry) => !entry.disabled && !entry.actionsDisabled;
		const button = this.titleButton = this._register(new Button(titleContainer, {
			...defaultButtonStyles,
			presentation: 'quiet',
			size: 'small',
			label: '',
			onClick: () => {
				if (indicator.blockedSessions.get().length) {
					picker.value = showBlockedSessionsList(quickInput, navigation, indicator, mode.get() === 'code' ? fixes : undefined, notifications, button.element);
					return;
				}
				void commands.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID).catch(onUnexpectedError);
			},
		}));
		button.element.classList.add('ash-titlebar-interactive-region');
		const conversationTitle = h(element.ownerDocument, 'span', {
			className: 'ash-sessions-titlebar-conversation-title ash-titlebar-interactive-region',
		});
		titleContainer.append(conversationTitle);
		const setMenuOpen = (visible: boolean) => { element.classList.toggle('session-menu-open', visible); };
		let showConversationTitle = false;
		const titleHovers = [button.element, conversationTitle].map(target => this._register(hovers.setupHover({ target, content: undefined })));
		let edit: { readonly target: TitleRename; saving: boolean; } | undefined;
		const input = renderInlineRenameInput(titleContainer, {
			label: localize('sessions.titlebar.sessionName', 'Session name'),
			onAccept: () => { void saveEdit(); },
			onCancel: () => { if (!edit?.saving) finishEdit(true); },
			onBlur: () => { if (!edit?.saving) finishEdit(false); },
		}, this._register(new DisposableStore()));
		const beginEdit = (target: TitleRename) => {
			if (edit?.saving) return;
			edit = { target, saving: false };
			for (const hover of titleHovers) hover.hide();
			showInlineRenameInput(input, target.title);
			updateTitleVisibility();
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
		const finishEdit = (restoreFocus: boolean) => {
			const draft = edit;
			if (!draft) return;
			edit = undefined;
			updateTitleVisibility();
			if (restoreFocus) this.focus();
			input.hidden = true;
			input.setCustomValidity('');
		};
		const updateTitleVisibility = () => {
			button.hidden = !!edit || showConversationTitle;
			conversationTitle.hidden = !!edit || !showConversationTitle;
		};
		const saveEdit = async () => {
			const draft = edit;
			if (!draft || draft.saving) return;
			const title = input.value.trim();
			if (!title || Array.from(title).length > 256) {
				input.setCustomValidity(localize('sessions.titlebar.invalidName', 'Enter a name with 1 to 256 characters.'));
				input.reportValidity();
				return;
			}
			if (title === draft.target.title) {
				finishEdit(true);
				return;
			}
			draft.saving = true;
			input.readOnly = true;
			try {
				await draft.target.rename(title);
				if (edit === draft && input.isConnected) finishEdit(getActiveElement(input.ownerDocument) === input);
			} catch (error) {
				notifications.error(toErrorMessage(error));
			} finally {
				if (edit === draft && input.isConnected) {
					draft.saving = false;
					input.readOnly = false;
				}
			}
		};
		let activeMenu: { readonly key: string; readonly threadId?: string; readonly cancellation: CancellationTokenSource; } | undefined;
		this._register(toDisposable(() => activeMenu?.cancellation.cancel()));
		const showMenu = async (keyboard: boolean) => {
			if (activeMenu) {
				activeMenu.cancellation.cancel();
				return;
			}
			if (element.hidden || moreButton.hidden || !moreButton.enabled) return;
			const key = activeKey();
			if (!key) return;
			const surface = mode.get();
			const selection = sessions.activeSelection;
			const active = selection?.kind === 'session' ? selection.active : undefined;
			const cancellation = new CancellationTokenSource();
			const request = { key, threadId: active?.threadId, cancellation };
			activeMenu = request;
			const anchor = moreButton.element;
			const close = (reason?: ContextViewHideReason) => {
				if (activeMenu !== request) return;
				activeMenu = undefined;
				cancellation.dispose();
				setMenuOpen(false);
				anchor.setAttribute('aria-expanded', 'false');
				if (reason === ContextViewHideReason.Escape && anchor.isConnected && !element.hidden && !moreButton.hidden) moreButton.focus();
			};
			try {
				let continuation: IAction | undefined;
				if (surface === 'code' && active && canContinueProjectConversation(active)) {
					const revision = sessions.navigationRevision;
					// The remaining conversation actions work even when the Project catalog is unavailable.
					const available = await raceCancellation(projects.list('code').catch(() => []), cancellation.token);
					if (!available || cancellation.token.isCancellationRequested || revision !== sessions.navigationRevision) return close();
					const project = projectContinuationTarget(active, available);
					if (project) continuation = createProjectContinuationAction(active, project.id, commands);
				}
				const actions = desktopChat.get() ? getDesktopChatActions() : getSessionActions(surface, continuation);
				if (!actions.length) return close();
				setMenuOpen(true);
				anchor.setAttribute('aria-expanded', 'true');
				contextMenus.showContextMenu({
					getAnchor: () => anchor,
					getActions: () => actions,
					cancellationToken: cancellation.token,
					anchorAlignment: AnchorAlignment.Right,
					iconPlacement: 'leading-with-trailing-check',
					autoSelectFirstItem: keyboard,
					onHide: (_cancelled, reason) => close(reason),
				});
			} catch (error) {
				close();
				throw error;
			}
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
			const selection = sessions.activeSelection;
			if (mode.get() === 'code' && selection?.kind !== 'session') return undefined;
			const target = renameTarget(selection);
			if (target === undefined) return undefined;
			return () => beginSessionEdit(target);
		};
		const getDesktopChatActions = (): IAction[] => {
			const entry = activeChat.get();
			if (!entry || !canAct(entry)) return [];
			const key = chatTitleKey(entry);
			const actions: IAction[] = [];
			const { setPinned } = entry;
			const rename = getRenameAction();
			if (setPinned) actions.push({
				id: 'sessions.list.togglePin',
				label: entry.pinned ? localize('sessions.list.unpin', 'Unpin') : localize('sessions.list.pin', 'Pin'),
				icon: entry.pinned ? Lxicon.unpin : Lxicon.pin, enabled: true, tooltip: '',
				run: () => activeKey() === key ? setPinned(!entry.pinned) : undefined,
			});
			if (rename) actions.push({
				id: 'agentSession.rename', label: localize('sessions.list.rename', 'Rename'),
				icon: Lxicon.edit, enabled: true, tooltip: '',
				run: rename,
			});
			const copy = createConversationCopyMenu(entry.copy);
			if (copy) {
				if (actions.length) actions.push(new Separator());
				actions.push(copy);
			}
			if (actions.length && (entry.sessionId || entry.archive || entry.remove)) actions.push(new Separator());
			if (entry.sessionId || entry.archive) {
				const archive = getChatSessionArchiveActionPresentation(getChatSessionArchiveActionWording(configuration)).archive;
				actions.push({
					id: 'agentSession.archive', label: archive.title.value, icon: archive.icon, enabled: true, tooltip: '',
					run: () => activeKey() === key ? commands.executeCommand('agentSession.archive', entry.sessionId ?? { catalogId: entry.id }) : undefined,
				});
			}
			if (entry.sessionId || entry.remove) actions.push({
				id: 'agentSession.delete', label: localize('sessions.list.delete', 'Delete'),
				icon: Lxicon.trash, class: 'ash-session-delete-action', enabled: true, tooltip: '',
				run: () => activeKey() === key ? commands.executeCommand('agentSession.delete', entry.sessionId ?? { catalogId: entry.id, preferenceKey: entry.preferenceKey }) : undefined,
			});
			return actions;
		};
		const getSessionActions = (surface: 'chat' | 'code', continuation?: IAction): IAction[] => {
			const selection = sessions.activeSelection;
			const target = renameTarget(selection);
			if (!selection || target === undefined || (surface === 'code' && selection.kind !== 'session')) return [];
			const targetKey = JSON.stringify([surface, target]);
			const rename = getRenameAction();
			const workspaceActions = surface === 'code' && selection.kind === 'session'
				? createSessionWorkspaceActions(selection.active.session.sessionId, selection.active.threadId, management, commands)
				: [];
			if (continuation) workspaceActions.push(continuation);
			const actions = Separator.join(workspaceActions, [...createSessionItemActions(selection, commands, listModel, notifications, {
				projectScope: surface,
				openInNewWindow: surface === 'code' ? () => commands.executeCommand('sessions.openInNewWindow', selection) : undefined,
			})]);
			return actions.map(action => action instanceof Separator || action instanceof SubmenuAction ? action : {
				...action, run: () => {
					if (activeKey() !== targetKey) return;
					if (action.id === 'agentSession.rename') return rename?.();
					return action.run();
				},
			});
		};
		const actions = h(element.ownerDocument, 'div', { className: 'ash-sessions-titlebar-conversation-actions' });
		element.append(actions);
		const more = (surface: 'chat' | 'code') => surface === 'code'
			? localize('sessions.titlebar.moreSessionActions', 'More session actions')
			: localize('sessions.titlebar.moreChatActions', 'More chat actions');
		const moreButton = this.moreButton = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'quiet',
			size: 'small',
			icon: Lxicon.ellipsis,
			iconOnly: true,
			label: more(mode.get()),
			onClick: event => { void showMenu(event.detail === 0).catch(onUnexpectedError); },
		}));
		moreButton.element.classList.add('ash-titlebar-interactive-region', 'ash-sessions-titlebar-more');
		moreButton.element.setAttribute('aria-haspopup', 'menu');
		moreButton.element.setAttribute('aria-expanded', 'false');
		const titleToolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, actions, Menus.SessionTitleBar, {
			presentation: 'inherit-foreground',
			contextKeyService: contextKeys,
			menuOptions: { shouldForwardArgs: true },
			highlightToggledItems: true,
		}));
		this._register(addDisposableListener(moreButton.element, 'keydown', event => {
			if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp'
				&& event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			void showMenu(true).catch(onUnexpectedError);
		}));
		this._register(addDisposableListener(moreButton.element, 'contextmenu', event => {
			stopEvent(event);
			void showMenu(false).catch(onUnexpectedError);
		}));
		this._register(addDisposableListener(conversationTitle, 'contextmenu', stopEvent));
		this._register(addDisposableListener(conversationTitle, 'dblclick', () => getRenameAction()?.()));

		const folders = observableFromEvent(this, workspace.onDidChangeWorkspaceFolders, () => workspace.getWorkspace().folders);
		this._register(autorun(reader => {
			const surface = mode.read(reader);
			titleToolbar.setAriaLabel(surface === 'code' ? localize('sessions.list.sessionActions', 'Session actions') : localize('sessions.list.actions', 'Chat actions'));
			moreButton.setTitle(more(surface));
			picker.clear();
		}));
		this._register(autorun(reader => {
			const selection = sessions.getSelection(reader).activeSelection;
			const surface = mode.read(reader);
			const codeMode = surface === 'code';
			const useDesktopCatalog = desktopChat.read(reader);
			const entry = activeChat.read(reader);
			const count = useDesktopCatalog ? 0 : indicator.blockedSessions.read(reader).length;
			const covered = !!customViews.activeCustomView.read(reader);
			const target = renameTarget(selection);
			const key = entry ? chatTitleKey(entry) : target === undefined ? undefined : JSON.stringify([surface, target]);
			const hasActions = useDesktopCatalog
				? !!(entry && (entry.rename || entry.setPinned || entry.archive || entry.sessionId || entry.remove || entry.copy))
				: count === 0 && (codeMode ? selection?.kind === 'session' : !!selection);
			showConversationTitle = !!entry || hasActions;
			element.hidden = covered || (useDesktopCatalog && !entry) || (codeMode && !hasActions && count === 0);
			moreButton.hidden = !hasActions;
			moreButton.enabled = !entry || canAct(entry);
			conversationTitle.classList.toggle('editable', entry ? !!entry.rename && canAct(entry) : hasActions);
			updateTitleVisibility();
			const threadId = selection?.kind === 'session' ? selection.active.threadId : undefined;
			if (activeMenu && (element.hidden || key !== activeMenu.key || threadId !== activeMenu.threadId || moreButton.hidden || !moreButton.enabled)) {
				activeMenu.cancellation.cancel();
			}
			if (edit && (element.hidden || count || edit.target.key !== key)) {
				finishEdit(!element.hidden && edit.saving && getActiveElement(input.ownerDocument) === input);
			}
			if (element.hidden) {
				picker.clear();
				for (const hover of titleHovers) hover.hide();
				return;
			}
			if (entry) {
				conversationTitle.textContent = entry.title;
				moreButton.element.setAttribute('aria-label', localize('sessions.titlebar.chatActions', 'More chat actions ({0})', entry.title));
				for (const hover of titleHovers) hover.update(entry.title);
				return;
			}
			if (count) {
				const attention = count === 1
					? localize('sessions.blocked.one', '1 session requires attention')
					: localize('sessions.blocked.many', '{0} sessions require attention', count);
				button.icon = Lxicon.warning;
				button.label = attention;
				button.element.setAttribute('aria-label', attention);
				for (const hover of titleHovers) hover.update(attention);
				return;
			}
			let label: string | undefined;
			let path: string | undefined;
			let branch: string | undefined;
			if (selection?.kind === 'session') {
				const { session, threadId } = selection.active;
				const workspace = chatExecutionWorkspace(session, session.chats.find(chat => chat.threadId === threadId));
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
			const title = (selection?.kind === 'session' ? selection.active.session.title : selection?.session.title) ?? contextLabel;
			button.label = contextLabel;
			button.element.setAttribute('aria-label', localize('sessions.titlebar.showHistory', 'Show Session History ({0})', contextLabel));
			conversationTitle.textContent = title;
			moreButton.element.setAttribute('aria-label', codeMode
				? localize('sessions.titlebar.sessionActions', 'More session actions ({0})', title)
				: localize('sessions.titlebar.chatActions', 'More chat actions ({0})', title));
			const workspaceDetails = path && branch ? localize('sessions.titlebar.branch', '{0} · {1}', path, branch) : path || contextLabel;
			const hoverContent = () => {
				const titleLabel = showConversationTitle ? conversationTitle : button.element.querySelector('.ash-button-label');
				return titleLabel && titleLabel.scrollWidth > titleLabel.clientWidth
					? title
					: workspaceDetails;
			};
			for (const hover of titleHovers) hover.update(hoverContent);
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
