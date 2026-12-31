import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IChatService } from '../../../../../../workbench/services/chat/common/chatService.js';
import { testSessionLookup } from '../../../../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { createDraftSession, createSession } from '../../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { ProjectsViewService } from '../../../../projects/browser/projectsViewService.js';
import { IProjectsViewService } from '../../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { ILanguageModelsService } from '../../../../../../workbench/contrib/chat/common/languageModels.js';
import type { ModelCatalogEntry } from '../../../../../../workbench/services/chat/common/modelCatalog.js';
import { IProjectService } from '../../../../../../platform/projects/common/projectService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IsSessionsWindowContext } from '../../../../../../workbench/common/contextkeys.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { DialogService } from '../../../../../../workbench/services/dialogs/common/dialogService.js';
import { BrowserDialogHandler } from '../../../../../../workbench/browser/parts/dialogs/dialogHandler.js';
import { DialogHandlerContribution } from '../../../../../../workbench/browser/parts/dialogs/dialog.web.contribution.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { createLabelKeybindingService } from '../../../../../../platform/keybinding/test/common/keybindingTestUtils.js';
import { ContextMenuService } from '../../../../../../platform/contextview/browser/contextMenuService.js';
import { setHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { HoverService } from '../../../../../../platform/hover/browser/hoverService.js';
import { IContextMenuService, IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../../platform/contextview/browser/contextViewService.js';
import { createContributedSettingsSection, SettingsTree } from '../../../../../../workbench/contrib/preferences/browser/settingsTree.js';
import { getSettingsSections, SettingsTreeModel, type SettingsSectionReference } from '../../../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { OpenSettingsCommandId } from '../../../../../../workbench/contrib/preferences/common/preferences.js';
import type { ISetting } from '../../../../../../workbench/services/preferences/common/preferences.js';
import { IArtifactCatalogService } from '../../../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createTestArtifactCatalogService } from '../../../../../test/common/testArtifactCatalogService.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { IChatWidgetService } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatWidgetService } from '../../../../../../workbench/contrib/chat/browser/widget/chatWidgetService.js';
import { ISessionPrimaryProviderServices, ISessionProviderScopeService, type ISessionProviderServices } from '../../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { registerTestWorkbenchHostServices } from '../../../../../../workbench/test/common/workbenchHostTestServices.js';
import { remoteAgentHostRoot } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { URI } from '../../../../../../base/common/uri.js';
import { AgentHostConnectionsService } from '../../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService, agentHostConnectionAddress } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { ILanguageModelsConfigurationService } from '../../../../../../workbench/contrib/chat/common/languageModelsConfiguration.js';
import type { IRemoteAgentHostConnectionInfo, IRemoteAgentHostProtocolClient } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { BrowserLayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IHostService } from '../../../../../../workbench/services/host/browser/host.js';
import { TestHostService } from '../../../../../../workbench/services/host/test/browser/testHostService.js';
import { QuickInputService } from '../../../../../../platform/quickinput/browser/quickInputService.js';
import { AgentHostFileSystemProvider } from '../../../../../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { AgentHostFileSystemService, IAgentHostFileSystemService } from '../../../../../../workbench/services/agentHost/common/agentHostFileSystemService.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { createDisconnectedRendererApi } from '../../../../../../workbench/browser/rendererApi.js';
import { IRemoteConnectionApi, IRemoteConnectionService, RemoteConnectionService } from '../../../../../../platform/remote/common/remoteConnectionService.js';
import type { IAction } from '../../../../../../base/common/actions.js';
import { TestNotificationService } from '../../../../../../../../test/fixtures/browser/notificationFixture.js';
import '../../../../../../base/browser/ui/styles.css';
import '../../../../../../workbench/browser/media/style.css';
import '../../../../../browser/media/style.css';
import '../../../../../browser/parts/media/titlebarpart.css';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue, autorun } from '../../../../../../base/common/observable.js';
import { localize, setNlsMessages } from '../../../../../../nls.js';
import type { Automation, AutomationDefinition, AutomationRun, IAutomationBackendService } from '../../../../../../platform/automations/common/automation.js';
import { type IWorkbenchHost } from '../../../../../../workbench/browser/rendererApi.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleViewType, IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { ILogService, NullLoggerService } from '../../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { INotificationService, Severity, type INotificationHandle, type INotification } from '../../../../../../platform/notification/common/notification.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import { lightColorTheme, darkColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { Menus } from '../../../../../../workbench/contrib/sessions/browser/menus.js';
import '../../../../titlebarBreadcrumbs/browser/titlebarBreadcrumbs.contribution.js';
import { ITitlebarBreadcrumbsService } from '../../../../titlebarBreadcrumbs/browser/titlebarBreadcrumbsService.js';
import { MenuWorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { CommandService } from '../../../../../../workbench/services/commands/common/commandService.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { BrowserStorageService } from '../../../../../../workbench/services/storage/browser/storageService.js';
import { IChatSessionNavigationService } from '../../../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IAutomationService } from '../../../../../../workbench/services/automation/common/automationService.js';
import { SCHEDULED_TASK_NOTIFICATIONS_SETTING, type ScheduledTaskNotificationMode } from '../../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { IAutomationDialogService } from '../../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IAutomationRunner } from '../../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { ViewsRegistry } from '../../../../../../workbench/common/views.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../../workbench/common/contributions.js';
import { ISessionsService, SessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { IActiveSessionThread, ISession, ISessionComposerState } from '../../../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import type { ISessionsProvider } from '../../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ICustomViewService } from '../../../../../../workbench/contrib/sessions/browser/customView.js';
import { INativeChatModelPreferencesService, NativeChatModelPreferences, NativeChatModelPreferencesService } from '../../../../chat/browser/nativeChatModelPreferencesService.js';
import { codeConversationDefaultsSetting, lastCodeConversationModelKey, type CodeConversationDefaults } from '../../../../../../workbench/contrib/sessions/common/codeConversationDefaults.js';
import { IAgentWindowService } from '../../../../../../workbench/services/sessions/common/agentWindowService.js';
import { CustomViewGridParts } from '../../../../../browser/parts/customViewGridParts.js';
import { AgentHostAutomationStore } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostAutomationStore.js';

