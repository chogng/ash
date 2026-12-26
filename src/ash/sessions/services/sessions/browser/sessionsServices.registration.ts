import { ISessionPortsService } from '../../../../workbench/services/sessions/common/sessionPorts.js';
import { MainWindowSessionPortsService } from '../../../../workbench/contrib/sessions/browser/sessionPorts/sessionPortsService.js';
import { derived, observableFromEvent } from '../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IChatEntitlementService } from '../../../../workbench/services/chat/common/chatEntitlementService.js';
import { SESSIONS_DRAFTS_ENABLED_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionDraftsService, SessionDraftsService } from '../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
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
	services.registerSingleton(ISessionPortsService, () => services.createInstance(MainWindowSessionPortsService));
	services.registerInstance(ISessionGroupsService, store.add(services.createInstance(SessionGroupsService)));
	services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
	services.registerSingleton(ISessionsListModelService, () => services.createInstance(SessionsListModelService));
	services.registerSingleton(ISessionDraftsService, () => {
		const configured = observableConfigValue(SESSIONS_DRAFTS_ENABLED_SETTING, false, services.get(IConfigurationService));
		const entitlement = services.get(IChatEntitlementService);
		const hidden = observableFromEvent(view, entitlement.onDidChangeSentiment, () => entitlement.sentiment.hidden);
		const enabled = derived(reader => configured.read(reader) && !hidden.read(reader));
		return services.createInstance(SessionDraftsService, view, enabled);
	});
	services.registerSingleton(IAgentSessionsService, () => services.createInstance(ChatHistoryModel));
}
