import { isRecord } from '../../../../base/common/types.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { projectsViewId } from './projectsView.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { IProjectDialogService } from './projectDialogService.js';
import type { CreatedLocalProject, ProjectSelectionOptions } from '../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { revealCodeProjectCreationTarget } from './projectsViewActions.js';

function isSelection(value: unknown): value is ProjectSelectionOptions {
	return isRecord(value) && value.behavior === 'select' && typeof value.isCurrent === 'function'
		&& (value.mode === undefined || value.mode === 'chat' || value.mode === 'code');
}

export async function createProject(accessor: ServicesAccessor, argument?: unknown): Promise<CreatedLocalProject | undefined> {
	const selection = isSelection(argument) ? argument : undefined;
	const context = accessor.get(IContextKeyService);
	const currentMode = () => context.getValue<AgentWindowMode>(AgentWindowModeContext.key) ?? 'chat';
	const initialMode = currentMode();
	const isCurrent = () => currentMode() === initialMode && (selection?.isCurrent() ?? true);
	if (!isCurrent()) return;
	const selectionOwner = selection ? accessor.get(ILayoutService).activeContainer : undefined;
	return (selection?.mode ?? initialMode) === 'code'
		? createCodeProject(accessor, selectionOwner, isCurrent)
		: createChatProject(accessor, selectionOwner, isCurrent);
}

async function createChatProject(accessor: ServicesAccessor, selectionOwner: HTMLElement | undefined, isCurrent: () => boolean): Promise<CreatedLocalProject | undefined> {
	if (selectionOwner) {
		const created = await accessor.get(IProjectDialogService).showLocalChatProjectDialog(selectionOwner, isCurrent);
		return isCurrent() ? created : undefined;
	}
	accessor.get(ICustomViewService).showCustomView(projectsViewId, { state: 'create', preserveFocus: true });
}

async function createCodeProject(accessor: ServicesAccessor, selectionOwner: HTMLElement | undefined, isCurrent: () => boolean): Promise<CreatedLocalProject | undefined> {
	const dialogs = accessor.get(IProjectDialogService);
	const sessions = accessor.get(ISessionsService);
	const commands = accessor.get(ICommandService);
	const container = selectionOwner ?? (await revealCodeProjectCreationTarget(accessor.get(IViewsService)))?.element;
	if (!container || !isCurrent()) return;
	const created = await dialogs.showCodeProjectDialog(container, undefined, isCurrent);
	if (!created || !isCurrent() || sessions.navigationRevision !== created.navigationRevision) return;
	const { projectId, workspace } = created;
	if (selectionOwner) return { projectId, workspace };
	sessions.openNewSession(undefined, { providerId: LOCAL_AGENT_HOST_PROVIDER_ID, projectId, workspace });
	await commands.executeCommand('sessions.open.code', 'conversation');
}
