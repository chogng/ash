import type { SettingsPageRenderer } from '../../browser/settingsTree.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { Schemas } from '../../../../../base/common/network.js';
import { mock } from 'node:test';
import { FileUserDataProvider } from '../../../../../platform/userData/common/fileUserDataProvider.js';
import { IAgentVoiceService, NullAgentVoiceService } from '../../../../../platform/agentHost/common/agentService.js';
import '../../../agentsVoice/browser/agentsVoice.contribution.js';
import { IWorkbenchHostService } from '../../../../services/host/common/workbenchHostService.js';
import { IChatWidgetService } from '../../../chat/browser/chat.js';
import { ChatWidgetService } from '../../../chat/browser/widget/chatWidgetService.js';
import '../../../advisor/browser/advisor.contribution.js';
import '../../../search/browser/grep.contribution.js';
import { IAiSettingsSearchService } from '../../../../services/aiSettingsSearch/common/aiSettingsSearch.js';
import '../../../chat/browser/chat.shared.contribution.js';
import '../../../inlineChat/browser/inlineChat.contribution.js';
import { IBrowserPasswordService, UnavailableBrowserPasswordService } from '../../../../../platform/browserView/common/browserPasswordService.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { ScreenshotGlobalShortcutSetting } from '../../../screenshotTool/common/constants.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { resolveKeybinding } from '../../../../../base/common/keybindings.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IChatSpeechToTextService, ChatSpeechToTextService } from '../../../chat/browser/speechToText/chatSpeechToTextService.js';
import { IVoiceCodeTranscriptionClient, VoiceCodeTranscriptionClient } from '../../../chat/browser/speechToText/voiceCodeTranscriptionClient.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestConfigurationFiles } from '../../../../services/configuration/test/common/testServices.js';
import { HoverService, IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { ISecretStorageStatusService } from '../../../../../platform/secrets/common/secrets.js';
import { createTestLanguageModelToolsService } from '../../../chat/test/common/tools/testLanguageModelToolsService.js';
import type { IQuickPick, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import gitMessages from '../../../../../../../extensions/git/package.nls.json' with { type: 'json' };
import { localizeManifest } from '../../../../../platform/extensionManagement/common/extensionNls.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IMemoriesService, type Memory } from '../../../../../platform/memories/common/memoriesService.js';
import { IMemorySettingsNavigation, MemorySettingsNavigation, OPEN_MEMORIES_COMMAND_ID } from '../../../memories/browser/memorySettings.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IServerEventApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import manifest from '../../../../../../../extensions/git/package.json' with { type: 'json' };
import { readFile } from 'node:fs/promises';
import { parseExtensionManifest } from '../../../../services/extensions/common/extensionManifest.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { showConfigureHooksQuickPick } from '../../../chat/browser/promptSyntax/hookActions.js';
import { IAgentExecutionSettingsService } from '../../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IPromptsService } from '../../../chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IAccountService } from '../../../../../platform/accounts/common/accountService.js';
import { IGitHubService } from '../../../../../platform/github/common/githubService.js';
import { IAccountPolicyService } from '../../../../services/policies/common/accountPolicyService.js';
import { IManagedSettingsUpdateService } from '../../../../services/policies/common/managedSettingsUpdate.js';
import { ManagedSettingsUpdateService } from '../../../../services/policies/browser/managedSettingsUpdateService.js';
import { IGitHubConnectionService } from '../../../../services/accounts/common/gitHubConnectionService.js';
import { GitHubReviewModel, IGitHubReviewModel } from '../../../github/browser/githubReviewModel.js';
import { KeybindingTestServices } from '../../../../services/keybinding/test/browser/keybindingTestServices.js';
import { createTestLocaleService } from '../../../../services/localization/test/common/localizationTestUtils.js';
import '../../../chat/common/languageModelsConfiguration.js';
import '../../../terminal/common/terminalConfiguration.js';
import '../../../debug/browser/debug.contribution.js';
import { ILanguageModelsService } from '../../../chat/common/languageModels.js';
import type { SettingsSectionReference } from '../../browser/settingsTreeModels.js';
import { IFileTextModelService } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import { IPreferencesService, type ISetting } from '../../../../services/preferences/common/preferences.js';
import type { IRegisteredConfiguration } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService } from '../../../../../platform/dictation/common/dictation.js';
import { ISpeechService } from '../../../speech/common/speechService.js';
import { SpeechService } from '../../../speech/browser/speechService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { DialogService } from '../../../../services/dialogs/common/dialogService.js';
import { IAppServerHookApi, IAppServerSkillApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import { IExtensionManagementService } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ILanguageServerService } from '../../../../../platform/language/common/languageServerService.js';
import { Event as AshEvent } from '../../../../../base/common/event.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { createTestFileService, createTestEditorServices, createTestTextFileService } from '../../../../test/common/testEditorServices.js';
import assert from 'node:assert/strict';
import { IAgentModelsService } from '../../../../../platform/models/common/agentModels.js';
import { createDisconnectedAgentModelsService } from '../../../../../platform/models/browser/appServerAgentModels.js';
import { suiteTeardown, test } from 'mocha';
import { installEditorTestDom } from '../../../../../editor/test/browser/editorTestGlobals.js';
import { JSDOM } from 'jsdom';
import { formatNlsMessage, localize, resetNlsResolver, setNlsResolver } from '../../../../../nls.js';
import { Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import type { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import type { IContextMenuService as ContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { ILocalizationService } from '../../../../services/localization/common/localizationService.js';
import type { IChatService } from '../../../../services/chat/common/chatService.js';
import type { IAppServerRemoteAgentService } from '../../../../services/remote/common/appServerRemoteAgentService.js';
import type { RemoteAgentConnection } from '../../../../../platform/remote/common/remoteAgentApi.js';
import type { RemoteConnectionState } from '../../../../../platform/remote/common/remote.js';
import type { IWorkspaceTrustApi } from '../../../../../platform/workspace/common/workspaceTrust.js';
import type { ILanguagePackService } from '../../../../../platform/languagePacks/common/languagePacks.js';
import type {
	IDictationModelStatus,
	ILocalTranscriptionModelService as LocalTranscriptionService,
	DictationModelState as ModelState,
} from '../../../../../platform/localTranscription/common/localTranscription.js';

import { DeferredPromise } from '../../../../../base/common/async.js';
import type { HookSource } from '../../../../../platform/agentHost/common/appServerApi.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IAgentSessionService } from '../../../../../platform/agentHost/common/agentService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { IAccessibleViewService, AccessibleViewType, AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { URI } from '../../../../../base/common/uri.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const keybindingProfile = new KeybindingTestServices();
suiteTeardown(() => keybindingProfile.dispose());

const browserEnvironment = new JSDOM('<!doctype html><body></body>', {
	pretendToBeVisual: true,
});
Object.defineProperty(browserEnvironment.window.Element.prototype, 'scrollTo', {
	configurable: true,
	value() { },
});
Object.defineProperty(browserEnvironment.window.Element.prototype, 'scrollIntoView', {
	configurable: true,
	value() { },
});
const installedGlobals = installEditorTestDom(browserEnvironment, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent', 'KeyboardEvent'], {
	HTMLInputElement: browserEnvironment.window.HTMLInputElement,
	HTMLTextAreaElement: browserEnvironment.window.HTMLTextAreaElement,
	navigator: browserEnvironment.window.navigator,
});
suiteTeardown(() => {
	installedGlobals.dispose();
	browserEnvironment.window.close();
});

const { h } = await import('../../../../../base/browser/dom.js');
const { Emitter, Event } = await import('../../../../../base/common/event.js');
const { DisposableStore, toDisposable } = await import('../../../../../base/common/lifecycle.js');
const { ConfigurationRegistry, ConfigurationScope, Extensions: ConfigurationExtensions } = await import('../../../../../platform/configuration/common/configurationRegistry.js');
const { IClipboardService: ClipboardServiceId } = await import('../../../../../platform/clipboard/common/clipboardService.js');
const { IConfigurationService: ConfigurationServiceId } = await import('../../../../../platform/configuration/common/configuration.js');
const { IContextMenuService } = await import('../../../../../platform/contextview/browser/contextView.js');
const { IContextViewService } = await import('../../../../../platform/contextview/browser/contextView.js');
const { BrowserContextViewService } = await import('../../../../../platform/contextview/browser/contextViewService.js');
const { InstantiationService } = await import('../../../../../platform/instantiation/common/instantiationService.js');
const { IExtensionService } = await import('../../../../services/extensions/common/extensionService.js');
const { TestExtensionService } = await import('../../../../test/common/testExtensionServices.js');
const { ContextKeyService, IContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
const { Registry } = await import('../../../../../platform/registry/common/platform.js');
const { darkColorTheme } = await import('../../../../../platform/theme/common/colorTheme.js');
const { AccessibilityConfiguration } = await import('../../../../../platform/accessibility/common/accessibility.js');
const { HoverConfiguration } = await import('../../../../../platform/hover/common/hoverService.js');
const { SashConfiguration } = await import('../../../sash/common/sash.js');
const { DictationConfiguration } = await import('../../../chat/common/constants.js');
const { WorkbenchConfiguration } = await import('../../../../common/configuration.js');
const { isMacintosh, isWeb, isWindows } = await import('../../../../../base/common/platform.js');
const workbenchStyleSettings = [
	WorkbenchConfiguration.modernUI, WorkbenchConfiguration.modernUIDensity, WorkbenchConfiguration.modernUIUppercaseViewHeaders,
	...(isMacintosh || (isWindows && !isWeb) ? [WorkbenchConfiguration.fontAliasing] : []),
	...(!isWeb ? [WorkbenchConfiguration.modernUIFrostedGlass, WorkbenchConfiguration.modernUIFrostedGlassOpacity] : []),
];
const { SessionsConfiguration } = await import('../../../../services/sessions/common/configuration.js');
const { WorkbenchThemesRegistry } = await import('../../../../common/theme.js');
const { CodeEditorConfiguration } = await import('../../../codeEditor/common/editorConfiguration.js');
const { EDITOR_FONT_DEFAULTS } = await import('../../../../../editor/common/config/fontInfo.js');
const { ContentSearchConfiguration } = await import('../../../search/common/searchConfiguration.js');
const GitConfiguration = {
	autofetch: 'git.autofetch',
	autofetchPeriod: 'git.autofetchPeriod',
	rebaseWhenSync: 'git.rebaseWhenSync',
};
await import('../../../scm/browser/scm.contribution.js');
await import('../../../../../platform/update/common/update.config.contribution.js');
await import('../../../../../platform/meteredConnection/common/meteredConnection.config.contribution.js');
await import('../../../chat/browser/aiCustomization/customizationMarketplace.contribution.js');
await import('../../../mediaPreview/browser/mediaPreview.contribution.js');

const { IChatService: ChatServiceId } = await import('../../../../services/chat/common/chatService.js');
await import('../../../../services/chat/common/modelCatalog.js');
const { IContentSearchConfigurationService } = await import('../../../../../platform/search/common/search.js');
const { INetworkDiagnosticsService } = await import('../../../../../platform/networkDiagnostics/common/networkDiagnosticsService.js');
const { IAgentCapabilitiesService } = await import('../../../../../platform/agentCapabilities/common/agentCapabilitiesService.js');
const { ILanguageModelToolsService } = await import('../../../chat/common/tools/languageModelToolsService.js');
const { ITraceSettingsService } = await import('../../../../../platform/trace/common/traceSettingsService.js');
const { IFileDialogService } = await import('../../../../../platform/dialogs/common/dialogs.js');
const { IAppServerRemoteAgentService: RemoteAgentServiceId } = await import('../../../../services/remote/common/appServerRemoteAgentService.js');
const { IWorkspaceTrustApi: WorkspaceTrustApiId } = await import('../../../../../platform/workspace/common/workspaceTrust.js');
const configurationRegistry = Registry.as<InstanceType<typeof ConfigurationRegistry>>(ConfigurationExtensions.Configuration);
configurationRegistry.updateConfigurations({
	add: [
		...parseExtensionManifest(
			JSON.stringify(manifest).replace(/%([^%]+)%/g, (match, key) => (gitMessages as Record<string, string>)[key] ?? match),
			{ id: 'ash.git', name: 'git', publisher: 'ash', version: '0.1.0' },
		).contributes.configuration,
	],
	remove: [],
});
await import('../../../screenshotTool/browser/screenshotToolConfiguration.js');
await import('../../../screenshotTool/browser/screenshotTool.contribution.js');
await import('../../../browserView/browser/browserView.contribution.js');
await import('../../../comments/browser/comments.contribution.js');
const { EditorPart } = await import('../../../../browser/parts/editor/editorPart.js');
const { EditorPaneRegistry, EditorPanes } = await import('../../../../browser/editor.js');
const { SettingsSearchQuery, SettingsTreeModel } = await import('../../browser/settingsTreeModels.js');
await import('../../browser/preferencesActions.js');
await import('../../../chat/browser/chatManagement/chatManagement.contribution.js');
const { EditorPaneMatch } = await import('../../../../browser/parts/editor/editorPane.js');
await import('../../../../browser/actions/layoutActions.js');
await import('../../../extensions/browser/extensions.contribution.js');
await import('../../../chat/browser/aiCustomization/customizationMarketplace.contribution.js');
await import('../../../../../platform/update/common/update.config.contribution.js');
await import('../../../../../platform/meteredConnection/common/meteredConnection.config.contribution.js');
await import('../../../canvases/electron-browser/canvases.contribution.js');
const { createSettingsLayout, settingsRootNodes, SettingsCategories, SettingsLayout } = await import('../../browser/settingsLayout.js');

// The canonical module above captures English. Chinese metadata tests need the
// same NLS-before-import order used by a fresh production window.
async function loadChineseSettingsLayout(): Promise<typeof import('../../browser/settingsLayout.js')> {
	return await import(new URL('../../browser/settingsLayout.js?locale=zh-CN', import.meta.url).href);
}
const { TOCTreeModel } = await import('../../browser/tocTree.js');
const { SettingsEditorId } = await import('../../browser/settingsEditor.js');
await import('../../../chat/browser/aiCustomization/aiCustomizationManagement.contribution.js');
const { AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID } = await import('../../../chat/browser/aiCustomization/aiCustomizationManagement.js');
const { ILocalTranscriptionService, ILocalTranscriptionModelService, DictationModelState } = await import('../../../../../platform/localTranscription/common/localTranscription.js');
const { NullLocalTranscriptionService } = await import('../../../../services/localTranscription/browser/localTranscriptionService.js');
const { languageModelSettings } = await import('../../../chat/browser/chatManagement/chatManagement.contribution.js');
const { createContributedSettingsSection, SettingsRenderer, SettingsTree } = await import('../../browser/settingsTree.js');
const { localDictationModelsSection } = await import('../../browser/preferences.contribution.js');
const { PreferencesService } = await import('../../../../services/preferences/browser/preferencesService.js');
const { EditorService } = await import('../../../../services/editor/browser/editorService.js');
const { ILocalizationService: LocalizationServiceId } = await import('../../../../services/localization/common/localizationService.js');
const { createSettingWidget: instantiateSettingWidget } = await import('../../browser/settingsWidgets.js');
const { DefaultSettings, SettingsEditorModel } = await import('../../../../services/preferences/common/preferencesModels.js');
const { TestConfigurationService: WorkspaceService } = await import('../../../../services/configuration/test/common/testServices.js');
const { productLanguagePackCatalogs } = await import('../../../../services/localization/common/localizationCatalogs.js');
const { ILanguagePackService: LanguagePackServiceId } = await import('../../../../../platform/languagePacks/common/languagePacks.js');
const { ILocaleService, LocalizationConfiguration } = await import('../../../../services/localization/common/locale.js');
const { WorkbenchLocaleService } = await import('../../../../services/localization/browser/localeService.js');
const { WorkbenchLocalizationService } = await import('../../../../services/localization/browser/workbenchLocalizationService.js');
const { StartupEditorConfigurationKey } = await import('../../../welcomeGettingStarted/browser/startupPage.js');
await import('../../../welcomeGettingStarted/browser/gettingStarted.contribution.js');
await import('../../../../browser/workbench.contribution.js');
await import('../../../quickaccess/browser/quickAccess.contribution.js');
await import('../../../language/browser/languageServers.contribution.js');
await import('../../../../electron-browser/desktop.contribution.js');
await import('../../../externalUriOpener/common/externalUriOpener.contribution.js');

const localizationService: ILocalizationService = {
	_serviceBrand: undefined,
	whenReady: Promise.resolve(),
	translate: (_bundle, _key, fallback) => fallback,
};

function sandboxReportText(model: import('../../browser/preferences.contribution.js').SandboxDiagnosticsModel): string {
	const report = model.fields.find(field => field.kind === 'report');
	return report?.blocks.flatMap(block => block.kind === 'list' ? block.rows.map(row => row.text) : [block.text]).join('\n') ?? '';
}

test('Sandbox diagnostics localize Chinese readiness and preserve backend reasons as text', async () => {
	const { SandboxDiagnosticsModel } = await import('../../browser/preferences.contribution.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	using panel = new SandboxDiagnosticsModel(
		{
			_serviceBrand: undefined,
			isAvailable: true,
			onDidChange: Event.None,
			read: async () => ({
				localProcessSandboxConfigured: true,
				sandboxBackends: ['mxc'],
				directoryGrantsReadable: false,
				sandboxPolicy: {
					profile: '<profile>',
					fileSystem: 'readOnly',
					network: 'managed',
					hostRead: 'grantedRoots',
					managedConstraints: true,
					pathRuleCount: 2,
				},
				sandboxDiagnostics: [
					{
						backend: 'mxc',
						network: 'managed',
						readiness: { type: 'unsupported', reason: '<script>diagnostic</script>' },
					},
				],
			}),
		},
		{ _serviceBrand: undefined, onDidChangeConnectionState: Event.None, onDidChangeConnection: Event.None } as IAppServerRemoteAgentService,
		{ _serviceBrand: undefined, onDidChangeTrust: Event.None } as IWorkspaceTrustApi,
		{
			_serviceBrand: undefined,
			whenReady: Promise.resolve(),
			translate: (bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters),
		},
	);
	panel.setVisible(true);
	await nextTurn();
	const report = sandboxReportText(panel);
	assert.match(report, /mxc · 受管网络 · 不支持此策略: <script>diagnostic<\/script>/);
	assert.match(report, /当前文件策略和隔离模型/);
	assert.match(report, /当前后端命令策略：<profile>；文件：只读/);
	assert.match(report, /管理员宿主约束/);
});

test('Sandbox diagnostics refresh after runtime installation and stop reading when hidden or disposed', async () => {
	const { SandboxDiagnosticsModel } = await import('../../browser/preferences.contribution.js');
	using changed = new Emitter<void>();
	let installed = false;
	let reads = 0;
	const panel = new SandboxDiagnosticsModel(
		{
			_serviceBrand: undefined,
			isAvailable: true,
			onDidChange: changed.event,
			read: async () => {
				reads++;
				return {
					localProcessSandboxConfigured: true,
					sandboxBackends: [],
					directoryGrantsReadable: false,
					sandboxDiagnostics: [],
					sandboxPolicy: {
						profile: 'command-defaults',
						fileSystem: installed ? 'readOnly' : 'directoryWrite',
						network: 'denied',
						hostRead: 'host',
						managedConstraints: false,
						pathRuleCount: 0,
					},
				};
			},
		},
		{ _serviceBrand: undefined, onDidChangeConnectionState: Event.None, onDidChangeConnection: Event.None } as IAppServerRemoteAgentService,
		{ _serviceBrand: undefined, onDidChangeTrust: Event.None } as IWorkspaceTrustApi,
		{
			_serviceBrand: undefined,
			whenReady: Promise.resolve(),
			translate: (_bundle, _key, fallback, parameters) => formatNlsMessage(fallback, parameters),
		},
	);
	try {
		panel.setVisible(true);
		await nextTurn();
		assert.match(sandboxReportText(panel), /files: Write in authorized directories/);
		installed = true;
		changed.fire();
		await nextTurn();
		assert.match(sandboxReportText(panel), /files: Read only/);
		panel.setVisible(false);
		const before = reads;
		changed.fire();
		await nextTurn();
		assert.equal(reads, before);
		panel.dispose();
		changed.fire();
		await nextTurn();
		assert.equal(reads, before);
	} finally {
		panel.dispose();
	}
});

test('developer command opens a grouped read-only tool snapshot outside ordinary settings', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using reset = toDisposable(resetNlsResolver);
	using tools = createTestLanguageModelToolsService({
		isAvailable: true,
		read: async () => ({
			sourceGroups: [],
			tools: [
				{
					name: 'read_file',
					category: 'read',
					description: 'Read files',
					source: 'local',
					sourceDetails: ['ash-app-server'],
					exposure: 'direct',
					authority: 'directoryRead',
				},
			],
		}),
	});
	const opened: import('../../../../common/editor.js').IResourceEditorInput[] = [];
	const command = CommandsRegistry.getCommand('workbench.action.chat.showToolCatalog');
	assert.ok(command);
	await command({
		get: (id: unknown) =>
			id === ILanguageModelToolsService
				? tools
				: {
					openEditor: async (input: import('../../../../common/editor.js').IResourceEditorInput) => {
						opened.push(input);
					},
				},
	} as unknown as import('../../../../../platform/instantiation/common/instantiation.js').ServicesAccessor);
	assert.equal(opened[0].readOnly, true);
	assert.equal(opened[0].resource.scheme, 'ash-tool-catalog');
	assert.equal(opened[0].label, 'Agent 工具目录');
	assert.match(JSON.parse(opened[0].initialText!).note, /已注册工具目录的只读快照/);
	assert.equal(JSON.parse(opened[0].initialText!).categories.read[0].id, 'read_file');
	const { matchCodeEditor } = await import('../../../codeEditor/browser/codeEditorInput.js');
	const { EditorPaneMatch } = await import('../../../../browser/parts/editor/editorPane.js');
	assert.equal(matchCodeEditor(opened[0]), EditorPaneMatch.Default);
	using services = createTestEditorServices();
	using model = await services.get(IFileTextModelService).acquire(opened[0], new AbortController().signal);
	assert.equal(model.model.getText(), opened[0].initialText);

	assert.ok(SettingsCategories.some(category => category.id === 'chat-tools'));
});

test('Chinese Grep settings explain indexed Grep in the control and accessibility help', async () => {
	using resources = new DisposableStore();
	const { GrepSettingsModel } = await import('../../../search/browser/grepSettingsModel.js');
	const { ManagementFormRenderer } = await import('../../browser/settingsTree.js');
	const { ContextKeyService, IContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	resources.add(toDisposable(resetNlsResolver));
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const services = resources.add(new InstantiationService());
	services.registerInstance(ConfigurationServiceId, resources.add(new WorkspaceService()));
	services.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(root)));
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } });
	services.registerInstance(RemoteAgentServiceId, {
		_serviceBrand: undefined,
		connectionState: 'connected',
		onDidChangeConnectionState: Event.None,
		onDidChangeConnection: Event.None,
	} as IAppServerRemoteAgentService);
	services.registerInstance(IContentSearchConfigurationService, {
		_serviceBrand: undefined,
		onDidChangeConfig: Event.None,
		read: async () => ({ revision: 1, engine: 'tgrep' }),
		configure: async () => { },
	});
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		show: () => true,
		getOpenAriaHint: () => undefined,
		disableHint: async () => { },
		showAccessibleViewHelp: () => { },
		dispose() { },
		[Symbol.dispose]() { },
	});
	const content = resources.add(
		services.createInstance(
			ManagementFormRenderer,
			root,
			resources.add(services.createInstance(GrepSettingsModel)),
			AccessibleViewProviderId.ContentSearchSettings,
			AccessibilityVerbositySettingId.ContentSearchSettings,
		),
	);
	const item = content.getNodes()[0].element;
	assert.ok(item.kind === 'item' && 'rendererId' in item.value);
	root.append(content.renderItem(item.value));
	content.setVisible(true);
	await nextTurn();
	const engine = root.querySelector<HTMLInputElement>('[role="switch"]')!;
	assert.equal(engine.getAttribute('aria-label'), '为 Grep 启用仓库索引');
	assert.equal(engine.checked, true);
	const description = engine.getAttribute('aria-describedby')!;
	assert.equal(root.ownerDocument.getElementById(description)?.textContent, '自动为仓库建立索引，加速 Grep 搜索。索引数据均存储在本地。');
	engine.focus();
	const help = AccessibleViewRegistry.getImplementations()
		.find(provider => provider.name.startsWith('settingsSection-') && provider.type === AccessibleViewType.Help)
		?.getProvider(services);
	assert.ok(help);
	resources.add(help);
	assert.match(help.provideContent(), /打开有搜索权限的仓库后，Ash 会在后台准备索引/);
	assert.match(help.provideContent(), /按空格键切换仓库索引/);
});

test('Grep settings discard retired reads and save through the current backend revision', async () => {
	using resources = new DisposableStore();
	const { GrepSettingsModel } = await import('../../../search/browser/grepSettingsModel.js');
	const changes = resources.add(new Emitter<void>());
	const connections = resources.add(new Emitter<void>());
	const reads: DeferredPromise<{ revision: number; engine: 'tgrep' | 'ripgrep'; }>[] = [];
	const writes: [string, number][] = [];
	const model = resources.add(
		new GrepSettingsModel(
			{
				_serviceBrand: undefined,
				onDidChangeConfig: changes.event,
				read: () => {
					const read = new DeferredPromise<{ revision: number; engine: 'tgrep' | 'ripgrep'; }>();
					reads.push(read);
					return read.p;
				},
				configure: async (engine, revision) => {
					writes.push([engine, revision]);
				},
			},
			{
				connectionState: 'connected',
				onDidChangeConnection: connections.event,
				onDidChangeConnectionState: Event.None,
			} as unknown as IAppServerRemoteAgentService,
		),
	);
	const engine = () => model.fields.filter(field => field.kind === 'boolean').find(field => field.id === 'grep')!;
	model.setVisible(true);
	connections.fire();
	await reads[1].complete({ revision: 8, engine: 'ripgrep' });
	await nextTurn();
	await reads[0].complete({ revision: 1, engine: 'tgrep' });
	await nextTurn();
	assert.equal(engine().value, false);
	engine().setValue(true);
	await nextTurn();
	assert.deepEqual(writes, [['tgrep', 8]]);
	model.setVisible(false);
	await reads[2].complete({ revision: 9, engine: 'ripgrep' });
	await nextTurn();
	assert.equal(engine().value, false);
	model.setVisible(true);
	await reads[3].complete({ revision: 10, engine: 'ripgrep' });
	await nextTurn();
	changes.fire();
	await reads[4].complete({ revision: 11, engine: 'tgrep' });
	await nextTurn();
	assert.equal(engine().value, true);
	changes.fire();
	model.dispose();
	await reads[5].complete({ revision: 12, engine: 'ripgrep' });
	await nextTurn();
	assert.equal(engine().value, true);
});

test('Settings maturity filters compose with text, identifiers and modified settings without changing values', () => {
	using tree = new SettingsTreeModel<boolean>(id => id === 'test.preview');
	tree.setChildren([
		{
			element: { kind: 'group', id: 'maturity', title: 'Maturity', description: '' },
			children: [
				{
					element: {
						kind: 'item',
						id: 'test.experimental',
						title: 'Browser alpha',
						description: '',
						tags: ['experimental', 'browser'],
						value: true,
					},
				},
				{
					element: {
						kind: 'item',
						id: 'test.preview',
						title: 'Browser preview',
						description: '',
						tags: ['preview'],
						value: false,
					},
				},
				{
					element: {
						kind: 'item',
						id: 'test.stable',
						title: 'Browser stable',
						description: '',
						value: false,
					},
				},
			],
		},
	]);
	for (const [query, ids] of [
		['@tag:experimental browser', ['test.experimental']],
		['@TAG:EXPERIMENTAL @tag:browser', ['test.experimental']],
		['@tag:preview @modified @id:test.*', ['test.preview']],
		['@stable browser', ['test.stable']],
		['@stable @tag:experimental', []],
	] as const) {
		tree.setQuery(query);
		assert.deepEqual(
			tree.visibleItems.map(item => item.id),
			ids,
		);
		assert.equal(new SettingsSearchQuery(query).isEmpty, false);
	}
	tree.setQuery('');
	assert.deepEqual(
		tree.visibleItems.map(item => item.value),
		[true, false, false],
	);
});

test('Welcome illustration is discoverable in startup settings', () => {
	const defaults = new DefaultSettings();
	const setting = defaults.get('chat.welcomePage.agentsWindowGraphic');
	assert.equal(setting.valueType, 'select');
	assert.equal(setting.configuration.defaultValue, 'auto');
	assert.equal(findSettingCategory(createSettingsLayout(defaults.all), setting.id), 'startup');
});

test('DefaultSettings projects only Configuration Registry metadata', () => {
	const registry = new ConfigurationRegistry();
	const tags = ['experimental'];
	const visible = registry.registerConfiguration({
		key: 'editor.test.enabled',
		tags,
		defaultValue: true,
		parse: value => {
			if (typeof value !== 'boolean') throw new TypeError('Expected a boolean');
			return value;
		},
		setting: {
			valueType: 'boolean',
			title: 'Test setting',
			description: 'A registered test setting.',
		},
	});
	registry.registerConfiguration({
		key: 'internal.test.state',
		defaultValue: 'hidden',
		parse: value => String(value),
	});
	registry.registerConfiguration({
		key: 'editor.test.patterns',
		defaultValue: { '*.source': '${capture}.output' },
		parse: value => value as Record<string, string>,
		setting: {
			valueType: 'stringMap',
			title: 'Test patterns',
			description: 'Maps parent patterns to child patterns.',
			keyLabel: 'Parent',
			valueLabel: 'Children',
			addLabel: 'Add',
			removeLabel: 'Remove',
			incompleteMessage: 'Complete both fields.',
			duplicateMessage: 'Duplicate parent.',
		},
	});

	const defaults = new DefaultSettings(registry);
	tags.push('preview');
	assert.deepEqual(defaults.get(visible).tags, ['experimental']);
	assert.deepEqual(
		defaults.all.map(setting => setting.id),
		['editor.test.enabled', 'editor.test.patterns'],
	);
	assert.equal(defaults.get(visible).valueType, 'boolean');
	assert.equal(defaults.get('editor.test.patterns').valueType, 'stringMap');
});

test('Explicit host settings resolve registry metadata without entering the automatic Workbench catalog', () => {
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({
		key: 'test.host.preference',
		defaultValue: false,
		parse: value => value as boolean,
		setting: {
			included: false,
			valueType: 'boolean',
			title: 'Host preference',
			description: 'Host-owned layout entry.',
		},
	});
	const defaults = new DefaultSettings(registry);
	assert.deepEqual(defaults.all, []);
	assert.equal(defaults.get('test.host.preference').title, 'Host preference');
	assert.equal(defaults.get('test.host.preference').configuration.defaultValue, false);
});