const parameters = new URLSearchParams(location.search);

if (parameters.get('locale') === 'zh-CN') {
	setNlsMessages('zh-CN', chineseCatalog.bundles);
	document.documentElement.lang = 'zh-CN';
}

await import('../../../browser/automations.contribution.js');

await import('../../../../sessions/browser/sessions.contribution.js');

const resources = new DisposableStore();

const services = resources.add(new InstantiationService());
services.registerInstance(IArtifactCatalogService, createTestArtifactCatalogService());
services.registerInstance(IOpenerService, { open: async () => { throw new Error('Unexpected opener request'); } } as unknown as IOpenerService);
services.registerInstance(ISessionProviderScopeService, { onDidChangeScopes: Event.None, getScopes: () => [] } as unknown as ISessionProviderScopeService);

const commands = resources.add(new CommandService(services));
services.registerInstance(ICommandService, commands);

document.body.classList.add('ash-workbench');
const root = document.createElement('main');
root.className = 'ash-sessions-window';
root.dataset.pageTitleFont = 'ash-serif';

root.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:var(--ash-editor-background);color:var(--ash-foreground)';

document.body.append(root);
setARIAContainer(root);

const theme = resources.add(new TestThemeService(({ dark: darkColorTheme, hcDark: highContrastDarkColorTheme, hcLight: highContrastLightColorTheme } as const)[parameters.get('theme') as 'dark'] ?? lightColorTheme));

resources.add(bindTestColorTheme(theme, document.body));
services.registerInstance(IThemeService, theme);

services.registerInstance(IStorageService, resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'automations', flushInterval: 0 })));

services.registerInstance(ILogService, new NullLoggerService());

const hiddenParts: string[] = [];
const layout = Object.assign({ _serviceBrand: undefined, activeContainer: root } as ILayoutService, { hidePart(id: string) { hiddenParts.push(id); } });
services.registerInstance(ILayoutService, parameters.has('hosts') ? resources.add(new BrowserLayoutService({ root })) : layout);

