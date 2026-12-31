import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import '../../../../github/browser/githubPlugin.contribution.js';
import { promiseWithResolvers } from '../../../../../../base/common/async.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { createTestLanguageModelToolsService } from '../../../../chat/test/common/tools/testLanguageModelToolsService.js';
import { BrowserClipboardService } from '../../../../../../platform/clipboard/browser/clipboardService.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { ContextMenuService } from '../../../../../../platform/contextview/browser/contextMenuService.js';
import type { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { TestNotificationService } from '../../../../../../../../test/fixtures/browser/notificationFixture.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../../../services/configuration/test/common/testServices.js';
import { ConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { parseExtensionManifest } from '../../../../../services/extensions/common/extensionManifest.js';
import { DefaultSettings } from '../../../../../services/preferences/common/preferencesModels.js';
import { createSettingsLayout, settingsRootNodes } from '../../../../preferences/browser/settingsLayout.js';
import { SettingsRenderer, ManagementFormRenderer } from '../../../../preferences/browser/settingsTree.js';
import { SettingsTreeModel } from '../../../../preferences/browser/settingsTreeModels.js';
import { TOCTree, TOCTreeModel } from '../../../../preferences/browser/tocTree.js';
import type { ISetting } from '../../../../../services/preferences/common/preferences.js';
import '../../../../preferences/browser/media/settingsEditor.css';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { localize } from '../../../../../../nls.js';
import { ICustomizationMarketplaceService } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceWorkbenchService } from '../../../../chat/browser/aiCustomization/customizationMarketplaceWorkbenchService.js';
import '../../../../chat/browser/aiCustomization/customizationMarketplace.contribution.js';
import '../../../../../../base/browser/ui/styles.css';
import { IGlobalExtensionEnablementService } from '../../../../../../platform/extensionManagement/common/extensionManagement.js';
import { GlobalExtensionEnablementService } from '../../../../../../platform/extensionManagement/common/extensionEnablementService.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { ExtensionEditor } from '../../../browser/extensionEditor.js';
import { EditorPanes } from '../../../../../browser/editor.js';
import { ExtensionsInput } from '../../../common/extensionsInput.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { extensionDetailRegistry } from '../../../browser/extensionDetails.js';
import { IExtensionApi, type ExtensionResourceRequest } from '../../../../../../platform/extensions/common/extensionApi.js';
import { createBuiltinExtensionFixture } from '../../../../../../../../test/fixtures/browser/builtinExtensionsFixture.js';
import { ExtensionResourceLoaderService } from '../../../../../../platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../../services/storage/browser/storageService.js';
import '../../../../../../base/browser/ui/inputbox/inputbox.css';
import '../../../../../../base/browser/ui/list/list.css';
import { IPromptsService } from '../../../../chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../../chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IChatSessionNavigationService } from '../../../../../services/chat/common/chatSessionNavigationService.js';
import '../../../../../../base/browser/ui/dialog/dialog.css';
import '../../../../../../base/browser/ui/button/button.css';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { ContextKeyService, IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { HoverService, IHoverService } from '../../../../../../platform/hover/browser/hoverService.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../../platform/contextview/browser/contextViewService.js';
import { ChatAIDisabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService, type IConfigurationChangeEvent } from '../../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { BrowserDialogHandler } from '../../../../../browser/parts/dialogs/dialogHandler.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import '../../../../../browser/parts/dialogs/dialog.web.contribution.js';
import { IDialogsModel, IWorkbenchDialogHandler } from '../../../../../common/dialogs.js';
import { DialogService } from '../../../../../services/dialogs/common/dialogService.js';
import { ILanguageServerService } from '../../../../../../platform/language/common/languageServerService.js';
import type { IExtensionManagementApi } from '../../../../../../platform/extensionManagement/common/extensionManagementApi.js';
import { IExtensionManagementService, OPEN_EXTENSIONS_COMMAND_ID, type ExtensionsInstalledPackage, type ExtensionsOpenOptions } from '../../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IAppServerHookApi, IAppServerSkillApi, IServerEventApi } from '../../../../../../platform/agentHost/common/appServerApi.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { ILanguagePackService } from '../../../../../../platform/languagePacks/common/languagePacks.js';
import { ILocalizationService } from '../../../../../services/localization/common/localizationService.js';
import { IAppServerRemoteAgentService } from '../../../../../services/remote/common/appServerRemoteAgentService.js';
import { CLOSE_EDITOR_COMMAND_ID } from '../../../../../browser/parts/editor/editorCommands.js';
import { AppServerExtensionManagementService } from '../../../../../services/extensionManagement/browser/appServerExtensionManagementService.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { WorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import '../../../../../browser/parts/media/paneCompositePart.css';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { type IViewContainerModel, ViewsRegistry } from '../../../../../common/views.js';
import { ExtensionsViewPaneContainer } from '../../../browser/extensionsViewlet.js';
import '../../../browser/extensions.contribution.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../common/contributions.js';
import { CommandService } from '../../../../../services/commands/common/commandService.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { IPluginManagementService } from '../../../../../../platform/extensionManagement/common/pluginManagementService.js';
import type { IPluginManagementApi } from '../../../../../../platform/extensionManagement/common/pluginManagementApi.js';
import type { PluginPackageDto, PluginPackageCommandParams, ServerNotification } from '../../../../../../../../.build/protocol/typescript/index.js';
import { AppServerPluginManagementService } from '../../../../../services/extensionManagement/browser/appServerPluginManagementService.js';
import { ILocalGitService } from '../../../../../../platform/git/common/localGitService.js';
import { canceled } from '../../../../../../base/common/errors.js';
import { ILogService, NullLoggerService } from '../../../../../../platform/log/common/log.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { McpServersViewPane } from '../../../browser/extensionsViews.js';
import { IFileService, type IFileChangeEvent } from '../../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { MemoryFileService, MemoryResourceStore } from '../../../../bulkEdit/test/browser/bulkEditTestServices.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { LanguageService } from '../../../../../../editor/common/services/languageService.js';
import { ILanguageFeaturesService } from '../../../../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../../../editor/common/services/languageFeaturesService.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { ModelService } from '../../../../../../editor/common/services/modelService.js';
import { IFileTextModelService } from '../../../../../services/textmodelResolver/common/textModelResourceService.js';
import { BrowserTextModelService } from '../../../../../services/textmodelResolver/browser/browserTextModelService.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensionService.js';
import { URI } from '../../../../../../base/common/uri.js';
import { TestWorkspaceService } from '../../../../../services/configuration/test/common/testServices.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IWorkspaceExtensionsConfigService, WorkspaceExtensionsConfigService } from '../../../../../services/extensionRecommendations/common/workspaceExtensionsConfig.js';
import { IExtensionRecommendationsService, IExtensionIgnoredRecommendationsService } from '../../../../../services/extensionRecommendations/common/extensionRecommendations.js';
import { ExtensionIgnoredRecommendationsService } from '../../../../../services/extensionRecommendations/common/extensionIgnoredRecommendationsService.js';
import { ExtensionRecommendationsService } from '../../../browser/extensionRecommendationsService.js';
import { ExtensionUiTarget } from '../../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ILanguageModelToolsService } from '../../../../chat/common/tools/languageModelToolsService.js';
import { IMcpServerStatusService, type McpServerStatus } from '../../../../../../platform/mcp/common/mcpServerStatusService.js';
import { createAppServerMcpServerStatusApi } from '../../../../../../platform/mcp/browser/mcpServerStatusApi.js';
import { AppServerMcpServerManagementService } from '../../../../../../platform/mcp/browser/appServerMcpServerManagementService.js';
import { IMcpServerManagementService, type McpServerConfiguration } from '../../../../../../platform/mcp/common/mcpServerManagementService.js';
import { AppServerRemoteError } from '../../../../../../platform/agentHost/common/appServerError.js';
import type { AppServerProtocolClient } from '../../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { ViewContainerModel } from '../../../../../services/views/common/viewContainerModel.js';
import { IConnectorService, type ConnectorView } from '../../../../../../platform/connectors/common/connectorService.js';
import { registerSkillActions } from '../../../../chat/browser/promptSyntax/skillActions.js';
import { LanguageServerSettingsModel } from '../../../../language/browser/languageServerSettingsModel.js';
import { setNlsMessages } from '../../../../../../nls.js';
import { IAgentExecutionSettingsService, type ExecutionSettings } from '../../../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { SandboxDefaultsModel, SandboxDiagnosticsModel } from '../../../../preferences/browser/preferences.contribution.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { SettingsNavigation } from '../../../../preferences/browser/settingsLayout.js';
import type { IWorkspaceTrustApi } from '../../../../../../platform/workspace/common/workspaceTrust.js';

if (new URLSearchParams(window.location.search).get('locale') === 'zh-CN') {
	setNlsMessages('zh-CN', chineseCatalog.bundles);
}

const disposables = new DisposableStore();
const services = disposables.add(new InstantiationService());
services.registerInstance(IClipboardService, disposables.add(new BrowserClipboardService(navigator.clipboard)));
services.registerInstance(INotificationService, disposables.add(new TestNotificationService()));
services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
services.registerInstance(IAppServerHookApi, { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
let activeSessionId: string | undefined;
services.registerInstance(IChatSessionNavigationService, { getActiveConversation: () => activeSessionId ? { sessionId: activeSessionId, threadId: 'fixture-thread' } : undefined } as IChatSessionNavigationService);
const changed = disposables.add(new Emitter<void>());
const requests: unknown[] = [];
const managementReads = { installed: 0, skills: 0, connectors: 0 };
let offline = false;
let holdSearch = false;
let rejectSearch: ((error: Error) => void) | undefined;
let heldOpen: Promise<void> | undefined;
const configurationChanged = disposables.add(new Emitter<IConfigurationChangeEvent>());
let discoveryEnabled = true;
let aiDisabled = false;
let installed: ExtensionsInstalledPackage[] = [];

function installedDto({ summary, capabilities, ...entry }: ExtensionsInstalledPackage) {
	return {
		...entry,
		summary: summary && { ...summary, uiTargets: summary.uiTargets && [...summary.uiTargets] },
		capabilities: capabilities.map(capability => ({ ...capability, permissions: [...capability.permissions] })),
	};
}

let generation = 1;
const legacyUiTargets = new URLSearchParams(location.search).has('legacyUiTargets');
const summary = { uiTargets: legacyUiTargets ? undefined : [ExtensionUiTarget.IDE, ExtensionUiTarget.Agents], id: 'example/web', version: '1.0.0', packageType: 'plugin', displayName: 'Web tools', description: 'TypeScript server and review skill' };
const reference = { id: summary.id, version: summary.version, digest: 'sha256:' + 'a'.repeat(64) };
const capabilities = [
	{ kind: 'executable' as const, id: 'typescript-language-server', contractVersion: '1', permissions: ['process'], authenticationProvider: null },
	{ kind: 'language' as const, id: 'typescript', contractVersion: '1', permissions: [], authenticationProvider: null },
	{ kind: 'skill' as const, id: 'review', contractVersion: '1', permissions: [], authenticationProvider: null },
	...(new URLSearchParams(location.search).has('connectorBundle') ? [{ kind: 'connector' as const, id: 'github', contractVersion: '1', permissions: [], authenticationProvider: null }] : []),
];
const packageDetails = { uiTargets: summary.uiTargets, package: reference, packageType: summary.packageType, displayName: summary.displayName, description: summary.description, license: 'MIT', source: 'thirdParty' as const, upstream: null, capabilities };
const mcpSummary = { uiTargets: legacyUiTargets ? undefined : [ExtensionUiTarget.Agents], id: 'catalog/docs@ash', version: '1.0.0', packageType: 'mcp', displayName: 'Docs MCP', description: 'Documentation tools' };
const mcpDetails = { ...packageDetails, ...mcpSummary, package: { ...reference, id: mcpSummary.id }, capabilities: [{ kind: 'mcp' as const, id: 'docs-server', contractVersion: '1', permissions: ['network'], authenticationProvider: null }] };
const discoveryFixture = new URLSearchParams(location.search).has('marketplace');
const partialDiscoveryFailure = new URLSearchParams(location.search).has('partialDiscoveryFailure');
const nativeEditor = new URLSearchParams(location.search).has('nativeEditor');
const extensionId = nativeEditor ? 'ash.native-editor-sample' : 'publisher.sample';
const extensionSummary = { ...summary, uiTargets: legacyUiTargets ? undefined : [ExtensionUiTarget.IDE], id: nativeEditor ? 'ash.native-editor-sample@ash' : 'publisher.sample@ash', packageType: 'editor', displayName: nativeEditor ? 'Native editor sample' : 'Sample editor extension' };
const extensionReference = { ...reference, id: extensionSummary.id };
const extensionCapabilities = [{ kind: 'editorExtension' as const, id: 'publisher.sample', contractVersion: '1', permissions: [], authenticationProvider: null }];
const extensionDetails = { ...packageDetails, package: extensionReference, ...extensionSummary, capabilities: extensionCapabilities };
const uninstalled = new URLSearchParams(location.search).has('uninstalled');
const rustBuiltIn = new URLSearchParams(location.search).has('rustBuiltIn');
const rustSnapshotManifest = { publisher: 'ash', name: 'snapshot-fixture', version: '1.0.0', displayName: '静态资源（Rust 目录）', description: 'Rust package snapshot', ashUiTargets: ['ide', 'agents'], contributes: {} };
const extensionManifest = { publisher: 'Fixture publisher', author: { name: 'Fixture author' }, name: 'sample', icon: 'icon.svg', categories: ['Programming Languages'], homepage: 'https://example.invalid/tools' };
let heldReadme: ((text: string) => void) | undefined;
let pendingUpdate: Promise<void> | undefined;
let completeUpdate: (() => void) | undefined;
let holdReadme = false;
const fixtureReadme = '# Sample editor extension\n\nTools for working with your project.\n\n## Features\n\n- Inspect and review workspace files\n- Keep your tools in the editor\n\n## Getting started\n\nInstall the extension and review its requested permissions.\n\n[Homepage](https://example.invalid/tools)\n' + (new URLSearchParams(location.search).has('unsafeReadme') ? '\n[Unsafe](command:fixture.unsafe)\n\n<script>window.fixtureUnsafe = true</script>\n' : '');
const readmeContent = fixtureReadme + (new URLSearchParams(location.search).has('longReadme')
	? Array.from({ length: 40 }, (_, index) => `\n\n## Documentation section ${index}\n\nSynthetic content for the shared Extensions editor scrollbar.\n`).join('')
	: '');
const readPackageResource = async (request: ExtensionResourceRequest): Promise<Uint8Array> => {
	requests.push(['extensionResource', request]);
	if (rustBuiltIn && request.extensionId === 'ash.snapshot-fixture') {
		if (request.path === 'package.json') { return new TextEncoder().encode(JSON.stringify(rustSnapshotManifest)); }
		throw new Error('Static fixture has no README or executable resources');
	}
	if (request.path === 'package.json') { return new TextEncoder().encode(JSON.stringify(extensionManifest)); }
	if (request.path === 'README.md') { if (holdReadme) { holdReadme = false; return new TextEncoder().encode(await new Promise<string>(resolve => { heldReadme = resolve; })); } return new TextEncoder().encode(readmeContent); }
	if (request.path === 'icon.svg') { return new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" rx="8" fill="#3355aa"/><path d="m32 40 32-16 32 16v48L64 104 32 88Z" fill="none" stroke="white" stroke-width="8"/></svg>'); }
	throw new Error('Package resource is missing');
};
const builtinPackages = createBuiltinExtensionFixture();
type IconResult = 'success' | 'unavailable' | 'invalid';
let pendingIcons: Promise<IconResult> | undefined;
async function waitForIcon(id: string): Promise<IconResult> {
	requests.push(['heldIcon', id]);
	const result = await pendingIcons;
	if (result === 'unavailable') throw new Error('Icon unavailable');
	return result ?? 'success';
}
services.registerInstance(IExtensionApi, {
	_serviceBrand: undefined,
	list: async () => ({
		generation: 1, diagnostics: [], extensions: [
			...(await builtinPackages.list('cached')).extensions,
			...uninstalled ? [] : [{ id: extensionId, name: 'sample', publisher: 'Fixture publisher', version: '1.0.0', displayName: extensionSummary.displayName, sourceKind: 'registry' as const, manifestSha256: reference.digest, packageSha256: reference.digest, manifestJson: JSON.stringify(extensionManifest) }],
			...rustBuiltIn ? [{ id: 'ash.snapshot-fixture', ...rustSnapshotManifest, sourceKind: 'builtIn' as const, manifestSha256: reference.digest, packageSha256: reference.digest, manifestJson: JSON.stringify(rustSnapshotManifest) }] : [],
		]
	}),
	resources: new ExtensionResourceLoaderService(async request => {
		if (pendingIcons && /\.(svg|png)$/iu.test(request.path) && await waitForIcon(request.extensionId) === 'invalid') {
			return new TextEncoder().encode('invalid image');
		}
		return request.extensionId === extensionId || rustBuiltIn && request.extensionId === 'ash.snapshot-fixture' ? readPackageResource(request) : builtinPackages.resources.readExtensionResourceBytes(request);
	}),
});
services.registerInstance(IOpenerService, { open: async (href, options) => { requests.push(['openLink', String(href), options]); return true; } } as IOpenerService);
services.registerSingleton(IMarkdownRendererService, () => services.createInstance(MarkdownRendererService));
let editorPolicyRevision = 1;
let editorEntrypoint: string | null = nativeEditor ? 'bin/darwin-arm64/ash-native-editor-sample' : 'dist/extension.js';
const editorPolicies = new Map<string, { enabled: boolean; granted: boolean; }>();
function editorPolicySnapshot() {
	return {
		revision: editorPolicyRevision, extensions: installed.filter(entry => entry.capabilities.some(capability => capability.kind === 'editorExtension')).map(entry => ({
			installationId: entry.installationId, package: entry.package, entrypoint: editorEntrypoint, executionKind: nativeEditor ? 'native' as const : 'node' as const,
			...(editorPolicies.get(entry.installationId) ?? { enabled: true, granted: false }),
		}))
	};
}
let sourceRevision = 0;
let sources = [{ id: 'ash', kind: 'ash' as const, enabled: true, productOwned: true }];
if (partialDiscoveryFailure) { sources.push({ id: 'offline-source', kind: 'ash', enabled: true, productOwned: false }); }
if (new URLSearchParams(location.search).has('pagedDiscovery')) { sources.push({ id: 'other', kind: 'ash', enabled: true, productOwned: false }); }
function discoveryPackages(sourceId: string, kind: 'skill' | 'mcp') {
	const base = kind === 'mcp' ? mcpDetails : packageDetails;
	if (kind === 'skill' && new URLSearchParams(location.search).has('builtInSkills')) {
		return ['ash', 'team'].map(registry => ({
			...base, package: { ...base.package, id: `ash.review@${registry}` }, displayName: `Review from ${registry}`,
		}));
	}
	if (!new URLSearchParams(location.search).has('pagedDiscovery')) { return [base]; }
	return Array.from({ length: 73 }, (_, index) => ({
		...base,
		package: { ...base.package, id: `catalog/${kind === 'mcp' ? 'server' : 'item'}-${index}@${sourceId}` },
		displayName: `Item ${index}`,
	}));
}
const builtInProviderStates = new Map([
	['ash.github-authentication', { enabled: true, running: true }],
	['ash.rust', { enabled: true, running: true }],
]);
if (new URLSearchParams(location.search).has('github')) {
	builtInProviderStates.set('ash.github', { enabled: true, running: false });
	installed.push({ installationId: 'fixture-github', package: { ...reference, id: 'ash.github@ash' }, state: 'installed', capabilities: [] });
}
function builtInProviders() {
	return { revision: editorPolicyRevision, canChangeEnablement: !new URLSearchParams(location.search).has('readOnlyProviders'), providers: [...builtInProviderStates].map(([id, state]) => ({ id, ...state })) };
}
const api: IExtensionManagementApi = {
	icon: async ({ packageId }) => {
		if (packageId !== 'ash.github@ash') return null;
		const invalid = pendingIcons && await waitForIcon(packageId) === 'invalid';
		return {
			mediaType: 'image/svg+xml', dataBase64: btoa(invalid ? 'invalid image' : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>'),
		};
	},
	updates: async () => { throw new Error('This fixture does not exercise extension updates'); },
	setUpdatePolicy: async () => { throw new Error('This fixture does not exercise extension updates'); },
	checkForUpdates: async () => {
		requests.push(['checkForUpdates']);
		return {
			revision: 1, policy: { autoCheckUpdates: true, autoUpdate: false }, canManage: true, checking: false, lastCheckedAt: 1000,
			available: [{ installationId: 'sample-installation', current: reference, available: { ...reference, version: '2.0.0' } }],
			updated: [], failures: ['offline-source'],
		};
	},
	recommendationEnvironment: async () => ({ platform: 'other', executables: new URLSearchParams(location.search).has('productTips') ? ['python3'] : [] }),
	lookup: async () => { throw new Error('Unexpected installed catalog lookup'); },
	searchPage: async params => {
		requests.push(['searchPage', params]);
		if (holdSearch) { holdSearch = false; await new Promise<void>((_, reject) => { rejectSearch = reject; }); }
		if (offline || params.sourceId === 'offline-source') { throw new Error('Catalog unavailable'); }
		const entries = discoveryPackages(params.sourceId, params.capabilityKind === 'mcp' ? 'mcp' : 'skill').map(entry => ({
			id: entry.package.id, version: entry.package.version, packageType: entry.packageType,
			displayName: entry.displayName, description: entry.description,
		}));
		const filtered = entries.filter(value => [value.id, value.displayName, value.description].some(text => text.toLowerCase().includes(params.query.toLowerCase())));
		const offset = params.cursor ? Number(params.cursor) : 0;
		const end = Math.min(offset + params.pageSize, filtered.length);
		return { packages: filtered.slice(offset, end), total: BigInt(filtered.length), nextCursor: end < filtered.length ? String(end) : null };
	},
	builtInProviders: async () => builtInProviders(),
	toolDetails: async () => { throw new Error('unused'); },
	setToolPermission: async () => { throw new Error('unused'); },
	setBuiltInProviderEnablement: async params => {
		requests.push(['builtInPolicy', params]);
		if (!builtInProviders().canChangeEnablement) { throw new Error('ResourceNotOwner'); }
		if (!builtInProviderStates.has(params.id) || params.expectedRevision !== editorPolicyRevision) { throw new Error('Policy revision conflict'); }
		builtInProviderStates.set(params.id, { enabled: params.enabled, running: false });
		editorPolicyRevision++;
		generation++;
		changed.fire();
		return builtInProviders();
	},
	sources: async () => ({ revision: sourceRevision, sources }),
	addSource: async params => {
		requests.push(['addSource', params]);
		if (params.expectedRevision !== sourceRevision) { throw new Error('Source revision conflict'); }
		sources = [...sources, { id: params.sourceId, kind: 'ash', enabled: true, productOwned: false }]; sourceRevision++; generation++; changed.fire();
		return { revision: sourceRevision, sources };
	},
	setSourceEnabled: async params => {
		requests.push(['setSourceEnabled', params]);
		if (params.expectedRevision !== sourceRevision) { throw new Error('Source revision conflict'); }
		sources = sources.map(source => source.id === params.sourceId ? { ...source, enabled: params.enabled } : source); sourceRevision++; generation++; changed.fire();
		return { revision: sourceRevision, sources };
	},
	editorExtensions: async () => editorPolicySnapshot(),
	setEditorExtensionPolicy: async params => {
		requests.push(['editorPolicy', params]);
		const entry = installed.find(entry => entry.installationId === params.installationId && entry.package.digest === params.packageDigest);
		if (!entry || params.expectedRevision !== editorPolicyRevision) throw new Error('Policy revision conflict');
		const state = editorPolicies.get(entry.installationId) ?? { enabled: true, granted: false };
		if (params.action === 'enable' || params.action === 'disable') state.enabled = params.action === 'enable';
		if (params.action === 'grant' || params.action === 'revoke') state.granted = params.action === 'grant';
		editorPolicies.set(entry.installationId, state);
		editorPolicyRevision++;
		generation++;
		changed.fire();
		return editorPolicySnapshot();
	},
	search: async params => {
		requests.push(['search', params]);
		if (holdSearch) { holdSearch = false; await new Promise<void>((_, reject) => { rejectSearch = reject; }); }
		if (offline) { throw new Error('Catalog unavailable'); }
		if (params.query === 'GitHub') {
			return { packages: [{ ...summary, id: 'ash.github@ash', hasIcon: true, packageType: 'plugin', displayName: 'GitHub' }], unavailableSources: [] };
		}
		if (discoveryFixture && (params.capabilityKind === 'skill' || params.capabilityKind === 'mcp')) {
			const entry = params.capabilityKind === 'skill' ? summary : mcpSummary;
			return { packages: [entry].filter(value => [value.id, value.displayName, value.description].some(text => text.toLowerCase().includes(params.query.toLowerCase()))), unavailableSources: partialDiscoveryFailure ? ['offline-source'] : [] };
		}
		return { packages: [params.capabilityKind === 'editorExtension' || params.query === 'publisher.sample@ash' ? extensionSummary : summary], unavailableSources: [] };
	},
	get: async params => {
		requests.push(['get', params]);
		if (offline) { throw new Error('Catalog unavailable'); }
		if (new URLSearchParams(location.search).has('productTips') && ['ash.keymap-sublime@ash', 'ash.markdown@ash', 'ash.aurora-theme@ash', 'ash.python@ash'].includes(params.packageId)) {
			return { ...packageDetails, uiTargets: params.packageId === 'ash.aurora-theme@ash' ? [ExtensionUiTarget.IDE, ExtensionUiTarget.Agents] : [ExtensionUiTarget.IDE], packageType: 'editor', package: { ...packageDetails.package, id: params.packageId }, displayName: params.packageId };
		}
		const catalog = sources.filter(source => source.enabled).flatMap(source => [
			...discoveryPackages(source.id, 'skill'), ...discoveryPackages(source.id, 'mcp'),
		]);
		const details = [extensionDetails, packageDetails, mcpDetails, ...catalog].find(entry => entry.package.id === params.packageId);
		if (!details) { throw new Error('Unknown package'); }
		return {
			...details, package: { ...details.package, version: params.version ?? '2.0.0' },
			...(uninstalled && details === extensionDetails ? {
				source: 'official' as const, developer: { name: 'Fixture author', verified: true }, updatedAt: '2026-12-12', archiveSizeBytes: 1572864,
			} : {}),
		};
	},
	listInstalled: async () => (managementReads.installed++, { instanceId: 'fixture', generation, packages: installed.map(installedDto) }),
	download: async () => { throw new Error('Install owns downloading'); },
	install: async params => {
		requests.push(['install', params]);
		const details = params.packageId === extensionSummary.id ? extensionDetails : params.packageId === mcpSummary.id ? mcpDetails : packageDetails;
		const entry = { installationId: 'version-one', package: { ...details.package, version: params.version! }, state: 'installed' as const, capabilities: details.capabilities.map(capability => ({ ...capability, permissions: [...capability.permissions], reference: { id: `cap:${capability.id}` } })) };
		installed.push(entry); generation++; changed.fire(); return entry;
	},
	update: async params => {
		requests.push(['update', params]);
		await pendingUpdate;
		const index = installed.findIndex(entry => entry.installationId === params.installationId);
		installed[index] = { ...installed[index]!, installationId: 'updated-installation', package: { ...reference, version: params.version! } }; generation++; changed.fire(); return installedDto(installed[index]!);
	},
	uninstall: async params => { requests.push(['uninstall', params]); installed = installed.filter(entry => entry.installationId !== params.installationId); generation++; changed.fire(); },
	acquireCapability: async () => { throw new Error('unused'); }, releaseCapability: async () => { }, openResource: async () => { throw new Error('unused'); },
};
services.registerInstance(IExtensionManagementService, disposables.add(new AppServerExtensionManagementService(api, { _serviceBrand: undefined, subscribe: listener => changed.event(() => listener({ method: 'extensions/changed', params: { instanceId: 'fixture', generation } })) })));
services.registerInstance(IConfigurationService, {
	getValue: (key: string) => key === 'chat.customizations.marketplace.enabled' ? discoveryEnabled : key === ChatAIDisabledSettingId ? aiDisabled : key !== 'workbench.view.alwaysShowHeaderActions',
	onDidChangeConfiguration: configurationChanged.event,
} as unknown as IConfigurationService);
services.registerSingleton(ICustomizationMarketplaceService, () => services.createInstance(CustomizationMarketplaceWorkbenchService));
const dialogs = disposables.add(new DialogService());
services.registerInstance(IDialogService, dialogs);
services.registerInstance(IDialogsModel, dialogs.model);
services.registerInstance(IWorkbenchDialogHandler, new BrowserDialogHandler(document.body));
services.registerInstance(ICommandService, { executeCommand: async (id: string, options: ExtensionsOpenOptions) => { requests.push(['command', id, options]); if (id === CLOSE_EDITOR_COMMAND_ID) { return; } if (id === OPEN_EXTENSIONS_COMMAND_ID) { await commands.executeCommand(id, options); } else { await commands.executeCommand(id, options); } } } as unknown as ICommandService);
let instructionSignal: AbortSignal | undefined;
let holdInstructions = false;
let completeInstructions: ((text: string) => void) | undefined;
let revision = 3;
let enabled = true;
let holdSkillEnablement = false;
let completeSkillEnablement: (() => void) | undefined;
const skillId = { source: 'marketplace:example/web', name: 'review' };
const builtInSkills = new URLSearchParams(location.search).has('builtInSkills') ? [{
	id: { source: 'builtin:skill-source:ash-release', name: 'review' }, sourceKind: 'builtIn' as const,
	description: 'Bundled review.', enabled: false, compatible: true, contentDigest: 'bundled',
}] : [];
const skillChanges = disposables.add(new Emitter<void>());
services.registerInstance(IAppServerSkillApi, {
	_serviceBrand: undefined,
	onDidChangeSkills: skillChanges.event,
	readTextResource: async (_reference, _path, signal) => { instructionSignal = signal; if (holdInstructions) { return new Promise<string>(resolve => { completeInstructions = resolve; }); } return '---\r\nname: review\r\ndescription: Review changes\r\nmetadata:\r\n  author: Acme\r\n  version: "2.1.0"\r\n  updated-at: "2026-10-20"\r\n---\r\n# Review\r\nReview changes carefully.'; },
	list: async () => ({ generation: 1, skills: [] }),
	read: async () => (managementReads.skills++, { revision, catalog: { generation: 1, skills: [...builtInSkills, { id: skillId, sourceKind: 'user', description: 'Review changes. Use when reviewing a project before release.', metadata: { author: 'Acme', version: '2.1.0', 'updated-at': '2026-10-20' }, enabled, compatible: true, contentDigest: 'digest' }] }, diagnostics: [{ source: 'workspace', subject: 'bad-skill', message: 'Invalid metadata' }] }),
	registerSource: async () => { throw new Error('Unexpected skill source registration'); }, setEnabled: async (id, value, expectedRevision, sessionId) => { if (holdSkillEnablement) { await new Promise<void>(resolve => { completeSkillEnablement = resolve; }); } requests.push(sessionId ? ['skill', id, value, expectedRevision, sessionId] : ['skill', id, value, expectedRevision]); if (expectedRevision !== revision) { throw new Error('Configuration changed. Refresh before saving.'); } enabled = value; revision++; skillChanges.fire(); },
});
const connectorChanges = disposables.add(new Emitter<number>());
let connectorGeneration = 1;
let connectorEntries: ConnectorView[] = [];
let failConnectorList = false;
services.registerInstance(IConnectorService, {
	_serviceBrand: undefined,
	onDidChange: connectorChanges.event,
	list: async () => {
		managementReads.connectors++;
		if (failConnectorList) { throw new Error('Service catalog unavailable'); }
		return {
			generation: connectorGeneration,
			connectors: structuredClone(connectorEntries),
			packageIssues: new Map(new URLSearchParams(location.search).has('missingService') ? [[summary.id, 'missingService' as const]] : []),
		};
	},
	connectOAuth: async (connector, generation) => {
		if (generation !== connectorGeneration) { throw new Error('Connection changed. Refresh before saving.'); }
		requests.push(['connector/oauth', connector.id, generation]);
		connectorEntries = connectorEntries.map(entry => entry.id === connector.id ? { ...entry, enabled: true, state: { status: 'connected', account: { id: 'oauth-user', displayName: 'OAuth user' } }, canDisconnect: true } : entry);
		connectorChanges.fire(++connectorGeneration);
	},
	connectApiToken: async (connector, generation, input) => {
		if (generation !== connectorGeneration) { throw new Error('Connection changed. Refresh before saving.'); }
		requests.push(['connector/connect', connector.id, input.accountId]);
		connectorEntries = connectorEntries.map(entry => entry.id === connector.id ? { ...entry, enabled: true, state: { status: 'connected', account: { id: input.accountId, displayName: input.accountDisplayName } }, canDisconnect: true } : entry);
		connectorChanges.fire(++connectorGeneration);
	},
	setEnabled: async (connector, generation, enabled) => {
		if (generation !== connectorGeneration) { throw new Error('Connection changed. Refresh before saving.'); }
		requests.push(['connector/enablement/set', connector.id, enabled]);
		connectorEntries = connectorEntries.map(entry => entry.id === connector.id ? { ...entry, enabled } : entry);
		connectorChanges.fire(++connectorGeneration);
	},
	refreshOAuth: async () => { },
	revokeOAuth: async () => { },
	requestChatSession: async () => { throw new Error('Unexpected chat session'); },
});
services.registerInstance(ILanguageServerService, {
	_serviceBrand: undefined,
	onDidChangeConfig: Event.None,
	readEnablement: async () => undefined,
	setEnabled: async () => { throw new Error('Unexpected language server enablement change'); },
	read: async () => ({ revision, configurations: {}, servers: [{ id: 'typescript-language-server', languageIds: ['typescriptreact'] }] }),
	control: async () => { throw new Error('Process control is outside the extension settings fixture'); },
	configure: async (id, config, expectedRevision) => { requests.push(['configure', id, config, expectedRevision]); if (expectedRevision !== revision) { throw new Error('Configuration changed. Refresh before saving.'); } revision++; },
	removeConfiguration: async () => { },
});
services.registerInstance(IContextKeyService, disposables.add(new ContextKeyService()));
services.registerInstance(IStorageService, disposables.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'extensions-fixture', backend: window.localStorage, flushInterval: 0 })));
services.registerInstance(IContextViewService, disposables.add(new ContextViewService(document.body)));
services.registerInstance(IMenuService, new MenuService(services.get(ICommandService), services.get(IContextKeyService)));
const titleMenus = disposables.add(new ContextMenuService(services.get(IMenuService), services.get(IContextKeyService),
	{ lookupKeybinding: () => undefined } as unknown as IKeybindingService, services.get(IContextViewService), disposables.add(new TestNotificationService()), NullTelemetryService));
services.registerInstance(IContextMenuService, titleMenus);
services.registerInstance(IHoverService, disposables.add(new HoverService(services.get(IConfigurationService), services.get(IContextViewService), titleMenus)));
services.registerInstance(IQuickInputService, disposables.add(new TestQuickInputService({ instantiationService: services, container: document.body, contextKeyService: services.get(IContextKeyService) })));
let pluginRevision = 0;
const pluginEvents = disposables.add(new Emitter<ServerNotification>());
let localPackages: PluginPackageDto[] = [];
let commandCompletion: Promise<unknown> | undefined;
const mutatePlugin = async (action: string, params: PluginPackageCommandParams) => {
	requests.push([action, params]);
	if (params.expectedRevision !== pluginRevision) { throw new Error('Plugin revision conflict'); }
	localPackages = action === 'pluginUninstall' ? [] : localPackages.map(plugin => ({
		...plugin,
		enabled: action === 'pluginEnable' ? true : action === 'pluginDisable' ? false : plugin.enabled,
		granted: action === 'pluginGrant' ? true : action === 'pluginRevoke' ? false : plugin.granted,
	}));
	pluginRevision++;
	return { revision: pluginRevision, activationGeneration: pluginRevision, disposition: 'updated' as const };
};
const pluginApi: IPluginManagementApi = {
	list: async () => ({ revision: pluginRevision, activationGeneration: pluginRevision, packages: structuredClone(localPackages) }),
	installLocal: async params => {
		requests.push(['pluginInstall', params]);
		if (params.expectedRevision !== pluginRevision) { throw new Error('Plugin revision conflict'); }
		const plugin: PluginPackageDto = { id: 'acme/sdk', version: '1.0.0', digest: 'sha256:' + 'b'.repeat(64), displayName: 'SDK fixture', permissions: [{ type: 'directory', access: 'read' }], hasEditorExtensions: true, enabled: false, granted: false, effective: false, revoked: false };
		localPackages = [plugin];
		pluginRevision++;
		return { id: plugin.id, version: plugin.version, digest: plugin.digest, command: { revision: pluginRevision, activationGeneration: 0, disposition: 'updated' } };
	},
	installArchive: async () => { throw new Error('Unexpected archive installation'); },
	exportArchive: async () => { throw new Error('Unexpected archive export'); },
	enable: params => mutatePlugin('pluginEnable', params),
	disable: params => mutatePlugin('pluginDisable', params),
	grant: params => mutatePlugin('pluginGrant', params),
	revokeGrant: params => mutatePlugin('pluginRevoke', params),
	uninstall: params => mutatePlugin('pluginUninstall', params),
};
let cancelHeldGitClone: (() => void) | undefined;
services.registerInstance(ILocalGitService, {
	_serviceBrand: undefined,
	listWorktrees: async () => [],
	readRepositoryContexts: async () => [],
	readSessionComparison: async () => { throw new Error('Unexpected session comparison in the local installation fixture'); },
	readWorktreeChanges: async () => { throw new Error('Unexpected worktree changes in the local installation fixture'); },
	readWorktreeEditSnapshot: async () => { throw new Error('Unexpected worktree snapshot in the local installation fixture'); },
	readWorktreeEditStatus: async () => { throw new Error('Unexpected worktree status in the local installation fixture'); },
	clone: async (operationId, url, targetPath, reference) => {
		if (!new URLSearchParams(location.search).has('holdGitClone')) { throw new Error('Unexpected Git clone in the local installation fixture'); }
		requests.push(['gitClone', { operationId, url, targetPath, reference }]);
		await new Promise<void>((_resolve, reject) => { cancelHeldGitClone = () => reject(canceled()); });
	},
	cancel: async operationId => { requests.push(['gitCancel', operationId]); cancelHeldGitClone?.(); },
});
services.registerInstance(ILogService, new NullLoggerService());
services.registerInstance(IServerEventApi, { _serviceBrand: undefined, subscribe: listener => pluginEvents.event(listener) });
services.registerSingleton(IPluginManagementService, () => disposables.add(services.createInstance(AppServerPluginManagementService, pluginApi)));
services.registerInstance(ILanguagePackService, { _serviceBrand: undefined, onDidChange: Event.None, whenReady: Promise.resolve(), catalogs: [], getCatalog: async () => undefined, getInstalledLanguages: async () => [], refresh: async () => { }, getBuiltInExtensionTranslationsUri: async () => undefined });
services.registerInstance(ILocalizationService, { _serviceBrand: undefined, whenReady: Promise.resolve(), translate: (bundle, key, text, parameters) => localize({ bundle, key }, text, ...Object.keys(parameters ?? {}).sort().map(key => parameters![key]!)) });
services.registerInstance(IAppServerRemoteAgentService, { onDidChangeConnection: Event.None, onDidChangeConnectionState: Event.None } as IAppServerRemoteAgentService);
services.registerInstance(IAccessibleViewService, { _serviceBrand: undefined, show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } });
services.registerInstance(ICodeEditorService, { getActiveCodeEditor: () => ({ getModel: () => ({ getLanguageId: () => 'typescriptreact' }) }) } as unknown as ICodeEditorService);
const themeName = new URLSearchParams(location.search).get('theme');
const themeService = disposables.add(new TestThemeService(themeName === 'light' ? lightColorTheme : themeName === 'hc' ? highContrastDarkColorTheme : darkColorTheme));
services.registerInstance(IThemeService, themeService);
disposables.add(bindTestColorTheme(themeService, document.body));
services.registerInstance(IGlobalExtensionEnablementService, disposables.add(services.createInstance(GlobalExtensionEnablementService)));
class GuideInput extends EditorInput {
	readonly typeId = 'test.guide';
	readonly resource = URI.from({ scheme: 'test-guide', path: '/guide' });
	readonly onDidChangeLabel = undefined;
	public getName(): string { return 'Sample guide'; }
}

extensionDetailRegistry.register(GuideInput, input => ({
	onDidChange: Event.None,
	preview: () => ({ title: input.getName() }),
	resolve: async context => context.update({ overview: 'Guide instructions', status: '' }),
}));

let pane: ExtensionEditor | undefined;
let editorAbort = new AbortController();
disposables.add(toDisposable(() => { editorAbort.abort(); pane?.dispose(); }));
services.registerInstance(IEditorService, {
	_serviceBrand: undefined,
	onDidActiveEditorChange: Event.None,
	onDidVisibleEditorsChange: Event.None,
	visibleEditors: [],
	activeEditor: undefined,
	activeEditorPane: undefined,
	visibleEditorPanes: [],
	save: async () => ({ success: true, editors: [] }),
	saveAll: async () => ({ success: true, editors: [] }),
	focusActiveEditor: () => pane?.focus(),
	openEditor: async (input, options) => {
		if (!extensionDetailRegistry.supports(input)) { requests.push(['document', input], ['documentOptions', options]); return; }
		disposables.add(input); editorAbort.abort(); editorAbort = new AbortController();
		const descriptor = EditorPanes.getEditorPane(input);
		if (!descriptor || descriptor.id !== 'ash.extensions.editor') { throw new Error('Details must resolve to the registered Extensions editor'); }
		requests.push(['editorPane', descriptor.id]);
		if (!pane) {
			const editor = await descriptor.create({ input, instantiationService: services });
			if (!(editor instanceof ExtensionEditor)) { throw new Error('Incorrect Extensions editor implementation'); }
			pane = editor; pane.create(document.getElementById('details')!);
		}
		await pane.setInput(input, editorAbort.signal);
	},
} as IEditorService);
const workspace = disposables.add(new TestWorkspaceService({ id: 'fixture', uri: URI.file('/project') }));
services.registerInstance(IWorkspaceContextService, workspace);
const recommendationsResource = URI.file('/project/.ash/extensions.json');
const files = disposables.add(new FileService());
const recommendationChanges = disposables.add(new Emitter<IFileChangeEvent>());
const recommendationFiles = new class extends MemoryFileService { public override readonly onDidChangeFiles = recommendationChanges.event; }([[recommendationsResource, '{ "recommendations": ["example/web", "publisher.sample@ash", "excluded/tool"], "unwantedRecommendations": ["excluded/tool"] }']]);
disposables.add(files.registerProvider('file', recommendationFiles));
services.registerInstance(IFileService, files);
services.registerInstance(IUriIdentityService, disposables.add(new UriIdentityService(files)));
services.registerInstance(IWorkspaceExtensionsConfigService, disposables.add(services.createInstance(WorkspaceExtensionsConfigService)));
services.registerInstance(IExtensionIgnoredRecommendationsService, disposables.add(services.createInstance(ExtensionIgnoredRecommendationsService)));
const recommendationLanguages = disposables.add(new LanguageService());
services.registerInstance(ILanguageService, recommendationLanguages);
services.registerInstance(ILanguageFeaturesService, disposables.add(new LanguageFeaturesService()));
services.registerInstance(IModelService, disposables.add(new ModelService(services.get(IConfigurationService), { _serviceBrand: undefined, getEOL: () => '\n' }, recommendationLanguages)));
services.registerInstance(IExtensionService, { onDidChange: Event.None, currentCatalog: { extensions: [], generation: 1, diagnostics: [] } } as unknown as IExtensionService);
services.registerInstance(IFileTextModelService, disposables.add(services.createInstance(BrowserTextModelService, disposables.add(new MemoryResourceStore([])), { languageService: recommendationLanguages })));
services.registerInstance(IExtensionRecommendationsService, disposables.add(services.createInstance(ExtensionRecommendationsService, new URLSearchParams(location.search).has('agentsRecommendations') ? ExtensionUiTarget.Agents : ExtensionUiTarget.IDE)));
let mcpServers: readonly McpServerStatus[] = [{ id: 'marketplace:example/web:mcp:fixture-server', displayName: 'fixture-server', httpOrigin: 'https://example.com', state: { status: 'connected' }, catalogGeneration: 1, connectionGeneration: 1, toolCount: 1 }];
let mcpStatusFailure = false;
let mcpToolsFailure = false;
let holdMcpStatus = false;
let completeMcpStatus: (() => void) | undefined;
setARIAContainer(document.body);
const mcpCapabilities = { mcp: true, mcpOAuth: false };
let finishMcpLogin: ((value: { state: string; code: string; issuer?: string; }) => void) | undefined;
let rejectMcpLogin: ((error: Error) => void) | undefined;
let mcpRevision = 1;
let mcpConfigured: Record<string, McpServerConfiguration> = {};
let failMcpConnect = false;
let deferMcpConnect = false;
const mcpChanged = disposables.add(new Emitter<{ method: string; }>());
const mcpConnection = {
	capabilities: mcpCapabilities,
	onNotification: mcpChanged.event, onStateChange: Event.None,
	request: async (definition: { method: string; }, params: unknown) => {
		requests.push([definition.method, params]);
		if (definition.method === 'config/read') { return { revision: mcpRevision, mcpServers: structuredClone(mcpConfigured) }; }
		if (definition.method === 'mcp/oauth/start') { return { flowId: 'synthetic-flow', authorizationUrl: 'https://issuer.test/authorize' }; }
		if (definition.method === 'mcp/oauth/cancel') { return null; }
		if (definition.method === 'mcp/oauth/complete' || definition.method === 'mcp/oauth/logout') {
			mcpServers = mcpServers.map(server => ({ ...server, state: { status: definition.method === 'mcp/oauth/complete' ? 'connected' : 'disconnected' } }));
			return { serverId: 'user:mcp:oauth' };
		}
		if (definition.method !== 'mcp/server/status') {
			const input = params as { expectedRevision: number; serverId: string; server: McpServerConfiguration; enablement: 'enabled' | 'disabled'; };
			if (['mcp/server/upsert', 'mcp/server/remove', 'mcp/server/enablement/set'].includes(definition.method)) {
				if (input.expectedRevision !== mcpRevision) { throw new AppServerRemoteError(-32031, 'Conflict', { kind: 'ConfigRevisionConflict' }); }
				if (definition.method === 'mcp/server/upsert') {
					mcpConfigured[input.server.id] = structuredClone(input.server);
				} else if (definition.method === 'mcp/server/remove') {
					delete mcpConfigured[input.serverId];
					mcpServers = mcpServers.filter(server => server.id !== input.serverId);
				} else {
					mcpConfigured[input.serverId] = { ...mcpConfigured[input.serverId], enablement: input.enablement };
				}
				const server = mcpConfigured[input.server?.id ?? input.serverId];
				if (server) {
					mcpServers = [...mcpServers.filter(entry => entry.id !== server.id), {
						id: server.id, displayName: server.displayName,
						httpOrigin: server.transport.type === 'streamableHttp' ? new URL(server.transport.url).origin : null,
						state: { status: server.enablement === 'disabled' ? 'disabled' : 'disconnected' },
						catalogGeneration: 1, connectionGeneration: null, toolCount: 0,
					}];
				}
				mcpRevision++;
				mcpChanged.fire({ method: 'config/changed' });
				return { revision: mcpRevision };
			}
			if (!['mcp/server/connect', 'mcp/server/disconnect'].includes(definition.method)) { throw new Error('Unexpected MCP request'); }
			mcpServers = mcpServers.map(server => server.id !== input.serverId ? server : {
				...server,
				state: failMcpConnect
					? { status: 'unavailable', reason: 'Connection refused' }
					: { status: definition.method === 'mcp/server/connect' && !deferMcpConnect ? 'connected' : 'disconnected' },
			});
			if (failMcpConnect) { throw new AppServerRemoteError(-32090, 'Runtime unavailable', { kind: 'McpRuntimeUnavailable' }); }
			return { serverId: input.serverId, intent: definition.method === 'mcp/server/connect' ? 'connect' : 'disconnect' };
		}
		if (mcpStatusFailure) { throw new Error('Status connection lost'); }
		const result = { catalogGeneration: 1, servers: structuredClone(mcpServers) };
		if (holdMcpStatus) {
			holdMcpStatus = false;
			await new Promise<void>(resolve => { completeMcpStatus = resolve; });
		}
		return result;
	},
} as unknown as AppServerProtocolClient;
services.registerInstance(IMcpServerStatusService, createAppServerMcpServerStatusApi(mcpConnection));
services.registerInstance(IMcpServerManagementService, disposables.add(new AppServerMcpServerManagementService(mcpConnection, {
	externalOpener: { openExternal: async target => { requests.push(['oauth/openBrowser', target]); return true; } },
	clipboardService: {} as never,
	callbackHost: {
		listen: async () => ({ id: 'synthetic-callback', redirectUri: 'http://127.0.0.1:3333/callback' }),
		wait: () => new Promise((resolve, reject) => { finishMcpLogin = resolve; rejectMcpLogin = reject; }),
		close: async () => { rejectMcpLogin?.(new Error('Sign-in cancelled')); finishMcpLogin = undefined; rejectMcpLogin = undefined; },
	},
})));
services.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService({
	isAvailable: true,
	read: async () => {
		if (mcpToolsFailure) { throw new Error('Tool catalog unavailable'); }
		return { sourceGroups: [{ id: 'mcp:fixture-server', source: 'mcp' as const, sourceId: 'marketplace:example/web:mcp:fixture-server', tools: ['fixture_search'] }], tools: [{ name: 'fixture_search', description: 'Search fixture records', source: 'mcp' as const, sourceDetails: ['marketplace:example/web:mcp:fixture-server'], exposure: 'direct' as const, authority: 'providerDefined' as const }], toolSets: [{ id: 'fixture-set', source: 'mcp' as const, sourceId: 'marketplace:example/web:mcp:fixture-server', tools: ['fixture_search'] }] };
	},
}));
const host = document.getElementById('extensions')!;
const paneLayout = new URLSearchParams(location.search).has('paneLayout');
const previewHeight = new URLSearchParams(location.search).has('preview') ? 780 : 650;
if (new URLSearchParams(location.search).has('preview')) { document.getElementById('lsp')!.hidden = true; document.getElementById('details')!.style.width = '850px'; document.getElementById('details')!.style.height = `${previewHeight}px`; }
host.style.width = paneLayout ? '280px' : '360px'; host.style.height = paneLayout ? '260px' : `${previewHeight}px`;
// The product model drives the classification scenarios; component scenarios mount every list independently.
const contributions = disposables.add(WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['workbench.contrib.dialogHandler', 'workbench.contrib.extensions', 'workbench.contrib.extensionRecommendations']));
contributions.advance(WorkbenchPhase.BlockStartup);
const classification = new URLSearchParams(location.search).has('classification');
const descriptor = ViewsRegistry.getViewContainer('ash.extensions')!;
const componentViews = ViewsRegistry.getViews(descriptor.id).map(view => ({ ...view, collapsed: view.id === 'ash.extensions.view' ? false : true }));
const model: IViewContainerModel = classification
	? disposables.add(services.createInstance(ViewContainerModel, descriptor, ViewsRegistry.getViews(descriptor.id)))
	: {
		viewContainer: descriptor, allViewDescriptors: componentViews, activeViewDescriptors: componentViews, visibleViewDescriptors: componentViews,
		onDidChangeAllViewDescriptors: Event.None, onDidChangeActiveViewDescriptors: Event.None, onDidChangeVisibleViewDescriptors: Event.None,
		isVisible: () => true, setVisible: () => { }, setFilter: () => { },
	};
