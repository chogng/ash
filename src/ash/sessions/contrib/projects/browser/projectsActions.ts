import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService, type Project } from '../../../../platform/projects/common/projectService.js';
import { groupChatList, IChatListCatalog } from '../../chat/browser/chatListModel.js';
import type { ConversationProjectEditor } from '../../sessions/browser/views/sessionsCatalogList.js';
import { IProjectsViewService, type CatalogProjectAppearance } from './projectsViewService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { type MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IContextMenuMenuDelegate, IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { Menus } from '../../../browser/menus.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';

export const CREATE_PROJECT_COMMAND = 'sessions.createProject';
export const NEW_CODE_SESSION_IN_PROJECT_COMMAND = 'sessionsView.sectionNewSession';
export const ARCHIVE_PROJECT_COMMAND = 'projects.archive';
export const REMOVE_CODE_PROJECT_COMMAND = 'projects.removeCode';

export type ChatProjectEdit =
	| (({ readonly project: Project; } | { readonly conversation: ConversationProjectEditor; readonly appearance?: CatalogProjectAppearance; }) & { readonly instructionsOnly?: boolean; })
	| { readonly title: string; readonly appearance: CatalogProjectAppearance; };

export async function readCatalogProjectEdit(
	title: string, appearance: CatalogProjectAppearance | undefined,
	read: ((signal: AbortSignal) => Promise<ConversationProjectEditor>) | undefined, signal: AbortSignal,
): Promise<ChatProjectEdit> {
	if (read) {
		try {
			return { conversation: await read(signal), appearance };
		} catch (error) {
			if (!appearance || signal.aborted || isCancellationError(error)) throw error;
		}
	}
	return { title, appearance: appearance! };
}

export const SidebarProjectPinStateContext = new RawContextKey<'unpinned' | 'pinned' | 'busy'>('sidebarProject.pinState', 'unpinned');

const unpinProjectAction = {
	key: 'unpin', group: '1_edit', order: 0, icon: Lxicon.pinFilled, title: localize('sessions.list.unpinProject', 'Unpin'),
} as const;

const sidebarProjectActions = [
	{ key: 'pin', group: '1_edit', order: 0, icon: Lxicon.pin, title: localize('sessions.list.pinProject', 'Pin') },
	unpinProjectAction,
	{ key: 'edit', group: '2_appearance', order: 1, icon: Lxicon.gear, title: localize({ bundle: 'ash.menu', key: 'edit' }, 'Edit') },
	{ key: 'memory', group: '2_appearance', order: 2, icon: Lxicon.brain, title: localize('projects.projectMemories', 'Project memory') },
	{ key: 'manageBots', group: '2_bots', order: 1, icon: Lxicon.bot, title: localize('sessions.projectBots.manage', 'Manage Bots') },
	{ key: 'archive', group: '3_remove', order: 1, icon: Lxicon.archive, title: localize('projects.archive', 'Archive') },
	{ key: 'remove', group: '3_remove', order: 2, icon: Lxicon.trash, title: localize('projects.delete', 'Delete'), destructive: true },
	{ key: 'removeCode', group: '3_remove', order: 1, icon: Lxicon.close, title: localize('projects.removeProject', 'Remove project'), destructive: true },
] as const;

type SidebarProjectAction = typeof sidebarProjectActions[number]['key'];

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

function registerSidebarProjectActions(menuId: MenuId, editTitle: string): void {
	const toolbar = menuId === Menus.ProjectItemToolbar;
	const isChat = toolbar || menuId === Menus.SidebarChatProjectContext;
	for (const { key, group, order, title, ...appearance } of sidebarProjectActions) {
		if (isChat ? key === 'manageBots' || key === 'removeCode' : key === 'memory' || key === 'archive' || key === 'remove') continue;
		const primary = toolbar && (key === 'pin' || key === 'unpin');
		const label = primary
			? key === 'pin' ? localize('projects.pin', 'Pin project') : localize('projects.unpin', 'Unpin project')
			: key === 'edit' ? editTitle : title;
		MenusRegistry.appendMenuItem(menuId, {
			command: {
				id: `sessions.sidebarProject.${key}`, title: label, ...appearance,
				toggled: primary ? ContextKeyExpr.has('sidebarProject.unpin') : undefined,
			},
			group: primary ? 'navigation' : group, order, when: ContextKeyExpr.has(`sidebarProject.${key}`),
		});
	}
}