const contexts = resources.add(new ContextKeyService());
contexts.setContext('sessions.agentWindowMode', 'code');
IsSessionsWindowContext.bindTo(contexts).set(true);
services.registerInstance(IContextKeyService, contexts);
services.registerInstance(IChatWidgetService, resources.add(services.createInstance(ChatWidgetService)));

services.registerInstance(IConfigurationService, resources.add(new InMemoryConfigurationService()));

const errors: string[] = [];
const notificationService = resources.add(new TestNotificationService());
const notices: { message: string; actions: readonly IAction[]; closed: boolean; }[] = [];
const notify = (message: string, actions: readonly IAction[] = []): INotificationHandle => {
	const item = { message, actions, closed: false };
	notices.push(item);
	const handle = notificationService.notify({ severity: Severity.Info, message: message, actions: { primary: actions } });
	return { ...handle, close: () => { item.closed = true; handle.close(); } };
};
services.registerInstance(ITelemetryService, NullTelemetryService);
services.registerInstance(INotificationService, {
	error: (message: string, actions?: readonly IAction[]) => { errors.push(message); return notify(message, actions); }, warn: notify, info: notify, notify: (options: INotification) => {
		if (options.severity === Severity.Error) errors.push(String(options.message));
		return notify(String(options.message), options.actions?.primary);
	}
} as unknown as INotificationService);

let directory = '/captured';

const changed = resources.add(new Emitter<void>());

const connection = observableValue<'connecting' | 'connected' | 'disconnected'>('test', 'connected');

let plans: Automation[] = [{
	id: 'plan',
	revision: 1,
	status: 'enabled',
	createdAt: 1,
	updatedAt: 1,
	nextRunAt: null,
	definition: {
		title: parameters.get('title') ?? 'Scheduled review',
		prompt: 'Review changes',
		directory: '/saved',
		session: { type: 'new' },
		schedule: { type: 'interval', anchor: 1, minutes: 60 }
	}
}];

let run: AutomationRun = {
	id: 'run',
	automationId: 'plan',
	revision: 1,
	definition: plans[0]!.definition,
	turnId: 'automation-turn',
	status: parameters.has('stopping') ? 'stopping' : 'needsInput',
	scheduledAt: Date.parse('2026-10-14T16:00:00Z'),
	startedAt: Date.parse('2026-10-14T16:00:03Z'),
	finishedAt: null,
	sessionId: 'background-session',
	threadId: 'background-thread',
	message: null
};

if (parameters.has('once')) {
	const definition: AutomationDefinition = { ...run.definition, schedule: { type: 'once', at: run.scheduledAt } };
	plans = [{ ...plans[0]!, definition }];
	run = { ...run, definition };
}
if (parameters.has('empty')) plans = [];
if (parameters.has('catalogue')) {
	const initial = plans[0]!;
	plans = [{
		...initial,
		nextRunAt: Date.parse('2026-10-15T16:00:00Z'),
		definition: { ...initial.definition, prompt: 'Review recent code changes for bugs and missing tests. Summarize actionable findings with file references.' }
	}, {
		...initial, id: 'briefing', status: 'paused', createdAt: 2,
		definition: {
			...initial.definition, title: 'Daily briefing',
			description: 'A morning overview of the team’s priorities.',
			prompt: 'Summarize project activity, flag blockers, and suggest the next priorities.',
			directory: '/projects/workspace',
			schedule: { type: 'weekly', timezone: 'America/Los_Angeles', weekdays: [1, 2, 3, 4, 5], hour: 9, minute: 0 }
		}
	}];
	run = { ...run, scheduledAt: Date.parse('2026-10-14T16:00:00Z'), message: 'Review complete. Confirm whether to apply the suggested test updates.' };
}

const saved: AutomationDefinition[] = [];

let rejectSave = false;

let historyUnavailable = false;

let deferNextRun = false;

let stops = 0;