const extensionsContainer = disposables.add(services.createInstance(ExtensionsViewPaneContainer, host, {
	viewContainer: descriptor, model, localizationService: services.get(ILocalizationService),
}));
host.classList.add('ash-workbench-part');
host.dataset.activeComposite = descriptor.id;
host.style.display = 'flex'; host.style.flexDirection = 'column';
const title = document.createElement('div');
title.className = 'ash-pane-composite-title';
const titleLabel = document.createElement('div'); titleLabel.className = 'ash-pane-composite-title-content'; titleLabel.textContent = descriptor.title;
const titleActions = document.createElement('div'); titleActions.className = 'ash-pane-composite-title-actions';
title.append(titleLabel, titleActions); host.prepend(title);

const titleToolbar = disposables.add(new WorkbenchToolBar(titleActions, titleMenus, { ariaLabel: descriptor.title }));
const updateTitleActions = () => titleToolbar.setActions(extensionsContainer.getActions(), extensionsContainer.getSecondaryActions());
disposables.add(extensionsContainer.onTitleAreaUpdate(updateTitleActions));
updateTitleActions();
titleToolbar.element.classList.add('ash-pane-composite-title-menu-actions');
extensionsContainer.setVisible(true);
extensionsContainer.layout({ height: paneLayout ? 260 : previewHeight, width: paneLayout ? 280 : 360 });
if (!classification) { void extensionsContainer.open({ mode: 'browse' }); }
services.registerInstance(IViewsService, {
	openViewContainer: async () => extensionsContainer,
	getActiveViewPaneContainerWithId: () => extensionsContainer,
	openView: async (id: string) => extensionsContainer.openView(id, true),
} as unknown as IViewsService);
disposables.add(registerSkillActions());
const commands = disposables.add(new CommandService(services));
const lspContainer = document.getElementById('lsp')!;
const lspModel = disposables.add(services.createInstance(LanguageServerSettingsModel));
const lsp = disposables.add(services.createInstance(ManagementFormRenderer, { container: lspContainer, loadOnMount: true }, lspModel, AccessibleViewProviderId.LanguageServers, AccessibilityVerbositySettingId.LanguageServers));
lspContainer.append(lsp.renderSection());
lsp.setVisible(true);