test('Sessions resolves its registered appearance metadata in the active language', async () => {
	const { SessionsConfiguration } = await import('../../../../services/sessions/common/configuration.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using reset = toDisposable(resetNlsResolver);
	const defaults = new DefaultSettings();
	assert.equal(defaults.get(SessionsConfiguration.backgroundColor).title, '背景色');
	assert.equal(
		defaults.all.some(setting => setting.id === SessionsConfiguration.backgroundColor),
		false,
	);
});

test('resource editor accessibility is addressable without appearing in IDE settings', async () => {
	await import('../../../../services/extensions/browser/resourceEditorAccessibility.js');
	const defaults = new DefaultSettings();
	assert.equal(defaults.get('accessibility.verbosity.resourceEditor').valueType, 'boolean');
	assert.equal(
		defaults.all.some(setting => setting.id === 'accessibility.verbosity.resourceEditor'),
		false,
	);
});

test('Extension settings use catalog identities and standard schemas without a product layout entry', () => {
	const registry = new ConfigurationRegistry();
	const parsed = parseExtensionManifest(
		JSON.stringify({
			name: 'sample',
			publisher: 'test',
			version: '1.0.0',
			displayName: '示例扩展',
			contributes: {
				configuration: [
					{
						id: 'preferences',
						title: 'Sample settings',
						properties: {
							'editor.sample.enabled': {
								type: 'boolean',
								default: true,
								description: 'Enable sample',
								tags: ['preview'],
							},
							'git.showCommitInput': { type: 'boolean', default: true },
							'sample.count': { type: 'integer', default: 2, minimum: 1, maximum: 10 },
							'sample.mode': { type: 'string', enum: ['first', 'second'], default: 'first' },
							'sample.text': { type: 'string', default: '', markdownDescription: 'Sample text' },
							'sample.rules': { type: 'array', default: [], items: { type: 'string' } },
							'sample.hidden': { type: 'boolean', default: false, included: false },
						},
						allOf: [{ properties: { 'sample.nested': { type: 'boolean', default: false } } }],
					},
				],
			},
		}),
		{ id: 'test.sample', name: 'sample', publisher: 'test', version: '1.0.0' },
	);
	registry.updateConfigurations({ add: [...parsed.contributes.configuration], remove: [] });
	const defaults = new DefaultSettings(registry);
	assert.deepEqual(
		defaults.all.map(setting => [setting.id, setting.valueType]),
		[
			['editor.sample.enabled', 'boolean'],
			['git.showCommitInput', 'boolean'],
			['sample.count', 'number'],
			['sample.mode', 'select'],
			['sample.text', 'text'],
			['sample.rules', 'array'],
			['sample.nested', 'boolean'],
		],
	);
	const layout = createSettingsLayout(defaults.all);
	const extension = layout.find(category => category.id === 'extension.test.sample')!;
	using tree = new SettingsTreeModel<ISetting>();
	tree.setChildren(settingsRootNodes(layout));
	tree.setQuery('@tag:preview');
	assert.deepEqual(
		tree.visibleItems.map(item => item.id),
		['editor.sample.enabled'],
	);
	assert.equal(extension.descriptor.label, '示例扩展');
	assert.equal(findSettingCategory(layout, 'editor.sample.enabled'), extension.id, 'extension ownership wins over product key patterns');
	assert.equal(findSettingCategory(layout, 'git.showCommitInput'), extension.id, 'product placement requires the declared extension owner, not just a matching key');
	assert.equal(defaults.get('sample.text').description, 'Sample text');
	assert.deepEqual(defaults.get('editor.sample.enabled').tags, ['preview']);
	assert.equal(registry.getConfiguration('sample.nested')?.source?.id, 'test.sample');
	assert.deepEqual(registry.getConfiguration('sample.nested')?.section, { id: 'preferences', title: 'Sample settings' });
	assert.equal(registry.getConfiguration('sample.nested')?.section, registry.getConfiguration('sample.text')?.section);
	registry.updateConfigurations({ add: [], remove: [...parsed.contributes.configuration] });
	assert.equal(
		createSettingsLayout(new DefaultSettings(registry).all).some(category => category.id === extension.id),
		false,
	);
});

test('String array settings edit individual entries and persist ordered values through configuration', async () => {
	using resources = new DisposableStore();
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	resources.add(toDisposable(resetNlsResolver));
	const { BrowserClipboardService } = await import('../../../../../platform/clipboard/browser/clipboardService.js');
	const registry = new ConfigurationRegistry();
	registry.updateConfigurations({
		add: [{
			extensionInfo: { id: 'sample.extension' }, properties: {
				'sample.values': { type: 'array', default: [], items: { type: 'string' } },
			}
		}], remove: []
	});
	const configuration = resources.add(new WorkspaceService({ registry, source: '{ "sample.values": ["same", "same", "last"] }' }));
	const root = h(browserEnvironment.window.document, 'div');
	root.ownerDocument.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const widget = resources.add(createSettingWidget(resources, root, new DefaultSettings(registry).get('sample.values'), {
		configurationService: configuration,
		clipboardService: resources.add(new BrowserClipboardService(undefined)),
		contextViewProvider: resources.add(new BrowserContextViewService(root)),
		contextMenuProvider: { showContextMenu() { } },
		onStatus() { },
	}));
	root.append(widget.domNode);
	const rows = () => [...root.querySelectorAll('tbody tr')];
	assert.deepEqual(rows().map(row => row.firstElementChild!.textContent), ['same', 'same', 'last']);
	assert.equal(root.querySelector('th')?.textContent, '项目');
	const save = async (action: () => void): Promise<void> => {
		let resolveSaved!: () => void;
		const saved = new Promise<void>(resolve => { resolveSaved = resolve; });
		using listener = configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('sample.values')) resolveSaved();
		});
		action();
		await saved;
		await nextTurn();
	};
	rows()[1].querySelector<HTMLButtonElement>('button[aria-label="编辑 same"]')!.click();
	const input = rows()[1].querySelector<HTMLInputElement>('input')!;
	assert.equal(root.ownerDocument.activeElement, input);
	input.value = ' revised ';
	await save(() => input.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
	await save(() => rows()[0].querySelector<HTMLButtonElement>('button[aria-label="移除 same"]')!.click());
	await save(() => root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
	assert.deepEqual(configuration.getValue('sample.values'), [' revised ', 'last', '']);
	assert.deepEqual(rows().map(row => row.firstElementChild!.textContent), [' revised ', 'last', '']);
	using reopened = new WorkspaceService({ registry, source: (await configuration.read()).source });
	assert.deepEqual(reopened.getValue('sample.values'), [' revised ', 'last', '']);
});

test('Image preview preferences belong to Features with validated defaults and Chinese labels', async () => {
	using reset = toDisposable(resetNlsResolver);
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	const defaults = new DefaultSettings();
	const zoom = defaults.get('mediaPreview.image.defaultZoom');
	const percentage = defaults.get('mediaPreview.image.fitToWindowPercentage');
	const information = defaults.get('mediaPreview.image.showImageInfo');
	assert.equal(zoom.title, '默认图片缩放');
	assert.equal(percentage.title, '适应区域占比（%）');
	assert.equal(information.title, '显示图片信息');
	assert.equal(zoom.configuration.defaultValue, 'fit');
	assert.equal(percentage.configuration.defaultValue, 100);
	assert.equal(zoom.configuration.scope, ConfigurationScope.WINDOW);
	assert.equal(information.configuration.defaultValue, true);
	assert.equal(information.configuration.scope, ConfigurationScope.WINDOW);
	const layout = createSettingsLayout(defaults.all);
	for (const setting of [zoom, percentage, information]) assert.equal(findSettingCategory(layout, setting.id), 'media-preview');
	using configuration = new InMemoryConfigurationService();
	await assert.rejects(configuration.updateValue(zoom.id, 'fill'), TypeError);
	for (const value of [0, 101, NaN, '50']) await assert.rejects(configuration.updateValue(percentage.id, value), TypeError);
	for (const value of ['false', 0, null]) await assert.rejects(configuration.updateValue(information.id, value), TypeError);
	await configuration.updateValue(information.id, false);
	assert.equal(configuration.getValue(information.id), false);
	await configuration.updateValue(percentage.id, 50);
	assert.equal(configuration.getValue(percentage.id), 50);
});

test('Built-in Git, Markdown and Media settings localize, persist and reset through the canonical registry', async () => {
	using reset = toDisposable(resetNlsResolver);
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	const registry = new ConfigurationRegistry();
	for (const name of ['git', 'markdown-language-features', 'media-preview']) {
		const manifest = JSON.parse(await readFile(`extensions/${name}/package.json`, 'utf8'));
		const messages = JSON.parse(await readFile(`extensions/${name}/package.nls.zh-CN.json`, 'utf8')) as Record<string, string>;
		const localized = JSON.stringify(manifest, (_key, value) => (typeof value === 'string' ? value.replace(/%([^%]+)%/g, (match, key) => messages[key] ?? match) : value));
		registry.updateConfigurations({
			add: [
				...parseExtensionManifest(localized, {
					id: `${manifest.publisher}.${name}`,
					name,
					publisher: manifest.publisher,
					version: manifest.version,
				}).contributes.configuration,
			],
			remove: [],
		});
	}
	for (const key of ['mediaPreview.video.autoPlay', 'mediaPreview.video.loop']) {
		const definition = configurationRegistry.getConfiguration(key) as IRegisteredConfiguration<boolean>;
		assert.ok(definition.setting?.valueType === 'boolean');
		assert.equal(definition.source, undefined, `${key} belongs to Workbench`);
		registry.registerConfiguration<boolean>({ ...definition, setting: definition.setting });
	}
	const defaults = new DefaultSettings(registry);
	const layout = createSettingsLayout(defaults.all);
	assert.deepEqual(
		layout.filter(category => category.id.startsWith('extension.')).map(category => category.id),
		['extension.ash.git', 'extension.ash.markdown-language-features'],
	);
	const git = layout.find(category => category.id === 'extension.ash.git')!;
	assert.deepEqual(git.groups.map(group => [group.id, group.title]), [
		['git.repositories', '仓库与克隆'],
		['git.commit', '提交说明与行为'],
		['git.commitChecks', '提交检查与签名'],
		['git.branches', '分支与工作树'],
		['git.sync', '获取、拉取与推送'],
		['git.changes', '更改、储藏与合并'],
		['git.authentication', '终端与身份验证'],
		['git.environment', 'Git 环境与诊断'],
	]);
	const pushWithLease = defaults.get('git.alwaysPushWithLease');
	assert.equal(pushWithLease.title, '始终强制推送');
	assert.equal(pushWithLease.valueType, 'boolean');
	assert.equal(pushWithLease.configuration.defaultValue, false);
	assert.ok(git.groups.find(group => group.id === 'git.sync')?.settings.some(setting => setting.id === pushWithLease.id));
	const sourceControl = layout.find(category => category.id === 'source-control')!;
	assert.equal(sourceControl.groups.flatMap(group => group.settings).length, 21);
	assert.equal(findSettingCategory(layout, 'git.openDiffOnClick'), sourceControl.id);
	assert.equal(findSettingCategory(layout, 'git.blame.editorDecoration.enabled'), sourceControl.id);
	assert.equal(findSettingCategory(layout, 'git.closeDiffOnOperation'), git.id);
	assert.equal(findSettingCategory(layout, 'git.mergeEditor'), git.id);
	assert.deepEqual(
		layout.flatMap(category => category.groups.flatMap(group => group.settings.map(setting => setting.id))).sort(),
		defaults.all.map(setting => setting.id).sort(),
		'every registered setting has exactly one editing location',
	);
	assert.equal(defaults.get('mediaPreview.video.loop').title, '循环播放视频');
	const media = layout.find(category => category.id === 'media-preview')!;
	assert.equal(media.groups.flatMap(group => group.settings).length, 2);
	for (const setting of media.groups.flatMap(group => group.settings)) {
		assert.equal(findSettingCategory(layout, setting.id), media.id);
	}
	assert.equal(defaults.get('markdown.validate.enabled').title, '检查链接');
	assert.deepEqual(['fontFamily', 'codeFontFamily', 'blockquoteFontFamily'].map(key => defaults.get(`markdown.preview.${key}`).title), ['正文字体', '代码字体', '引用字体']);
	const markdown = layout.find(category => category.id === 'extension.ash.markdown-language-features')!;
	assert.deepEqual(markdown.groups.map(group => [group.id, group.title]), [
		['markdown', '语言功能'],
		['markdown.validate', '验证'],
		['markdown.preview', '预览'],
	]);
	using tree = new SettingsTreeModel<ISetting>();
	tree.setChildren(settingsRootNodes(layout));
	const gitToc = new TOCTreeModel(tree, () => [git.descriptor, sourceControl.descriptor]);
	assert.equal([...gitToc.children[0].children!].length, 8);
	tree.setQuery('@id:git.openDiffOnClick');
	assert.deepEqual(gitToc.children.map(node => node.element.id), ['source-control']);
	assert.deepEqual(tree.visibleItems.map(item => item.id), ['git.openDiffOnClick']);
	tree.setQuery('@id:git.alwaysPushWithLease');
	assert.deepEqual(gitToc.children.map(node => node.element.id), [git.id]);
	assert.deepEqual(tree.visibleItems.map(item => item.id), [pushWithLease.id]);
	tree.setQuery('');
	const toc = new TOCTreeModel(tree, () => [markdown.descriptor]);
	assert.deepEqual([...toc.children[0].children!].map(child => child.element.id), [
		'extension.ash.markdown-language-features.group.markdown',
		'extension.ash.markdown-language-features.group.markdown.validate',
		'extension.ash.markdown-language-features.group.markdown.preview',
	]);
	tree.setQuery('@id:markdown.preview.fontSize');
	assert.deepEqual([...toc.children[0].children!].map(child => child.element.id), ['extension.ash.markdown-language-features.group.markdown.preview']);
	assert.deepEqual(tree.visibleItems.map(item => item.id), ['markdown.preview.fontSize']);
	const severity = defaults.get('markdown.validate.fragmentLinks.enabled');
	assert.equal(severity.valueType, 'select');
	assert.deepEqual(severity.configuration.setting?.valueType === 'select' ? severity.configuration.setting.options.map(option => option.label) : [], ['忽略', '警告', '错误']);
	using configuration = new WorkspaceService({ registry });
	await configuration.updateValue('mediaPreview.video.loop', true);
	await assert.rejects(configuration.updateValue('mediaPreview.video.loop', 'true'), /true.*false/);
	await configuration.updateValue('markdown.validate.enabled', false);
	await configuration.updateValue('git.untrackedChanges', 'separate');
	await configuration.updateValue('markdown.preview.fontFamily', '"Microsoft YaHei", sans-serif');
	await configuration.updateValue('markdown.preview.codeFontFamily', '"Fira Code", monospace');
	await configuration.updateValue('markdown.preview.blockquoteFontFamily', 'Georgia, serif');
	await configuration.updateValue('markdown.preview.fontSize', 20);
	await configuration.updateValue('markdown.preview.lineHeight', 2);
	const document = (await configuration.read()).source;
	assert.deepEqual(JSON.parse(document), {
		'mediaPreview.video.loop': true,
		'markdown.validate.enabled': false,
		'git.untrackedChanges': 'separate',
		'markdown.preview.fontFamily': '"Microsoft YaHei", sans-serif',
		'markdown.preview.codeFontFamily': '"Fira Code", monospace',
		'markdown.preview.blockquoteFontFamily': 'Georgia, serif',
		'markdown.preview.fontSize': 20,
		'markdown.preview.lineHeight': 2,
	});
	using reopened = new WorkspaceService({ registry, source: document });
	assert.equal(reopened.getValue('git.untrackedChanges'), 'separate');
	assert.equal(reopened.getValue('markdown.preview.fontSize'), 20);
	assert.equal(reopened.getValue('markdown.preview.codeFontFamily'), '"Fira Code", monospace');
	assert.equal(reopened.getValue('markdown.preview.blockquoteFontFamily'), 'Georgia, serif');
	await reopened.updateValue('markdown.preview.blockquoteFontFamily', undefined);
	assert.equal(reopened.getValue('markdown.preview.blockquoteFontFamily'), '');
	assert.equal(reopened.getValue('markdown.preview.lineHeight'), 2);
	await assert.rejects(reopened.updateValue('markdown.preview.fontSize', 0), TypeError);
	await assert.rejects(reopened.updateValue('markdown.preview.lineHeight', 0), TypeError);
	await assert.rejects(reopened.updateValue('markdown.preview.fontFamily', []), TypeError);
	await reopened.updateValue('markdown.preview.fontSize', undefined);
	assert.equal(reopened.getValue('markdown.preview.fontSize'), 13);
	await assert.rejects(reopened.updateValue('git.untrackedChanges', 'unsupported'), TypeError);
	await reopened.updateValue('mediaPreview.video.loop', undefined);
	assert.equal(reopened.getValue('mediaPreview.video.loop'), false);
	assert.equal(reopened.getValue('git.untrackedChanges'), 'separate');
});

for (const locale of ['en', 'zh-CN']) {
	test(`Markdown font controls distinguish system, custom and inherited fonts (${locale})`, async () => {
		using resources = new DisposableStore();
		const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
		if (locale === 'zh-CN') setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		resources.add(toDisposable(resetNlsResolver));
		const manifest = JSON.parse(await readFile('extensions/markdown-language-features/package.json', 'utf8'));
		const messages = JSON.parse(await readFile(`extensions/markdown-language-features/package.nls${locale === 'en' ? '' : '.zh-CN'}.json`, 'utf8'));
		const registry = new ConfigurationRegistry();
		registry.updateConfigurations({
			add: [...parseExtensionManifest(JSON.stringify(localizeManifest(manifest, messages)), {
				id: 'ash.markdown-language-features', name: manifest.name, publisher: manifest.publisher, version: manifest.version,
			}).contributes.configuration],
			remove: [],
		});
		const configuration = resources.add(new WorkspaceService({ registry }));
		const defaults = new DefaultSettings(registry);
		const root = h(browserEnvironment.window.document, 'div');
		browserEnvironment.window.document.body.append(root);
		resources.add(toDisposable(() => root.remove()));
		const contextView = resources.add(new BrowserContextViewService(root));
		for (const key of ['fontFamily', 'codeFontFamily', 'blockquoteFontFamily']) {
			const id = `markdown.preview.${key}`;
			const widget = resources.add(createSettingWidget(resources, root, defaults.get(id), {
				configurationService: configuration, contextViewProvider: contextView,
				contextMenuProvider: { showContextMenu() { } },
				clipboardService: {
					_serviceBrand: undefined,
					triggerPaste() { }, read: async () => [],
					readText: async () => '', writeText: async () => { },
					readFindText: async () => '', writeFindText: async () => { },
					readImage: async () => new Uint8Array(), writeImage: async () => { },
					readResources: async () => ({ resources: [], operation: 'copy' }),
					writeResources: async () => { }, hasResources: async () => false,
				},
				onStatus(message, error) { if (error) assert.fail(message); },
			}));
			root.append(widget.domNode);
			const input = widget.domNode.querySelector<HTMLInputElement>('input')!;
			const mode = widget.domNode.querySelector<HTMLButtonElement>('[role="combobox"]')!;
			assert.ok(mode.textContent?.includes(key === 'blockquoteFontFamily' ? messages['markdown.preview.blockquoteFontFamily.default'] : locale === 'en' ? 'System (' : '系统（'));
			assert.equal(input.hidden, true);
			mode.click();
			const choices = root.ownerDocument.getElementById(mode.getAttribute('aria-controls')!)!;
			choices.querySelectorAll<HTMLElement>('[role="option"]')[1].click();
			assert.equal(input.hidden, false);
			assert.equal(root.ownerDocument.activeElement, input);
			assert.equal(JSON.parse((await configuration.read()).source)[id], undefined, 'choosing custom only starts an edit');
			input.value = '"Example Font", serif';
			input.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
			await nextTurn();
			assert.equal(configuration.getValue(id), '"Example Font", serif');
			assert.equal(mode.textContent, locale === 'en' ? 'Custom' : '自定义');
			await configuration.updateValue(id, undefined);
			assert.equal(input.hidden, true, 'reset returns the control to its system or inherited font');
		}
	});
}

for (const locale of ['en', 'zh-CN']) {
	test(`Rust numeric settings save numbers, automatic values and named modes directly (${locale})`, async () => {
		using resources = new DisposableStore();
		const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
		if (locale === 'zh-CN') setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		resources.add(toDisposable(resetNlsResolver));
		const manifest = JSON.parse(await readFile('extensions/rust/package.json', 'utf8'));
		const messages = JSON.parse(await readFile(`extensions/rust/package.nls${locale === 'en' ? '' : '.zh-CN'}.json`, 'utf8'));
		const localized = JSON.stringify(manifest, (_key, value) => (typeof value === 'string' ? value.replace(/%([^%]+)%/g, (match, key) => messages[key] ?? match) : value));
		const registry = new ConfigurationRegistry();
		registry.updateConfigurations({
			add: [
				...parseExtensionManifest(localized, {
					id: `${manifest.publisher}.${manifest.name}`,
					name: manifest.name,
					publisher: manifest.publisher,
					version: manifest.version,
				}).contributes.configuration,
			],
			remove: [],
		});
		const defaults = new DefaultSettings(registry);
		for (const key of ['lru.capacity', 'numThreads', 'cachePriming.numThreads', 'procMacro.processes', 'completion.limit']) {
			assert.equal(defaults.get(`rust-analyzer.${key}`).valueType, 'numberWithOptions', key);
		}
		const configuration = resources.add(new WorkspaceService({ registry }));
		const root = h(browserEnvironment.window.document, 'div');
		browserEnvironment.window.document.body.replaceChildren(root);
		resources.add(toDisposable(() => root.remove()));
		const contextView = resources.add(new BrowserContextViewService(root));
		let actions: readonly IAction[] = [];
		const errors: string[] = [];
		const widgets = ['lru.capacity', 'numThreads'].map(key => {
			const widget = resources.add(
				createSettingWidget(resources, root, defaults.get(`rust-analyzer.${key}`), {
					configurationService: configuration,
					contextViewProvider: contextView,
					contextMenuProvider: {
						showContextMenu: delegate => {
							actions = delegate.getActions();
						},
					},
					clipboardService: {
						_serviceBrand: undefined,
						triggerPaste: () => undefined,
						read: async () => [],
						readText: async () => '',
						writeText: async () => { },
						readFindText: async () => '',
						writeFindText: async () => { },
						readImage: async () => new Uint8Array(), writeImage: async () => { },
						readResources: async () => ({ resources: [], operation: 'copy' }),
						writeResources: async () => { },
						hasResources: async () => false,
					},
					onOpenSettings: async () => {
						assert.fail('Numeric settings must not require JSON editing');
					},
					onStatus: (message, error) => {
						if (error) errors.push(message);
					},
				}),
			);
			root.append(widget.domNode);
			return widget;
		});
		const cache = widgets[0].domNode.querySelector<HTMLInputElement>('input')!;
		const change = async (input: HTMLInputElement, value: string) => {
			input.value = value;
			input.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
			await nextTurn();
		};
		assert.equal(cache.type, 'number');
		assert.equal(cache.placeholder, locale === 'zh-CN' ? '自动' : 'Automatic');
		for (const value of [32, 0]) {
			await change(cache, String(value));
			assert.equal(JSON.parse((await configuration.read()).source)['rust-analyzer.lru.capacity'], value);
		}
		for (const value of ['-1', '65536', '1.5']) {
			await change(cache, value);
			assert.equal(cache.value, '0');
			assert.equal(configuration.getValue('rust-analyzer.lru.capacity'), 0);
		}
		assert.equal(errors.length, 3);
		assert.ok(errors[0].includes(locale === 'zh-CN' ? '整数' : 'whole number'));
		await change(cache, '');
		assert.equal(configuration.getValue('rust-analyzer.lru.capacity'), null);
		assert.equal(JSON.parse((await configuration.read()).source)['rust-analyzer.lru.capacity'], undefined, 'automatic removes a redundant user override');
		await change(cache, '32');
		widgets[0].domNode.querySelector<HTMLButtonElement>('.ash-setting-item-actions-trigger')!.click();
		await actions.find(action => action.id === 'settings.resetSetting')!.run();
		await nextTurn();
		assert.deepEqual(errors.slice(3), []);
		assert.equal(JSON.parse((await configuration.read()).source)['rust-analyzer.lru.capacity'], undefined);
		assert.equal(cache.value, '');
		const threads = widgets[1].domNode.querySelector<HTMLInputElement>('input')!;
		await change(threads, '4');
		assert.equal(configuration.getValue('rust-analyzer.numThreads'), 4);
		const mode = widgets[1].domNode.querySelector<HTMLButtonElement>('[role="combobox"]')!;
		mode.click();
		const choices = root.ownerDocument.getElementById(mode.getAttribute('aria-controls')!)!;
		choices.querySelectorAll<HTMLElement>('[role="option"]')[3].click();
		await nextTurn();
		assert.equal(configuration.getValue('rust-analyzer.numThreads'), 'logical');
		assert.equal(threads.value, '');
		await change(threads, '2');
		assert.equal(configuration.getValue('rust-analyzer.numThreads'), 2);
		using reopened = new WorkspaceService({ registry, source: (await configuration.read()).source });
		assert.equal(reopened.getValue('rust-analyzer.numThreads'), 2);
		await configuration.write('{ "rust-analyzer.lru.capacity": 16, "rust-analyzer.numThreads": "physical" }');
		assert.equal(cache.value, '16');
		assert.equal(threads.placeholder, messages['numThreads.anyOf.2.enum.0']);
	});
}

test('File exclusion Settings show defaults, persist disabled rules and reset through the widget', async () => {
	using resources = new DisposableStore();
	const configuration = resources.add(new WorkspaceService());
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	let menuActions: readonly IAction[] = [];
	const errors: string[] = [];
	const widget = resources.add(
		createSettingWidget(resources, root, new DefaultSettings().get('files.exclude'), {
			configurationService: configuration,
			contextViewProvider: resources.add(new BrowserContextViewService(root)),
			contextMenuProvider: {
				showContextMenu: delegate => {
					menuActions = delegate.getActions().filter((action): action is IAction => !(action instanceof Separator));
				},
			},
			clipboardService: {
				_serviceBrand: undefined,
				triggerPaste: () => undefined,
				read: async () => [],
				readText: async () => '',
				writeText: async () => { },
				readFindText: async () => '',
				writeFindText: async () => { },
				readImage: async () => new Uint8Array(), writeImage: async () => { },
				readResources: async () => ({ resources: [], operation: 'copy' }),
				writeResources: async () => { },
				hasResources: async () => false,
			},
			onStatus: (message, error) => {
				if (error) errors.push(message);
			},
		}),
	);
	root.append(widget.domNode);
	const displayedRules = () => [...widget.domNode.querySelectorAll<HTMLElement>('.ash-pattern-row')].map(row => row.dataset.pattern);
	const defaults = ['**/.git', '**/.svn', '**/.hg', '**/.jj', '**/.DS_Store', '**/Thumbs.db'];
	const ruleRow = (pattern: string) => [...widget.domNode.querySelectorAll<HTMLElement>('.ash-pattern-row')].find(row => row.dataset.pattern === pattern)!;
	const save = async (action: () => void): Promise<void> => {
		let resolveSaved!: () => void;
		const saved = new Promise<void>(resolve => {
			resolveSaved = resolve;
		});
		using listener = configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('files.exclude')) resolveSaved();
		});
		action();
		await saved;
		await nextTurn();
	};
	assert.deepEqual(displayedRules(), defaults);
	assert.equal(widget.domNode.querySelectorAll('input').length, 0, 'rules are readable text until edited');
	assert.equal(findSettingCategory(createSettingsLayout(new DefaultSettings().all), 'files.exclude'), 'editor-files');
	await save(() => ruleRow('**/.DS_Store').querySelectorAll<HTMLButtonElement>('button')[1]!.click());
	assert.deepEqual(
		displayedRules(),
		defaults.filter(pattern => pattern !== '**/.DS_Store'),
	);
	assert.deepEqual(JSON.parse((await configuration.read()).source)['files.exclude'], { '**/.DS_Store': false }, 'only the explicit override is persisted');
	assert.equal(widget.domNode.classList.contains('is-configured'), true);
	using reopened = new WorkspaceService({ source: (await configuration.read()).source });
	assert.equal(reopened.getValue<Record<string, boolean>>('files.exclude')['**/.DS_Store'], false);
	assert.equal(reopened.getValue<Record<string, boolean>>('files.exclude')['**/.git'], true);
	const add = widget.domNode.querySelector<HTMLButtonElement>(':scope > .ash-pattern-actions button')!;
	add.click();
	let inputs = widget.domNode.querySelectorAll<HTMLInputElement>('.ash-pattern-editor input');
	inputs[0]!.value = '**/.DS_Store';
	await save(() => inputs[0]!.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
	assert.deepEqual(displayedRules(), defaults);
	assert.equal(configuration.inspect('files.exclude').userLocalValue, undefined, 'adding a default restores it without duplicating its value');
	add.click();
	inputs = widget.domNode.querySelectorAll<HTMLInputElement>('.ash-pattern-editor input');
	inputs[0]!.value = '**/*.js';
	inputs[1]!.value = '$(basename).ts';
	await save(() => widget.domNode.querySelector<HTMLButtonElement>('.ash-pattern-editor button')!.click());
	assert.deepEqual(configuration.inspect('files.exclude').userLocalValue, { '**/*.js': { when: '$(basename).ts' } });
	assert.equal(ruleRow('**/*.js').querySelector('.ash-pattern-condition')!.textContent, 'When: $(basename).ts');
	ruleRow('**/*.js').querySelector<HTMLButtonElement>('button')!.click();
	inputs = widget.domNode.querySelectorAll<HTMLInputElement>('.ash-pattern-editor input');
	inputs[0]!.value = '**/*.cjs';
	await save(() => inputs[1]!.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
	assert.deepEqual(configuration.inspect('files.exclude').userLocalValue, { '**/*.cjs': { when: '$(basename).ts' } });
	assert.equal(browserEnvironment.window.document.activeElement, ruleRow('**/*.cjs'));
	await save(() => ruleRow('**/*.cjs').dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));
	assert.equal(configuration.inspect('files.exclude').userLocalValue, undefined, 'deleting a custom rule removes its key');
	add.click();
	inputs = widget.domNode.querySelectorAll<HTMLInputElement>('.ash-pattern-editor input');
	inputs[0]!.value = '**/.git';
	inputs[0]!.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.equal(inputs[0]!.getAttribute('aria-invalid'), 'true');
	assert.deepEqual(errors.splice(0), ['Each path pattern must be unique.']);
	inputs[0]!.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(widget.domNode.querySelector('.ash-pattern-editor'), null);
	assert.equal(browserEnvironment.window.document.activeElement, add);
	assert.equal(configuration.inspect('files.exclude').userLocalValue, undefined, 'cancelling a draft does not save it');
	const updateValue = configuration.updateValue.bind(configuration);
	configuration.updateValue = async () => {
		throw new Error('Settings disk unavailable');
	};
	add.click();
	inputs = widget.domNode.querySelectorAll<HTMLInputElement>('.ash-pattern-editor input');
	inputs[0]!.value = '**/unsaved';
	widget.domNode.querySelector<HTMLButtonElement>('.ash-pattern-editor button')!.click();
	await nextTurn();
	assert.equal(widget.domNode.querySelector<HTMLInputElement>('.ash-pattern-editor input')!.value, '**/unsaved');
	assert.equal(configuration.inspect('files.exclude').userLocalValue, undefined);
	assert.deepEqual(errors.splice(0), ['Settings disk unavailable']);
	configuration.updateValue = updateValue;
	inputs[0]!.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	await save(() => ruleRow('**/.git').querySelectorAll<HTMLButtonElement>('button')[1]!.click());
	let resolveReset!: () => void;
	const resetSaved = new Promise<void>(resolve => {
		resolveReset = resolve;
	});
	using resetListener = configuration.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration('files.exclude') && configuration.inspect('files.exclude').userLocalValue === undefined) resolveReset();
	});
	widget.domNode.querySelector<HTMLButtonElement>('.ash-setting-item-actions-trigger')!.click();
	await menuActions.find(action => action.id === 'settings.resetSetting')!.run();
	await resetSaved;
	await nextTurn();
	assert.deepEqual(displayedRules(), defaults);
	assert.equal(configuration.inspect('files.exclude').userLocalValue, undefined);
	assert.equal(widget.domNode.classList.contains('is-configured'), false);
	assert.deepEqual(errors, []);
});

test('URL rule suggestions follow extension registration without changing saved IDs', async () => {
	using resources = new DisposableStore();
	const { updateContributedOpeners } = await import('../../../externalUriOpener/common/configuration.js');
	const configuration = resources.add(new WorkspaceService());
	await configuration.updateValue('workbench.externalUriOpeners', { '*': 'extension:test:viewer' });
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.replaceChildren(root);
	resources.add(
		toDisposable(() => {
			updateContributedOpeners([], []);
			root.remove();
		}),
	);
	const contextView = resources.add(new BrowserContextViewService(root));
	const widget = resources.add(
		createSettingWidget(resources, root, new DefaultSettings().get('workbench.externalUriOpeners'), {
			configurationService: configuration,
			contextViewProvider: contextView,
			clipboardService: {
				_serviceBrand: undefined,
				readText: async () => '',
				writeText: async () => { },
				triggerPaste: () => undefined,
				read: async () => [],
				readFindText: async () => '',
				writeFindText: async () => { },
				readImage: async () => new Uint8Array(), writeImage: async () => { },
				readResources: async () => ({ resources: [], operation: 'copy' }),
				writeResources: async () => { },
				hasResources: async () => false,
			},
			contextMenuProvider: { showContextMenu() { } },
			onStatus: () => { },
		}),
	);
	root.append(widget.domNode);
	const opener = widget.domNode.querySelector<HTMLInputElement>('[data-pattern-part="value"]')!;
	opener.focus();
	assert.equal(root.querySelectorAll('[role="option"]').length, 0);
	updateContributedOpeners(['extension:test:viewer'], ['Test website viewer']);
	opener.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.equal(root.querySelector('[role="option"]')?.textContent, 'extension:test:viewerTest website viewer');
	opener.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }));
	assert.equal(root.querySelector('[role="option"]')?.getAttribute('aria-selected'), 'true');
	updateContributedOpeners([], []);
	opener.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.equal(opener.getAttribute('aria-expanded'), 'false');
	assert.equal(opener.value, 'extension:test:viewer');
	assert.deepEqual(configuration.getValue('workbench.externalUriOpeners'), { '*': 'extension:test:viewer' });
});

