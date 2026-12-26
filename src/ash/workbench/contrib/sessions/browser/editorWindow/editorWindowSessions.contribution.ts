import { ISessionPortsService } from '../../../../services/sessions/common/sessionPorts.js';
import { FocusedChatSessionPortsService } from '../sessionPorts/sessionPortsService.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ISessionDraftsService, SessionDraftsService } from '../sessionDraftsService.js';
import { ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { SessionHostService } from '../sessionHostService.js';
import '../sessionsCoreServices.registration.js';
import '../chatView/chatViewSessionsList.contribution.js';
import '../../../../services/artifactCatalog/browser/artifactCatalog.contribution.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { SessionsManagementService } from '../sessionsManagementService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

class WorkbenchSessionsManagementService extends SessionsManagementService {
	constructor(@ISessionsProvidersService providers: ISessionsProvidersService, @IInstantiationService services: IInstantiationService) {
		super(LOCAL_AGENT_HOST_PROVIDER_ID, providers, undefined, undefined, undefined, undefined, undefined, undefined, services);
	}
}

registerSingleton(ISessionPortsService, FocusedChatSessionPortsService, InstantiationType.Delayed);
registerSingleton(ISessionHostService, SessionHostService, InstantiationType.Delayed);
registerSingleton(ISessionsManagementService, WorkbenchSessionsManagementService, InstantiationType.Delayed);
registerSingleton(ISessionDraftsService, new SyncDescriptor(SessionDraftsService, [undefined, constObservable(false)], true));
