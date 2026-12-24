import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ISessionsListModelService, SessionsListModelService } from '../sessionsListModelService.js';
import { ISessionGroupsService, SessionGroupsService } from '../sessionGroupsService.js';
import { IAgentSessionsService } from '../../../chat/browser/agentSessions/agentSessionsService.js';
import { ChatHistoryModel } from './chatHistoryModel.js';

registerSingleton(ISessionGroupsService, SessionGroupsService, InstantiationType.Delayed);
registerSingleton(ISessionsListModelService, SessionsListModelService, InstantiationType.Delayed);
registerSingleton(IAgentSessionsService, new SyncDescriptor(ChatHistoryModel, [undefined], true));