test('Configured markers follow explicit local user overrides and expose one accessible row description', async () => {
	using resources = new DisposableStore();
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({
		key: 'status.flag',
		defaultValue: true,
		parse: value => value as boolean,
		scope: ConfigurationScope.LANGUAGE_OVERRIDABLE,
		setting: { valueType: 'boolean', title: 'Flag', description: '' },
	});
	registry.registerConfiguration({
		key: 'status.object',
		defaultValue: {},
		parse: value => value as Record<string, unknown>,
		setting: {
			valueType: 'stringMap',
			title: 'Object',
			description: '',
			structuredValues: true,
			keyLabel: 'Key',
			valueLabel: 'Value',
			addLabel: 'Add',
			removeLabel: 'Remove',
			incompleteMessage: 'Incomplete',
			duplicateMessage: 'Duplicate',
		},
	});
	const configuration = resources.add(new WorkspaceService({ registry }));
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.replaceChildren(root);
	resources.add(toDisposable(() => root.remove()));
	const contextView = resources.add(new BrowserContextViewService(root));
	const widgets = new DefaultSettings(registry).all.map(setting => {
		const widget = resources.add(
			createSettingWidget(resources, root, setting, {
				configurationService: configuration,
				contextViewProvider: contextView,
				contextMenuProvider: { showContextMenu() { } },
				clipboardService: {
					_serviceBrand: undefined,
					triggerPaste: () => undefined,
					read: async () => [],
					readText: async () => '',
					writeText: async () => { },
					readFindText: async () => '',
					writeFindText: async () => { },
					readImage: async () => new Uint8Array(), writeImage: async () => { },
					readResources: async () => ({ resources: [], operation: 'copy' }),
					writeResources: async () => { },
					hasResources: async () => false,
				},
				onStatus: () => { },
			}),
		);
		root.append(widget.domNode);
		return widget;
	});
	const assertStatus = (configured: boolean): void => {
		for (const widget of widgets) {
			const indicator = widget.domNode.querySelector<HTMLElement>('.ash-settings-configured-description')!;
			const marker = widget.domNode.querySelector<HTMLElement>('.ash-settings-configured-marker')!;
			assert.equal(widget.domNode.classList.contains('is-configured'), configured);
			assert.equal(marker.hidden, !configured);
			assert.equal(marker.getAttribute('aria-hidden'), 'true');
			assert.equal(marker.hasAttribute('tabindex'), false);
			assert.equal(widget.domNode.getAttribute('role'), 'group');
			assert.equal(widget.domNode.getAttribute('aria-describedby'), configured ? indicator.id : null);
			assert.equal(indicator.textContent, 'Configured in local user settings.');
			assert.equal(indicator.hidden, !configured);
			assert.equal(widget.domNode.querySelector('input')?.hasAttribute('aria-describedby') ?? false, false, 'controls do not repeat the row status');
		}
	};
	assertStatus(false);
	await configuration.write('{ "status.flag": true, "status.object": {} }');
	assertStatus(true);
	assert.notEqual(widgets[0]!.domNode.getAttribute('aria-describedby'), widgets[1]!.domNode.getAttribute('aria-describedby'));
	await configuration.write('{ "[typescript]": { "status.flag": false } }');
	assertStatus(false);
	const first = new DefaultSettings(registry).get('status.flag');
	widgets[0]!.update({ ...first, tags: ['experimental'] });
	const maturity = widgets[0]!.domNode.querySelector<HTMLElement>('.ash-settings-maturity')!;
	assert.equal(maturity.textContent, 'Experimental');
	assert.equal(maturity.hidden, false);
	assert.equal(widgets[0]!.domNode.getAttribute('aria-describedby'), maturity.id);
	widgets[0]!.update({ ...first, tags: ['preview'] });
	assert.equal(maturity.textContent, 'Preview');
	widgets[0]!.update(first);
	assert.equal(maturity.hidden, true);
	assert.equal(widgets[0]!.domNode.hasAttribute('aria-describedby'), false);
});

for (const locale of ['en', 'zh-CN']) {
	test(`Policy controls show managed values and preserve overrides through equal-value policy changes (${locale})`, async () => {
		using resources = new DisposableStore();
		const { AbstractPolicyService } = await import('../../../../../platform/policy/common/policy.js');
		const { BrowserClipboardService } = await import('../../../../../platform/clipboard/browser/clipboardService.js');
		const { configurationSettingBinding } = await import('../../../../services/preferences/common/preferencesModels.js');
		const registry = new ConfigurationRegistry();
		registry.registerConfiguration({ key: 'policy.flag', defaultValue: false, parse: value => value as boolean, policy: { name: 'ManagedFlag' }, setting: { valueType: 'boolean', title: 'Flag', description: '' } });
		registry.registerConfiguration({ key: 'policy.count', defaultValue: 0, parse: value => value as number, policy: { name: 'ManagedCount' }, setting: { valueType: 'number', title: 'Count', description: '', minimum: 0, maximum: 10 } });
		registry.registerConfiguration({ key: 'policy.text', defaultValue: '', parse: value => value as string, policy: { name: 'ManagedText' }, setting: { valueType: 'text', title: 'Text', description: '', placeholder: '' } });
		registry.registerConfiguration({ key: 'policy.channel', defaultValue: 'stable', parse: value => value as string, policy: { name: 'ManagedChannel' }, setting: { valueType: 'select', title: 'Channel', description: '', options: [{ value: 'stable', label: 'Stable' }, { value: 'latest', label: 'Latest' }] } });
		const source = '{ "policy.flag": false, "policy.count": 0, "policy.text": "", "policy.channel": "stable" }';
		const configuration = resources.add(new WorkspaceService({ registry, source }));
		class Policies extends AbstractPolicyService {
			set(managed: boolean): void { this.accept(managed ? { ManagedFlag: false, ManagedCount: 0, ManagedText: '', ManagedChannel: 'stable' } : {}); }
			protected async refresh(): Promise<void> { }
		}
		const policies = resources.add(new Policies());
		await configuration.initialize(configuration.fileService, policies);
		const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
		if (locale === 'zh-CN') setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		try {
			const root = h(browserEnvironment.window.document, 'div');
			browserEnvironment.window.document.body.replaceChildren(root);
			resources.add(toDisposable(() => root.remove()));
			const contextView = resources.add(new BrowserContextViewService(root));
			const clipboard = resources.add(new BrowserClipboardService(undefined));
			let actions: readonly IAction[] = [];
			const widgets = new DefaultSettings(registry).all.map(setting => {
				// Host-specific bindings, such as Desktop updates, still honor configuration policy.
				if (setting.valueType === 'text') setting = { ...setting, binding: configurationSettingBinding(configuration, setting.configuration) };
				const widget = resources.add(createSettingWidget(resources, root, setting, {
					configurationService: configuration, contextViewProvider: contextView, clipboardService: clipboard,
					contextMenuProvider: { showContextMenu: delegate => { actions = delegate.getActions(); delegate.onHide?.(false); } },
					onStatus: message => assert.equal(message, ''),
				}));
				root.append(widget.domNode);
				return widget;
			});
			for (const managed of [true, false]) {
				policies.set(managed);
				for (const widget of widgets) {
					const control = widget.domNode.querySelector<HTMLInputElement | HTMLButtonElement>('input[data-configuration-key], [data-configuration-key] button')!;
					assert.equal(control.disabled, managed);
					assert.equal(control.hasAttribute('aria-busy'), false, 'policy management does not mean a save is pending');
					const description = widget.domNode.querySelector<HTMLElement>('.ash-settings-policy')!;
					assert.equal(description.hidden, !managed);
					assert.equal(description.textContent, locale === 'zh-CN' ? '由管理员策略管理，无法在此更改。' : 'Managed by administrator policy. This value cannot be changed here.');
					assert.equal(widget.domNode.getAttribute('aria-describedby')?.split(' ').includes(description.id) ?? false, managed);
					widget.domNode.querySelector<HTMLButtonElement>('.ash-setting-item-actions-trigger')!.click();
					assert.equal(actions.find(action => action.id === 'settings.resetSetting')!.enabled, !managed);
				}
				assert.equal((await configuration.read()).source, source);
			}
			for (const widget of widgets) widget.dispose();
			policies.set(true);
			assert.equal(root.querySelectorAll('.ash-configuration-setting').length, 0);
		} finally { resetNlsResolver(); }
	});
}

test('Copy Setting as JSON reads the latest local user values and preserves falsy and structured values', async () => {
	using resources = new DisposableStore();
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({
		key: 'copy.boolean',
		defaultValue: true,
		parse: value => value as boolean,
		scope: ConfigurationScope.LANGUAGE_OVERRIDABLE,
		setting: { valueType: 'boolean', title: 'Boolean', description: '' },
	});
	registry.registerConfiguration({
		key: 'copy.number',
		defaultValue: 1,
		parse: value => value as number,
		setting: { valueType: 'number', title: 'Number', description: '', minimum: 0, maximum: 10 },
	});
	registry.registerConfiguration({
		key: 'copy.text',
		defaultValue: 'Default',
		parse: value => value as string,
		setting: { valueType: 'text', title: 'Text', description: '', placeholder: '' },
	});
	registry.registerConfiguration({
		key: 'copy.structured',
		defaultValue: {},
		parse: value => value as Record<string, unknown>,
		setting: {
			valueType: 'stringMap',
			title: 'Object',
			description: '',
			structuredValues: true,
			keyLabel: 'Key',
			valueLabel: 'Value',
			addLabel: 'Add',
			removeLabel: 'Remove',
			incompleteMessage: 'Incomplete',
			duplicateMessage: 'Duplicate',
		},
	});
	const configuration = resources.add(new WorkspaceService({ registry }));
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.replaceChildren(root);
	resources.add(toDisposable(() => root.remove()));
	const contextView = resources.add(new BrowserContextViewService(root));
	let actions: readonly IAction[] = [];
	const copied: string[] = [];
	const errors: string[] = [];
	const widgets = new Map<string, import('../../browser/settingsWidgets.js').SettingWidget>();
	for (const setting of new DefaultSettings(registry).all) {
		const widget = resources.add(
			createSettingWidget(resources, root, setting, {
				configurationService: configuration,
				contextViewProvider: contextView,
				contextMenuProvider: {
					showContextMenu: delegate => {
						actions = delegate.getActions();
						delegate.onHide?.(false);
					},
				},
				clipboardService: {
					_serviceBrand: undefined,
					triggerPaste: () => undefined,
					read: async () => [],
					readText: async () => '',
					writeText: async value => {
						copied.push(value);
					},
					readFindText: async () => '',
					writeFindText: async () => { },
					readImage: async () => new Uint8Array(), writeImage: async () => { },
					readResources: async () => ({ resources: [], operation: 'copy' }),
					writeResources: async () => { },
					hasResources: async () => false,
				},
				onStatus: (message, isError) => {
					if (isError) errors.push(message);
				},
			}),
		);
		root.append(widget.domNode);
		widgets.set(setting.id, widget);
	}
	const copy = async (key: string): Promise<void> => {
		widgets.get(key)!.domNode.querySelector<HTMLButtonElement>('.ash-setting-item-actions-trigger')!.click();
		await actions.find(action => action.id === 'settings.copySettingAsJSON')!.run();
	};
	await copy('copy.boolean');
	// A menu can stay open while another window saves a new value.
	await configuration.write('{ "copy.boolean": false, "copy.number": 0, "copy.text": "", "[typescript]": { "copy.boolean": true } }');
	await actions.find(action => action.id === 'settings.copySettingAsJSON')!.run();
	await copy('copy.number');
	await copy('copy.text');
	await copy('copy.structured');
	const structured = { 'quoted"key': ['back\\slash', 'line\nbreak', '中文', false, 0, null], nested: { empty: '' } };
	await configuration.updateValue('copy.structured', structured);
	await copy('copy.structured');
	await configuration.updateValue('copy.text', 'quote" and back\\slash\n中文');
	await copy('copy.text');
	assert.deepEqual(
		copied.map(fragment => JSON.parse(`{${fragment}}`)),
		[
			{ 'copy.boolean': true },
			{ 'copy.boolean': false },
			{ 'copy.number': 0 },
			{ 'copy.text': '' },
			{ 'copy.structured': {} },
			{ 'copy.structured': structured },
			{ 'copy.text': 'quote" and back\\slash\n中文' },
		],
	);
	assert.equal(copied[5], `"copy.structured": ${JSON.stringify(structured, null, 2)}`);
	assert.deepEqual(errors, []);
});

test('Copy Setting as JSON uses the current window default and reports clipboard failures in Chinese', async () => {
	using resources = new DisposableStore();
	const { testConfigurationService } = await import('../../../../services/configuration/test/common/testServices.js');
	const { ConfigurationService: SessionsConfigurationService } = await import('../../../../../sessions/services/configuration/browser/configurationService.js');
	const ConfigurationService = testConfigurationService(SessionsConfigurationService);
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({
		key: 'copy.window',
		defaultValue: true,
		parse: value => value as boolean,
		agentsWindow: { default: false },
		setting: { valueType: 'boolean', title: 'Window default', description: '' },
	});
	const configuration = resources.add(new ConfigurationService({ registry }));
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.replaceChildren(root);
	resources.add(toDisposable(() => root.remove()));
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	resources.add(toDisposable(resetNlsResolver));
	const contextView = resources.add(new BrowserContextViewService(root));
	let actions: readonly IAction[] = [];
	let copied = '';
	let revealed = '';
	let fail = false;
	const reported = new DeferredPromise<{ message: string; isError: boolean; }>();
	const widget = resources.add(
		createSettingWidget(resources, root, new DefaultSettings(registry).get('copy.window'), {
			configurationService: configuration,
			contextViewProvider: contextView,
			contextMenuProvider: {
				showContextMenu: delegate => {
					actions = delegate.getActions();
					delegate.onHide?.(false);
				},
			},
			clipboardService: {
				_serviceBrand: undefined,
				triggerPaste: () => undefined,
				read: async () => [],
				readText: async () => '',
				writeText: async value => {
					if (fail) throw undefined;
					copied = value;
				},
				readFindText: async () => '',
				writeFindText: async () => { },
				readImage: async () => new Uint8Array(), writeImage: async () => { },
				readResources: async () => ({ resources: [], operation: 'copy' }),
				writeResources: async () => { },
				hasResources: async () => false,
			},
			onOpenSettings: async key => {
				revealed = key;
			},
			onStatus: (message, isError) => {
				void reported.complete({ message, isError });
			},
		}),
	);
	root.append(widget.domNode);
	widget.domNode.querySelector<HTMLButtonElement>('.ash-setting-item-actions-trigger')!.click();
	const action = actions.find(action => action.id === 'settings.copySettingAsJSON')!;
	assert.equal(action.label, '复制设置为 JSON');
	await action.run();
	assert.equal(copied, '"copy.window": false');
	const edit = actions.find(action => action.id === 'settings.editInJSON')!;
	assert.equal(edit.label, '在 JSON 中编辑');
	await edit.run();
	await nextTurn();
	assert.equal(revealed, 'copy.window');
	assert.equal(configuration.inspect('copy.window').userLocalValue, undefined);
	fail = true;
	await action.run();
	assert.deepEqual(await reported.p, { message: '无法执行设置操作。', isError: true });
	assert.equal((await configuration.read()).source, '{}\n');
	assert.equal(widget.domNode.querySelector<HTMLElement>('.ash-settings-configured-marker')!.hidden, true, 'the Sessions default does not count as a user override');
	await configuration.updateValue('copy.window', false);
	assert.equal(widget.domNode.querySelector('.ash-settings-configured-description')!.textContent, '已在本地用户设置中配置。');
	await configuration.updateValue('copy.window', undefined);
	assert.equal(widget.domNode.querySelector<HTMLElement>('.ash-settings-configured-marker')!.hidden, true);
});

test('Chinese setting actions, search filters and pending saves expose translated labels', async () => {
	using resources = new DisposableStore();
	const { SearchWidget } = await import('../../browser/preferencesWidgets.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	resources.add(toDisposable(resetNlsResolver));
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.replaceChildren(root);
	resources.add(toDisposable(() => root.remove()));
	const configuration = resources.add(new WorkspaceService());
	const contextView = resources.add(new BrowserContextViewService(root));
	let actions: readonly IAction[] = [];
	const contextMenuProvider = {
		showContextMenu: (delegate: import('../../../../../base/browser/contextmenu.js').IContextMenuDelegate) => {
			actions = delegate.getActions();
			delegate.onHide?.(false);
		},
	};
	const pending = new DeferredPromise<void>();
	let current = 1;
	let status = '';
	const registered = configurationRegistry.getConfiguration('editor.fontSize') as IRegisteredConfiguration<number> | undefined;
	assert.ok(registered);
	const widget = resources.add(
		createSettingWidget(
			resources,
			root,
			{
				id: registered.key,
				title: '字号',
				description: '',
				valueType: 'number',
				configuration: registered,
				minimum: 1,
				maximum: 10,
				binding: {
					id: registered.key,
					defaultValue: 1,
					getValue: () => current,
					updateValue: async value => {
						await pending.p;
						current = value;
					},
					resetValue: async () => {
						current = 1;
					},
				},
			},
			{
				configurationService: configuration,
				contextViewProvider: contextView,
				contextMenuProvider,
				clipboardService: {
					_serviceBrand: undefined,
					triggerPaste: () => undefined,
					read: async () => [],
					readText: async () => '',
					writeText: async () => { },
					readFindText: async () => '',
					writeFindText: async () => { },
					readImage: async () => new Uint8Array(), writeImage: async () => { },
					readResources: async () => ({ resources: [], operation: 'copy' }),
					writeResources: async () => { },
					hasResources: async () => false,
				},
				onOpenSettings: async () => {
					throw new Error('Domain bindings have no settings.json entry');
				},
				onStatus: message => {
					status = message;
				},
			},
		),
	);
	root.append(widget.domNode);
	assert.equal(widget.domNode.querySelector<HTMLElement>('.ash-settings-configured-marker')!.hidden, true, 'domain bindings do not expose local user configuration markers');
	const more = widget.domNode.querySelector<HTMLButtonElement>('.ash-setting-item-actions-trigger')!;
	assert.equal(more.getAttribute('aria-label'), '字号 的更多操作');
	more.click();
	assert.deepEqual(
		actions.map(action => [action.label, action.enabled]),
		[
			['重置设置', false],
			['复制设置 ID', true],
		],
	);
	const input = widget.domNode.querySelector<HTMLInputElement>('input')!;
	input.value = '2';
	input.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
	const indicator = widget.domNode.querySelector<HTMLElement>('.ash-settings-indicators')!;
	assert.deepEqual([indicator.hidden, indicator.textContent, indicator.getAttribute('aria-label'), input.disabled], [false, '正在保存…', '正在保存设置', true]);
	await pending.complete();
	await nextTurn();
	assert.deepEqual([indicator.hidden, indicator.textContent, indicator.getAttribute('aria-label'), input.disabled], [true, '', '', false]);
	assert.equal(widget.domNode.classList.contains('is-configured'), false);
	more.click();
	await actions.find(action => action.id === 'settings.resetSetting')!.run();
	assert.equal(input.value, '1');
	input.value = '11';
	input.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
	assert.equal(status, '字号 必须介于 1 和 10 之间。');

	const search = resources.add(new SearchWidget(root, { ariaControls: 'settings-results', contextMenuProvider, localizationService }));
	const clearSearch = search.domNode.querySelector<HTMLButtonElement>('.ash-settings-search-clear')!;
	assert.equal(clearSearch.getAttribute('aria-label'), '清空搜索');
	assert.equal(clearSearch.disabled, true);
	const searchChanges: string[] = [];
	resources.add(search.onDidChange(value => searchChanges.push(value)));
	search.value = 'workbench.editor';
	assert.equal(clearSearch.disabled, false);
	clearSearch.focus();
	clearSearch.click();
	assert.equal(search.value, '');
	assert.deepEqual(searchChanges, ['workbench.editor', '']);
	assert.equal(clearSearch.disabled, true);
	assert.equal(browserEnvironment.window.document.activeElement, search.domNode.querySelector('input'));
	const filter = search.domNode.querySelector<HTMLButtonElement>('.ash-settings-search-filter')!;
	assert.equal(filter.getAttribute('aria-label'), '筛选设置');
	search.value = '@id:editor.fontSize';
	filter.click();
	assert.deepEqual(
		actions.filter(action => action.id !== Separator.ID).map(action => action.label),
		['已修改', '设置 ID…', '实验性', '预览', '稳定', '清除筛选条件'],
	);
	search.value = 'font @MODIFIED @id:editor.fontSize';
	filter.click();
	await actions.find(action => action.id === 'settings.search.modified')!.run();
	assert.equal(search.value, 'font @id:editor.fontSize @modified');
	assert.equal(browserEnvironment.window.document.activeElement, search.domNode.querySelector('input'));
	await actions.find(action => action.id === 'settings.search.clearFilters')!.run();
	assert.equal(search.value, 'font');
	filter.click();
	await actions.find(action => action.id === 'settings.search.experimental')!.run();
	assert.equal(search.value, 'font @tag:experimental');
	filter.click();
	await actions.find(action => action.id === 'settings.search.stable')!.run();
	assert.equal(search.value, 'font @stable');
});

test('Workspace permission banner registration participates in the complete Settings layout', () => {
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({
		key: 'security.workspace.trust.banner',
		defaultValue: 'untilDismissed',
		parse: value => String(value),
		setting: {
			valueType: 'select',
			title: 'Workspace permissions banner',
			description: 'Controls the workspace permissions banner.',
			options: [{ value: 'untilDismissed', label: 'Until dismissed' }],
		},
	});
	const defaults = new DefaultSettings(registry);
	const setting = defaults.get('security.workspace.trust.banner');
	assert.equal(setting.valueType, 'select');
	assert.equal(findSettingCategory(createSettingsLayout(defaults.all), setting.id), 'layout');
});

test('Activity Bar badges expose a translated profile setting with strict boolean validation', () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		const defaults = new DefaultSettings();
		const setting = defaults.get(WorkbenchConfiguration.activityBarBadges);
		assert.equal(setting.title, '活动栏徽章');
		assert.equal(setting.description, '在活动栏图标上显示徽章。关闭后会保留每个图标的“显示徽章”或“隐藏徽章”选择。');
		assert.equal(setting.valueType, 'boolean');
		assert.equal(findSettingCategory(createSettingsLayout(defaults.all), setting.id), 'layout');
		const definition = configurationRegistry.getConfiguration(setting.id)!;
		assert.equal(definition.defaultValue, true);
		assert.equal(definition.scope, ConfigurationScope.APPLICATION);
		assert.deepEqual(definition.schema, { type: 'boolean' });
		assert.equal(definition.parse(false), false);
		assert.equal(definition.serialize(false), false);
		assert.throws(() => definition.parse('false'), /活动栏徽章必须为 true 或 false/);
	} finally {
		resetNlsResolver();
	}
});

test('view header action visibility exposes a window setting with translated metadata', () => {
	const key = 'workbench.view.alwaysShowHeaderActions';
	const definition = configurationRegistry.getConfiguration(key)!;
	assert.equal(definition.defaultValue, false);
	assert.equal(definition.scope, ConfigurationScope.WINDOW);
	assert.equal(definition.parse(true), true);
	assert.equal(definition.serialize(false), false);
	assert.throws(() => definition.parse('true'), /true or false/);
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		const setting = new DefaultSettings().get(key);
		assert.equal(setting.valueType, 'boolean');
		assert.equal(setting.title, '视图：始终显示标题操作');
		assert.match(setting.description, /视图展开时始终显示标题操作/);
		assert.equal(findSettingCategory(createSettingsLayout(new DefaultSettings().all), key), 'layout');
		assert.throws(() => definition.parse('false'), /视图标题操作可见性必须为 true 或 false/);
	} finally {
		resetNlsResolver();
	}
});

test('empty-editor tips expose translated settings metadata', () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		const defaults = new DefaultSettings();
		const tips = defaults.get('workbench.tips.enabled');
		assert.equal(tips.title, '空编辑器提示');
		assert.equal(tips.description, '没有打开编辑器时显示命令快捷键提示。');
	} finally {
		resetNlsResolver();
	}
});

test('Settings Editor belongs to Workbench and localizes the shared default editor preference', async () => {
	const { SettingsNavigation } = await import('../../browser/settingsLayout.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		const defaults = new DefaultSettings();
		const setting = defaults.get(WorkbenchConfiguration.settingsEditor);
		assert.equal(setting.title, '默认设置编辑器');
		assert.equal(setting.valueType, 'select');
		if (setting.valueType === 'select') {
			assert.deepEqual(
				setting.options.map(option => [option.value, option.label]),
				[
					['ui', 'UI'],
					['json', 'JSON'],
				],
			);
		}
		const layout = createSettingsLayout(defaults.all);
		assert.equal(findSettingCategory(layout, setting.id), 'settings-editor');
		const category = layout.find(category => category.id === 'settings-editor')!;
		assert.equal(category.descriptor.label, 'Settings Editor');
		assert.equal(chinese.bundles['ash.settings']?.['categories.settings-editor.label'], '设置编辑器');
		assert.ok(SettingsNavigation.find(group => group.id === 'workbench')?.categories.some(item => item.id === category.id));
		assert.deepEqual(
			category.groups.flatMap(group => group.settings.map(item => item.id)),
			[setting.id],
		);
		assert.equal(layout.flatMap(category => category.groups.flatMap(group => group.settings)).filter(item => item.id === setting.id).length, 1);
	} finally {
		resetNlsResolver();
	}
});

test('Files belongs to Editor and owns file behavior exactly once', async () => {
	const { SettingsNavigation } = await import('../../browser/settingsLayout.js');
	const defaults = new DefaultSettings();
	const layout = createSettingsLayout(defaults.all);
	const files = layout.find(category => category.id === 'editor-files')!;
	assert.equal(files.descriptor.label, 'Files');
	assert.ok(SettingsNavigation.find(group => group.id === 'editor')?.categories.some(category => category.id === files.id));
	const opening = ['workbench.editor.openErrorDialog', 'workbench.editor.defaultBinaryEditor', 'workbench.editorLargeFileConfirmation'];
	const expected = defaults.all.filter(
		setting =>
			!setting.configuration.source &&
			(setting.id.startsWith('files.') || setting.id.startsWith('workbench.localHistory.') || setting.id === 'debug.saveBeforeStart' || opening.includes(setting.id)),
	);
	assert.deepEqual(new Set(files.groups.flatMap(group => group.settings.map(setting => setting.id))), new Set(expected.map(setting => setting.id)));
	for (const setting of expected) {
		assert.equal(findSettingCategory(layout, setting.id), 'editor-files', setting.id);
		assert.equal(layout.flatMap(category => category.groups.flatMap(group => group.settings)).filter(item => item.id === setting.id).length, 1, setting.id);
	}
	assert.equal(findSettingCategory(layout, 'workbench.editor.showTabs'), 'editor-opening');
	assert.equal(findSettingCategory(layout, 'explorer.autoRevealExclude'), 'explorer');
	assert.equal(findSettingCategory(layout, 'search.exclude'), 'search');
});

test('file opening preferences have a translated group and correctly typed controls', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		const defaults = new DefaultSettings();
		const layout = await loadChineseSettingsLayout();
		const category = layout.createSettingsLayout(defaults.all).find(category => category.id === 'editor-files');
		assert.equal(category?.descriptor.label, '文件');
		const group = category?.groups.find(group => group.id === 'file-opening');
		assert.equal(group?.title, '文件打开');
		assert.equal(group?.settings.length, 3);
		assert.deepEqual(
			group?.settings
				.map(setting => ({ id: setting.id, title: setting.title, valueType: setting.valueType })),
			[
				{ id: 'workbench.editor.openErrorDialog', title: '文件打开错误弹窗', valueType: 'boolean' },
				{ id: 'workbench.editor.defaultBinaryEditor', title: '默认二进制编辑器', valueType: 'select' },
				{ id: 'workbench.editorLargeFileConfirmation', title: '大文件打开确认（MiB）', valueType: 'number' },
			],
		);
		const binary = defaults.get('workbench.editor.defaultBinaryEditor');
		assert.equal(binary.valueType === 'select' && binary.options[0]?.label, '默认');
		assert.match(defaults.get('workbench.editor.openErrorDialog').description, /自动恢复文件时不显示错误弹窗/);
		assert.throws(() => configurationRegistry.getConfiguration('workbench.editor.openErrorDialog')?.parse('false'), /文件打开错误弹窗必须为 true 或 false/);
	} finally {
		resetNlsResolver();
	}
});

test('editor line height displays pixels and preserves automatic settings until edited', async () => {
	using resources = new DisposableStore();
	const configuration = resources.add(new WorkspaceService());
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	let actions: readonly IAction[] = [];
	const errors: string[] = [];
	const widget = resources.add(createSettingWidget(resources, root, new DefaultSettings().get('editor.lineHeight'), {
		configurationService: configuration,
		contextViewProvider: resources.add(new BrowserContextViewService(root)),
		contextMenuProvider: { showContextMenu: delegate => { actions = delegate.getActions(); } },
		clipboardService: {
			_serviceBrand: undefined,
			triggerPaste: () => undefined,
			read: async () => [],
			readText: async () => '',
			writeText: async () => { },
			readFindText: async () => '',
			writeFindText: async () => { },
			readImage: async () => new Uint8Array(), writeImage: async () => { },
			readResources: async () => ({ resources: [], operation: 'copy' }),
			writeResources: async () => { },
			hasResources: async () => false,
		},
		onStatus: (message, error) => { if (error) errors.push(message); },
	}));
	root.append(widget.domNode);
	const input = widget.domNode.querySelector<HTMLInputElement>('input')!;
	assert.ok(input.valueAsNumber >= 8);
	assert.equal(configuration.inspect('editor.lineHeight').userLocalValue, undefined);
	assert.equal(widget.domNode.classList.contains('is-configured'), false);
	assert.equal(input.getAttribute('aria-label'), 'Line height');
	assert.equal(input.min, '8');
	await configuration.write('{ "editor.fontSize": 20, "editor.lineHeight": 0 }');
	assert.equal(input.value, isMacintosh ? '30' : '27');
	assert.equal(configuration.getValue('editor.lineHeight'), 0);
	assert.equal(widget.domNode.classList.contains('is-configured'), true);
	await configuration.write('{ "editor.fontSize": 20, "editor.lineHeight": 2 }');
	assert.equal(input.value, '40');
	input.value = '24';
	await configuration.updateValue('editor.fontSize', 21);
	assert.equal(input.value, '24', 'font size changes preserve an uncommitted line height edit');
	const change = async (value: string) => {
		input.value = value;
		input.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
		await nextTurn();
	};
	await change('24');
	assert.equal(configuration.getValue('editor.lineHeight'), 24);
	await configuration.updateValue('editor.fontSize', 30);
	assert.equal(input.value, '24');
	for (const invalid of ['0', '7', '81', '']) {
		await change(invalid);
		assert.equal(input.value, '24');
		assert.equal(configuration.getValue('editor.lineHeight'), 24);
	}
	assert.equal(errors.length, 4);
	widget.domNode.querySelector<HTMLButtonElement>('.ash-setting-item-actions-trigger')!.click();
	await actions.find(action => action.id === 'settings.resetSetting')!.run();
	await nextTurn();
	assert.equal(input.value, isMacintosh ? '45' : '41');
	assert.equal(configuration.inspect('editor.lineHeight').userLocalValue, undefined);
	assert.equal(widget.domNode.classList.contains('is-configured'), false);
	await configuration.updateValue('editor.fontSize', 20);
	assert.equal(input.value, isMacintosh ? '30' : '27');
});