const projectSettings = localize('projects.settings', 'Project settings');
registerSidebarProjectActions(Menus.ProjectItemToolbar, projectSettings);
registerSidebarProjectActions(Menus.SidebarChatProjectContext, projectSettings);
registerSidebarProjectActions(Menus.SidebarCodeProjectContext, localize({ bundle: 'ash.menu', key: 'edit' }, 'Edit'));
const projectPinEnabled = SidebarProjectPinStateContext.isEqualTo('pinned');
MenusRegistry.appendMenuItems([{
	id: Menus.SessionSectionToolbar,
	item: {
		command: {
			id: `sessions.sidebarProject.${unpinProjectAction.key}`,
			title: localize('projects.unpin', 'Unpin project'),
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
	mode: 'chat' | 'code', target: SidebarProjectMenuTarget, presentation: Pick<IContextMenuMenuDelegate, 'getAnchor' | 'menuTarget'>): void {
	bindProjectMenuContext(context, target);
	contextMenus.showContextMenu({
		menuId: mode === 'code' ? Menus.SidebarCodeProjectContext : Menus.SidebarChatProjectContext,
		contextKeyService: context,
		menuActionOptions: { arg: target },
		...presentation,
		menuWidth: 'content',
		autoSelectFirstItem: true,
	});
}

CommandsRegistry.register(ARCHIVE_PROJECT_COMMAND, async (accessor, id: unknown, scope: unknown): Promise<boolean> => {
	if (typeof id !== 'string' || !id || scope !== 'chat' && scope !== 'catalog') {
		throw new TypeError(localize({ bundle: 'ash', key: 'projects.invalidId' }, 'Choose a valid project.'));
	}
	if (scope === 'catalog') {
		const dialogs = accessor.get(IDialogService);
		const catalog = accessor.get(IChatListCatalog);
		const project = groupChatList(catalog.sources.map(source => source.snapshot.get()), 'projects').find(group => group.key === id)?.project;
		if (!project?.archive || !await confirmProjectAction(dialogs, project.title, 'archive')) return false;
		return finishProjectAction(project.title, 'archive', project.archive);
	}
	return changeLocalProjectLifecycle(accessor, id, scope);
});

CommandsRegistry.register(REMOVE_CODE_PROJECT_COMMAND, async (accessor, id: unknown): Promise<boolean> => {
	if (typeof id !== 'string' || !id) {
		throw new TypeError(localize({ bundle: 'ash', key: 'projects.invalidId' }, 'Choose a valid project.'));
	}
	return changeLocalProjectLifecycle(accessor, id, 'code');
});

async function changeLocalProjectLifecycle(accessor: ServicesAccessor, id: string, scope: 'chat' | 'code'): Promise<boolean> {
	const codeContext = scope === 'code' ? accessor.get(IContextKeyService) : undefined;
	if (codeContext && codeContext.getValue(AgentWindowModeContext.key) !== 'code') return false;
	const dialogs = accessor.get(IDialogService);
	const projects = accessor.get(IProjectService);
	const view = scope === 'chat' ? accessor.get(IProjectsViewService) : undefined;
	const catalog = scope === 'chat' ? accessor.get(IChatListCatalog) : undefined;
	const sessions = accessor.get(ISessionsManagementService);
	const project = await projects.read(id, scope);
	const action = scope === 'code' ? 'remove' : 'archive';
	if (project.archived || !await confirmProjectAction(dialogs, project.name, action)) return false;
	if (codeContext && codeContext.getValue(AgentWindowModeContext.key) !== 'code') return false;
	return finishProjectAction(project.name, action, async () => {
		const current = await projects.read(id, scope);
		if (current.archived) return action === 'archive';
		if (current.sessionIds.length) {
			await sessions.refresh();
			await sessions.resolveSessions?.(current.sessionIds);
			// Membership can change while the catalog is loading.
			const latest = await projects.read(id, scope);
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
						await sessions.archiveSession(session.sessionId, scope === 'code' ? 'projectRemoval' : undefined);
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
			const latest = await projects.read(id, scope);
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
		detail: localize('projects.removeProjectDetail', 'The project will be permanently removed. Its sessions will be archived.'),
		primaryButton: localize('projects.removeProjectButton', 'Remove'),
		destructive: true,
	} : {
		message: localize('projects.archiveConfirm', 'Archive project "{0}" and its chats?', title),
		detail: localize('projects.archiveDetail', 'This archives every active chat in the project. Restoring the project leaves those chats archived.'),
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

interface ProjectsActionOptions {
	readonly showDialog: (edit?: ChatProjectEdit, restoreFocus?: () => boolean) => void;
	readonly isVisible: () => boolean;
}

/** Routes catalog actions to the local project service or the conversation project's provider. */
export class ProjectsActions extends Disposable {
	private readonly readConversationProject = this._register(new MutableDisposable());

	constructor(
		private readonly options: ProjectsActionOptions,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
	}

	cancelPendingEdit(): void {
		this.readConversationProject.clear();
	}

	createProject(): void {
		this.options.showDialog();
	}

	restoreProject(restore: () => void | Promise<void | boolean>): void {
		void Promise.resolve().then(restore).catch(error => this.notifications.error(toErrorMessage(error)));
	}

	editConversationProject(read: (signal: AbortSignal) => Promise<ConversationProjectEditor>, instructionsOnly?: boolean): Promise<void> {
		return this.editProject(async signal => ({ conversation: await read(signal), instructionsOnly }));
	}

	async editProject(read: (signal: AbortSignal) => Promise<ChatProjectEdit>, restoreFocus?: () => boolean): Promise<void> {
		const controller = new AbortController();
		this.readConversationProject.value = toDisposable(() => controller.abort());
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
			: localize('projects.deleteDetail', 'The project and its material references will be removed. Chats and source files will be kept.'),
		primaryButton: localize('projects.delete', 'Delete'),
		destructive: true,
	});
	return result.confirmed;
}
