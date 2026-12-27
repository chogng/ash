import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { Action2, registerAction2 } from '../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../platform/instantiation/common/instantiation.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { IProgressService, ProgressLocation } from '../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { CancellationTokenSource, CancellationToken } from '../../../base/common/cancellation.js';
import { canceled } from '../../../base/common/errors.js';
import { localize, localize2 } from '../../../nls.js';
import { IDevContainerAgentHostService } from '../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { AgentWindowModeContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SessionsCategories } from '../../../workbench/contrib/sessions/common/categories.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { selectionFromWorkspace } from '../../../workbench/services/sessions/common/workspaceSelection.js';
import { SessionWorkspaceFolderPicker } from '../../../workbench/contrib/sessions/browser/chat/sessionWorkspacePicker.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { CHAT_VIEW_ID } from '../../../workbench/contrib/chat/common/chat.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';

registerAction2(class NewDevContainerSession extends Action2 {
	constructor() {
		super({
			id: 'sessions.newDevContainerSession',
			title: localize2('sessions.devContainer.new', 'New Session in Dev Container...'),
			category: SessionsCategories.Sessions,
			f1: true,
			precondition: AgentWindowModeContext.isEqualTo('code'),
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const contextKeys = accessor.get(IContextKeyService);
		if (contextKeys.getValue(AgentWindowModeContext.key) !== 'code') return;
		const workspace = selectionFromWorkspace(accessor.get(IWorkspaceContextService).getWorkspace());
		using selection = accessor.get(IInstantiationService).createInstance(SessionWorkspaceFolderPicker);
		const source = workspace.type === 'local' ? workspace
			: workspace.type === 'provider' && workspace.providerId === 'ash.dev-containers' ? { type: 'local' as const, root: workspace.workspace }
				: await selection.pick(workspace.type === 'multiple' ? workspace.folders : [], target => target.type === 'local');
		if (!source || source.type !== 'local' || contextKeys.getValue(AgentWindowModeContext.key) !== 'code') { return; }
		const containers = accessor.get(IDevContainerAgentHostService);
		const sessions = accessor.get(ISessionsManagementService);
		const views = accessor.get(IViewsService);
		const commands = accessor.get(ICommandService);
		const sessionViews = accessor.get(ISessionsService);
		await withOperation(accessor.get(IProgressService), localize('sessions.devContainer.connecting', 'Checking Dev Container...'), async token => {
			if (!await containers.isAvailable(source.root, token)) {
				throw new Error(localize('sessions.devContainer.requirements', 'Dev Containers require Docker, the Dev Container CLI, and a workspace with devcontainer.json.'));
			}
			if (token.isCancellationRequested) { throw canceled(); }
			if (contextKeys.getValue(AgentWindowModeContext.key) !== 'code') return;
			const draft = sessions.createNewSession(localize('sessions.devContainer.draft', 'Dev Container Chat'), source, LOCAL_AGENT_HOST_PROVIDER_ID);
			sessions.setUntitledSessionWorkspace(draft.sessionId, source, { devContainer: true });
			await commands.executeCommand('sessions.open.code');
			await sessionViews.openUntitledSession(draft.sessionId);
			await views.focusView(CHAT_VIEW_ID);
		});
	}
});

for (const operation of ['stop', 'remove'] as const) {
	registerAction2(class ControlDevContainer extends Action2 {
		constructor() {
			super({
				id: `sessions.devContainer.${operation}`,
				title: operation === 'stop'
					? localize2('sessions.devContainer.stop', 'Stop Dev Container...')
					: localize2('sessions.devContainer.remove', 'Remove Dev Container...'),
				category: SessionsCategories.Sessions,
				f1: true,
				precondition: AgentWindowModeContext.isEqualTo('code'),
			});
		}
		async run(accessor: ServicesAccessor): Promise<void> {
			const contextKeys = accessor.get(IContextKeyService);
			if (contextKeys.getValue(AgentWindowModeContext.key) !== 'code') return;
			const service = accessor.get(IDevContainerAgentHostService);
			const sessions = accessor.get(ISessionsManagementService);
			const quickInput = accessor.get(IQuickInputService);
			const dialogs = accessor.get(IDialogService);
			const progress = accessor.get(IProgressService);
			const targets = await service.getTargets(CancellationToken.None);
			if (contextKeys.getValue(AgentWindowModeContext.key) !== 'code') return;
			const choices = sessions.untitledSessions.flatMap(session => session.workspace.type === 'provider' && session.workspace.providerId === 'ash.dev-containers' ? [{ label: session.title, description: session.workspace.workspace, workspace: session.workspace.workspace }] : []);
			for (const session of sessions.sessions) {
				const runtime = session.workspace.get()?.runtime;
				if (runtime?.providerId === 'ash.dev-containers') { choices.push({ label: session.title.get(), description: runtime.workspace, workspace: runtime.workspace }); }
			}
			for (const target of targets) {
				if (target.type === 'provider') { choices.push({ label: target.workspace, description: target.root, workspace: target.workspace }); }
			}
			const choice = await quickInput.pick(choices.filter((item, index) => choices.findIndex(other => other.workspace === item.workspace) === index), {
				placeHolder: localize('sessions.devContainer.select', 'Select a Dev Container workspace'),
			});
			if (!choice || contextKeys.getValue(AgentWindowModeContext.key) !== 'code') return;
			if (operation === 'remove') {
				const { confirmed } = await dialogs.confirm({
					message: localize('sessions.devContainer.removeQuestion', 'Remove this Dev Container?'),
					detail: choice.workspace, detailPresentation: 'resource',
					primaryButton: localize('sessions.devContainer.confirmRemove', 'Remove this container'),
					destructive: true,
				});
				if (!confirmed || contextKeys.getValue(AgentWindowModeContext.key) !== 'code') return;
			}
			const title = operation === 'stop'
				? localize('sessions.devContainer.stopping', 'Stopping Dev Container...')
				: localize('sessions.devContainer.removing', 'Removing Dev Container...');
			await withOperation(progress, title, token => operation === 'stop'
				? service.stopContainer(choice.workspace, token)
				: service.removeContainer(choice.workspace, token));
		}
	});
}

async function withOperation<T>(progress: IProgressService, title: string, operation: (token: CancellationToken) => Promise<T>): Promise<T> {
	using cancellation = new CancellationTokenSource();
	return await progress.withProgress({ location: ProgressLocation.Notification, title, cancellable: true },
		() => operation(cancellation.token), () => cancellation.cancel());
}
