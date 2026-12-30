import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ISessionHost } from '../../../../browser/sessionHost.js';
import type { IWorkbenchOptions } from '../../../../browser/workbench.js';
import { SessionsAgentSessionService } from '../../../../browser/agentHost/sessionsAgentSessionService.js';
import { SessionsAgentThreadService } from '../../../../browser/agentHost/sessionsAgentThreadService.js';
import { SessionsSearchService } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionsSearchService.js';
import { SessionFileSystemContribution } from './sessionFileSystemContribution.js';
import { hasDevelopmentPermissions } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { sessionWorkspaceUri } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionFolderAuthorizationService } from '../../../../../workbench/services/sessions/common/sessionFolderAuthorizationService.js';
import { ISessionProviderScopeService, ISessionPrimaryProviderServices, type ISessionProviderScope } from '../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { SessionProviderScopeService, SessionProviderServices, captureInstructionImports } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { SessionsChatService } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionsChatService.js';
import { SessionsLanguageModelsService } from '../../../../browser/agentHost/sessionsLanguageModelsService.js';
import { SessionsPromptsService } from './sessionsPromptsService.js';
import { SessionsExecutionSettingsService } from '../../../../browser/agentHost/sessionsExecutionSettingsService.js';
import { BaseSecretStorageService, ISecretStorageService, ISecretStorageStatusService } from '../../../../../platform/secrets/common/secrets.js';
import { IContentSearchService } from '../../../../../platform/search/common/search.js';
import { ISearchService } from '../../../../../workbench/services/search/common/search.js';
import { SearchService } from '../../../../../workbench/services/search/common/searchService.js';
import { IAgentExecutionSettingsService } from '../../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IPromptsService } from '../../../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../../../workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IInstructionService } from '../../../../../platform/instructions/common/instructionService.js';
import { IFileSearchService } from '../../../../../platform/search/common/fileSearch.js';
import { IAgentHostInputCompletionService, IAgentSessionService, IAgentThreadService, IAgentTurnService } from '../../../../../platform/agentHost/common/agentService.js';
import { IAgentModelsService } from '../../../../../platform/models/common/agentModels.js';
import { ITurnChangesApi } from '../../../../../platform/agentHost/common/agentTurnChanges.js';
import { IAppServerSkillApi, IServerEventApi as ServerEventApiId } from '../../../../../platform/agentHost/common/appServerApi.js';
import { ILanguageModelsService } from '../../../../../workbench/contrib/chat/common/languageModels.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import type { DisposableStore } from '../../../../../base/common/lifecycle.js';
import type { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { SessionFileService } from './sessionFileService.js';
import { AgentHostFileSystemService, IAgentHostFileSystemService } from '../../../../../workbench/services/agentHost/common/agentHostFileSystemService.js';
import { SessionWorkspaceFolderPicker } from '../../../../../workbench/contrib/sessions/browser/chat/sessionWorkspacePicker.js';
import { IDevContainerAgentHostService } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { DevContainerAgentHostService } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/devContainerAgentHostService.js';
import { IChatService } from '../../../../../workbench/services/chat/common/chatService.js';
import { AppServerSessionsProvider, type AppServerSessionsProviderHost } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/appServerSessionsProvider.js';
import { AppServerTeamsProvider } from './appServerTeamsProvider.js';
import { TeamsManagementService } from '../../../../services/teams/browser/teamsManagementService.js';
import { ITeamsManagementService } from '../../../../../workbench/services/teams/common/teamsManagement.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';

class AgentHost implements ISessionHost {
	declare readonly _serviceBrand: undefined;
	registerPrimary(services: InstantiationService, options: IWorkbenchOptions, lifetime: DisposableStore) {
		const primaryHostServices = lifetime.add(services.createChild());
		services.registerInstance(IAgentModelsService, options.api.model);
		services.registerInstance(ISecretStorageStatusService, options.api.secretStorage);
		if (!services.has(ISecretStorageService)) services.registerInstance(ISecretStorageService, lifetime.add(new BaseSecretStorageService()));
		primaryHostServices.registerInstance(IAgentExecutionSettingsService, options.api.executionSettings);
		primaryHostServices.registerInstance(IAgentSessionService, options.api.session);
		services.registerSingleton(IDevContainerAgentHostService, () => primaryHostServices.createInstance(DevContainerAgentHostService));
		primaryHostServices.registerInstance(IAgentThreadService, options.api.thread);
		services.registerInstance(IAgentTurnService, options.api.turn);
		services.registerInstance(ITurnChangesApi, options.api.turnChanges);
		services.registerInstance(ServerEventApiId, options.api.events);
		services.registerInstance(IAppServerSkillApi, options.api.skills);
		primaryHostServices.registerSingleton(IPromptsService, () => primaryHostServices.createInstance(PromptsService));
		if (!services.has(ISessionFolderAuthorizationService)) {
			services.registerInstance(ISessionFolderAuthorizationService, { _serviceBrand: undefined, isTrusted: async () => true, authorize: async () => true });
		}
		const folderAuthorization = services.get(ISessionFolderAuthorizationService);
		const provider = lifetime.add(primaryHostServices.createInstance(AppServerSessionsProvider, {
			workspace: options.workspaceSelection,
			isWorkspaceTrusted: async target => {
				if (target.type === 'local') return folderAuthorization.isTrusted(target.root);
				const directory = await options.api.workspaceTrust.readDirectory(target.root);
				return hasDevelopmentPermissions(directory.permissions ?? directory.inheritedWorkspacePermissions);
			},
			authorizeWorkspace: (target, signal, onTrustDeclined) => folderAuthorization.authorize([target.root], signal, {
				host: target.type === 'ssh' ? { api: options.api, label: target.host }
					: target.type === 'remote' ? { api: options.api, label: target.authority } : undefined,
				onTrustDeclined,
			}),
			selectWorkspace: async folders => {
				using selection = services.createInstance(SessionWorkspaceFolderPicker);
				return await selection.pick(folders);
			},
		} satisfies AppServerSessionsProviderHost));
		lifetime.add(services.get(ISessionsProvidersService).registerProvider(provider));
		const teams = new TeamsManagementService(new AppServerTeamsProvider(options.api.teams));
		services.registerInstance(ITeamsManagementService, teams);
		return {
			primaryHostServices,
			providerId: provider.id,
			registerFiles: () => this.registerFiles(services, options, lifetime, provider.id),
			registerRouting: () => this.registerRouting(services, options, lifetime, primaryHostServices, provider.id),
		};
	}

	private registerFiles(services: InstantiationService, options: IWorkbenchOptions, lifetime: DisposableStore, providerId: string) {
		const sessions = services.get(ISessionsManagementService);
		const files = lifetime.add(services.createInstance(SessionFileService, options.api, () => [
			...options.workspace().folders.map(folder => ({ uri: folder.uri, target: { type: 'environment' as const, dirId: folder.id } })),
			...sessions.sessions.filter(session => (session.providerId ?? providerId) === providerId)
				.flatMap(session => [session.privateWorkspace.get() ?? session.workspace.get(), ...session.chats.get().map(chat => chat.privateWorkspace.get() ?? chat.workspace.get()), ...session.fileFolders.get() ?? []]
					.flatMap(workspace => workspace ? [{
						uri: sessionWorkspaceUri(workspace),
						target: { type: 'session' as const, sessionId: session.backendSessionId ?? session.sessionId, path: workspace.root },
					}] : [])),
		]));
		const agentHostFiles = lifetime.add(services.createInstance(AgentHostFileSystemService, files, options.browserFileSystemProvider));
		services.registerInstance(IAgentHostFileSystemService, agentHostFiles);
		return files;
	}

	private registerRouting(services: InstantiationService, options: IWorkbenchOptions, lifetime: DisposableStore, primaryHostServices: InstantiationService, providerId: string): void {
		services.registerInstance(ISessionPrimaryProviderServices, lifetime.add(primaryHostServices.createInstance(SessionProviderServices)));
		const providerScopes = lifetime.add(services.createInstance(SessionProviderScopeService, providerId,
			(scope: ISessionProviderScope) => search.forScope(scope)));
		services.registerInstance(ISessionProviderScopeService, providerScopes);
		const search = services.createInstance(SessionsSearchService, providerId, options.workspace);
		services.registerInstance(IInstructionService, { ...options.api.instructions, captureImports: sessionId => captureInstructionImports(providerScopes.getScope(sessionId), sessionId) });
		lifetime.add(services.createInstance(SessionFileSystemContribution, providerId));
		if (options.api.appServer.isAvailable) {
			services.registerInstance(IFileSearchService, search);
			services.registerInstance(IAgentHostInputCompletionService, search);
			services.registerInstance(IContentSearchService, search);
		} else {
			services.registerInstance(IAgentHostInputCompletionService, options.api.completions);
		}
		const routedChat = lifetime.add(services.createInstance(SessionsChatService));
		services.registerInstance(IChatService, routedChat);
		services.registerInstance(IAgentThreadService, lifetime.add(services.createInstance(SessionsAgentThreadService)));
		services.registerInstance(IAgentSessionService, lifetime.add(services.createInstance(SessionsAgentSessionService)));
		services.registerInstance(ISearchService, lifetime.add(services.createInstance(SearchService)));
		services.registerInstance(ILanguageModelsService, lifetime.add(services.createInstance(SessionsLanguageModelsService)));
		services.registerInstance(IPromptsService, lifetime.add(services.createInstance(SessionsPromptsService)));
		services.registerInstance(IAgentExecutionSettingsService, lifetime.add(services.createInstance(SessionsExecutionSettingsService)));
	}
}

registerSingleton(ISessionHost, AgentHost, InstantiationType.Delayed);
