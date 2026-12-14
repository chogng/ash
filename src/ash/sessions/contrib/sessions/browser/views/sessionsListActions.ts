import { getActiveElement } from '../../../../../base/browser/dom.js';
import { Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import type { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { IProjectService } from '../../../../../platform/projects/common/projectService.js';
import { menuDeleteKey } from '../../../../browser/menus.js';
import { renderInlineRenameInput, showInlineRenameInput } from '../../../../browser/parts/titlebar/inlineRenameInput.js';
import { getProjectMenuHelp } from '../../../projects/browser/projectsActions.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { newProjectLabel, projectFromFolderLabel } from '../../../chat/browser/sessionWorkspaceProjects.js';
import type { CatalogProjectCreator } from './sessionsCatalogList.js';

export function startRowRename(row: HTMLElement, store: DisposableStore, notifications: INotificationService, options: {
	readonly name: string;
	readonly label?: string;
	readonly rename: (title: string) => Promise<void>;
	readonly validate?: (title: string) => string | undefined;
	readonly finish: (restoreFocus: boolean) => void;
}): HTMLInputElement {
	const { name, rename, finish, validate = (title: string): string | undefined => title && Array.from(title).length <= 256
		? undefined : localize('sessions.titlebar.invalidName', 'Enter a name with 1 to 256 characters.') } = options;
	let saving = false;
	const save = async (): Promise<void> => {
		if (saving) return;
		const title = input.value.trim();
		const error = validate(title);
		if (error) {
			input.setCustomValidity(error);
			input.setAttribute('aria-invalid', 'true');
			input.reportValidity();
			return;
		}
		if (title === name) {
			finish(true);
			return;
		}
		saving = input.readOnly = true;
		try {
			await rename(title);
			finish(getActiveElement(input.ownerDocument) === input);
		} catch (error) {
			if (!store.isDisposed) {
				saving = input.readOnly = false;
				notifications.error(toErrorMessage(error));
				if (getActiveElement(input.ownerDocument) !== input) finish(false);
			}
		}
	};
	const input = renderInlineRenameInput(row, {
		label: options.label ?? localize('sessions.titlebar.sessionName', 'Session name'),
		onAccept: () => { void save(); },
		onCancel: () => { if (!saving) finish(true); },
		onBlur: () => { if (!saving) finish(false); },
	}, store);
	showInlineRenameInput(input, name);
	return input;
}

export function getSessionsListNavigationHelp(): string {
	return localize({ bundle: 'ash.sessions', key: 'sessions.list.navigationHelp' }, 'Press Home in the sidebar to reach New Chat in Chat or New Session in Code. Press Enter or Space to start a draft. Press Down Arrow to move into the list. The shortcut to start a draft is {0}.', '<keybinding:sessions.newSession>');
}

export function getSessionsListGroupingHelp(): string {
	return localize('sessions.list.groupingHelp', 'In the Projects heading, use Tab to reach the toolbar and Left or Right Arrow to move between actions. Press Enter or Space on Expand All Projects or Collapse All Projects to show or hide the items in this section. Open More Chat Actions in Chat or More Sessions Actions in Code. Find this button in Projects, or in Recents when using Flat List. Under Group By, choose Projects to browse by project or Flat List to see recent chats or sessions together. Chat and Code remember their choices separately. Sort By changes the order of the list. Under Show, choose Include Task Run Chats in Chat or Include Task Run Sessions in Code. Items hidden individually stay hidden. Reset Filters restores the defaults. Use Undo in the notification to restore the previous settings.')
		+ '\n\n' + getProjectMenuHelp()
		+ '\n\n' + localize('sessions.list.menuShortcutHelp', 'Press Shift+F10 on a chat or session to open its menu. Use the keys shown next to the actions while the menu has focus. Press P to pin or unpin, R to rename, A to archive, or {0} to open the delete confirmation.', menuDeleteKey);
}

export function getSessionsListAttentionHelp(): string {
	return localize('sessions.list.attentionHelp', 'In the list menu, choose Show, then Needs Attention to group chats or sessions waiting for input or with failing checks. Press Enter on a row to open it.');
}

export interface SessionListProjectOrganization {
	readonly localSessionId?: string;
	readonly current?: string;
	readonly destinations: readonly { readonly id: string; readonly title: string; }[];
	readonly creator?: CatalogProjectCreator;
	move(projectId: string | undefined): Promise<void>;
}

export interface SessionListOrganization {
	readonly pinned?: boolean;
	readonly setPinned?: (pinned: boolean) => void | Promise<void>;
	readonly moveToGroup?: (id: string | null) => Promise<void>;
	readonly project?: SessionListProjectOrganization;
}

export function sessionProjectOrganization(
	projects: IProjectService,
	sessionId: string,
	current: string | undefined,
	destinations: readonly { readonly id: string; readonly name: string; }[],
): SessionListProjectOrganization {
	return {
		localSessionId: sessionId, current,
		destinations: destinations.map(({ id, name }) => ({ id, title: name })),
		move: destination => projects.moveSession(sessionId, current, destination),
	};
}

export function sessionListProjectActions(
	commands: ICommandService,
	project: SessionListProjectOrganization,
	run: (operation: () => Promise<void>) => Promise<void>,
	createProject?: () => void,
): { current?: string; actions: readonly IAction[]; } {
	const projectIcon = Lxicon.projects;
	const targets = project.destinations.filter(({ id }) => id !== project.current).map(({ id, title }): IAction => ({
		id: `sessions.list.moveToProject.${id}`, label: title, tooltip: title,
		icon: projectIcon, enabled: true, run: () => run(() => project.move(id)),
	}));
	const create: IAction[] = [];
	if (project.localSessionId) {
		for (const choice of ['new', 'folder'] as const) {
			const label = choice === 'new' ? newProjectLabel() : projectFromFolderLabel();
			create.push({
				id: `sessions.list.createProject.${choice}`, label, tooltip: label, icon: choice === 'new' ? Lxicon.add : Lxicon.newFolder, enabled: true,
				run: () => run(() => commands.executeCommand<void>('agentSession.addToProject', project.localSessionId, { choice, from: project.current })),
			});
		}
	} else if (createProject) {
		create.push({
			id: 'sessions.list.createProjectAndMove', label: newProjectLabel(), tooltip: newProjectLabel(), icon: Lxicon.add, enabled: true,
			run: createProject,
		});
	}
	const destinations = Separator.join(targets, create);
	const actions: IAction[] = [];
	if (destinations.length) actions.push(project.current
		? new SubmenuAction('sessions.list.moveToProject', localize('sessions.list.moveToOtherProject', 'Move to another project'), destinations, projectIcon)
		: new SubmenuAction('agentSession.addToProject', localize('sessions.list.addToProject', 'Add to project'), destinations, projectIcon));
	if (project.current) actions.push({
		id: 'sessions.list.removeFromProject', label: localize('sessions.list.removeFromProject', 'Remove from project'),
		tooltip: '', enabled: true, run: () => run(() => project.move(undefined)),
	});
	return { current: project.current, actions };
}