const backend: IAutomationBackendService = {
	supportsChatSchedules: true,
	onDidChange: changed.event,
	preview: async schedule => schedule.type === 'once' ? [schedule.at] : [Date.parse('2026-10-15T16:00:00Z'), Date.parse('2026-10-16T16:00:00Z'), Date.parse('2026-10-19T16:00:00Z')],
	readResult: async () => ({ output: 'Reviewed the changes. Added regression coverage for the scheduler.', files: [{ path: 'src/scheduler.test.ts', kind: 'added', additions: 24, deletions: 0 }] }),
	list: async () => plans,
	save: async (id, revision, definition, status) => {
		if (rejectSave) {
			rejectSave = false;
			throw new Error('Rejected test write');
		}
		if (revision && plans.find(plan => plan.id === id)?.revision !== revision) throw new Error('Conflicting test write');
		saved.push(definition);
		const plan = { id, revision: revision + 1, definition, status, createdAt: plans.find(plan => plan.id === id)?.createdAt ?? Date.now(), updatedAt: Date.now(), nextRunAt: null };
		plans = [...plans.filter(item => item.id !== id), plan];
		changed.fire();
		return plan;
	},
	delete: async id => {
		plans = plans.filter(item => item.id !== id);
		changed.fire();
	},
	run: async () => {
		run = deferNextRun ? { ...run, status: 'pending', sessionId: null, threadId: null } : { ...run, status: 'running' };
		deferNextRun = false;
		changed.fire();
		return run;
	},
	runs: async id => {
		if (historyUnavailable) throw new Error('History unavailable');
		if (id !== run.automationId) return [];
		if (parameters.has('longHistory')) {
			const now = new Date();
			return Array.from({ length: 32 }, (_, index) => {
				const time = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (index < 10 ? 0 : 1), 12, 0, -index).getTime();
				return {
					...run, id: 'history-' + index, status: 'completed' as const, sessionId: null, threadId: null, turnId: null,
					scheduledAt: time, startedAt: time, finishedAt: time,
				};
			});
		}
		return [run];
	},
	getRun: async id => {
		if (id !== run.id) throw new Error('Run unavailable');
		return run;
	},
	stop: async () => {
		stops++;
		run = { ...run, status: 'stopped' };
		changed.fire();
		return run;
	},
};

const hostChanges: string[] = [];
const hostTargets = [
	{ name: 'build-a', host: 'server-a', workspace: '/srv/project' },
	{ name: 'build-b', host: 'server-b', workspace: '/srv/project' },
];
const disconnected = createDisconnectedRendererApi();
const endpointChanges = resources.add(new Emitter<void>());
const endpoints = new Map<string, IRemoteAgentHostConnectionInfo>();
services.registerInstance(ILanguageModelsConfigurationService, {
	_serviceBrand: undefined,
	onDidChangeModels: Event.None, getDefaultNewChatModel: () => undefined, rememberSelectedModel: () => { },
	removeProviderPreferences: async () => { },
		isModelVisible: () => true, setModelVisible: async () => { },
});
const renderer: IWorkbenchHost = parameters.has('hosts') ? {
	...disconnected, automation: backend,
	agentHosts: {
			_serviceBrand: undefined,
			isAvailable: true,
		get connections() { return [...endpoints.values()]; },
		onDidChangeConnections: endpointChanges.event,
		disconnect: id => { [...endpoints.values()].find(entry => entry.id === id)?.host?.dispose(); },
		reconnect: async () => { },
		listWSLDistros: async () => [],
		connect: async target => {
			const key = agentHostConnectionAddress(target);
			const existing = endpoints.get(key)?.host;
			if (existing) return existing;
			hostChanges.push(`open:${target.name}`);
			const host: IRemoteAgentHostProtocolClient = {
				id: target.name, connection: target, directory: { uri: remoteAgentHostRoot(target, target.name), target: { type: 'environment', dirId: target.name } },
				api: {
					...disconnected,
					appServer: { ...disconnected.appServer, getConnectionState: async () => 'ready' },
					automation: {
						...backend,
						list: async () => [{ ...plans[0]!, definition: { ...plans[0]!.definition, title: 'Shared review' } }],
						runs: async () => [],
						delete: async id => { hostChanges.push(`delete:${target.name}:${id}`); },
					},
				},
				...toDisposable(() => { hostChanges.push(`close:${target.name}`); endpoints.delete(key); endpointChanges.fire(); }),
			};
			endpoints.set(key, { id: host.id, connection: target, state: 'ready', host });
			endpointChanges.fire();
			return host;
		}
	},
} : { ...disconnected, automation: parameters.get('available') === '0' ? undefined : backend };
registerTestWorkbenchHostServices(services, renderer);
const localModelsChanged = resources.add(new Emitter<void>());
let localModels: readonly ModelCatalogEntry[] | undefined = [{ model: { provider: 'fixture', model: 'review' }, displayName: 'Review model', longContext: null }];
services.registerInstance(ISessionPrimaryProviderServices, {
	models: {
		onDidChangeModels: localModelsChanged.event,
		getDefaultNewChatModel: () => localModels?.[0]?.model,
		listModels: async () => parameters.has('hiddenModels') ? [] : localModels ?? [],
		listModelCatalog: async () => {
			if (!localModels) throw new Error('Local catalog unavailable');
			return localModels;
		},
	},
} as unknown as ISessionProviderServices);
// The focused session belongs to a different host.
const remoteModels = [{ model: { provider: 'remote', model: 'remote' }, displayName: 'Remote model', longContext: null }];
services.registerInstance(ILanguageModelsService, {
	onDidChangeModels: Event.None,
	listModels: async () => remoteModels,
	listModelCatalog: async () => remoteModels,
} as unknown as ILanguageModelsService);
services.registerInstance(INativeChatModelPreferencesService, resources.add(services.createInstance(NativeChatModelPreferencesService)));
services.registerInstance(IProjectService, {
	onDidChange: Event.None,
	list: async () => [{ id: 'brief', name: 'Briefings', archived: false, folders: [URI.file('/other'), URI.file('/project')], primaryFolder: URI.file('/project') }, { id: 'old', name: 'Archived project', archived: true }],
} as unknown as IProjectService);
services.registerInstance(IProjectsViewService, resources.add(services.createInstance(ProjectsViewService)));
services.registerInstance(IAgentHostConnectionsService, resources.add(services.createInstance(AgentHostConnectionsService)));