let settingsConfiguration: WorkbenchConfigurationService | undefined;
function prepareSettings(): void {
	for (const element of document.querySelectorAll('body > main')) (element as HTMLElement).style.display = 'none';
	const host = document.createElement('div');
	host.id = 'extension-settings';
	host.className = 'ash-settings-editor';
	host.style.width = '1000px';
	const layoutElement = document.createElement('div');
	layoutElement.className = 'ash-settings-layout';
	const navigation = document.createElement('nav');
	navigation.className = 'ash-settings-sidebar';
	const content = document.createElement('main');
	content.className = 'ash-settings-page';
	layoutElement.append(navigation, content);
	host.append(layoutElement);
	document.body.append(host);
	disposables.add(toDisposable(() => host.remove()));
	const registry = new ConfigurationRegistry();
	registry.updateConfigurations({
		add: [...parseExtensionManifest(JSON.stringify({
			name: 'sample', publisher: 'test', version: '1.0.0', displayName: 'Sample extension',
			contributes: {
				configuration: {
					properties: {
						'sample.enabled': { type: 'boolean', default: false },
						'sample.count': { type: 'integer', default: 2, minimum: 1, maximum: 10 },
						'sample.text': { type: 'string', default: 'original' },
						'sample.mode': { type: 'string', enum: ['first', 'second'], default: 'first' },
						'sample.rules': { type: 'array', default: [], items: { type: 'object', properties: { name: { type: 'string' } } } },
					}
				}
			},
		}), { id: 'test.sample', name: 'sample', publisher: 'test', version: '1.0.0' }).contributes.configuration], remove: []
	});
	settingsConfiguration = disposables.add(new WorkbenchConfigurationService({ registry }));
	const settingServices = disposables.add(new InstantiationService());
	settingServices.registerInstance(IConfigurationService, settingsConfiguration);
	settingServices.registerInstance(IContextViewService, services.get(IContextViewService));
	settingServices.registerInstance(IClipboardService, services.get(IClipboardService));
	settingServices.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu: () => { }, hideContextMenu: () => { } });
	settingServices.registerInstance(IHoverService, disposables.add(new HoverService(settingsConfiguration, settingServices.get(IContextViewService), settingServices.get(IContextMenuService))));
	const layout = createSettingsLayout(new DefaultSettings(registry).all).filter(entry => entry.id.startsWith('extension.'));
	const model = disposables.add(new SettingsTreeModel<ISetting>());
	model.setChildren(settingsRootNodes(layout));
	model.setNavigationTarget('extension.test.sample');
	const renderer = disposables.add(settingServices.createInstance(SettingsRenderer, content, {
		onStatus: (message: string) => { requests.push(['settingsStatus', message]); },
		onOpenSettings: async (key: string) => { requests.push(['settingsJson', key]); },
	}));
	disposables.add(renderer.createTree(content, {
		model, rootClassName: 'ash-settings-content-tree', groupClassName: 'ash-configuration-settings-group',
		groupDescriptionClassName: 'ash-configuration-settings-group-description', itemsClassName: 'ash-configuration-settings-list',
	}));
	const toc = disposables.add(new TOCTree(navigation, new TOCTreeModel(model, () => [{
		id: 'extensions', label: localize({ bundle: 'ash.settings', key: 'groups.extensions.label' }, 'Extensions'), description: '', categories: layout.map(entry => entry.descriptor),
	}]), {
		ariaLabel: 'Settings categories', categoryLabel: category => category.label, categoryDescription: category => category.description,
		groupLabel: group => group.label, groupDescription: group => group.description,
	}));
	disposables.add(toc.onDidOpen(entry => model.setNavigationTarget(entry.category.id)));
	toc.domFocus();
}