test('font preferences show translated labels and the actual platform defaults', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		const defaults = new DefaultSettings();
		const layout = await loadChineseSettingsLayout();
		const fonts = layout.createSettingsLayout(defaults.all).find(category => category.id === 'editor-fonts')!;
		assert.equal(fonts.groups[0]?.title, '字体');
		assert.deepEqual(
			fonts.groups.flatMap(group => group.settings.map(setting => ({ id: setting.id, title: setting.title, type: setting.valueType }))),
			[
				{ id: 'editor.fontFamily', title: '字体', type: 'text' },
				{ id: 'editor.fontSize', title: '字号', type: 'number' },
				{ id: 'editor.lineHeight', title: '行高', type: 'number' },
				{ id: 'editor.fontLigatures', title: '字体连字', type: 'boolean' },
			],
		);
		const family = defaults.get('editor.fontFamily');
		assert.equal(family.valueType === 'text' && family.placeholder, '系统默认');
		assert.ok(family.description.includes(EDITOR_FONT_DEFAULTS.fontFamily));
		assert.ok(defaults.get('editor.fontSize').description.includes(String(EDITOR_FONT_DEFAULTS.fontSize)));
		assert.equal(defaults.get('editor.lineHeight').description, '编辑器每行的高度（像素）。');
		const appearance = layout.createSettingsLayout(defaults.all).find(category => category.id === 'chat-appearance')!;
		const tools = layout.createSettingsLayout(defaults.all).find(category => category.id === 'chat-tools')!;
		assert.equal(tools.descriptor.label, '工具');
		assert.equal(tools.groups[0].settings.find(setting => setting.id === 'chat.tools.autoExpandFailures')?.title, '展开失败命令的输出');
		assert.equal(appearance.descriptor.label, '外观');
		assert.equal(appearance.descriptor.description, '设置聊天消息、消息输入框和代码块的显示方式。');
		assert.deepEqual(appearance.groups.map(group => group.title), ['消息正文', '消息输入', '代码块', '聊天']);
		assert.deepEqual(appearance.groups[0]!.settings.map(setting => setting.id), ['chat.upvoteAnimation', 'chat.fontFamily', 'chat.fontSize']);
		assert.deepEqual(
			appearance.groups[1]!.settings.map(setting => [setting.id, setting.title, setting.configuration?.defaultValue]),
			[
				['chat.input.fontFamily', '字体', ''],
				['chat.input.fontSize', '字号', 13],
				['chat.input.lineHeight', '行高', 20],
			],
		);
		assert.deepEqual(
			appearance.groups[0]!.settings.map(setting => [setting.id, setting.title, setting.configuration?.defaultValue]),
			[['chat.upvoteAnimation', '有用回复动画', 'floatingThumbs'], ['chat.fontFamily', '字体', 'default'], ['chat.fontSize', '字号', 13]],
		);
		const width = appearance.groups[3]!.settings.find(setting => setting.id === 'chat.maxContentWidth')!;
		assert.equal(width.title, '内容最大宽度');
		assert.equal(width.configuration?.defaultValue, 768);
		const inputFamily = defaults.get('chat.input.fontFamily');
		assert.equal(inputFamily.valueType === 'text' && inputFamily.placeholder, '系统默认');
		assert.deepEqual(
			appearance.groups[2]!.settings.map(setting => [setting.id, setting.title, setting.configuration?.defaultValue]),
			[
				['chat.editor.fontFamily', '字体', ''],
				['chat.editor.fontSize', '字号', 0],
				['chat.editor.lineHeight', '行高', 0],
				['chat.editor.wordWrap', '自动换行', 'off'],
			],
		);
		const blocksFamily = defaults.get('chat.editor.fontFamily');
		assert.equal(blocksFamily.valueType === 'text' && blocksFamily.placeholder, '跟随编辑器');
	} finally {
		resetNlsResolver();
	}
});

test('settingsLayout is the single projection from registered settings to categories', () => {
	const defaults = new DefaultSettings();
	const layout = createSettingsLayout(defaults.all);
	const model = new SettingsEditorModel(defaults.all);
	assert.equal(findSettingCategory(layout, 'workbench.browser.openLinks'), 'browser');
	assert.equal(findSettingCategory(layout, 'chat.tools.autoExpandFailures'), 'chat-tools');
	assert.equal(findSettingCategory(layout, 'inlineChat.affordance'), 'chat-inline');
	assert.deepEqual(layout.find(category => category.id === 'browser')?.groups.find(group => group.id === 'downloads')?.settings.map(setting => setting.id), [
		'workbench.browser.downloadDirectory', 'workbench.browser.askBeforeDownload',
	]);
	assert.equal(findSettingCategory(layout, 'comments.thread.experimental.style'), 'github');
	assert.equal(findSettingCategory(layout, 'comments.openView'), 'github');
	assert.equal(findSettingCategory(layout, 'comments.thread.confirmOnCollapse'), 'github');
	assert.equal(findSettingCategory(layout, 'chat.showVersionPicker'), 'chat-appearance');

	assert.deepEqual(
		SettingsCategories.map(category => category.id),
		[
			'appearance',
			'profile',
			'layout',
			'screenshot',
			'debugging',
			'settings-editor',
			'startup',
			'browser',
			'editor-fonts',
			'editor-display',
			'editor-editing',
			'editor-suggestions',
			'editor-language',
			'editor-search',
			'editor-diff',
			'editor-files',
			'editor-opening',
			'accessibilitySignals',
			'accessibility',
			'media-preview',
			'explorer',
			'search',
			'source-control',
			'extensions',
			'terminal',
			'voice-input',
			'display-language',
			'updates',
			'network',
			'interaction',
			'chat-usage',
			'chat-appearance',
			'chat-inline',
			'chat-sharing',
			'agents',
			'chat-tools',
			'teams',
			'memory',
			'agent-defaults',
			'models',
			'rules',
			'sandbox',
			'execution-trace',
			'hooks',
			'github',
		],
	);
	assert.deepEqual(
		model.settings.map(setting => setting.id),
		defaults.all.map(setting => setting.id),
	);
	assert.equal(findSettingCategory(layout, AccessibilityConfiguration.underlineLinks), 'accessibility');
	for (const id of ['editor.accessibilitySupport', 'workbench.reduceMotion', 'workbench.reduceTransparency']) {
		assert.equal(findSettingCategory(layout, id), 'accessibility');
	}
	const accessibilitySettings = defaults.all.filter(setting => !setting.configuration.source && setting.id.startsWith('accessibility.'));
	assert.ok(accessibilitySettings.some(setting => setting.id.startsWith('accessibility.signals.')));
	assert.ok(accessibilitySettings.some(setting => setting.id.startsWith('accessibility.verbosity.')));
	assert.ok(accessibilitySettings.some(setting => setting.id === 'accessibility.signalOptions.volume'));
	for (const setting of accessibilitySettings) {
		const category = setting.id === AccessibilityVerbositySettingId.ChatScreenshot ? 'screenshot'
			: setting.id.startsWith('accessibility.signal') ? 'accessibilitySignals' : 'accessibility';
		assert.equal(findSettingCategory(layout, setting.id), category, setting.id);
		assert.equal(layout.flatMap(category => category.groups.flatMap(group => group.settings)).filter(item => item.id === setting.id).length, 1, setting.id);
	}
	using tree = new SettingsTreeModel<ISetting>();
	tree.setChildren(settingsRootNodes(layout));
	const features = new TOCTreeModel(tree).children.find(node => node.element.id === 'group.features');
	assert.ok(features);
	assert.deepEqual(
		[...features.children!].slice(0, 3).map(node => node.element.id),
		['accessibilitySignals', 'accessibility', 'media-preview'],
	);
	assert.equal(findSettingCategory(layout, LocalizationConfiguration.locale), 'display-language');
	assert.equal(findSettingCategory(layout, 'workbench.commandPalette.history'), 'interaction');
	for (const key of ['extensions.ignoreRecommendations', 'extensions.showRecommendationsOnlyOnDemand']) {
		assert.equal(findSettingCategory(layout, key), 'extensions');
	}
	assert.equal(findSettingCategory(layout, 'chat.customizations.marketplace.enabled'), 'extensions');
	assert.ok([...features.children!].some(node => node.element.id === 'extensions'));
	assert.equal(findSettingCategory(layout, 'workbench.externalUriOpeners'), 'browser');
	assert.equal(defaults.get('workbench.externalUriOpeners').valueType, 'stringMap');
	assert.equal(findSettingCategory(layout, HoverConfiguration.delay), 'interaction');
	assert.equal(findSettingCategory(layout, SashConfiguration.size), 'interaction');
	assert.equal(findSettingCategory(layout, DictationConfiguration.backend), 'voice-input');
	assert.equal(findSettingCategory(layout, DictationConfiguration.model), 'voice-input');
	assert.equal(findSettingCategory(layout, DictationConfiguration.modelLoadTiming), 'voice-input');
	const loadTiming = defaults.get(DictationConfiguration.modelLoadTiming);
	assert.equal(loadTiming.configuration.defaultValue, 'onDemand');
	assert.equal(loadTiming.valueType, 'select');
	if (loadTiming.valueType === 'select') {
		assert.deepEqual(loadTiming.options.map(option => option.value), ['onDemand', 'startup']);
	}
	assert.equal(findSettingCategory(layout, 'chat.defaultModel'), undefined);
	assert.equal(findSettingCategory(layout, 'chat.editing.autoAcceptDelay'), 'agent-defaults');
	assert.equal(findSettingCategory(layout, 'chat.canvases.enabled'), 'agent-defaults');
	assert.equal(defaults.get('chat.editing.autoAcceptDelay').valueType, 'number');
	assert.equal(findSettingCategory(layout, WorkbenchConfiguration.colorTheme), 'appearance');
	assert.equal(findSettingCategory(layout, WorkbenchConfiguration.fontAliasing), isMacintosh || (isWindows && !isWeb) ? 'appearance' : undefined);
	assert.equal(findSettingCategory(layout, 'workbench.tips.enabled'), 'appearance');
	assert.equal(defaults.get('workbench.tips.enabled').valueType, 'boolean');
	assert.equal(configurationRegistry.getConfiguration('workbench.tips.enabled')?.defaultValue, true);
	assert.equal(findSettingCategory(layout, WorkbenchConfiguration.modernUI), 'appearance');
	const styleCard = layout.find(category => category.id === 'appearance')?.groups.find(group => group.id === 'style');
	assert.equal(styleCard?.title, 'Workbench Style');
	assert.deepEqual(styleCard?.settings.map(setting => setting.id), workbenchStyleSettings);
	assert.equal(findSettingCategory(layout, 'chat.viewSessions.orientation'), 'layout');
	assert.equal(findSettingCategory(layout, StartupEditorConfigurationKey), 'startup');
	if (isWindows || isMacintosh) {
		assert.equal(findSettingCategory(layout, 'window.runOnStartup'), 'startup');
		const runOnStartup = defaults.get('window.runOnStartup');
		assert.equal(runOnStartup.valueType, 'boolean');
		assert.equal(runOnStartup.configuration.defaultValue, false);
		assert.equal(runOnStartup.configuration.scope, ConfigurationScope.APPLICATION);
		assert.throws(() => runOnStartup.configuration.parse('true'), /boolean/);
		assert.equal(findSettingCategory(layout, 'window.reuseAgentWindow'), 'startup');
		const reuseAgentWindow = defaults.get('window.reuseAgentWindow');
		assert.equal(reuseAgentWindow.configuration.defaultValue, true);
		assert.equal(reuseAgentWindow.configuration.scope, ConfigurationScope.APPLICATION);
		assert.equal(reuseAgentWindow.configuration.parse(false), false);
		assert.throws(() => reuseAgentWindow.configuration.parse('false'), /boolean/);
	}
	assert.equal(findSettingCategory(layout, 'window.startupWindow'), 'startup');
	const startupWindow = defaults.get('window.startupWindow');
	assert.equal(startupWindow.valueType, 'select');
	assert.equal(startupWindow.configuration.defaultValue, 'ide');
	assert.equal(startupWindow.configuration.scope, ConfigurationScope.APPLICATION);
	if (startupWindow.valueType === 'select') {
		assert.deepEqual(
			startupWindow.options.map(option => option.value),
			['ide', 'agents'],
		);
	}
	assert.throws(() => startupWindow.configuration.parse('unknown'), /Unknown startup window/);
	assert.equal(findSettingCategory(layout, 'window.restoreWindows'), 'startup');
	assert.equal(findSettingCategory(layout, 'window.newWindowDimensions'), 'startup');
	assert.equal(findSettingCategory(layout, 'window.restoreFullscreen'), 'startup');
	assert.equal(findSettingCategory(layout, 'workbench.editor.restoreEditors'), 'startup');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN');
	assert.equal(chinese?.bundles['ash.settings']?.['categories.extensions.label'], '扩展');
	assert.equal(chinese?.bundles['ash.settings']?.['categories.extensions.description'], '设置扩展管理和推荐行为。');
	assert.equal(chinese?.bundles['ash.settings']?.['categories.startup.label'], '启动');
	assert.equal(chinese?.bundles.ash?.['settings.workbench.startup.group.label'], '启动时的编辑器');
	assert.equal(chinese?.bundles.ash?.['window.restoreWindows.all'], '全部窗口');
	assert.equal(chinese?.bundles.ash?.['window.startupWindow.title'], '启动窗口');
	assert.equal(chinese?.bundles.ash?.['window.runOnStartup.title'], '开机自启');
	assert.equal(chinese?.bundles.ash?.['window.reuseAgentWindow.title'], '复用 Agent 窗口');
	assert.equal(chinese?.bundles.ash?.['window.startupWindow.agents'], 'Agent 窗口');
	assert.equal(chinese?.bundles.ash?.['window.newWindowDimensions.title'], '新窗口尺寸');
	assert.equal(chinese?.bundles.ash?.['window.restoreFullscreen.title'], '恢复全屏');
	assert.equal(chinese?.bundles.ash?.['workbench.editor.restoreEditors.title'], '恢复编辑器');
	assert.equal(chinese?.bundles.ash?.['workbench.tips.enabled.title'], '空编辑器提示');
	assert.equal(chinese?.bundles.ash?.['settings.dictation.group'], '语音输入');
	assert.equal(chinese?.bundles.ash?.['dictation.cleanup.title'], '智能整理听写文本');
	assert.equal(chinese?.bundles.ash?.['dictation.instructions.edit'], '编辑指令');
	assert.equal(chinese?.bundles.ash?.['dictation.modelLoadTiming.title'], '本地听写模型加载时机');
	assert.equal(chinese?.bundles.ash?.['dictation.cloudModel.title'], '转写模型');
	assert.equal(chinese?.bundles.ash?.['dictation.subscription.title'], 'ChatGPT 听写');
	assert.equal(
		defaults.all.some(setting => Object.values(SessionsConfiguration).includes(setting.id)),
		false,
	);
	assert.equal(findSettingCategory(layout, WorkbenchConfiguration.activityBarLocation), 'layout');
	const iconThemeSetting = defaults.get(WorkbenchConfiguration.iconTheme);
	assert.equal(iconThemeSetting.valueType, 'select');
	if (iconThemeSetting.valueType === 'select') {
		assert.equal(
			iconThemeSetting.options.some(option => option.value === iconThemeSetting.configuration.defaultValue),
			true,
		);
	}
	assert.equal(findSettingCategory(layout, WorkbenchConfiguration.modernUIEditorTabStyle), 'editor-opening');
	const tabStyleSetting = defaults.get(WorkbenchConfiguration.modernUIEditorTabStyle);
	assert.equal(tabStyleSetting.valueType, 'select');
	if (tabStyleSetting.valueType === 'select') {
		assert.equal(tabStyleSetting.configuration.defaultValue, 'connected');
		assert.deepEqual(
			tabStyleSetting.options.map(option => option.value),
			['connected', 'pill'],
		);
	}
	assert.equal(findSettingCategory(layout, 'breadcrumbs.filePath'), 'editor-display');
	assert.equal(findSettingCategory(layout, 'breadcrumbs.symbolPath'), 'editor-display');
	assert.equal(findSettingCategory(layout, 'workbench.editorLargeFileConfirmation'), 'editor-files');
	assert.equal(findSettingCategory(layout, CodeEditorConfiguration.fontFamily), 'editor-fonts');
	assert.equal(findSettingCategory(layout, CodeEditorConfiguration.renderWhitespace), 'editor-display');
	assert.equal(findSettingCategory(layout, CodeEditorConfiguration.renderControlCharacters), 'editor-display');
	assert.equal(findSettingCategory(layout, ContentSearchConfiguration.maxResults), 'search');
	assert.equal(findSettingCategory(layout, 'scm.diffDecorationsIgnoreTrimWhitespace'), 'source-control');
	assert.deepEqual(
		layout
			.find(category => category.id === 'terminal')
			?.groups.flatMap(group => group.settings.map(setting => setting.id))
			.sort(),
		[
			'terminal.integrated.cursorBlinking',
			'terminal.integrated.cursorStyle',
			'terminal.integrated.cursorStyleInactive',
			'terminal.integrated.cursorWidth',
			'terminal.integrated.defaultLocation',
			'terminal.integrated.fontFamily',
			'terminal.integrated.fontSize',
			'terminal.integrated.letterSpacing',
			'terminal.integrated.lineHeight',
			'terminal.integrated.minimumContrastRatio',
			'terminal.integrated.scrollback',
			'terminal.integrated.shellIntegration.history',
		],
	);
	assert.equal(findSettingCategory(layout, DictationConfiguration.backend), 'voice-input');
	assert.equal(findSettingCategory(layout, DictationConfiguration.cloudProvider), 'voice-input');
	assert.equal(findSettingCategory(layout, DictationConfiguration.model), 'voice-input');
	assert.equal(
		defaults.all.some(setting => setting.id === GitConfiguration.autofetch),
		true,
	);
	assert.equal(findSettingCategory(layout, GitConfiguration.autofetch), 'extension.ash.git');
	assert.equal(configurationRegistry.getConfiguration(GitConfiguration.autofetch)?.defaultValue, false);
	assert.equal(configurationRegistry.getConfiguration(GitConfiguration.autofetchPeriod)?.defaultValue, 180);
	assert.equal(findSettingCategory(layout, GitConfiguration.rebaseWhenSync), 'extension.ash.git');
	assert.equal(configurationRegistry.getConfiguration(GitConfiguration.rebaseWhenSync)?.defaultValue, false);
	assert.equal(defaults.get(GitConfiguration.rebaseWhenSync).valueType, 'boolean');
	assert.equal(
		defaults.all.every(setting => ['boolean', 'number', 'numberWithOptions', 'select', 'text', 'array', 'stringMap', 'complex'].includes(setting.valueType)),
		true,
	);
	assert.equal(defaults.get('git.ignoredRepositories').valueType, 'array');
	const themeSetting = defaults.get(WorkbenchConfiguration.colorTheme);
	assert.equal(themeSetting.valueType, 'select');
	if (themeSetting.valueType === 'select') {
		using contributedTheme = WorkbenchThemesRegistry.registerColorTheme({
			...darkColorTheme,
			id: 'test-preferences-dynamic-theme',
			label: 'Dynamic test theme',
		});
		assert.equal(
			themeSetting.options.some(option => option.value === 'test-preferences-dynamic-theme'),
			true,
		);
	}
	const modernUI = defaults.get(WorkbenchConfiguration.modernUI);
	assert.equal(modernUI.title, 'Modern UI');
	assert.equal(modernUI.configuration.defaultValue, true);
	assert.equal(modernUI.valueType, 'boolean');

	model.dispose();
});

test('Settings layout matching preserves literal dots, wildcard groups and input order across rebuilds', () => {
	const defaults = new DefaultSettings();
	const first = { ...defaults.get('editor.minimap.enabled'), id: 'editor.minimap.first' };
	const second = { ...first, id: 'editor.minimap.second[preview]' };
	const locale = defaults.get(LocalizationConfiguration.locale);
	const projected = (settings: readonly ISetting[]) => createSettingsLayout(settings).flatMap(category => category.groups.flatMap(group => group.settings.map(setting => [category.id, setting.id, setting.title])));
	assert.deepEqual(projected([second, locale, first]), [
		['editor-display', second.id, second.title],
		['editor-display', first.id, first.title],
		['display-language', locale.id, locale.title],
	]);
	assert.deepEqual(projected([{ ...first, title: 'Updated metadata' }]), [['editor-display', first.id, 'Updated metadata']]);
	assert.throws(() => createSettingsLayout([{ ...locale, id: 'workbenchXlocale' }]), /missing from settingsLayout/u);
});

test('feature settings navigation and groups capture the language initialized before module loading', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		const layout = await loadChineseSettingsLayout();
		const style = new DefaultSettings().get(WorkbenchConfiguration.modernUI);
		assert.equal(style.title, '现代界面');
		assert.equal(style.description, '在编辑器窗口中以圆角浮动卡片显示侧栏和面板。智能体窗口保留独立布局。');
		assert.equal(findSettingCategory(layout.createSettingsLayout(new DefaultSettings().all), WorkbenchConfiguration.modernUI), 'appearance');
		assert.equal(layout.SettingsCategories.find(category => category.id === 'appearance')?.groups.find(group => group.id === 'style')?.label, '工作台样式');
		assert.equal(layout.SettingsCategories.find(category => category.id === 'github')?.groups.find(group => group.id === 'review-comments')?.label, '审阅评论');
		assert.equal(layout.SettingsCategories.find(category => category.id === 'browser')?.groups.find(group => group.id === 'downloads')?.label, '下载');
		const application = layout.SettingsNavigation.find(group => group.id === 'application');
		assert.ok(application);
		assert.equal(application.label, '应用');
		assert.deepEqual(application.categories.map(category => category.label), ['显示语言', '更新', '网络', '交互']);
		assert.equal(application.categories.find(category => category.id === 'interaction')?.description, '调整悬停反馈和调整大小手柄。');
		const category = layout.SettingsCategories.find(category => category.id === 'terminal');
		assert.ok(category);
		assert.equal(category.label, '终端');
		assert.equal(category.description, '设置终端字体、光标外观、对比度和回滚行数。');
		const group = layout.createSettingsLayout(new DefaultSettings().all).find(category => category.id === 'terminal')?.groups[0];
		assert.equal(group?.title, '终端');
		assert.equal(group?.description, category.description);
		for (const [id, title, description] of [
			['accessibilitySignals', '辅助功能信号', '设置工作台事件的声音提示和播报。'],
			['media-preview', '媒体预览', '设置图片缩放和媒体播放。'],
			['accessibility', '辅助功能', '设置屏幕阅读器支持、辅助功能帮助、动态效果、透明度和链接可见性。'],
		]) {
			const feature = layout.createSettingsLayout(new DefaultSettings().all).find(category => category.id === id)!;
			assert.equal(feature.descriptor.label, title);
			assert.equal(feature.descriptor.description, description);
			assert.equal(feature.groups[0]?.title, title);
			assert.equal(feature.groups[0]?.description, description);
		}
		resetNlsResolver();
		assert.equal(category.label, '终端', 'loaded navigation retains its startup language');
	} finally {
		resetNlsResolver();
	}
});

test('SettingsLayout validates stable configuration identities', () => {
	const fontFamily = new DefaultSettings().get(CodeEditorConfiguration.fontFamily);
	const layout = new SettingsLayout('editor', [
		{
			id: 'typography',
			title: 'Typography',
			description: 'Editor typography.',
			settings: [fontFamily],
		},
	]);

	assert.equal(layout.nodes[0]?.element.id, 'editor.group.typography');
	assert.equal(layout.nodes[0]?.children?.[0]?.element.id, CodeEditorConfiguration.fontFamily);
	assert.deepEqual(layout.nodes[0]?.children?.[0]?.element.keywords, [CodeEditorConfiguration.fontFamily]);
	assert.throws(
		() =>
			new SettingsLayout('editor', [
				{
					id: 'typography',
					title: 'Typography',
					description: '',
					settings: [fontFamily, fontFamily],
				},
			]),
		/Duplicate Settings setting ID/,
	);
	assert.throws(() => new SettingsLayout('', []), /TOC ID must not be empty/);
	assert.throws(
		() =>
			new SettingsLayout('editor', [
				{
					id: 'typography',
					title: 'Typography',
					description: '',
					settings: [{ ...fontFamily, id: 'editor.font\0Family' }],
				},
			]),
		/must not contain control characters/,
	);
});

test('Settings search normalizes pasted setting syntax and matches complete metadata terms', () => {
	const query = new SettingsSearchQuery('  "Editor.Font: Family"  ');

	assert.equal(query.text, 'editor.font family');
	assert.equal(
		query.matches({
			title: 'Font family',
			description: 'Configure the editor font.',
			keywords: ['editor.fontFamily'],
		}),
		true,
	);
	assert.equal(
		query.matches({
			title: 'Font size',
			description: 'Configure the editor font size.',
		}),
		false,
	);
});

test('Settings ordinary search matches IDs and combines them with metadata words', () => {
	const metadata = { id: 'editor.fontFamily', title: 'Font family', description: 'Editor typography.' };
	assert.deepEqual(
		['editor.fontFamily', 'EDITOR.FONT', 'editor.font typography', 'font missing'].map(query => new SettingsSearchQuery(query).matches(metadata)),
		[true, true, true, false],
	);
	assert.equal(new SettingsSearchQuery('typography').matches({ title: 'Font family', description: 'Editor typography.' }), true);
});

test('Settings search composes setting ID and text filters', () => {
	const query = new SettingsSearchQuery('@id:editor.font* editor');

	assert.equal(query.matches({ id: 'editor.fontFamily', title: 'Font family', description: 'Editor typography.' }), true);
	assert.equal(query.matches({ id: 'editor.fontSize', title: 'Font size', description: 'Editor typography.' }), true);
	assert.equal(query.matches({ id: 'workbench.fontFamily', title: 'Font family', description: 'Workbench typography.' }), false);
});

test('Settings search recognizes modified filters without treating them as text', () => {
	for (const value of ['@modified font', 'font @MODIFIED', 'font @modified @id:editor.font*']) {
		const query = new SettingsSearchQuery(value);
		assert.equal(query.text, 'font');
		assert.equal(query.isEmpty, false);
		assert.equal(query.matches({ id: 'editor.fontFamily', title: 'Font family', description: '' }), true);
		assert.notEqual(query.key, new SettingsSearchQuery(value.replace(/@modified/giu, '')).key);
	}
	assert.equal(new SettingsSearchQuery('@modified').text, '');
	assert.equal(new SettingsSearchQuery('@modified').isEmpty, false);
	assert.equal(new SettingsSearchQuery('@modifiedExtra').text, '@modifiedextra');
});

test('Settings search matches complete setting IDs without selecting prefixed IDs', () => {
	const query = new SettingsSearchQuery('@id:EDITOR.fontSize');
	const metadata = { title: 'Font size', description: 'Editor typography.' };

	assert.equal(query.matches({ ...metadata, id: 'editor.fontSize' }), true);
	assert.equal(query.matches({ ...metadata, id: 'chat.editor.fontSize' }), false);
	assert.equal(query.matches({ ...metadata, id: 'editor.fontSizeExtra' }), false);
	assert.equal(query.matches(metadata), false);
});

test('Modified Settings derives membership from accepted local overrides through reset, failure and reload', async () => {
	using resources = new DisposableStore();
	const registry = new ConfigurationRegistry();
	for (const [key, defaultValue] of [
		['modified.boolean', true],
		['modified.number', 1],
		['modified.text', 'Default'],
		['modified.default', true],
		['modified.language', true],
	] as const) {
		registry.registerConfiguration({
			key,
			defaultValue,
			parse: value => value,
			scope: ConfigurationScope.LANGUAGE_OVERRIDABLE,
		});
	}
	const pending = new DeferredPromise<void>();
	let blockWrites = false;
	using api = new (class extends TestConfigurationFiles {
		override async writeFile(...args: Parameters<TestConfigurationFiles['writeFile']>): ReturnType<TestConfigurationFiles['writeFile']> {
			if (blockWrites) await pending.p;
			return super.writeFile(...args);
		}
	})();
	const configuration = resources.add(new WorkspaceService({ registry, files: api }));
	const tree = resources.add(new SettingsTreeModel<string>(id => registry.getConfiguration(id) !== undefined && configuration.inspect(id).userLocalValue !== undefined));
	tree.setChildren(
		[...registry.getConfigurations(), 'service.status'].map(id => ({
			element: { kind: 'item', id, title: 'Preference', description: '', value: id },
		})),
	);
	tree.setQuery('@modified');
	resources.add(configuration.onDidChangeConfiguration(() => tree.refilter()));
	const visible = () => tree.visibleItems.map(item => item.id);
	assert.deepEqual(visible(), []);
	await configuration.write('{ "modified.boolean": false, "modified.number": 0, "modified.text": "", "modified.default": true, "[typescript]": { "modified.language": false } }');
	const configured = ['modified.boolean', 'modified.number', 'modified.text', 'modified.default'];
	assert.deepEqual(visible(), configured, 'presence includes explicit defaults and falsy values, without language-only or service state');
	tree.setQuery('preference @modified @id:modified.text');
	assert.deepEqual(visible(), ['modified.text']);
	tree.setQuery('@modified');
	blockWrites = true;
	const failedReset = configuration.updateValue('modified.default', undefined);
	const failure = assert.rejects(failedReset, /blocked save/);
	await Promise.resolve();
	assert.deepEqual(visible(), configured, 'pending writes do not change membership');
	await pending.error(new Error('blocked save'));
	await failure;
	assert.deepEqual(visible(), configured, 'failed writes retain the accepted state');
	blockWrites = false;
	await configuration.updateValue('modified.default', undefined);
	assert.deepEqual(visible(), configured.slice(0, -1));
	using restored = new WorkspaceService({ registry, files: api });
	await restored.reloadConfiguration();
	assert.deepEqual(
		[...registry.getConfigurations()].filter(id => restored.inspect(id).userLocalValue !== undefined),
		configured.slice(0, -1),
	);
});

test('Settings table of contents follows modified result counts through reset', async () => {
	using configuration = new WorkspaceService();
	using tree = new SettingsTreeModel<ISetting>(id => configurationRegistry.getConfiguration(id) !== undefined && configuration.inspect(id).userLocalValue !== undefined);
	tree.setChildren(settingsRootNodes(createSettingsLayout(new DefaultSettings().all)));
	using listener = configuration.onDidChangeConfiguration(() => tree.refilter());
	const toc = new TOCTreeModel(tree);
	const categories = () => toc.children.flatMap(node => node.children ?? [node]).map(node => node.element.id);
	tree.setQuery('@modified');
	assert.deepEqual(categories(), []);
	assert.equal(tree.countVisibleItems(), 0);
	const fontDefault = configuration.inspect(CodeEditorConfiguration.fontSize).defaultValue;
	await configuration.write(JSON.stringify({ [CodeEditorConfiguration.fontSize]: fontDefault }));
	assert.deepEqual(categories(), ['editor-fonts']);
	assert.equal(tree.countVisibleItems(), 1);
	tree.setQuery('@modified font');
	assert.deepEqual(categories(), ['editor-fonts']);
	await configuration.updateValue(CodeEditorConfiguration.fontSize, undefined);
	assert.deepEqual(categories(), []);
	assert.equal(tree.countVisibleItems(), 0);
	tree.setQuery('');
	assert.ok(categories().includes('editor-fonts'), 'clearing the query restores the browsing directory');
});

test('Settings search categories follow matched settings for text and ID filters', () => {
	using tree = new SettingsTreeModel<ISetting>();
	tree.setChildren(settingsRootNodes(createSettingsLayout(new DefaultSettings().all)));
	const toc = new TOCTreeModel(tree);
	const categories = () => toc.children.flatMap(node => node.children ?? [node]).map(node => node.element.id);
	tree.setQuery('@id:editor.wordWrap');
	assert.equal(tree.isSearching, true);
	assert.deepEqual(categories(), ['editor-display']);
	assert.equal(tree.countVisibleItems(), 1);
	tree.setQuery('word wrap');
	assert.ok(categories().includes('editor-display'));
	tree.setQuery('@id:ash.nonexistent.setting');
	assert.deepEqual(categories(), []);
	tree.setQuery('@id:editor.fontSize');
	assert.deepEqual(categories(), ['editor-fonts']);
	tree.setQuery('');
	assert.equal(tree.isSearching, false);
	assert.ok(categories().includes('display-language'));
});

test('Models Settings requires a separately registered secret storage status service', () => {
	using services = new InstantiationService();
	services.registerInstance(ILanguageModelsService, { _serviceBrand: undefined } as ILanguageModelsService);
	using resources = new DisposableStore();
	assert.throws(() => createContributedSettingsSection(services, resources, h(browserEnvironment.window.document, 'div'), 'workbench', languageModelSettings), /Unknown service: secretStorageStatusService/);
});

