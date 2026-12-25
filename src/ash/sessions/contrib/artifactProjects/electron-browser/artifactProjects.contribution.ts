import { localize, localize2 } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService, type IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { PICK_WORKSPACE_FOLDER_COMMAND_ID } from '../../../../workbench/browser/actions/workspaceCommands.js';
import { ResourceSchemeContext, WorkspaceFolderCountContext } from '../../../../workbench/common/contextkeys.js';
import { ExplorerRootContext } from '../../../../workbench/contrib/files/common/files.js';
import { resolveFileResource } from '../../../../workbench/contrib/files/browser/fileCommands.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { registerArtifactCatalogSource } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { handoffArtifactToCodeCommand } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactProjectService, ArtifactProjectService } from './artifactProjectService.js';

registerSingleton(IArtifactProjectService, ArtifactProjectService, InstantiationType.Delayed);
registerArtifactCatalogSource(accessor => accessor.get(IArtifactProjectService));

CommandsRegistry.register('sessions.artifacts.openProjectInCode', async (accessor, id) => {
	const context = accessor.get(IContextKeyService);
	if (typeof id !== 'string' || !isUUID(id) || context.getValue(AgentWindowModeContext.key) !== 'chat') return;
	const commands = accessor.get(ICommandService);
	const folder = await accessor.get(IArtifactProjectService).folder(id);
	if (context.getValue(AgentWindowModeContext.key) !== 'chat') return;
	if (await commands.executeCommand(handoffArtifactToCodeCommand, folder)) return folder;
});

const codeFolder = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('code'), ContextKeyExpr.notEquals(WorkspaceFolderCountContext.key, 0));

for (const mode of ['link', 'copy'] as const) registerAction2(class SaveProjectArtifact extends Action2 {
	constructor() {
		super({
			id: mode === 'link' ? 'sessions.artifacts.linkProject' : 'sessions.artifacts.copyProject', f1: true, precondition: codeFolder,
			title: mode === 'link' ? localize2({ bundle: 'ash.sessions', key: 'sessions.projects.link' }, 'Link to Artifacts')
				: localize2({ bundle: 'ash.sessions', key: 'sessions.projects.copy' }, 'Save Independent Copy in Artifacts'),
			menu: {
				id: MenuId.ExplorerContext, group: '2_workspace', order: mode === 'link' ? 20 : 21,
				when: ContextKeyExpr.and(codeFolder, ExplorerRootContext.isEqualTo(true), ResourceSchemeContext.isEqualTo('file'))
			},
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const context = accessor.get(IContextKeyService);
		if (!context.contextMatchesRules(codeFolder)) return;
		const workspace = accessor.get(IWorkspaceContextService);
		const current = workspace.getWorkspace();
		const commands = accessor.get(ICommandService);
		const notifications = accessor.get(INotificationService);
		const projects = accessor.get(IArtifactProjectService);
		const local = current.folders.filter(folder => folder.uri.scheme === 'file' && !folder.uri.authority);
		const resource = arg === undefined ? undefined : URI.isUri(arg) ? arg : resolveFileResource(accessor, arg);
		const folder = arg !== undefined ? local.find(item => resource && extUriBiasedIgnorePathCase.isEqual(item.uri, resource))
			: current.folders.length === 1 ? local[0] : await commands.executeCommand<IWorkspaceFolder | undefined>(PICK_WORKSPACE_FOLDER_COMMAND_ID);
		if (!folder || workspace.getWorkspace() !== current || !context.contextMatchesRules(codeFolder)) return;
		if (!local.some(item => extUriBiasedIgnorePathCase.isEqual(item.uri, folder.uri))) return;
		if (await projects.save(folder.uri, mode)) notifications.status(localize({ bundle: 'ash.sessions', key: 'sessions.projects.saved' }, 'Saved {0} to Artifacts.', folder.name), { hideAfter: 5000 });
	}
});