const registry = resources.add(new SessionsProvidersService());
services.registerInstance(ISessionsProvidersService, registry);

if (parameters.get('available') !== '0') {
	const id = parameters.has('chat') ? LOCAL_AGENT_HOST_PROVIDER_ID : 'host';
	const store = resources.add(services.createInstance(AgentHostAutomationStore, id, connection));
	resources.add(registry.registerProvider({ id, label: 'Local host', order: 0, automations: store } as unknown as ISessionsProvider));
}

for (const [id, descriptor] of getSingletonServiceDescriptors()) if ([IAutomationService, IAutomationRunner, IAutomationDialogService, ICustomViewService, IActionViewItemService, ITitlebarBreadcrumbsService].includes(id as typeof IAutomationService)) {
	services.registerSingleton(id, () => services.createInstance(descriptor));
}

const custom = services.get(ICustomViewService);

const sessionChanged = resources.add(new Emitter<void>());
let active: IActiveSessionThread | undefined;
let activeDraft = 'draft';
const drafts: ISessionComposerState[] = [{
	untitledSessionId: 'draft', title: 'Draft', model: undefined, agent: undefined,
	get workspace() { return { type: 'local' as const, root: directory }; }
}];
const draftSessions = new Map(drafts.map(draft => [draft.untitledSessionId, createDraftSession(draft)]));
const backgroundSession: ISession = createSession({ providerId: 'host', source: 'automation', sessionId: 'background-session', title: 'Background session', status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: 'background-thread', origin: { type: 'root' }, status: 'active' }] });
const management = {
	...testSessionLookup,
	sessions: [backgroundSession], untitledSessions: drafts, getDraftSession: (id: string) => draftSessions.get(id), state: 'ready', getSessionReplacement: () => undefined, getReplacedDraft: () => undefined,
	onDidChange: sessionChanged.event,
	onDidDeleteSession: Event.None,
	get active() { return active; },
	get activeUntitledSession() { return drafts.find(draft => draft.untitledSessionId === activeDraft); },
	initialize: async () => { },
	selectThread(sessionId: string, threadId: string) {
		if (sessionId !== backgroundSession.sessionId || threadId !== 'background-thread') throw new Error('Unknown test conversation');
		active = { session: backgroundSession, threadId };
		activeDraft = '';
		sessionChanged.fire();
	},
	async prepareThread(sessionId: string, threadId: string) {
		if (sessionId !== backgroundSession.sessionId || threadId !== 'background-thread') throw new Error('Unknown background conversation');
	},
	selectUntitledSession(id: string) { active = undefined; activeDraft = id; sessionChanged.fire(); },
	createNewSession(title: string) {
		const draft: ISessionComposerState = { untitledSessionId: `draft-${drafts.length}`, title, model: undefined, agent: undefined, workspace: { type: 'local', root: directory } };
		drafts.push(draft);
		const model = createDraftSession(draft);
		draftSessions.set(draft.untitledSessionId, model);
		active = undefined;
		activeDraft = draft.untitledSessionId;
		sessionChanged.fire();
		return model;
	},
} as unknown as ISessionsManagementService;
services.registerInstance(ISessionsManagementService, management);
services.registerInstance(IChatService, {
	onDidChangeInteractionOffer: Event.None, getInteractionOffer: () => undefined,
	subscribeThread: async () => {}, unsubscribeThread: async () => {},
} as unknown as IChatService);
const sessions = resources.add(services.createInstance(SessionsService, undefined));
services.registerInstance(ISessionsListModelService, services.createInstance(SessionsListModelService));
services.registerInstance(ISessionsService, sessions);
await sessions.initialize();

