import { type ISession, chatExecutionWorkspace, type IActiveSessionThread } from '../../../../services/sessions/common/session.js';
import { Separator, type IAction, SubmenuAction } from '../../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { localize, localize2 } from '../../../../../nls.js';
import type { ISessionsListModelService, SessionSortDirection, SessionSortMode, SessionsListMode } from '../sessionsListModelService.js';
import { validateSessionGroupName, type SessionGroupTree, type ISessionGroupsService } from '../sessionGroupsService.js';
import { getSessionById, type ISessionsManagementService } from '../../common/sessionsManagement.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import type { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/visibleSessions.js';
import { joinContextMenuGroups, MenusRegistry, type IMenuService, type MenuActionGroup, type MenuId } from '../../../../../platform/actions/common/actions.js';
import { menuDeleteKey, Menus } from '../menus.js';
import type { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { getChatSessionArchiveActionPresentation, getChatSessionArchiveActionWording } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { CanContinueInPrimaryFolderContext, SessionsMenuActiveConversationContext, SessionsMenuConversationPinnedContext, SessionsMenuDraftContext, SessionsMenuCanMoveConversationContext, SessionsMenuCanSetFolderContext, SessionsMenuCanClearFolderContext, SessionsMenuWorkspaceIdleContext } from '../../common/sessionContextKeys.js';
import { ContextKeyExpr, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { ForkConversationActionId } from '../../../chat/browser/actions/chatForkActions.js';

export function sessionSortActions(model: ISessionsListModelService, mode: SessionsListMode): IAction[] {
	const current = model.getSort(mode);
	const sort = (value: SessionSortMode, label: string): IAction => ({
		id: `sessions.list.sortBy.${value}`, label, tooltip: '', enabled: true,
		checked: current.field === value, run: () => model.setSortMode(mode, value),
	});
	const direction = (value: SessionSortDirection, label: string): IAction => ({
		id: `sessions.list.sortDirection.${value}`, label, tooltip: '', enabled: true,
		checked: current.direction === value, run: () => model.setSortDirection(mode, value),
	});
	return [
		sort('updated', localize('sessions.list.sortUpdated', 'Last activity')),
		sort('created', localize('sessions.list.sortCreated', 'Date created')),
		sort('name', localize('sessions.list.sortName', 'Name')),
		new Separator(),
		direction('ascending', localize('sessions.list.sortAscending', 'Ascending')),
		direction('descending', localize('sessions.list.sortDescending', 'Descending')),
	];
}

export function sessionOrderActions(ids: readonly string[], id: string, move: (target: string) => void | Promise<void>): IAction[] {
	const index = ids.indexOf(id);
	const action = (delta: number, label: string): IAction => ({
		id: delta < 0 ? 'sessions.list.moveUp' : 'sessions.list.moveDown',
		label,
		tooltip: label,
		enabled: ids[index + delta] !== undefined,
		run: () => { const target = ids[index + delta]; if (target !== undefined) return move(target); },
	});
	return ids.length < 2 ? [] : [
		action(-1, localize('sessions.list.moveUp', 'Move Up')),
		action(1, localize('sessions.list.moveDown', 'Move Down')),
	];
}

export function automationVisibilityActions(model: ISessionsListModelService, session: ISession): IAction[] {
	if (session.source !== 'automation') return [];
	const listed = model.isSessionListed(session);
	const actions: IAction[] = [{
		id: 'sessions.list.overrideAutomationVisibility',
		label: listed
			? localize('sessions.list.hideAutomationSession', 'Hide from Sessions List')
			: localize('sessions.list.showAutomationSession', 'Show in Sessions List'),
		tooltip: '',
		enabled: true,
		run: () => model.setAutomationSessionOverride(session, listed ? 'hide' : 'show'),
	}];
	if (model.getAutomationSessionOverride(session) !== undefined) {
		actions.push({
			id: 'sessions.list.resetAutomationVisibility',
			label: localize('sessions.list.resetAutomationVisibility', 'Use Default Session Visibility'),
			tooltip: '',
			enabled: true,
			run: () => model.setAutomationSessionOverride(session, undefined),
		});
	}
	return actions;
}

interface ConversationCopyOperations {
	readonly link?: () => Promise<void>;
	readonly markdown?: () => Promise<void>;
	readonly directory?: () => Promise<void>;
}

function createConversationCopyMenu(copy: ConversationCopyOperations | undefined): SubmenuAction | undefined {
	if (!copy) return undefined;
	const actions: IAction[] = [];
	if (copy.link) actions.push({ id: 'sessions.copyDeepLink', label: localize('sessions.copy.deepLink', 'Copy Deep Link'), icon: Lxicon.copyLarge, enabled: true, tooltip: '', run: copy.link });
	if (copy.markdown) actions.push({ id: 'sessions.copyAsMarkdown', label: localize('sessions.copy.markdown', 'Copy as Markdown'), icon: Lxicon.copyLarge, enabled: true, tooltip: '', run: copy.markdown });
	if (copy.directory) actions.push({ id: 'sessions.copyWorkingDirectory', label: localize('sessions.copy.directory', 'Copy Working Directory'), icon: Lxicon.copyLarge, enabled: true, tooltip: '', run: copy.directory });
	return actions.length ? new SubmenuAction('sessions.copyConversation', localize('sessions.copy.conversation', 'Copy'), actions, Lxicon.copyLarge) : undefined;
}

export function createConversationForkAction(mode: 'chat' | 'code', { session, threadId }: IActiveSessionThread, commands: ICommandService): IAction | undefined {
	const chat = session.getChat(threadId);
	if (!chat?.capabilities.get().supportsFork) return undefined;
	const run = (destination: 'chat' | 'worktree') => commands.executeCommand(ForkConversationActionId, {
		sessionId: session.sessionId, threadId, destination,
	});
	const id = 'sessions.forkConversation';
	const label = localize('sessions.history.fork', 'Fork');
	const menuShortcut = 'F';
	if (mode === 'chat') {
		return { id, label, icon: Lxicon.forkLarge, menuShortcut, tooltip: '', enabled: true, run: () => run('chat') };
	}
	const hasWorkspace = !!chatExecutionWorkspace(session, chat);
	const submenu = new SubmenuAction(id, label, [
		{
			id: 'sessions.fork.chat', label: localize('sessions.fork.chat', 'Branch chat'),
			tooltip: '', enabled: true, run: () => run('chat'),
		},
		{
			id: 'sessions.fork.worktree', label: localize('sessions.fork.worktree', 'Branch chat in a new worktree'),
			tooltip: hasWorkspace ? '' : localize('sessions.fork.gitRequired', 'A Git repository is required to branch a chat in a new worktree.'),
			enabled: hasWorkspace, run: () => run('worktree'),
		},
	], Lxicon.forkLarge);
	return Object.assign(submenu, { menuShortcut });
}

export function sessionCopyOperations({ session, threadId }: IActiveSessionThread, commands: ICommandService) {
	const target = { sessionId: session.sessionId, threadId };
	const workspace = chatExecutionWorkspace(session, session.getChat(threadId));
	return {
		link: () => commands.executeCommand<void>('workbench.action.chat.copySessionLink', target),
		markdown: () => commands.executeCommand<void>('workbench.action.chat.copyAll', target),
		directory: workspace ? () => commands.executeCommand<void>('sessions.copyWorkingDirectory', target) : undefined,
	};
}

const rename = () => ({ id: 'agentSession.rename', title: localize2('sessions.list.rename', 'Rename'), icon: Lxicon.edit });
const moveToGroup = () => ({ id: 'agentSession.moveToGroup', title: localize2('sessions.list.moveToGroup', 'Move to group'), icon: Lxicon.folders });
const addToProject = (icon = Lxicon.projects) => ({ id: 'agentSession.addToProject', title: localize2('sessions.list.addToProject', 'Add to project'), icon });
const archive = () => ({ id: 'agentSession.archive', title: localize2('chatSession.archive', 'Archive'), icon: Lxicon.archive });
const remove = () => ({ id: 'agentSession.delete', title: localize2('sessions.list.delete', 'Delete'), icon: Lxicon.trash, destructive: true });
const pin = () => ({ id: 'sessions.list.togglePin', title: localize2('sessions.list.pin', 'Pin'), icon: Lxicon.pin });
const unpin = () => ({ title: localize2('sessions.list.unpin', 'Unpin'), icon: Lxicon.unpin });

const SessionMenuCanPin = new RawContextKey<boolean>('sessions.menu.canPin', false);
const SessionMenuCanRename = new RawContextKey<boolean>('sessions.menu.canRename', false);
const SessionMenuCanArchive = new RawContextKey<boolean>('sessions.menu.canArchive', false);
const SessionMenuCanDelete = new RawContextKey<boolean>('sessions.menu.canDelete', false);

function registerSessionActions(menuId: MenuId): void {
	const draft = SessionsMenuDraftContext.isEqualTo(true);
	const organize = ContextKeyExpr.or(SessionsMenuActiveConversationContext.isEqualTo(true), draft);
	const canPin = SessionMenuCanPin.isEqualTo(true);
	MenusRegistry.appendMenuItems([
		{ id: menuId, item: { when: ContextKeyExpr.and(canPin, SessionsMenuConversationPinnedContext.isEqualTo(false)), group: '1_state', order: 1, menuShortcut: 'P', command: pin() } },
		{ id: menuId, item: { when: ContextKeyExpr.and(canPin, SessionsMenuConversationPinnedContext.isEqualTo(true)), group: '1_state', order: 1, menuShortcut: 'P', command: { ...pin(), ...unpin() } } },
		{ id: menuId, item: { when: SessionMenuCanRename.isEqualTo(true), group: '1_state', order: 2, menuShortcut: 'R', command: rename() } },
		{ id: menuId, item: { when: organize, group: '2_organize', order: 1, command: moveToGroup() } },
		{ id: menuId, item: { when: organize, group: '2_organize', order: 2, command: addToProject() } },
		{ id: menuId, item: { when: SessionMenuCanArchive.isEqualTo(true), group: '4_manage', order: 1, menuShortcut: 'A', command: archive() } },
		{ id: menuId, item: { when: SessionMenuCanDelete.isEqualTo(true), group: '4_manage', order: 2, menuShortcut: menuDeleteKey, command: remove() } },
		// Discarding an unsaved draft skips the confirmation dialog.
		{ id: menuId, item: { when: draft, group: '4_manage', order: 2, command: remove() } },
	]);
}

export interface ChatMenuEntry {
	/** Workspace changes apply to the root thread even when a different version is selected. */
	readonly rootThreadId?: string;
	/** Fork and Open in new window follow the displayed version or branch. */
	readonly forkTarget?: IActiveSessionThread;
	readonly copy?: ConversationCopyOperations;
	/** Provider navigation, including chat versions. */
	readonly getActions?: (signal: AbortSignal, sidebarContainerId?: string) => readonly IAction[] | Promise<readonly IAction[]>;
	readonly setPinned?: (pinned: boolean) => void | Promise<void>;
	readonly rename?: (title: string) => Promise<void>;
	readonly archive?: () => Promise<boolean>;
	/** Deletes this chat after the host confirms the action. */
	readonly remove?: () => Promise<void>;
	/** Opaque profile identity for catalog preferences. */
	readonly preferenceKey?: string;
}

type ConversationMenuTarget = { readonly sessionId: string; readonly threadId?: string; } | { readonly catalogId: string; } | { readonly untitledSessionId: string; };

function isDisplayedConversation(target: ConversationMenuTarget, selection: SessionsViewSelection | undefined): boolean {
	if (selection?.kind === 'untitled') {
		return 'untitledSessionId' in target && selection.session.untitledSessionId === target.untitledSessionId;
	}
	return selection?.kind === 'session' && 'sessionId' in target
		&& selection.active.session.sessionId === target.sessionId && selection.active.threadId === target.threadId;
}

const groupDestinationPrefix = 'sessions.list.moveToGroup.';

export const conversationMenuPresentation = {
	iconPlacement: 'none',
	submenuClassName: 'ash-conversation-submenu',
	getCheckedActionsRepresentation: (action: IAction): 'radio' | 'checkbox' => action.id.startsWith(groupDestinationPrefix) ? 'radio' : 'checkbox',
} as const;

export async function createSessionGroup<T>(dialogs: IDialogService, create: (name: string) => Promise<T>): Promise<T | undefined> {
	let value = '';
	let detail: string | undefined;
	while (true) {
		const result = await dialogs.input({
			message: localize('sessions.list.newGroupTitle', 'New group'), detail,
			inputs: [{ placeholder: localize('sessions.list.groupName', 'Group name'), value }],
			primaryButton: localize('sessions.list.createGroup', 'Create group'),
		});
		if (!result.confirmed) return;
		value = result.values?.[0]?.trim() ?? '';
		detail = validateSessionGroupName(value);
		if (detail) continue;
		try {
			return await create(value);
		} catch (error) {
			if (isCancellationError(error)) return;
			detail = toErrorMessage(error);
		}
	}
}

function createMoveToGroupMenu(action: IAction, target: ConversationMenuTarget, tree: SessionGroupTree, commands: ICommandService): SubmenuAction {
	const { available, current } = tree.getDestinations('sessionId' in target ? target.sessionId : undefined);
	const destination = (sectionId: string | null, label: string): IAction => ({
		id: groupDestinationPrefix + (sectionId === null ? 'ungrouped' : `group.${sectionId}`),
		label, tooltip: label, enabled: true, checked: sectionId === current,
		run: () => sectionId === current ? undefined : commands.executeCommand(action.id, target, sectionId),
	});
	const create: IAction = {
		id: 'sessions.list.createGroup', label: localize('sessions.list.newGroup', 'New group…'), tooltip: '', enabled: true,
		run: () => commands.executeCommand(action.id, target, { choice: 'new' }),
	};
	const items = available.length ? Separator.join(
		available.map(group => destination(group.sectionId, tree.getLabel(group.sectionId))),
		[destination(null, localize('sessions.list.ungrouped', 'Ungrouped')), create],
	) : [create];
	return new SubmenuAction(action.id, action.label, items, action.icon);
}

export interface ConversationMenuOptions {
	readonly target: ConversationMenuTarget;
	/** The visible conversation affects the window action label, never its target. */
	readonly displayedSelection?: SessionsViewSelection;
	readonly pinned?: boolean;
	readonly catalog?: ChatMenuEntry;
	readonly copy?: ConversationCopyOperations;
	readonly continuation?: IAction;
	readonly projectMenu?: { readonly current?: string; readonly actions: readonly IAction[]; };
	readonly groups?: readonly MenuActionGroup[];
}

/** Resolve the same command placements against the captured row or title, never the current selection. */
export function conversationMenuActions(
	mode: 'chat' | 'code', menus: IMenuService, commands: ICommandService, context: IContextKeyService,
	sessions: ISessionsManagementService, groups: ISessionGroupsService, configuration: IConfigurationService, options: ConversationMenuOptions,
): IAction[] {
	const { target, catalog, continuation, projectMenu } = options;
	const saved = 'sessionId' in target;
	const draft = 'untitledSessionId' in target;
	const threadId = saved && (target.threadId ?? catalog?.rootThreadId);
	const thread = threadId ? { sessionId: target.sessionId, threadId } : undefined;
	const session = saved ? getSessionById(sessions, target.sessionId) : undefined;
	const local = saved && !session?.backendSessionId;
	const workspace = thread && !local ? getSessionWorkspaceMenuState(thread.sessionId, thread.threadId, sessions) : undefined;
	context.bufferChangeEvents(() => {
		SessionsMenuActiveConversationContext.bindTo(context).set(saved);
		SessionsMenuDraftContext.bindTo(context).set(draft);
		SessionsMenuConversationPinnedContext.bindTo(context).set(!!options.pinned);
		SessionMenuCanPin.bindTo(context).set(!catalog || !!catalog.setPinned);
		SessionMenuCanRename.bindTo(context).set(!catalog || !!catalog.rename);
		SessionMenuCanArchive.bindTo(context).set(saved || draft || !!catalog?.archive);
		SessionMenuCanDelete.bindTo(context).set(saved || !draft && !!catalog?.remove);
		SessionsMenuCanSetFolderContext.bindTo(context).set(!!workspace);
		SessionsMenuCanClearFolderContext.bindTo(context).set(!!workspace?.clearLabel);
		SessionsMenuWorkspaceIdleContext.bindTo(context).set(workspace?.enabled === true);
		SessionsMenuCanMoveConversationContext.bindTo(context).set(mode === 'code' && !!thread && !!sessions.getChatMoveDestinations?.(thread.sessionId, thread.threadId).length);
		CanContinueInPrimaryFolderContext.bindTo(context).set(!!continuation);
	});
	const menu = mode === 'code' ? Menus.SidebarCodeSessionContext : Menus.SidebarChatSessionContext;
	const copy = createConversationCopyMenu(catalog?.copy ?? options.copy);
	const conversation = catalog?.forkTarget ?? (session && thread ? { session, threadId: thread.threadId } : undefined);
	const fork = conversation && createConversationForkAction(mode, conversation, commands);
	return joinContextMenuGroups([
		...menus.getMenuActions(menu, { arg: thread ?? target }, context).map(([group, actions]): MenuActionGroup => [
			group, actions.flatMap(action => {
				if (action.id === 'agentSession.moveToGroup') return [createMoveToGroupMenu(action, target, groups.getTree(mode), commands)];
				if (action.id === 'agentSession.addToProject') return projectMenu?.actions ?? (local || draft ? [action] : []);
				if (action.id === 'sessions.openInNewWindow') {
					if (mode === 'chat' && (!conversation || session?.isArchived.get() !== false || session.getChat(conversation.threadId)?.isArchived.get() !== false)) return [];
					const windowTarget = saved && conversation ? { sessionId: target.sessionId, threadId: conversation.threadId } : target;
					const label = isDisplayedConversation(windowTarget, options.displayedSelection)
						? localize('sessions.layout.moveToWindow', 'Move to new window') : action.label;
					return [{ ...action, label, tooltip: label, run: () => commands.executeCommand(action.id, windowTarget) }];
				}
				return [action];
			}),
		]),
		['1_state', copy ? [copy] : []],
		['2_organize', !saved && !draft && projectMenu ? projectMenu.actions : []],
		['3_copy', fork ? [fork] : []],
		...(options.groups ?? []),
	]).map(action => {
		if (action.id === continuation?.id) return { ...action, run: () => continuation.run() };
		if (workspace && (action.id === 'agentSession.changeDirectory' || action.id === 'agentSession.clearDirectory')) {
			const label = action.id === 'agentSession.changeDirectory' ? workspace.label : workspace.clearLabel ?? action.label;
			return { ...action, label, tooltip: label, badge: workspace.busyBadge, run: () => action.run() };
		}
		if (action.id === 'agentSession.addToProject' && !projectMenu) return { ...action, run: () => commands.executeCommand(action.id, target) };
		if (action.id === 'agentSession.archive') {
			const archive = getChatSessionArchiveActionPresentation(getChatSessionArchiveActionWording(configuration)).archive;
			return { ...action, label: archive.title.value, tooltip: archive.title.value, icon: archive.icon, run: () => action.run() };
		}
		if (action.id === 'agentSession.delete' && 'catalogId' in target) {
			return { ...action, run: () => commands.executeCommand(action.id, { ...target, preferenceKey: catalog?.preferenceKey }) };
		}
		if (action.id === 'sessions.list.togglePin' && catalog?.setPinned) {
			const setPinned = catalog.setPinned;
			return { ...action, run: () => setPinned(!options.pinned) };
		}
		return action;
	});
}

function getSessionWorkspaceMenuState(sessionId: string, threadId: string, sessions: ISessionsManagementService) {
	if (threadId !== sessionId) return undefined;
	const session = getSessionById(sessions, sessionId);
	if (!session) return undefined;
	const enabled = sessions.canChangeDirectory?.(sessionId) === true;
	if (!enabled && !sessions.canChangeDirectory?.(sessionId, { ignoreActivity: true })) return undefined;
	return {
		enabled,
		clearLabel: session.workspace.get() && sessions.canClearDirectory?.(sessionId)
			? localize({ bundle: 'ash.sessions', key: 'sessions.directory.remove' }, 'Remove Working Directory') : undefined,
		label: session.workspace.get() ? localize('sessions.directory.change', 'Change Working Directory…') : localize({ bundle: 'ash.sessions', key: 'sessions.directory.set' }, 'Set Working Directory…'),
		busyBadge: enabled ? undefined : localize({ bundle: 'ash.sessions', key: 'sessions.directory.wait' }, 'Available when idle'),
	};
}

export function createSessionWorkspaceActions(sessionId: string, threadId: string, sessions: ISessionsManagementService, commands: ICommandService): IAction[] {
	const workspace = getSessionWorkspaceMenuState(sessionId, threadId, sessions);
	if (!workspace) return [];
	const actions: IAction[] = [{
		id: 'agentSession.changeDirectory',
		label: workspace.label,
		tooltip: '', enabled: workspace.enabled, icon: Lxicon.folder,
		badge: workspace.busyBadge,
		run: () => commands.executeCommand('agentSession.changeDirectory', sessionId),
	}];
	if (workspace.clearLabel) actions.push({
		id: 'agentSession.clearDirectory',
		label: workspace.clearLabel,
		tooltip: '', enabled: workspace.enabled, icon: Lxicon.remove,
		badge: workspace.busyBadge,
		run: () => commands.executeCommand('agentSession.clearDirectory', sessionId),
	});
	return actions;
}

/** The IDE's embedded Chat pane supplies its own window opener and uses IDE keybindings. */
export function createSessionItemActions(selection: SessionsViewSelection, commands: ICommandService, listModel: ISessionsListModelService, notifications: INotificationService, options: {
	readonly openInNewWindow?: () => Promise<unknown>;
}): readonly IAction[] {
	const { openInNewWindow } = options;
	const id = selection.kind === 'session' ? selection.active.session.sessionId : undefined;
	const target = selection.kind === 'untitled' ? { untitledSessionId: selection.session.untitledSessionId } : id;
	const pinned = selection.kind === 'session' && listModel.isSessionPinned(selection.active.session);
	const action = (commandId: string, label: string, icon: NonNullable<IAction['icon']>, ...args: unknown[]): IAction => ({
		id: commandId, label, icon, enabled: true, tooltip: '',
		run: () => commands.executeCommand(commandId, target, ...args).catch(error => notifications.error(String(error))),
	});
	const conversationAction = ({ id: commandId, title, icon }: ReturnType<typeof rename>, ...args: unknown[]): IAction => action(commandId, title.value, icon, ...args);
	const { title: deleteLabel, ...deleteCommand } = remove();
	const { title: pinLabel, icon: pinIcon } = pinned ? unpin() : pin();
	const copy = selection.kind === 'session' ? createConversationCopyMenu(sessionCopyOperations(selection.active, commands)) : undefined;
	return [
		action('sessions.list.togglePin', pinLabel.value, pinIcon),
		conversationAction(rename()),
		new Separator(),
		conversationAction(addToProject(Lxicon.newFolder)),
		conversationAction(moveToGroup()),
		...(copy ? [new Separator(), copy] : []),
		...(openInNewWindow ? [new Separator(), {
			...action('sessions.openInNewWindow', localize('sessions.list.openWindow', 'Open in new window'), Lxicon.linkExternal),
			run: () => openInNewWindow().catch(error => notifications.error(String(error)))
		}] : []),
		new Separator(),
		conversationAction(archive()),
		{
			...deleteCommand, label: deleteLabel.value, enabled: true, tooltip: '',
			run: () => commands.executeCommand(deleteCommand.id, id ?? selection).catch(error => notifications.error(String(error))),
		},
	];
}

export function registerSessionContextMenus(): void {
	registerSessionActions(Menus.SidebarChatSessionContext);
	registerSessionActions(Menus.SidebarCodeSessionContext);
}
