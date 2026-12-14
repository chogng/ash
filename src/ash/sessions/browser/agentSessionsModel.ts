import { type ISessionsListModelService } from '../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { Separator, SubmenuAction, type IAction } from '../../base/common/actions.js';
import { Lxicon } from '../../base/common/lxicons.js';
import type { ICommandService } from '../../platform/commands/common/commands.js';
import type { INotificationService } from '../../platform/notification/common/notification.js';
import type { SessionsViewSelection } from '../../workbench/services/sessions/browser/visibleSessions.js';
import type { ISessionsManagementService } from '../../workbench/contrib/sessions/common/sessionsManagement.js';
import { localize } from '../../nls.js';
import { MenusRegistry, type MenuId } from '../../platform/actions/common/actions.js';
import { Menus } from './menus.js';
import { SessionsMenuActiveConversationContext, SessionsMenuConversationPinnedContext } from '../common/contextkeys.js';
import { ContextKeyExpr } from '../../platform/contextkey/common/contextkey.js';
import type { ProjectScope } from '../../platform/projects/common/projectService.js';
import { chatExecutionWorkspace, type IActiveSessionThread } from '../../workbench/services/sessions/common/session.js';

export interface ConversationCopyOperations {
	readonly link?: () => Promise<void>;
	readonly markdown?: () => Promise<void>;
	readonly directory?: () => Promise<void>;
}

export function createConversationCopyMenu(copy: ConversationCopyOperations | undefined): SubmenuAction | undefined {
	if (!copy) return undefined;
	const actions: IAction[] = [];
	if (copy.link) actions.push({ id: 'sessions.copyDeepLink', label: localize('sessions.copy.deepLink', 'Copy Deep Link'), icon: Lxicon.copy, enabled: true, tooltip: '', run: copy.link });
	if (copy.markdown) actions.push({ id: 'sessions.copyAsMarkdown', label: localize('sessions.copy.markdown', 'Copy as Markdown'), icon: Lxicon.copy, enabled: true, tooltip: '', run: copy.markdown });
	if (copy.directory) actions.push({ id: 'sessions.copyWorkingDirectory', label: localize('sessions.copy.directory', 'Copy Working Directory'), icon: Lxicon.copy, enabled: true, tooltip: '', run: copy.directory });
	return actions.length ? new SubmenuAction('sessions.copyConversation', localize('sessions.copy.conversation', 'Copy'), actions, Lxicon.copy) : undefined;
}

export function sessionCopyOperations({ session, threadId }: IActiveSessionThread, commands: ICommandService) {
	const target = { sessionId: session.sessionId, threadId };
	const workspace = chatExecutionWorkspace(session, session.chats.find(chat => chat.threadId === threadId));
	return {
		link: () => commands.executeCommand<void>('workbench.action.chat.copySessionLink', target),
		markdown: () => commands.executeCommand<void>('workbench.action.chat.copyAll', target),
		directory: workspace ? () => commands.executeCommand<void>('sessions.copyWorkingDirectory', target) : undefined,
	};
}

const rename = () => ({ id: 'agentSession.rename', title: localize('sessions.list.rename', 'Rename'), icon: Lxicon.edit });
const moveToGroup = () => ({ id: 'agentSession.moveToGroup', title: localize('sessions.list.moveToGroup', 'Move to group'), icon: Lxicon.folders });
const addToProject = () => ({ id: 'agentSession.addToProject', title: localize('sessions.list.addToProject', 'Add to project'), icon: Lxicon.newFolder });
const archive = () => ({ id: 'agentSession.archive', title: localize('chatSession.archive', 'Archive'), icon: Lxicon.archive });
const remove = () => ({ id: 'agentSession.delete', title: localize('sessions.list.delete', 'Delete'), icon: Lxicon.trash, destructive: true });
const pin = () => ({ id: 'sessions.list.togglePin', title: localize('sessions.list.pin', 'Pin'), icon: Lxicon.pin });
const unpin = () => ({ title: localize('sessions.list.unpin', 'Unpin'), icon: Lxicon.unpin });