const opened: string[][] = [];
const prompts: string[] = [];

services.registerInstance(IChatSessionNavigationService, {
	appendToActiveDraft: (text: string) => prompts.push(text),
	getConversations: () => [
		{ providerId: 'host', sessionId: 'local-session', threadId: 'local-thread', title: 'Local conversation' },
		{ sessionId: 'unowned-session', threadId: 'unowned-thread', title: 'Unknown host conversation' },
	],
	openConversation: async (sessionId: string, threadId: string, providerId?: string) => {
		if (providerId !== undefined && providerId !== 'host') throw new Error('Wrong conversation host');
		await sessions.openThread(sessionId, threadId);
		opened.push([sessionId, threadId]);
	}
} as unknown as IChatSessionNavigationService);

services.registerInstance(IMenuService, new MenuService(commands, contexts));
services.registerInstance(IKeybindingService, createLabelKeybindingService());
services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
services.registerInstance(IContextViewService, resources.add(new ContextViewService(root, undefined, 'leading-with-trailing-check')));
services.registerInstance(IContextMenuService, resources.add(services.createInstance(ContextMenuService)));
const hover = resources.add(new HoverService(services.get(IConfigurationService), services.get(IContextViewService), services.get(IContextMenuService)));
resources.add(setHoverDelegate(hover));
const dialogs = resources.add(new DialogService());
services.registerInstance(IDialogService, dialogs);
resources.add(new DialogHandlerContribution(dialogs.model, new BrowserDialogHandler(root, { layout: 'form' })));

