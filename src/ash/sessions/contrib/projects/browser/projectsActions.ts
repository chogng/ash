import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { SessionWorkspaceSelection } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import type { AgentWindowMode } from '../../../services/agentWindow/common/agentWindowService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService, type Project, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { groupChatList, IChatListCatalog } from '../../chat/browser/chatListModel.js';
import type { ConversationProjectEditor, SessionsCatalogProject } from '../../sessions/browser/views/sessionsCatalogList.js';
import { projectNameLabel, validateProjectName } from './projectName.js';
import { IProjectsViewService, type CatalogProjectAppearance } from './projectsViewService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { type MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IContextMenuMenuDelegate, IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { menuDeleteKey, Menus } from '../../../browser/menus.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';

export const CREATE_PROJECT_COMMAND = 'sessions.createProject';

export interface CreatedLocalProject {
	readonly projectId: string;
	readonly workspace?: SessionWorkspaceSelection;
}

export interface ProjectSelectionOptions {
	readonly behavior: 'select';
	readonly mode?: AgentWindowMode;
	readonly isCurrent: () => boolean;
}

export function createProjectForSelection(commands: ICommandService, isCurrent: () => boolean, mode?: AgentWindowMode): Promise<CreatedLocalProject | undefined> {
	return commands.executeCommand<CreatedLocalProject | undefined>(CREATE_PROJECT_COMMAND, { behavior: 'select', mode, isCurrent } satisfies ProjectSelectionOptions);
}

export const NEW_CODE_SESSION_IN_PROJECT_COMMAND = 'sessionsView.sectionNewSession';
export const ARCHIVE_PROJECT_COMMAND = 'projects.archive';
export const REMOVE_CODE_PROJECT_COMMAND = 'projects.removeCode';

export type ChatProjectEdit =
	| (({ readonly project: Project; } | { readonly conversation: ConversationProjectEditor; readonly catalogId?: string; readonly appearance?: CatalogProjectAppearance; }) & { readonly instructionsOnly?: boolean; })
	| { readonly title: string; readonly catalogId: string; readonly appearance: CatalogProjectAppearance; };

export async function readCatalogProjectEdit(
	catalogId: string, title: string, appearance: CatalogProjectAppearance | undefined,
	read: ((signal: AbortSignal) => Promise<ConversationProjectEditor>) | undefined, signal: AbortSignal,
): Promise<ChatProjectEdit> {
	if (read) {
		try {
			return { catalogId, conversation: await read(signal), appearance };
		} catch (error) {
			if (!appearance || signal.aborted || isCancellationError(error)) throw error;
		}
	}
	return { catalogId, title, appearance: appearance! };
}

export const SidebarProjectPinStateContext = new RawContextKey<'unpinned' | 'pinned' | 'busy'>('sidebarProject.pinState', 'unpinned');

const unpinProjectAction = {
	key: 'unpin', group: '2_organize', order: 0, icon: Lxicon.pinFilled, title: localize2('sessions.list.unpinProject', 'Unpin'),
} as const;

const sidebarProjectActions = [
	{ key: 'pin', group: '2_organize', order: 0, icon: Lxicon.pin, title: localize2('sessions.list.pinProject', 'Pin') },
	unpinProjectAction,
	{ key: 'rename', group: '2_organize', order: 1, icon: Lxicon.edit, title: localize2('sessions.list.rename', 'Rename') },
	{ key: 'copy', group: '2_organize', order: 2, icon: Lxicon.copy, title: localize2('projects.copy', 'Duplicate') },
	{ key: 'edit', group: '2_organize', order: 3, icon: Lxicon.gear, title: localize2({ bundle: 'ash.menu', key: 'edit' }, 'Edit') },
	{ key: 'manageBots', group: '2_organize', order: 4, icon: Lxicon.bot, title: localize2('sessions.projectBots.manage', 'Manage Bots') },
	{ key: 'archive', group: '4_manage', order: 1, icon: Lxicon.archive, title: localize2('projects.archive', 'Archive') },
	{ key: 'remove', group: '4_manage', order: 2, icon: Lxicon.trash, title: localize2('projects.delete', 'Delete'), destructive: true },
] as const;

type SidebarProjectAction = typeof sidebarProjectActions[number]['key'];

const projectMenuKeys: Record<SidebarProjectAction, string> = {
	pin: 'P', unpin: 'P', rename: 'R', copy: 'D', edit: 'E', manageBots: 'B', archive: 'A', remove: menuDeleteKey,
};

