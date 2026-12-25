import '../../../../workbench/contrib/sessions/browser/sessionsCoreServices.registration.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { SessionHostService } from '../../../../workbench/contrib/sessions/browser/sessionHostService.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { IAgentSessionsService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { ChatHistoryModel } from '../../../../workbench/contrib/sessions/browser/chatView/chatHistoryModel.js';
import { ISessionGroupsService, SessionGroupsService } from '../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsService, type SessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';

export function registerSessionsServices(services: InstantiationService, view: SessionsService, store: DisposableStore): void {
	services.registerInstance(ISessionsService, view);
	const hosts = new SessionHostService();
	services.registerInstance(ISessionHostService, hosts);
	store.add(hosts.registerHost(view.gridHost));
	services.registerInstance(ISessionGroupsService, store.add(services.createInstance(SessionGroupsService)));
	services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
	services.registerSingleton(ISessionsListModelService, () => services.createInstance(SessionsListModelService));
	services.registerSingleton(IAgentSessionsService, () => services.createInstance(ChatHistoryModel, {
		savedDrafts: view.savedDrafts,
		openUntitledSession: (id: string) => view.openUntitledSession(id, { reveal: 'code' }),
	}));
}