test('Models Settings keeps loading API connections when the model catalog changes', async () => {
	using disposables = new DisposableStore();
	const ownerDocument = browserEnvironment.window.document;
	ownerDocument.body.replaceChildren();
	const root = h(ownerDocument, 'div');
	ownerDocument.body.append(root);
	const configuration = disposables.add(new WorkspaceService());
	const contextView = disposables.add(new BrowserContextViewService(root));
	const changed = disposables.add(new Emitter<void>());
	const model = { provider: 'openai', model: 'gpt-test' };
	let catalog = [{ model, displayName: 'GPT Test' }];
	let resolveProviders!: (
		providers: readonly {
			connection: string;
			provider: string;
			displayName: string;
			apiKeyPolicy: 'required';
			apiKeyConfigured: boolean;
		}[],
	) => void;
	const providers = new Promise<
		readonly {
			connection: string;
			provider: string;
			displayName: string;
			apiKeyPolicy: 'required';
			apiKeyConfigured: boolean;
		}[]
	>(resolve => {
		resolveProviders = resolve;
	});
	const chat = {
		onDidChangeModels: changed.event,
		listModelCatalog: async () => catalog,
		listModelProviders: () => providers,
		setModelPreferences: async () => { },
		listCustomModelProviders: async () => [],
		isModelVisible: () => true,
	} as unknown as IChatService;
	const services = disposables.add(new InstantiationService());
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, {
		_serviceBrand: undefined,
		onDidChangeHooks: Event.None,
		list: async () => {
			throw new Error('Unexpected Hook read in Skill fixture');
		},
	});
	const localTranscription = disposables.add(new NullLocalTranscriptionService());
	services.registerInstance(ILocalTranscriptionModelService, localTranscription);
	services.registerInstance(ILocalTranscriptionService, localTranscription);
	services.registerInstance(ConfigurationServiceId, configuration);
	services.registerInstance(ChatServiceId, chat);
	services.registerInstance(INotificationService, disposables.add(new TestNotificationService()));
	services.registerInstance(ILanguageModelsService, chat as unknown as ILanguageModelsService);
	services.registerInstance(IDialogService, { _serviceBrand: undefined } as IDialogService);
	services.registerInstance(ISecretStorageStatusService, {
		_serviceBrand: undefined,
		readState: async () => ({ status: 'available' }),
		authorizeAccess: async () => ({ status: 'available' }),
	});
	services.registerInstance(IAgentExecutionSettingsService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		read: async () => ({
			revision: 1,
			settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' },
		}),
		configure: async () => { },
	});
	services.registerInstance(IContextViewService, disposables.add(new BrowserContextViewService(root)));
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		show: () => true,
		getOpenAriaHint: () => undefined,
		disableHint: async () => { },
		showAccessibleViewHelp: () => { },
		dispose() { },
		[Symbol.dispose]() { },
	});
	services.registerSingleton(ICommandService, () => new CommandService(services));
	services.registerSingleton(IContextKeyService, () => new ContextKeyService());
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu: () => { }, hideContextMenu: () => { } });
	const panel = createContributedSettingsSection(services, disposables, root, 'workbench', languageModelSettings) as SettingsPageRenderer<SettingsSectionReference>;
	const modelTree = disposables.add(new SettingsTreeModel<SettingsSectionReference>());
	disposables.add(
		new SettingsTree(root, {
			model: modelTree,
			rootClassName: 'ash-models-settings',
			groupClassName: 'ash-settings-content-group',
			groupDescriptionClassName: 'ash-settings-group-description',
			itemsClassName: 'ash-settings-list',
			renderReference: header => panel.renderItem(header),
			renderItem: item => panel.renderItem(item.value),
		}),
	);
	disposables.add(panel.onDidChange(() => modelTree.setChildren(panel.getNodes())));
	panel.setVisible(true);
	modelTree.setNavigationTarget('models.catalog');
	await nextTurn();
	assert.equal(root.querySelector('.ash-models-settings-model-copy > span')?.textContent, 'GPT Test');
	const retainedModel = root.querySelector('.ash-models-settings-model-row');
	modelTree.setNavigationTarget(undefined);
	catalog = [{ model, displayName: 'GPT Test Updated' }];
	changed.fire();
	const providerObservation = {
		connection: 'openai', provider: 'openai', displayName: 'OpenAI API', apiKeyPolicy: 'required' as const, apiKeyConfigured: false,
		access: 'apiKey' as const, configured: false,
		selection: { type: 'credentialsNotReady' as 'credentialsNotReady' | 'selected' },
		catalog: { connection: 'openai', provider: 'openai', freshness: 'staticOnly' as 'staticOnly' | 'fresh', issues: [] },
	};
	resolveProviders([providerObservation]);
	await nextTurn();
	assert.equal(root.querySelector('[data-settings-tree-item-id="models.providers.openai"] .ash-settings-card-title')?.textContent, 'OpenAI API');
	const connectionStatus = root.querySelector('[data-settings-tree-item-id="models.providers.openai"] .ash-settings-section-description')!;
	assert.equal(connectionStatus.textContent, 'Credentials not ready');
	assert.equal(root.querySelector('.ash-models-settings-model-row'), retainedModel);
	assert.equal(root.querySelector('.ash-models-settings-model-copy > span')?.textContent, 'GPT Test Updated');
	let refreshes = 0;
	disposables.add(panel.onDidChange(() => refreshes++));
	const providerName = root.querySelector('[data-settings-tree-item-id="models.providers.openai"] .ash-settings-card-title')!.firstChild;
	catalog = [{ model, displayName: 'GPT Test Context Updated' }];
	providerObservation.catalog.freshness = 'fresh';
	providerObservation.configured = true;
	changed.fire();
	await nextTurn();
	assert.equal(root.querySelector('.ash-models-settings-model-copy > span')?.textContent, 'GPT Test Context Updated');
	assert.equal(root.querySelector('.ash-models-settings-model-row'), retainedModel);
	assert.equal(root.querySelector('[data-settings-tree-item-id="models.providers.openai"] .ash-settings-card-title')!.firstChild, providerName);
	assert.equal(refreshes, 1, 'The renamed model updates its tree metadata without remounting the provider controls');
	providerObservation.displayName = 'OpenAI API Updated';
	changed.fire();
	await nextTurn();
	assert.equal(root.querySelector('[data-settings-tree-item-id="models.providers.openai"] .ash-settings-card-title')?.textContent, 'OpenAI API Updated');
	assert.equal(refreshes, 2, 'Connection metadata changes update their own tree row');
	providerObservation.selection = { type: 'selected' };
	changed.fire();
	await nextTurn();
	assert.equal(connectionStatus.textContent, 'Profile default');
	assert.equal(root.querySelector('[data-settings-tree-item-id="models.providers.openai"] .ash-settings-section-description'), connectionStatus);
});

test('Models Settings sorts enabled models on entry and keeps their order until the next visit', async () => {
	using resources = new DisposableStore();
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const catalog = [
		{ model: { provider: 'first', model: 'newest' }, displayName: 'First newest', longContext: null },
		{ model: { provider: 'first', model: 'older' }, displayName: 'First older', longContext: null },
		{ model: { provider: 'second', model: 'newest' }, displayName: 'Second', longContext: null },
		{ model: { provider: 'third', model: 'newest' }, displayName: 'Third', longContext: null },
	];
	const enabled = new Set<string>(['Third']);
	const changed = resources.add(new Emitter<void>());
	const models: ILanguageModelsService = {
		_serviceBrand: undefined,
		readApprovalReviewModel: async () => ({ type: 'automatic' }),
		setApprovalReviewModel: async () => { },
		setModelPreferences: async () => { },
		onDidChangeModels: changed.event,
		listModels: async () => catalog.filter(entry => enabled.has(entry.displayName)),
		getDefaultNewChatModel: () => undefined,
		rememberSelectedModel: async () => { },
		readModelAvailability: async () => ({ selected: 'unknown', configuredDefault: null, defaultAvailability: 'unknown' }),
		readModelDefaults: async () => ({ codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null, reasoningEffort: null }),
		saveReasoningEffort: async () => { },
		listModelCatalog: async () => catalog,
		listCustomModelProviders: async () => [],
		removeCustomModelProvider: async () => { },
		saveCustomModelProvider: async () => { },
		testProviderConnection: async () => ({ type: 'passed', modelIds: [] }),
		runModelDiagnostics: async () => undefined,
		testProviderModel: async () => ({ type: 'passed' }),
		listModelProviders: async () => [],
		readProviderSubscriptionQuota: async () => ({ plan: null, membershipStatus: null, monthly: null, renewal: null, limits: [] }),
		setProviderSubscriptionReuse: async () => { },
		setModelProviderApiKey: async () => { },
		removeModelProviderApiKey: async () => { },
		listAdvisorModels: async () => [],
		refreshModels: async () => catalog,
		isModelVisible: model => catalog.some(entry => entry.model.provider === model.provider && entry.model.model === model.model && enabled.has(entry.displayName)),
		setModelVisible: async (model, visible) => {
			const entry = catalog.find(entry => entry.model.provider === model.provider && entry.model.model === model.model)!;
			if (visible) {
				enabled.add(entry.displayName);
			} else {
				enabled.delete(entry.displayName);
			}
			changed.fire();
		},
		discoverProviderModels: async () => catalog,
	};
	const services = resources.add(new InstantiationService());
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, {
		_serviceBrand: undefined,
		onDidChangeHooks: Event.None,
		list: async () => {
			throw new Error('Unexpected Hook read in Skill fixture');
		},
	});
	services.registerInstance(ILanguageModelsService, models);
	services.registerInstance(IDialogService, { _serviceBrand: undefined } as IDialogService);
	services.registerInstance(ISecretStorageStatusService, {
		_serviceBrand: undefined,
		readState: async () => ({ status: 'available' }),
		authorizeAccess: async () => ({ status: 'available' }),
	});
	services.registerInstance(IAgentExecutionSettingsService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		read: async () => ({
			revision: 1,
			settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' },
		}),
		configure: async () => { },
	});
	services.registerInstance(ConfigurationServiceId, resources.add(new WorkspaceService()));
	services.registerInstance(INotificationService, resources.add(new TestNotificationService()));
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		show: () => true,
		getOpenAriaHint: () => undefined,
		disableHint: async () => { },
		showAccessibleViewHelp: () => { },
		dispose() { },
		[Symbol.dispose]() { },
	});
	services.registerSingleton(ICommandService, () => new CommandService(services));
	services.registerSingleton(IContextKeyService, () => new ContextKeyService());
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu: () => { }, hideContextMenu: () => { } });
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(root)));
	const content = createContributedSettingsSection(services, resources, root, 'workbench', languageModelSettings) as SettingsPageRenderer<SettingsSectionReference>;
	const tree = resources.add(new SettingsTreeModel<SettingsSectionReference>());
	resources.add(
		new SettingsTree(root, {
			model: tree,
			rootClassName: 'ash-models-settings',
			groupClassName: 'ash-settings-content-group',
			groupDescriptionClassName: 'ash-settings-group-description',
			itemsClassName: 'ash-settings-list',
			renderReference: header => content.renderItem(header),
			renderItem: item => content.renderItem(item.value),
		}),
	);
	resources.add(content.onDidChange(() => tree.setChildren(content.getNodes())));
	content.setVisible(true);
	await nextTurn();
	const names = (query?: InstanceType<typeof SettingsSearchQuery>): string[] => {
		tree.setChildren(content.getNodes(query));
		return [...root.querySelectorAll('.ash-models-settings-model-copy > span')].map(row => row.textContent!);
	};
	assert.deepEqual(names(), ['Third', 'First newest', 'First older', 'Second']);
	await models.setModelVisible(catalog[2].model, true);
	assert.deepEqual(names(), ['Third', 'First newest', 'First older', 'Second']);
	await models.setModelVisible(catalog[3].model, false);
	assert.deepEqual(names(), ['Third', 'First newest', 'First older', 'Second']);
	content.setVisible(true);
	assert.deepEqual(names(), ['Third', 'First newest', 'First older', 'Second'], 'Rerendering the same visit does not reset its order');
	content.setVisible(false);
	await models.setModelVisible(catalog[1].model, true);
	content.setVisible(true);
	assert.deepEqual(names(), ['First older', 'Second', 'First newest', 'Third']);
	const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
	search.value = 'first';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.deepEqual(names(), ['First older', 'First newest']);
	await models.setModelVisible(catalog[1].model, false);
	assert.deepEqual(names(), ['First older', 'First newest']);
	search.value = '';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.deepEqual(names(new SettingsSearchQuery('older')), ['First older']);
	assert.deepEqual(names(new SettingsSearchQuery('')), ['First older', 'Second', 'First newest', 'Third']);
	content.setVisible(false);
	content.setVisible(true);
	assert.deepEqual(names(), ['Second', 'First newest', 'First older', 'Third']);
});

test('Settings search updates a loaded category without touching a focused result in another category', () => {
	const document = browserEnvironment.window.document;
	using model = new SettingsTreeModel<string>();
	const group = (id: string) => ({ kind: 'group' as const, id, title: id, description: '' });
	const match = (id: string) => ({ element: { kind: 'item' as const, id, title: 'Match', description: '', value: id } });
	model.setChildren([{ element: group('loading') }, { element: group('editing'), children: [match('draft')] }]);
	model.setQuery('match');
	const updated: string[] = [];
	using tree = new SettingsTree(document.body, {
		model, rootClassName: 'root', groupClassName: 'group', groupDescriptionClassName: 'description', itemsClassName: 'items',
		renderItem: () => h(document, 'input'),
		updateItem: item => updated.push(item.id),
	});
	const draft = tree.getItemElement('draft') as HTMLInputElement;
	draft.value = 'Unsent';
	draft.focus();
	draft.setSelectionRange(1, 4);
	model.setNodeChildren('loading', [match('result')]);
	assert.equal(tree.getItemElement('result')?.isConnected, true);
	assert.deepEqual(updated, []);
	assert.equal(document.activeElement, draft);
	assert.deepEqual([draft.selectionStart, draft.selectionEnd], [1, 4]);
});

test('Settings tree preserves item identity while filtering and updating', () => {
	using disposables = new DisposableStore();
	const ownerDocument = browserEnvironment.window.document;
	ownerDocument.body.replaceChildren();
	const model = disposables.add(new SettingsTreeModel<string>());
	model.setChildren([
		{
			element: {
				kind: 'group',
				id: 'appearance.colors',
				title: 'Colors',
				description: 'Choose the active color scheme.',
			},
			children: [
				{
					element: {
						kind: 'item',
						id: 'appearance.colors.theme',
						title: 'Theme',
						description: 'Choose a theme.',
						value: 'Theme',
					},
				},
				{
					element: {
						kind: 'item',
						id: 'appearance.colors.font',
						title: 'Font family',
						description: 'Choose a UI font.',
						value: 'Font',
					},
				},
			],
		},
	]);
	const disposedItems: string[] = [];
	const renderer = disposables.add(
		new SettingsTree(ownerDocument.body, {
			model,
			rootClassName: 'test-settings-tree',
			groupClassName: 'test-settings-group',
			groupDescriptionClassName: 'test-settings-group-description',
			itemsClassName: 'test-settings-items',
			renderItem: item => {
				const element = h(ownerDocument, 'article');
				element.textContent = item.value;
				return element;
			},
			updateItem: (item, element) => {
				element.textContent = item.value;
			},
			disposeItem: item => disposedItems.push(item.id),
		}),
	);

	const themeElement = renderer.getItemElement('appearance.colors.theme');
	assert.ok(themeElement);
	model.setQuery('font family');
	assert.deepEqual(
		model.visibleItems.map(item => item.id),
		['appearance.colors.font'],
	);
	model.setQuery('');
	assert.equal(renderer.getItemElement('appearance.colors.theme'), themeElement);
	model.setNodeChildren('appearance.colors', [
		{
			element: {
				kind: 'item',
				id: 'appearance.colors.theme',
				title: 'Theme',
				description: 'Choose a theme.',
				value: 'Updated Theme',
			},
		},
	]);
	assert.equal(themeElement.textContent, 'Updated Theme');
	assert.deepEqual(disposedItems, ['appearance.colors.font']);
	assert.throws(
		() =>
			model.setChildren([
				{ element: { kind: 'item', id: 'duplicate', title: 'One', description: '', value: 'one' } },
				{ element: { kind: 'item', id: 'duplicate', title: 'Two', description: '', value: 'two' } },
			]),
		/Duplicate tree node ID/,
	);
});