export function getProjectMenuHelp(): string {
	return localize('projects.menuShortcutHelp', 'Press Shift+F10 on a project to open its menu. While the menu is open, press P to pin or unpin, R to rename, E to edit, A to archive, or {0} to open the delete confirmation. In Code, press B to manage Bots.', menuDeleteKey);
}

export interface SidebarProjectMenuTarget {
	readonly projectId: string;
	readonly actions: Partial<Record<SidebarProjectAction, () => void | Promise<void>>>;
}

CommandsRegistry.registerMany(sidebarProjectActions.map(({ key }) => ({
	id: `sessions.sidebarProject.${key}`,
	handler: (_accessor, target) => {
		const run = (target as SidebarProjectMenuTarget | undefined)?.actions?.[key];
		if (typeof run === 'function') return run();
	},
})));

function registerSidebarProjectActions(menuId: MenuId): void {
	const toolbar = menuId === Menus.ProjectItemToolbar;
	const isChat = toolbar || menuId === Menus.SidebarChatProjectContext;
	for (const { key, group, order, title, ...appearance } of sidebarProjectActions) {
		if (isChat && key === 'manageBots') continue;
		if (key === 'copy' && menuId !== Menus.SidebarChatProjectContext) continue;
		const primary = toolbar && (key === 'pin' || key === 'unpin');
		const label = primary
			? key === 'pin' ? localize2('projects.pin', 'Pin project') : localize2('projects.unpin', 'Unpin project')
			: title;
		MenusRegistry.appendMenuItem(menuId, {
			command: {
				id: `sessions.sidebarProject.${key}`, title: label, ...appearance,
				precondition: isChat && (key === 'rename' || key === 'edit') ? ContextKeyExpr.not('sidebarProject.busy') : undefined,
				toggled: primary ? ContextKeyExpr.has('sidebarProject.unpin') : undefined,
			},
			menuShortcut: primary ? undefined : projectMenuKeys[key],
			group: primary ? 'navigation' : group, order, when: ContextKeyExpr.has(`sidebarProject.${key}`),
		});
	}
}

registerSidebarProjectActions(Menus.ProjectItemToolbar);
registerSidebarProjectActions(Menus.SidebarChatProjectContext);
registerSidebarProjectActions(Menus.SidebarCodeProjectContext);
const projectPinEnabled = SidebarProjectPinStateContext.isEqualTo('pinned');
MenusRegistry.appendMenuItems([{
	id: Menus.SessionSectionToolbar,
	item: {
		command: {
			id: `sessions.sidebarProject.${unpinProjectAction.key}`,
			title: localize2('projects.unpin', 'Unpin project'),
			icon: unpinProjectAction.icon,
			precondition: projectPinEnabled,
		},
		group: 'navigation',
		order: 1,
		when: ContextKeyExpr.or(projectPinEnabled, SidebarProjectPinStateContext.isEqualTo('busy')),
	},
}]);

export function bindProjectMenuContext(context: IContextKeyService, target: SidebarProjectMenuTarget): void {
	context.bufferChangeEvents(() => {
		for (const { key } of sidebarProjectActions) context.setContext(`sidebarProject.${key}`, !!target.actions[key]);
	});
}

export function showSidebarProjectMenu(contextMenus: IContextMenuService, context: IContextKeyService,
	mode: 'chat' | 'code', target: SidebarProjectMenuTarget, presentation: Pick<IContextMenuMenuDelegate, 'getAnchor' | 'menuTarget' | 'autoSelectFirstItem'>): void {
	bindProjectMenuContext(context, target);
	contextMenus.showContextMenu({
		menuId: mode === 'code' ? Menus.SidebarCodeProjectContext : Menus.SidebarChatProjectContext,
		contextKeyService: context,
		menuActionOptions: { arg: target },
		...presentation,
		iconPlacement: 'none',
	});
}

CommandsRegistry.register(ARCHIVE_PROJECT_COMMAND, async (accessor, id: unknown, scope: unknown): Promise<boolean> => {
	if (typeof id !== 'string' || !id || scope !== 'chat' && scope !== 'local' && scope !== 'catalog') {
		throw new TypeError(localize({ bundle: 'ash', key: 'projects.invalidId' }, 'Choose a valid project.'));
	}
	if (scope === 'catalog') {
		const dialogs = accessor.get(IDialogService);
		const catalog = accessor.get(IChatListCatalog);
		const project = groupChatList(catalog.sources.map(source => source.snapshot.get()), 'projects').find(group => group.key === id)?.project;
		if (!project?.archive || !await confirmProjectAction(dialogs, project.title, 'archive')) return false;
		return finishProjectAction(project.title, 'archive', project.archive);
	}
	return changeLocalProjectLifecycle(accessor, id, 'archive');
});