window.ashExtensionsIntegration = {
	setDisplayLanguage(locale) {
		setNlsMessages(locale, locale === 'zh-CN' ? chineseCatalog.bundles : {});
	},
	holdIcons: () => {
		const gate = promiseWithResolvers<IconResult>();
		pendingIcons = gate.promise;
		return (result: IconResult) => { pendingIcons = undefined; gate.resolve(result); };
	},
	holdSkillEnablement: () => { holdSkillEnablement = true; },
	skillEnablementStarted: () => !!completeSkillEnablement,
	completeSkillEnablement: () => { completeSkillEnablement?.(); holdSkillEnablement = false; },
	enableMcpOAuth: () => { mcpCapabilities.mcpOAuth = true; },
	completeMcpLogin: () => { finishMcpLogin?.({ state: 'synthetic-state', code: 'synthetic-code', issuer: 'https://issuer.test' }); },
	mcpLoginWaiting: () => !!finishMcpLogin,
	setMcpServers: servers => { mcpServers = servers; },
	changeMcpRevision: () => { mcpRevision++; },
	setMcpConnectFailure: () => { failMcpConnect = true; },
	deferMcpConnection: () => { deferMcpConnect = true; },
	configureMcp: server => {
		mcpConfigured[server.id] = server;
		mcpServers = [...mcpServers, { id: server.id, displayName: server.displayName, httpOrigin: null, state: { status: 'disconnected' }, catalogGeneration: 1, connectionGeneration: null, toolCount: 0 }];
	},
	failMcpStatus: () => { mcpStatusFailure = true; },
	failMcpTools: () => { mcpToolsFailure = true; },
	setMcpSupported: supported => { mcpCapabilities.mcp = supported; },
	refreshMcp: () => (extensionsContainer.getView('ash.extensions.mcp') as McpServersViewPane).refresh(),
	holdMcpStatus: () => { holdMcpStatus = true; completeMcpStatus = undefined; },
	mcpStatusStarted: () => !!completeMcpStatus,
	completeMcpStatus: () => { completeMcpStatus?.(); completeMcpStatus = undefined; },
	prepareSettings,
	readSetting: (key: string) => settingsConfiguration!.getValue(key),
	requests,
	installationSnapshot: () => structuredClone(installed),
	managementReads: () => ({ ...managementReads }),
	notifyConnectorsChanged: () => { connectorChanges.fire(++connectorGeneration); },
	setConnectors: (entries: readonly ConnectorView[]) => { connectorEntries = structuredClone([...entries]); connectorChanges.fire(++connectorGeneration); },
	failConnectorList: (fail: boolean) => { failConnectorList = fail; },
	addConnector: (binding?: { declarationId: string; serverId: string | null; }) => {
		connectorEntries.push({ id: 'github', displayName: 'GitHub account', description: 'Review repository changes', mcpDeclarationId: binding?.declarationId ?? 'marketplace:example/github:mcp:tools', mcpServerId: binding ? binding.serverId : 'github:connector:account:mcp:tools', connectionGeneration: 1, enabled: true, state: { status: 'connected', account: { id: 'octocat', displayName: 'Octocat' } }, oauthMethods: [], canConnectApiToken: true, canConnectOAuth: false, canDisconnect: true, canRefreshOAuth: false, canRevokeOAuth: false });
		connectorChanges.fire(++connectorGeneration);
	},
	setRecommendations: async (content: string) => { await files.writeFile({ resource: recommendationsResource, content }); recommendationChanges.fire({ resources: [recommendationsResource] }); },
	recommendResource: (resource: string) => services.get(IExtensionRecommendationsService).recommendForResource(URI.parse(resource)),
	leaveWorkspace: () => workspace.updateWorkspace({ id: 'empty', folders: [] }),
	startCommand: id => { commandCompletion = commands.executeCommand(id).catch((error: unknown) => requests.push(['commandError', String(error)])); },
	waitCommand: async () => { await commandCompletion; },
	changePluginRevision: () => { pluginRevision++; },
	removeEditorEntrypoint: () => { editorEntrypoint = null; },
	localPackages: () => structuredClone(localPackages),
	replaceLocalPluginDigest: () => {
		localPackages = localPackages.map(plugin => ({ ...plugin, digest: 'sha256:' + 'd'.repeat(64) }));
		pluginRevision++;
	},
	open: options => extensionsContainer.open(options),
	openGuide: async () => { await services.get(IEditorService).openEditor(new GuideInput()); },
	openEditorExtension: async () => { await services.get(IEditorService).openEditor(new ExtensionsInput(extensionSummary)); },
	holdUpdate: () => { pendingUpdate = new Promise<void>(resolve => { completeUpdate = resolve; }); },
	completeUpdate: () => completeUpdate?.(),
	holdReadme: () => { holdReadme = true; },
	readmeStarted: () => !!heldReadme,
	completeReadme: () => { heldReadme?.('# Retired README'); },
	holdInstructions: () => { holdInstructions = true; },
	instructionsStarted: () => !!instructionSignal,
	instructionsAborted: () => !!instructionSignal?.aborted,
	completeInstructions: () => { completeInstructions?.('# Retired instructions'); },
	setSession: (id: string) => { activeSessionId = id; },
	addMcpPackage: () => { installed.push({ installationId: 'fixture-mcp-installation', package: reference, state: 'installed', capabilities: [{ kind: 'mcp', id: 'fixture-server', reference: { id: 'fixture-mcp-capability' }, contractVersion: '1', permissions: ['network'], authenticationProvider: null }] }); generation++; changed.fire(); },
	addSkillOnlyPlugin: () => {
		localPackages.push({ id: 'acme/skills', version: '1.0.0', digest: 'sha256:' + 'c'.repeat(64), displayName: 'Skill-only plugin', developer: { name: 'Ash', verified: false }, permissions: [], hasEditorExtensions: false, enabled: false, granted: false, effective: false, revoked: false });
		pluginRevision++;
		pluginEvents.fire({ method: 'plugin/changed', params: { revision: pluginRevision, activationGeneration: pluginRevision } });
	},
	setOffline: () => { offline = true; },
	changeRevision: () => { revision++; },
	startHeldSearch: () => { holdSearch = true; heldOpen = extensionsContainer.open({ query: 'old query' }); },
	holdDiscoverySearch: () => { holdSearch = true; },
	discoverySearchStarted: () => !!rejectSearch,
	setAIDisabled: value => {
		aiDisabled = value;
		configurationChanged.fire({ source: 1, affectedKeys: new Set([ChatAIDisabledSettingId]), change: { keys: [ChatAIDisabledSettingId], overrides: [] }, affectsConfiguration: key => key === ChatAIDisabledSettingId });
	},
	setDiscoveryEnabled: value => {
		discoveryEnabled = value;
		configurationChanged.fire({ source: 1, affectedKeys: new Set(['chat.customizations.marketplace.enabled']), change: { keys: ['chat.customizations.marketplace.enabled'], overrides: [] }, affectsConfiguration: key => key === 'chat.customizations.marketplace.enabled' });
	},
	startHeldCommand: async () => { holdSearch = true; await commands.executeCommand(OPEN_EXTENSIONS_COMMAND_ID, 'held query'); },
	executeCommand: id => commands.executeCommand(id),
	failHeldSearch: async () => { rejectSearch!(new Error('Old request failed')); await heldOpen; },
	addOtherPackage: () => { installed.unshift({ ...installed[0]!, installationId: 'other-package', package: { ...reference, id: 'other@example' } }); },
	addSecondVersion: () => { installed.push({ ...installed[0]!, installationId: 'version-two', package: { ...reference, version: '2.0.0' } }); },
	dispose: () => disposables.dispose(),
};
declare global {
	interface Window {

		ashExtensionsIntegration: { setDisplayLanguage(locale: 'en' | 'zh-CN'): void; holdIcons(): (result: IconResult) => void; holdSkillEnablement(): void; skillEnablementStarted(): boolean; completeSkillEnablement(): void; managementReads(): { installed: number; skills: number; connectors: number; }; installationSnapshot(): ExtensionsInstalledPackage[]; notifyConnectorsChanged(): void; setConnectors(entries: readonly ConnectorView[]): void; failConnectorList(fail: boolean): void; addConnector(binding?: { declarationId: string; serverId: string | null; }): void; enableMcpOAuth(): void; completeMcpLogin(): void; mcpLoginWaiting(): boolean; holdDiscoverySearch(): void; discoverySearchStarted(): boolean; setAIDisabled(value: boolean): void; setDiscoveryEnabled(value: boolean): void; changeMcpRevision(): void; setMcpConnectFailure(): void; deferMcpConnection(): void; configureMcp(server: McpServerConfiguration): void; setMcpServers(servers: readonly McpServerStatus[]): void; failMcpStatus(): void; failMcpTools(): void; setMcpSupported(supported: boolean): void; refreshMcp(): Promise<void>; holdMcpStatus(): void; mcpStatusStarted(): boolean; completeMcpStatus(): void; prepareSettings(): void; readSetting(key: string): unknown; openGuide(): Promise<void>; openEditorExtension(): Promise<void>; holdUpdate(): void; completeUpdate(): void; holdReadme(): void; readmeStarted(): boolean; completeReadme(): void; recommendResource(resource: string): void; setRecommendations(content: string): Promise<void>; leaveWorkspace(): void; holdInstructions(): void; instructionsStarted(): boolean; instructionsAborted(): boolean; completeInstructions(): void; setSession(id: string): void; addMcpPackage(): void; addSkillOnlyPlugin(): void; requests: unknown[]; startCommand(id: string): void; waitCommand(): Promise<void>; changePluginRevision(): void; removeEditorEntrypoint(): void; localPackages(): PluginPackageDto[]; replaceLocalPluginDigest(): void; open(options: ExtensionsOpenOptions): Promise<void>; setOffline(): void; changeRevision(): void; startHeldSearch(): void; startHeldCommand(): Promise<void>; executeCommand(id: string): Promise<void>; failHeldSearch(): Promise<void>; addOtherPackage(): void; addSecondVersion(): void; dispose(): void; };
	}
}