function registerSidebarSessionActions(menuId: MenuId): void {
	const when = SessionsMenuActiveConversationContext.isEqualTo(true);
	MenusRegistry.appendMenuItems([
		{ id: menuId, item: { when: ContextKeyExpr.and(when, SessionsMenuConversationPinnedContext.isEqualTo(false)), group: '1_edit', order: 1, command: pin() } },
		{ id: menuId, item: { when: ContextKeyExpr.and(when, SessionsMenuConversationPinnedContext.isEqualTo(true)), group: '1_edit', order: 1, command: { ...pin(), ...unpin() } } },
		{ id: menuId, item: { when, group: '1_edit', order: 2, command: rename() } },
		{ id: menuId, item: { when, group: '2_organize', order: 1, command: addToProject() } },
		{ id: menuId, item: { when, group: '2_organize', order: 2, command: moveToGroup() } },
		{ id: menuId, item: { when, group: '3_remove', order: 1, command: archive() } },
		{ id: menuId, item: { when, group: '3_remove', order: 2, command: remove() } },
	]);
}

registerSidebarSessionActions(Menus.SidebarChatSessionContext);
registerSidebarSessionActions(Menus.SidebarCodeSessionContext);

export function getSessionWorkspaceMenuState(sessionId: string, threadId: string, sessions: ISessionsManagementService) {
	if (threadId !== sessionId) return undefined;
	const session = sessions.sessions.find(session => session.sessionId === sessionId);
	if (!session) return undefined;
	const enabled = sessions.canChangeDirectory?.(sessionId) === true;
	if (!enabled && !sessions.canChangeDirectory?.(sessionId, { ignoreActivity: true })) return undefined;
	return {
		enabled,
		clearLabel: session.workspace && sessions.canClearDirectory?.(sessionId)
			? localize({ bundle: 'ash.sessions', key: 'sessions.directory.remove' }, 'Remove Workspace') : undefined,
		label: session.workspace ? localize('sessions.directory.change', 'Change Workspace…') : localize({ bundle: 'ash.sessions', key: 'sessions.directory.set' }, 'Set Workspace…'),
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

/** Session menus share captured-target commands; the host supplies the project scope and window opener. */
export function createSessionItemActions(selection: SessionsViewSelection, commands: ICommandService, listModel: ISessionsListModelService, notifications: INotificationService, options: {
	readonly projectScope: ProjectScope;
	readonly openInNewWindow?: () => Promise<unknown>;
	readonly didPin?: (sessionId: string) => void;
}): readonly IAction[] {
	const { projectScope, openInNewWindow, didPin } = options;
	const id = selection.kind === 'session' ? selection.active.session.sessionId : undefined;
	const target = selection.kind === 'untitled' ? { untitledSessionId: selection.session.untitledSessionId } : id;
	const pinned = selection.kind === 'session' && listModel.isSessionPinned(selection.active.session);
	const action = (commandId: string, label: string, icon: NonNullable<IAction['icon']>, ...args: unknown[]): IAction => ({
		id: commandId, label, icon, enabled: true, tooltip: '',
		run: () => commands.executeCommand(commandId, target, ...args).catch(error => notifications.error(String(error))),
	});
	const conversationAction = ({ id: commandId, title, icon }: ReturnType<typeof rename>, ...args: unknown[]): IAction => action(commandId, title, icon, ...args);
	const { title: deleteLabel, ...deleteCommand } = remove();
	const { title: pinLabel, icon: pinIcon } = pinned ? unpin() : pin();
	const copy = selection.kind === 'session' ? createConversationCopyMenu(sessionCopyOperations(selection.active, commands)) : undefined;
	return [
		{
			...action('sessions.list.togglePin', pinLabel, pinIcon),
			run: async () => {
				try { const id = await commands.executeCommand<string>('sessions.list.togglePin', target); didPin?.(id); }
				catch (error) { notifications.error(String(error)); }
			}
		},
		conversationAction(rename()),
		new Separator(),
		conversationAction(addToProject(), projectScope),
		conversationAction(moveToGroup()),
		...(copy ? [new Separator(), copy] : []),
		...(openInNewWindow ? [new Separator(), {
			...action('sessions.openInNewWindow', localize('sessions.list.openWindow', 'Open in new window'), Lxicon.linkExternal),
			run: () => openInNewWindow().catch(error => notifications.error(String(error)))
		}] : []),
		new Separator(),
		conversationAction(archive()),
		{
			...deleteCommand, label: deleteLabel, enabled: true, tooltip: '',
			run: () => commands.executeCommand(deleteCommand.id, id ?? selection).catch(error => notifications.error(String(error))),
		},
	];
}