// Compatibility for existing Code keybindings. Both project menus use Archive and Delete.
CommandsRegistry.register(REMOVE_CODE_PROJECT_COMMAND, async (accessor, id: unknown): Promise<boolean> => {
	if (typeof id !== 'string' || !id) {
		throw new TypeError(localize({ bundle: 'ash', key: 'projects.invalidId' }, 'Choose a valid project.'));
	}
	return changeLocalProjectLifecycle(accessor, id, 'remove');
});

async function changeLocalProjectLifecycle(accessor: ServicesAccessor, id: string, action: 'archive' | 'remove'): Promise<boolean> {
	const codeContext = action === 'remove' ? accessor.get(IContextKeyService) : undefined;
	if (codeContext && codeContext.getValue(AgentWindowModeContext.key) !== 'code') return false;
	const dialogs = accessor.get(IDialogService);
	const projects = accessor.get(IProjectService);
	const view = action === 'archive' ? accessor.get(IProjectsViewService) : undefined;
	const catalog = accessor.getOptional(IChatListCatalog);
	const sessions = accessor.get(ISessionsManagementService);
	const project = await projects.read(id);
	if (project.archived || !await confirmProjectAction(dialogs, project.name, action)) return false;
	if (codeContext && codeContext.getValue(AgentWindowModeContext.key) !== 'code') return false;
	return finishProjectAction(project.name, action, async () => {
		const current = await projects.read(id);
		if (current.archived) return action === 'archive';
		if (current.sessionIds.length) {
			await sessions.refresh();
			await sessions.resolveSessions?.(current.sessionIds);
			// Membership can change while the catalog is loading.
			const latest = await projects.read(id);
			if (latest.archived) return action === 'archive';
			if (latest.revision !== current.revision) return false;
			if (sessions.state !== 'ready' || !sessions.primaryCatalogReady) return false;
			// Durable Project membership uses the primary host's raw Session IDs.
			const members = new Set(current.sessionIds);
			const active = sessions.sessions.filter(session => !session.backendSessionId && session.status === 'active' && members.has(session.sessionId));
			const pending = active.values();
			const failures: unknown[] = [];
			// Keep the project and its membership available for retry if any archive fails.
			await Promise.all(Array.from({ length: Math.min(3, active.length) }, async () => {
				for (const session of pending) {
					try {
						await sessions.archiveSession(session.sessionId, action === 'remove' ? 'projectRemoval' : undefined);
					} catch (error) {
						failures.push(error);
					}
				}
			}));
			if (failures.length === 1) throw failures[0];
			if (failures.length) throw new AggregateError(failures);
		}
		const external = new Set(current.externalConversationIds);
		if (external.size) {
			const latest = await projects.read(id);
			if (latest.archived) return action === 'archive';
			if (latest.revision !== current.revision) return false;
			let failure: unknown;
			for (const source of catalog?.sources ?? []) {
				if (!source.archiveProjectMembers) continue;
				try {
					const archived = await source.archiveProjectMembers(external);
					for (const reference of archived) external.delete(reference);
				} catch (error) {
					failure ??= error;
				}
				if (!external.size) break;
			}
			if (external.size) {
				if (failure) throw failure;
				return false;
			}
		}
		if (view) return view.archive(current);
		await projects.remove(current);
		return true;
	});
}

async function confirmProjectAction(dialogs: IDialogService, title: string, action: 'archive' | 'remove'): Promise<boolean> {
	const result = await dialogs.confirm(action === 'remove' ? {
		message: localize('projects.removeProjectConfirm', 'Remove project "{0}"?', title),
		detail: localize('projects.removeProjectDetail', 'The project will be permanently removed. Its chats and Code sessions will be archived.'),
		primaryButton: localize('projects.removeProjectButton', 'Remove'),
		destructive: true,
	} : {
		message: localize('projects.archiveConfirm', 'Archive project "{0}"?', title),
		detail: localize('projects.archiveDetail', 'Active chats and Code sessions in this project will be archived. Restoring the project leaves them archived.'),
		primaryButton: localize('projects.archive', 'Archive'),
	});
	return result.confirmed;
}

async function finishProjectAction(title: string, action: 'archive' | 'remove', run: () => Promise<boolean>): Promise<boolean> {
	const message = action === 'remove'
		? localize('projects.removeProjectIncomplete', 'Could not remove "{0}". Try again to continue.', title)
		: localize('projects.archiveIncomplete', 'Could not finish archiving "{0}". Try again to continue.', title);
	try {
		if (await run()) return true;
	} catch (error) {
		throw new Error(message, { cause: error });
	}
	throw new Error(message);
}

