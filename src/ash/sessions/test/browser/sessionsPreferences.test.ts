import { NullSymphonyBackendService } from '../../../platform/symphony/common/symphonyService.js';
import { createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { testSessionPanes } from './testSessionPanes.js';
import { testSessionLookup } from '../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { IDocumentControlService, type DocumentControlService } from '../../contrib/documentControl/browser/documentControlService.js';
import { isWindows } from '../../../base/common/platform.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { lightColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { IPreferencesService } from '../../../workbench/services/preferences/common/preferences.js';
import { IsSessionsWindowContext } from '../../../workbench/common/contextkeys.js';
import '../../../workbench/contrib/browserView/browser/browserView.contribution.js';
import '../../contrib/automations/browser/automations.contribution.js';
import '../../contrib/preferences/electron-browser/deviceStorageSettings.contribution.js';
import '../../contrib/preferences/electron-browser/worktreeSettings.contribution.js';
import '../../../workbench/contrib/terminal/common/terminalConfiguration.js';
import '../../../workbench/contrib/tasks/browser/runAutomaticTasks.js';
import { IAgentVoiceService, NullAgentVoiceService } from '../../../platform/agentHost/common/agentService.js';
import '../../../workbench/contrib/agentsVoice/browser/agentsVoice.contribution.js';
import { IMemoriesService } from '../../../platform/memories/common/memoriesService.js';
import { IMemorySettingsNavigation, MemorySettingsNavigation, OPEN_MEMORIES_COMMAND_ID } from '../../../workbench/contrib/memories/browser/memorySettings.js';
import { IChatWidgetService } from '../../../workbench/contrib/chat/browser/chat.js';
import { ChatWidgetService } from '../../../workbench/contrib/chat/browser/widget/chatWidgetService.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { ISymphonyService, SymphonyService } from '../../contrib/symphony/browser/symphonyService.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { IAgentSessionService } from '../../../platform/agentHost/common/agentService.js';
import { DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW, IAgentModelsService, type AgentModelDefaults, type AgentModelDefaultsUpdate, type CustomModelProvider, type ModelProviderConnectionTest, type ModelProviderConnectionTestResult } from '../../../platform/models/common/agentModels.js';
import { ITeamsManagementService } from '../../../workbench/services/teams/common/teamsManagement.js';
import { constObservable, observableValue } from '../../../base/common/observable.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { setARIAContainer } from '../../../base/browser/ui/aria/aria.js';
import '../../../workbench/contrib/advisor/browser/advisor.contribution.js';
import '../../../workbench/contrib/search/browser/grep.contribution.js';
import { IContentSearchConfigurationService, type ContentSearchEngine } from '../../../platform/search/common/search.js';
import { ILanguageServerService, type LanguageServerEnablement } from '../../../platform/language/common/languageServerService.js';
import { ISessionProviderScopeService, type ISessionProviderScope, type ISessionProviderServices } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IAppServerApi } from '../../../platform/agentHost/common/appServerApi.js';
import { createDisconnectedRendererApi } from '../../../workbench/browser/rendererApi.js';
import { IProjectService, type ProjectSummary } from '../../../platform/projects/common/projectService.js';
import { AgentWindowModeContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IChatSpeechToTextService, ChatSpeechToTextService } from '../../../workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { IVoiceCodeTranscriptionClient, VoiceCodeTranscriptionClient } from '../../../workbench/contrib/chat/browser/speechToText/voiceCodeTranscriptionClient.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../platform/telemetry/common/telemetryUtils.js';
import { ISecretStorageStatusService } from '../../../platform/secrets/common/secrets.js';
import { createTestLanguageModelToolsService } from '../../../workbench/contrib/chat/test/common/tools/testLanguageModelToolsService.js';
import '../../../workbench/contrib/screenshotTool/browser/screenshotTool.contribution.js';
import '../../../workbench/contrib/chat/browser/chat.shared.contribution.js';
import { quickInputServiceTestControls } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import { IExtensionService } from '../../../workbench/services/extensions/common/extensionService.js';
import { TestExtensionService } from '../../../workbench/test/common/testExtensionServices.js';
import { IAgentExecutionSettingsService } from '../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IPromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IMenuService } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { resolveKeybinding } from '../../../base/common/keybindings.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { canceled, errorHandler } from '../../../base/common/errors.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { IGlobalExtensionEnablementService } from '../../../platform/extensionManagement/common/extensionManagement.js';
import { IPluginManagementService } from '../../../platform/extensionManagement/common/pluginManagementService.js';
import { IAgentCapabilitiesService } from '../../../platform/agentCapabilities/common/agentCapabilitiesService.js';
import { IWorkspaceTrustApi } from '../../../platform/workspace/common/workspaceTrust.js';
import { ILanguageModelToolsService } from '../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import type { INativeHostApi } from '../../../platform/native/common/nativeHost.js';
import { IMainProcessService } from '../../../platform/ipc/common/mainProcessService.js';
import { projectMaterialFilesChannel, projectMaterialFilesLocation, resolveProjectMaterialFilesDirectory, type ProjectMaterialFilesConfiguration, type ProjectMaterialFilesRelocationResult } from '../../../platform/projects/common/projectMaterialFiles.js';
import { INativeHostService } from '../../../workbench/common/services.js';
import { IFileDialogService, type IOpenDialogOptions } from '../../../platform/dialogs/common/dialogs.js';
import { IAccountService, type AccountState, type AccountLoginCompletion, type AccountLoginChallenge, type AccountLoginMethod, type ProviderSubscriptionQuota, type ProviderSubscriptionRenewal } from '../../../platform/accounts/common/accountService.js';
import { IGitHubService } from '../../../platform/github/common/githubService.js';
import { IAccountPolicyService } from '../../../workbench/services/policies/common/accountPolicyService.js';
import { IManagedSettingsUpdateService } from '../../../workbench/services/policies/common/managedSettingsUpdate.js';
import { ManagedSettingsUpdateService } from '../../../workbench/services/policies/browser/managedSettingsUpdateService.js';
import { IGitHubConnectionService } from '../../../workbench/services/accounts/common/gitHubConnectionService.js';
import { GitHubReviewModel, IGitHubReviewModel } from '../../../workbench/contrib/github/browser/githubReviewModel.js';
import '../../contrib/projects/browser/projects.contribution.js';
import { ILanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Emitter, Event } from '../../../base/common/event.js';
import { URI } from '../../../base/common/uri.js';
import { IAppServerHookApi, IAppServerSkillApi } from '../../../platform/agentHost/common/appServerApi.js';
import { IExtensionManagementService } from '../../../platform/extensionManagement/common/extensionManagementService.js';
import { CommandRegistry, CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { IPathService } from '../../../platform/path/common/pathService.js';
import { createTestPathService } from '../../../workbench/test/common/workbenchHostTestServices.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { IAppServerRemoteAgentService } from '../../../workbench/services/remote/common/appServerRemoteAgentService.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { ITextFileService } from '../../../workbench/services/textfile/common/textfiles.js';
import { TestUriIdentityServices } from '../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { BrowserWorkingCopyService } from '../../../workbench/services/workingCopy/browser/browserWorkingCopyService.js';
import { IWorkingCopyService } from '../../../workbench/services/workingCopy/common/workingCopyService.js';
import { IWorkbenchHostService } from '../../../workbench/services/host/common/workbenchHostService.js';
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { IFileService } from '../../../platform/files/common/files.js';
import { desktopStorageChannelName, IProfileStorageService, type ProfileStorageOverview, type WorktreePreferences } from '../../../platform/storage/common/profileStorageService.js';
import { Severity, type INotification, type INotificationService } from '../../../platform/notification/common/notification.js';
import { TestConfigurationService as SuggestionConfiguration } from '../../../workbench/services/configuration/test/common/testServices.js';
import { SessionsConfiguration } from '../../../workbench/services/sessions/common/configuration.js';
import { SessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { registerWorktreeStorageSuggestion } from '../../../workbench/contrib/sessions/browser/views/sessionStorageCleanupNotice.js';
import { IWorkbenchEnvironmentService } from '../../../workbench/services/environment/common/environmentService.js';
import { ILanguagePackService } from '../../../platform/languagePacks/common/languagePacks.js';
import { ILocaleService, LocalizationConfiguration } from '../../../workbench/services/localization/common/locale.js';
import { createEmptyTestLanguagePacks, createTestLocaleService } from '../../../workbench/services/localization/test/common/localizationTestUtils.js';
import { localize, onDidChangeLanguage } from '../../../nls.js';
import { ILocalizationService } from '../../../workbench/services/localization/common/localizationService.js';
import { IChatListCatalog, type ArchivedCatalogConversation } from '../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import type { IClipboardService } from '../../../platform/clipboard/common/clipboardService.js';
import { AccessibilityVerbositySettingId, AccessibleViewProviderId, AccessibleViewType, type IAccessibleViewService } from '../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../platform/accessibility/browser/accessibleViewRegistry.js';
import type { IChatService } from '../../../workbench/services/chat/common/chatService.js';

test('worktree storage suggestion opens review for eligible archived worktrees on a low disk', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using timers = toDisposable(() => mock.timers.reset());
	const overview: ProfileStorageOverview = {
		profileRoot: '/profile', worktreeRoot: '/worktrees', desktop: undefined, worktreeBytes: 1024, sessionBytes: 0, projectFilesBytes: 0, otherBytes: 0, complete: true,
		worktreeAvailableBytes: 1024, worktrees: [{ sessionId: 'session', threadId: 'thread', revision: 1, path: '/worktrees/one', title: 'Archived', sizeBytes: 1024 }],
	};
	const sessions = {
		...testSessionLookup,
		state: 'ready', sessions: [{ isArchived: constObservable(true), workspace: constObservable({ authorityId: 'local' }) }], onDidChange: Event.None,
	} as unknown as ISessionsManagementService;
	const notices: INotification[] = [];
	const notifications = {
		notify: (notice: INotification) => { notices.push(notice); return { close() { } }; },
	} as unknown as INotificationService;
	let opened = 0;
	const openStorage = async () => { opened++; };
	const storage: IProfileStorageService = {
		_serviceBrand: undefined,
		overview: constObservable(overview),
		readOverview: async () => overview,
		refreshOverview: async () => assert.fail('Unexpected storage refresh'),
		clearDesktopCache: async () => assert.fail('Unexpected desktop cache cleanup'),
		readWorktrees: async () => assert.fail('Unexpected worktree preferences read'),
		readRetainedDirectories: async () => [],
		openWorktreeDirectory: async () => assert.fail('Unexpected open'),
		discardRetainedDirectory: async () => assert.fail('Unexpected discard'),
		configureWorktrees: async () => assert.fail('Unexpected worktree preferences update'),
		cleanWorktree: async () => assert.fail('Cleanup needs confirmation'),
	};
	const dom = new JSDOM('', { url: 'https://ash.test' });
	using lifetime = toDisposable(() => dom.window.close());
	using profile = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'suggestions', flushInterval: 0 });
	const list = new SessionsListModelService(profile);
	using configuration = new SuggestionConfiguration();
	using empty = registerWorktreeStorageSuggestion(sessions, { ...storage, readOverview: async () => ({ ...overview, worktrees: [] }) }, notifications, list, configuration, openStorage);
	using eligible = registerWorktreeStorageSuggestion(sessions, storage, notifications, list, configuration, openStorage);
	assert.equal(notices.length, 0);
	mock.timers.tick(5000);
	await Promise.resolve();
	assert.equal(notices.length, 1);
	assert.equal(notices[0]!.severity, Severity.Warning);
	const notice = list.notices.get()[0]!;
	assert.equal(notice.severity, Severity.Warning);
	await notice.secondaryAction!.run();
	assert.equal(configuration.getValue(SessionsConfiguration.storageCleanupSuggestion), false);
	assert.equal(list.notices.get()[0], undefined);
	await configuration.updateValue(SessionsConfiguration.storageCleanupSuggestion, true);
	mock.timers.tick(5000);
	await Promise.resolve();
	await list.notices.get()[0]!.action!.run();
	assert.equal(opened, 1);
	assert.equal(list.notices.get()[0], undefined);
});

test('Translucent sidebar is opt-in and independent of the chat background', async () => {
	using configuration = new SuggestionConfiguration();
	const key = SessionsConfiguration.sidebarMica;
	assert.equal(configuration.getValue(key), false);
	await configuration.updateValue(SessionsConfiguration.backgroundColor, 'cool');
	await configuration.updateValue(key, true);
	assert.equal(configuration.getValue(key), true);
	await configuration.updateValue(key, undefined);
	assert.equal(configuration.getValue(key), false);
	assert.equal(configuration.getValue(SessionsConfiguration.backgroundColor), 'cool');
});

test('Sessions modified filtering excludes window defaults, fixed values and language-only overrides', async () => {
	const [{ testConfigurationService }, { ConfigurationRegistry, ConfigurationScope }, { SettingsTreeModel }] = await Promise.all([
		import('../../../workbench/services/configuration/test/common/testServices.js'),
		import('../../../platform/configuration/common/configurationRegistry.js'),
		import('../../../workbench/contrib/preferences/browser/settingsTreeModels.js'),
	]);

	const { ConfigurationService: SessionsConfigurationService } = await import('../../services/configuration/browser/configurationService.js');
	const ConfigurationService = testConfigurationService(SessionsConfigurationService); const registry = new ConfigurationRegistry();
	for (const [key, readOnly] of [['sessions.editable', false], ['sessions.fixed', true], ['sessions.language', false]] as const) {
		registry.registerConfiguration({ key, defaultValue: true, agentsWindow: { default: false, readOnly }, scope: ConfigurationScope.LANGUAGE_OVERRIDABLE, parse: value => value as boolean });
	}
	using configuration = new ConfigurationService({ registry });
	using tree = new SettingsTreeModel<string>(id => registry.getConfiguration(id) !== undefined && configuration.inspect(id).userLocalValue !== undefined);
	tree.setChildren([...registry.getConfigurations()].map(id => ({ element: { kind: 'item', id, title: id, description: '', value: id } })));
	tree.setQuery('@modified');
	using listener = configuration.onDidChangeConfiguration(() => tree.refilter());
	assert.deepEqual(tree.visibleItems.map(item => item.id), []);
	await configuration.write('{ "sessions.editable": false, "sessions.fixed": true, "[typescript]": { "sessions.language": true } }');
	assert.deepEqual(tree.visibleItems.map(item => item.id), ['sessions.editable'], 'an explicit Sessions default counts, while fixed Workbench and language values do not');
	await configuration.updateValue('sessions.editable', undefined);
	assert.deepEqual(tree.visibleItems.map(item => item.id), []);
});