test('SettingsEditor opens directly and updates registry-backed settings', async () => {
	using disposables = new DisposableStore();
	const ownerDocument = browserEnvironment.window.document;
	ownerDocument.body.replaceChildren();
	const root = h(ownerDocument, 'div');
	const trigger = h(ownerDocument, 'button');
	trigger.textContent = 'Open Settings';
	root.append(trigger);
	ownerDocument.body.append(root);
	trigger.focus();

	const copied: string[] = [];
	let menuActions: readonly IAction[] = [];
	let hideMenu: ((didCancel: boolean) => void) | undefined;
	const clipboardService: IClipboardService = {
		_serviceBrand: undefined,
		readText: async () => '',
		triggerPaste: () => undefined,
		read: async () => [],
		readFindText: async () => '',
		writeFindText: async () => { },
		readImage: async () => new Uint8Array(), writeImage: async () => { },
		readResources: async () => ({ resources: [], operation: 'copy' }),
		writeResources: async () => { },
		hasResources: async () => false,
		writeText: value => {
			copied.push(value);
			return Promise.resolve();
		},
	};
	const contextMenuProvider: ContextMenuService = {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom' as const,
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
		showContextMenu: options => {
			menuActions = options.getActions?.() ?? [];
			hideMenu = 'onHide' in options ? options.onHide : undefined;
		},
		hideContextMenu() { },
	};
	const configuration = disposables.add(new WorkspaceService());
	const languagePacksChanged = disposables.add(new Emitter<void>());
	const catalogs = [...productLanguagePackCatalogs];
	const languagePacks: ILanguagePackService = {
		_serviceBrand: undefined,
		onDidChange: languagePacksChanged.event,
		getBuiltInExtensionTranslationsUri: async () => undefined,
		whenReady: Promise.resolve(),
		catalogs,
		getCatalog: async locale => catalogs.find(catalog => catalog.locale === locale),
		getInstalledLanguages: async () => catalogs.map(catalog => ({ id: catalog.locale, label: catalog.localizedLanguageName })),
		refresh: async () => { },
	};
	const locale = disposables.add(createTestLocaleService(configuration, languagePacks));
	await locale.whenReady;
	const workbenchLocalization = disposables.add(new WorkbenchLocalizationService());
	disposables.add(toDisposable(() => resetNlsResolver()));
	const autoFetchChanged = disposables.add(new Emitter<void>());
	let autoFetch: false | true | 'all' = false;
	let autoFetchPeriod = 180;
	let rebaseWhenSync = false;
	const gitService = {
		onDidChangeAutoFetch: autoFetchChanged.event,
		get autoFetch() {
			return autoFetch;
		},
		get autoFetchPeriod() {
			return autoFetchPeriod;
		},
		setAutoFetch: async (value: false | true | 'all') => {
			autoFetch = value;
			autoFetchChanged.fire();
		},
		setAutoFetchPeriod: async (value: number) => {
			autoFetchPeriod = value;
			autoFetchChanged.fire();
		},
		setRebaseWhenSync: async (value: boolean) => {
			rebaseWhenSync = value;
			autoFetchChanged.fire();
		},
	};
	const model = { provider: 'openai', model: 'gpt-test' };
	const modelsChanged = disposables.add(new Emitter<void>());
	let modelVisible = true;
	const modelWrites: boolean[] = [];
	const savedKeys: string[] = [];
	const advisorModel = { provider: 'openai', model: 'gpt-6.1-sol' };
	const otherAdvisorModel = { provider: 'meta', model: 'muse-spark-1.3' };
	const hiddenAdvisors = new Set<string>();
	let advisor: import('../../../../services/chat/common/chatService.js').AdvisorConfig | null = {
		model: advisorModel,
		enabled: true,
		maxCalls: 5,
		maxOutputTokens: 4096,
		reasoningEffort: 'high',
	};
	const advisorWrites: (typeof advisor | null)[] = [];
	let rejectAdvisorSave = false;
	const chatService = {
		onDidBecomeReady: Event.None,
		onDidUpdateThread: Event.None,
		onDidChangeModels: modelsChanged.event,
		listModels: async () => [{ model, displayName: 'GPT Test' }],
		readAdvisorDefault: async () => advisor,
		saveAdvisorDefault: async (next: typeof advisor) => {
			if (rejectAdvisorSave) {
				throw new Error('Preference write failed');
			}
			advisor = next;
			advisorWrites.push(next);
		},
		listModelCatalog: async () => [
			{ model, displayName: 'GPT Test' },
			{ model: advisorModel, displayName: 'GPT-6.1 Sol' },
			{
				model: otherAdvisorModel,
				displayName: 'Muse Spark 1.3',
				defaultReasoningEffort: 'high',
				supportedReasoningEfforts: [{ effort: 'high' }],
			},
		],
		setModelPreferences: async () => { },
		listCustomModelProviders: async () => [],
		listModelProviders: async () => [
			{
				connection: 'openai',
				provider: 'openai',
				displayName: 'OpenAI API',
				apiKeyPolicy: 'required',
				apiKeyConfigured: savedKeys.length > 0,
			},
		],
		isModelVisible: (entry: typeof model) => (entry.model === model.model ? modelVisible : !hiddenAdvisors.has(entry.model)),
		setModelVisible: async (_model: typeof model, visible: boolean) => {
			modelWrites.push(visible);
			modelVisible = visible;
			modelsChanged.fire();
		},
		setModelProviderApiKey: async (_connection: string, key: string) => {
			savedKeys.push(key);
		},
		refreshModels: async () => [{ model, displayName: 'GPT Test' }],
	} as unknown as IChatService;
	const contextView = disposables.add(new BrowserContextViewService(root));
	let hookReads = 0;
	let hooksFailure = false;
	let openUserToml = 0;
	const firstHookEditorOpen = new DeferredPromise<void>();
	const secondHookEditorOpen = new DeferredPromise<void>();
	let sources: readonly HookSource[] = [
		{
			namespace: 'user',
			configPath: '/profile/hooks.toml',
			pausedEvents: [],
			hooks: [
				{
					id: 'user:hook:check',
					event: 'preToolUse',
					enabled: false,
					toolNames: ['shell-command'],
					program: '/program with spaces',
					args: ['two words', '"quote"'],
				},
			],
		},
	];
	const hooksChanged = disposables.add(new Emitter<void>());
	const firstHookRead = new DeferredPromise<void>();
	let nextHooksRead: Promise<readonly HookSource[]> | undefined;
	const hooksBackend: IAppServerHookApi = {
		_serviceBrand: undefined,
		onDidChangeHooks: hooksChanged.event,
		list: async sessionId => {
			hookReads++;
			void firstHookRead.complete();
			assert.equal(sessionId, 'session-hooks');
			if (hooksFailure) throw new Error('Invalid TOML');
			const pending = nextHooksRead;
			nextHooksRead = undefined;
			return pending ?? sources;
		},
	};
	const services = new InstantiationService();
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAgentSessionService, { onDidChangeSession: Event.None, onDidDeleteSession: Event.None, readRoleCatalog: async () => ({ agents: [], diagnostics: [] }) } as unknown as IAgentSessionService);
	services.registerInstance(IAppServerHookApi, hooksBackend);
	services.registerInstance(INotificationService, disposables.add(new TestNotificationService()));
	services.registerInstance(IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService);
	services.registerInstance(IAgentVoiceService, NullAgentVoiceService);
	services.registerInstance(ConfigurationServiceId, configuration);
	services.registerInstance(IContextKeyService, disposables.add(new ContextKeyService()));
	services.registerInstance(IExtensionService, disposables.add(new TestExtensionService()));
	services.registerInstance(ISpeechService, disposables.add(services.createInstance(SpeechService)));
	services.registerSingleton(IChatSpeechToTextService, () => services.createInstance(ChatSpeechToTextService));
	services.registerSingleton(IVoiceCodeTranscriptionClient, () => services.createInstance(VoiceCodeTranscriptionClient));
	services.registerInstance(ITelemetryService, NullTelemetryService);
	const skillsChanged = disposables.add(new Emitter<void>());
	let skillEnabled = true;
	const skillScopes: (string | undefined)[] = [];
	const skillMutations: unknown[][] = [];
	const skillId = { source: 'directory:skill-source:test', name: 'review' };
	services.registerInstance(IAppServerSkillApi, {
		_serviceBrand: undefined,
		onDidChangeSkills: skillsChanged.event,
		readTextResource: async () => {
			throw new Error('No Skill body in this test fixture');
		},
		list: async () => ({ generation: 0, skills: [] }),
		read: async sessionId => {
			skillScopes.push(sessionId);
			return {
				revision: 7,
				catalog: {
					generation: 1,
					skills: [
						{
							id: skillId,
							description: 'Review changes',
							contentDigest: 'sha256:review',
							enabled: skillEnabled,
							sourceKind: 'directory',
							compatible: true,
						},
					],
				},
				diagnostics: [],
			};
		},
		registerSource: async () => {
			throw new Error('Unexpected skill source registration');
		},
		setEnabled: async (...args) => {
			skillMutations.push(args);
			skillEnabled = args[1];
		},
	});
	services.registerInstance(IExtensionManagementService, {
		_serviceBrand: undefined,
		onDidChangeInstalled: Event.None,
	} as IExtensionManagementService);
	services.registerInstance(ILanguageServerService, {
		_serviceBrand: undefined,
		onDidChangeConfig: AshEvent.None,
		readEnablement: async () => undefined,
		setEnabled: async () => { throw new Error('Unexpected language server enablement change'); },
		control: async () => { },
		read: async () => ({ revision: 0, configurations: {}, servers: [] }),
		configure: async () => { },
		removeConfiguration: async () => { },
	});
	services.registerInstance(ICodeEditorService, { _serviceBrand: undefined, getActiveCodeEditor: () => null } as ICodeEditorService);
	services.registerInstance(IDialogService, disposables.add(new DialogService()));
	services.registerInstance(ClipboardServiceId, clipboardService);
	services.registerInstance(IContextMenuService, contextMenuProvider);
	services.registerInstance(IContextViewService, contextView);
	services.registerInstance(IHoverService, disposables.add(new HoverService(configuration, contextView, contextMenuProvider)));
	services.registerInstance(LocalizationServiceId, workbenchLocalization);
	disposables.add(CommandsRegistry.register('git.readSettings', () => ({ autoFetch, autoFetchPeriod, rebaseWhenSync })));
	disposables.add(CommandsRegistry.register('git.updateAutoFetch', async (_accessor, value) => gitService.setAutoFetch(value as false | true | 'all')));
	disposables.add(CommandsRegistry.register('git.updateAutoFetchPeriod', async (_accessor, value) => gitService.setAutoFetchPeriod(value as number)));
	disposables.add(CommandsRegistry.register('git.updateRebaseWhenSync', async (_accessor, value) => gitService.setRebaseWhenSync(value as boolean)));
	services.registerInstance(IServerEventApi, {
		_serviceBrand: undefined,
		subscribe: listener => autoFetchChanged.event(() => listener({ method: 'config/changed', params: { revision: 1, generation: 1 } })),
	});
	services.registerInstance(ChatServiceId, chatService);
	services.registerInstance(IChatWidgetService, disposables.add(services.createInstance(ChatWidgetService)));
	services.registerInstance(IAgentModelsService, {
		...createDisconnectedAgentModelsService(async operation => { throw new Error(`Unexpected ${operation}`); }),
		readDefaults: () => (chatService as unknown as ILanguageModelsService).readModelDefaults(),
	});
	services.registerInstance(ILanguageModelsService, chatService as unknown as ILanguageModelsService);
	services.registerInstance(IBrowserPasswordService, UnavailableBrowserPasswordService);
	services.registerInstance(ISecretStorageStatusService, {
		_serviceBrand: undefined,
		readState: async () => ({ status: 'available' }),
		authorizeAccess: async () => ({ status: 'available' }),
	});
	services.registerInstance(IAgentExecutionSettingsService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		read: async () => ({
			revision: 1,
			settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' },
		}),
		configure: async () => { },
	});
	const localTranscription = disposables.add(new NullLocalTranscriptionService());
	services.registerInstance(ILocalTranscriptionModelService, localTranscription);
	services.registerInstance(ILocalTranscriptionService, localTranscription);
	const descriptor = EditorPanes.getEditorPanes().find(candidate => candidate.id === SettingsEditorId);
	assert.ok(descriptor);
	services.registerInstance(ILocaleService, locale);
	assert.throws(() => descriptor.create({ instantiationService: services }), /Unknown service: languagePackService/);
	services.registerInstance(LanguagePackServiceId, languagePacks);
	assert.throws(() => descriptor.create({ instantiationService: services }), /Unknown service: preferencesService/);
	let capabilityReads = 0;
	services.registerInstance(IAgentCapabilitiesService, {
		_serviceBrand: undefined,
		isAvailable: true,
		onDidChange: Event.None,
		read: async () => {
			capabilityReads++;
			return {
				localProcessSandboxConfigured: true,
				sandboxBackends: ['mxc'],
				sandboxDiagnostics: [
					{
						backend: 'mxc',
						network: 'managed',
						readiness: { type: 'unsupported', reason: '<script>diagnostic</script>' },
					},
				],
				directoryGrantsReadable: true,
			};
		},
	});
	let toolReads = 0;
	let toolReadError = false;
	services.registerSingleton(ILanguageModelToolsService, () =>
		createTestLanguageModelToolsService({
			isAvailable: true,
			read: async () => {
				toolReads++;
				if (toolReadError) throw new Error('Catalog offline');
				return {
					sourceGroups: [],
					tools: [
						{
							name: 'read_file',
							category: 'read',
							description: 'Read a file.',
							source: 'local',
							sourceDetails: ['ash-app-server'],
							exposure: 'direct',
							authority: 'directoryRead',
						},
						{
							name: 'list_files', category: 'read', description: 'List files.',
							source: 'local', sourceDetails: ['Ash'], exposure: 'direct', authority: 'directoryRead',
						},
						{
							name: 'hidden_record', description: 'Internal <script>description</script>',
							source: 'mcp', sourceDetails: ['server-a'], exposure: 'hidden', authority: 'providerDefined',
						},
					],
				};
			},
		}),
	);
	const connectionChanged = disposables.add(new Emitter<RemoteConnectionState>());
	const connectionIdentityChanged = disposables.add(new Emitter<RemoteAgentConnection>());
	let connectionIdentity: RemoteAgentConnection = { kind: 'local', generation: 1 };
	services.registerInstance(ITraceSettingsService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		read: async () => ({ revision: 1, configured: null, recording: { type: 'disabled' } }),
		configure: async () => { },
	});
	let grepRevision = 4;
	const semanticQuery = '编辑器里的字太小了';
	const requestedSettings = new DeferredPromise<string[]>();
	const suggestedSettings = new DeferredPromise<string[]>();
	services.registerInstance(IAiSettingsSearchService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		isEnabled: async () => true,
		search(query, documents) {
			if (query !== semanticQuery) return Promise.resolve([]);
			void requestedSettings.complete(documents.map(doc => doc.id));
			return suggestedSettings.p;
		},
	});
	services.registerInstance(IFileDialogService, {
		_serviceBrand: undefined,
		pickFolderAndOpen: async () => {
			throw new Error('Unexpected folder open');
		},
		pickWorkspaceAndOpen: async () => {
			throw new Error('Unexpected workspace open');
		},
		showOpenDialog: async () => undefined,
		showSaveDialog: async () => undefined,
		pickFileToSave: async () => undefined,
		showSaveConfirm: async () => 2,
	});
	services.registerInstance(RemoteAgentServiceId, {
		_serviceBrand: undefined,
		onDidChangeConnectionState: connectionChanged.event,
		onDidChangeConnection: connectionIdentityChanged.event,
		connectionState: 'connected',
		get connection() {
			return connectionIdentity;
		},
		reconnect: async () => ({ kind: 'alreadyConnected' }),
		rollbackRuntime: async () => ({ kind: 'cancelled' }),
	});
	services.registerInstance(WorkspaceTrustApiId, {
		onDidChangeTrust: Event.None,
		listDirectories: async () => ({
			revision: 1,
			entries: [{ dir: 'dir-1', path: '/workspace', permissions: ['readFiles'] }],
		}),
	} as unknown as IWorkspaceTrustApi);
	let searchEngine: 'tgrep' | 'ripgrep' = 'tgrep';
	let rejectSearchSave = false;
	const searchWrites: { engine: string; expectedRevision: number; }[] = [];
	services.registerInstance(IContentSearchConfigurationService, {
		_serviceBrand: undefined,
		onDidChangeConfig: Event.None,
		read: async () => ({ revision: grepRevision, engine: searchEngine }),
		configure: async (engine, expectedRevision) => {
			searchWrites.push({ engine, expectedRevision });
			assert.equal(expectedRevision, grepRevision);
			if (rejectSearchSave) {
				throw new Error('Revision conflict');
			}
			searchEngine = engine;
			grepRevision++;
		},
	});
	services.registerInstance(INetworkDiagnosticsService, {
		_serviceBrand: undefined,
		read: async () => ({ revision: 0, httpMode: 'http2', targets: [] }),
		configureHttp: async () => { },
		run: async () => ({ network: { revision: 0, httpMode: 'http2', targets: [] }, checks: [] }),
	});
	const prompts: string[] = [];
	services.registerInstance(IChatSessionNavigationService, {
		_serviceBrand: undefined,
		createNewConversation: () => { throw new Error('Unexpected draft creation'); },
		revision: 0,
		getActiveConversation: () => ({ sessionId: 'session-hooks', threadId: 'thread-hooks' }),
		getConversations: () => [],
		captureActiveDraft: async () => undefined,
		openConversation: async () => { },
		startVoiceConversation: async () => {
			throw new Error('Unexpected voice start');
		},
		appendToActiveDraft: text => {
			prompts.push(text);
		},
	});
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		show: () => true,
		getOpenAriaHint: () => undefined,
		disableHint: async () => { },
		showAccessibleViewHelp: () => { },
		dispose() { },
		[Symbol.dispose]() { },
	});
	const hooksFolder = await mkdtemp(join(tmpdir(), 'ash-settings-hooks-'));
	await using hooksFolderCleanup = {
		[Symbol.asyncDispose]: async () => {
			await rm(hooksFolder, { recursive: true, force: true });
		},
	};
	services.registerSingleton(IFileService, () => {
		const home = URI.file(hooksFolder);
		const provider = disposables.add(new DiskFileSystemProvider([home]));
		const files = disposables.add(createTestFileService(provider, [Schemas.file]));
		disposables.add(files.registerProvider(Schemas.vscodeUserData, disposables.add(new FileUserDataProvider(provider, home))));
		return files;
	});
	services.registerSingleton(ITextFileService, () => disposables.add(createTestTextFileService(services.get(IFileService), configuration)));
	const editorPanes = new EditorPaneRegistry();
	disposables.add(editorPanes.registerEditorPane(descriptor));
	const managementDescriptor = EditorPanes.getEditorPanes().find(candidate => candidate.id === AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID)!;
	disposables.add(editorPanes.registerEditorPane(managementDescriptor));

	const memoryNavigation = new MemorySettingsNavigation();
	services.registerInstance(IMemorySettingsNavigation, memoryNavigation);
	const editorServices = disposables.add(createTestEditorServices(undefined, services));
	const { ITrustedDomainService } = await import('../../../url/common/trustedDomainService.js');
	const { TrustedDomainService } = await import('../../../url/browser/trustedDomainService.js');
	editorServices.registerSingleton(ITrustedDomainService, () => editorServices.createInstance(TrustedDomainService));
	const editor = disposables.add(editorServices.createInstance(EditorPart, root, { registry: editorPanes }));
	editorServices.registerInstance(IEditorPart, editor);
	editorServices.registerInstance(ICommandService, disposables.add(new CommandService(editorServices)));
	editorServices.registerSingleton(IMenuService, () => editorServices.createInstance(MenuService));
	const editorService = disposables.add(new EditorService(editor));
	editorServices.registerInstance(IEditorService, editorService);
	const openEditor = editorService.openEditor.bind(editorService);
	mock.method(editorService, 'openEditor', (...args: Parameters<typeof editorService.openEditor>) => {
		if (args[0].resource.scheme === Schemas.vscodeUserData && args[0].resource.path === '/user/hooks.toml') {
			openUserToml++;
			return (openUserToml === 1 ? firstHookEditorOpen : secondHookEditorOpen).complete();
		}
		return openEditor(...args);
	});
	const preferences = disposables.add(
		new PreferencesService(
			editorServices.get(IEditorService),
			editorServices.get(IFileTextModelService),
			keybindingProfile.files,
			keybindingProfile.profiles,
			editorServices,
			configuration,
			configuration,
			editor,
		),
	);
	services.registerInstance(IPreferencesService, preferences);
	services.registerInstance(IOpenerService, { open: async () => true } as unknown as IOpenerService);
	services.registerInstance(IAccountService, {
		_serviceBrand: undefined,
		readRateLimits: async () => { throw new Error('Unexpected subscription limit query'); },
		onDidChangeAccounts: Event.None,
		onDidCompleteLogin: Event.None,
		read: async () => ({ revision: 1n, accounts: [] }),
		startLogin: async () => {
			throw new Error('Not used');
		},
		cancelLogin: async () => { },
		logout: async () => { },
	});
	services.registerInstance(IGitHubService, { listAccounts: async () => [] } as unknown as IGitHubService);
	services.registerInstance(IAccountPolicyService, {
		_serviceBrand: undefined,
		state: { phase: 'idle' },
		onDidChangeState: Event.None,
		refresh: async () => { },
	});
	services.registerSingleton(IManagedSettingsUpdateService, () => services.createInstance(ManagedSettingsUpdateService));
	services.registerInstance(IGitHubConnectionService, {
		_serviceBrand: undefined,
		isConnecting: false,
		connect: async () => { },
		cancel: async () => { },
	});
	services.registerInstance(IGitHubReviewModel, disposables.add(services.createInstance(GitHubReviewModel)));
	services.registerInstance(IWorkbenchHostService, {
		_serviceBrand: undefined,
		downloadText: () => assert.fail('Unexpected download'),
	});

	services.registerInstance(IKeybindingService, {
		_serviceBrand: undefined,
		inChordMode: false,
		onDidUpdateKeybindings: Event.None,
		getKeybindings: () => [],
		enableKeybindingHoldMode: () => undefined,
		registerSchemaContribution: () => toDisposable(() => { }),
		resolveKeybinding,
		resolveUserBinding: () => undefined,
		lookupKeybindings: () => [],
		lookupKeybinding: () => undefined,
	});
	services.registerInstance(IHostService, {
		_serviceBrand: undefined,
		focus: async () => { },
		setWindowDimmed: async () => { },
		getWindows: async () => [],
		reload: async () => {
			throw new Error('Unexpected reload in this fixture');
		},
		hasFocus: true,
		onDidChangeFocus: Event.None,
		openWindow: async () => { },
		restart: async () => { },
		showToast: async () => ({ supported: false, clicked: false }),
		getScreenshot: async () => undefined,
	});

	const commands = editorServices.get(ICommandService);
	const openManagement = (section: string) => commands.executeCommand('workbench.action.openManagement', section);
	await preferences.openSettings();
	const host = root.querySelector<HTMLElement>('.ash-modal-editor-host');
	assert.ok(host);
	assert.equal(host.hidden, false);
	assert.ok(host.matches('dialog.ash-modal-editor[open]'));
	assert.equal(root.querySelector('[data-settings-tree-item-id="agents.definitions"]'), null, 'Agent definitions must not leak into Display Language settings');
	assert.deepEqual(
		[...root.querySelectorAll<HTMLElement>('[data-settings-category-id]')].map(element => element.dataset.settingsCategoryId),
		['display-language', 'updates', 'network', 'interaction'],
	);
	const workbenchGroup = root.querySelector<HTMLElement>('[data-settings-group-id="workbench"]');
	assert.ok(workbenchGroup);
	assert.equal(workbenchGroup.closest('.ash-tree-row')?.getAttribute('aria-expanded'), 'false');
	workbenchGroup.closest<HTMLElement>('.ash-tree-row')!.click();
	assert.deepEqual(
		[...root.querySelectorAll<HTMLElement>('[data-settings-group-id]')].map(element => element.dataset.settingsGroupId),
		['workbench', 'editor', 'features', 'application', 'agents', 'extensions'],
	);
	const applicationGroup = root.querySelector<HTMLElement>('[data-settings-group-id="application"]');
	assert.ok(applicationGroup);
	assert.equal(applicationGroup.textContent, 'Application');
	assert.equal(applicationGroup.closest('.ash-tree-row')?.getAttribute('aria-level'), '1');
	assert.equal(applicationGroup.closest('.ash-tree-row')?.getAttribute('aria-expanded'), 'true');
	assert.deepEqual(
		[...root.querySelectorAll<HTMLElement>('[data-settings-category-id]')].map(element => element.dataset.settingsCategoryId),
		['appearance', 'profile', 'layout', 'screenshot', 'debugging', 'settings-editor', 'startup', 'browser', 'display-language', 'updates', 'network', 'interaction'],
	);
	for (const categoryId of ['display-language', 'updates', 'network', 'interaction']) {
		assert.equal(root.querySelector(`[data-settings-category-id="${categoryId}"]`)?.closest('.ash-tree-row')?.getAttribute('aria-level'), '2');
	}
	await preferences.openSettings({ query: '@id:browser.savedPasswords' });
	assert.ok(root.querySelector('[data-settings-tree-item-id="browser.savedPasswords"]'));
	assert.equal(root.querySelector('[data-settings-item-id="workbench.trustedDomains"]'), null);
	await preferences.openSettings({ section: 'updates' });
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Updates');
	assert.ok(root.querySelector('[data-settings-item-id="update.policy"]'));
	assert.ok(root.querySelector('[data-settings-item-id="network.meteredConnection"]'));
	assert.equal(root.querySelector('[data-settings-item-id="workbench.locale"]'), null);
	await preferences.openSettings({ section: 'interaction' });
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Interaction');
	assert.ok(root.querySelector(`[data-settings-item-id="${HoverConfiguration.delay}"]`));
	{
		const followUpRow = root.querySelector<HTMLElement>('[data-settings-item-id="chat.requestQueuing.defaultAction"]')!;
		assert.ok(followUpRow.classList.contains('ash-configuration-segmented-setting'));
		const followUpButtons = [...followUpRow.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')];
		assert.deepEqual(followUpButtons.map(button => button.textContent), ['Queue', 'Steer']);
		assert.deepEqual(followUpButtons.map(button => button.getAttribute('aria-pressed')), ['false', 'true']);
		followUpButtons[0]!.click();
		await nextTurn();
		assert.equal(configuration.getValue('chat.requestQueuing.defaultAction'), 'queue');
		assert.deepEqual(followUpButtons.map(button => button.getAttribute('aria-pressed')), ['true', 'false']);
		await configuration.updateValue('chat.requestQueuing.defaultAction', undefined);
		assert.deepEqual(followUpButtons.map(button => button.getAttribute('aria-pressed')), ['false', 'true']);
	}
	assert.equal(root.querySelector('[data-settings-item-id="update.policy"]'), null);
	assert.equal(root.querySelector('[data-settings-category-id="appearance"]')?.closest('.ash-tree-row')?.hasAttribute('aria-expanded') ?? false, false);
	assert.equal(root.querySelector('[data-settings-category-id="layout"]')?.closest('.ash-tree-row')?.hasAttribute('aria-expanded') ?? false, false);
	assert.equal(root.querySelector('[data-settings-category-id="startup"]')?.closest('.ash-tree-row')?.hasAttribute('aria-expanded') ?? false, false);
	assert.equal(root.querySelector('[data-settings-target-id="appearance.group.theme"]'), null);
	assert.equal(root.querySelector('[data-settings-target-id="layout.group.layout"]'), null);
	assert.equal(root.querySelector('[data-settings-target-id="startup.group.startup-windows"]'), null);
	assert.equal(root.querySelector('[data-settings-target-id="startup.group.startup-editor"]'), null);
	const agentsGroup = root.querySelector<HTMLElement>('[data-settings-group-id="agents"]');
	assert.ok(agentsGroup);
	assert.equal(agentsGroup.textContent, 'Chat');
	assert.equal(agentsGroup.closest('.ash-tree-row')?.getAttribute('aria-expanded'), 'false');
	assert.equal(root.querySelector('[data-settings-category-id="models"]'), null);
	const settingsPane = root.querySelector('.ash-settings-editor');
	await openManagement('profile');
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Profile');
	assert.ok(root.querySelector('[data-settings-tree-item-id="profile.usage"]'));
	await openManagement('chat-usage');
	assert.equal(root.querySelector('.ash-settings-editor'), settingsPane);
	assert.match(root.querySelector('.ash-settings-content-tree [data-settings-item-id="chat.usage"]')?.textContent ?? '', /Open a chat/u);
	await commands.executeCommand('workbench.action.closeActiveEditor');
	await preferences.openSettings({ section: 'chat-appearance' });
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Appearance');
	assert.equal(root.querySelector('[data-settings-category-id="chat-appearance"]')?.closest('.ash-tree-row')?.getAttribute('aria-level'), '2');
	assert.equal(root.querySelector('[data-settings-category-id="chat-appearance"]')?.closest('.ash-tree-row')?.getAttribute('aria-selected'), 'true');
	assert.equal(root.querySelector('[data-settings-category-id="chat-input"]'), null);
	assert.equal(root.querySelector('[data-settings-category-id="chat-code-blocks"]'), null);
	assert.deepEqual(
		[...root.querySelectorAll('.ash-settings-content-tree h4')].map(heading => heading.textContent),
		['Appearance', 'Messages', 'Message input', 'Code blocks', 'Chat'],
	);
	for (const key of ['chat.maxContentWidth', 'chat.fontFamily', 'chat.fontSize', 'chat.input.fontFamily', 'chat.input.fontSize', 'chat.input.lineHeight', 'chat.editor.fontFamily', 'chat.editor.fontSize', 'chat.editor.lineHeight', 'chat.editor.wordWrap', 'chat.upvoteAnimation']) {
		assert.ok(root.querySelector(`[data-settings-item-id="${key}"]`), key);
	}
	await preferences.openSettings({ section: 'extensions' });
	const extensionCategory = root.querySelector('[data-settings-category-id="extensions"]')!;
	assert.equal(extensionCategory.closest('.ash-tree-row')?.getAttribute('aria-level'), '2');
	assert.equal(root.querySelector('[data-settings-group-id="features"]')?.closest('.ash-tree-row')?.getAttribute('aria-expanded'), 'true');
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Extensions');
	for (const key of ['extensions.ignoreRecommendations', 'extensions.showRecommendationsOnlyOnDemand']) {
		assert.ok(root.querySelector(`[data-settings-item-id="${key}"] [role="switch"]`));
	}
	await openManagement('github');
	assert.ok(root.querySelector('.ash-settings-content-tree [data-settings-item-id^="github"]'));
	assert.equal(root.querySelector('.ash-settings-content-tree [data-settings-tree-item-id="agents.definitions"]'), null);
	await commands.executeCommand('workbench.action.closeActiveEditor');
	await nextTurn();
	await configuration.updateValue(AccessibilityVerbositySettingId.ChatScreenshot, false);
	await preferences.openSettings({ section: 'screenshot' });
	await nextTurn();
	assert.equal(root.querySelector('[data-settings-item-id="screenshot.section"]'), null);
	assert.equal(root.querySelector('[data-settings-category-id="screenshot"]')?.textContent, 'Snapshot');
	assert.equal(root.querySelectorAll('[data-configuration-key^="screenshot.window."]').length, 0);
	assert.ok(root.querySelector('[data-configuration-key="snapshot.code.padding"]'));
	assert.equal(root.querySelector('[data-settings-item-id="snapshot.screen.shortcut"]'), null);
	const globalScreenshot = root.querySelector<HTMLElement>(`[data-configuration-key="${ScreenshotGlobalShortcutSetting}"]`)!;
	assert.ok(globalScreenshot);
	assert.equal(globalScreenshot.getAttribute('aria-checked'), 'true');
	globalScreenshot.click();
	await nextTurn();
	assert.equal(configuration.getValue(ScreenshotGlobalShortcutSetting), false);
	const screenshotHints = root.querySelector<HTMLElement>(`[data-configuration-key="${AccessibilityVerbositySettingId.ChatScreenshot}"]`)!;
	assert.ok(screenshotHints);
	assert.equal(screenshotHints.getAttribute('aria-checked'), 'false');
	screenshotHints.click();
	await nextTurn();
	assert.equal(configuration.getValue(AccessibilityVerbositySettingId.ChatScreenshot), true);
	await preferences.openSettings({ section: 'accessibilitySignals' });
	assert.equal(root.querySelector('[data-settings-category-id="accessibilitySignals"]')?.textContent, 'Accessibility Signals');
	assert.ok(root.querySelector('[data-settings-item-id="accessibility.signalOptions.volume"]'));
	assert.ok(root.querySelector('[data-settings-item-id^="accessibility.signals."]'));
	assert.equal(root.querySelector('[data-settings-item-id^="accessibility.verbosity."]'), null);
	await preferences.openSettings({ section: 'accessibility' });
	assert.equal(root.querySelector('[data-settings-category-id="accessibility"]')?.textContent, 'Accessibility');
	assert.ok(root.querySelector('[data-settings-item-id="editor.accessibilitySupport"]'));
	assert.ok(root.querySelector('[data-settings-item-id="workbench.reduceMotion"]'));
	assert.ok(root.querySelector(`[data-settings-item-id="${AccessibilityConfiguration.underlineLinks}"]`));
	assert.ok(root.querySelector('[data-settings-item-id^="accessibility.verbosity."]'));
	assert.equal(root.querySelector(`[data-settings-item-id="${AccessibilityVerbositySettingId.ChatScreenshot}"]`), null);
	assert.equal(root.querySelector('[data-settings-item-id^="accessibility.signal"]'), null);
	await preferences.openSettings({ section: 'terminal' });
	assert.equal(root.querySelector('[data-settings-category-id="terminal"]')?.textContent, 'Terminal');
	assert.equal(root.querySelectorAll('[data-settings-item-id^="terminal.integrated."]').length, 12);
	assert.equal(root.querySelector<HTMLButtonElement>('[data-settings-item-id="terminal.integrated.defaultLocation"] [role="combobox"]')?.disabled, false);
	await preferences.openSettings({ section: 'search' });
	assert.equal(root.querySelector('[data-settings-item-id="grep.backend"]'), null);
	assert.throws(() => configuration.inspect('grep.backend'), /Unknown configuration key/);
	await preferences.openSettings({ section: 'display-language' });
	assert.equal(root.querySelector(`[data-settings-item-id="${AccessibilityConfiguration.underlineLinks}"]`), null);
	assert.equal(root.querySelector(`[data-settings-item-id="${HoverConfiguration.delay}"]`), null);
	const languageControl = root.querySelector<HTMLElement>('[data-configuration-key="workbench.locale"] [role="combobox"]');
	assert.ok(languageControl);
	assert.equal(languageControl.textContent, 'English');
	catalogs.push({
		...productLanguagePackCatalogs[0],
		locale: 'fr',
		languageName: 'French',
		localizedLanguageName: 'Français',
	});
	languagePacksChanged.fire();
	languageControl.click();
	const languageListId = languageControl.getAttribute('aria-controls')!;
	const languageOptions = [...ownerDocument.getElementById(languageListId)!.querySelectorAll<HTMLElement>('[role="option"]')];
	assert.deepEqual(
		languageOptions.map(option => option.textContent),
		['English', 'Français', '简体中文'],
	);
	languageOptions.find(option => option.textContent === 'Français')!.click();
	await nextTurn();
	assert.equal(configuration.getValue(LocalizationConfiguration.locale), 'fr');
	assert.equal(languageControl.textContent, 'Français');
	catalogs.pop();
	languagePacksChanged.fire();
	assert.equal(languageControl.textContent, 'fr');
	assert.equal(configuration.getValue(LocalizationConfiguration.locale), 'fr');
	await configuration.updateValue(LocalizationConfiguration.locale, 'zh-CN');
	assert.equal(languageControl.textContent, '简体中文');
	assert.equal(languageControl.getAttribute('aria-label'), 'Interface language');
	root.querySelector<HTMLButtonElement>('[data-settings-item-id="workbench.locale"] .ash-setting-item-actions-trigger')!.click();
	let resolveSaved!: () => void;
	const resetSaved = new Promise<void>(resolve => {
		resolveSaved = resolve;
	});
	using savedListener = configuration.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(LocalizationConfiguration.locale)) resolveSaved();
	});
	await menuActions.find(action => action.id === 'settings.resetSetting')!.run();
	await resetSaved;
	hideMenu?.(false);
	assert.equal(languageControl.textContent, 'English');
	assert.equal(configuration.inspect(LocalizationConfiguration.locale).userValue, undefined);
	await preferences.openSettings({ section: 'extension.ash.git' });
	const autofetchControl = root.querySelector<HTMLElement>(`[data-configuration-key="${GitConfiguration.autofetch}"]`);
	assert.ok(autofetchControl);
	const autofetchButton = autofetchControl.querySelector<HTMLButtonElement>('[role="combobox"]');
	assert.equal(autofetchButton?.getAttribute('aria-label'), 'Auto Fetch');
	assert.equal(autofetchButton?.getAttribute('aria-controls'), null);
	autofetchButton?.click();
	const autofetchListId = autofetchButton?.getAttribute('aria-controls');
	assert.ok(autofetchListId);
	ownerDocument.getElementById(autofetchListId)?.querySelectorAll<HTMLElement>('[role="option"]')[1]?.click();
	await nextTurn();
	assert.equal(autoFetch, true);
	assert.equal(ownerDocument.getElementById(autofetchListId), null);
	autofetchButton?.click();
	const reopenedAutofetchListId = autofetchButton?.getAttribute('aria-controls');
	assert.ok(reopenedAutofetchListId);
	ownerDocument.getElementById(reopenedAutofetchListId)?.querySelectorAll<HTMLElement>('[role="option"]')[2]?.click();
	await nextTurn();
	assert.equal(autoFetch, 'all');

	const rebaseControl = root.querySelector<HTMLElement>(`[data-configuration-key="${GitConfiguration.rebaseWhenSync}"]`);
	assert.ok(rebaseControl);
	assert.equal(rebaseControl.getAttribute('role'), 'switch');
	assert.equal(rebaseControl.getAttribute('aria-label'), 'Rebase When Sync');
	assert.equal(rebaseControl.getAttribute('aria-checked'), 'false');
	rebaseControl.click();
	await nextTurn();
	assert.equal(rebaseWhenSync, true);
	assert.equal(rebaseControl.getAttribute('aria-checked'), 'true');
	assert.equal(configuration.inspect(GitConfiguration.rebaseWhenSync).userLocalValue, undefined);
	root.querySelector<HTMLButtonElement>(`[data-settings-item-id="${GitConfiguration.rebaseWhenSync}"] .ash-setting-item-actions-trigger`)!.click();
	await menuActions.find(action => action.id === 'settings.resetSetting')!.run();
	hideMenu?.(false);
	assert.equal(rebaseWhenSync, false);
	assert.equal(rebaseControl.getAttribute('aria-checked'), 'false');
	assert.equal(autoFetch, 'all');
	root.querySelector<HTMLElement>('[data-settings-category-id="extension.ash.git"]')!.click();
	root.querySelector<HTMLElement>('[data-settings-category-id="extension.ash.git.group.git.commitChecks"]')!.click();
	assert.ok(root.querySelector('[data-settings-item-id="git.enableCommitSigning"]'));
	assert.equal(root.querySelector('[data-settings-item-id="git.autofetch"]'), null);
	assert.equal(root.querySelector('[data-settings-item-id="git.showCommitInput"]'), null);
	await preferences.openSettings({ section: 'source-control' });
	assert.ok(root.querySelector('[data-settings-item-id="git.showCommitInput"]'));
	assert.equal(root.querySelector('[data-settings-item-id="git.enableCommitSigning"]'), null);
	await preferences.openSettings({ query: '@id:git.openDiffOnClick' });
	assert.equal(root.querySelectorAll('[data-settings-item-id="git.openDiffOnClick"]').length, 1);
	assert.equal(root.querySelector('[data-settings-category-id="extension.ash.git"]'), null);

	const extensionNodes = [
		...parseExtensionManifest(
			JSON.stringify({
				name: 'live',
				publisher: 'test',
				version: '1.0.0',
				displayName: 'Live extension',
				contributes: {
					configuration: {
						properties: {
							'live.enabled': { type: 'boolean', default: false, description: 'Enable live extension' },
						},
					},
				},
			}),
			{ id: 'test.live', name: 'live', publisher: 'test', version: '1.0.0' },
		).contributes.configuration,
	];
	configurationRegistry.updateConfigurations({ add: extensionNodes, remove: [] });
	try {
		await preferences.openSettings({ section: 'extension.test.live' });
		assert.equal(root.querySelector('[data-settings-group-id="extensions"]')?.textContent, 'Extensions');
		assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Live extension');
		const enabled = root.querySelector<HTMLInputElement>('[data-configuration-key="live.enabled"]')!;
		enabled.click();
		await nextTurn();
		assert.equal(configuration.getValue('live.enabled'), true);
		await preferences.openSettings({ query: '@modified @id:live.enabled' });
		assert.equal(root.querySelector('[data-settings-category-id="extension.test.live"]')?.textContent, 'Live extension');
		assert.ok(root.querySelector('[data-settings-item-id="live.enabled"]'));
		await preferences.openSettings({ section: 'extension.test.live' });
		configurationRegistry.updateConfigurations({ add: [], remove: extensionNodes });
		assert.equal(root.querySelector('[data-settings-category-id="extension.test.live"]'), null);
		assert.equal(root.querySelector('[data-settings-item-id="live.enabled"]'), null);
		assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Display Language');
		assert.equal(JSON.parse((await configuration.read()).source)['live.enabled'], true, 'withdrawal preserves saved extension values');
	} finally {
		configurationRegistry.updateConfigurations({ add: [], remove: extensionNodes });
	}

	await preferences.openSettings({ section: 'accessibility' });
	const underline = root.querySelector<HTMLInputElement>(`[data-configuration-key="${AccessibilityConfiguration.underlineLinks}"]`);
	assert.ok(underline);
	assert.equal(underline.getAttribute('role'), 'switch');
	assert.equal(underline.getAttribute('aria-checked'), 'false');
	underline.click();
	await nextTurn();
	assert.equal(configuration.getValue(AccessibilityConfiguration.underlineLinks), true);
	assert.equal(underline.getAttribute('aria-checked'), 'true');
	const underlineIndicator = root.querySelector<HTMLElement>(`[data-settings-item-id="${AccessibilityConfiguration.underlineLinks}"] .ash-settings-indicators`);
	assert.equal(underlineIndicator?.hidden, true);
	assert.equal(underlineIndicator?.textContent, '');

	await preferences.openSettings({ section: 'interaction' });
	const hoverDelay = root.querySelector<HTMLInputElement>(`[data-configuration-key="${HoverConfiguration.delay}"]`);
	assert.ok(hoverDelay);
	hoverDelay.value = '750';
	hoverDelay.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
	await nextTurn();
	assert.equal(configuration.getValue(HoverConfiguration.delay), 750);
	for (let attempt = 0; hoverDelay.disabled && attempt < 100; attempt++) await nextTurn();
	assert.equal(hoverDelay.disabled, false);

	root.querySelector<HTMLButtonElement>(`[data-settings-item-id="${HoverConfiguration.delay}"] .ash-setting-item-actions-trigger`)?.click();
	const copyAction = menuActions.find(action => action.id === 'settings.copySettingId');
	const resetAction = menuActions.find(action => action.id === 'settings.resetSetting');
	assert.ok(copyAction);
	assert.ok(resetAction);
	await copyAction.run();
	assert.deepEqual(copied, [HoverConfiguration.delay]);
	let resolveHoverReset!: () => void;
	const hoverReset = new Promise<void>(resolve => {
		resolveHoverReset = resolve;
	});
	using hoverResetListener = configuration.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(HoverConfiguration.delay)) resolveHoverReset();
	});
	await resetAction.run();
	await hoverReset;
	assert.equal(configuration.getValue(HoverConfiguration.delay), configurationRegistry.getConfiguration(HoverConfiguration.delay)?.defaultValue);

	root.querySelector<HTMLElement>('[data-settings-group-id="agents"]')?.closest<HTMLElement>('.ash-tree-row')?.click();
	assert.equal(root.querySelector('[data-tree-id="group.agents"]')?.getAttribute('aria-expanded'), 'true');
	assert.equal(root.querySelector('[data-settings-category-id="agent-defaults"]')?.textContent, 'Defaults');
	assert.equal(root.querySelector('[data-settings-category-id="agents"]')?.textContent, 'Agents');
	assert.equal(root.querySelector('[data-settings-category-id="models"]')?.textContent, 'Models');
	for (const id of ['teams', 'rules', 'hooks']) {
		assert.equal(root.querySelector(`[data-settings-category-id="${id}"]`), null);
	}
	assert.equal(root.querySelector('[data-tree-id="interaction"]')?.getAttribute('aria-selected'), 'true');
	assert.equal(root.querySelector('[data-settings-category-id="skills"]'), null);
	assert.deepEqual(skillScopes, []);
	assert.deepEqual(skillMutations, []);
	root.querySelector<HTMLElement>('[data-settings-category-id="agents"]')!.click();
	assert.ok(root.querySelector('.ash-settings-editor [data-settings-item-id="agents.definitions"]'));
	assert.equal(root.querySelector('[data-settings-tree-group-id="grep.settings"]'), null);
	await openManagement('editor-suggestions');
	await nextTurn();
	const grepSettings = root.querySelector<HTMLElement>('.ash-settings-editor [data-settings-tree-group-id="grep.settings"]')!;
	assert.deepEqual([...grepSettings.querySelectorAll<HTMLElement>('[data-settings-tree-item-id]')].map(row => row.dataset.settingsTreeItemId),
		['grep.indexForGrep']);
	const grep = grepSettings.querySelector<HTMLInputElement>('[role="switch"][aria-label="Index repositories for instant Grep"]')!;
	assert.equal(grep.checked, true);
	assert.equal(grepSettings.querySelector('button'), null);
	grep.click();
	await nextTurn();
	assert.equal(grep.checked, false);
	assert.deepEqual(searchWrites, [{ engine: 'ripgrep', expectedRevision: 4 }]);
	rejectSearchSave = true;
	grep.click();
	await nextTurn();
	assert.equal(grep.checked, false);
	assert.equal(grep.disabled, false);
	assert.match(grepSettings.querySelector('[role="status"]')?.textContent ?? '', /Could not save Grep settings/u);
	rejectSearchSave = false;
	grep.click();
	await nextTurn();
	assert.equal(grep.checked, true);
	assert.equal(grepSettings.querySelectorAll('[role="switch"]').length, 1);
	await preferences.openSettings({ section: 'editor-language', sectionQuery: 'python' });
	assert.equal(root.querySelector<HTMLInputElement>('.ash-settings-editor [data-settings-tree-item-id="language-servers.configuration"] input[aria-label="Language ID"]')?.value, 'python');
	await openManagement('agents');
	await nextTurn();
	assert.ok(root.querySelector('.ash-settings-editor [data-settings-item-id="agents.definitions"] .ash-settings-section-actions'));
	assert.equal(root.querySelector('[data-settings-item-id="chat.codeReview"] button[aria-haspopup="menu"]')?.textContent, 'Follow Current Model');
	assert.equal(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] [role="switch"]'), null);
	const selectAdvisor = (label: string, effort?: string): void => {
		root.querySelector<HTMLElement>('.ash-settings-section[data-settings-item-id="chat.advisor"] button[aria-haspopup="menu"]')!.click();
		const item = menuActions.find(action => action.label === label);
		const option = effort && item instanceof SubmenuAction ? item.actions.find(action => action.label === effort) : item;
		assert.ok(option);
		hideMenu?.(false);
		void option.run();
	};
	selectAdvisor('Disable');
	await nextTurn();
	assert.deepEqual(advisorWrites, [{ model: advisorModel, enabled: false, maxCalls: 5, maxOutputTokens: 4096, reasoningEffort: 'high' }]);
	selectAdvisor('Muse Spark 1.3', 'High');
	await nextTurn();
	assert.deepEqual(advisorWrites[1], {
		model: otherAdvisorModel,
		enabled: true,
		maxCalls: 5,
		maxOutputTokens: 4096,
		reasoningEffort: 'high',
	});
	rejectAdvisorSave = true;
	selectAdvisor('Disable');
	await nextTurn();
	assert.equal(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] button[aria-haspopup="menu"]')?.getAttribute('aria-label'), 'Advisor model: Muse Spark 1.3 High');
	assert.match(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] [role="status"]')?.textContent ?? '', /Preference write failed/u);
	rejectAdvisorSave = false;
	selectAdvisor('Disable');
	await nextTurn();
	assert.deepEqual(advisorWrites[2], {
		model: otherAdvisorModel,
		enabled: false,
		maxCalls: 5,
		maxOutputTokens: 4096,
		reasoningEffort: 'high',
	});
	assert.equal(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] button[aria-haspopup="menu"]')?.textContent, 'Disable');
	selectAdvisor('Muse Spark 1.3', 'High');
	await nextTurn();
	hiddenAdvisors.add(otherAdvisorModel.model);
	modelsChanged.fire();
	await nextTurn();
	assert.equal(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] button[aria-haspopup="menu"]')?.getAttribute('aria-label'), 'Advisor model: Muse Spark 1.3 High');
	root.querySelector<HTMLElement>('.ash-settings-section[data-settings-item-id="chat.advisor"] button[aria-haspopup="menu"]')?.click();
	assert.deepEqual(
		menuActions.filter(action => !(action instanceof Separator)).map(action => action.label),
		['Inherit from chat', 'Disable', 'GPT Test', 'GPT-6.1 Sol'],
	);
	hideMenu?.(true);
	assert.equal(advisorWrites.length, 4, 'Hiding a model must not change the saved preference');
	assert.equal(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] > .ash-settings-card-title')?.textContent, 'Advisor');
	assert.ok(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"] > .ash-settings-card'));
	assert.equal(root.querySelector('.ash-settings-section[data-settings-item-id="chat.advisor"]')?.textContent?.includes('Refresh'), false);
	const toolPage = root.querySelector<HTMLElement>('[data-settings-category-id="chat-tools"]')!;
	assert.equal(toolPage.textContent, 'Tools');
	const beforeTools = toolReads;
	toolPage.click();
	await nextTurn();
	assert.equal(toolReads, beforeTools + 1);
	assert.ok(root.querySelector('[data-settings-item-id="chat.tools.autoExpandFailures"] [role="switch"]'));
	const toolRow = root.querySelector<HTMLElement>('[data-settings-tree-item-id="chat.tools.catalog.read_file"]')!;
	assert.match(toolRow.textContent ?? '', /Read files.*Built-in tools.*Direct/u);
	toolRow.querySelector('summary')!.click();
	assert.ok(toolRow.matches('details[open]') || toolRow.querySelector('details[open]'));
	assert.match(toolRow.textContent ?? '', /Read a file\./u);
	const group = () => root.querySelector<HTMLElement>('[data-settings-tree-group-id="chat.tools.group.local.read"]')!;
	const groupToggle = () => group().querySelector<HTMLInputElement>('.ash-tools-heading [role=switch]')!;
	const readToggle = toolRow.querySelector<HTMLInputElement>('[role=switch]')!;
	assert.equal(group().querySelector('.ash-tools-count')?.textContent, '2/2');
	group().querySelector('button')!.click();
	assert.equal(group().querySelector('button')?.getAttribute('aria-expanded'), 'false');
	group().querySelector('button')!.click();
	readToggle.click();
	await nextTurn();
	assert.deepEqual(configuration.getValue('chat.tools.disabled'), ['read_file']);
	assert.equal(group().querySelector('.ash-tools-count')?.textContent, '1/2');
	assert.equal(groupToggle().checked, false);
	groupToggle().click();
	await nextTurn();
	assert.equal(readToggle.checked, true);
	groupToggle().click();
	await nextTurn();
	assert.deepEqual(configuration.getValue('chat.tools.disabled'), ['list_files', 'read_file']);
	await preferences.openSettings({ query: '@id:chat.tools.catalog.read_file' });
	assert.equal(group().querySelector('.ash-tools-count')?.textContent, '0/1');
	groupToggle().click();
	await nextTurn();
	assert.deepEqual(configuration.getValue('chat.tools.disabled'), ['list_files']);
	await preferences.openSettings({ section: 'chat-tools' });
	await nextTurn();
	groupToggle().click();
	await nextTurn();
	assert.deepEqual(configuration.getValue('chat.tools.disabled'), []);
	const refreshTools = () => [...root.querySelectorAll<HTMLButtonElement>('[data-settings-tree-group-id="chat.tools.catalog.group"] button')].find(button => button.textContent === 'Refresh')!.click();
	toolReadError = true;
	refreshTools();
	await nextTurn();
	assert.match(root.textContent ?? '', /Could not load tools.*Catalog offline/u);
	toolReadError = false;
	refreshTools();
	await nextTurn();
	assert.doesNotMatch(root.textContent ?? '', /Catalog offline/u);
	assert.equal(toolReads, beforeTools + 3);
	await preferences.openSettings({ query: '@id:chat.tools.catalog.hidden_record' });
	const hiddenTool = root.querySelector('[data-settings-tree-item-id="chat.tools.catalog.hidden_record"]')!;
	assert.match(hiddenTool.textContent ?? '', /server-a.*Hidden/u);
	assert.equal(hiddenTool.querySelector('script'), null);
	assert.equal(hiddenTool.querySelector<HTMLInputElement>('[role=switch]')?.disabled, true);
	assert.equal(toolRow.isConnected, false);
	await preferences.openSettings({ section: 'chat-tools' });
	await nextTurn();
	assert.ok(root.querySelector('[data-settings-tree-item-id="chat.tools.catalog.read_file"]'));
	await openManagement('sandbox');
	await nextTurn();
	assert.equal(root.querySelector('[data-settings-tree-item-id="agents.definitions"]'), null, 'Agent definitions leave the page when navigating away');
	assert.match(root.querySelector('[data-settings-tree-item-id="sandbox.diagnostics"]')?.textContent ?? '', /\/workspace/);
	const sandboxPanel = root.querySelector('[data-settings-tree-item-id="sandbox.diagnostics"]')!;
	assert.match(sandboxPanel.textContent ?? '', /Policy unsupported/);
	assert.match(sandboxPanel.textContent ?? '', /<script>diagnostic<\/script>/);
	assert.equal(sandboxPanel.querySelector('script'), null);
	assert.equal(capabilityReads, 1);
	connectionChanged.fire('disconnected');
	assert.equal(sandboxPanel.querySelector('[role="status"]')?.textContent, 'App Server is disconnected.');
	assert.equal(sandboxPanel.querySelector('ul'), null);
	connectionChanged.fire('connected');
	await nextTurn();
	assert.equal(capabilityReads, 2);
	assert.match(root.querySelector('[data-settings-tree-item-id="sandbox.diagnostics"]')?.textContent ?? '', /Policy unsupported/);
	await commands.executeCommand('workbench.action.closeActiveEditor');
	assert.equal(hookReads, 0);
	const managementOpened = new DeferredPromise<void>();
	using managementListener = editorServices.get(IEditorService).onDidActiveEditorChange(() => {
		if (editor.activePane?.id === AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID) void managementOpened.complete();
	});
	await openManagement('hooks');
	await managementOpened.p;
	await firstHookRead.p;
	await nextTurn();
	const managementPane = editor.activePane!;
	const hooksRoot = root.querySelector<HTMLElement>('.ash-ai-customization-management');
	assert.ok(hooksRoot && !hooksRoot.hidden);
	for (let attempt = 0; attempt < 20 && hooksRoot.getAttribute('aria-busy') !== 'false'; attempt++) {
		await nextTurn();
	}
	assert.equal(hooksRoot.getAttribute('aria-busy'), 'false');
	assert.equal(hooksRoot.querySelectorAll('[data-hook-event]').length, 33, hooksRoot.outerHTML);
	assert.equal(hooksRoot.querySelector('[data-hook-event="preToolUse"] > summary')?.textContent, 'PreToolUse · 1 configured');
	assert.equal(root.querySelectorAll('input[type="search"]').length, 1);
	await configuration.updateValue(LocalizationConfiguration.locale, 'zh-CN');
	assert.equal(hooksRoot.querySelector('[data-hook-action="edit-scope"]')?.textContent, 'Edit TOML');
	await configuration.updateValue(LocalizationConfiguration.locale, 'en');
	assert.match(hooksRoot.querySelector('[data-hook-id="user:hook:check"]')?.textContent ?? '', /Disabled.*Source file.*\/profile\/hooks.toml.*two words/s);
	const hookSearch = hooksRoot.querySelector<HTMLInputElement>('input[type="search"]');
	assert.ok(hookSearch);
	hookSearch.value = 'two words';
	hookSearch.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.deepEqual(
		[...hooksRoot.querySelectorAll<HTMLElement>('.ash-hooks-event')].filter(row => !row.hidden).map(row => row.dataset.hookEvent),
		['preToolUse'],
	);
	const hookSummary = hooksRoot.querySelector<HTMLElement>('[data-hook-event="preToolUse"]:not([hidden]) > summary');
	assert.ok(hookSummary);
	hookSummary.focus();
	assert.equal(ownerDocument.activeElement, hookSummary);
	const hookContext = editorServices.get(IContextKeyService);
	const implementation = AccessibleViewRegistry.getImplementations().find(candidate =>
		candidate.type === AccessibleViewType.View && candidate.when && hookContext.contextMatchesRules(candidate.when, hookSummary));
	assert.ok(implementation);
	{
		using provider = implementation.getProvider(editorServices, hookSummary);
		assert.ok(provider);
		assert.equal(provider.id, AccessibleViewProviderId.HooksSettings);
		assert.match(provider.provideContent(), /user:hook:check/);
	}
	hooksRoot.querySelector<HTMLButtonElement>('[data-hook-action="edit-scope"]')?.click();
	await firstHookEditorOpen.p;
	await nextTurn();
	assert.equal(openUserToml, 1);
	hookSearch.value = '';
	hookSearch.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	sources = [{ namespace: 'user', configPath: '/profile/hooks.toml', pausedEvents: [], hooks: [] }];
	hooksChanged.fire();
	await nextTurn();
	assert.equal(hookReads, 2);
	assert.equal(hooksRoot.querySelectorAll('.ash-hooks-declaration').length, 0);
	const pendingHooks = new DeferredPromise<readonly HookSource[]>();
	nextHooksRead = pendingHooks.p;
	hooksChanged.fire();
	managementPane.setVisible(false);
	await pendingHooks.complete([{ namespace: 'user', configPath: '/stale/hooks.toml', pausedEvents: [], hooks: [] }]);
	await nextTurn();
	assert.equal(hooksRoot.querySelector<HTMLButtonElement>('[data-hook-action="edit-scope"]')?.title, '/profile/hooks.toml');
	managementPane.setVisible(true);
	await nextTurn();
	assert.equal(hookReads, 4);
	assert.doesNotMatch(hooksRoot.textContent ?? '', /\/stale\/hooks.toml/);
	hooksFailure = true;
	hooksChanged.fire();
	await nextTurn();
	assert.match(hooksRoot.querySelector('[role="status"]')?.textContent ?? '', /Invalid TOML/);
	const userTomlButton = hooksRoot.querySelector<HTMLButtonElement>('[data-hook-action="edit-scope"]');
	assert.ok(userTomlButton && !userTomlButton.disabled);
	userTomlButton.click();
	await secondHookEditorOpen.p;
	await nextTurn();
	assert.equal(openUserToml, 2);
	hooksFailure = false;
	connectionIdentity = { kind: 'ssh', host: 'test-server', authority: 'ssh+test-server', generation: 2 };
	connectionIdentityChanged.fire(connectionIdentity);
	await nextTurn();
	assert.equal(userTomlButton.disabled, true);
	connectionIdentity = { kind: 'local', generation: 3 };
	connectionIdentityChanged.fire(connectionIdentity);
	await nextTurn();
	assert.equal(userTomlButton.disabled, false);

	const quickInput = disposables.add(new TestQuickInputService({ container: root }));
	const hooksServices = disposables.add(editorServices.createChild());
	hooksServices.registerInstance(IQuickInputService, quickInput);
	const slowDiscovery = new DeferredPromise<readonly HookSource[]>();
	nextHooksRead = slowDiscovery.p;
	const configureHooks = hooksServices.invokeFunction(showConfigureHooksQuickPick);
	const pickerInput = root.querySelector<HTMLInputElement>('.ash-quick-pick input')!;
	assert.ok(pickerInput);
	pickerInput.value = 'PreToolUse';
	pickerInput.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	pickerInput.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	await nextTurn();
	assert.equal((quickInput.currentQuickInput as IQuickPick<IQuickPickItem> | undefined)?.busy, true);
	let pickerReleased = false;
	void configureHooks.then(() => {
		pickerReleased = true;
	});
	pickerInput.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	await nextTurn();
	assert.equal(pickerReleased, true, 'dismissal must release the picker before discovery completes');
	await configureHooks;
	assert.equal(quickInput.currentQuickInput, undefined);
	assert.equal(root.querySelector('.ash-quick-pick'), null);
	await slowDiscovery.complete(sources);
	await nextTurn();
	assert.equal(root.querySelector('.ash-quick-pick'), null, 'late discovery cannot reopen a dismissed picker');

	hookSearch.value = '';
	hookSearch.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	hooksRoot.querySelector<HTMLButtonElement>('[data-hook-action="ask-scope"]')?.click();
	await nextTurn();
	assert.equal(host.hidden, true);
	assert.match(prompts[0] ?? '', /\/profile\/hooks.toml.*namespace \(user\)/);
	trigger.focus();
	await preferences.openSettings();
	await preferences.openSettings({ section: 'voice-input' });
	assert.equal(root.querySelector('[data-settings-container]')?.getAttribute('data-active-settings-category'), 'voice-input');
	assert.ok(root.querySelector('[data-configuration-key="agents.voice.model"]'));
	assert.ok(root.querySelector('[data-settings-tree-item-id="dictation.model"]'));
	await openManagement('dictation');
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Voice input');
	const dictationToggle = (key: string) => {
		const controls = root.querySelectorAll<HTMLInputElement>(`[data-configuration-key="${key}"][role="switch"]`);
		assert.equal(controls.length, 1, key);
		return controls[0];
	};
	assert.equal(dictationToggle('dictation.showTranscript').checked, true);
	const cleanupKey = 'dictation.experimental.llmCleanup';
	assert.equal(dictationToggle(cleanupKey).checked, false);
	dictationToggle(cleanupKey).click();
	await nextTurn();
	const picker = root.querySelector<HTMLButtonElement>('[data-settings-item-id="dictation.experimental.llmCleanupModel"] [aria-haspopup="menu"]')!;
	picker.click();
	const choice = menuActions.find(action => action.label.includes('GPT Test'));
	assert.ok(choice);
	hideMenu?.(false);
	await choice.run();
	await nextTurn();
	assert.equal(configuration.getValue('dictation.experimental.llmCleanupModel'), 'openai/gpt-test');
	assert.ok(root.querySelector('[data-settings-item-id="dictation.instructions"]'));
	dictationToggle(cleanupKey).click();
	await nextTurn();
	assert.equal(root.querySelector('[data-settings-item-id="dictation.experimental.llmCleanupModel"]'), null);
	dictationToggle('dictation.showTranscript').click();
	await nextTurn();
	assert.equal(configuration.getValue('dictation.showTranscript'), false);
	await preferences.openSettings({ query: '@id:dictation.showTranscript' });
	assert.equal(dictationToggle('dictation.showTranscript').checked, false);
	dictationToggle('dictation.showTranscript').click();
	await nextTurn();
	await preferences.openSettings({ section: 'accessibility' });
	await openManagement('dictation');
	assert.equal(dictationToggle('dictation.showTranscript').checked, true);
	assert.equal(root.querySelector('[data-configuration-key="dictation.model"]'), null);
	assert.ok(root.querySelector('[role="group"][data-settings-tree-item-id="dictation.model"]'));
	await configuration.updateValue('dictation.backend', 'codex');
	const subscription = root.querySelector('[data-settings-item-id="dictation.subscription"]');
	assert.match(subscription?.textContent ?? '', /ChatGPT dictation/);
	assert.match(subscription?.textContent ?? '', /Uses your Codex login from Models/);
	assert.match(subscription?.textContent ?? '', /transcribe while you speak/);
	await nextTurn();
	assert.match(subscription?.querySelector('[role="status"]')?.textContent ?? '', /Unavailable.*Models/);
	assert.equal(root.querySelector('[data-settings-item-id="dictation.cloudModel"]'), null);
	assert.equal(subscription?.getAttribute('role'), 'group');
	assert.equal(ownerDocument.getElementById(subscription?.getAttribute('aria-labelledby') ?? '')?.textContent, 'ChatGPT dictation');
	assert.match(ownerDocument.getElementById(subscription?.getAttribute('aria-describedby') ?? '')?.textContent ?? '', /Codex login from Models/);
	await configuration.updateValue('dictation.backend', 'cloud');
	assert.match(root.querySelector('[data-settings-item-id="dictation.cloudModel"]')?.textContent ?? '', /gpt-live-transcribe/);
	const instructions = root.querySelector<HTMLElement>('[data-settings-item-id="dictation.instructions"]');
	assert.match(instructions?.textContent ?? '', /OpenAI transcription also receives these instructions/);
	assert.equal(instructions?.querySelector<HTMLButtonElement>('button')?.disabled, true);
	await configuration.updateValue('dictation.cloudProvider', 'xai');
	assert.equal(root.querySelector('[data-settings-item-id="dictation.instructions"]'), null);
	assert.match(root.querySelector('[data-settings-item-id="dictation.cloudModel"]')?.textContent ?? '', /grok-voice-transcribe-2\.0/);
	assert.equal(root.querySelector('[data-configuration-key="dictation.subscription"]'), null);
	await configuration.updateValue('dictation.backend', 'local');
	const dictationVerbosityId = AccessibilityVerbositySettingId.DictationModels;
	assert.equal(root.querySelector(`[data-settings-item-id="${dictationVerbosityId}"]`), null);
	await preferences.openSettings({ section: 'accessibility' });
	assert.ok(root.querySelector(`[data-settings-item-id="${dictationVerbosityId}"]`));
	await commands.executeCommand('workbench.action.chat.manage');
	await nextTurn();
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Models');
	assert.ok(root.querySelector('.ash-settings-editor .ash-chat-models-catalog'));
	assert.equal(root.querySelector('[data-configuration-key="dictation.model"]'), null);
	const modelSwitch = root.querySelector<HTMLInputElement>('.ash-models-settings-model-row input[aria-label="Show GPT Test in model picker"]');
	assert.ok(modelSwitch);
	assert.equal(modelSwitch.getAttribute('aria-label'), 'Show GPT Test in model picker');
	modelSwitch.click();
	await nextTurn();
	assert.deepEqual(modelWrites, [false]);
	assert.equal(modelSwitch.getAttribute('aria-checked'), 'false');
	const modelSearch = root.querySelector<HTMLInputElement>('.ash-chat-models-catalog [role="combobox"]');
	assert.ok(modelSearch);
	modelSearch.value = 'missing';
	modelSearch.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.equal(root.querySelector('.ash-models-settings-model-row'), null);
	modelSearch.value = '';
	modelSearch.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	const apiInput = root.querySelector<HTMLInputElement>('[data-settings-tree-item-id^="models.providers."] input[type="password"]');
	assert.ok(apiInput);
	assert.equal(apiInput.closest('.ash-settings-field-row')?.querySelector('button'), null);
	apiInput.value = 'test-secret';
	apiInput.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	apiInput.dispatchEvent(new browserEnvironment.window.Event('blur'));
	await nextTurn();
	assert.deepEqual(savedKeys, ['test-secret']);
	assert.equal(root.textContent?.includes('test-secret'), false);
	await commands.executeCommand('workbench.action.closeActiveEditor');
	await preferences.openSettings({ section: 'appearance' });
	assert.equal(root.querySelector('[data-settings-category-id="teams"]'), null);
	const search = root.querySelector<HTMLInputElement>('.ash-settings-search input');
	assert.ok(search);
	const searchFor = (query: string) => {
		search.value = query;
		search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	};
	searchFor('@id:editor.wordWrap');
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Search results');
	assert.ok(root.querySelector('[data-settings-item-id="editor.wordWrap"]'));
	assert.equal(root.querySelector<HTMLElement>('.ash-settings-content-empty')?.hidden, true);
	assert.equal(root.querySelector('[data-settings-tree-group-id="editor-display"] > h4')?.textContent, 'Display');
	assert.equal(root.querySelector('[data-settings-category-id="teams"]'), null);
	searchFor('@id:ash.nonexistent.setting');
	assert.equal(root.querySelector<HTMLElement>('.ash-settings-content-empty')?.hidden, false);
	assert.equal(root.querySelector('.ash-settings-content-empty')?.textContent, 'No settings found.');
	searchFor('@id:editor.fontSize');
	assert.ok(root.querySelector('[data-settings-item-id="editor.fontSize"]'));
	assert.equal(root.querySelector<HTMLElement>('.ash-settings-content-empty')?.hidden, true);
	searchFor('');
	assert.equal(root.querySelector('.ash-settings-page h3')?.textContent, 'Appearance');
	search.value = 'advisor';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.ok(root.querySelector('[data-settings-category-id="agents"]'));
	assert.ok(root.querySelector('[data-settings-item-id="chat.advisor"]'));
	assert.equal(root.querySelector('[data-settings-category-id="teams"]'), null);
	search.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
	assert.equal(search.value, '');
	search.value = 'workbench.colorTheme';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.equal(root.querySelector('[data-settings-category-id="appearance"]')?.textContent, 'Appearance');
	search.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));

	root.querySelector<HTMLElement>('[data-settings-group-id="editor"]')?.click();
	root.querySelector<HTMLElement>('[data-settings-category-id="editor-fonts"]')?.click();
	assert.equal(root.querySelector<HTMLElement>('[data-settings-container]')?.dataset.activeSettingsCategory, 'editor-fonts');
	assert.ok(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontFamily}"]`));
	assert.equal(root.querySelector('[data-settings-item-id^="models.item."]'), null);
	const fontFamily = root.querySelector<HTMLInputElement>(`[data-configuration-key="${CodeEditorConfiguration.fontFamily}"]`);
	assert.ok(fontFamily);
	fontFamily.value = 'Fira Code';
	fontFamily.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
	await nextTurn();
	assert.equal(configuration.getValue(CodeEditorConfiguration.fontFamily), 'Fira Code');
	search.value = '@modified @id:editor.font*';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.ok(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontFamily}"]`));
	assert.equal(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontSize}"]`), null);
	fontFamily.focus();
	await configuration.updateValue(CodeEditorConfiguration.fontFamily, 'Iosevka');
	assert.equal(ownerDocument.activeElement, fontFamily, 'accepted writes retain focus on rows that still match');
	await configuration.updateValue(CodeEditorConfiguration.fontFamily, undefined);
	assert.equal(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontFamily}"]`), null);
	assert.equal(root.querySelector<HTMLElement>('.ash-settings-content-empty')?.hidden, false);
	await configuration.updateValue(CodeEditorConfiguration.fontFamily, 'Fira Code');
	assert.equal(root.querySelector(`[data-configuration-key="${CodeEditorConfiguration.fontFamily}"]`), fontFamily);
	search.value = '';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	root.querySelector<HTMLButtonElement>('.ash-settings-search-filter')?.click();
	assert.deepEqual(
		menuActions.filter(action => action.label).map(action => action.label),
		['Modified', 'Setting ID…', 'Experimental', 'Preview', 'Stable', 'Clear Filters'],
	);
	const idFilter = menuActions.find(action => action.id === 'settings.search.id');
	assert.ok(idFilter);
	await idFilter.run();
	hideMenu?.(false);
	assert.equal(search.value, '@id:');
	search.value = '@id:editor.fontFamily';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.ok(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontFamily}"]`));
	assert.equal(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontSize}"]`), null);
	root.querySelector<HTMLButtonElement>('.ash-settings-search-filter')?.click();
	const clearFilters = menuActions.find(action => action.id === 'settings.search.clearFilters');
	assert.ok(clearFilters);
	assert.equal(clearFilters.enabled, true);
	await clearFilters.run();
	hideMenu?.(false);
	assert.equal(search.value, '');
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'missing-theme');
	search.value = '@stable @id:workbench.colorTheme';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.match(root.querySelector('[data-configuration-key="workbench.colorTheme"]')?.textContent ?? '', /Unavailable \(missing-theme\)/);
	assert.equal(configuration.getValue(WorkbenchConfiguration.colorTheme), 'missing-theme');
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, undefined);

	search.value = 'font family';
	search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	assert.equal(root.querySelectorAll('.ash-settings-content-tree [data-settings-item-id]').length, 5);
	assert.ok(root.querySelector('[data-settings-item-id="chat.fontFamily"]'));
	assert.ok(root.querySelector('[data-settings-item-id="terminal.integrated.fontFamily"]'));
	assert.ok(root.querySelector('[data-settings-item-id="chat.input.fontFamily"]'));
	assert.ok(root.querySelector('[data-settings-item-id="chat.editor.fontFamily"]'));
	assert.ok(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontFamily}"]`));
	assert.equal(root.querySelector(`[data-configuration-key="${CodeEditorConfiguration.fontFamily}"]`), fontFamily);
	search.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }));
	assert.equal(root.querySelector('.ash-settings-navigation-tree')?.contains(ownerDocument.activeElement), true);
	assert.equal(root.querySelectorAll('.ash-settings-sidebar .ash-scrollbar-viewport').length, 1);
	assert.ok(root.querySelector('.ash-settings-sidebar > .ash-list-scrollable .ash-settings-navigation-tree'));
	search.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
	assert.equal(search.value, '');
	assert.ok(root.querySelectorAll('.ash-settings-content-tree [data-settings-item-id]').length > 1);

	await preferences.openSettings({ query: semanticQuery });
	assert.equal(root.querySelector('[data-settings-item-id="editor.fontSize"]'), null);
	assert.ok((await requestedSettings.p).includes('editor.fontSize'));
	await suggestedSettings.complete(['editor.fontSize']);
	assert.ok(root.querySelector('[data-settings-item-id="editor.fontSize"]'));
	assert.equal(ownerDocument.activeElement, search);

	await preferences.openSettings({ query: `@id:${WorkbenchConfiguration.modernUIEditorTabStyle}` });
	const styleBeforeNavigation = configuration.getValue(WorkbenchConfiguration.modernUI);
	const tabStyleRow = root.querySelector<HTMLElement>(`[data-settings-item-id="${WorkbenchConfiguration.modernUIEditorTabStyle}"]`)!;
	assert.match(tabStyleRow.textContent ?? '', /Applies in editor windows when Modern UI is on/);
	const styleLink = tabStyleRow.querySelector<HTMLElement>('.ash-link')!;
	assert.equal(styleLink.textContent, 'Modern UI');
	styleLink.focus();
	styleLink.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }));
	assert.equal(search.value, '', 'setting navigation clears the source filter');
	assert.equal(root.querySelector<HTMLElement>('[data-settings-container]')?.dataset.activeSettingsCategory, 'appearance');
	const styleCard = root.querySelector<HTMLElement>('[data-settings-tree-group-id="appearance.group.style"]')!;
	assert.equal(styleCard.querySelector('.ash-settings-tree-group-title')?.textContent, 'Workbench Style');
	assert.deepEqual([...styleCard.querySelectorAll<HTMLElement>('[data-settings-item-id]')].map(row => row.dataset.settingsItemId), workbenchStyleSettings);
	assert.equal(ownerDocument.activeElement, styleCard.querySelector('[role="switch"]'), 'setting navigation focuses the destination control');
	assert.equal(configuration.getValue(WorkbenchConfiguration.modernUI), styleBeforeNavigation, 'navigation leaves the style choice to the user');
	await commands.executeCommand('workbench.action.configureEditor');
	assert.equal(search.value, 'workbench.editor');
	assert.equal(ownerDocument.activeElement, search);
	const editorSettings = [...root.querySelectorAll<HTMLElement>('.ash-settings-content-tree [data-settings-item-id]')];
	assert.ok(editorSettings.length > 0);
	assert.ok(editorSettings.every(row => row.dataset.settingsItemId?.startsWith('workbench.editor')));
	await commands.executeCommand('workbench.action.openSettings', 'editor.fontFamily');
	assert.equal(root.querySelector('.ash-settings-search input'), search, 'query opening reuses the search owner');
	assert.equal(search.value, 'editor.fontFamily');
	assert.equal(ownerDocument.activeElement, search);
	assert.deepEqual([...root.querySelectorAll<HTMLElement>('.ash-settings-content-tree [data-settings-item-id]')].map(row => row.dataset.settingsItemId).sort(), [
		'chat.editor.fontFamily',
		'editor.fontFamily',
	]);
	assert.equal(root.querySelector(`[data-configuration-key="${CodeEditorConfiguration.fontFamily}"]`), fontFamily);
	await commands.executeCommand('workbench.action.openSettings', { query: '@id:editor.fontSize' });
	assert.equal(search.value, '@id:editor.fontSize');
	assert.equal(root.querySelectorAll('.ash-settings-content-tree [data-settings-item-id]').length, 1);
	const focusedSize = root.querySelector<HTMLInputElement>('[data-configuration-key="editor.fontSize"]')!;
	focusedSize.focus();
	await commands.executeCommand('workbench.action.openSettings', {
		query: '@id:editor.fontSize',
		focusSearch: false,
	});
	assert.equal(ownerDocument.activeElement, focusedSize, 'opening options can retain focus on the current control');
	await preferences.openSettings({ focusSearch: true });
	assert.equal(ownerDocument.activeElement, search);
	await assert.rejects(commands.executeCommand('workbench.action.openSettings', { query: 'changed', target: 5 }));
	assert.equal(search.value, '@id:editor.fontSize');
	await preferences.openSettings();
	assert.equal(search.value, '@id:editor.fontSize', 'an opening request without query preserves the current filter');
	await commands.executeCommand('workbench.action.openSettings', { query: '' });
	assert.equal(search.value, '');
	assert.equal(ownerDocument.activeElement, search);
	assert.ok(root.querySelectorAll('.ash-settings-content-tree [data-settings-item-id]').length > 1);
	await commands.executeCommand('workbench.action.chat.manage', '@provider:openai @capability:vision');
	const scopedSearch = root.querySelector<HTMLInputElement>('.ash-chat-models-catalog [role="combobox"]')!;
	assert.equal(scopedSearch.value, '@provider:openai @capability:vision');
	assert.equal(ownerDocument.activeElement, scopedSearch);
	await commands.executeCommand('workbench.action.closeActiveEditor');

	using language = editorServices.get(ILanguageService).registerLanguage({ id: 'settings-test-language' });
	await commands.executeCommand('workbench.action.openSettings', {
		query: '@lang:settings-test-language @id:editor.fontSize',
	});
	const languageSize = root.querySelector<HTMLInputElement>('[data-configuration-key="editor.fontSize"]');
	assert.ok(languageSize, 'language search shows language-overridable settings');
	languageSize.value = '29';
	languageSize.dispatchEvent(new browserEnvironment.window.Event('change', { bubbles: true }));
	await nextTurn();
	assert.equal(configuration.inspect<number>('editor.fontSize', { overrideIdentifier: 'settings-test-language' }).userLocal?.override, 29);
	assert.equal(configuration.inspect('editor.fontSize').userLocalValue, undefined, 'language editing leaves the base user setting absent');
	await preferences.openSettings({ query: '@lang:settings-test-language @modified @id:editor.fontSize' });
	assert.ok(root.querySelector('[data-settings-item-id="editor.fontSize"]'));
	await preferences.openSettings({ query: '@lang:settings-test-language @id:window.title' });
	assert.equal(root.querySelector('[data-settings-item-id="window.title"]'), null, 'non-overridable settings are excluded');
	await preferences.openSettings({ query: '@lang:unregistered @id:editor.fontSize' });
	assert.equal(root.querySelector('[data-settings-item-id="editor.fontSize"]'), null);
	await preferences.openSettings({ query: '@modified @id:editor.fontSize' });
	assert.equal(root.querySelector('[data-settings-item-id="editor.fontSize"]'), null, 'base modified filter excludes a language-only override');
	await preferences.openSettings({ query: '@id:editor.fontSize' });
	assert.notEqual(root.querySelector<HTMLInputElement>('[data-configuration-key="editor.fontSize"]')?.value, '29');

	root.querySelector<HTMLButtonElement>('.ash-modal-editor-close button')?.click();
	await nextTurn();
	assert.equal(host.hidden, true);
	assert.equal(ownerDocument.activeElement, trigger);
	await configuration.updateValue(CodeEditorConfiguration.fontFamily, 'After close');
	assert.equal(root.querySelector(`[data-settings-item-id="${CodeEditorConfiguration.fontFamily}"]`), null);
	const unusedMemoryOperation = async (): Promise<never> => { throw new Error('Unexpected memory mutation'); };
	const memoryScope = { type: 'profile' } as const;
	const projectScope = { type: 'project', projectId: 'project-1' } as const;
	let memory: Memory = { id: 'sample', scope: memoryScope, revision: 1, source: 'user', title: 'Sample', body: 'Saved body' };
	const bodyReads: number[] = [];
	let personalPolicy = { scope: memoryScope, revision: 1, reading: false, saving: false };
	services.registerInstance(IMemoriesService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		readModelMemoryEnabled: async () => ({ chat: true, code: false }),
		scopes: async threadId => [{
			label: threadId ? 'Project' : 'Personal',
			policy: threadId ? { scope: projectScope, revision: 1, reading: false, saving: false } : personalPolicy,
		}],
		list: async scope => {
			const { body, ...summary } = memory;
			return { memories: scope.type === 'profile' ? [summary] : [], cursor: undefined };
		},
		read: async entry => { bodyReads.push(entry.revision); return memory; },
		add: unusedMemoryOperation,
		update: unusedMemoryOperation,
		delete: unusedMemoryOperation,
		setPolicy: async (policy, reading, saving) => {
			assert.deepEqual(policy, personalPolicy);
			personalPolicy = { scope: memoryScope, revision: policy.revision + 1, reading, saving };
			return personalPolicy;
		},
		setModelMemoryEnabled: unusedMemoryOperation,
		readReference: async reference => {
			assert.equal(reference, 'memory:sample');
			return { title: 'Reference', body: 'Exact source text', revision: 1 };
		},
	});
	disposables.add(CommandsRegistry.register(OPEN_MEMORIES_COMMAND_ID, () => memoryNavigation.open(commands)));
	await openManagement('memory');
	await nextTurn();
	const memories = root.querySelector<HTMLElement>('.ash-settings-content-tree .ash-memories')!;
	assert.ok(memories);
	assert.equal(host.hidden, false);
	assert.equal(root.querySelectorAll('.ash-memories').length, 1);
	assert.deepEqual(bodyReads, []);
	const reading = memories.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Use saved memories"]')!;
	const saving = memories.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Let the model save memories"]')!;
	reading.click();
	await nextTurn();
	assert.equal(reading.getAttribute('aria-checked'), 'true');
	assert.equal(saving.getAttribute('aria-checked'), 'false');
	assert.equal(personalPolicy.reading, true);
	const manage = memories.querySelector<HTMLButtonElement>('button[aria-label="Manage saved memories"]')!;
	const manager = ownerDocument.getElementById(manage.getAttribute('aria-controls')!)!;
	const detail = manager.querySelector<HTMLElement>('.memories-detail')!;
	assert.equal(manage.getAttribute('aria-expanded'), 'false');
	assert.equal(manager.hidden, true);
	manage.click();
	await nextTurn();
	assert.equal(manage.getAttribute('aria-expanded'), 'true');
	assert.equal(manager.hidden, false);
	assert.equal(detail.hidden, true);
	const topic = manager.querySelector<HTMLButtonElement>('li button')!;
	assert.equal(topic.textContent, 'Sample');
	topic.click();
	await nextTurn();
	const memoryBody = memories.querySelector<HTMLTextAreaElement>('textarea')!;
	assert.equal(memoryBody.value, 'Saved body');
	assert.equal(topic.getAttribute('aria-current'), 'true');
	assert.equal(detail.hidden, false);
	assert.equal(ownerDocument.activeElement, detail.querySelector('input'));
	const refreshMemories = [...memories.querySelectorAll('button')].find(button => button.textContent === 'Refresh')!;
	refreshMemories.click();
	await nextTurn();
	assert.deepEqual(bodyReads, [1]);
	memory = { ...memory, revision: 2, body: 'Updated body' };
	refreshMemories.click();
	await nextTurn();
	assert.deepEqual(bodyReads, [1, 2]);
	assert.equal(memoryBody.value, 'Updated body');
	manage.click();
	await nextTurn();
	assert.equal(manager.hidden, true);
	assert.equal(detail.hidden, true);
	const reference = [...memories.querySelectorAll('label')].find(label => label.textContent === 'Memory reference')!.querySelector('input')!;
	reference.closest('details')!.open = true;
	reference.value = 'memory:sample';
	[...memories.querySelectorAll('button')].find(button => button.textContent === 'Open reference')!.click();
	await nextTurn();
	assert.equal(memoryBody.value, 'Exact source text');
	assert.equal(memoryBody.readOnly, true);
	assert.equal(manager.hidden, false);
	manage.click();
	await nextTurn();
	assert.equal(manager.hidden, true);
	await memoryNavigation.open(commands, { kind: 'reference', reference: 'memory:sample' });
	await nextTurn();
	assert.equal(memoryBody.value, 'Exact source text');
	assert.equal(memoryBody.readOnly, true);
	assert.equal(detail.hidden, false);
	assert.equal(host.hidden, false);
	manage.click();
	await nextTurn();
	manage.click();
	await nextTurn();
	manager.querySelector<HTMLButtonElement>('li button')!.click();
	await nextTurn();
	memoryBody.value = 'Unsaved draft';
	memoryBody.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	await preferences.openSettings({ section: 'appearance' });
	let discardMemoryDraft = false;
	const confirmation = mock.method(services.get(IDialogService), 'confirm', async () => ({ confirmed: discardMemoryDraft }));
	await commands.executeCommand('workbench.action.closeActiveEditor');
	assert.equal(confirmation.mock.callCount(), 1);
	assert.equal(host.hidden, false);
	await openManagement('memory');
	assert.equal(memoryBody.value, 'Unsaved draft');
	discardMemoryDraft = true;
	root.querySelector<HTMLButtonElement>('.ash-modal-editor-close button')?.click();
	await nextTurn();
	assert.equal(confirmation.mock.callCount(), 2);
	assert.equal(host.hidden, true);
	confirmation.mock.restore();
	const firstGroup = editor.activeGroup;
	await commands.executeCommand('workbench.action.openSettings', {
		groupId: firstGroup.id,
		query: '@id:editor.fontFamily',
	});
	const firstSearch = firstGroup.domNode.querySelector<HTMLInputElement>('.ash-settings-search input')!;
	const firstPane = firstGroup.activePane!;
	assert.equal(firstPane.group, firstGroup);
	assert.equal(firstSearch.value, '@id:editor.fontFamily');
	await commands.executeCommand('workbench.action.openSettings', {
		openToSide: true,
		groupId: firstGroup.id,
		query: '@id:editor.fontSize',
	});
	const secondGroup = editor.activeGroup;
	const secondSearch = secondGroup.domNode.querySelector<HTMLInputElement>('.ash-settings-search input')!;
	assert.notEqual(secondGroup, firstGroup, 'side opening takes precedence over an explicit group');
	assert.equal(firstGroup.activePane, firstPane);
	assert.notEqual(secondGroup.activePane, firstPane);
	assert.equal(firstSearch.value, '@id:editor.fontFamily');
	assert.equal(secondSearch.value, '@id:editor.fontSize');
	assert.equal(ownerDocument.activeElement, secondSearch);
	await commands.executeCommand('workbench.action.openSettings', {
		groupId: firstGroup.id,
		query: '@modified',
		preserveFocus: true,
	});
	assert.equal(firstSearch.value, '@modified');
	assert.equal(secondSearch.value, '@id:editor.fontSize');
	assert.equal(editor.activeGroup, secondGroup);
	assert.equal(ownerDocument.activeElement, secondSearch);
	await commands.executeCommand('workbench.action.openSettings', {
		groupId: firstGroup.id,
		query: '@id:editor.fontSize',
	});
	assert.equal(ownerDocument.activeElement, firstSearch);
	assert.equal(firstGroup.activePane, firstPane, 'reopening a group reuses its pane');
	await secondGroup.closeEditor(secondGroup.activeInput!);
	await nextTurn();
	assert.equal(firstGroup.activePane, firstPane, 'closing the other pane does not retire this pane');
	await commands.executeCommand('workbench.action.openSettings', {
		openToSide: true,
		query: '@id:editor.fontFamily',
	});
	assert.notEqual(editor.activeGroup, firstGroup);
	assert.equal(firstSearch.value, '@id:editor.fontSize');
	assert.equal(editor.activeGroup.domNode.querySelector<HTMLInputElement>('.ash-settings-search input')?.value, '@id:editor.fontFamily');
});

