import { getActiveSessionById, getSessionById, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { NEXT_SESSION_COMMAND, PREVIOUS_SESSION_COMMAND } from '../parts/sessionSwipeNavigation.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { inQuickInputContext } from '../../../../../platform/quickinput/browser/quickInput.js';
import { TerminalContextKeys } from '../../../terminal/common/terminalContextKey.js';
import { ISessionsListModelService, type SessionListTarget } from '../sessionsListModelService.js';
import { isRecord } from '../../../../../base/common/types.js';
import { getAgentSessionId } from '../../../chat/browser/agentSessions/agentSessionsService.js';
import { newProjectLabel } from '../chat/sessionWorkspaceProjects.js';
import { captureSessionActionTarget, resolveSessionThreadSelection } from '../sessionActionsService.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { ICustomViewService } from '../customView.js';
import { Menus } from '../menus.js';
import { SCHEDULED_CUSTOM_VIEW_ID } from '../automationsConstants.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { SessionsEditorToolContext, SessionsSettingsVisibleContext, SessionsSidebarCustomizationContext, SessionsMenuActiveConversationContext, SessionsMenuDraftContext, SessionsMenuCanSetFolderContext, SessionsMenuCanClearFolderContext, SessionsMenuWorkspaceIdleContext, AgentWindowModeContext, CodeConversationPageContext, getAgentWindowMode } from '../../common/sessionContextKeys.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { pointerNavigation } from '../../../../services/sessions/common/agentWindowService.js';
import { ISessionsService } from '../sessionsService.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { projectFolders, IProjectService } from '../../../../../platform/projects/common/projectService.js';
import { getSessionGroupSectionId, ISessionGroupsService, type SessionGroupDestination } from '../sessionGroupsService.js';
import { SessionsListStateStorage } from './sessionsListStateStorage.js';
import { pickSessionGroup } from './sessionGroupDialog.js';
import { createSessionGroup } from './sessionsListActions.js';
import { ISessionsConversationService } from '../../../../services/sessions/common/sessionsConversation.js';
import { pickSessionDestination } from '../sessionsPicker.js';
import { ITerminalProcessService } from '../../../../../platform/terminal/common/terminal.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { getSessionWindowMode, sessionWorkspaceUri, type ISession } from '../../../../services/sessions/common/session.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { createProjectForSelection, NEW_CODE_SESSION_IN_PROJECT_COMMAND } from '../projects/projectsActions.js';
import { ContinueInPrimaryFolderAction } from '../projectContinuation.js';

const canCloseSession = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), AgentWindowModeContext.isEqualTo('code'));
const scheduledAvailable = ContextKeyExpr.and(ContextKeyExpr.or(AgentWindowModeContext.isEqualTo('chat'), AgentWindowModeContext.isEqualTo('code')), ContextKeyExpr.has('sessions.scheduledAvailable'));

const sessionNavigationWhen = ContextKeyExpr.and(
	IsSessionsWindowContext.isEqualTo(true),
	ContextKeyExpr.not(SessionsEditorToolContext.key),
	ContextKeyExpr.not(SessionsSettingsVisibleContext.key),
	ContextKeyExpr.not(SessionsSidebarCustomizationContext.key),
	ContextKeyExpr.not(TerminalContextKeys.focus.key),
	ContextKeyExpr.not(inQuickInputContext.key),
);

function registerSessionNavigation(command: string, target: SessionListTarget, keybinding?: number): void {
	CommandsRegistry.register(command, accessor => {
		const mode = accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key);
		if (mode === 'chat' || mode === 'code') accessor.get(ISessionsListModelService).navigateSession(mode, target);
	});
	if (keybinding !== undefined) {
		KeybindingsRegistry.registerKeybindingRule({ command, keybinding, when: sessionNavigationWhen, priority: KeybindingWeight.SessionsContrib });
	}
}

function sessionActionTarget(accessor: ServicesAccessor, argument: unknown, useActive = false) {
	return captureSessionActionTarget(accessor.get(ISessionsManagementService), accessor.get(IStorageService), accessor.get(IChatSessionNavigationService), argument, useActive);
}