let sandboxDefaults: ExecutionSettings = { approvalMode: 'auto', commandFileAccess: 'readOnly', commandNetworkAccess: 'denied' };
let sandboxRevision = 1;
const sandboxChanged = disposables.add(new Emitter<void>());
window.ashSandboxIntegration = {
	open() {
		for (const element of document.querySelectorAll('body > main')) (element as HTMLElement).hidden = true;
		const host = document.createElement('section'); host.id = 'sandbox-settings'; document.body.append(host);
		const child = disposables.add(services.createChild());
		child.registerInstance(IAgentExecutionSettingsService, {
			_serviceBrand: undefined,
			onDidChange: sandboxChanged.event,
			read: async () => ({ revision: sandboxRevision, settings: { ...sandboxDefaults } }),
			configure: async (settings, revision) => {
				if (revision !== sandboxRevision) throw new Error('revision conflict');
				sandboxDefaults = { ...settings }; sandboxRevision++; sandboxChanged.fire();
			},
		});
		child.registerInstance(IAppServerRemoteAgentService, { connectionState: 'connected', onDidChangeConnection: Event.None, onDidChangeConnectionState: Event.None } as IAppServerRemoteAgentService);
		const model = disposables.add(child.createInstance(SandboxDefaultsModel));
		const renderer = disposables.add(child.createInstance(ManagementFormRenderer, host, model, AccessibleViewProviderId.SandboxSettings, AccessibilityVerbositySettingId.SandboxSettings));
		for (const group of renderer.getNodes()) for (const node of group.children ?? []) {
			if (node.element.kind === 'item' && 'rendererId' in node.element.value) host.append(renderer.renderItem(node.element.value));
		}
		renderer.setVisible(true);
		const diagnosticModel = disposables.add(new SandboxDiagnosticsModel({ _serviceBrand: undefined, isAvailable: true, onDidChange: Event.None, read: async () => ({ localProcessSandboxConfigured: true, sandboxBackends: ['windows'], directoryGrantsReadable: false, sandboxDiagnostics: [], sandboxPolicy: { profile: ':readOnly', fileSystem: 'readOnly', network: 'denied', hostRead: 'grantedRoots', managedConstraints: true, pathRuleCount: 1 } }) }, child.get(IAppServerRemoteAgentService), { onDidChangeTrust: Event.None } as IWorkspaceTrustApi, child.get(ILocalizationService), child.get(IAgentExecutionSettingsService)));
		const diagnostics = disposables.add(child.createInstance(ManagementFormRenderer, { container: host, loadOnMount: true }, diagnosticModel, AccessibleViewProviderId.SandboxSettings, AccessibilityVerbositySettingId.SandboxSettings));
		host.append(diagnostics.renderSection());
		diagnostics.setVisible(true);
	},
	snapshot: () => ({ revision: sandboxRevision, settings: { ...sandboxDefaults } }),
	location: () => SettingsNavigation.filter(group => 'categories' in group && group.categories.some(category => category.id === 'sandbox')).map(group => group.id),
};

declare global {
	interface Window {
		ashSandboxIntegration: { open(): void; snapshot(): { revision: number; settings: ExecutionSettings; }; location(): readonly string[]; };
	}
}
