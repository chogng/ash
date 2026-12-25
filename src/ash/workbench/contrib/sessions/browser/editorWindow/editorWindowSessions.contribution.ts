import { ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { SessionHostService } from '../sessionHostService.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import '../sessionsCoreServices.registration.js';
import '../chatView/chatViewSessionsList.contribution.js';
import '../../../../services/artifactCatalog/browser/artifactCatalog.contribution.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { IAgentExecutionSettingsService } from '../../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IChatService } from '../../../../services/chat/common/chatService.js';
import { ChatService } from '../../../../services/chat/browser/chatService.js';
import { ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { IPromptsService } from '../../../chat/common/promptSyntax/service/promptsService.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { ISessionPrimaryProviderServices, ISessionProviderScopeService } from '../sessionProviderScope.js';
import { SessionProviderScopeService, SessionProviderServices } from '../../providers/agentHost/browser/sessionProviderScopeService.js';
import { SessionsChatService } from '../../providers/agentHost/browser/sessionsChatService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../common/contributions.js';
import { SessionsManagementService } from '../sessionsManagementService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { AppServerSessionsProvider, type AppServerSessionsProviderHost } from '../../providers/agentHost/browser/appServerSessionsProvider.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { selectionFromWorkspace } from '../../../../services/sessions/common/workspaceSelection.js';
import { SessionWorkspaceFolderPicker } from '../chat/sessionWorkspacePicker.js';
import { IDevContainerAgentHostService } from '../../common/devContainerAgentHostService.js';
import { DevContainerAgentHostService } from '../../providers/remoteAgentHost/browser/devContainerAgentHostService.js';
import { SessionsSearchService } from '../../providers/agentHost/browser/sessionsSearchService.js';

class WorkbenchSessionsManagementService extends SessionsManagementService {
	constructor(@ISessionsProvidersService providers: ISessionsProvidersService, @IInstantiationService services: IInstantiationService) {
		super(LOCAL_AGENT_HOST_PROVIDER_ID, providers, undefined, undefined, undefined, undefined, undefined, undefined, services);
	}
}

/** Retires the provider while the window's service scope can still handle its removal. */
class EditorWindowSessionsContribution extends Disposable {
	constructor(
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionsProvidersService providers: ISessionsProvidersService,
		@ISessionsManagementService sessions: ISessionsManagementService,
	) {
		super();
		const provider = instantiationService.createInstance(AppServerSessionsProvider, {
			workspace: () => selectionFromWorkspace(workspace.getWorkspace()),
			selectWorkspace: async folders => {
				using selection = instantiationService.createInstance(SessionWorkspaceFolderPicker);
				return await selection.pick(folders);
			},
		} satisfies AppServerSessionsProviderHost);
		try {
			this._register(provider);
			this._register(providers.registerProvider(provider));
		} catch (error) {
			this.dispose();
			throw error;
		}
		void sessions.initialize().catch(onUnexpectedError);
	}
}

class WorkbenchPrimaryProviderServices extends SessionProviderServices {
	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@ILanguageModelsService models: ILanguageModelsService,
		@IPromptsService prompts: IPromptsService,
		@IAgentExecutionSettingsService execution: IAgentExecutionSettingsService,
		@IAgentConnection host: IAgentConnection,
		@ILanguageModelToolsService tools: ILanguageModelToolsService,
	) {
		const chat = instantiation.createInstance(ChatService);
		super(chat, models, prompts, execution, host, tools);
		this._register(chat);
	}
}

class WorkbenchSessionProviderScopeService extends SessionProviderScopeService {
	constructor(
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@ISessionPrimaryProviderServices primary: SessionProviderServices,
		@ISessionsProvidersService providers: ISessionsProvidersService,
		@ISessionsManagementService management: ISessionsManagementService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		// Search needs the registered scope service to route directories and fence provider changes.
		const search = new Lazy(() => instantiation.createInstance(SessionsSearchService, LOCAL_AGENT_HOST_PROVIDER_ID, () => workspace.getWorkspace()));
		super(LOCAL_AGENT_HOST_PROVIDER_ID, scope => search.value.forScope(scope), primary, providers, management, instantiation);
	}
}

registerSingleton(ISessionHostService, SessionHostService, InstantiationType.Delayed);
registerSingleton(ISessionPrimaryProviderServices, WorkbenchPrimaryProviderServices, InstantiationType.Delayed);
registerSingleton(ISessionProviderScopeService, WorkbenchSessionProviderScopeService, InstantiationType.Delayed);
registerSingleton(IChatService, SessionsChatService, InstantiationType.Delayed);
registerSingleton(ISessionsManagementService, WorkbenchSessionsManagementService, InstantiationType.Delayed);
registerSingleton(IDevContainerAgentHostService, DevContainerAgentHostService, InstantiationType.Delayed);
registerWorkbenchContribution('sessions.contrib.workbenchStartup', WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(EditorWindowSessionsContribution));