function findSettingCategory(layout: ReturnType<typeof createSettingsLayout>, settingId: string): string | undefined {
	return layout.find(category => category.groups.some(group => group.settings.some(setting => setting.id === settingId)))?.id;
}

async function nextTurn(): Promise<void> {
	await new Promise<void>(resolve => setTimeout(resolve, 0));
}

test('Local model Settings rows share translated snapshots and keep preparation running when hidden', async () => {
	using resources = new DisposableStore();
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	resources.add(toDisposable(resetNlsResolver));
	const configuration = resources.add(new WorkspaceService());
	await configuration.updateValue(DictationConfiguration.model, 'paraformer-large-online-ec6a3c64');
	const services = resources.add(new InstantiationService());
	services.registerInstance(IDialogService, resources.add(new DialogService()));
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, {
		_serviceBrand: undefined,
		onDidChangeHooks: Event.None,
		list: async () => {
			throw new Error('Unexpected Hook read in Skill fixture');
		},
	});
	services.registerInstance(ConfigurationServiceId, configuration);
	const changed = resources.add(new Emitter<void>());
	let modelStatus: IDictationModelStatus | undefined;
	const progress = (status: IDictationModelStatus): void => {
		modelStatus = status;
		changed.fire();
	};
	let finish!: (state: ModelState.Cancelled) => void;
	let cancellations = 0;
	const installed: string[] = [];
	services.registerInstance(ILocalTranscriptionModelService, {
		isSupported: true,
		getModel: async (model: string) => ({ model, available: false, sizeBytes: 0, downloadSizeBytes: 1024 * 1024, recommendedLanguages: ['cmn'], status: modelStatus }),
		listModels: async () => [],
		onDidChangeModels: changed.event,
		cancelModel: async () => {
			cancellations++;
			progress({ state: DictationModelState.Cancelled });
			finish(DictationModelState.Cancelled);
		},
		prepareModel: (model: string) => {
			installed.push(model);
			progress({ state: DictationModelState.Checking });
			return {
				completed: new Promise<ModelState.Cancelled>(resolve => {
					finish = resolve;
				}),
				cancel: async () => {
					cancellations++;
					progress({ state: DictationModelState.Cancelled });
					finish(DictationModelState.Cancelled);
				},
				dispose() { },
			};
		},
	} as unknown as LocalTranscriptionService);
	const root = h(browserEnvironment.window.document, 'div');
	root.ownerDocument.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(root)));
	services.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } });
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	const content = createContributedSettingsSection(services, resources, root, 'workbench', localDictationModelsSection);
	const renderer = resources.add(services.createInstance(SettingsRenderer, root, { onStatus() { } }));
	const model = resources.add(new SettingsTreeModel<ISetting | SettingsSectionReference>());
	resources.add(renderer.registerPages([content]));
	resources.add(renderer.createTree(root, { model, rootClassName: 'settings', groupClassName: 'settings-group', groupDescriptionClassName: 'settings-description', itemsClassName: 'settings-items' }));
	let visible = true;
	const render = () => {
		model.setChildren(visible ? content.getNodes() : []);
		renderer.updatePageVisibility(model, visible);
	};
	resources.add(content.onDidChange(render));
	render();
	await nextTurn();
	const modelRow = (): HTMLElement => root.querySelector('[data-settings-tree-item-id="dictation.model.paraformer-large-online-ec6a3c64"]')!;
	const action = (): HTMLButtonElement => modelRow().querySelector('button')!;
	const progressbar = (): HTMLProgressElement => modelRow().querySelector('progress')!;
	assert.match(modelRow().textContent!, /普通话.*1.0 MiB.*未安装/u);
	assert.equal(action().textContent, '安装');
	assert.equal(action().disabled, false);
	action().click();
	assert.deepEqual(installed, ['paraformer-large-online-ec6a3c64']);
	await nextTurn();
	assert.equal(action().textContent, '取消');
	assert.equal(modelRow().querySelector('[role="status"]')?.textContent, '正在检查模型文件…');
	assert.equal(progressbar().hasAttribute('value'), false);
	progress({ state: DictationModelState.Downloading, file: 'encoder.onnx', downloadedBytes: 2 * 1024 * 1024 });
	await nextTurn();
	assert.equal(modelRow().querySelector('[role="status"]')?.textContent, '正在下载…');
	visible = false;
	render();
	await nextTurn();
	assert.equal(cancellations, 0);
	visible = true;
	render();
	await nextTurn();
	assert.equal(progressbar().hasAttribute('value'), false);
	const retainedAction = action();
	progress({ state: DictationModelState.Downloading, file: 'decoder.onnx', downloadedBytes: 128 * 1024, packageDownloadedBytes: 512 * 1024 });
	await nextTurn();
	assert.equal(modelRow().querySelector('[role="status"]')?.textContent, '正在下载 50%');
	assert.equal(progressbar().value, 0.5);
	assert.equal(action(), retainedAction);
	action().click();
	await nextTurn();
	assert.equal(cancellations, 1);
	assert.equal(action().textContent, '安装');
	assert.equal(progressbar().hidden, true);
});