export type ProjectRenameTarget = ProjectSummary | ((signal: AbortSignal) => Promise<ConversationProjectEditor>);

/** Read the current details at submission so a rename preserves unrelated changes. */
export async function renameProject(projects: IProjectService, target: ProjectRenameTarget, name: string, signal: AbortSignal): Promise<void> {
	if (typeof target === 'function') {
		const editor = await target(signal);
		if (!signal.aborted && editor.details.name !== name) await editor.save({ ...editor.details, name });
	} else {
		const project = await projects.read(target.id);
		if (signal.aborted || project.name === name) return;
		if (project.archived) throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.project.unavailable' }, 'This project is unavailable. Choose another project.'));
		await projects.update(project, name, project.description, project.materials, project.primaryFolder);
	}
}

interface ProjectsActionOptions {
	readonly showDialog: (edit?: ChatProjectEdit, restoreFocus?: () => boolean) => void;
	readonly isVisible: () => boolean;
}

/** Routes catalog actions to the local project service or the conversation project's provider. */
export class ProjectsActions extends Disposable {
	private readonly pendingEdit = this._register(new MutableDisposable());

	constructor(
		private readonly options: ProjectsActionOptions,
		@IProjectService private readonly projects: IProjectService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IProjectsViewService private readonly view: IProjectsViewService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
	}

	projectMenuActions(project: SessionsCatalogProject, restore: () => boolean, onRemoved: () => void): SidebarProjectMenuTarget['actions'] {
		const { key, title, localProject, operations } = project;
		const remove = localProject ? { removesContents: false, run: () => this.view.remove(localProject) } : operations?.remove;
		return {
			edit: localProject || operations?.editDetails || project.appearance ? () => this.editProject(
				async signal => localProject ? { project: await this.projects.read(key) }
					: readCatalogProjectEdit(key, title, project.appearance, operations?.editDetails, signal), restore) : undefined,
			archive: localProject || operations?.archive ? async () => {
				if (await this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, key, localProject ? 'local' : 'catalog')) onRemoved();
			} : undefined,
			remove: remove ? async () => {
				if (!await confirmProjectDelete(this.dialogs, title, remove.removesContents) || await remove.run() === false) return;
				if (this.view.isPinned(key)) this.view.togglePinned(key);
				onRemoved();
			} : undefined,
		};
	}

	cancelPendingEdit(): void {
		this.pendingEdit.clear();
	}

	createProject(): void {
		this.options.showDialog();
	}

	restoreProject(restore: () => void | Promise<void | boolean>): void {
		void Promise.resolve().then(restore).catch(error => this.notifications.error(toErrorMessage(error)));
	}

	async renameProject(title: string, target: ProjectRenameTarget, restoreFocus: () => boolean): Promise<void> {
		const controller = new AbortController();
		this.pendingEdit.value = toDisposable(() => controller.abort());
		try {
			const name = (await this.quickInput.input({
				placeHolder: projectNameLabel(), value: title,
				validateInput: async value => validateProjectName(value.trim()),
			}))?.trim();
			if (name && name !== title && !controller.signal.aborted && this.options.isVisible()) {
				await renameProject(this.projects, target, name, controller.signal);
			}
		} catch (error) {
			if (!controller.signal.aborted && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		} finally {
			if (!controller.signal.aborted && this.options.isVisible()) restoreFocus();
		}
	}

	editConversationProject(read: (signal: AbortSignal) => Promise<ConversationProjectEditor>, instructionsOnly?: boolean): Promise<void> {
		return this.editProject(async signal => ({ conversation: await read(signal), instructionsOnly }));
	}

	async editProject(read: (signal: AbortSignal) => Promise<ChatProjectEdit>, restoreFocus?: () => boolean): Promise<void> {
		const controller = new AbortController();
		this.pendingEdit.value = toDisposable(() => controller.abort());
		try {
			const edit = await read(controller.signal);
			if (!controller.signal.aborted && this.options.isVisible()) this.options.showDialog(edit, restoreFocus);
		} catch (error) {
			if (!controller.signal.aborted && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		}
	}
}

export async function confirmProjectDelete(dialogs: IDialogService, title: string, removesContents: boolean): Promise<boolean> {
	const result = await dialogs.confirm({
		message: localize('projects.deleteConfirm', 'Delete project "{0}"?', title),
		detail: removesContents
			? localize('projects.deleteContentsDetail', 'This permanently deletes the project, its chats and instructions, and files stored only in the project.')
			: localize('projects.deleteDetail', 'The project and its material references will be removed. Chats, Code sessions and source files will be kept.'),
		primaryButton: localize('projects.delete', 'Delete'),
		destructive: true,
	});
	return result.confirmed;
}
