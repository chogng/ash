import type { ISessionListOrganization, ISessionProjectOrganization } from './sessionsListCommon.js';
import { Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { menuDeleteKey } from '../menus.js';
import { getProjectMenuHelp } from '../projects/projectsActions.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { newProjectLabel } from '../chat/sessionWorkspaceProjects.js';
import type { CatalogProjectCreator } from './sessionsCatalogList.js';

export function getSessionsListNavigationHelp(): string {
	return localize({ bundle: 'ash.sessions', key: 'sessions.list.navigationHelp' }, 'In the sessions list, press Home or End to move to the first or last row. Press {0} to start a draft.', '<keybinding:sessions.newSession>');
}

export function getSessionsListGroupingHelp(): string {
	return localize('sessions.list.groupingHelp', 'Press Tab to reach Group and sort on the first regular group. Under Group by, choose Projects & groups, Status, Repository, Environment or None. Only pinned projects appear in the sidebar. Unpinning a project returns its chats or sessions to the current grouping and preserves membership. Custom groups take precedence over pinned projects. None lists remaining chats or sessions in Recents. Sort by sets the order within each group. Chat and Code remember their choices separately. The menu also offers Expand All Projects or Collapse All Projects, and Create project when available. Reset Filters restores defaults. Use Undo in the notification to restore the previous settings.')
		+ '\n\n' + getProjectMenuHelp()
		+ '\n\n' + localize('sessions.list.menuShortcutHelp', 'Press Shift+F10 on a chat or session to open its menu. Use the keys shown next to the actions while the menu has focus. Press P to pin or unpin, R to rename, A to archive, or {0} to open the delete confirmation.', menuDeleteKey);
}

export function getSessionsListAttentionHelp(): string {
	return localize('sessions.list.attentionHelp', 'Grouping by Status puts requests for input and failures in Needs Attention. With other groupings, choose Show, then Needs Attention to surface requests for input and failing checks. Press Enter on a row to open it.');
}

export interface SessionListProjectOrganization extends ISessionProjectOrganization {
	readonly localSessionId?: string;
	readonly destinations: readonly { readonly id: string; readonly title: string; }[];
	readonly creator?: CatalogProjectCreator;
}

export type SessionListOrganization = ISessionListOrganization<SessionListProjectOrganization>;

export function sessionProjectOrganization(
	commands: ICommandService,
	sessionId: string,
	current: string | undefined,
	destinations: readonly { readonly id: string; readonly name: string; }[],
): SessionListProjectOrganization {
	return {
		localSessionId: sessionId, current,
		destinations: destinations.map(({ id, name }) => ({ id, title: name })),
		move: destination => commands.executeCommand<void>('agentSession.changeProject', sessionId, current, destination),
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
		const label = newProjectLabel();
		create.push({
			id: 'sessions.list.createProject.new', label, tooltip: label, icon: Lxicon.addLarge, enabled: true,
			run: () => run(() => commands.executeCommand<void>('agentSession.addToProject', project.localSessionId, { choice: 'new', from: project.current })),
		});
	} else if (createProject) {
		create.push({
			id: 'sessions.list.createProjectAndMove', label: newProjectLabel(), tooltip: newProjectLabel(), icon: Lxicon.addLarge, enabled: true,
			run: createProject,
		});
	}
	const destinations = Separator.join(targets, create);
	const actions: IAction[] = [];
	if (destinations.length) actions.push(project.current
		? new SubmenuAction('sessions.list.moveToProject', localize('sessions.list.moveToOtherProject', 'Change project'), destinations, projectIcon)
		: new SubmenuAction('agentSession.addToProject', localize('sessions.list.addToProject', 'Add to project'), destinations, projectIcon));
	if (project.current) actions.push({
		id: 'sessions.list.removeFromProject', label: localize('sessions.list.removeFromProject', 'Remove from project'),
		icon: Lxicon.projectsRemove, tooltip: '', enabled: true, run: () => run(() => project.move(undefined)),
	});
	return { current: project.current, actions };
}