if (parameters.has('hosts')) {
	services.registerInstance(IHostService, new TestHostService());
	services.registerInstance(IFileService, resources.add(new FileService()));
	const files = resources.add(new AgentHostFileSystemProvider({ api: renderer.fs, resourceApi: renderer.resource }));
	services.registerInstance(IAgentHostFileSystemService, resources.add(services.createInstance(AgentHostFileSystemService, files, undefined)));
	services.registerInstance(IQuickInputService, resources.add(services.createInstance(QuickInputService)));
	services.registerInstance(IRemoteConnectionApi, {
		_serviceBrand: undefined,
		available: true, list: async () => hostTargets,
		save: async value => value, update: async (_name, value) => value, remove: async () => undefined,
		connect: async () => { throw new Error('The Agents host picker must retain this window'); },
	});
	services.registerInstance(IRemoteConnectionService, resources.add(services.createInstance(RemoteConnectionService)));
	const { RemoteAgentHostContribution } = await import('../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostContribution.js');
	resources.add(services.createInstance(RemoteAgentHostContribution));
	const { SSHAgentHostContribution } = await import('../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/sshAgentHost.contribution.js');
	resources.add(services.createInstance(SSHAgentHostContribution));
	await import('../../../../preferences/browser/sessionsPreferences.js');
	const connectionSettings = resources.add(new MutableDisposable<DisposableStore>());
	resources.add(CommandsRegistry.register(OpenSettingsCommandId, (_accessor, options) => {
		if ((options as { section?: string; }).section !== 'connections') throw new Error('Unexpected settings section');
		const owner = connectionSettings.value = new DisposableStore();
		const container = document.createElement('section');
		container.setAttribute('aria-label', localize('sessions.settings.connections', 'Connections'));
		container.style.cssText = 'position:absolute;inset:0 auto auto 0;z-index:2;padding:16px;background:var(--ash-editor-background)';
		root.append(container);
		owner.add(toDisposable(() => container.remove()));
		owner.add(addDisposableListener(container, 'keydown', event => { if (event.key === 'Escape') connectionSettings.clear(); }));
		const contribution = getSettingsSections('sessions').find(section => section.id === 'connections')!;
		const section = createContributedSettingsSection(services, owner, container, 'sessions', contribution);
		const model = owner.add(new SettingsTreeModel<ISetting | SettingsSectionReference>());
		owner.add(new SettingsTree(container, {
			model, rootClassName: '', groupClassName: '', groupDescriptionClassName: '', itemsClassName: '',
			renderItem: item => {
				if (!('rendererId' in item.value)) throw new Error('Unexpected configuration node');
				return section.renderItem(item.value);
			},
		}));
		const render = () => model.setChildren(section.getNodes());
		owner.add(section.onDidChange(render));
		render();
		section.setVisible(true);
	}));

}

const titlebar = document.createElement('div');
titlebar.className = 'ash-sessions-titlebar-center-left';
root.append(titlebar);
resources.add(services.createInstance(MenuWorkbenchToolBar, titlebar, Menus.TitleBarCenterLeft, {
	ariaLabel: 'Title bar navigation', contextKeyService: contexts, toolbarOptions: { primaryGroup: () => true },
}));
const grids = resources.add(services.createInstance(CustomViewGridParts, root));
const part = grids.mainPart;
part.domNode.style.cssText = 'height:100%;width:100%';

resources.add(autorun(reader => {
	const opening = custom.activeCustomViewOpen.read(reader);
	const descriptor = opening?.descriptor;
	grids.setView(descriptor);
	part.setVisible(!!opening);
	if (opening?.source === 'explicit' && !opening.preserveFocus) grids.focusActiveView();
}));

resources.add(addDisposableListener(window, 'resize', () => part.layout({ width: innerWidth, height: innerHeight })));

services.registerInstance(IAgentWindowService, { _serviceBrand: undefined } as IAgentWindowService);
const host = resources.add(WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['sessions.contrib.automationsCustomView', 'sessions.titlebar.breadcrumbs']));

host.advance(WorkbenchPhase.BlockRestore);

await services.get(IAutomationService).refresh();

const registered = registry.getProviders().length > 0;

if (registered) await commands.executeCommand('sessionsView.manageScheduledTasks');

declare global {
	interface Window {
		ashAutomations: {
			newChatTask(): void; editChatTask(): void;
			rememberChatModel(model: ModelCatalogEntry['model']): void;
			setChatDefault(value: string): Promise<void>;
			rememberCodeModel(model: ModelCatalogEntry['model'] | null): void;
			setCodeDefaults(value: CodeConversationDefaults): Promise<void>;
			setLocalModels(models: readonly ModelCatalogEntry[] | undefined): void;
			manageHosts(): Promise<unknown>; connectedHosts(): readonly string[]; hostChanges: readonly string[];
			registered: boolean; workbenchRegistered: boolean; saved: AutomationDefinition[]; opened: string[][]; prompts: string[]; hiddenParts: string[]; errors: string[];
			notifications(): { message: string; closed: boolean; }[]; openNotification(): Promise<void>; refresh(): Promise<void>; rename(): Promise<void>;
			selectDirectory(value: string): void; help(): { help: string; view: string; }; rejectSave(): void;
			remoteEdit(): Promise<void>; disconnect(): void; reopen(): Promise<unknown>; stops(): number; finish(): Promise<void>;
			back(): void; forward(): void; openDraft(): void; selectedTitle(): string | undefined;
			failHistory(): void; recoverHistory(): void; deferRun(): void; failRun(): Promise<void>; requestInput(): Promise<void>; setRunNotifications(mode: ScheduledTaskNotificationMode): Promise<void>;
		};
	}
}