test('Models Settings separates its model, subscription and API cards and saves keys on blur', async () => {
	using disposables = new DisposableStore();
	const document = browserEnvironment.window.document;
	document.body.replaceChildren();
	const root = h(document, 'div');
	document.body.append(root);
	const saved: import('../../../../../platform/models/common/agentModels.js').CustomModelProvider[] = [];
	const keys: string[] = [];
	let removed = 0;
	let failed = false;
	let rejectKey = false;
	const model = { provider: 'openai', model: 'newest' };
	const chat = {
		onDidChangeModels: Event.None,
		listModelCatalog: async () => [
			{ model, displayName: 'Newest OpenAI' },
			{ model: { provider: 'openai', model: 'older' }, displayName: 'Older OpenAI' },
			{ model: { provider: 'anthropic', model: 'opus' }, displayName: 'Opus' },
		],
		listModelProviders: async () =>
			[...['openai', 'openai-compatible'].map(connection => ({
				connection,
				provider: connection,
				displayName: connection,
				apiKeyPolicy: 'required',
				apiKeyConfigured: true,
			})), { connection: 'chatgpt-subscription', provider: 'openai', displayName: 'ChatGPT subscription', access: 'subscription', active: true, configured: true, ready: true, apiKeyPolicy: 'unsupported', apiKeyConfigured: false }, { connection: 'unused-subscription', provider: 'other', displayName: 'Not connected', access: 'subscription', active: true, configured: false, ready: false, apiKeyPolicy: 'unsupported', apiKeyConfigured: false }],
		setModelPreferences: async () => { },
		listCustomModelProviders: async () => [],
		isModelVisible: () => true,
		removeCustomModelProvider: async () => { },
		saveCustomModelProvider: async (provider: (typeof saved)[number]) => {
			saved.push(provider);
		},
		setModelProviderApiKey: async (_id: string, key: string) => {
			if (rejectKey) throw new Error('Key write rejected');
			keys.push(key);
		},
		removeModelProviderApiKey: async () => {
			removed++;
		},
		refreshModels: async () => [],
		testProviderModel: async () => (failed ? { type: 'failed', message: 'Endpoint rejected this model' } : { type: 'passed' }),
	} as unknown as IChatService;
	const configuration = disposables.add(new WorkspaceService());
	const services = disposables.add(new InstantiationService());
	services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
	services.registerInstance(IAppServerHookApi, {
		_serviceBrand: undefined,
		onDidChangeHooks: Event.None,
		list: async () => {
			throw new Error('Unexpected Hook read in Skill fixture');
		},
	});
	services.registerInstance(ChatServiceId, chat);
	services.registerInstance(INotificationService, disposables.add(new TestNotificationService()));
	services.registerInstance(ILanguageModelsService, chat as unknown as ILanguageModelsService);
	services.registerInstance(IDialogService, { _serviceBrand: undefined } as IDialogService);
	services.registerInstance(ISecretStorageStatusService, {
		_serviceBrand: undefined,
		readState: async () => ({ status: 'available' }),
		authorizeAccess: async () => ({ status: 'available' }),
	});
	services.registerInstance(IAgentExecutionSettingsService, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		read: async () => ({
			revision: 1,
			settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' },
		}),
		configure: async () => { },
	});
	services.registerInstance(IContextViewService, disposables.add(new BrowserContextViewService(root)));
	services.registerInstance(ConfigurationServiceId, configuration);
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		show: () => true,
		getOpenAriaHint: () => undefined,
		disableHint: async () => { },
		showAccessibleViewHelp: () => { },
		dispose() { },
		[Symbol.dispose]() { },
	});
	services.registerSingleton(ICommandService, () => new CommandService(services));
	services.registerSingleton(IContextKeyService, () => new ContextKeyService());
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu: () => { }, hideContextMenu: () => { } });
	const content = createContributedSettingsSection(services, disposables, root, 'workbench', languageModelSettings) as SettingsPageRenderer<SettingsSectionReference>;
	const modelTree = disposables.add(new SettingsTreeModel<SettingsSectionReference>());
	disposables.add(
		new SettingsTree(root, {
			model: modelTree,
			rootClassName: 'ash-models-settings',
			groupClassName: 'ash-settings-content-group',
			groupDescriptionClassName: 'ash-settings-group-description',
			itemsClassName: 'ash-settings-list',
			renderReference: header => content.renderItem(header),
			renderItem: item => content.renderItem(item.value),
		}),
	);
	disposables.add(
		content.onDidChange(() => {
			modelTree.setChildren([
				{
					element: { kind: 'group', id: 'models', title: 'Models', description: '' },
					children: content.getNodes(),
				},
			]);
			content.setVisible(true);
		}),
	);
	content.setVisible(true);
	await nextTurn();
	assert.deepEqual(
		[...root.querySelectorAll('.ash-models-settings-model-copy > span')].map(row => row.textContent),
		['Newest OpenAI', 'Older OpenAI', 'Opus'],
	);
	assert.equal(root.querySelectorAll('.ash-models-settings-model-row').length, 3);
	assert.equal(root.querySelector('.ash-chat-models-provider'), null);
	assert.deepEqual(content.getNodes().map(node => node.element.id), ['models.catalog', 'models.subscriptions', 'models.providers']);
	assert.equal(root.querySelector('[data-settings-tree-item-id^="models.subscriptions."]:not([data-settings-tree-item-id="models.subscriptions.actions"])')?.textContent, 'ChatGPT subscriptionAccount connected');
	assert.equal(root.querySelectorAll('[data-settings-tree-item-id^="models.subscriptions."]:not([data-settings-tree-item-id="models.subscriptions.actions"])').length, 1);
	assert.equal(root.querySelector('.ash-chat-models-filters, .ash-models-settings-expand'), null);
	assert.equal(root.querySelector('.ash-chat-models-provider input'), null);
	modelTree.setChildren([{
		element: { kind: 'group', id: 'models', title: 'Models', description: '' },
		children: content.getNodes(new SettingsSearchQuery('Older')),
	}]);
	assert.ok(modelTree.visibleItems.some(node => node.id === 'models.catalog.openai/older' && node.title === 'Older OpenAI'));
	assert.deepEqual(
		[...root.querySelectorAll('.ash-models-settings-model-copy > span')].map(row => row.textContent),
		['Older OpenAI'],
	);
	modelTree.setChildren([{
		element: { kind: 'group', id: 'models', title: 'Models', description: '' },
		children: content.getNodes(),
	}]);
	const search = root.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
	const searchModels = (value: string): void => {
		search.value = value;
		search.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
	};
	search.focus();
	searchModels('OPENAI/OLDER');
	assert.deepEqual(
		[...root.querySelectorAll('.ash-models-settings-model-copy > span')].map(row => row.textContent),
		['Older OpenAI'],
	);
	assert.equal(document.activeElement, search);
	assert.equal(root.querySelectorAll('[data-settings-tree-item-id="models.providers.openai"]').length, 1);
	searchModels('missing model');
	assert.equal(root.querySelectorAll('.ash-models-settings-model-row').length, 0);
	assert.match(root.textContent ?? '', /No models found/);
	assert.equal(document.activeElement, search);
	searchModels('');
	assert.deepEqual(
		[...root.querySelectorAll('.ash-models-settings-model-copy > span')].map(row => row.textContent),
		['Newest OpenAI', 'Older OpenAI', 'Opus'],
	);
	assert.equal(root.querySelectorAll('[data-settings-tree-item-id="models.providers.openai"]').length, 1);
	const input = root.querySelector<HTMLInputElement>('[data-settings-tree-item-id="models.providers.openai"] input[type="password"]')!;
	const edit = (field: HTMLInputElement, value: string): void => {
		field.value = value;
		field.dispatchEvent(new browserEnvironment.window.Event('input', { bubbles: true }));
		field.dispatchEvent(new browserEnvironment.window.Event('blur'));
	};
	input.dispatchEvent(new browserEnvironment.window.Event('blur'));
	await nextTurn();
	assert.deepEqual(keys, []);
	assert.equal(removed, 0, 'An untouched masked key must not be removed');
	edit(input, 'new-test-key');
	await nextTurn();
	assert.deepEqual(keys, ['new-test-key']);
	assert.equal(input.value, '••••••••');
	edit(input, '');
	await nextTurn();
	assert.equal(removed, 1);
	rejectKey = true;
	edit(input, 'retry-test-key');
	await nextTurn();
	assert.equal(input.getAttribute('aria-invalid'), 'true');
	assert.equal(input.value, 'retry-test-key');
	rejectKey = false;
	input.dispatchEvent(new browserEnvironment.window.Event('blur'));
	await nextTurn();
	assert.equal(input.value, '••••••••');
	assert.equal(input.hasAttribute('aria-invalid'), false);
	[...root.querySelectorAll<HTMLButtonElement>('[data-settings-tree-item-id="models.providers.actions"] button')].find(button => button.textContent === 'New provider')!.click();
	const card = root.querySelector<HTMLElement>('[data-settings-tree-item-id^="models.providers.custom-"]')!;
	assert.equal(document.activeElement, card.querySelector('input'));
	const providerId = card.dataset.settingsTreeItemId!;
	modelTree.setQuery(`@id:${providerId}`);
	assert.deepEqual(modelTree.visibleItems.map(item => item.id), [providerId]);
	assert.equal(root.querySelector(`[data-settings-tree-item-id="${providerId}"]`), card);
	modelTree.setQuery('');
	edit(card.querySelector<HTMLInputElement>('input[aria-label="Provider name"]')!, 'Gateway');
	edit(card.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!, 'https://example.test/v1');
	await nextTurn();
	const button = (label: string): HTMLButtonElement => [...card.querySelectorAll<HTMLButtonElement>('button')].find(candidate => candidate.textContent === label)!;
	button('Add model').click();
	const first = card.querySelector<HTMLInputElement>('input[aria-label="Model ID"]')!;
	edit(first, 'first-private-model');
	card.querySelector<HTMLInputElement>('input[role="switch"][aria-label="1M context"]')!.click();
	button('Save model').click();
	await nextTurn();
	button('Add model').click();
	edit(first, 'second-private-model');
	edit(card.querySelector<HTMLInputElement>('input[aria-label="Context window (tokens)"]')!, '128000');
	button('Save model').click();
	await nextTurn();
	assert.deepEqual(saved.at(-1)?.models, [
		{ id: 'first-private-model', contextWindow: 1_000_000 },
		{ id: 'second-private-model', contextWindow: 128_000 },
	]);
	const testButton = button('Test models');
	testButton.click();
	await nextTurn();
	assert.equal(card.querySelector('.ash-settings-table-status')?.classList.contains('is-success'), true);
	edit(card.querySelector<HTMLInputElement>('input[aria-label="Base URL"]')!, 'https://another.test/v1');
	await nextTurn();
	assert.equal(card.querySelector('.ash-settings-table-status')?.classList.contains('is-success'), false);
	failed = true;
	testButton.click();
	await nextTurn();
	assert.match(card.textContent ?? '', /Endpoint rejected this model/);
	button('Add model').click();
	first.focus();
	const help = AccessibleViewRegistry.getImplementations()
		.filter(provider => provider.type === AccessibleViewType.Help && provider.name.startsWith('settingsSection-'))
		.map(provider => provider.getProvider(services))
		.find(provider => provider?.id === AccessibleViewProviderId.ChatModelConfiguration);
	assert.match(help?.provideContent() ?? '', /clear the field to remove a key/);
	help?.dispose();
});

test('Custom provider fields and test states use the Chinese catalog', () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		assert.equal(localize('models.catalog.search', 'Search models'), '搜索模型');
		assert.equal(localize('models.provider.name', 'Provider name'), '供应商名称');
		assert.equal(localize('models.provider.context', '1M context'), '1M 上下文');
		assert.equal(localize('models.provider.passed', 'Model test passed'), '模型测试通过');
		assert.equal(localize('models.discovery.unsupported', 'This endpoint does not provide a model list. Add model IDs manually.'), '此端点不提供模型列表，请手动添加模型 ID。');
		assert.equal(localize('models.provider.contextWindow', 'Context window (tokens)'), '上下文长度（tokens）');
	} finally {
		resetNlsResolver();
	}
});

function createSettingWidget(
	resources: import('../../../../../base/common/lifecycle.js').DisposableStore,
	container: HTMLElement,
	setting: ISetting,
	options: import('../../browser/settingsWidgets.js').SettingWidgetOptions & {
		clipboardService: IClipboardService;
		configurationService: import('../../../../../platform/configuration/common/configuration.js').IConfigurationService;
		contextMenuProvider: import('../../../../../base/browser/contextmenu.js').IContextMenuProvider;
		contextViewProvider: import('../../../../../platform/contextview/browser/contextView.js').IContextViewService;
	},
): import('../../browser/settingsWidgets.js').SettingWidget {
	const services = resources.add(new InstantiationService());
	services.registerInstance(ClipboardServiceId, options.clipboardService);
	services.registerInstance(ConfigurationServiceId, options.configurationService);
	services.registerInstance(IContextViewService, options.contextViewProvider);
	services.registerInstance(IContextMenuService, {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom' as const,
		...options.contextMenuProvider,
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
		hideContextMenu() { },
	});
	services.registerInstance(IHoverService, resources.add(new HoverService(options.configurationService, options.contextViewProvider, services.get(IContextMenuService))));
	services.registerInstance(IOpenerService, { open: async () => true } as unknown as IOpenerService);
	return instantiateSettingWidget(container, setting, { onStatus: options.onStatus, onOpenSettings: options.onOpenSettings, onRevealSetting: options.onRevealSetting }, services);
}

test('Chinese editor tab styles link to Modern UI and retain keyboard focus across metadata updates', () => {
	using resources = new DisposableStore();
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	resources.add(toDisposable(resetNlsResolver));
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const reveals: string[] = [];
	const descriptor = new DefaultSettings().get(WorkbenchConfiguration.modernUIEditorTabStyle);
	const widget = resources.add(createSettingWidget(resources, root, descriptor, {
		configurationService: resources.add(new WorkspaceService()),
		clipboardService: {
			_serviceBrand: undefined,
			triggerPaste() { },
			read: async () => [],
			readText: async () => '',
			writeText: async () => { },
			readFindText: async () => '',
			writeFindText: async () => { },
			readImage: async () => new Uint8Array(), writeImage: async () => { },
			readResources: async () => ({ resources: [], operation: 'copy' }),
			writeResources: async () => { },
			hasResources: async () => false,
		},
		contextViewProvider: resources.add(new BrowserContextViewService(root)),
		contextMenuProvider: { showContextMenu() { } },
		onStatus() { },
		onRevealSetting: key => reveals.push(key),
	}));
	root.append(widget.domNode);
	assert.match(widget.domNode.textContent ?? '', /适用于开启现代界面的编辑器窗口/);
	assert.doesNotMatch(widget.domNode.textContent ?? '', /`#|#`/);
	const link = widget.domNode.querySelector<HTMLElement>('.ash-link')!;
	assert.equal(link.textContent, '现代界面');
	assert.equal(link.tabIndex, 0);
	link.focus();
	widget.update(descriptor);
	assert.equal(widget.domNode.querySelector('.ash-link'), link);
	assert.equal(root.ownerDocument.activeElement, link);
	for (const key of ['Enter', ' ']) {
		link.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	}
	assert.deepEqual(reveals, [WorkbenchConfiguration.modernUI, WorkbenchConfiguration.modernUI]);
	widget.dispose();
	link.click();
	assert.equal(reveals.length, 2, 'disposing the widget releases its link listeners');
});

test('Settings widgets require their scoped clipboard registration and clean up when creation fails', async () => {
	using resources = new DisposableStore();
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const services = resources.add(new InstantiationService());
	const configuration = resources.add(new WorkspaceService());
	services.registerInstance(ConfigurationServiceId, configuration);
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(root)));
	services.registerInstance(IContextMenuService, {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom' as const,
		showContextMenu() { },
		hideContextMenu() { },
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
	});
	services.registerInstance(IHoverService, resources.add(new HoverService(configuration, services.get(IContextViewService), services.get(IContextMenuService))));
	assert.throws(() => instantiateSettingWidget(root, new DefaultSettings().get('editor.lineNumbers'), { onStatus() { } }, services), /clipboardService/);
	assert.equal(root.querySelector('.ash-configuration-setting'), null);
});

test('Models Settings keeps checks silent and removes the recovery row after explicit authorization', async () => {
	using resources = new DisposableStore();
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const services = resources.add(new InstantiationService());
	services.registerInstance(ConfigurationServiceId, resources.add(new WorkspaceService()));
	services.registerInstance(INotificationService, resources.add(new TestNotificationService()));
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		show: () => true,
		getOpenAriaHint: () => undefined,
		disableHint: async () => { },
		showAccessibleViewHelp: () => { },
		dispose() { },
		[Symbol.dispose]() { },
	});
	services.registerInstance(ILanguageModelsService, {
		onDidChangeModels: Event.None,
		listModelCatalog: async () => [],
		listModelProviders: async () => [],
		listCustomModelProviders: async () => [],
	} as unknown as ILanguageModelsService);
	let state: { status: 'accessDenied' | 'available'; mode: 'encrypted' | 'file'; } = {
		status: 'accessDenied',
		mode: 'encrypted',
	};
	const mutations: string[] = [];
	services.registerInstance(ISecretStorageStatusService, {
		_serviceBrand: undefined,
		readState: async () => state,
		authorizeAccess: async () => {
			mutations.push('authorize');
			state = { status: 'available', mode: 'encrypted' };
			return state;
		},
	});
	services.registerSingleton(ICommandService, () => new CommandService(services));
	services.registerSingleton(IContextKeyService, () => new ContextKeyService());
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu: () => { }, hideContextMenu: () => { } });
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(root)));
	const content = createContributedSettingsSection(services, resources, root, 'workbench', languageModelSettings) as SettingsPageRenderer<SettingsSectionReference>;
	content.setVisible(true);
	await nextTurn();
	const node = content
		.getNodes()
		.flatMap(group => group.children ?? [])
		.find(node => node.element.id === 'models.credentials.storage')!;
	assert.equal(node.element.kind, 'item');
	if (node.element.kind !== 'item') throw new Error('Expected credential storage item');
	root.append(content.renderItem(node.element.value));
	const button = (label: string): HTMLButtonElement => [...root.querySelectorAll('button')].find(button => button.textContent === label)!;
	assert.deepEqual(mutations, []);
	button('Authorize system keyring').click();
	await nextTurn();
	assert.deepEqual(mutations, ['authorize']);
	assert.ok(!content.getNodes().flatMap(group => group.children ?? []).some(node => node.element.id === 'models.credentials.storage'));
});

test('segmentedIcons select setting renders equal-width icon options, updates labels, and clears selection for custom values', async () => {
	using resources = new DisposableStore();
	const root = h(browserEnvironment.window.document, 'div');
	browserEnvironment.window.document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	const services = resources.add(new InstantiationService());
	const configuration = resources.add(new WorkspaceService());
	services.registerInstance(ConfigurationServiceId, configuration);
	const { BrowserClipboardService } = await import('../../../../../platform/clipboard/browser/clipboardService.js');
	services.registerInstance(ClipboardServiceId, resources.add(new BrowserClipboardService(undefined)));
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(root)));
	services.registerInstance(IContextMenuService, {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom' as const,
		showContextMenu() { },
		hideContextMenu() { },
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
	});
	services.registerInstance(IHoverService, resources.add(new HoverService(configuration, services.get(IContextViewService), services.get(IContextMenuService))));
	const base = new DefaultSettings().get(WorkbenchConfiguration.colorTheme);
	assert.equal(base.valueType, 'select');
	const setting = {
		...base,
		control: 'segmentedIcons' as const,
		title: 'Theme',
		options: [
			{ value: 'system', label: 'System', icon: Lxicon.desktop },
			{ value: 'ash-light', label: 'Light', icon: Lxicon.sun },
			{ value: 'ash-dark', label: 'Dark', icon: Lxicon.moon },
		],
	};
	const widget = resources.add(instantiateSettingWidget(root, setting, { onStatus() { } }, services));
	root.append(widget.domNode);
	const control = widget.domNode.querySelector<HTMLElement>('[role="toolbar"]')!;
	assert.ok(control.classList.contains('ash-segmented-control-icon'));
	assert.equal(control.classList.contains('ash-segmented-control-content'), false);
	const buttons = [...control.querySelectorAll<HTMLButtonElement>('button')];
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-label')), ['System', 'Light', 'Dark']);
	assert.deepEqual(buttons.map(button => button.textContent), ['', '', '']);
	assert.deepEqual(buttons.map(button => button.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id')), ['desktop', 'sun', 'moon']);
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['true', 'false', 'false']);
	buttons[2]!.click();
	await nextTurn();
	assert.equal(configuration.getValue(WorkbenchConfiguration.colorTheme), 'ash-dark');
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['false', 'false', 'true']);
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'ash-high-contrast-light');
	assert.ok(control.classList.contains('ash-segmented-control-unselected'));
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['false', 'false', 'false']);
	widget.update({
		...setting,
		title: '主题',
		options: [
			{ value: 'system', label: '系统', icon: Lxicon.desktop },
			{ value: 'ash-light', label: '浅色', icon: Lxicon.sun },
			{ value: 'ash-dark', label: '深色', icon: Lxicon.moon },
		],
	});
	assert.equal(control.getAttribute('aria-label'), '主题');
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-label')), ['系统', '浅色', '深色']);
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, undefined);
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['true', 'false', 'false']);
});