test('Sessions preferences opens preferences and service controls in one localized Settings view', async () => {
	const unexpectedErrors: unknown[] = [];
	const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
	errorHandler.setUnexpectedErrorHandler(error => unexpectedErrors.push(error));
	using restoreErrorHandler = toDisposable(() => errorHandler.setUnexpectedErrorHandler(previousErrorHandler));
	const browser = new JSDOM('<!doctype html><body class="ash-sessions-window"></body>', { url: 'https://sessions-preferences.test/' });
	const { window } = browser;
	using aria = setARIAContainer(window.document.body);
	for (const [name, value] of Object.entries({ window, document: window.document, Node: window.Node, Element: window.Element, HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, HTMLTextAreaElement: window.HTMLTextAreaElement, Event: window.Event, MouseEvent: window.MouseEvent })) {
		Object.defineProperty(globalThis, name, { configurable: true, value });
	}
	window.HTMLElement.prototype.scrollTo = function () { };
	window.Element.prototype.scrollIntoView = () => { };
	// JSDOM has no layout; shared keyboard navigation still checks rendered visibility.
	Object.defineProperty(window.Element.prototype, 'getClientRects', {
		value: function (this: Element) { return this.isConnected && !this.closest('[hidden], [inert]') ? [{}] : []; },
	});
	window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
	window.HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
		this.dispatchEvent(new window.Event('close'));
	};
	await import('../../browser/activityBarAccessibility.js');
	await import('../../contrib/canvasEditor/browser/canvasEditor.contribution.js');
	await import('../../../workbench/contrib/chat/browser/chatManagement/chatManagement.contribution.js');
	await import('../../../workbench/contrib/preferences/browser/preferences.contribution.js');
	await import('../../../workbench/contrib/preferences/browser/preferencesActions.js');
	await import('../../../workbench/electron-browser/desktop.contribution.js');
	const [{ SessionsPreferences, ISessionsPreferences }, { testConfigurationService }, { ContextKeyService, IContextKeyService }] = await Promise.all([
		import('../../contrib/preferences/browser/sessionsPreferences.js'),
		import('../../../workbench/services/configuration/test/common/testServices.js'),
		import('../../../platform/contextkey/browser/contextKeyService.js'),
	]);

	const { ConfigurationService: SessionsConfigurationService } = await import('../../services/configuration/browser/configurationService.js');
	const ConfigurationService = testConfigurationService(SessionsConfigurationService); const model = { provider: 'openai', model: 'gpt-test' };
	const otherModel = { provider: 'anthropic', model: 'claude-test' };
	const changed = new Emitter<void>();
	let modelCatalog = [
		{ model, displayName: 'GPT Test' },
		{ model: otherModel, displayName: 'Claude Test' },
		{ model: { provider: 'kimi', model: 'kimi-test' }, displayName: 'Kimi Test' },
		{ model: { provider: 'kimi-desktop', model: 'desktop-test' }, displayName: 'Desktop Test' },
	];
	let readRefreshedCatalog = async () => modelCatalog;
	let connectionReadError: Error | undefined;
	let visible = true;
	const writes: boolean[] = [];
	const savedKeys: string[] = [];
	const customProviders = new Map<string, CustomModelProvider>();
	const customKeys = new Map<string, string>();
	const customProviderWrites: string[] = [];
	const connectionProbes: ModelProviderConnectionTest[] = [];
	let probeConnection = async (): Promise<ModelProviderConnectionTestResult> => ({ type: 'passed', modelIds: [] });
	let saveApiKey = async () => { };
	let desktopReady = true;
	let desktopReuse = true;
	const desktopReuseWrites: boolean[] = [];
	const emptyQuota: ProviderSubscriptionQuota = { plan: null, membershipStatus: null, monthly: null, renewal: null, limits: [] };
	let readDesktopQuota = async (): Promise<ProviderSubscriptionQuota> => emptyQuota;
	const renewals: ProviderSubscriptionRenewal[] = [];
	const removedKeys: string[] = [];
	const advisorModel = { provider: 'openai', model: 'gpt-6.1-sol' };
	let advisor: import('../../../workbench/services/chat/common/chatService.js').AdvisorConfig | null = { model: advisorModel, enabled: true, maxCalls: 5, maxOutputTokens: 4096, reasoningEffort: 'high' };
	const advisorWrites: (typeof advisor | null)[] = [];
	const chat = {
		onDidBecomeReady: Event.None,
		onDidUpdateThread: Event.None,
		onDidChangeModels: changed.event,
		listAdvisorModels: async () => [{ model: advisorModel, displayName: 'GPT-6.1 Sol' }, { model: otherModel, displayName: 'Claude Test' }],
		readAdvisorDefault: async () => advisor,
		saveAdvisorDefault: async (next: typeof advisor) => { advisor = next; advisorWrites.push(next); },
		listModelCatalog: async () => modelCatalog,
		listModels: async () => [{ model, displayName: 'GPT Test' }],
		setModelPreferences: async () => { },
		listCustomModelProviders: async () => {
			if (connectionReadError) { throw connectionReadError; }
			return [...customProviders.values()];
		},
		saveCustomModelProvider: async (provider: CustomModelProvider) => {
			customProviderWrites.push(provider.id);
			customProviders.set(provider.id, provider);
			changed.fire();
		},
		removeCustomModelProvider: async (id: string) => { customProviders.delete(id); customKeys.delete(id); changed.fire(); },
		testProviderConnection: async (draft: ModelProviderConnectionTest) => { connectionProbes.push(draft); return probeConnection(); },
		testProviderModel: async () => ({ type: 'passed' }),
		listModelProviders: async () => {
			if (connectionReadError) throw connectionReadError;
			return [
				{ connection: 'openai', provider: 'openai', displayName: 'OpenAI API', access: 'apiKey', active: true, configured: true, ready: false, apiKeyPolicy: 'required', apiKeyConfigured: savedKeys.length > 0, selection: { type: 'credentialsNotReady' } },
				{ connection: 'anthropic-api', provider: 'anthropic', displayName: 'Anthropic API', access: 'apiKey', active: false, configured: false, ready: false, apiKeyPolicy: 'required', apiKeyConfigured: false },
				{ connection: 'chatgpt-subscription', provider: 'openai', displayName: 'ChatGPT Subscription', access: 'subscription', active: true, configured: true, ready: true, apiKeyPolicy: 'unsupported', apiKeyConfigured: false, selection: { type: 'selected' } },
				{ connection: 'chatgpt-plan', provider: 'openai', displayName: 'ChatGPT Plan (Ash)', access: 'subscription', active: false, configured: false, ready: false, apiKeyPolicy: 'unsupported', apiKeyConfigured: false },
				{ connection: 'kimi', provider: 'kimi', displayName: 'Kimi', access: 'apiKey', active: false, configured: false, ready: false, apiKeyPolicy: 'required', apiKeyConfigured: false },
				{ connection: 'bigmodel', provider: 'bigmodel', displayName: 'BigModel', access: 'apiKey', active: false, configured: false, ready: false, apiKeyPolicy: 'required', apiKeyConfigured: false },
				{ connection: 'zai', provider: 'zai', displayName: 'Z.AI', access: 'apiKey', active: false, configured: false, ready: false, apiKeyPolicy: 'required', apiKeyConfigured: false },
				{ connection: 'kimi-subscription', provider: 'kimi', displayName: 'Kimi Subscription', access: 'subscription', active: true, configured: true, ready: true, apiKeyPolicy: 'unsupported', apiKeyConfigured: false },
				{ connection: 'kimi-desktop', provider: 'kimi-desktop', displayName: 'Kimi Desktop', access: 'subscription', active: desktopReady && desktopReuse, configured: desktopReady, ready: desktopReady && desktopReuse, apiKeyPolicy: 'unsupported', apiKeyConfigured: false, ...(!desktopReuse && desktopReady ? { selection: { type: 'disconnected' } } : {}) },
				...[...customProviders.values()].map(({ id, name }) => ({
					connection: id, provider: id, displayName: name, access: 'apiKey', active: true, configured: true, ready: true,
					apiKeyPolicy: 'optional', apiKeyConfigured: customKeys.has(id),
				})),
			];
		},
		readProviderSubscriptionQuota: async (connection: string) => {
			assert.equal(connection, 'kimi-desktop');
			return readDesktopQuota();
		},
		setProviderSubscriptionReuse: async (connection: string, enabled: boolean, renewal?: ProviderSubscriptionRenewal) => {
			assert.equal(connection, 'kimi-desktop');
			if (renewal) { assert.ok(enabled); renewals.push(renewal); return; }
			desktopReuseWrites.push(enabled);
			desktopReuse = enabled;
			changed.fire();
		},
		isModelVisible: () => visible,
		setModelProviderApiKey: async (connection: string, key: string) => {
			await saveApiKey();
			if (customProviders.has(connection)) {
				customKeys.set(connection, key);
				changed.fire();
			} else {
				savedKeys.push(key);
			}
		},
		removeModelProviderApiKey: async (connection: string) => { removedKeys.push(connection); savedKeys.length = 0; },
		refreshModels: () => readRefreshedCatalog(),
		setModelVisible: async (_model: typeof model, next: boolean) => {
			writes.push(next);
			visible = next;
			changed.fire();
		},
	} as unknown as IChatService;
	const accessibleView = { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService;
	using configuration = new ConfigurationService();
	using contextKeys = new ContextKeyService();
	contextKeys.setContext('isSessionsWindow', true);
	const { InstantiationService } = await import('../../../platform/instantiation/common/instantiationService.js');
	const { IConfigurationService } = await import('../../../platform/configuration/common/configuration.js');
	const { ILocalTranscriptionService, ILocalTranscriptionModelService } = await import('../../../platform/localTranscription/common/localTranscription.js');
	const { NullLocalTranscriptionService } = await import('../../../workbench/services/localTranscription/browser/localTranscriptionService.js');
	using services = new InstantiationService();
	services.registerInstance(IContextKeyService, contextKeys);
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	using transcription = new NullLocalTranscriptionService();
	const { IChatService: ChatService } = await import('../../../workbench/services/chat/common/chatService.js');
	services.registerInstance(ChatService, chat);
	using chatWidgets = services.createInstance(ChatWidgetService);
	services.registerInstance(IChatWidgetService, chatWidgets);
	services.registerInstance(ILanguageModelsService, chat as unknown as ILanguageModelsService);
	let modelDefaults: AgentModelDefaults = { revision: 1, model: null, reasoningEffort: null, codeReviewModel: otherModel, commitMessageModel: null, commitMessageEnabled: false };
	const modelWrites: AgentModelDefaultsUpdate[] = [];
	let rejectCommitInstructions = false;
	services.registerInstance(IAgentModelsService, {
		onDidChangeModels: Event.None,
		readDefaults: async () => modelDefaults,
		configureDefaults: async (update, revision) => {
			assert.equal(revision, modelDefaults.revision);
			if (rejectCommitInstructions && update.commitMessageInstructions !== undefined) throw new Error('Config is locked.');
			modelWrites.push(update);
			modelDefaults = { ...modelDefaults, ...update, revision: revision + 1 };
		},
	} as IAgentModelsService);
	services.registerInstance(ISecretStorageStatusService, { _serviceBrand: undefined, readState: async () => ({ status: 'available' }), authorizeAccess: async () => ({ status: 'available' }) });
	services.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
	services.registerInstance(IConfigurationService, configuration);
	using themes = new TestThemeService(lightColorTheme);
	services.registerInstance(IThemeService, themes);
	services.registerInstance(ILocalTranscriptionModelService, transcription);
	services.registerInstance(ILocalTranscriptionService, transcription);
	const { IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService } = await import('../../../platform/dictation/common/dictation.js');
	const { ISpeechService } = await import('../../../workbench/contrib/speech/common/speechService.js');
	const { SpeechService } = await import('../../../workbench/contrib/speech/browser/speechService.js');
	services.registerInstance(IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService);
	services.registerInstance(IAgentVoiceService, NullAgentVoiceService);
	services.registerSingleton(IExtensionService, () => new TestExtensionService());
	using speech = services.createInstance(SpeechService);
	services.registerInstance(ISpeechService, speech);
	services.registerSingleton(IChatSpeechToTextService, () => services.createInstance(ChatSpeechToTextService));
	services.registerSingleton(IVoiceCodeTranscriptionClient, () => services.createInstance(VoiceCodeTranscriptionClient));
	services.registerInstance(ITelemetryService, NullTelemetryService);
	const { INotificationService } = await import('../../../platform/notification/common/notification.js');
	const { TestNotificationService } = await import('../../../workbench/services/notification/test/common/testNotificationService.js');
	using notifications = new TestNotificationService();
	services.registerInstance(INotificationService, notifications);
	const { IClipboardService: ClipboardService } = await import('../../../platform/clipboard/common/clipboardService.js');
	const { IContextMenuService: ContextMenus } = await import('../../../platform/contextview/browser/contextView.js');
	const { IContextViewService } = await import('../../../platform/contextview/browser/contextView.js');
	const { BrowserContextViewService } = await import('../../../platform/contextview/browser/contextViewService.js');
	const { BrowserContextMenuService } = await import('../../../platform/contextview/browser/contextMenuService.js');
	const { IAccessibleViewService: AccessibleView } = await import('../../../platform/accessibility/browser/accessibleView.js');
	const copied: string[] = [];
	const openedDirectories: string[] = [];
	services.registerInstance(ClipboardService, {
		_serviceBrand: undefined,
		triggerPaste: () => undefined,
		read: async () => [],
		readText: async () => '', writeText: async text => { copied.push(text); }, readFindText: async () => '',
		writeFindText: async () => { },
		readImage: async () => new Uint8Array(), writeImage: async () => { },
		readResources: async () => ({ resources: [], operation: 'copy' }), writeResources: async () => { }, hasResources: async () => false,
	} satisfies IClipboardService);
	services.registerInstance(IKeybindingService, {
		_serviceBrand: undefined,
		inChordMode: false, onDidUpdateKeybindings: Event.None, getKeybindings: () => [],
		enableKeybindingHoldMode: () => undefined,
		registerSchemaContribution: () => Disposable.None,
		resolveKeybinding,
		resolveUserBinding: () => undefined, lookupKeybindings: () => [], lookupKeybinding: () => undefined,
	});
	using windowContextView = new BrowserContextViewService(window.document.body);
	services.registerInstance(IContextViewService, windowContextView);
	services.registerSingleton(ContextMenus, () => services.createInstance(BrowserContextMenuService));
	const { HoverService, IHoverService } = await import('../../../platform/hover/browser/hoverService.js');
	services.registerSingleton(IHoverService, () => new HoverService(configuration, windowContextView, services.get(ContextMenus)));
	services.registerInstance(AccessibleView, accessibleView);
	services.registerInstance(IAppServerSkillApi, { _serviceBrand: undefined, onDidChangeSkills: Event.None, readTextResource: async () => { throw new Error('No Skill body in this test fixture'); }, list: async () => ({ generation: 0, skills: [] }), read: async () => ({ revision: 0, catalog: { generation: 0, skills: [] }, diagnostics: [] }), registerSource: async () => { throw new Error('Unexpected skill source registration'); }, setEnabled: async () => { } });
	const documentAccess = new Set<string>();
	services.registerInstance(IDocumentControlService, {
		onDidChange: Event.None,
		listApplications: async () => ['Writer', 'Sheet'].map(name => ({
			name, id: name + '.Application', enabled: documentAccess.has(name), busy: false, revokeFailed: false,
			setEnabled: async (enabled: boolean, current: () => boolean) => {
				assert.ok(current());
				if (enabled) documentAccess.add(name);
				else documentAccess.delete(name);
			},
		})),
	} as unknown as DocumentControlService);
	services.registerInstance(IExtensionManagementService, { onDidChangeInstalled: Event.None, listInstalled: async () => [], listEditorExtensions: async () => ({ extensions: [] }) } as unknown as IExtensionManagementService);
	// Search renders Customize as well as Models; its required services belong to this dialog fixture.
	const unsupportedExtensionAction = async (): Promise<never> => { throw new Error('Extension mutation is outside this Preferences test'); };
	services.registerInstance(IQuickInputService, {
		...quickInputServiceTestControls,

		createQuickPick: () => { throw new Error('Extension filter selection is outside this Preferences test'); },
		input: unsupportedExtensionAction,
	});
	services.registerInstance(IGlobalExtensionEnablementService, {
		_serviceBrand: undefined,
		onDidChangeEnablement: Event.None, getDisabledExtensions: () => [],
		enableExtension: unsupportedExtensionAction, disableExtension: unsupportedExtensionAction,
	});
	services.registerInstance(IPluginManagementService, {
		_serviceBrand: undefined,
		onDidChange: Event.None, list: async () => ({ revision: 0, activationGeneration: 0, packages: [] }),
		installLocal: unsupportedExtensionAction, installArchive: unsupportedExtensionAction, exportArchive: unsupportedExtensionAction,
		installFromGit: unsupportedExtensionAction, enable: unsupportedExtensionAction, disable: unsupportedExtensionAction,
		grant: unsupportedExtensionAction, revokeGrant: unsupportedExtensionAction, uninstall: unsupportedExtensionAction,
	});
	const commandRegistry = new CommandRegistry();
	const simulatedCommands = new Set(['agentSession.delete', 'workbench.action.chat.openAgentDebugPanelForSession', 'workbench.action.terminal.selectDefaultProfile', 'workbench.action.manageAccounts']);
	using inheritedCommands = commandRegistry.registerMany([...CommandsRegistry.getCommands().values()].filter(command => !simulatedCommands.has(command.id)));
	using commands = new CommandService(services, commandRegistry);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IMenuService, services.createInstance(MenuService));
	let confirmClearUsage = false;
	let clearRequests = 0;
	let dailyUsageReads = 0;
	let usageDetailsReads = 0;
	let discardPrompts = 0;
	let confirmProviderDeletion = false;
	let confirmArchiveDeletion = false;
	const deletedArtifacts: string[] = [];
	const { ISessionArtifactActions } = await import('../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js');
	services.registerInstance(ISessionArtifactActions, {
		_serviceBrand: undefined,
		prepare: async ids => ids.includes('standalone-code') ? {
			checkbox: { label: 'Permanently delete linked artifacts', checked: false },
			apply: async id => { deletedArtifacts.push(id); },
		} : undefined,
	});
	const archiveConfirmations: string[] = [];
	const artifactChecks: (boolean | undefined)[] = [];
	services.registerInstance(IDialogService, {
		confirm: async options => {
			assert.equal(options.destructive, true);
			if (options.message === 'Discard unsaved changes?') {
				discardPrompts++;
				assert.equal(options.cancelButton, 'Keep editing');
				return { confirmed: false };
			}
			if (options.message === 'Clear all usage records on this server?') return { confirmed: confirmClearUsage };
			if (options.message === 'Delete provider Renamed and its saved API key?') return { confirmed: confirmProviderDeletion };
			artifactChecks.push(options.checkbox?.checked);
			assert.match(options.detail ?? '', /permanently deleted/u);
			archiveConfirmations.push(options.message);
			return { confirmed: confirmArchiveDeletion, checkboxChecked: !!options.checkbox };
		},
	} as IDialogService);
	const codeProjects: readonly ProjectSummary[] = [
		{ id: 'code-a', name: 'First Code project', revision: 1, archived: false, sessionCount: 1, sessionIds: ['archived-code'], folders: [URI.file('/first')] },
		{ id: 'code-b', name: 'Second Code project', revision: 1, archived: false, sessionCount: 0, folders: [URI.file('/second')] },
		{ id: 'code-archived', name: 'Archived Code project', revision: 1, archived: true, sessionCount: 0, folders: [] },
	];
	services.registerInstance(IProjectService, {
		...createDisconnectedRendererApi().projects,
		list: async scope => scope === 'code' ? codeProjects : [],
	});
	let hookReads = 0;
	services.registerInstance(IAppServerHookApi, {
		_serviceBrand: undefined,
		onDidChangeHooks: Event.None,
		list: async () => {
			hookReads++;
			return [{
				namespace: 'user', configPath: '/fixture/hooks.toml', pausedEvents: [], hooks: [{
					id: 'user:hook:fixture', event: 'preToolUse', enabled: false, toolNames: [], program: 'printf', args: ['fixture'],
				}],
			}];
		},
	});
	services.registerInstance(ITextFileService, { _serviceBrand: undefined, onDidSave: Event.None, onDidChangeFiles: Event.None, resolve: async () => assert.fail('Unexpected text file read'), save: async () => assert.fail('Unexpected text file save') });
	using workingCopyServices = new TestUriIdentityServices();
	using workingCopies = workingCopyServices.createInstance(BrowserWorkingCopyService);
	services.registerInstance(IWorkingCopyService, workingCopies);
	services.registerInstance(IWorkbenchHostService, { _serviceBrand: undefined, downloadText: () => assert.fail('Unexpected download') });
	using workspace = new TestWorkspaceService({ id: 'sessions-preferences', folders: [] });
	services.registerInstance(IWorkspaceContextService, workspace);
	services.registerInstance(IPathService, createTestPathService({}, workspace));
	services.registerInstance(IAppServerRemoteAgentService, { _serviceBrand: undefined, connectionState: 'connected', connection: { kind: 'local', generation: 1 }, onDidChangeConnectionState: Event.None, onDidChangeConnection: Event.None, reconnect: async () => ({ kind: 'alreadyConnected' }), rollbackRuntime: async () => ({ kind: 'cancelled' }) });
	let grepRevision = 7;
	let grepEngine: ContentSearchEngine = 'tgrep';
	services.registerInstance(IContentSearchConfigurationService, {
		_serviceBrand: undefined,
		onDidChangeConfig: Event.None,
		read: async () => ({ revision: grepRevision, engine: grepEngine }),
		configure: async (engine, expectedRevision) => {
			assert.equal(expectedRevision, grepRevision);
			grepEngine = engine;
			grepRevision++;
		},
	});
	using lspChanged = new Emitter<void>();
	using inventoryChanged = new Emitter<void>();
	let projectEnabled = true;
	let rustEnabled = true;
	let downloaded = false;
	let lspEnablement: LanguageServerEnablement = { revision: 11, enabled: true, worktreesEnabled: false };
	services.registerInstance(ILanguageServerService, {
		_serviceBrand: undefined,
		onDidChangeConfig: lspChanged.event,
		onDidChangeInventory: inventoryChanged.event,
		readEnablement: async () => lspEnablement,
		setEnabled: async (enabled, expectedRevision, scope) => {
			assert.equal(expectedRevision, lspEnablement.revision);
			lspEnablement = {
				...lspEnablement,
				revision: expectedRevision + 1,
				...(typeof scope === 'object' ? {} : scope === 'worktrees' ? { worktreesEnabled: enabled } : { enabled }),
			};
			if (typeof scope === 'object') {
				assert.equal(scope.dirId, 'session:demo');
				assert.equal(scope.projectId, 'demo-id');
				if (scope.serverId) {
					assert.equal(scope.serverId, 'rust-analyzer');
					rustEnabled = enabled;
				} else {
					projectEnabled = enabled;
				}
			}
			lspChanged.fire();
		},
		read: async (dirId, scope) => {
			assert.equal(dirId, scope === 'project' ? 'session:demo' : undefined);
			return {
				revision: lspEnablement.revision, configurations: {},
				servers: downloaded && rustEnabled && projectEnabled ? [{ id: 'rust-analyzer', languageIds: ['rust'] }] : [],
				inventory: {
					projectId: scope === 'project' ? 'demo-id' : undefined, projectEnabled, allowed: lspEnablement.enabled,
					entries: [
						{ id: 'rust-analyzer', languageIds: ['rust'], source: downloaded ? 'extension' : 'onDemand', marketplacePackage: downloaded ? undefined : 'ash.rust@ash', enabled: true, projectEnabled: rustEnabled },
						{ id: 'test-server', languageIds: ['test'], source: 'extension', enabled: false, projectEnabled: true },
					],
				},
			};
		},
		control: async () => { throw new Error('Unexpected language server process request'); },
		configure: async () => { throw new Error('Unexpected per-server configuration'); },
		removeConfiguration: async () => { throw new Error('Unexpected per-server reset'); },
	});
	let selectedFolder: URI | undefined;
	const folderPickerRequests: IOpenDialogOptions[] = [];
	services.registerInstance(IFileDialogService, {
		_serviceBrand: undefined,
		pickFolderAndOpen: async () => { throw new Error('Unexpected folder open'); },
		pickWorkspaceAndOpen: async () => { throw new Error('Unexpected workspace open'); },
		showOpenDialog: async options => {
			folderPickerRequests.push(options);
			return selectedFolder ? [selectedFolder] : undefined;
		},
		showSaveDialog: async () => undefined, pickFileToSave: async () => undefined, showSaveConfirm: async () => 2
	});
	services.registerInstance(IChatSessionNavigationService, { _serviceBrand: undefined, createNewConversation: () => { throw new Error('Unexpected draft creation'); }, revision: 0, getActiveConversation: () => undefined, getConversations: () => [], captureActiveDraft: async () => undefined, openConversation: async () => { }, startVoiceConversation: async () => { throw new Error('Unexpected voice start'); }, appendToActiveDraft: () => { } });
	using storage = new BrowserStorageService({ ownerWindow: window as unknown as Window, workspaceId: 'sessions-preferences', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	using symphony = new SymphonyService(NullSymphonyBackendService, storage, notifications);
	services.registerInstance(ISymphonyService, symphony);
	services.registerInstance(IUriIdentityService, workingCopyServices.get(IUriIdentityService));
	const { ITrustedDomainService } = await import('../../../workbench/contrib/url/common/trustedDomainService.js');
	const { TrustedDomainService } = await import('../../../workbench/contrib/url/browser/trustedDomainService.js');
	services.registerSingleton(ITrustedDomainService, () => services.createInstance(TrustedDomainService));
	services.registerInstance(IAgentSessionService, {
		readDailyUsage: async (days: number[]) => {
			dailyUsageReads++;
			return days.slice(1).map(() => []);
		},
		readUsageBySession: async () => {
			usageDetailsReads++;
			const tokens = { reported: 3, complete: true };
			return {
				canClear: true, sessions: clearRequests ? [] : [{
					label: { id: '0123456789', createdAtUnixMs: 10, status: 'deleted', deletedAtUnixMs: 20 },
					usage: { modelInvocations: 1, inputTokens: tokens, outputTokens: tokens },
					referenceCost: { knownAmounts: [{ currency: 'USD', picoUnits: '100' }], complete: false },
				}]
			};
		},
		clearProfileUsage: async () => ++clearRequests,
		onDidChangeSession: Event.None, onDidDeleteSession: Event.None, listAgents: async () => ({ agents: [], diagnostics: [] }),
		readRoleCatalog: async () => ({ agents: [], diagnostics: [] }),
		list: async () => ({ sessions: [{ sessionId: 'trace-1', title: 'Review changes', status: 'active', manager: { statusChangedAtUnixMs: 1000 } }] }),
	} as unknown as IAgentSessionService);
	services.registerInstance(ITeamsManagementService, { teams: constObservable([]), refresh: async () => { } } as unknown as ITeamsManagementService);
	services.registerInstance(ISessionsService, { ...testSessionPanes({}), onDidChange: Event.None, openThread: async () => { throw new Error('Unexpected team conversation navigation'); } } as unknown as ISessionsService);
	const archived = [
		{ sessionId: 'archived-chat', windowMode: 'chat' as const, title: 'Archived Chat fixture', status: 'archived' },
		{ sessionId: 'archived-code', windowMode: 'code' as const, title: 'Archived Code fixture', status: 'archived' },
		{ sessionId: 'standalone-code', windowMode: 'code' as const, title: 'Standalone Code fixture', status: 'archived' },
	];
	const restored: string[] = [];
	const archiveScope = observableValue<string | undefined>('archive fixture scope', undefined);
	const archivedPage = new DeferredPromise<{ entries: readonly ArchivedCatalogConversation[]; }>();
	const bulkRemoteOffsets: number[] = [];
	const bulkRemoteRemoved: string[] = [];
	const bulkLocalRemoved: string[] = [];
	let pagingSignal: AbortSignal | undefined;
	const archiveEntry = (id: string): ArchivedCatalogConversation => ({
		id, title: id,
		restore: async () => assert.fail('Unexpected external archive restore'),
		remove: async () => assert.fail('Unexpected external archive deletion'),
	});
	services.registerInstance(IChatListCatalog, {
		_serviceBrand: undefined,
		sources: [{
			snapshot: constObservable({ entries: [] }),
			archives: {
				scope: archiveScope,
				read: async (scope, offset, signal) => {
					if (scope === 'Bulk account archive') {
						bulkRemoteOffsets.push(offset);
						const id = offset ? 'remote-next' : 'remote-first';
						return {
							entries: [{
								...archiveEntry(id), project: { id: 'remote-project', title: 'Remote project' },
								remove: async () => { bulkRemoteRemoved.push(id); },
							}].filter(entry => !bulkRemoteRemoved.includes(entry.id)),
							nextOffset: offset || bulkRemoteRemoved.length ? undefined : 1,
						};
					}
					if (!offset) return { entries: [archiveEntry(scope)], nextOffset: scope === 'First account archive' ? 1 : undefined };
					pagingSignal = signal;
					return archivedPage.p;
				},
			},
		}],
		attach: () => toDisposable(() => { }),
	});
	services.registerInstance(ISessionsManagementService, {
		...testSessionLookup,
		onDidChange: Event.None,
		get sessions() {
			return archived.filter(item => item.status !== 'deleted').map(item => createSession({
				sessionId: item.sessionId, windowMode: item.windowMode, title: item.title, status: item.status === 'archived' ? 'archived' : 'active',
				nextApprovalMode: 'manual', chats: [],
			}));
		},
		primaryCatalogReady: true, initialize: async () => { }, refresh: async () => { },
		deleteSession: async (id: string) => {
			bulkLocalRemoved.push(id);
			archived.find(entry => entry.sessionId === id)!.status = 'deleted';
		},
		unarchiveSession: async (id: string) => {
			restored.push(id);
			archived.find(entry => entry.sessionId === id)!.status = 'active';
		},
	} as unknown as ISessionsManagementService);
	const editorOpens: { resource: string; target: unknown; }[] = [];
	services.registerInstance(IEditorService, {
		get activeEditor() { return editor.activeInput; },
		openEditor: async (input, options, target) => {
			if (target === 'modalGroup' && input.resource.scheme === 'ash-sessions-settings') {
				await editor.openEditor(input, options, target);
				return;
			}
			assert.equal(window.document.querySelector('.ash-sessions-settings'), null, 'Settings leaves the page before editor ownership changes');
			editorOpens.push({ resource: input.resource.toString(), target });
			return undefined;
		}
	} as IEditorService);
	services.registerInstance(IFileService, { hasProvider: () => false } as unknown as IFileService);
	const projectFilesProfile = URI.file('/profile');
	services.registerInstance(IWorkbenchEnvironmentService, { _serviceBrand: undefined, isBuilt: false, argvResource: URI.file('/argv.json'), userRoamingDataHome: projectFilesProfile, webviewExternalEndpoint: '' });
	let storageReads = 0;
	let cacheCleanups = 0;
	const revealedStoragePaths: string[] = [];
	const selectedProjectFilesFolder = URI.file('/new project files').fsPath;
	const projectFilesDirectory = () => resolveProjectMaterialFilesDirectory(projectFilesProfile, configuration.getValue<ProjectMaterialFilesConfiguration>(projectMaterialFilesLocation));
	const allowProjectFilesMove = new DeferredPromise<void>();
	let projectFilesMoveConflicts = true;
	services.registerInstance(INativeHostService, {
		revealFile: async path => { revealedStoragePaths.push(path); },
	} as INativeHostApi);
	services.registerInstance(IMainProcessService, {
		_serviceBrand: undefined,
		registerChannel: () => assert.fail('Unexpected Main channel registration'),
		getChannel: name => {
			if (name === desktopStorageChannelName) return {
				listen: () => Event.None,
				call: async <T>(command: string): Promise<T> => (command === 'chatFolderRoot' ? '/Documents/Ash' : '/Chats') as T,
			};
			assert.equal(name, projectMaterialFilesChannel);
			return {
				listen: () => Event.None,
				call: async <T>(command: string): Promise<T> => {
					assert.equal(command, 'relocate');
					if (projectFilesMoveConflicts) return { kind: 'conflict' } satisfies ProjectMaterialFilesRelocationResult as T;
					await allowProjectFilesMove.p;
					await configuration.updateValue(projectMaterialFilesLocation, { path: selectedProjectFilesFolder, authority: projectFilesDirectory().authority });
					return { kind: 'moved', path: selectedProjectFilesFolder, cleanupComplete: true } satisfies ProjectMaterialFilesRelocationResult as T;
				},
			};
		},
	});
	const archivedWorktrees = ['archived-checkout'].map(id => ({
		sessionId: id, threadId: id, revision: 1, path: `/worktrees/${id}`, title: id, sizeBytes: 0,
	}));
	let worktreeRevision = 1;
	let worktreePreferences: WorktreePreferences = { root: null, fetchBeforeCreate: false, autoCleanupEnabled: true, keepCount: 15, confirmDelete: true };
	let rejectRootChange = false;
	const storageOverview = observableValue<ProfileStorageOverview | undefined>('device storage', undefined);
	let measuredProjectFilesFolder: string | undefined;
	const measureStorage = async (): Promise<ProfileStorageOverview> => {
		storageReads++;
		measuredProjectFilesFolder = projectFilesDirectory().root.fsPath;
		const customFolder = measuredProjectFilesFolder === selectedProjectFilesFolder;
		const snapshot: ProfileStorageOverview = {
			profileRoot: '/profile', worktreeRoot: '/worktrees', desktop: { root: '/desktop', bytes: 3_000 + storageReads * 1_000 },
			worktreeBytes: 1_000, sessionBytes: 2_000, projectFilesBytes: customFolder ? 4_000 : 1_000,
			otherBytes: customFolder ? 3_000 : 2_000, complete: true, worktrees: archivedWorktrees,
		};
		storageOverview.set(snapshot);
		return snapshot;
	};
	services.registerInstance(IProfileStorageService, {
		_serviceBrand: undefined,
		overview: storageOverview,
		readOverview: async () => measuredProjectFilesFolder === projectFilesDirectory().root.fsPath
			? storageOverview.get() ?? measureStorage() : measureStorage(),
		refreshOverview: measureStorage,
		clearDesktopCache: async () => { cacheCleanups++; await measureStorage(); },
		readRetainedDirectories: async ids => ids.length ? [] : [{
			title: null, path: '/worktrees/legacy/dir', sizeBytes: 1024, reason: 'changes',
			changes: ['draft'], truncated: false, git: false, discardRevision: 'reviewed',
		}],
		openWorktreeDirectory: async path => { openedDirectories.push(path); },
		discardRetainedDirectory: async () => assert.fail('Unexpected discard'),
		readWorktrees: async () => ({
			revision: worktreeRevision, defaultRoot: '/worktrees',
			items: [{ title: 'active', path: '/worktrees/active', active: true, cleanup: undefined }, ...archivedWorktrees.map(worktree => ({
				title: worktree.title, path: worktree.path, active: false, cleanup: worktree,
			}))],
			preferences: worktreePreferences,
		}),
		configureWorktrees: async (preferences, revision) => {
			assert.equal(revision, worktreeRevision);
			if (rejectRootChange && preferences.root !== worktreePreferences.root) throw new Error('Managed worktrees still exist');
			worktreeRevision++;
			worktreePreferences = preferences;
		},
		cleanWorktree: async () => assert.fail('Settings does not clean up worktrees'),
	});
	services.registerInstance(ILocalizationService, { _serviceBrand: undefined, whenReady: Promise.resolve(), translate: (bundle, key, fallback) => localize({ bundle, key }, fallback) });
	const languagePacks = createEmptyTestLanguagePacks();
	services.registerInstance(ILanguagePackService, languagePacks);
	using locale = createTestLocaleService(configuration, languagePacks);
	services.registerInstance(ILocaleService, locale);
	const preferenceOpens: unknown[] = [];
	let pendingHandoff: DeferredPromise<void> | undefined;
	const workbenchPreferences: Pick<IPreferencesService, 'openUserSettings' | 'openGlobalKeybindingSettings'> = {
		openUserSettings: async options => {
			if (options?.groupId !== undefined || options?.openToSide) assert.equal(editorRevealing, false, 'document layout settles before the group opens');
			assert.equal(editor.isModalEditorVisible, false, 'a Workbench handoff releases the Agent Window modal first');
			preferenceOpens.push({ user: options });
			await pendingHandoff?.p;
		},
		openGlobalKeybindingSettings: async () => { assert.fail('Settings cannot open the global shortcut editor'); },
	};
	const deleted: string[] = [];
	using deleteCommand = commandRegistry.register('agentSession.delete', async (_accessor, id) => {
		deleted.push(String(id));
		archived.find(entry => entry.sessionId === id)!.status = 'deleted';
	});
	const memoryNavigation = new MemorySettingsNavigation();
	services.registerInstance(IMemorySettingsNavigation, memoryNavigation);
	using memoriesCommand = CommandsRegistry.register(OPEN_MEMORIES_COMMAND_ID, () => memoryNavigation.open(services.get(ICommandService)));
	const modelMemoryEnabled = { chat: true, code: false };
	const unusedMemoryOperation = async (): Promise<never> => { throw new Error('Unexpected memory operation'); };
	services.registerInstance(IMemoriesService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		readModelMemoryEnabled: async () => ({ ...modelMemoryEnabled }),
		scopes: async () => [],
		list: async () => ({ memories: [], cursor: undefined }),
		read: unusedMemoryOperation,
		add: unusedMemoryOperation,
		update: unusedMemoryOperation,
		delete: unusedMemoryOperation,
		setPolicy: unusedMemoryOperation,
		setModelMemoryEnabled: async (namespace, enabled) => { modelMemoryEnabled[namespace] = enabled; },
		readReference: unusedMemoryOperation,
	});
	using accountsChanged = new Emitter<AccountState>();
	using loginCompleted = new Emitter<AccountLoginCompletion>();
	const loginStarts: AccountLoginMethod[] = [];
	const logouts: { provider: string; accountId?: string; }[] = [];
	const cancelledLogins: string[] = [];
	const quotaReads: string[] = [];
	let beginLogin: () => Promise<AccountLoginChallenge> = async () => ({ type: 'deviceCode', loginId: 'pending-login', verificationUrl: 'https://example.invalid/auth', userCode: 'TEST' });
	let finishLogout: () => Promise<void> = async () => { };
	let finishCancellation: () => Promise<void> = async () => { };
	let accountState: AccountState = {
		revision: 1n, accounts: [
			{ provider: 'chatgpt-subscription', accountId: 'test', email: 'test@example.invalid', status: 'ready', credentialRevision: 1n },
			{ provider: 'kimi-subscription', accountId: 'kimi-test', displayName: 'Kimi test account', status: 'ready', credentialRevision: 1n },
		]
	};
	services.registerInstance(IAccountService, {
		_serviceBrand: undefined,
		readRateLimits: async (provider, accountId) => {
			quotaReads.push(provider);
			return {
				provider, accountId, plan: 'Plus', credits: null, xai: null,
				limits: [{
					id: 'codex', name: 'Codex', model: null, allowed: true, limitReached: false,
					primary: { usedPercent: provider === 'kimi-subscription' ? 60 : 37, windowSeconds: 18000, resetsAt: 1800000000 },
					secondary: { usedPercent: 20, windowSeconds: 604800, resetsAt: 1800200000 },
				}],
			};
		},
		onDidChangeAccounts: accountsChanged.event,
		onDidCompleteLogin: loginCompleted.event,
		read: async () => accountState,
		startLogin: async method => { loginStarts.push(method); return beginLogin(); },
		cancelLogin: async id => { cancelledLogins.push(id); await finishCancellation(); },
		logout: async (provider, accountId) => {
			logouts.push({ provider, accountId });
			await finishLogout();
			accountState = { revision: accountState.revision + 1n, accounts: accountState.accounts.filter(account => account.provider !== provider || account.accountId !== accountId) };
			accountsChanged.fire(accountState);
		},
	});
	services.registerInstance(IGitHubService, { listAccounts: async () => [] } as unknown as IGitHubService);
	services.registerInstance(IAccountPolicyService, { _serviceBrand: undefined, state: { phase: 'idle' }, onDidChangeState: Event.None, refresh: async () => { } });
	services.registerSingleton(IManagedSettingsUpdateService, () => services.createInstance(ManagedSettingsUpdateService));
	services.registerInstance(IGitHubConnectionService, { _serviceBrand: undefined, isConnecting: false, connect: async () => { }, cancel: async () => { } });
	using githubReview = services.createInstance(GitHubReviewModel);
	services.registerInstance(IGitHubReviewModel, githubReview);
	services.registerInstance(IOpenerService, { open: async () => true } as unknown as IOpenerService);
	services.registerInstance(IAgentCapabilitiesService, { _serviceBrand: undefined, isAvailable: true, onDidChange: Event.None, read: async () => ({ localProcessSandboxConfigured: false, sandboxBackends: [], directoryGrantsReadable: false, sandboxDiagnostics: [] }) });
	services.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService({
		isAvailable: true,
		read: async () => ({
			sourceGroups: [],
			tools: [{ name: 'read_file', category: 'read', description: 'Read authorized files', source: 'local', sourceDetails: ['Ash'], exposure: 'direct', authority: 'directoryRead' }],
		}),
	}));
	services.registerInstance(IWorkspaceTrustApi, { onDidChangeTrust: Event.None } as import('../../../platform/workspace/common/workspaceTrust.js').IWorkspaceTrustApi);
	const baseHost = createDisconnectedRendererApi();
	services.registerInstance(IAppServerApi, baseHost.appServer);
	const settingsHost = {
		...baseHost, executionSettings: services.get(IAgentExecutionSettingsService), workspaceTrust: services.get(IWorkspaceTrustApi), agentCapabilities: services.get(IAgentCapabilitiesService), appServer: {
			...baseHost.appServer, getConnectionState: async () => 'ready' as const,
			agentTools: {
				list: async () => ['node', 'python'].map(runtime => ({ runtime, state: 'missing', installedVersion: null, version: '1.0', installedBytes: 0, downloadBytes: 1048576, sources: [] })),
				update: async () => assert.fail('Opening Settings must not install tools'),
			},
		}
	};
	const settingsScope: ISessionProviderScope = { providerId: 'primary', services: { host: settingsHost, tools: services.get(ILanguageModelToolsService) } as unknown as ISessionProviderServices, thread: settingsHost.thread, identity: value => value, backendIdentity: value => value, assertCurrent: () => { } };
	using scopeChanged = new Emitter<void>();
	let activeScope = settingsScope;
	services.registerInstance(ISessionProviderScopeService, { getScope: () => activeScope, onDidChange: scopeChanged.event, onDidChangeScopes: Event.None } as unknown as ISessionProviderScopeService);
	let editorReveals = 0;
	let editorRevealing = false;
	const { EditorPart, IEditorPart } = await import('../../../workbench/browser/parts/editor/editorPart.js');
	const { createTestEditorServices } = await import('../../../workbench/test/common/testEditorServices.js');
	using editorServices = createTestEditorServices(configuration, services);
	using editor = editorServices.createInstance(EditorPart, window.document.body, {});
	services.registerInstance(IEditorPart, editor);
	using preferences = services.createInstance(SessionsPreferences, workbenchPreferences, async () => {
		editorRevealing = true;
		await Promise.resolve();
		editorRevealing = false;
		editorReveals++;
	}, () => assert.fail('Unexpected width adjustment'));
	services.registerInstance(ISessionsPreferences, preferences);
	services.registerInstance(IPreferencesService, preferences);
	const settingsToolbar = () => window.document.querySelector<HTMLElement>('.ash-modal-editor-header .ash-sessions-settings-toolbar')!;
	const settingsPage = () => window.document.querySelector<HTMLElement>('.ash-sessions-settings');
	const traceRequests: unknown[] = [];
	using traceCommand = commandRegistry.register('workbench.action.chat.openAgentDebugPanelForSession', (_accessor, target) => {
		assert.equal(settingsPage(), null, 'Settings closes before navigating to the trace');
		traceRequests.push(target);
	});
	const closeSettings = async () => {
		assert.equal(await preferences.close(), true);
		assert.equal(editor.isModalEditorVisible, false);
	};
	{
		const { registerSettingsSection } = await import('../../../workbench/contrib/preferences/browser/settingsTreeModels.js');
		let created = 0;
		let disposed = 0;
		let reads = 0;
		using changed = new Emitter<void>();
		using section = registerSettingsSection({
			id: 'test.design', categoryId: 'design', host: 'sessions',
			accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
			accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
			createModel: () => {
				created++;
				const element = window.document.createElement('input');
				return {
					...toDisposable(() => { disposed++; }),
					onDidChange: changed.event,
					getItems: () => {
						reads++;
						return [{ kind: 'control', id: 'test.draft', title: 'Test draft', description: '', element }];
					},
				};
			},
		});
		await preferences.openSettings({ section: 'general' });
		assert.equal(window.document.activeElement?.textContent, 'Desktop app');
		assert.equal(dailyUsageReads, 0, 'opening a section must skip Profile');
		assert.equal(created, 0, 'navigation lists unvisited sections without creating them');
		await preferences.openSettings({ query: '@id:test.draft' });
		assert.equal(window.document.activeElement, settingsPage()!.querySelector('.ash-sessions-settings-search input'));
		const draft = settingsPage()!.querySelector<HTMLInputElement>('[data-settings-tree-item-id="test.draft"]')!;
		draft.value = 'Unsent';
		const beforePreview = reads;
		editor.activePane!.setVisible(false);
		changed.fire();
		changed.fire();
		assert.equal(reads, beforePreview, 'a covered page retains its controls until the catalog resumes');
		editor.activePane!.setVisible(true);
		assert.equal(reads, beforePreview + 1);
		await preferences.openSettings({ section: 'general' });
		await preferences.openSettings({ section: 'design' });
		assert.equal(settingsPage()!.querySelector('[data-settings-tree-item-id="test.draft"]'), draft);
		assert.equal(draft.value, 'Unsent');
		draft.focus();
		await preferences.openSettings({ focusSearch: false });
		assert.equal(window.document.activeElement, draft);
		assert.equal(created, 1);
		assert.equal(disposed, 0);
		await closeSettings();
		assert.equal(disposed, 1);
	}
	{
		const roots: string[] = [];
		const observer = new window.MutationObserver(records => {
			for (const record of records) {
				if (!(record.target instanceof window.HTMLElement) || !record.target.classList.contains('ash-sessions-settings-content-tree')) continue;
				for (const node of record.addedNodes) if (node instanceof window.HTMLElement) roots.push(node.dataset.settingsTreeGroupId!);
			}
		});
		observer.observe(window.document.body, { childList: true, subtree: true });
		using listener = toDisposable(() => observer.disconnect());
		await preferences.openSettings({ revealSetting: { key: 'workbench.locale' } });
		assert.equal(settingsPage()!.querySelector<HTMLInputElement>('input[type="search"]')?.value, '@id:workbench.locale');
		assert.deepEqual(roots, ['sessions.category.general'], 'the initial query must not mount an unfiltered tree');
		await closeSettings();
	}
	await Promise.all([preferences.openSettings(), preferences.openSettings({ section: 'general' })]);
	assert.equal(editor.activePane?.id, 'sessions.editor.settings');
	assert.equal(editor.isModalEditorVisible, true);
	assert.equal(editor.activeGroup.inputs.length, 0);
	assert.equal(window.document.querySelectorAll('dialog[open] .ash-sessions-settings').length, 1);
	assert.deepEqual(unexpectedErrors, [], 'opening Preferences must render the settings page');
	await preferences.openSettings({ query: 'subscription' });
	assert.equal(window.document.querySelector('.ash-sessions-customize'), null);
	await preferences.openSettings({ section: 'general' });
	const languageControl = window.document.querySelector<HTMLElement>('[data-configuration-key="workbench.locale"] [role="combobox"]');
	assert.ok(languageControl);
	assert.equal(languageControl.getAttribute('aria-label'), 'Interface language');
	languageControl.click();
	const languageList = window.document.getElementById(languageControl.getAttribute('aria-controls')!);
	const chineseOption = [...languageList!.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === '简体中文');
	assert.ok(chineseOption);
	const languageChanged = new Promise<string>(resolve => Event.once(onDidChangeLanguage)(resolve));
	chineseOption.click();
	assert.equal(await languageChanged, 'zh-CN');
	assert.equal(configuration.getValue(LocalizationConfiguration.locale), 'zh-CN');
	assert.equal(languageControl.textContent, '简体中文');
	assert.equal(languageControl.getAttribute('aria-label'), '界面语言');
	assert.equal(window.document.querySelector('[data-settings-category-id="general"]')?.textContent, '桌面应用');
	assert.equal(settingsPage()!.getAttribute('aria-label'), '设置');
	assert.equal(settingsPage()!.querySelector('.ash-sessions-settings-page-title')?.textContent, '桌面应用');
	assert.equal(settingsPage()!.querySelector('[data-settings-item-id="keyboard-shortcuts"]')?.textContent, '快捷键管理');
	assert.equal(window.document.querySelector('.ash-modal-editor-title')?.textContent, '设置');
	assert.equal(window.document.querySelector('.ash-sessions-settings-search input')?.getAttribute('placeholder'), '搜索');
	await locale.clearLocalePreference();
	assert.equal(languageControl.getAttribute('aria-label'), 'Interface language');
	assert.equal(window.document.querySelector('[data-settings-category-id="general"]')?.textContent, 'Desktop app');
	assert.equal(window.document.querySelector('[data-settings-tree-group-id="dictation.models"]'), null, 'Desktop app keeps voice settings on their own page');
	for (const key of ['accessibility.verbosity.sessionsActivityBar', 'accessibility.verbosity.sessionsSettings', 'accessibility.verbosity.executionSettings', 'accessibility.verbosity.resourceEditor']) {
		assert.equal(window.document.querySelector(`[data-configuration-key="${key}"]`), null, 'Desktop app omits per-surface accessibility hint switches');
		assert.equal(configuration.getValue(key), true, 'accessibility hints stay enabled by default');
	}
	assert.equal(window.document.querySelector('[data-settings-item-id="workbench.settings.editor"]'), null, 'the default editor preference belongs to IDE settings');
	assert.equal(window.document.querySelector('[data-settings-item-id="chat.disableAIFeatures"]'), null, 'AI disablement belongs to IDE settings');
	await preferences.openSettings({ query: '@id:chat.disableAIFeatures' });
	assert.equal(window.document.querySelector('[data-settings-item-id="chat.disableAIFeatures"]'), null, 'Sessions search excludes the IDE-only AI preference');
	await preferences.openSettings({ query: '' });
	await configuration.updateValue('accessibility.verbosity.designCanvas', false);
	const categoryButton = (id: string): HTMLButtonElement => window.document.querySelector<HTMLButtonElement>(`[data-settings-category-id="${id}"]`)!;
	const profileGroup = categoryButton('profile').parentElement!;
	assert.equal(profileGroup.parentElement?.firstElementChild, profileGroup);
	assert.deepEqual([...profileGroup.children], [categoryButton('profile')]);
	assert.equal(profileGroup.nextElementSibling, categoryButton('appearance').closest('[role="group"]'));
	assert.equal(profileGroup.parentElement?.lastElementChild, categoryButton('general').parentElement);
	await preferences.openSettings({ query: '@id:profile.usage' });
	assert.ok(settingsPage()?.querySelector('.ash-profile-usage'));
	categoryButton('profile').click();
	assert.equal(categoryButton('profile').getAttribute('aria-current'), 'page');
	assert.ok(settingsPage()?.querySelector('.ash-profile-usage'));
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(usageDetailsReads, 0);
	const details = settingsPage()!.querySelector<HTMLDetailsElement>('.ash-profile-usage details')!;
	details.open = true;
	details.dispatchEvent(new window.Event('toggle'));
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(details.textContent!, /#23456789Deleted/);
	assert.match(details.textContent!, /At least USD 0\.0000000001/);
	const clearButton = [...details.querySelectorAll('button')].find(button => button.textContent === 'Clear all usage records')!;
	clearButton.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(clearRequests, 0);
	confirmClearUsage = true;
	clearButton.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(clearRequests, 1);
	assert.match(details.textContent!, /No model calls recorded/);
	categoryButton('general').click();
	assert.equal(categoryButton('worktree'), null, 'unsupported worktree management is not offered as an empty page');
	assert.ok(categoryButton('archived-chats'));
	assert.equal(categoryButton('models').textContent, 'Models');
	assert.equal(categoryButton('models').closest('[role="group"]')?.getAttribute('aria-label'), 'Assistant');
	assert.equal(categoryButton('models').nextElementSibling, categoryButton('api-keys'));
	assert.equal(categoryButton('api-keys').nextElementSibling, categoryButton('chat-usage'));
	assert.equal(categoryButton('chat-usage').nextElementSibling, categoryButton('agents'));
	await commands.executeCommand('sessions.manage.api-keys');
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(categoryButton('api-keys').getAttribute('aria-current'), 'page');
	const addProvider = () => settingsPage()!.querySelector<HTMLButtonElement>('[data-settings-tree-group-id="api-keys.providers.group"] button[aria-haspopup="menu"]')!;
	const providerIcons = new Map([['OpenAI API', 'openai'], ['Anthropic API', 'claude'], ['Kimi', 'kimi'], ['BigModel', 'zhipu'], ['Z.AI', 'zai'], ['Custom', 'gear'], ['智谱 BigModel', 'zhipu'], ['自定义', 'gear']]);
	const chooseProvider = async (labels: string[], label: string) => {
		addProvider().focus();
		addProvider().click();
		const items = [...window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
		assert.deepEqual(items.map(item => item.textContent), labels);
		assert.deepEqual(items.map(item => item.querySelector('.ash-menu-action-icon [data-ash-icon-id]')?.getAttribute('data-ash-icon-id')), labels.map(name => providerIcons.get(name)));
		items.find(item => item.textContent === label)!.click();
		await new Promise<void>(resolve => setImmediate(resolve));
	};
	assert.equal(settingsToolbar().querySelector('[aria-label="New provider"]'), null);
	assert.equal(addProvider().textContent, 'New provider');
	assert.equal(settingsPage()!.querySelector('input[type="password"]'), null);
	const availableProviders = ['OpenAI API', 'Anthropic API', 'Kimi', 'BigModel', 'Z.AI', 'Custom'];
	await chooseProvider(availableProviders, 'OpenAI API');
	const keyInputs = settingsPage()!.querySelectorAll<HTMLInputElement>('input[type="password"]');
	assert.deepEqual(Array.from(keyInputs, input => input.getAttribute('aria-label')), ['API key for OpenAI API']);
	assert.equal(window.document.activeElement, keyInputs[0]);
	assert.doesNotMatch(settingsPage()!.textContent ?? '', /ChatGPT Subscription|Sign in/u);
	keyInputs[0].focus();
	keyInputs[0].value = 'sample-key';
	keyInputs[0].dispatchEvent(new window.Event('input', { bubbles: true }));
	connectionReadError = new Error('Configuration unavailable');
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(keyInputs[0].disabled, true);
	keyInputs[0].blur();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(savedKeys, []);
	connectionReadError = undefined;
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(keyInputs[0].isConnected);
	assert.equal(keyInputs[0].disabled, false);
	assert.equal(keyInputs[0].value, 'sample-key');
	keyInputs[0].focus();
	keyInputs[0].blur();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(savedKeys, ['sample-key']);
	assert.equal(keyInputs[0].value, '••••••••');
	for (const id of ['chat-tools', 'computer-use', 'design', 'browser']) {
		assert.equal(categoryButton(id).closest('[role="group"]')?.getAttribute('aria-label'), 'Tools');
	}
	assert.equal(categoryButton('projects'), null);
	assert.equal(categoryButton('keyboard-shortcuts'), null);
	assert.equal(categoryButton('storage'), null);
	assert.equal(categoryButton('desktop-app'), null);
	assert.equal(categoryButton('tab'), null);
	await preferences.openSettings({ section: 'browser' });
	assert.ok(window.document.querySelector('[data-settings-item-id="workbench.browser.openLinks"]'));
	assert.ok(window.document.querySelector('[data-settings-item-id="workbench.browser.askBeforeDownload"]'));
	for (const id of ['appearance', 'design', 'dictation', 'general']) {
		await preferences.openSettings({ section: id });
		assert.equal(categoryButton(id).getAttribute('aria-current'), 'page', `reopening navigates to ${id}`);
		assert.equal(categoryButton(id).getAttribute('aria-controls'), 'ash-sessions-settings-content');
	}
	const groupKeys = (id: string) => Array.from(window.document.querySelectorAll(`[data-settings-tree-group-id="sessions.category.${id}"] [data-settings-item-id]`), row => row.getAttribute('data-settings-item-id'));
	assert.deepEqual(groupKeys('general.group.chat'), ['chat.requestQueuing.defaultAction', 'chat.tips.enabled', 'chat.showVersionPicker', 'sessions.chatTimeline.display']);
	assert.equal(window.document.querySelector('[data-settings-tree-group-id="sessions.category.general.group.editor"]'), null);
	{
		const followUpRow = window.document.querySelector<HTMLElement>('[data-settings-item-id="chat.requestQueuing.defaultAction"]')!;
		assert.ok(followUpRow.classList.contains('ash-configuration-segmented-setting'));
		const followUpButtons = [...followUpRow.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')];
		assert.deepEqual(followUpButtons.map(button => button.textContent), ['Queue', 'Steer']);
		assert.deepEqual(followUpButtons.map(button => button.getAttribute('aria-pressed')), ['false', 'true']);
		followUpButtons[0]!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(configuration.getValue('chat.requestQueuing.defaultAction'), 'queue');
		assert.deepEqual(followUpButtons.map(button => button.getAttribute('aria-pressed')), ['true', 'false']);
		await configuration.updateValue('chat.requestQueuing.defaultAction', undefined);
		assert.deepEqual(followUpButtons.map(button => button.getAttribute('aria-pressed')), ['false', 'true']);
	}
	const manageShortcuts = () => settingsPage()!.querySelector<HTMLButtonElement>('[aria-label="Manage keyboard shortcuts"]');
	assert.equal(manageShortcuts()?.textContent, 'Manage');
	assert.equal(manageShortcuts()?.closest('[data-settings-item-id]')?.nextElementSibling?.getAttribute('data-settings-item-id'), 'storage');
	await commands.executeCommand('sessions.manage.keyboard-shortcuts');
	assert.equal(categoryButton('general').getAttribute('aria-current'), 'page');
	assert.equal(settingsToolbar().querySelector('h1')?.textContent, 'Keyboard shortcuts');
	assert.equal(manageShortcuts(), null);
	settingsToolbar().querySelector<HTMLButtonElement>('[aria-label="Back to Desktop app"]')!.click();
	assert.equal(settingsToolbar().childElementCount, 0);
	assert.equal(window.document.activeElement, manageShortcuts());
	assert.equal(settingsPage()!.querySelector('h1')?.textContent, 'Desktop app');
	await preferences.openSettings({ section: 'appearance' });
	assert.deepEqual(groupKeys('appearance.group.layout'), []);
	assert.deepEqual(groupKeys('appearance.group.colors'), ['workbench.colorTheme', 'sessions.backgroundColor', 'workbench.colorCustomizations']);
	assert.deepEqual(groupKeys('appearance.group.chat'), ['chat.maxContentWidth', 'sessions.chat.inputLayout']);
	assert.deepEqual(groupKeys('appearance.group.editor'), []);
	assert.deepEqual(groupKeys('appearance.group.accessibility'), ['sessions.reduceMotion']);
	{
		const themeRow = window.document.querySelector<HTMLElement>('[data-settings-item-id="workbench.colorTheme"]')!;
		assert.ok(themeRow.classList.contains('ash-configuration-segmented-setting'));
		const themeControl = themeRow.querySelector<HTMLElement>('[role="toolbar"]')!;
		assert.ok(themeControl.classList.contains('ash-segmented-control-icon'));
		const themeButtons = [...themeControl.querySelectorAll<HTMLButtonElement>('button')];
		assert.deepEqual(themeButtons.map(button => button.getAttribute('aria-label')), ['System', 'Light', 'Dark']);
		assert.deepEqual(themeButtons.map(button => button.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id')), ['desktop', 'sun', 'moon']);
		assert.deepEqual(themeButtons.map(button => button.getAttribute('aria-pressed')), ['true', 'false', 'false']);
		themeButtons[1]!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(configuration.getValue('workbench.colorTheme'), 'ash-light');
		assert.deepEqual(themeButtons.map(button => button.getAttribute('aria-pressed')), ['false', 'true', 'false']);
		themeButtons[2]!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(configuration.getValue('workbench.colorTheme'), 'ash-dark');
		assert.deepEqual(themeButtons.map(button => button.getAttribute('aria-pressed')), ['false', 'false', 'true']);
		await configuration.updateValue('workbench.colorTheme', 'ash-high-contrast-dark');
		assert.deepEqual(themeButtons.map(button => button.getAttribute('aria-pressed')), ['false', 'false', 'false']);
		assert.ok(themeControl.classList.contains('ash-segmented-control-unselected'));
		themeButtons[0]!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(configuration.getValue('workbench.colorTheme'), 'system');
		assert.deepEqual(themeButtons.map(button => button.getAttribute('aria-pressed')), ['true', 'false', 'false']);
		await configuration.updateValue('workbench.colorTheme', undefined);
		assert.deepEqual(themeButtons.map(button => button.getAttribute('aria-pressed')), ['true', 'false', 'false']);
	}
	{
		const widthRow = window.document.querySelector<HTMLElement>('[data-settings-item-id="chat.maxContentWidth"]')!;
		const manage = widthRow.querySelector('button')!;
		assert.equal(manage.textContent, 'Manage');
		assert.equal(manage.getAttribute('aria-label'), 'Manage chat content width');
		assert.equal(widthRow.querySelector('[role="toolbar"]'), null);
	}
	for (const [key, initialLabel, optionLabel, savedValue] of [
		['sessions.interfaceFontFamily', 'Ash Sans', 'System font', 'system'],
		['sessions.pageTitleFontFamily', 'Ash Serif', 'Follow interface font', 'interface'],
		['chat.fontFamily', 'Follow interface font', 'Ash Sans SC', 'Ash Sans SC'],
		['chat.editor.fontFamily', 'Use editor font', 'Ash Mono SC', 'Ash Mono SC'],
		['sessions.backgroundColor', 'Warm', 'Cool', 'cool'],
		['sessions.reduceMotion', 'System', 'Reduced', 'on'],
		['sessions.chat.inputLayout', 'Automatic', 'Single line', 'compact'],
	]) {
		const picker = window.document.querySelector<HTMLElement>(`[data-settings-item-id="${key}"] [role="combobox"]`)!;
		assert.equal(picker.textContent, initialLabel);
		picker.click();
		const options = window.document.getElementById(picker.getAttribute('aria-controls')!)!;
		const choice = [...options.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === optionLabel);
		assert.ok(choice, optionLabel);
		choice.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(configuration.getValue(key), savedValue);
		assert.equal(picker.textContent, optionLabel);
		await configuration.updateValue(key, undefined);
		assert.equal(picker.textContent, initialLabel);
	}
	await preferences.openSettings({ section: 'dictation' });
	assert.equal(categoryButton('dictation').getAttribute('aria-current'), 'page');
	assert.equal(categoryButton('dictation').textContent, 'Voice');
	assert.ok(window.document.querySelector('[data-settings-tree-group-id="dictation.models"]'));
	assert.equal(window.document.querySelectorAll('[data-settings-item-id="dictation.backend"]').length, 1);
	const cleanup = window.document.querySelector<HTMLInputElement>('[data-configuration-key="dictation.experimental.llmCleanup"][role="switch"]')!;
	assert.equal(cleanup.checked, false);
	await configuration.updateValue('dictation.experimental.llmCleanup', true);
	assert.ok(window.document.querySelector('[data-settings-item-id="dictation.experimental.llmCleanupModel"]'));
	await configuration.updateValue('dictation.experimental.llmCleanup', false);
	await preferences.openSettings({ section: 'unavailable' });
	assert.equal(categoryButton('general').getAttribute('aria-current'), 'page');
	const unifiedPage = settingsPage();
	await commands.executeCommand('sessions.manage.symphony');
	assert.equal(settingsPage(), unifiedPage);
	assert.equal(categoryButton('symphony').getAttribute('aria-current'), 'page');
	assert.equal(categoryButton('symphony').closest('[role="group"]')?.getAttribute('aria-label'), 'Assistant');
	const issueToggle = (name: string) => unifiedPage?.querySelector<HTMLInputElement>(`[data-settings-tree-item-id="sessions.symphony.${name}"] [role="switch"]`);
	assert.ok(issueToggle('autoSync')?.disabled);
	assert.ok(issueToggle('independentReview')?.disabled);
	for (const name of ['intervalMinutes', 'teamId']) {
		const indicator = unifiedPage?.querySelector(`[data-settings-tree-item-id="sessions.symphony.${name}"] [role="combobox"] .ash-dropdown-indicator .ash-icon`);
		assert.equal(indicator?.getAttribute('data-ash-icon-id'), 'chevron-down-compact', name);
	}
	assert.match(unifiedPage?.textContent ?? '', /This host does not support the built-in Symphony scheduler/u);
	await preferences.openSettings({ query: '@id:sessions.symphony.independentReview' });
	assert.ok(issueToggle('independentReview'));
	assert.ok(!issueToggle('autoSync'));
	await preferences.openSettings({ section: 'agents' });
	await commands.executeCommand('sessions.manage.symphony');
	assert.ok(issueToggle('autoSync'));
	await commands.executeCommand('sessions.manage.code');
	assert.equal(categoryButton('code').getAttribute('aria-current'), 'page');
	assert.equal(categoryButton('code').closest('[role="group"]')?.getAttribute('aria-label'), 'Tools');
	assert.equal(categoryButton('code-intelligence'), null);
	assert.deepEqual(groupKeys('code.group.layout'), ['sessions.showSessionActivityBar', 'sessions.sessionActivityBar.fixedColumn', 'sessions.layoutScope']);
	const layoutScope = () => settingsPage()!.querySelector<HTMLElement>('[data-settings-item-id="sessions.layoutScope"] [role="combobox"]')!;
	assert.equal(layoutScope().textContent, 'Tabs and panel per thread');
	await preferences.openSettings({ query: '@id:sessions.layoutScope' });
	assert.equal(settingsPage()!.querySelectorAll('[data-settings-item-id="sessions.layoutScope"]').length, 1);
	layoutScope().click();
	const scopeChoices = window.document.getElementById(layoutScope().getAttribute('aria-controls')!)!;
	const shared = [...scopeChoices.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === 'Tabs per thread, shared panel');
	assert.ok(shared);
	shared.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(configuration.getValue('sessions.layoutScope'), 'chat-shared');
	await preferences.openSettings({ section: 'agents' });
	await commands.executeCommand('sessions.manage.code');
	assert.equal(layoutScope().textContent, 'Tabs per thread, shared panel');
	await configuration.updateValue('sessions.layoutScope', undefined);
	await commands.executeCommand('sessions.manage.hooks');
	assert.equal(settingsPage(), unifiedPage, 'the Hooks command navigates inside the open Settings page');
	assert.equal(categoryButton('hooks').getAttribute('aria-current'), 'page');
	assert.equal(categoryButton('hooks').closest('[role="group"]')?.getAttribute('aria-label'), 'Coding');
	assert.equal(categoryButton('hooks').querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'hook');
	assert.equal(window.document.querySelectorAll('.ash-sessions-settings [data-settings-tree-group-id^="sessions.hooks."]:not([data-settings-tree-group-id="sessions.hooks.group"])').length, 33);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(window.document.querySelector('[data-settings-tree-group-id="sessions.hooks.pretooluse.group"]')?.textContent ?? '', /user:hook:fixture/u);
	const scopeTabs = settingsToolbar().querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="Configuration scope"] [role="tab"]');
	const refreshHooks = settingsToolbar().querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!;
	assert.deepEqual([...scopeTabs].map(tab => tab.textContent), ['Global', 'First Code project', 'Second Code project']);
	assert.equal(unifiedPage?.querySelector('[role="tablist"][aria-label="Configuration scope"], button[aria-label="Refresh"]'), null);
	scopeTabs[0].focus();
	scopeTabs[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
	assert.equal(window.document.activeElement, scopeTabs[1]);
	scopeTabs[1].click();
	assert.equal(scopeTabs[1].getAttribute('aria-selected'), 'true');
	assert.equal(window.document.getElementById(scopeTabs[1].getAttribute('aria-controls')!)?.getAttribute('aria-labelledby'), scopeTabs[1].id);
	const readsBeforeRefresh = hookReads;
	refreshHooks.focus();
	refreshHooks.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(hookReads > readsBeforeRefresh);
	assert.equal(window.document.activeElement, refreshHooks);
	assert.equal(scopeTabs[1].getAttribute('aria-selected'), 'true');
	await preferences.openSettings({ query: '@id:sessions.hooks.pretooluse' });
	assert.equal(settingsToolbar().childElementCount, 0);
	assert.equal(unifiedPage?.querySelector('[data-settings-tree-group-id="sessions.hooks.pretooluse.group"]') !== null, true);
	await preferences.openSettings({ section: 'general' });
	const sessionsWindow = IsSessionsWindowContext.bindTo(contextKeys);
	sessionsWindow.set(true);
	await commands.executeCommand('aiCustomization.openManagementEditor');
	sessionsWindow.reset();
	assert.equal(settingsPage(), unifiedPage);
	assert.equal(categoryButton('hooks').getAttribute('aria-current'), 'page');
	assert.equal(settingsToolbar().querySelector('[aria-selected="true"]'), scopeTabs[1]);
	await preferences.openSettings({ section: 'git' });
	assert.equal(settingsToolbar().childElementCount, 0);
	assert.equal(categoryButton('git').closest('[role="group"]')?.getAttribute('aria-label'), 'Coding');
	const instructionField = (label: string) => {
		const field = window.document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
		assert.ok(field);
		return field;
	};
	const editInstructions = (field: HTMLTextAreaElement, value: string) => {
		field.value = value;
		field.dispatchEvent(new window.Event('change', { bubbles: true }));
	};
	assert.equal(settingsPage(), unifiedPage);
	const savedCommit = 'Start with a verb.\nExplain the reason.';
	const savedPullRequest = 'Include the test results.\nKeep the title short.';
	await new Promise<void>(resolve => setImmediate(resolve));
	editInstructions(instructionField('Commit instructions'), savedCommit);
	editInstructions(instructionField('Pull request instructions'), savedPullRequest);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(modelDefaults.commitMessageInstructions, savedCommit);
	assert.equal(configuration.getValue('sessions.git.pullRequestInstructions'), savedPullRequest);

	const commitDraft = 'Explain the verification.';
	const pullRequestDraft = '字'.repeat(6 * 1024);
	rejectCommitInstructions = true;
	editInstructions(instructionField('Commit instructions'), commitDraft);
	editInstructions(instructionField('Pull request instructions'), pullRequestDraft);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(modelDefaults.commitMessageInstructions, savedCommit);
	assert.equal(configuration.getValue('sessions.git.pullRequestInstructions'), savedPullRequest);
	await preferences.close();
	assert.equal(settingsPage(), null);
	await preferences.openSettings({ section: 'git' });
	const commitInstructions = instructionField('Commit instructions');
	const pullRequestInstructions = instructionField('Pull request instructions');
	const validationMessage = (field: HTMLTextAreaElement) => {
		assert.equal(field.getAttribute('aria-invalid'), 'true');
		const [descriptionId, errorId] = field.getAttribute('aria-describedby')!.split(' ');
		assert.ok(window.document.getElementById(descriptionId)?.textContent);
		const error = window.document.getElementById(errorId);
		assert.equal(error?.getAttribute('role'), 'alert');
		return error?.textContent;
	};
	assert.equal(commitInstructions.value, commitDraft);
	assert.equal(validationMessage(commitInstructions), 'Could not save instructions. Config is locked.');
	assert.equal(pullRequestInstructions.value, pullRequestDraft);
	assert.equal(validationMessage(pullRequestInstructions), 'Enter up to 16 KB of text without null characters.');
	rejectCommitInstructions = false;
	commitInstructions.focus();
	commitInstructions.blur();
	const repairedPullRequest = 'Include the test results and link related issues.';
	editInstructions(pullRequestInstructions, repairedPullRequest);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(modelDefaults.commitMessageInstructions, commitDraft);
	assert.equal(configuration.getValue('sessions.git.pullRequestInstructions'), repairedPullRequest);
	assert.equal(commitInstructions.hasAttribute('aria-invalid'), false);
	assert.equal(pullRequestInstructions.hasAttribute('aria-invalid'), false);
	assert.deepEqual(modelWrites, [{ commitMessageInstructions: savedCommit }, { commitMessageInstructions: commitDraft }]);
	await preferences.openSettings({ section: 'general' });
	const settingsSearch = window.document.querySelector<HTMLInputElement>('.ash-sessions-settings-search input')!;
	settingsSearch.value = 'compact';
	settingsSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
	settingsSearch.focus();
	settingsSearch.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(settingsSearch.value, '');
	assert.equal(window.document.activeElement, settingsSearch);
	assert.ok(settingsPage(), 'clearing a search keeps the page open');
	await preferences.openSettings({ section: 'general' });
	const openCopyMenu = (category = 'Design', copyLabel = 'Copy Setting as JSON') => {
		const settings = settingsPage()!;
		[...settings.querySelectorAll<HTMLButtonElement>('.ash-sessions-settings-navigation-item')].find(button => button.textContent === category)!.click();
		const control = settings.querySelector<HTMLInputElement>('[data-configuration-key="accessibility.verbosity.designCanvas"][role="switch"]')!;
		control.focus();
		control.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
		const menu = settings.querySelector<HTMLElement>('[role="menu"]')!;
		assert.ok(menu);
		menu.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		menu.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		assert.equal(window.document.activeElement?.textContent, copyLabel, 'Copy Setting as JSON remains keyboard reachable before Edit in settings.json');
		const copy = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === copyLabel)!;
		assert.ok(copy);
		assert.equal(window.document.activeElement, copy);
		assert.equal(settings.querySelectorAll('.ash-context-view').length, 1);
		return { copy, menu, control };
	};
	const firstMenu = openCopyMenu();
	firstMenu.copy.click();
	await Promise.resolve();
	assert.deepEqual(copied, ['"accessibility.verbosity.designCanvas": false']);
	assert.equal(firstMenu.menu.isConnected, false);
	assert.equal(window.document.activeElement, firstMenu.control);
	const cancelledMenu = openCopyMenu();
	cancelledMenu.menu.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(cancelledMenu.menu.isConnected, false);
	assert.equal(window.document.activeElement, cancelledMenu.control);
	assert.equal(categoryButton('chat-tools').textContent, 'Tool catalog');
	categoryButton('chat-tools').click();
	await new Promise<void>(resolve => setImmediate(resolve));
	const tool = (name: string) => settingsPage()!.querySelector(`[data-settings-tree-item-id="chat.tools.catalog.${name}"]`);
	assert.ok(tool('read_file')?.matches('.ash-configuration-setting.ash-configuration-toggle-setting'));
	assert.ok(tool('read_file')?.querySelector('.ash-configuration-setting-copy summary'));
	assert.ok(tool('read_file')?.closest('.ash-tools-group')?.querySelector('.ash-configuration-setting.ash-tools-heading > .ash-switch'));
	assert.ok(settingsPage()!.querySelector('[data-configuration-key="chat.tools.autoExpandFailures"]'));
	const pendingTools = new DeferredPromise<void>();
	using remoteTools = createTestLanguageModelToolsService({
		isAvailable: true, read: async () => {
			await pendingTools.p;
			return { sourceGroups: [], tools: [{ name: 'remote_search', description: 'Remote search', source: 'extension', sourceDetails: ['Remote'], exposure: 'deferred', authority: 'providerDefined' }] };
		}
	});
	const remoteScope = { ...settingsScope, providerId: 'remote', services: { ...settingsScope.services, tools: remoteTools } as unknown as ISessionProviderServices };
	activeScope = remoteScope;
	scopeChanged.fire();
	assert.equal(tool('read_file'), null);
	activeScope = settingsScope;
	scopeChanged.fire();
	await pendingTools.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(tool('remote_search'), null);
	assert.ok(tool('read_file'));
	activeScope = remoteScope;
	scopeChanged.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	await preferences.openSettings({ query: '@id:chat.tools.catalog.remote_search' });
	assert.match(tool('remote_search')?.textContent ?? '', /On demand/u);
	assert.equal(tool('read_file'), null);
	activeScope = settingsScope;
	scopeChanged.fire();
	await preferences.openSettings({ section: 'chat-usage' });
	assert.equal(categoryButton('chat-usage').getAttribute('aria-current'), 'page');
	assert.equal(categoryButton('chat-usage').textContent, 'Subscriptions');
	assert.equal(window.document.querySelector('[data-settings-category-id="account"]'), null);
	await new Promise<void>(resolve => setImmediate(resolve));
	const usage = (provider: string) => window.document.querySelector<HTMLDetailsElement>(`[data-settings-tree-item-id="models.subscriptions.${provider}"] details`)!;
	const subscription = window.document.querySelector('[data-settings-tree-item-id="models.subscriptions.openai"]');
	assert.equal(usage('openai').open, false);
	assert.match(usage('openai').textContent ?? '', /5-hour window · 63% remaining [(]37% used[)] · Resets:/u);
	assert.match(usage('openai').textContent ?? '', /7-day window · 80% remaining [(]20% used[)] · Resets:/u);
	assert.equal(usage('kimi').hidden, false);
	assert.match(usage('kimi').textContent ?? '', /Not reported/u);
	assert.doesNotMatch(usage('openai').textContent ?? '', /40% remaining/u);
	await preferences.openSettings({ query: '@id:models.subscriptions.openai' });
	assert.equal(window.document.querySelectorAll('[data-settings-tree-item-id^="models.subscriptions."]').length, 1);
	assert.equal(window.document.querySelector('[data-settings-tree-item-id="models.subscriptions.openai"]'), subscription);
	await preferences.openSettings({ section: 'account' });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(categoryButton('connections').getAttribute('aria-current'), 'page', 'old Account links open Connections');
	const connectionButton = (provider: string): HTMLButtonElement => window.document.querySelector<HTMLButtonElement>(`[data-settings-tree-item-id="sessions.account.${provider}"] button`)!;
	const accountConnections = window.document.querySelector('[data-settings-tree-group-id="sessions.account.connections"]')!;
	assert.match(accountConnections.textContent ?? '', /Service accounts/u);
	assert.match(accountConnections.textContent ?? '', /GitHub/u);
	assert.doesNotMatch(accountConnections.textContent ?? '', /Kimi Desktop/u);
	assert.equal(connectionButton('chatgpt-subscription'), null, 'subscription sign-in and sign-out belong to Subscriptions');
	const connectedState = accountState;
	const disconnectDone = new DeferredPromise<void>();
	finishLogout = () => disconnectDone.p;
	await preferences.openSettings({ section: 'chat-usage' });
	await new Promise<void>(resolve => setImmediate(resolve));
	const modelSubscriptionButton = (provider: string) => window.document.querySelector<HTMLButtonElement>(`[data-settings-tree-item-id="models.subscriptions.${provider}"] button`)!;
	const chatGPTAction = modelSubscriptionButton('openai');
	assert.equal(chatGPTAction.textContent, 'Sign out');
	chatGPTAction.focus();
	chatGPTAction.click();
	assert.equal(chatGPTAction.textContent, 'Disconnecting…');
	assert.equal(chatGPTAction.disabled, true);
	chatGPTAction.click();
	assert.deepEqual(logouts, [{ provider: 'chatgpt-subscription', accountId: 'test' }]);
	await disconnectDone.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(modelSubscriptionButton('openai'), chatGPTAction, 'the provider retains its button across sign-out');
	assert.equal(chatGPTAction.textContent, 'Sign in');
	assert.equal(chatGPTAction.disabled, false);
	assert.equal(window.document.activeElement, chatGPTAction);
	assert.equal(usage('openai').hidden, true, 'sign-out hides obsolete usage');
	assert.match(usage('kimi').textContent ?? '', /Not reported/u);
	const loginStarted = new DeferredPromise<AccountLoginChallenge>();
	beginLogin = () => loginStarted.p;
	chatGPTAction.click();
	assert.equal(chatGPTAction.textContent, 'Connecting…');
	assert.equal(chatGPTAction.disabled, true);
	accountState = connectedState;
	loginCompleted.fire({ loginId: 'early-login', status: { type: 'succeeded' }, account: accountState });
	await loginStarted.complete({ type: 'browser', loginId: 'early-login', authorizationUrl: 'https://example.invalid/auth' });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(loginStarts, [{ type: 'openAiChatGptBrowser' }]);
	assert.equal(chatGPTAction.textContent, 'Sign out', 'completion before the browser handoff response restores the connected action');
	assert.equal(chatGPTAction.disabled, false);
	await preferences.openSettings({ section: 'connections' });
	await new Promise<void>(resolve => setImmediate(resolve));
	beginLogin = async () => ({ type: 'deviceCode', loginId: 'cancel-login', verificationUrl: 'https://example.invalid/auth', userCode: 'TEST' });
	const githubAction = connectionButton('github');
	githubAction.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(githubAction.textContent, 'Cancel');
	githubAction.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(cancelledLogins, ['cancel-login']);
	assert.equal(githubAction.textContent, 'Connect');
	beginLogin = async () => ({ type: 'browser', loginId: 'cancel-race', authorizationUrl: 'https://example.invalid/auth' });
	githubAction.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	const cancelled = new DeferredPromise<void>();
	finishCancellation = () => cancelled.p;
	githubAction.click();
	assert.equal(githubAction.textContent, 'Cancelling…');
	loginCompleted.fire({ loginId: 'cancel-race', status: { type: 'cancelled' }, account: accountState });
	await new Promise<void>(resolve => setImmediate(resolve));
	beginLogin = async () => ({ type: 'browser', loginId: 'new-login', authorizationUrl: 'https://example.invalid/auth' });
	githubAction.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	await cancelled.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(githubAction.textContent, 'Cancel', 'a retired cancellation response cannot clear a newer sign-in');
	finishCancellation = async () => { };
	githubAction.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	beginLogin = async () => { throw new Error('sign-in unavailable'); };
	githubAction.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(githubAction.textContent, 'Connect');
	assert.equal(githubAction.disabled, false);
	assert.ok(notifications.model.getNotifications().some(item => item.message.includes('Could not connect GitHub')));

	const initialAccounts = accountState;
	accountState = { revision: 2n, accounts: [accountState.accounts[0]] };
	accountsChanged.fire(accountState);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(window.document.querySelectorAll('[data-settings-tree-item-id^="sessions.account."]').length, 1);
	assert.equal(window.document.querySelector('[data-settings-item-id="sessions.account.kimi-subscription"]'), null);
	readDesktopQuota = async () => { throw new Error('AccountOperationFailed'); };
	await preferences.openSettings({ section: 'chat-usage' });
	await new Promise<void>(resolve => setImmediate(resolve));
	const kimiSubscription = () => settingsPage()!.querySelector('[data-settings-tree-item-id="models.subscriptions.kimi"]')!;
	assert.equal(kimiSubscription().querySelector('.ash-settings-action-row .ash-configuration-setting-title')?.textContent, 'Kimi');
	assert.doesNotMatch(kimiSubscription().textContent ?? '', /Kimi Desktop/u);
	assert.equal(modelSubscriptionButton('kimi').getAttribute('aria-label'), 'Sign out: Kimi');
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign out');
	assert.equal(modelSubscriptionButton('kimi').closest('[hidden]'), null);
	assert.equal(usage('kimi').hidden, false);
	assert.match(usage('kimi').textContent ?? '', /Could not load usage/u);
	const originalLoginCount = loginStarts.length;
	const originalLogoutCount = logouts.length;
	modelSubscriptionButton('kimi').click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(desktopReuseWrites, [false]);
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign in');
	assert.equal(usage('kimi').hidden, true);
	assert.equal(logouts.length, originalLogoutCount);
	modelSubscriptionButton('kimi').click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(desktopReuseWrites, [false, true]);
	assert.equal(loginStarts.length, originalLoginCount);
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign out');
	desktopReady = false;
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign in');
	modelSubscriptionButton('kimi').click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(loginStarts.at(-1), { type: 'kimiDeviceCode' });
	desktopReady = true;
	accountState = initialAccounts;
	accountsChanged.fire(accountState);
	await new Promise<void>(resolve => setImmediate(resolve));
	await preferences.openSettings({ section: 'design' });
	const pageBeforeModelCommand = settingsPage();
	await commands.executeCommand('workbench.action.chat.manage', '@provider:openai');
	assert.equal(settingsPage(), pageBeforeModelCommand);
	const sidebarSearch = window.document.querySelector<HTMLInputElement>('.ash-sessions-settings-search input')!;
	assert.equal(sidebarSearch.value, '@provider:openai');
	assert.equal(window.document.activeElement, sidebarSearch);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(settingsPage()!.querySelector('[aria-label="Show GPT Test in model picker"]'));
	assert.equal(settingsPage()!.querySelector('[aria-label="Show Claude Test in model picker"]'), null);
	assert.equal(settingsToolbar().childElementCount, 0);
	await commands.executeCommand('workbench.action.chat.manage');
	assert.equal(sidebarSearch.value, '');
	assert.equal(window.document.activeElement, settingsPage());
	await new Promise<void>(resolve => setImmediate(resolve));
	const modelActions = () => settingsPage()!.querySelector('.ash-models-settings-search-row')!;
	const catalogSearch = modelActions().querySelector<HTMLInputElement>('input[type="search"]')!;
	assert.equal(catalogSearch.getAttribute('aria-label'), 'Search models');
	assert.equal(settingsPage()!.querySelector<HTMLHeadingElement>('h1.ash-sessions-settings-page-title')?.hidden, true);
	assert.equal(settingsToolbar().querySelector('[role="tablist"]'), null);
	assert.equal(settingsToolbar().childElementCount, 0);
	assert.ok(modelActions().textContent?.includes('Test models'));
	const connection = (id: string) => settingsPage()!.querySelector(`[data-settings-tree-item-id="${id}"]`);
	const catalogPanel = settingsPage()!.querySelector('.ash-chat-models-catalog')!;
	assert.ok(catalogPanel.querySelector('[aria-label="Show Claude Test in model picker"]'));
	assert.ok(catalogPanel.querySelector('[aria-label="Show GPT Test in model picker"]'));
	catalogSearch.focus();
	catalogSearch.value = 'claude-test';
	catalogSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
	assert.ok(catalogPanel.querySelector('[aria-label="Show Claude Test in model picker"]'));
	assert.equal(catalogPanel.querySelector('[aria-label="Show GPT Test in model picker"]'), null);
	assert.equal(window.document.activeElement, catalogSearch);
	catalogSearch.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(catalogSearch.value, '');
	assert.ok(catalogPanel.querySelector('[aria-label="Show GPT Test in model picker"]'));
	assert.equal(catalogPanel.querySelector('input[type="password"]'), null);
	assert.equal(catalogPanel.querySelector('[data-settings-tree-item-id^="models.subscriptions."]'), null);
	assert.doesNotMatch(catalogPanel.textContent ?? '', /Credentials not ready|Profile default|Account connected|ChatGPT Subscription|Manage accounts/u);
	assert.equal(connection('models.providers.anthropic-api'), null);
	assert.equal(connection('models.subscriptions.kimi'), null);
	assert.equal(connection('models.subscriptions.kimi-desktop'), null);
	assert.equal(catalogPanel.querySelector('[data-settings-tree-group-id="models.providers.actions.group"]'), null);
	const notices = notifications.model.getNotifications().map(item => item.message);
	const previousCatalog = modelCatalog;
	modelCatalog = [];
	connectionReadError = canceled();
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(catalogPanel.querySelector('.ash-models-settings-model-row'), null);
	assert.equal(connection('models.providers.status'), null);
	assert.deepEqual(notifications.model.getNotifications().map(item => item.message), notices);
	modelCatalog = previousCatalog;
	connectionReadError = undefined;
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(connection('models.providers.anthropic-api'), null);
	assert.equal(connection('models.providers.openai'), null);
	assert.equal(connection('models.subscriptions.openai'), null);
	assert.equal(connection('models.subscriptions.actions'), null);
	assert.equal(catalogPanel.querySelector('[data-settings-tree-group-id="models.subscriptions"]'), null);
	assert.ok(connection('models.catalog.kimi/kimi-test'));
	assert.equal(connection('models.catalog.kimi-desktop/desktop-test')?.querySelector('.ash-icon-label-description')?.textContent, 'Kimi');
	assert.doesNotMatch(catalogPanel.textContent ?? '', /Kimi Desktop/u);
	assert.ok(connection('models.catalog.openai/gpt-test'));
	catalogSearch.value = '@provider:kimi';
	catalogSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
	assert.ok(connection('models.catalog.kimi/kimi-test'));
	assert.ok(connection('models.catalog.kimi-desktop/desktop-test'));
	assert.equal(connection('models.catalog.openai/gpt-test'), null);
	catalogSearch.value = '';
	catalogSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
	assert.ok(connection('models.catalog.openai/gpt-test'));
	assert.equal(connection('models.providers.kimi'), null);
	assert.equal(catalogPanel.querySelectorAll('[data-settings-tree-item-id^="models.subscriptions."]').length, 0);
	await preferences.openSettings({ section: 'chat-usage' });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(connection('models.subscriptions.kimi-desktop'), null);
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign out');
	assert.doesNotMatch(kimiSubscription().textContent ?? '', /Kimi Desktop/u);
	assert.equal(modelSubscriptionButton('kimi').closest('[hidden]'), null);
	assert.match(usage('kimi').textContent ?? '', /Could not load usage/u);
	assert.doesNotMatch(usage('kimi').textContent ?? '', /40% remaining/u);
	assert.equal(quotaReads.includes('kimi-subscription'), false);
	const quotaResponse = new DeferredPromise<ProviderSubscriptionQuota>();
	readDesktopQuota = () => quotaResponse.p;
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(usage('kimi').textContent ?? '', /Loading subscription limits/u);
	await quotaResponse.complete({
		...emptyQuota, limits: [{
			id: 'kimi-total', name: null, model: null, allowed: null, limitReached: false,
			primary: { usedPercent: 25, windowSeconds: 0, resetsAt: 1800000000 }, secondary: null,
		}]
	});
	await new Promise<void>(resolve => setImmediate(resolve));
	const desktopQuota = usage('kimi');
	assert.equal(desktopQuota.hidden, false);
	assert.equal(desktopQuota.open, false);
	assert.equal(desktopQuota.querySelector('summary')?.textContent, 'Subscription quota');
	desktopQuota.querySelector('summary')!.click();
	assert.equal(desktopQuota.open, true);
	assert.match(desktopQuota.textContent ?? '', /Total quota.*75% remaining [(]25% used[)].*Resets/u);
	assert.equal(quotaReads.includes('kimi-subscription'), false);
	const renewalSwitch = () => kimiSubscription().querySelector<HTMLInputElement>('[role="switch"]')!;
	const membership = async (): Promise<ProviderSubscriptionQuota> => ({
		...emptyQuota, plan: 'Free', membershipStatus: 'ready',
		monthly: { usedPercent: 0.12345, codeUsedPercent: 0.1, expiresAt: 1800000000 },
		renewal: renewals.at(-1) ?? { scope: 'session-1', enabled: false },
	});
	readDesktopQuota = membership;
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(usage('kimi').textContent ?? '', /Subscription plan.*Free.*Monthly shared quota.*99.877% remaining.*0.123% used.*Period ends.*Kimi Code.*0.1% of the total quota/u);
	assert.doesNotMatch(usage('kimi').textContent ?? '', /Total quota|Not reported/u);
	assert.equal(renewalSwitch().checked, false);
	assert.equal(renewalSwitch().closest('[hidden]'), null);
	renewalSwitch().click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(renewals, [{ scope: 'session-1', enabled: true }]);
	assert.equal(renewalSwitch().checked, true);
	renewalSwitch().click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(renewals.at(-1), { scope: 'session-1', enabled: false });
	readDesktopQuota = async () => ({ ...await quotaResponse.p, membershipStatus: 'reauthenticationRequired' });
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(usage('kimi').textContent ?? '', /sign-in expired.*Open the Kimi desktop app.*Sign in again.*Total quota.*75% remaining/u);
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign out');
	assert.ok(renewalSwitch().closest('[hidden]'));
	readDesktopQuota = membership;
	desktopReady = false;
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign out');
	assert.equal(modelSubscriptionButton('kimi').closest('[hidden]'), null);
	assert.match(usage('kimi').textContent ?? '', /40% remaining [(]60% used[)]/u);
	const fallbackQuotaReads = quotaReads.filter(provider => provider === 'kimi-subscription').length;
	assert.ok(fallbackQuotaReads > 0);
	desktopReady = true;
	changed.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(modelSubscriptionButton('kimi').textContent, 'Sign out');
	assert.equal(quotaReads.filter(provider => provider === 'kimi-subscription').length, fallbackQuotaReads);
	await preferences.openSettings({ section: 'models' });
	assert.equal(catalogPanel.querySelector('input[type="password"]'), null);
	assert.equal(settingsToolbar().querySelector('button[aria-haspopup="dialog"]'), null);
	await preferences.openSettings({ section: 'api-keys' });
	await new Promise<void>(resolve => setImmediate(resolve));
	const keyRow = connection('api-keys.key.openai')!;
	const testSaved = keyRow.querySelector<HTMLButtonElement>('button[aria-label="Test connection to OpenAI API"]')!;
	const key = keyRow.querySelector<HTMLInputElement>('input[type="password"]')!;
	assert.ok(key.closest('.ash-configuration-setting')?.contains(testSaved));
	const write = new DeferredPromise<void>();
	saveApiKey = () => write.p;
	key.focus();
	key.value = 'updated-key';
	key.dispatchEvent(new window.Event('input', { bubbles: true }));
	testSaved.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(connectionProbes, []);
	await write.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(connectionProbes.splice(0), [{ connection: 'openai', provider: 'openai' }]);
	assert.match(keyRow.textContent ?? '', /Connection successful/u);
	saveApiKey = async () => { };
	probeConnection = async () => ({ type: 'failed', message: 'Authentication failed' });
	testSaved.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(keyRow.textContent ?? '', /Authentication failed/u);
	connectionProbes.length = 0;
	await chooseProvider(['Anthropic API', 'Kimi', 'BigModel', 'Z.AI', 'Custom'], 'Custom');
	const dialog = window.document.querySelector<HTMLDialogElement>('.ash-settings-form-dialog[open]')!;
	assert.ok(dialog);
	const enter = (label: string, value: string) => {
		const input = dialog.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
		input.value = value;
		input.dispatchEvent(new window.Event('input', { bubbles: true }));
	};
	const save = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Save')!;
	const testConnection = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Test connection')!;
	assert.equal(save.disabled, true);
	assert.equal(testConnection.disabled, true);
	assert.equal(dialog.querySelector('[aria-label="Provider name"]'), null);
	enter('Base URL', 'invalid');
	const draftKey = dialog.querySelector<HTMLInputElement>('input[type="password"][aria-label="API key (optional)"]')!;
	assert.equal(draftKey.labels?.item(0)?.textContent, 'API key (optional)');
	enter('API key (optional)', 'synthetic-custom-key');
	draftKey.focus();
	using formView = services.invokeFunction(accessor => {
		for (const implementation of AccessibleViewRegistry.getImplementations()) {
			if (implementation.type !== AccessibleViewType.View || !implementation.name.startsWith('settingsSection-')) continue;
			const provider = implementation.getProvider(accessor);
			if (provider) return provider;
		}
		return undefined;
	});
	assert.ok(formView);
	const accessibleForm = formView.provideContent();
	assert.match(accessibleForm, /API key \(optional\)/u);
	assert.doesNotMatch(accessibleForm, /synthetic-custom-key/u);
	save.focus();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(customProviderWrites, [], 'leaving the password field does not save the draft');
	assert.equal(customKeys.size, 0);
	save.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(dialog.textContent ?? '', /Enter a valid HTTP or HTTPS base URL/u);
	assert.equal(customProviders.size, 0);
	enter('Base URL', 'https://example.invalid/v1');
	const pendingProbe = new DeferredPromise<ModelProviderConnectionTestResult>();
	probeConnection = () => pendingProbe.p;
	testConnection.click();
	assert.equal(testConnection.disabled, true);
	assert.match(dialog.textContent ?? '', /Testing connection/u);
	enter('Base URL', 'https://example.invalid/updated');
	await pendingProbe.complete({ type: 'passed', modelIds: ['stale-model'] });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.doesNotMatch(dialog.textContent ?? '', /Connection successful/u);
	assert.equal(dialog.querySelectorAll('input[type="checkbox"]').length, 0);
	assert.equal(testConnection.disabled, false);
	probeConnection = async () => ({ type: 'failed', message: 'Authentication failed' });
	testConnection.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(dialog.textContent ?? '', /Connection test failed\. Authentication failed/u);
	enter('Base URL', 'https://example.invalid/v1');
	probeConnection = async () => ({ type: 'passed', modelIds: ['first-model', 'removed-model', 'other-model'] });
	testConnection.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(dialog.textContent ?? '', /Connection successful/u);
	const modelCheckboxes = () => [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
	const [first, removed, other] = modelCheckboxes();
	assert.deepEqual(modelCheckboxes().map(input => input.labels?.[0].textContent), ['first-model', 'removed-model', 'other-model']);
	assert.ok(modelCheckboxes().every(input => !input.checked));
	first.click();
	removed.click();
	assert.match(formView.provideContent(), /first-model · Selected/u);
	assert.match(formView.provideContent(), /other-model · Unselected/u);
	probeConnection = async () => ({ type: 'passed', modelIds: ['other-model', 'first-model', 'new-model'] });
	testConnection.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(modelCheckboxes().slice(0, 2), [other, first]);
	assert.equal(first.checked, true);
	assert.equal(other.checked, false);
	assert.equal(removed.isConnected, false);
	assert.deepEqual(connectionProbes, ['v1', 'updated', 'v1', 'v1'].map(path => ({
		baseUrl: `https://example.invalid/${path}`, apiFormat: 'responses', apiKey: 'synthetic-custom-key',
	})));
	assert.deepEqual(customProviderWrites, []);
	assert.equal(customKeys.size, 0);
	saveApiKey = async () => { throw new Error('fixture credential write failed'); };
	save.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(dialog.isConnected, true);
	assert.match(dialog.textContent ?? '', /Could not save the API key/u);
	assert.equal(draftKey.value, 'synthetic-custom-key');
	assert.equal(first.checked, true);
	assert.equal(customProviders.size, 0, 'a failed key write rolls back the new provider');
	assert.equal(customKeys.size, 0);
	saveApiKey = async () => { };
	save.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(dialog.isConnected, false);
	assert.equal(categoryButton('api-keys').getAttribute('aria-current'), 'page');
	assert.equal(customProviders.size, 1);
	const [created] = customProviders.values();
	assert.deepEqual(customProviderWrites, [created.id, created.id]);
	assert.equal(customKeys.get(created.id), 'synthetic-custom-key');
	assert.equal(created.name, 'example.invalid');
	assert.equal(created.baseUrl, 'https://example.invalid/v1');
	assert.deepEqual(created.models, [{ id: 'first-model', contextWindow: DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW }]);
	assert.equal(connection(`api-keys.key.${created.id}`)?.querySelector<HTMLInputElement>('input[type="password"]')?.value, '••••••••');
	const customCard = connection(`models.providers.${created.id}`)!;
	assert.equal(customCard.querySelector('input[type="password"]'), null);
	assert.equal(customCard.querySelector('[aria-label="Provider name"], [aria-label="Base URL"], [aria-label="API format"]'), null);
	assert.doesNotMatch(customCard.textContent ?? '', /Delete provider/u);
	assert.match(customCard.textContent ?? '', /Add model/u);
	await preferences.openSettings({ section: 'api-keys' });
	await new Promise<void>(resolve => setImmediate(resolve));
	const providerRow = () => connection(`api-keys.key.${created.id}`)!;
	assert.equal(connection('api-keys.key.openai')!.querySelector('[aria-label^="Edit provider"]'), null);
	providerRow().querySelector<HTMLButtonElement>('[aria-label="Edit provider example.invalid"]')!.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	const edit = window.document.querySelector<HTMLDialogElement>('.ash-settings-form-dialog[open]')!;
	assert.equal(edit.querySelector('input[type="password"]'), null);
	const name = edit.querySelector<HTMLInputElement>('[aria-label="Provider name"]')!;
	assert.equal(name.value, created.name);
	name.value = 'Renamed';
	name.dispatchEvent(new window.Event('input', { bubbles: true }));
	[...edit.querySelectorAll('button')].find(button => button.textContent === 'Save')!.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(customProviders.get(created.id), { ...created, name: 'Renamed' });
	assert.equal(customKeys.get(created.id), 'synthetic-custom-key');
	const removeProvider = () => providerRow().querySelector<HTMLButtonElement>('[aria-label="Delete provider Renamed"]')!.click();
	removeProvider();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(customProviders.has(created.id), true);
	await preferences.openSettings({ section: 'models' });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(connection(`models.providers.${created.id}`), null);
	assert.equal(connection('models.providers.openai'), null);
	assert.equal(customCard.isConnected, false);
	const refreshCatalog = modelActions().querySelector<HTMLButtonElement>('button[aria-label="Refresh model list"]')!;
	assert.ok(refreshCatalog);
	assert.equal(settingsToolbar().contains(refreshCatalog), false);
	const refreshed = new DeferredPromise<void>();
	let refreshRequests = 0;
	readRefreshedCatalog = async () => {
		refreshRequests++;
		await refreshed.p;
		modelCatalog = [...modelCatalog, { model: { provider: 'openai', model: 'new' }, displayName: 'New GPT' }];
		return modelCatalog;
	};
	refreshCatalog.focus();
	refreshCatalog.click();
	assert.equal(refreshCatalog.disabled, true);
	refreshCatalog.click();
	assert.equal(refreshRequests, 1);
	await refreshed.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(refreshCatalog.disabled, false);
	assert.equal(window.document.activeElement, refreshCatalog);
	assert.equal(connection('models.providers.openai'), null);
	assert.equal(connection('models.subscriptions.openai'), null);
	assert.ok(settingsPage()!.querySelector('[aria-label="Show New GPT in model picker"]'));
	readRefreshedCatalog = async () => modelCatalog;
	await preferences.openSettings({ query: '@id:models.catalog.anthropic/claude-test' });
	assert.equal(settingsToolbar().childElementCount, 0);
	assert.ok(settingsPage()!.querySelector('[aria-label="Show Claude Test in model picker"]'));
	assert.equal(catalogPanel.getAttribute('role'), null);
	await preferences.openSettings({ query: '@id:models.subscriptions.kimi' });
	assert.ok(connection('models.subscriptions.kimi'));
	assert.equal(connection('models.subscriptions.kimi-desktop'), null);
	await preferences.openSettings({ section: 'models' });
	assert.equal(modelActions().querySelector('button[aria-label="Refresh model list"]'), refreshCatalog);
	await assert.rejects(preferences.openSettings({ section: 'general', sectionQuery: '' }), /does not provide its own search/u);
	assert.equal(categoryButton('models').getAttribute('aria-current'), 'page');
	await preferences.openSettings({ section: 'design' });
	assert.equal(settingsToolbar().childElementCount, 0);
	assert.equal(settingsPage()!.querySelector('.ash-chat-models-catalog'), null);
	assert.equal(window.document.querySelector('[data-settings-item-id^="sessions.account."]'), null);
	const designButton = [...window.document.querySelectorAll<HTMLElement>('.ash-sessions-settings-navigation-item')].find(button => button.textContent === 'Design');
	assert.ok(designButton);
	designButton.click();
	const pointerSwitch = window.document.querySelector<HTMLInputElement>('input[data-configuration-key="sessions.design.usePointerCursor"][role="switch"]');
	assert.ok(pointerSwitch);
	assert.equal(pointerSwitch.getAttribute('aria-label'), 'Use pointer cursor on the canvas');
	assert.equal(pointerSwitch.checked, true);
	let resolveSaved!: () => void;
	const pointerSaved = new Promise<void>(resolve => { resolveSaved = resolve; });
	using savedListener = configuration.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration('sessions.design.usePointerCursor')) resolveSaved();
	});
	pointerSwitch.checked = false;
	pointerSwitch.dispatchEvent(new window.Event('change', { bubbles: true }));
	await pointerSaved;
	assert.equal(configuration.getValue('sessions.design.usePointerCursor'), false);
	assert.ok(window.document.querySelector('[data-configuration-key="accessibility.verbosity.designCanvas"]'));
	await preferences.openSettings({ section: 'dictation' });
	assert.ok(window.document.querySelector('[data-settings-tree-group-id="dictation.models"]'));
	await configuration.updateValue('dictation.backend', 'cloud');
	assert.ok(window.document.querySelector('[data-configuration-key="dictation.cloudProvider"]'));
	assert.equal(window.document.querySelector('[data-settings-tree-group-id="dictation.models"]'), null);
	await preferences.openSettings({ section: 'design' });
	const modelSearch = window.document.querySelector<HTMLInputElement>('.ash-sessions-settings-search input[type="search"]')!;

	await commands.executeCommand('workbench.action.openSettings', 'accessibility.verbosity.designCanvas');
	assert.equal(window.document.querySelector('.ash-sessions-settings-search input[type="search"]'), modelSearch);
	assert.equal(modelSearch.value, 'accessibility.verbosity.designCanvas');
	assert.equal(window.document.activeElement, modelSearch);
	assert.equal(window.document.querySelectorAll('.ash-sessions-settings-content-tree [data-settings-item-id]').length, 1);
	await assert.rejects(commands.executeCommand('workbench.action.openSettings', { query: 'changed', target: 4 }));
	assert.equal(modelSearch.value, 'accessibility.verbosity.designCanvas');
	await commands.executeCommand('workbench.action.openSettings', { query: '' });
	assert.equal(modelSearch.value, '');
	assert.equal(window.document.activeElement, modelSearch);
	assert.equal(window.document.querySelector('.ash-sessions-settings-search button'), null);
	modelSearch.value = '@id:accessibility.verbosity.designCanvas @modified';
	modelSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
	assert.equal(modelSearch.value, '@id:accessibility.verbosity.designCanvas @modified');
	assert.equal(window.document.activeElement, modelSearch);
	assert.ok(window.document.querySelector('[data-settings-item-id="accessibility.verbosity.designCanvas"]'));
	assert.equal(window.document.querySelector('.ash-models-settings-model-row'), null);
	modelSearch.focus();
	await configuration.updateValue('accessibility.verbosity.designCanvas', undefined);
	assert.deepEqual(unexpectedErrors, [], 'configuration changes must refresh Preferences without listener errors');
	assert.equal(window.document.querySelector('[data-settings-item-id="accessibility.verbosity.designCanvas"]'), null);
	assert.equal(window.document.querySelector<HTMLElement>('.ash-sessions-settings-empty')?.hidden, false);
	assert.equal(window.document.activeElement, modelSearch);
	await configuration.updateValue('accessibility.verbosity.designCanvas', false);
	assert.ok(window.document.querySelector('[data-settings-item-id="accessibility.verbosity.designCanvas"]'));
	modelSearch.value = '';
	modelSearch.dispatchEvent(new window.Event('input', { bubbles: true }));
	assert.equal(window.document.querySelectorAll('input[type="search"]').length, 1);
	await preferences.openSettings({ section: 'agents' });
	const agentsButton = [...window.document.querySelectorAll<HTMLElement>('.ash-sessions-settings-navigation-item')].find(button => button.textContent === 'Agents');
	assert.ok(agentsButton);
	agentsButton.click();
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(window.document.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] [role="switch"]'), null);
	assert.equal(window.document.querySelector('[data-settings-item-id="grep"]'), null);
	assert.equal(window.document.querySelector('[data-settings-item-id="languageServers.enabled"]'), null);
	sessionsWindow.set(true);
	await commands.executeCommand('workbench.action.openManagement', 'editor-suggestions');
	sessionsWindow.reset();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(categoryButton('code').getAttribute('aria-current'), 'page');
	assert.ok(settingsPage()?.querySelector('[data-settings-item-id="sessions.showSessionActivityBar"]'));
	const grepSettings = window.document.querySelector<HTMLElement>('[data-settings-item-id="grep"]')!;
	const grep = grepSettings.querySelector<HTMLInputElement>('[role="switch"][aria-label="Index repositories for instant Grep"]')!;
	const editorCount = editorOpens.length;
	assert.equal(grep.checked, true);
	assert.equal(grepSettings.querySelectorAll('[role="switch"]').length, 1);
	assert.equal(grepSettings.querySelector('button'), null);
	grep.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(grepEngine, 'ripgrep');
	assert.equal(grep.checked, false);
	assert.equal(editorOpens.length, editorCount, 'editing Grep settings stays on the Agent Window settings page');
	assert.ok(settingsPage()?.contains(grep));
	assert.equal(categoryButton('code').getAttribute('aria-current'), 'page');
	const codePage = grep.closest('.ash-sessions-settings-page')!;
	assert.doesNotMatch(codePage.textContent ?? '', /Open Code Intelligence settings|Open the settings editor/u);
	assert.ok(![...codePage.querySelectorAll('button')].some(button => button.textContent === 'Language servers'));
	const lspSection = codePage.querySelector('[data-settings-tree-group-id="languageServers.enabled.settings"]')!;
	const enableLsps = lspSection.querySelector<HTMLInputElement>('[role="switch"][aria-label="Enable LSPs"]')!;
	const enableWorktreeLsps = lspSection.querySelector<HTMLInputElement>('[role="switch"][aria-label="Enable LSPs for Worktrees"]')!;
	assert.equal(enableLsps.checked, true);
	assert.equal(enableLsps.disabled, false);
	assert.equal(enableWorktreeLsps.checked, false);
	assert.equal(enableWorktreeLsps.disabled, false);
	enableWorktreeLsps.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(lspEnablement, { revision: 12, enabled: true, worktreesEnabled: true });
	enableLsps.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(lspEnablement, { revision: 13, enabled: false, worktreesEnabled: true });
	assert.equal(enableLsps.checked, false);
	assert.equal(enableWorktreeLsps.disabled, true);
	assert.equal(editorOpens.length, editorCount);
	lspEnablement = { ...lspEnablement, revision: 14, enabled: true };
	lspChanged.fire();
	await Promise.resolve();
	assert.equal(enableLsps.checked, true);
	assert.equal(enableWorktreeLsps.checked, true);
	assert.equal(enableWorktreeLsps.disabled, false);
	await new Promise(resolve => setImmediate(resolve));
	const installed = () => lspSection.querySelector('table[aria-label="Installed language servers"]')!;
	assert.match(installed().textContent!, /test-server/u);
	assert.doesNotMatch(installed().textContent!, /rust-analyzer/u);
	workspace.updateWorkspace({ id: 'sessions-preferences', folders: [{ id: 'session:demo', name: 'Demo', uri: URI.file('/demo'), index: 0 }] });
	await new Promise(resolve => setImmediate(resolve));
	const available = lspSection.querySelector('table[aria-label="Available in this project"]')!;
	assert.match(available.textContent!, /rust-analyzer.*Plugin required/u);
	assert.doesNotMatch(available.textContent!, /test-server/u);
	const rust = available.querySelector<HTMLInputElement>('[aria-label="Enable rust-analyzer in this project"]')!;
	const projectSwitch = lspSection.querySelector<HTMLInputElement>('[aria-label="Enable LSPs for this project"]')!;
	assert.equal(projectSwitch.checked, true);
	rust.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(rustEnabled, false);
	assert.equal(rust.checked, false);
	projectSwitch.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(projectEnabled, false);
	assert.equal(enableLsps.checked, true);
	assert.equal(rust.disabled, true);
	projectSwitch.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(rust.disabled, false);
	assert.equal(rust.checked, false);
	downloaded = true;
	inventoryChanged.fire();
	await new Promise(resolve => setImmediate(resolve));
	assert.match(installed().textContent!, /rust-analyzer.*Plugin/u);
	workspace.updateWorkspace({ id: 'sessions-preferences', folders: [] });
	await preferences.openSettings({ section: 'agents' });
	await Promise.resolve();
	assert.equal(window.document.querySelector('[data-settings-item-id="chat.lightweightModel"]'), null);
	const titleSelector = window.document.querySelector<HTMLButtonElement>('.ash-settings-section[data-settings-item-id="chat.threadTitle"] button[aria-haspopup="menu"]');
	assert.ok(titleSelector);
	assert.equal(titleSelector.textContent?.trim(), 'Automatic');
	const recapSelector = window.document.querySelector<HTMLButtonElement>('.ash-settings-section[data-settings-item-id="chat.threadRecap"] button[aria-haspopup="menu"]');
	assert.equal(recapSelector?.textContent?.trim(), 'Automatic');
	await preferences.openSettings({ section: 'code-review' });
	await Promise.resolve();
	const reviewIcon = () => window.document.querySelector('[data-settings-category-id="code-review"] [data-ash-icon-id]')?.getAttribute('data-ash-icon-id');
	assert.equal(reviewIcon(), 'comment-session');
	const reviewSelector = window.document.querySelector<HTMLButtonElement>('.ash-settings-section[data-settings-item-id="chat.codeReview"] button[aria-haspopup="menu"]')!;
	assert.ok(reviewSelector.closest('.ash-configuration-setting'));
	assert.equal(reviewSelector.textContent?.trim(), 'Claude Test');
	reviewSelector.click();
	const followCurrent = [...window.document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent === 'Follow Current Model')!;
	followCurrent.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(modelWrites.filter(update => 'codeReviewModel' in update), [{ codeReviewModel: null }]);
	assert.equal(reviewSelector.textContent?.trim(), 'Follow Current Model');
	await preferences.openSettings({ section: 'agents' });
	await new Promise(resolve => setImmediate(resolve));
	const advisorSelector = window.document.querySelector<HTMLButtonElement>('.ash-settings-section[data-settings-item-id="chat.advisor"] button[aria-haspopup="menu"]');
	assert.ok(advisorSelector);
	advisorSelector.click();
	const off = [...window.document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent === 'Disable');
	assert.ok(off);
	off.click();
	await Promise.resolve();
	assert.deepEqual(advisorWrites, [{ model: advisorModel, enabled: false, maxCalls: 5, maxOutputTokens: 4096, reasoningEffort: 'high' }]);
	await preferences.openSettings({ section: 'design' });
	const closingMenu = openCopyMenu();
	await closeSettings();
	assert.equal(closingMenu.menu.isConnected, false);
	assert.equal(window.document.querySelector('dialog[open]'), null);
	await configuration.updateValue('accessibility.verbosity.designCanvas', true);
	assert.equal(window.document.querySelector('dialog[open]'), null);
	await configuration.updateValue('accessibility.verbosity.designCanvas', false);
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../nls.js');
	Object.defineProperty(window.navigator, 'mediaDevices', {
		configurable: true,
		value: Object.assign(new window.EventTarget(), {
			enumerateDevices: async () => [
				{ deviceId: 'default', kind: 'audioinput', label: '默认 - MacBook Pro麦克风' },
				{ deviceId: 'iphone', kind: 'audioinput', label: '“iPhone”的麦克风' },
				{ deviceId: 'macbook', kind: 'audioinput', label: 'MacBook Pro麦克风' },
			],
		}),
	});
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		await preferences.openSettings({ section: 'models' });
		assert.ok(modelActions().querySelector('button[aria-label="刷新模型列表"]'));
		assert.equal(settingsToolbar().querySelector('[role="tablist"]'), null);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(settingsPage()!.querySelector('input[type="password"]'), null);
		connectionReadError = new Error('Configuration unavailable');
		changed.fire();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(connection('models.providers.status'), null);
		connectionReadError = undefined;
		modelActions().querySelector<HTMLButtonElement>('button[aria-label="刷新模型列表"]')!.click();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(connection('models.providers.status'), null);
		await preferences.openSettings({ section: 'api-keys' });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(addProvider().textContent, '新增供应商');
		await chooseProvider(['Anthropic API', 'Kimi', '智谱 BigModel', 'Z.AI', '自定义'], '智谱 BigModel');
		assert.ok(connection('api-keys.key.bigmodel'));
		assert.equal(categoryButton('api-keys').textContent, 'API 密钥');
		assert.equal(connection('api-keys.key.openai')?.querySelector('input[type="password"]')?.getAttribute('aria-label'), 'OpenAI API 的 API 密钥');
		assert.equal(connection(`api-keys.key.${created.id}`)?.querySelector<HTMLInputElement>('input[type="password"]')?.value, '••••••••');
		await preferences.openSettings({ query: 'accessibility.verbosity.designCanvas' });
		const reopenedSearch = window.document.querySelector<HTMLInputElement>('.ash-sessions-settings-search input[type="search"]')!;
		assert.equal(reopenedSearch.value, 'accessibility.verbosity.designCanvas');
		assert.equal(window.document.activeElement, reopenedSearch);
		await assert.rejects(commands.executeCommand('workbench.action.openSettings', { query: 1 }), /设置查询必须是字符串/u);
		await assert.rejects(commands.executeCommand('workbench.action.openSettings', { target: 4 }), /此设置编辑器支持本地用户、工作区和文件夹设置/u);
		assert.equal(reopenedSearch.value, 'accessibility.verbosity.designCanvas');
		assert.equal(window.document.querySelector('.ash-sessions-settings-search button'), null);
		const reopenedMenu = openCopyMenu('设计', '复制设置为 JSON');
		reopenedMenu.copy.click();
		await Promise.resolve();
		assert.deepEqual(copied, ['"accessibility.verbosity.designCanvas": false', '"accessibility.verbosity.designCanvas": false']);
		assert.equal(reopenedMenu.menu.isConnected, false);
		assert.equal(window.document.activeElement, reopenedMenu.control);
		await preferences.openSettings({ section: 'general' });
		assert.equal(window.document.querySelector('[data-configuration-key="workbench.locale"] [role="combobox"]')?.getAttribute('aria-label'), '界面语言');
		await commands.executeCommand('sessions.manage.chat-tools');
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(categoryButton('chat-tools').textContent, '工具目录');
		assert.match(tool('read_file')?.textContent ?? '', /读取文件.*内置工具.*直接提供/u);
		assert.equal(tool('read_file')?.querySelector('.ash-tools-description')?.textContent, '读取文件内容并标出行号。');
		assert.match(tool('read_file')?.querySelector('.ash-tools-metadata')?.textContent ?? '', /Read authorized files/u);
		await preferences.openSettings({ section: 'code-intelligence' });
		assert.equal(categoryButton('code').getAttribute('aria-current'), 'page');
		assert.equal(categoryButton('code').textContent, 'Code');
		assert.equal(settingsPage()!.querySelector('[data-settings-item-id="sessions.showSessionActivityBar"] .ash-configuration-setting-title')?.textContent, '会话活动栏');
		assert.equal(layoutScope().getAttribute('aria-label'), 'Code 布局范围');
		assert.deepEqual([...settingsPage()!.querySelectorAll('[data-settings-item-id="sessions.sessionActivityBar.fixedColumn"] [role="toolbar"] button')].map(button => button.textContent), ['浮动', '停靠']);
		await new Promise<void>(resolve => setImmediate(resolve));
		await Promise.resolve();
		assert.equal(window.document.querySelector<HTMLInputElement>('[data-settings-tree-item-id="languageServers.enabled"] [role="switch"][aria-label="启用语言服务器"]')?.checked, true);
		assert.equal(window.document.querySelector<HTMLInputElement>('[data-settings-tree-item-id="languageServers.worktreesEnabled"] [role="switch"][aria-label="为 Worktree 启用语言服务器"]')?.checked, true);
		await preferences.openSettings({ section: 'dictation' });
		assert.equal(categoryButton('dictation').textContent, '语音');
		assert.equal(window.document.querySelector('[data-settings-tree-group-id="dictation"]'), null);
		assert.equal(window.document.querySelector('[data-settings-tree-group-id="voice-mode"]'), null);
		assert.equal(window.document.querySelector('[data-settings-item-id="dictation.voiceMode.status"]'), null);
		assert.equal(window.document.querySelector('[data-configuration-key="agents.voice.model"] [role="combobox"]')?.getAttribute('aria-label'), '语音模型');
		assert.ok(window.document.querySelector('[data-configuration-key="dictation.backend"]'));
		await preferences.openSettings({ section: 'dictation' });
		await new Promise<void>(resolve => setImmediate(resolve));
		const microphone = window.document.querySelector<HTMLButtonElement>('[data-settings-item-id="dictation.inputDevice"] [role="combobox"]')!;
		assert.equal(microphone.getAttribute('aria-label'), '麦克风');
		assert.equal(microphone.textContent, 'MacBook Pro 的麦克风（系统默认）');
		microphone.click();
		const microphoneOptions = [...window.document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
		assert.deepEqual(microphoneOptions.map(option => option.textContent), ['MacBook Pro 的麦克风（系统默认）', '“iPhone”的麦克风', 'MacBook Pro 的麦克风']);
		microphoneOptions[1].click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(configuration.getValue('dictation.inputDevice'), 'iphone');
		assert.equal(window.document.querySelector('[data-settings-item-id="dictation.language"]'), null);
		assert.equal(window.document.querySelector('[data-settings-item-id="accessibility.verbosity.dictationModels"]'), null);
		await preferences.openSettings({ section: 'computer-use' });
		assert.equal(categoryButton('computer-use').textContent, '电脑操控');
		assert.equal(categoryButton('computer-use').getAttribute('aria-current'), 'page');
		assert.equal(categoryButton('screenshot'), null);
		if (isWindows) {
			const application = (name: string) => settingsPage()!.querySelector<HTMLInputElement>(`[data-settings-item-id="computer-use.documents.${name}.Application"] [role="switch"]`)!;
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(application('Writer').checked, false);
			assert.equal(application('Writer').getAttribute('aria-label'), 'Writer 的文档访问权限');
			application('Writer').click();
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(application('Writer').checked, true);
			assert.equal(application('Sheet').checked, false);
			await preferences.openSettings({ query: '@id:computer-use.documents.Writer.Application' });
			assert.equal(application('Writer').checked, true);
			assert.equal(application('Sheet'), null);
			await preferences.openSettings({ section: 'design' });
			await preferences.openSettings({ section: 'computer-use' });
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(application('Writer').checked, true);
			application('Writer').click();
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(documentAccess.size, 0);
		}
		const openSnapshot = [...settingsPage()!.querySelectorAll('button')].find(button => button.textContent === '打开快照设置');
		assert.ok(openSnapshot);
		openSnapshot.click();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(categoryButton('general').getAttribute('aria-current'), 'page');
		const captureKey = 'screenshot.globalShortcut';
		const capture = () => settingsPage()!.querySelector<HTMLInputElement>(`[data-configuration-key="${captureKey}"][role="switch"]`)!;
		assert.equal(capture().checked, true);
		capture().click();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(configuration.getValue(captureKey), false);
		await preferences.openSettings({ query: `@id:${captureKey}` });
		assert.equal(capture().checked, false);
		assert.equal(settingsPage()?.querySelectorAll(`[data-configuration-key="${captureKey}"]`).length, 1);
		await preferences.openSettings({ section: 'design' });
		const translatedDesign = [...window.document.querySelectorAll<HTMLElement>('.ash-sessions-settings-navigation-item')].find(button => button.textContent === '设计');
		assert.ok(translatedDesign);
		translatedDesign.click();
		const restoredSwitch = window.document.querySelector<HTMLInputElement>('input[data-configuration-key="sessions.design.usePointerCursor"][role="switch"]');
		assert.ok(restoredSwitch);
		assert.equal(restoredSwitch.getAttribute('aria-label'), '在画布中使用指针光标');
		assert.equal(restoredSwitch.checked, false);
		await assert.rejects(configuration.updateValue('sessions.design.usePointerCursor', 'false'), /必须是布尔值/u);
		await preferences.openSettings({ section: 'general' });
		const startupWindow = '[data-configuration-key="window.startupWindow"][role="toolbar"]';
		const projectFilesItemId = 'sessions.projects.localFilesLocation';
		const projectFilesItem = `[data-settings-tree-item-id="${projectFilesItemId}"]`;
		assert.equal(settingsPage()?.querySelector(startupWindow)?.getAttribute('aria-label'), '启动窗口');
		assert.equal(settingsPage()?.querySelector(projectFilesItem), null);
		assert.equal(storageReads, 0, 'viewing Desktop app does not measure storage');
		const dataGroup = window.document.querySelector('[role="group"][aria-label="数据"]');
		assert.ok(dataGroup);
		assert.deepEqual([...dataGroup.querySelectorAll('[data-settings-category-id]')].map(button => button.textContent), ['已归档']);
		const manageStorage = settingsPage()!.querySelector<HTMLButtonElement>('[aria-label="管理存储"]')!;
		assert.equal(manageStorage.textContent, '管理');
		manageStorage.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		const storagePanel = window.document.querySelector<HTMLElement>('[data-settings-tree-group-id="storage.section.settings"]')!;
		assert.equal(settingsToolbar().querySelector('h1')?.textContent, '存储');
		assert.equal(categoryButton('general').getAttribute('aria-current'), 'page');
		assert.equal(storageReads, 1);
		const breakdown = storagePanel.querySelector('.ash-settings-section-breakdown')!;
		assert.equal(breakdown.getAttribute('aria-label'), '磁盘占用');
		const kb = (bytes: number) => new Intl.NumberFormat(undefined, { style: 'unit', unit: 'kilobyte', unitDisplay: 'short' }).format(bytes / 1000);
		assert.equal(breakdown.querySelector('.ash-settings-breakdown-total')?.textContent, kb(10_000));
		assert.deepEqual([...storagePanel.querySelectorAll('.ash-settings-breakdown-legend > li')].map(row => row.textContent), [
			`工作树 · ${kb(1_000)}`, `会话数据 · ${kb(2_000)}`, `其他 Ash 资料 · ${kb(2_000)}`, `桌面应用数据 · ${kb(4_000)}`,
			`项目文件副本 · ${kb(1_000)}`,
		]);
		assert.equal(settingsPage()?.querySelector(startupWindow), null);
		const management = storagePanel.querySelector('.ash-settings-card')!;
		const chatFolder = management.querySelector<HTMLElement>('[data-settings-tree-item-id="deviceStorage.chatFolder"]')!;
		assert.equal(chatFolder.querySelector('bdi')?.textContent, '/Documents/Ash');
		chatFolder.querySelector<HTMLButtonElement>('button[aria-label="更改默认工作目录"]')!.click();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(chatFolder.querySelector('bdi')?.textContent, '/Chats');
		const projectFiles = management.querySelector<HTMLElement>(projectFilesItem)!;
		assert.ok(projectFiles.matches('.ash-settings-action-row'));
		const changeProjectFilesFolder = projectFiles.querySelector<HTMLButtonElement>('button[aria-label="更改项目文件副本目录"]')!;
		const projectFilesDescription = window.document.getElementById(changeProjectFilesFolder.getAttribute('aria-describedby')!)!;
		const projectFilesExplanation = '保存 Ash 从项目「来源」下载的文件副本，例如 PDF 和其他文档。';
		assert.equal(projectFilesDescription.textContent, `${projectFilesExplanation}\n${URI.joinPath(projectFilesProfile, 'Project Files').fsPath}`);
		assert.equal(changeProjectFilesFolder.textContent, '更改');
		assert.equal(changeProjectFilesFolder.getAttribute('aria-haspopup'), 'dialog');
		changeProjectFilesFolder.click();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(storageReads, 1, 'a conflicted migration leaves the old location and estimate active');
		assert.equal(projectFilesDirectory().root.fsPath, URI.joinPath(projectFilesProfile, 'Project Files').fsPath);
		assert.ok(notifications.model.getNotifications().some(item => item.message.includes('所选目录中有同名但内容不同的项目副本')));
		projectFilesMoveConflicts = false;
		changeProjectFilesFolder.click();
		assert.equal(changeProjectFilesFolder.textContent, '正在更改…');
		assert.equal(storageReads, 1, 'disk usage follows the committed location');
		await allowProjectFilesMove.complete();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(projectFilesDirectory().root.fsPath, selectedProjectFilesFolder);
		assert.equal(projectFilesDescription.textContent, `${projectFilesExplanation}\n${selectedProjectFilesFolder}`);
		assert.equal(storageReads, 2, 'changing the directory measures the new location without refreshing');
		assert.equal(breakdown.querySelector('.ash-settings-breakdown-legend > li:last-child')?.textContent, `项目文件副本 · ${kb(4_000)}`);
		settingsToolbar().querySelector<HTMLButtonElement>('[aria-label="返回桌面应用"]')!.click();
		assert.equal(window.document.activeElement, manageStorage);
		await commands.executeCommand('sessions.manage.storage');
		assert.equal(breakdown.querySelector('.ash-settings-breakdown-total')?.textContent, kb(15_000));
		assert.equal(storageReads, 2, 'returning to storage shows the previous measurement');
		const header = breakdown.querySelector('.ash-settings-breakdown-header')!;
		assert.equal(header.querySelector('.ash-settings-breakdown-total')?.textContent, kb(15_000));
		const refresh = header.querySelector('button')!;
		assert.equal(refresh.textContent?.trim(), '刷新');
		refresh.click();
		assert.equal(refresh.disabled, true);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(storageReads, 3);
		assert.equal(header.querySelector('.ash-settings-breakdown-total')?.textContent, kb(16_000));
		assert.equal(header.querySelector('button'), refresh);
		assert.equal(refresh.disabled, false);
		assert.equal(storagePanel.querySelector('details'), null);
		const profileLocation = storagePanel.querySelector<HTMLButtonElement>('button[aria-label="在文件管理器中显示Ash 资料目录"]')!;
		const desktopLocation = storagePanel.querySelector<HTMLButtonElement>('button[aria-label="在文件管理器中显示桌面应用数据目录"]')!;
		assert.deepEqual([profileLocation, desktopLocation].map(button => [button.textContent, window.document.getElementById(button.getAttribute('aria-describedby')!)?.textContent]), [
			['打开位置', '/profile'], ['打开位置', '/desktop'],
		]);
		assert.doesNotMatch(storagePanel.textContent ?? '', /\/worktrees/u);
		profileLocation.click();
		desktopLocation.click();
		assert.deepEqual(revealedStoragePaths, ['/profile', '/desktop']);
		assert.equal(storagePanel.querySelector('[role="tablist"]'), null);
		assert.deepEqual([...management.querySelectorAll('.ash-configuration-setting-title')].map(label => label.textContent), ['工作树', '已归档', '桌面应用数据', 'Ash 资料目录', '桌面应用数据目录', '默认工作目录', 'Artifact 存储位置', 'Artifact 目录', '项目文件副本']);
		assert.deepEqual([...management.querySelectorAll('.ash-settings-action-row > button')].map(button => button.textContent), ['配置', '管理', '清理缓存', '打开位置', '打开位置', '更改', '打开位置', '更改']);
		const clearCache = [...management.querySelectorAll('button')].find(button => button.textContent === '清理缓存')!;
		clearCache.click();
		clearCache.click();
		assert.equal(clearCache.disabled, true);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(cacheCleanups, 1);
		assert.equal(storageReads, 4, 'cleanup remeasures storage');
		assert.equal(management.querySelectorAll('[role="status"]')[1]?.textContent, 'Chromium 缓存已清理。');
		assert.equal(clearCache.disabled, false);
		management.querySelector<HTMLButtonElement>('button[aria-label="打开工作树设置"]')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(categoryButton('worktrees').getAttribute('aria-current'), 'page');
		const setupTasks = () => settingsPage()!.querySelector<HTMLInputElement>('[data-configuration-key="chat.agentHost.runWorktreeCreatedTasks"][role="switch"]');
		assert.equal(setupTasks()?.checked, true);
		assert.ok(settingsPage()!.querySelector('[data-configuration-key="task.allowAutomaticTasks"]'));
		assert.ok(window.document.body.textContent?.includes('早期会话 · 1.00KB · 文件有变动'));
		assert.ok(window.document.body.textContent?.includes('/worktrees/legacy/dir'));
		window.document.querySelector<HTMLElement>('[aria-label="打开文件夹"]')!.click();
		assert.deepEqual(openedDirectories, ['/worktrees/legacy/dir']);
		const worktreePanel = window.document.querySelector<HTMLElement>('.ash-settings-section[aria-labelledby]')!;
		const fields = worktreePanel.querySelector('.ash-settings-card')!;
		const changeRoot = fields.querySelector<HTMLButtonElement>('.ash-settings-action-row button')!;
		const rootPath = window.document.getElementById(changeRoot.getAttribute('aria-describedby')!)!;
		const rootStatus = worktreePanel.querySelector('[role="status"]')!;
		assert.equal(changeRoot.textContent, '更改');
		assert.equal(rootPath.textContent, '/worktrees');
		changeRoot.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepEqual(folderPickerRequests.at(-1), {
			title: '选择工作树根目录', defaultUri: URI.file('/worktrees'),
			canSelectFolders: true, canSelectFiles: false, availableFileSystems: ['file'],
		});
		assert.equal(worktreeRevision, 1, 'canceling does not save');
		selectedFolder = URI.file('/new worktrees');
		rejectRootChange = true;
		changeRoot.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(rootPath.textContent, '/worktrees');
		assert.match(rootStatus.textContent ?? '', /无法更改工作树根目录/u);
		rejectRootChange = false;
		changeRoot.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(worktreePreferences.root, URI.file('/new worktrees').fsPath);
		assert.equal(rootPath.textContent, URI.file('/new worktrees').fsPath);
		assert.equal(rootStatus.textContent, '重启 App Server 后使用新的工作树根目录。');
		selectedFolder = URI.file('/worktrees');
		changeRoot.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepEqual(folderPickerRequests.at(-1)?.defaultUri, URI.file('/new worktrees'));
		assert.equal(worktreePreferences.root, null, 'selecting the default directory clears the override');
		assert.equal(rootPath.textContent, '/worktrees');
		const limit = fields.querySelector<HTMLInputElement>('input[aria-label="保留的工作树数量"]')!;
		assert.equal(limit.value, '15');
		limit.value = '9';
		limit.dispatchEvent(new window.Event('change', { bubbles: true }));
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(worktreePreferences.keepCount, 9);
		assert.equal(worktreePanel.querySelector('.ash-sessions-management-list'), null);
		assert.doesNotMatch(worktreePanel.textContent ?? '', /archived-checkout/u);
		await preferences.openSettings({ query: '@id:chat.agentHost.runWorktreeCreatedTasks' });
		assert.ok(setupTasks());
		setupTasks()!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		await preferences.openSettings({ section: 'general' });
		await preferences.openSettings({ section: 'worktrees' });
		assert.equal(setupTasks()?.checked, false);
		await preferences.openSettings({ section: 'storage' });
		management.querySelector<HTMLButtonElement>('button[aria-label="管理已归档内容"]')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(categoryButton('archived-chats').textContent, '已归档');
		assert.equal(categoryButton('archived-chats').getAttribute('aria-current'), 'page');
		assert.equal(window.document.activeElement?.textContent, '已归档');
		assert.ok(settingsToolbar().querySelector('button[aria-label="更多操作"]'));
		assert.equal(settingsPage()?.querySelector('[aria-label="取消归档 Archived Chat fixture"]')?.textContent, '取消归档');
		await preferences.openSettings({ query: '@id:window.startupWindow' });
		assert.equal(settingsPage()?.querySelector(startupWindow)?.getAttribute('aria-label'), '启动窗口');
		await preferences.openSettings({ query: '@id:sessions.artifacts.storageLocation' });
		assert.equal(settingsPage()?.querySelector('[data-settings-tree-item-id="sessions.artifacts.storageLocation"] .ash-configuration-setting-title')?.textContent, 'Artifact 存储位置');
		await preferences.openSettings({ query: `@id:${projectFilesItemId}` });
		assert.equal(settingsPage()?.querySelector(projectFilesItem)?.querySelector('.ash-configuration-setting-title')?.textContent, '项目文件副本');
		await preferences.openSettings({ section: 'general' });
		categoryButton('archived-chats').focus();
		categoryButton('archived-chats').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
		assert.equal(window.document.activeElement, categoryButton('general'));
		window.document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
		assert.equal(window.document.activeElement, categoryButton('profile'));
		assert.equal(categoryButton('profile').textContent, '个人资料');
		window.document.activeElement?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
		assert.equal(window.document.activeElement, categoryButton('appearance'));
		await preferences.openSettings({ section: 'memory' });
		assert.equal(categoryButton('memory').textContent, '你的 Ash');
		await new Promise(resolve => setTimeout(resolve, 0));
		const memory = window.document.querySelector('.ash-sessions-settings-page .ash-memories')!;
		assert.equal(memory.querySelectorAll('.ash-configuration-toggle-setting > .ash-switch').length, 2);
		assert.ok(memory.querySelector('.ash-settings-card > .ash-configuration-setting > button[aria-label="管理指令"]'));
		assert.ok(memory.querySelector('.ash-settings-card > .ash-configuration-setting > button[aria-label="管理 AGENTS.md"]'));
		assert.ok(memory.querySelector('.ash-configuration-setting .ash-select-box-field [role="combobox"][aria-label="聊天上下文"]'));
		assert.equal(settingsPage()?.querySelector('[data-settings-tree-item-id="memory.chat.enabled"] input[aria-label="聊天记忆"]')?.getAttribute('aria-checked'), 'true');
		assert.equal(settingsPage()?.querySelector('[data-settings-tree-item-id="memory.code.enabled"] input[aria-label="代码记忆"]')?.getAttribute('aria-checked'), 'false');
		settingsPage()?.querySelector<HTMLInputElement>('[data-settings-tree-item-id="memory.code.enabled"] input')!.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.deepEqual(modelMemoryEnabled, { chat: true, code: true });
		assert.equal(settingsPage()?.querySelector('[data-settings-tree-item-id="memory.code.enabled"] input')?.getAttribute('aria-checked'), 'true');
		assert.equal(memory.querySelector('input[role="switch"][aria-label="使用已保存的记忆"]')?.getAttribute('aria-checked'), 'false');
		const manage = memory.querySelector<HTMLButtonElement>('button[aria-label="管理已保存的记忆"]')!;
		assert.equal(manage.textContent, '管理');
		assert.equal(manage.getAttribute('aria-expanded'), 'false');
		manage.click();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(manage.getAttribute('aria-expanded'), 'true');
		const manager = window.document.getElementById(manage.getAttribute('aria-controls')!)!;
		assert.match(manager.textContent ?? '', /主题.*选择记忆范围/u);
		await preferences.openSettings({ section: 'connections' });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.match(window.document.querySelector('[data-settings-tree-group-id="sessions.account.connections"]')?.textContent ?? '', /服务账号/u);
		assert.equal(connectionButton('chatgpt-subscription'), null);
		await preferences.openSettings({ section: 'models' });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(settingsToolbar().querySelector('[role="tablist"]'), null);
		assert.ok(modelActions().textContent?.includes('测试模型'));
		await preferences.openSettings({ section: 'chat-usage' });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(categoryButton('chat-usage').textContent, '订阅');
		assert.match(usage('openai').textContent ?? '', /剩余 63%.*已用 37%/u);
		assert.match(usage('kimi').textContent ?? '', /订阅套餐.*Free.*月度共享额度.*剩余 99.877%.*已用 0.123%.*本期结束时间.*Kimi Code.*占总额度的 0.1%/u);
		assert.match(kimiSubscription().textContent ?? '', /自动续期 Kimi 会员登录.*不会自动续费/u);
		assert.equal(modelSubscriptionButton('openai').textContent, '退出登录');
		assert.doesNotMatch(kimiSubscription().textContent ?? '', /Kimi Desktop/u);
		assert.equal(modelSubscriptionButton('kimi').getAttribute('aria-label'), '退出登录：Kimi');
		assert.equal(modelSubscriptionButton('kimi').textContent, '退出登录');
		assert.equal(modelSubscriptionButton('kimi').closest('[hidden]'), null);
		assert.equal(connection('models.subscriptions.kimi-desktop'), null);

		await closeSettings();
	} finally {
		resetNlsResolver();
	}
	await preferences.openSettings({ section: 'api-keys' });
	await new Promise<void>(resolve => setImmediate(resolve));
	confirmProviderDeletion = true;
	removeProvider();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(customProviders.has(created.id), false);
	assert.equal(customKeys.has(created.id), false);
	assert.equal(providerRow(), null);
	const savedKey = connection('api-keys.key.openai')!.querySelector<HTMLInputElement>('input[type="password"]')!;
	savedKey.focus();
	savedKey.value = '';
	savedKey.dispatchEvent(new window.Event('input', { bubbles: true }));
	savedKey.blur();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(removedKeys, ['openai']);
	assert.equal(connection('api-keys.key.openai'), null);
	await chooseProvider(availableProviders, 'Kimi');
	assert.ok(connection('api-keys.key.kimi'));
	await closeSettings();

	await preferences.openSettings({ section: 'general' });
	await closeSettings();
	await preferences.openSettings({ section: 'storage' });
	assert.equal(categoryButton('general').getAttribute('aria-current'), 'page');
	assert.equal(settingsToolbar().querySelector('h1')?.textContent, 'Storage');
	await closeSettings();
	const revealsBeforeRestore = editorReveals;
	await preferences.openSettings({ section: 'memory' });
	assert.ok(settingsPage()?.querySelector('.ash-sessions-settings-page .ash-memories'));
	assert.equal(window.document.querySelectorAll('.ash-memories').length, 1);
	assert.equal(editorReveals, revealsBeforeRestore, 'memory management preserves the current document layout');
	const manageDefaults = settingsPage()!.querySelector<HTMLButtonElement>('button[aria-label="Manage Code session defaults"]')!;
	manageDefaults.focus();
	manageDefaults.click();
	await new Promise(resolve => setImmediate(resolve));
	const defaultsDialog = window.document.querySelector<HTMLDialogElement>('dialog.ash-settings-form-dialog[open]')!;
	assert.ok(defaultsDialog);
	assert.equal(defaultsDialog.querySelector('.ash-settings-tree'), null);
	const defaultModel = defaultsDialog.querySelector<HTMLButtonElement>('[aria-haspopup="menu"][aria-label^="Personal default model"]')!;
	defaultModel.click();
	const modelOption = [...window.document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(option => option.textContent?.includes('GPT Test'));
	assert.ok(modelOption);
	modelOption.click();
	const saveDefaults = [...defaultsDialog.querySelectorAll('button')].find(button => button.textContent === 'Save')!;
	assert.equal(saveDefaults.disabled, false);
	[...defaultsDialog.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!.click();
	assert.equal(discardPrompts, 1);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(defaultsDialog.open, true);
	saveDefaults.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(defaultsDialog.isConnected, false);
	assert.equal(window.document.activeElement, manageDefaults);
	await closeSettings();
	await preferences.openSettings({ section: 'execution-trace' });
	await new Promise(resolve => setImmediate(resolve));
	const traceRow = () => settingsPage()!.querySelector<HTMLButtonElement>('[data-settings-tree-item-id="chatDebug.session.trace-1"] button')!;
	assert.equal(traceRow().getAttribute('aria-label'), 'Show Agent Debug Logs for Review changes');
	assert.equal(settingsPage()!.querySelector('details.ash-settings-section-disclosure'), null);
	await preferences.openSettings({ section: 'general' });
	await preferences.openSettings({ query: '@id:chatDebug.session.trace-1' });
	assert.ok(traceRow());
	await preferences.openSettings({ section: 'execution-trace' });
	traceRow().click();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(traceRequests, [{ sessionId: 'trace-1' }]);
	assert.equal(editorReveals, revealsBeforeRestore);
	await preferences.openSettings({ section: 'archived-chats' });
	const archivePanel = () => window.document.querySelector<HTMLElement>('[data-settings-tree-group-id="archived-chats.section.settings"]')!;
	const archivedChatNode = '[data-settings-tree-item-id="archivedChats.local.archived-chat"]';
	const [sessionsArchiveTab, projectsArchiveTab] = archivePanel().querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="Archived content"] [role="tab"]');
	assert.deepEqual([sessionsArchiveTab.textContent, projectsArchiveTab.textContent], ['Sessions', 'Projects']);
	const collectionPanel = window.document.getElementById(projectsArchiveTab.getAttribute('aria-controls')!)!;
	assert.equal(collectionPanel.getAttribute('aria-labelledby'), sessionsArchiveTab.id);
	const tabPanel = archivePanel();
	assert.ok(archivePanel().querySelector(archivedChatNode));
	await preferences.openSettings({ query: '@id:archivedChats.local.archived-chat' });
	assert.equal(window.document.querySelectorAll('.ash-sessions-settings-content-tree [data-settings-tree-item-id]').length, 1);
	assert.ok(window.document.querySelector(archivedChatNode));
	await preferences.openSettings({ section: 'archived-chats' });
	assert.match(archivePanel().textContent ?? '', /Archived Chat fixture/u);
	assert.doesNotMatch(archivePanel().textContent ?? '', /Archived Code fixture|Standalone Code fixture/u);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.doesNotMatch(tabPanel.textContent ?? '', /First Code project/u);
	contextKeys.setContext(AgentWindowModeContext.key, 'code');
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(reviewIcon(), 'code-review');
	assert.equal(tabPanel.querySelector(archivedChatNode), null);
	assert.match(tabPanel.querySelector('[data-settings-tree-group-id="archivedChats.project.ash.code-a"]')?.textContent ?? '', /First Code project.*Archived Code fixture/u);
	assert.match(tabPanel.querySelector('[data-settings-tree-group-id="archivedChats.unassigned"]')?.textContent ?? '', /No project.*Standalone Code fixture/u);
	assert.ok(tabPanel.querySelector('[data-settings-tree-item-id="archivedChats.loadMore"]')?.hasAttribute('hidden'));
	projectsArchiveTab.click();
	assert.equal(collectionPanel.getAttribute('aria-labelledby'), projectsArchiveTab.id);
	assert.ok(collectionPanel.querySelector('[aria-label="Restore project Archived Code project"]'));
	contextKeys.setContext(AgentWindowModeContext.key, 'chat');
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(reviewIcon(), 'comment-session');
	assert.equal(collectionPanel.querySelector('[aria-label="Restore project Archived Code project"]'), null);
	assert.doesNotMatch(collectionPanel.textContent ?? '', /Archived Code fixture/u);
	assert.ok(settingsToolbar().querySelector('[aria-label="More actions"]')?.closest('[hidden]'));
	sessionsArchiveTab.click();
	archivePanel().querySelector<HTMLButtonElement>('[aria-label="Unarchive Archived Chat fixture"]')!.click();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(restored, ['archived-chat']);
	assert.equal(editorReveals, revealsBeforeRestore, 'restoring a chat preserves the underlying workspace');
	archived.push({ sessionId: 'other-chat', windowMode: 'chat', title: 'Other archived chat', status: 'archived' });
	contextKeys.setContext(AgentWindowModeContext.key, 'code');
	await new Promise<void>(resolve => setImmediate(resolve));
	const deleteArchive = archivePanel().querySelector<HTMLButtonElement>('[aria-label="Delete Archived Code fixture"]')!;
	assert.ok(deleteArchive.classList.contains('ash-button-danger'));
	deleteArchive.click();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(deleted, ['archived-code']);
	const deleteAllArchived = async (label: string) => {
		const trigger = settingsToolbar().querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
		assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
		trigger.click();
		const item = [...window.document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === label)!;
		assert.ok(item.classList.contains('ash-menu-destructive-action'));
		item.click();
		await new Promise<void>(resolve => setImmediate(resolve));
	};
	await deleteAllArchived('Delete all sessions');
	assert.deepEqual(archiveConfirmations, ['Delete all archived sessions?']);
	assert.deepEqual(bulkLocalRemoved, []);
	assert.deepEqual(deletedArtifacts, []);
	confirmArchiveDeletion = true;
	await deleteAllArchived('Delete all sessions');
	assert.deepEqual(bulkLocalRemoved, ['standalone-code']);
	assert.deepEqual(deletedArtifacts, ['standalone-code']);
	assert.equal(tabPanel.querySelector('[role="status"]')?.textContent, 'No archived sessions');
	archiveScope.set('First account archive', undefined);
	assert.doesNotMatch(archivePanel().textContent ?? '', /First account archive|Other archived chat/u);
	contextKeys.setContext(AgentWindowModeContext.key, 'chat');
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.match(archivePanel().textContent ?? '', /Other archived chat/u);
	assert.match(archivePanel().textContent ?? '', /First account archive/u);
	const more = [...archivePanel().querySelectorAll('button')].find(button => button.textContent === 'Load more');
	assert.ok(more && !more.hidden && !more.disabled);
	more.click();
	archiveScope.set('Second account archive', undefined);
	assert.equal(pagingSignal?.aborted, true);
	await archivedPage.complete({ entries: [archiveEntry('Late result from first account')] });
	assert.match(archivePanel().textContent ?? '', /Second account archive/u);
	assert.doesNotMatch(archivePanel().textContent ?? '', /First account archive|Late result from first account/u);
	archiveScope.set('Bulk account archive', undefined);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(tabPanel.querySelector('[data-settings-tree-group-id="archivedChats.project.external.remote-project"]')?.textContent ?? '', /Remote project.*remote-first/u);
	await deleteAllArchived('Delete all sessions');
	assert.equal(archiveConfirmations.at(-1), 'Delete all archived sessions?');
	assert.deepEqual(bulkLocalRemoved, ['standalone-code', 'other-chat']);
	assert.deepEqual(deletedArtifacts, ['standalone-code']);
	assert.deepEqual(artifactChecks, [false, false, undefined]);
	assert.deepEqual(bulkRemoteRemoved, ['remote-first', 'remote-next']);
	assert.deepEqual(bulkRemoteOffsets, [0, 0, 1, 0]);
	assert.equal(tabPanel.querySelector('[role="status"]')?.textContent, 'No archived sessions');
	await closeSettings();
	await preferences.openSettings({ jsonEditor: true });
	assert.deepEqual(preferenceOpens, [{ user: { jsonEditor: true } }]);
	await preferences.openSettings({ section: 'general' });
	assert.equal(window.document.querySelector('[data-settings-item-id="terminal.integrated.defaultLocation"]'), null);
	await closeSettings();

	await preferences.openSettings({ section: 'environment' });
	const environmentPage = settingsPage()!;
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(environmentPage.textContent ?? '', /Agent tools/u);
	assert.match(environmentPage.textContent ?? '', /Node\.js/u);
	assert.match(environmentPage.textContent ?? '', /Python/u);
	assert.match(environmentPage.textContent ?? '', /Reinstall/u);
	assert.equal(environmentPage.querySelector('[data-settings-item-id^="sessions.terminal."]'), null);
	assert.equal(environmentPage.querySelector('[data-settings-item-id^="terminal.integrated."]'), null);
	assert.doesNotMatch(environmentPage.textContent ?? '', /Select Default Profile/u);
	await closeSettings();
	assert.deepEqual(editorOpens, []);
	assert.equal(editorReveals, 1);

	await preferences.openSettings({ section: 'appearance' });
	const editSettingMenu = openCopyMenu();
	const editSetting = [...editSettingMenu.menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === 'Edit in settings.json');
	assert.ok(editSetting, 'ordinary settings expose the shared JSON entry');
	editSetting.click();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(preferenceOpens.at(-1), { user: { jsonEditor: true, revealSetting: { key: 'accessibility.verbosity.designCanvas', edit: true } } });
	await configuration.updateValue('workbench.settings.editor', 'json');
	const callsBeforeDefaultUI = preferenceOpens.length;
	await preferences.openSettings();
	assert.ok(settingsPage(), 'Sessions defaults to UI even when IDE settings default to JSON');
	assert.equal(categoryButton('profile').getAttribute('aria-current'), 'page');
	assert.equal(settingsPage()!.querySelector('h1')?.textContent, 'Profile');
	assert.equal(preferenceOpens.length, callsBeforeDefaultUI);
	await preferences.openSettings({ query: '@id:workbench.settings.editor' });
	assert.equal(window.document.querySelector('[data-settings-item-id="workbench.settings.editor"]'), null, 'Sessions search excludes the IDE-only preference');
	await closeSettings();
	assert.equal(configuration.getValue('workbench.settings.editor'), 'json');
	await preferences.openSettings({ jsonEditor: true });
	assert.deepEqual(preferenceOpens.at(-1), { user: { jsonEditor: true } });
	assert.equal(editorReveals, 3);
	await preferences.openSettings({ jsonEditor: false });
	assert.ok(settingsPage(), 'explicit UI remains available with a JSON default');
	await closeSettings();
	beginLogin = async () => ({ type: 'browser', loginId: 'closed-login', authorizationUrl: 'https://example.invalid/auth' });
	const pendingAccountOpen = preferences.openSettings({ section: 'connections' });
	await new Promise<void>(resolve => setImmediate(resolve));
	connectionButton('github').click();
	await new Promise<void>(resolve => setImmediate(resolve));
	await closeSettings();
	await pendingAccountOpen;
	assert.ok(cancelledLogins.includes('closed-login'), 'closing Settings cancels its pending login');
	const lateStart = new DeferredPromise<AccountLoginChallenge>();
	beginLogin = () => lateStart.p;
	const lateAccountOpen = preferences.openSettings({ section: 'connections' });
	await new Promise<void>(resolve => setImmediate(resolve));
	connectionButton('github').click();
	await closeSettings();
	await lateAccountOpen;
	await lateStart.complete({ type: 'browser', loginId: 'late-login', authorizationUrl: 'https://example.invalid/auth' });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(cancelledLogins.includes('late-login'), 'a late start response cannot leave a login owned by a closed settings page');
	await preferences.openSettings({ target: 5, query: '@lang:plaintext @id:editor.fontSize' });
	assert.deepEqual(preferenceOpens.at(-1), { user: { target: 5, query: '@lang:plaintext @id:editor.fontSize', jsonEditor: false } });
	assert.equal(settingsPage(), null, 'scoped settings use the shared Workbench pane');
	assert.equal(editorReveals, 3);
	await configuration.updateValue('workbench.settings.editor', 'ui');
	await preferences.openSettings({ groupId: 7, query: '@id:editor.fontSize', jsonEditor: false });
	assert.deepEqual(preferenceOpens.at(-1), { user: { groupId: 7, query: '@id:editor.fontSize', jsonEditor: false } });
	assert.equal(editorReveals, 4, 'explicit group requests reveal the document host');
	await preferences.openSettings({ openToSide: true, query: '@id:editor.fontFamily', jsonEditor: false });
	assert.deepEqual(preferenceOpens.at(-1), { user: { openToSide: true, query: '@id:editor.fontFamily', jsonEditor: false } });
	assert.equal(editorReveals, 5);
	await preferences.openSettings({ section: 'appearance' });
	pendingHandoff = new DeferredPromise<void>();
	const handoff = services.get(IPreferencesService).openUserSettings({ jsonEditor: true });
	const reopen = services.get(IPreferencesService).openSettings({ section: 'general' });
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(preferenceOpens.at(-1), { user: { jsonEditor: true } });
	assert.equal(settingsPage(), null, 'a later open waits until the Workbench handoff finishes');
	await pendingHandoff.complete();
	await Promise.all([handoff, reopen]);
	assert.equal(categoryButton('general').getAttribute('aria-current'), 'page');
	settingsPage()!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(window.document.querySelector('dialog[open]'), null);
	assert.deepEqual(restored, ['archived-chat']);
	preferences.dispose();
	changed.dispose();
	browser.window.close();
	assert.deepEqual(unexpectedErrors, [], 'Preferences interactions must not leave a stale UI after a listener error');
});