window.ashAutomations = {
	hiddenParts,
	rememberChatModel: model => services.get(INativeChatModelPreferencesService).rememberSelectedModel(model),
	setChatDefault: value => services.get(IConfigurationService).updateValue(NativeChatModelPreferences.defaultModelSetting, value),
	rememberCodeModel: model => services.get(IStorageService).store(lastCodeConversationModelKey(LOCAL_AGENT_HOST_PROVIDER_ID), JSON.stringify({ model }), StorageScope.PROFILE, StorageTarget.MACHINE),
	setCodeDefaults: value => services.get(IConfigurationService).updateValue(codeConversationDefaultsSetting, value),
	setLocalModels: models => { localModels = models; localModelsChanged.fire(); },
	editChatTask: () => {
		const existing = services.get(IAutomationService).automations.get().find(plan => plan.target.session.type === 'newChat')!;
		void services.get(IAutomationDialogService).showAutomationDialog({ existing });
	},
	newChatTask: () => { void services.get(IAutomationDialogService).showAutomationDialog({ sessionMode: 'chat' }); },
	manageHosts: () => commands.executeCommand('sessions.action.manageAgentHosts'),
	connectedHosts: () => registry.getProviders().map(provider => provider.label),
	hostChanges,
	registered,
	workbenchRegistered: !!ViewsRegistry.getViewContainer('ash.automation'),
	saved,
	opened,
	errors,
	notifications: () => notices.map(({ message, closed }) => ({ message, closed })),
	async openNotification() { await notices.at(-1)?.actions[0]?.run(); },
	async refresh() { await services.get(IAutomationService).refresh(); },
	async rename() {
		plans = plans.map(plan => ({ ...plan, revision: plan.revision + 1, definition: { ...plan.definition, title: 'Updated review', prompt: 'Updated instructions' } }));
		await services.get(IAutomationService).refresh();
	},
	selectDirectory(value) { directory = value; },
	rejectSave() { rejectSave = true; },
	failHistory() { historyUnavailable = true; },
	recoverHistory() { historyUnavailable = false; },
	deferRun() { deferNextRun = true; },
	setRunNotifications: mode => services.get(IConfigurationService).updateValue(SCHEDULED_TASK_NOTIFICATIONS_SETTING, mode),
	async requestInput() { run = { ...run, status: 'needsInput', message: 'Confirm changes', finishedAt: null }; await services.get(IAutomationService).refresh(); },
	async failRun() { run = { ...run, status: 'failed', message: 'Could not create session' }; await services.get(IAutomationService).refresh(); },
	prompts,
	back() { return sessions.openPreviousSession(); },
	forward() { return sessions.openNextSession(); },
	openDraft() { sessions.openNewSession('New draft'); },
	selectedTitle() { const selected = sessions.codeHost.selection.get(); return selected?.kind === 'untitled' ? selected.session.title : selected?.active.session.title.get(); },
	async remoteEdit() {
		plans = plans.map(plan => ({ ...plan, revision: plan.revision + 1 }));
		await services.get(IAutomationService).refresh();
	},
	disconnect() { connection.set('disconnected', undefined); },
	reopen() { return commands.executeCommand('sessionsView.manageScheduledTasks'); },
	stops() { return stops; },
	async finish() {
		run = { ...run, status: 'completed', message: null, finishedAt: Date.now() };
		await services.get(IAutomationService).refresh();
	},
	help() {
		const content = (type: AccessibleViewType): string => {
			const provider = AccessibleViewRegistry.getImplementations().find(item => item.name === `sessionsAutomations${type}`)?.getProvider(services);
			if (!provider) throw new Error('Missing accessibility provider');
			try { return provider.provideContent(); } finally { provider.dispose(); }
		};
		return { help: content(AccessibleViewType.Help), view: content(AccessibleViewType.View) };
	},
};

window.addEventListener('pagehide', () => resources.dispose(), { once: true });

document.body.dataset.ready = 'true';