function resolveWorkspaceSessionId(sessions: ISessionsManagementService, argument: unknown): string | undefined {
	if (typeof argument === 'string') return argument;
	const target = resolveSessionThreadSelection(sessions, argument);
	return target && target.active.threadId === target.active.session.sessionId ? target.active.session.sessionId : undefined;
}

function workspaceServices(accessor: ServicesAccessor) {
	return {
		dialogs: accessor.get(IDialogService),
		copies: accessor.get(IWorkingCopyService),
		terminals: accessor.getOptional(ITerminalProcessService),
	};
}

async function workspaceImpact(session: ISession, { copies, terminals }: ReturnType<typeof workspaceServices>): Promise<string | undefined> {
	const roots = [session.privateWorkspace.get() ?? session.workspace.get(), ...session.chats.get().map(chat => chat.privateWorkspace.get() ?? chat.workspace.get())]
		.flatMap(folder => folder ? [sessionWorkspaceUri(folder)] : []);
	const dirty = copies.dirtyWorkingCopies.some(copy => roots.some(root => extUriBiasedIgnorePathCase.isEqualOrParent(copy.resource, root)));
	if (dirty) return localize({ bundle: 'ash.sessions', key: 'sessions.directory.unsaved' }, 'The current working directory has unsaved changes.');
	// A background command can outlive the turn that started a preview.
	if (!terminals?.backgroundShells || session.providerId && session.providerId !== LOCAL_AGENT_HOST_PROVIDER_ID) return undefined;
	const signal = AbortSignal.timeout(2000);
	for (const chat of session.chats.get()) {
		try {
			const snapshot = await terminals.backgroundShells({ sessionId: session.sessionId, threadId: chat.threadId }, undefined, signal);
			if (snapshot.commands.length) return localize({ bundle: 'ash.sessions', key: 'sessions.directory.running' }, 'Background commands are still running in this working directory.');
		} catch {
			return localize({ bundle: 'ash.sessions', key: 'sessions.directory.unknown' }, 'Ash could not check for running background commands.');
		}
	}
	return undefined;
}

async function confirmWorkspaceChange(services: ReturnType<typeof workspaceServices>, session: ISession, path: string | null): Promise<boolean> {
	const message = await workspaceImpact(session, services);
	if (!message) return true;
	const { confirmed } = await services.dialogs.confirm({
		message,
		detail: localize({ bundle: 'ash.sessions', key: 'sessions.directory.artifactsDetail' }, 'Files will stay in {0}. Switching does not save edits or restart previews. Chat history and artifact links will be kept.', (session.privateWorkspace.get() ?? session.workspace.get())!.root),
		primaryButton: path === null ? localize({ bundle: 'ash.sessions', key: 'sessions.directory.remove' }, 'Remove Working Directory')
			: localize({ bundle: 'ash.sessions', key: 'sessions.directory.switch' }, 'Change Working Directory'),
	});
	return confirmed;
}

async function updateWorkspace(sessions: ISessionsManagementService, services: ReturnType<typeof workspaceServices>, session: ISession, path: string | null): Promise<void> {
	const id = session.sessionId;
	const current = () => {
		const saved = getSessionById(sessions, id);
		return saved && saved.privateWorkspace.get()?.root === session.privateWorkspace.get()?.root && saved.workspace.get()?.root === session.workspace.get()?.root && saved.workspace.get()?.authorityId === session.workspace.get()?.authorityId
			&& sessions.canChangeDirectory?.(id) && (path !== null || sessions.canClearDirectory?.(id)) ? saved : undefined;
	};
	const saved = current();
	if (!saved || !sessions.changeDirectory) return;
	const workspace = saved.privateWorkspace.get() ?? saved.workspace.get();
	if (workspace) {
		if (path !== null && extUriBiasedIgnorePathCase.isEqual(sessionWorkspaceUri(workspace), URI.file(path))) return;
		if (!await confirmWorkspaceChange(services, saved, path) || !current()) return;
	}
	try {
		await sessions.changeDirectory(id, path);
		status(path === null ? localize({ bundle: 'ash.sessions', key: 'sessions.directory.removed' }, 'Working directory removed.')
			: localize({ bundle: 'ash.sessions', key: 'sessions.workspace.enabled' }, 'Working directory set to {0}.', path));
	} catch (error) {
		if (!isCancellationError(error)) throw error;
	}
}

