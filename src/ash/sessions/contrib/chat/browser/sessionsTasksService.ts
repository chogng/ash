import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { IAppServerApi } from '../../../../platform/agentHost/common/appServerApi.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IPathService } from '../../../../platform/path/common/pathService.js';
import { IFileSearchService } from '../../../../platform/search/common/fileSearch.js';
import { isRemoteResource } from '../../../../platform/remote/common/remote.js';
import { ITerminalProcessService } from '../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService, sessionWorkspaceFolderId, WorkbenchState, type IWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustApi, IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { hasSessionWorkspaceProjection } from '../../../../workbench/contrib/sessions/browser/workspaceFolderManagement.js';
import { BackgroundTaskService } from '../../../../workbench/contrib/tasks/browser/taskService.js';
import { ITaskService } from '../../../../workbench/contrib/tasks/common/taskService.js';
import { BrowserTerminalProfileResolverService } from '../../../../workbench/contrib/terminal/browser/terminalProfileResolverService.js';
import { TerminalProfileService } from '../../../../workbench/contrib/terminal/browser/terminalProfileService.js';
import { ITerminalProfileResolverService, ITerminalProfileService } from '../../../../workbench/contrib/terminal/common/terminal.js';
import { ConfigurationResolverService } from '../../../../workbench/services/configurationResolver/browser/configurationResolverService.js';
import { IConfigurationResolverService } from '../../../../workbench/services/configurationResolver/common/configurationResolver.js';
import { LabelService } from '../../../../workbench/services/label/common/labelService.js';
import { BrowserPathService } from '../../../../workbench/services/path/browser/pathService.js';
import { sessionWorkspaceUri, type IActiveSessionThread, type ISession, type ISessionWorkspace } from '../../../../workbench/services/sessions/common/session.js';
import { WorkspaceTrustManagementService } from '../../../../workbench/services/workspaces/common/workspaceTrust.js';

// The session scope binds the resource to a known connection, including
// POSIX remote paths whose OS cannot be inferred from a URI alone.
class SessionTaskPathService extends BrowserPathService {
	override async getOperatingSystem(resource: URI) {
		return isRemoteResource(resource) ? this.hostOperatingSystem : super.getOperatingSystem(resource);
	}
}

class SessionTaskConfigurationResolverService extends ConfigurationResolverService {
	// The active editor, input UI, commands and extensions belong to a different workspace.
	protected override readonly allowedVariables = new Set([
		'workspaceFolder', 'workspaceFolderBasename', 'workspaceRoot', 'workspaceRootFolderName',
		'cwd', 'pathSeparator', '/', 'env', 'userHome', 'config',
	]);
}

class SessionTerminalProfileService extends TerminalProfileService {
	// A background host's shells must not change the window's settings suggestions.
	protected override get updateProfileSchema(): boolean { return false; }
}

export interface ISessionTaskContext {
	readonly background: boolean;
	readonly workspace: IWorkspaceContextService;
	readonly trust: IWorkspaceTrustManagementService;
	readonly tasks: ITaskService;
}

export const ISessionsTasksService = createDecorator<ISessionsTasksService>('sessionsTasksService');

export interface ISessionsTasksService {
	readonly _serviceBrand: undefined;
	/** Window task starts already flow through the window's ITaskService. */
	readonly onDidRunBackgroundTask: Event<ISession>;
	createTaskContext(owner: IActiveSessionThread, directory: ISessionWorkspace, lifetime: DisposableStore): ISessionTaskContext;
}

/** Binds task resolution, trust and native terminals to one checkout without changing the window selection. */
export class SessionsTasksService extends Disposable implements ISessionsTasksService {
	declare readonly _serviceBrand: undefined;
	private readonly started = this._register(new Emitter<ISession>());
	readonly onDidRunBackgroundTask = this.started.event;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ITaskService private readonly tasks: ITaskService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
	) { super(); }

	createTaskContext(owner: IActiveSessionThread, directory: ISessionWorkspace, lifetime: DisposableStore): ISessionTaskContext {
		const { session } = owner;
		const current = this.workspace.getWorkspace();
		const uri = sessionWorkspaceUri(directory);
		if (!isRemoteResource(uri) && hasSessionWorkspaceProjection(current, owner) && current.folders[0] && extUriBiasedIgnorePathCase.isEqual(current.folders[0].uri, uri)
			&& (!session.backendSessionId || session.backendSessionId === session.sessionId)) {
			return { background: false, workspace: this.workspace, trust: this.trust, tasks: this.tasks };
		}

		const scopes = this.instantiation.get(ISessionProviderScopeService);
		const provider = scopes.getScope(session.sessionId);
		provider.assertCurrent();
		if (provider.providerId !== session.providerId) throw new CancellationError();
		const host = provider.services.host;
		const backendId = provider.backendIdentity(session.sessionId);
		const folder = { id: sessionWorkspaceFolderId(backendId, directory.root), uri, name: basename(uri), index: 0 };
		const checkout: IWorkspace = { id: session.sessionId, folders: [folder] };
		const workspace: IWorkspaceContextService = {
			_serviceBrand: undefined,
			getWorkspace: () => checkout,
			getWorkbenchState: () => WorkbenchState.FOLDER,
			getWorkspaceFolder: resource => extUriBiasedIgnorePathCase.isEqualOrParent(resource, uri) ? folder : null,
			onDidChangeWorkspace: Event.None, onDidChangeWorkspaceFolders: Event.None,
			onDidChangeWorkbenchState: Event.None, onDidChangeWorkspaceName: Event.None,
		};

		// FileService already routes session URIs and UI profile resources. Host
		// operations instead need the unqualified directory ID on the owning connection.
		const child = this.instantiation.createChild(undefined, lifetime);
		child.registerInstance(IWorkspaceContextService, workspace);
		child.registerInstance(IAppServerApi, host.appServer);
		child.registerInstance(IWorkspaceTrustApi, host.workspaceTrust);
		child.registerInstance(ITerminalProcessService, host.terminal);
		const searchFolder = { resource: uri, target: { type: 'session' as const, sessionId: backendId, path: directory.root } };
		child.registerInstance(IFileSearchService, {
			_serviceBrand: undefined,
			glob: (_, query, signal) => host.fileSearch.glob(searchFolder, query, signal),
			fuzzy: (_, query, signal) => host.fileSearch.fuzzy(searchFolder, query, signal),
		});
		child.registerSingleton(IWorkspaceTrustManagementService, () => child.createInstance(WorkspaceTrustManagementService));
		child.registerSingleton(IPathService, () => child.createInstance(SessionTaskPathService));
		child.registerSingleton(ILabelService, () => child.createInstance(LabelService));
		child.registerSingleton(IConfigurationResolverService, () => child.createInstance(SessionTaskConfigurationResolverService));
		child.registerSingleton(ITerminalProfileService, () => child.createInstance(SessionTerminalProfileService));
		child.registerSingleton(ITerminalProfileResolverService, () => child.createInstance(BrowserTerminalProfileResolverService));
		child.registerSingleton(ITaskService, () => child.createInstance(BackgroundTaskService));
		const tasks = child.get(ITaskService);
		lifetime.add(tasks.onDidStartTask(() => this.started.fire(session)));
		lifetime.add(scopes.onDidChangeScopes(() => {
			try { provider.assertCurrent(); } catch { lifetime.dispose(); }
		}));
		return { background: true, workspace, trust: child.get(IWorkspaceTrustManagementService), tasks };
	}
}