const canOpenCodeConversationInNewWindow = ContextKeyExpr.and(canCloseSession, CodeConversationPageContext.isEqualTo(true));

export function registerSessionsViewActions(): void {
	// Swipe navigation uses the relative commands. Editors retain Alt+Up/Down.
	registerSessionNavigation(PREVIOUS_SESSION_COMMAND, 'previous');
	registerSessionNavigation(NEXT_SESSION_COMMAND, 'next');
	const modifier = isMacintosh ? KeyMod.WinCtrl : KeyMod.Alt;
	for (let digit = 1; digit <= 9; digit++) {
		registerSessionNavigation('sessionsViewPane.openSessionAtIndex' + digit, digit === 9 ? 'last' : digit - 1,
			modifier | (KeyCode.Digit0 + digit));
	}

	registerAction2(class CloseSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsViewPane.closeSession', title: localize2('sessions.closeSession', 'Close Session'),
				f1: true, precondition: canCloseSession,
			});
		}

		override run(accessor: ServicesAccessor): void {
			if (!accessor.get(IContextKeyService).contextMatchesRules(canCloseSession)) return;
			const sessions = accessor.get(ISessionsService);
			const selection = sessions.codeHost.selection.get();
			if (!selection) return;
			sessions.closeVisibleSelection(selection);
		}
	});

	registerAction2(class ManageScheduledTasksAction extends Action2 {
		constructor() {
			super({
				id: 'sessionsView.manageScheduledTasks',
				title: localize2('scheduled.title', 'Scheduled'),
				icon: Lxicon.hourglass,
				precondition: scheduledAvailable,
				toggled: ContextKeyExpr.and(ContextKeyExpr.has('sessions.activity.scheduledSelected'), ContextKeyExpr.not('sessions.scheduledTaskSelected')),
				menu: { id: Menus.ActivityBar, group: 'navigation', order: 20, when: scheduledAvailable },
			});
		}

		override run(accessor: ServicesAccessor, source?: unknown): void {
			if (accessor.get(IContextKeyService).contextMatchesRules(scheduledAvailable)) {
				accessor.get(ICustomViewService).showCustomView(SCHEDULED_CUSTOM_VIEW_ID, source === pointerNavigation ? pointerNavigation : undefined);
			}
		}
	});

	registerAction2(class NewSessionForWorkspaceAction extends Action2 {
		constructor() {
			super({
				id: NEW_CODE_SESSION_IN_PROJECT_COMMAND,
				title: localize2('sessions.list.newProjectSession', 'New session in this project'),
				icon: Lxicon.add,
			});
		}

		override async run(accessor: ServicesAccessor, target?: unknown): Promise<void> {
			const projectId = target && typeof target === 'object' && 'projectId' in target ? target.projectId : undefined;
			if (typeof projectId !== 'string' || !projectId.trim()) {
				throw new TypeError(localize('projects.invalidId', 'Choose a valid project.'));
			}
			const context = accessor.get(IContextKeyService);
			if (context.getValue(AgentWindowModeContext.key) !== 'code') return;
			const sessions = accessor.get(ISessionsService);
			const projects = accessor.get(IProjectService);
			const commands = accessor.get(ICommandService);
			const notifications = accessor.get(INotificationService);
			const revision = sessions.navigationRevision;
			let pageChanged = false;
			using pageListener = context.onDidChangeContext(event => {
				for (const key of event.keys) {
					if (key === AgentWindowModeContext.key || key.startsWith('sessions.activity.') && key.endsWith('Selected')) pageChanged = true;
				}
			});
			const stillCurrent = () => !pageChanged && revision === sessions.navigationRevision;
			try {
				const project = await projects.read(projectId, 'code');
				if (!stillCurrent()) return;
				if (project.archived) {
					throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.project.unavailable' }, 'This project is unavailable. Choose another project.'));
				}
				const folder = project.primaryFolder ?? projectFolders(project)[0];
				sessions.openNewSession(undefined, {
					providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
					projectId,
					workspace: folder ? { type: 'local', root: folder.fsPath } : { type: 'current' },
				});
			} catch (error) {
				if (stillCurrent() && !isCancellationError(error)) notifications.error(toErrorMessage(error));
				return;
			}
			await commands.executeCommand('sessions.open.code', 'conversation');
		}
	});

	registerAction2(class AddSessionToProjectAction extends Action2 {
		constructor() { super({ id: 'agentSession.addToProject', title: localize2('sessions.list.addToProject', 'Add to project') }); }

		override async run(accessor: ServicesAccessor, argument?: unknown, creation?: unknown): Promise<void> {
			const target = sessionActionTarget(accessor, argument);
			const sessions = accessor.get(ISessionsManagementService);
			const projects = accessor.get(IProjectService);
			const input = accessor.get(IQuickInputService);
			const commands = accessor.get(ICommandService);
			const id = isRecord(argument) && 'untitledSessionId' in argument ? undefined : getAgentSessionId(argument);
			const context = accessor.get(IContextKeyService);
			const scope = getAgentWindowMode(context);
			const current = () => getAgentWindowMode(context) === scope
				&& (!id || sessions.sessions.some(item => item.sessionId === id && item.isArchived.get() === false && !item.backendSessionId));
			if (!current()) return;
			const from = isRecord(creation) && typeof creation.from === 'string' ? creation.from : undefined;
			let create = isRecord(creation) && creation.choice === 'new';
			let destination: string | undefined;
			if (!create) {
				const available = (await projects.list(scope)).filter(project => !project.archived && !project.sessionIds?.includes(id ?? ''));
				if (!current()) return;
				const selected = await pickSessionDestination(input, localize('sessions.list.addToProject', 'Add to project'), [
					...available.map(project => ({ label: project.name, id: project.id })),
					{ label: newProjectLabel(), id: 'new', create: true },
				]);
				if (!selected || !current()) return;
				if (selected.create) create = true;
				else destination = selected.id;
			}
			if (create) destination = (await createProjectForSelection(commands, current))?.projectId;
			if (!destination || !current()) return;
			const session = await target.resolve();
			if (!current()) return;
			if (session.backendSessionId) throw new Error(localize('sessions.list.projectHost', 'Projects can only include chats from this host.'));
			await commands.executeCommand('agentSession.changeProject', session.sessionId, from, destination);
		}
	});

	CommandsRegistry.register('agentSession.changeProject', async (accessor, id, from, to) => {
		if (typeof id !== 'string' || from !== undefined && typeof from !== 'string' || to !== undefined && typeof to !== 'string') return;

		if (from === to) return;
		const projects = accessor.get(IProjectService);
		const context = accessor.get(IContextKeyService);
		const scope = getAgentWindowMode(context);
		const sessions = accessor.get(ISessionsManagementService);
		const current = () => {
			const target = getActiveSessionById(sessions, id);
			return target?.backendSessionId ? undefined : target;
		};
		const session = current();
		if (!session) return;
		const directory = (item: ISession | undefined) => (item?.privateWorkspace.get() ?? item?.workspace.get())?.root;
		const services = directory(session) ? workspaceServices(accessor) : undefined;
		const destination = to ? await projects.read(to, scope) : undefined;
		if (destination?.archived || from && !(await projects.read(from, scope)).sessionIds.includes(id)) {
			throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.project.unavailable' }, 'This project is unavailable. Choose another project.'));
		}
		const primary = destination && (destination.primaryFolder ?? projectFolders(destination)[0]);
		const previous = directory(session);
		const root = primary?.fsPath ?? await sessions.getPrivateSessionFolder?.(id);
		if (getAgentWindowMode(context) !== scope) return;
		const change = root !== undefined && (!previous || !extUriBiasedIgnorePathCase.isEqual(URI.file(previous), URI.file(root)));
		if (change) {
			if (!sessions.canChangeDirectory?.(id) || !sessions.changeDirectory) {
				throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.directory.changeUnavailable' }, 'This session cannot change directories right now.'));
			}
			if (services && !await confirmWorkspaceChange(services, session, root)) return;
			if (getAgentWindowMode(context) !== scope || !current() || directory(current()) !== previous) return;
			await sessions.changeDirectory(id, root);
		}
		try {
			if (from) await projects.moveSession(id, from, to);
			else if (destination && !destination.sessionIds.includes(id)) await projects.addSession(destination, id);
		} catch (error) {
			if (change && directory(current()) === root) await sessions.changeDirectory!(id, previous ?? null);
			throw error;
		}
	});

	registerAction2(class MoveSessionToGroupAction extends Action2 {
		constructor() { super({ id: 'agentSession.moveToGroup', title: localize2('sessions.list.moveToGroup', 'Move to group') }); }

		override async run(accessor: ServicesAccessor, argument?: unknown, destination?: unknown): Promise<void> {
			const target = sessionActionTarget(accessor, argument);
			const groups = accessor.get(ISessionGroupsService);
			const mode = accessor.getOptional(IContextKeyService)?.getValue(AgentWindowModeContext.key) === 'code' ? 'code' : 'chat';
			const tree = groups.getTree(mode);
			const { available, current } = tree.getDestinations(target.sessionId);
			const dialogs = accessor.get(IDialogService);
			const list = accessor.get(ISessionsListModelService);
			const sidebar = new SessionsListStateStorage(mode, accessor.get(IStorageService));
			const move = async (to: SessionGroupDestination) => {
				const session = await target.resolve();
				await groups.move(session.sessionId, to);
				if (to === null) return;
				if (list.isSessionPinned(session)) list.unpinSession(session);
				const parentId = typeof to === 'string' ? to : to.parentId;
				if (parentId) sidebar.saveBulkCollapseState(tree.getPath(parentId).map(group => getSessionGroupSectionId(group.sectionId)), false);
			};
			// Direct invocations without a submenu still need a destination picker.
			if (destination === undefined && available.length) {
				const container = accessor.get(ILayoutService).activeContainer;
				const host = accessor.getOptional(IHostService);
				const selected = await pickSessionGroup(container, host, available.map(({ sectionId }) => ({ sectionId, label: tree.getLabel(sectionId) })), current);
				if (!selected) return;
				destination = selected.sectionId;
			}
			if (typeof destination === 'string' || destination === null) {
				if (destination === current || destination !== null && !available.some(group => group.sectionId === destination)) return;
				await move(destination);
				return;
			}
			if (destination !== undefined && !(isRecord(destination) && destination.choice === 'new')) return;
			await createSessionGroup(dialogs, name => move({ newGroup: name, parentId: current ?? undefined }));
		}
	});

	registerAction2(class ClearSessionDirectoryAction extends Action2 {
		constructor() {
			super({
				id: 'agentSession.clearDirectory', title: localize2({ bundle: 'ash.sessions', key: 'sessions.directory.remove' }, 'Remove Working Directory'),
				icon: Lxicon.remove, precondition: SessionsMenuWorkspaceIdleContext.isEqualTo(true),
				menu: [Menus.SidebarChatSessionContext, Menus.SidebarCodeSessionContext].map(id => ({
					id, group: '2_organize', order: 7, when: SessionsMenuCanClearFolderContext.isEqualTo(true),
				})),
			});
		}

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			const sessions = accessor.get(ISessionsManagementService);
			const id = resolveWorkspaceSessionId(sessions, argument);
			const session = getSessionById(sessions, id);
			if (session?.workspace.get()) await updateWorkspace(sessions, workspaceServices(accessor), session, null);
		}
	});

	registerAction2(class SetSessionDirectoryAction extends Action2 {
		constructor() {
			super({
				id: 'agentSession.changeDirectory', title: localize2({ bundle: 'ash.sessions', key: 'sessions.directory.set' }, 'Set Working Directory…'),
				icon: Lxicon.folder, precondition: SessionsMenuWorkspaceIdleContext.isEqualTo(true),
				menu: [Menus.SidebarChatSessionContext, Menus.SidebarCodeSessionContext].map(id => ({
					id, group: '2_organize', order: 6, when: SessionsMenuCanSetFolderContext.isEqualTo(true),
				})),
			});
		}

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			const sessions = accessor.get(ISessionsManagementService);
			const id = resolveWorkspaceSessionId(sessions, argument);
			if (!id || !sessions.canChangeDirectory?.(id) || !sessions.changeDirectory) return;
			const session = getSessionById(sessions, id);
			if (!session) return;
			const services = workspaceServices(accessor);
			const pick = sessions.getDirectoryPicker?.(id);
			let path: string | undefined;
			if (pick) {
				path = await pick();
			} else {
				const [folder] = await accessor.get(IFileDialogService).showOpenDialog({
					title: session.workspace.get() ? localize('sessions.directory.change', 'Change Working Directory…') : localize({ bundle: 'ash.sessions', key: 'sessions.directory.set' }, 'Set Working Directory…'),
					canSelectFolders: true, canSelectFiles: false, canSelectMany: false, availableFileSystems: ['file'],
				}) ?? [];
				if (folder?.scheme === 'file' && !folder.authority) path = folder.fsPath;
			}
			if (path) await updateWorkspace(sessions, services, session, path);
		}
	});

	registerAction2(ContinueInPrimaryFolderAction);

	registerAction2(class OpenSessionInNewWindowAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.openInNewWindow', title: localize2('sessions.list.openWindow', 'Open in new window'), icon: Lxicon.linkExternal,
				menu: [
					{ id: MenuId.CommandPalette, when: canOpenCodeConversationInNewWindow },
					{ id: Menus.SidebarChatSessionContext, group: 'navigation', order: 1, when: SessionsMenuActiveConversationContext.isEqualTo(true) },
					{ id: Menus.SidebarCodeSessionContext, group: 'navigation', order: 1, when: ContextKeyExpr.or(SessionsMenuActiveConversationContext.isEqualTo(true), SessionsMenuDraftContext.isEqualTo(true)) },
				],
			});
		}

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			if (argument === undefined && !accessor.get(IContextKeyService).contextMatchesRules(canOpenCodeConversationInNewWindow)) return;
			const sessions = accessor.get(ISessionsManagementService);
			const view = accessor.get(ISessionsService);
			const conversations = accessor.get(ISessionsConversationService);
			let selection = view.codeHost.selection.get();
			if (argument !== undefined) {
				if (!argument || typeof argument !== 'object') throw new TypeError(localize('chatSession.target.invalid', 'Choose a valid session.'));
				if (Reflect.get(argument, 'kind') === 'untitled') {
					const id = Reflect.get(Reflect.get(argument, 'session') ?? {}, 'untitledSessionId');
					const session = sessions.untitledSessions.find(candidate => candidate.untitledSessionId === id);
					selection = session ? { kind: 'untitled', session } : undefined;
				} else if (Reflect.get(argument, 'kind') === 'session') {
					const active = Reflect.get(argument, 'active');
					const id = active && Reflect.get(Reflect.get(active, 'session') ?? {}, 'sessionId');
					const threadId = active && Reflect.get(active, 'threadId');
					const session = getActiveSessionById(sessions, id);
					selection = session?.chats.get().some(chat => chat.threadId === threadId && chat.isArchived.get() === false) ? { kind: 'session', active: { session, threadId } } : undefined;
				} else selection = resolveSessionThreadSelection(sessions, argument);
			}
			if (!selection) throw new Error(localize('chatSession.target.invalid', 'Choose a valid session.'));
			if (selection.kind === 'untitled' || getSessionWindowMode(selection.active.session) === 'code') {
				view.activateSelection(selection);
			}
			await conversations.openInNewWindow(selection);
		}
	});
}
