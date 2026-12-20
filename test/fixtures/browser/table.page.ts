import { ISearchService } from '../../../src/ash/workbench/services/search/common/search.js';
import { IWorkspaceContextService } from '../../../src/ash/platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../src/ash/workbench/services/configuration/test/common/testServices.js';
import { IEditorGroupsService } from '../../../src/ash/workbench/services/editor/common/editorGroupsService.js';
import { IChatService } from '../../../src/ash/workbench/services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../src/ash/workbench/services/chat/common/chatSessionNavigationService.js';
import { IAgentHostInputCompletionService } from '../../../src/ash/platform/agentHost/common/agentService.js';
import { createDisconnectedAgentHostInputCompletionService } from '../../../src/ash/platform/agentHost/browser/appServerAgentService.js';
import { BrowserImageEditorService } from '../../../src/ash/workbench/services/imageEditor/browser/browserImageEditorService.js';
import { IImageEditorService } from '../../../src/ash/workbench/services/imageEditor/common/imageEditorService.js';
import { IHostService } from '../../../src/ash/workbench/services/host/browser/host.js';
import { ImageResizeService } from '../../../src/ash/platform/imageResize/browser/imageResizeService.js';
import { IImageResizeService } from '../../../src/ash/platform/imageResize/common/imageResizeService.js';
import { IFileService } from '../../../src/ash/platform/files/common/files.js';
import { FileService } from '../../../src/ash/platform/files/common/fileService.js';
import { TestHostService } from '../../../src/ash/workbench/services/host/test/browser/testHostService.js';
import { INotificationService } from '../../../src/ash/platform/notification/common/notification.js';
import { CodebaseSettingsModel } from '../../../src/ash/workbench/contrib/codebase/browser/codebaseSettingsModel.js';
import { ICodebaseService } from '../../../src/ash/platform/codebase/common/codebaseService.js';
import { createContributedSettingsSection, ManagementFormRenderer, type SettingsPageRenderer, SettingsRenderer, SettingsTree } from '../../../src/ash/workbench/contrib/preferences/browser/settingsTree.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../src/ash/platform/accessibility/browser/accessibleView.js';
import { IContentSearchConfigurationService } from '../../../src/ash/platform/search/common/search.js';
import { IAppServerRemoteAgentService } from '../../../src/ash/workbench/services/remote/common/appServerRemoteAgentService.js';
import { DEFAULT_LOCAL_TRANSCRIPTION_MODEL } from '../../../src/ash/platform/localTranscription/common/localTranscription.js';
import { IChatSpeechToTextService, ChatSpeechToTextService } from '../../../src/ash/workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import '../../../src/ash/workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { IExtensionService } from '../../../src/ash/workbench/services/extensions/common/extensionService.js';
import { TestExtensionService } from '../../../src/ash/workbench/test/common/testExtensionServices.js';
import { ExtensionResourceLoaderService } from '../../../src/ash/platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import { MainThreadSpeech } from '../../../src/ash/workbench/api/browser/mainThreadSpeech.js';
import type { IExtensionHostApi, ExtensionHostFleetSnapshot, JsonValue } from '../../../src/ash/platform/extensions/common/extensionHostApi.js';
import { IMessageHistoryService } from '../../../src/ash/platform/messageHistory/common/messageHistory.js';
import { IQuickInputService } from '../../../src/ash/platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../src/ash/platform/quickinput/test/browser/testQuickInputService.js';
import '../../../src/ash/workbench/contrib/chat/browser/chat.shared.contribution.js';
import { IChatWidgetService, type IChatWidget } from '../../../src/ash/workbench/contrib/chat/browser/chat.js';
import '../../../src/ash/workbench/contrib/codeEditor/browser/dictation/editorDictation.js';
import { IPreferencesService } from '../../../src/ash/workbench/services/preferences/common/preferences.js';
import { IEditorService } from '../../../src/ash/workbench/services/editor/common/editorService.js';
import { IKeybindingService } from '../../../src/ash/platform/keybinding/common/keybinding.js';
import { ICommandService } from '../../../src/ash/platform/commands/common/commands.js';
import { IContextKeyService } from '../../../src/ash/platform/contextkey/browser/contextKeyService.js';
import { CodeEditorWidget } from '../../../src/ash/editor/browser/widget/codeEditor/codeEditorWidget.js';
import { TextModel } from '../../../src/ash/editor/common/model/textModel.js';
import { IContextViewService } from '../../../src/ash/platform/contextview/browser/contextView.js';
import { IAccessibleViewService } from '../../../src/ash/platform/accessibility/browser/accessibleView.js';
import { registerTestVoiceInputServices, createTestDictationBackend, installTestDictationAudio } from '../../../src/ash/workbench/test/common/testDictationServices.js';
import { IVoiceCodeTranscriptionBackendService } from '../../../src/ash/platform/dictation/common/dictation.js';
import { ISpeechService, SPEECH_LANGUAGE_CONFIG } from '../../../src/ash/workbench/contrib/speech/common/speechService.js';
import '../../../src/ash/base/browser/ui/button/button.css';
import '../../../src/ash/base/browser/ui/inputbox/inputbox.css';
import '../../../src/ash/base/browser/ui/splitview/splitview.css';
import '../../../src/ash/base/browser/ui/sash/sash.css';
import { Emitter, Event } from '../../../src/ash/base/common/event.js';
import { DisposableStore, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import type { ISetting } from '../../../src/ash/workbench/services/preferences/common/preferences.js';
import { IConfigurationService } from '../../../src/ash/platform/configuration/common/configuration.js';
import { DictationConfiguration } from '../../../src/ash/workbench/contrib/chat/common/constants.js';
import { InstantiationService } from '../../../src/ash/platform/instantiation/common/instantiationService.js';
import { ILocalTranscriptionModelService, DictationModelState, type ILocalTranscriptionModelSnapshot, type IDictationModelStatus } from '../../../src/ash/platform/localTranscription/common/localTranscription.js';
import { bindTestColorTheme } from './themeFixture.js';
import { lightColorTheme, darkColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../src/ash/platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../src/ash/platform/theme/test/common/testThemeService.js';
import { noFileIconTheme } from '../../../src/ash/platform/theme/common/themeService.js';
import { IResourceIconRenderer } from '../../../src/ash/workbench/browser/labels.js';
import { localDictationModelsSection } from '../../../src/ash/workbench/contrib/preferences/browser/preferences.contribution.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../src/ash/workbench/services/configuration/test/common/testServices.js';
import { setNlsMessages } from '../../../src/ash/nls.js';
import { productLanguagePackCatalogs } from '../../../src/ash/workbench/services/localization/common/localizationCatalogs.js';
import { registerCodeEditorServices } from '../../../src/ash/editor/test/browser/testCodeEditor.js';
import { ChatInputEditor } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputEditor.js';
import { SlashCommandCatalog } from '../../../src/ash/workbench/contrib/chat/common/slashCommands.js';
import { SkillSelectorCatalog } from '../../../src/ash/workbench/contrib/chat/common/skillSelectors.js';
import { SpeechService } from '../../../src/ash/workbench/contrib/speech/browser/speechService.js';
import { DictationInput } from '../../../src/ash/workbench/contrib/chat/browser/speechToText/dictationInputController.js';
import { setARIAContainer } from '../../../src/ash/base/browser/ui/aria/aria.js';
import '../../../src/ash/workbench/contrib/chat/browser/widget/media/chat.css';
import { ChatInputPart } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ILanguageModelToolsService } from '../../../src/ash/workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { createTestLanguageModelToolsService } from '../../../src/ash/workbench/contrib/chat/test/common/tools/testLanguageModelToolsService.js';
import { IChatAttachmentResolveService } from '../../../src/ash/workbench/contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import type { ChatInputEditorOptions } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputEditorRegistry.js';
import { TestNotificationService } from './notificationFixture.js';
import { IContextMenuService } from '../../../src/ash/platform/contextview/browser/contextView.js';

import type { ChatInputDelegate } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInput.js';
import { ILanguageModelsService } from '../../../src/ash/workbench/contrib/chat/common/languageModels.js';
import { ISecretStorageStatusService, type SecretStorageStatus, type SecretStorageMode, type SecretStorageState } from '../../../src/ash/platform/secrets/common/secrets.js';
import { IDialogService } from '../../../src/ash/platform/dialogs/common/dialogs.js';
import { DialogService } from '../../../src/ash/workbench/services/dialogs/common/dialogService.js';
import { BrowserDialogHandler } from '../../../src/ash/workbench/browser/parts/dialogs/dialogHandler.js';
import { DialogHandlerContribution } from '../../../src/ash/workbench/browser/parts/dialogs/dialog.web.contribution.js';
import { languageModelSettings } from '../../../src/ash/workbench/contrib/chat/browser/chatManagement/chatManagement.contribution.js';
import { SettingsTreeModel, type SettingsSectionReference } from '../../../src/ash/workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ConfigurationRegistry } from '../../../src/ash/platform/configuration/common/configurationRegistry.js';
import { AbstractPolicyService } from '../../../src/ash/platform/policy/common/policy.js';
import { DefaultSettings } from '../../../src/ash/workbench/services/preferences/common/preferencesModels.js';
import { createSettingWidget } from '../../../src/ash/workbench/contrib/preferences/browser/settingsWidgets.js';

declare global {
	interface Window {
		ashTableIntegration: {
			showSelectSettings(presentation: 'editor' | 'general', options: readonly { value: string; label: string; }[]): Promise<void>;
			showPolicySettings(presentation: 'editor' | 'general'): Promise<void>;
			setSettingsPolicy(managed: boolean): void;
			readPolicySettings(): Promise<string>;
			showCredentialSettings(): void;
			showCodebaseSettings(): void;
			readonly searchSaved: readonly string[];
			setCredentialStorage(status: SecretStorageStatus, notify?: boolean): void;
			setCredentialStorageMode(mode: SecretStorageMode): void;
			setCredentialStorageType(type: SecretStorageState['storageType']): void;
			readonly credentialOperations: readonly string[];
			progress(percent: number): void;
			finish(): void;
			theme(name: string): void;
			dispose(): void;
			readonly operations: string[];
			extensionSpeech(admitted: boolean, lazy?: boolean): Promise<void>;
			holdSpeechActivation(): void;
			releaseSpeechActivation(): void;
			readonly speechActivations: number;
			readonly extensionStarts: number;
			readonly extensionLanguage: string | undefined;
			setSpeechLanguage(language: string): Promise<void>;
			readonly speechFlags: readonly boolean[];
			cancelSpeechCommand(): Promise<void>;
			toggleDictationCommand(): Promise<void>;
			disableDictation(): Promise<void>;
			setDictationButton(visible: boolean): Promise<void>;
			startDictation(): Promise<void>;
			codeDictation(): Promise<void>;
			readonly codeText: string;
			readonly microphone: string;
			readonly starts: number;
			readonly stops: number;
			readonly audioPackets: number;
			readonly analysing: boolean;
			transcript(text: string, final: boolean): void;
			readonly draft: string;
			stopDictation(): Promise<string | undefined>;
			hideSecondInput(): void;
			secondDraft(): Promise<string>;
		};
	}
}

if (new URLSearchParams(location.search).get('locale') === 'zh-CN') {
	const catalog = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsMessages(catalog.locale, catalog.bundles);
	document.documentElement.lang = catalog.locale;
}

const resources = new DisposableStore();
if (!new URLSearchParams(location.search).has('realAudio')) resources.add(installTestDictationAudio(window));
const configuration = resources.add(new WorkbenchConfigurationService({ source: '{"dictation.backend":"cloud"}' }));
const services = resources.add(new InstantiationService());
services.registerInstance(IAgentHostInputCompletionService, createDisconnectedAgentHostInputCompletionService());
services.registerInstance(IFileService, resources.add(new FileService()));
services.registerInstance(ISearchService, {
	registerSearchResultProvider: () => { throw new Error('Dictation fixture does not register search providers'); },
	fileSearch: async () => ({ results: [], messages: [] }),
	textSearch: async () => { throw new Error('Dictation fixture does not search file contents'); },
});
services.registerInstance(IWorkspaceContextService, resources.add(new TestWorkspaceService({ id: 'dictation', folders: [] })));
services.registerInstance(IEditorGroupsService, { groups: [] } as unknown as IEditorGroupsService);
services.registerInstance(IChatService, {
	readThread: async () => { throw new Error('Dictation fixture does not read chat threads'); },
} as unknown as IChatService);
services.registerInstance(IChatSessionNavigationService, {
	createNewConversation: async () => { throw new Error('Dictation fixture does not create conversations'); },
	revision: 0,
	getActiveConversation: () => undefined,
	getConversations: () => [],
	startVoiceConversation: async () => { throw new Error('Dictation fixture does not start voice conversations'); },
	appendToActiveDraft: () => { },
	captureActiveDraft: async () => undefined,
	openConversation: async () => { throw new Error('Dictation fixture does not open conversations'); },
});
services.registerInstance(IEditorService, { onDidVisibleEditorsChange: Event.None, onDidActiveEditorChange: Event.None } as unknown as IEditorService);
const notifications = resources.add(new TestNotificationService());
services.registerInstance(INotificationService, notifications);
services.registerInstance(IHostService, new TestHostService());
services.registerInstance(IImageResizeService, services.createInstance(ImageResizeService));
services.registerSingleton(IImageEditorService, () => services.createInstance(BrowserImageEditorService));
const modelChanges = resources.add(new Emitter<void>());
let credentialStorage: SecretStorageStatus = 'available';
let credentialStorageMode: SecretStorageMode | undefined;
let credentialStorageType: SecretStorageState['storageType'];
const credentialOperations: string[] = [];
let credentialSettings = false;
services.registerInstance(IMessageHistoryService, undefined);
services.registerSingleton(IQuickInputService, () => new TestQuickInputService({ instantiationService: services, container: document.body }));
services.registerInstance(IConfigurationService, configuration);
services.registerInstance(ISecretStorageStatusService, {
	readState: async () => ({ status: credentialStorage, mode: credentialStorageMode, storageType: credentialStorageType }),
	authorizeAccess: async () => { credentialOperations.push('authorize'); credentialStorage = 'available'; credentialStorageType = undefined; return { status: credentialStorage, mode: credentialStorageMode }; },
});
const dialogs = resources.add(new DialogService());
resources.add(new DialogHandlerContribution(dialogs.model, new BrowserDialogHandler(document.body)));
services.registerInstance(IDialogService, dialogs);
services.registerInstance(ILanguageModelsService, {
	onDidChangeModels: modelChanges.event,
	listModels: async () => [], listModelCatalog: async () => [], refreshModels: async () => [],
	listAdvisorModels: async () => [], listModelProviders: async () => credentialSettings ? [{ connection: 'openai', provider: 'openai', displayName: 'OpenAI API', access: 'apiKey', active: true, configured: true, ready: true, apiKeyPolicy: 'required', apiKeyConfigured: true }] : [], listCustomModelProviders: async () => [],
	readProviderSubscriptionQuota: async () => ({ plan: null, membershipStatus: null, monthly: null, renewal: null, limits: [] }),
	setProviderSubscriptionReuse: async () => { },
	getDefaultNewChatModel: () => undefined, rememberSelectedModel: async () => { }, isModelVisible: () => true,
	readModelAvailability: async () => ({ selected: 'unknown', configuredDefault: null, defaultAvailability: 'unknown' }),
	readModelDefaults: async () => ({ codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null, reasoningEffort: null }), saveReasoningEffort: async () => { },
	setModelVisible: async () => { }, setModelPreferences: async () => { },
	readApprovalReviewModel: async () => ({ type: 'automatic' }), setApprovalReviewModel: async () => { },
	removeCustomModelProvider: async () => { },
	testProviderConnection: async () => ({ type: 'passed', modelIds: [] }),
	runModelDiagnostics: async () => undefined,
	saveCustomModelProvider: async () => { }, testProviderModel: async () => ({ type: 'passed' }),
	setModelProviderApiKey: async () => { }, removeModelProviderApiKey: async () => { }, discoverProviderModels: async () => [],
});
const changed = resources.add(new Emitter<void>());
const modelDownloadSizeBytes = 238_322_681;
let models: ILocalTranscriptionModelSnapshot[] = [
	{ model: DEFAULT_LOCAL_TRANSCRIPTION_MODEL, available: false, sizeBytes: 0, downloadSizeBytes: modelDownloadSizeBytes, recommendedLanguages: ['cmn', 'en', 'zh'] },
	{ model: 'imported-model', available: true, sizeBytes: 1024 * 1024 },
].filter(model => !new URLSearchParams(location.search).has('noInstalledModels') || !model.available);
const operations: string[] = [];
let finish: ((state: DictationModelState.Ready | DictationModelState.Cancelled) => void) | undefined;
function publish(status: IDictationModelStatus): void {
	models = models.map(model => model.model === DEFAULT_LOCAL_TRANSCRIPTION_MODEL ? { ...model, status } : model);
	changed.fire();
}
const backend: ILocalTranscriptionModelService = {
	getCacheDirectory: async () => "C:/models",
	_serviceBrand: undefined,
	isSupported: true,
	onDidChangeModels: changed.event,
	getModel: async model => models.find(value => value.model === model) ?? { model, available: false, sizeBytes: 0 },
	listModels: async () => models,
	prepareModel: model => {
		operations.push(`install:${model}`);
		publish({ state: DictationModelState.Checking });
		return { completed: new Promise(resolve => { finish = resolve; }), cancel: async () => backend.cancelModel(model), dispose() { }, [Symbol.dispose]() { } };
	},
	importPackage: () => { throw new Error('Unused in this scenario'); },
	cancelModel: async model => {
		operations.push(`cancel:${model}`);
		publish({ state: DictationModelState.Cancelled });
		finish?.(DictationModelState.Cancelled);
	},
	deleteModel: async model => {
		operations.push(`uninstall:${model}`);
		models = models.filter(value => value.model !== model);
		changed.fire();
	},
};
services.registerInstance(ILocalTranscriptionModelService, backend);
const root = document.getElementById('models')!;
root.style.width = '760px';
const theme = resources.add(new TestThemeService(lightColorTheme));
resources.add(bindTestColorTheme(theme, document.body));
const unexpectedAttachment = async (): Promise<never> => { throw new Error('The dictation fixture must not resolve attachments'); };
services.registerInstance(IChatAttachmentResolveService, {
	_serviceBrand: undefined,
	resolveUntitledEditorAttachContext: unexpectedAttachment,
	resolveSymbolsAttachContext: unexpectedAttachment,
	resolveSourceControlHistoryItemAttachContext: () => { throw new Error('The dictation fixture must not resolve attachments'); },
	resolveEditorAttachContext: unexpectedAttachment,
	resolveFileReference: () => { throw new Error('The dictation fixture must not resolve attachments'); },
	resolveResourceAttachContext: unexpectedAttachment,
	resolveImageEditorAttachContext: unexpectedAttachment,
	resolveImageAttachContext: unexpectedAttachment,
});
services.registerInstance(IResourceIconRenderer, { onDidChangeResourceIcons: Event.None, getFileIconTheme: () => noFileIconTheme, renderFileIcon() { } });
setARIAContainer(document.body);
const inputContainer = document.createElement('div');
inputContainer.style.width = '600px';
document.body.append(inputContainer);
const preview = document.createElement('div');
preview.id = 'dictation-preview';
document.body.append(preview);
let starts = 0;
let stops = 0;
let audioPackets = 0;
let transcript!: (text: string, final: boolean) => void;
let declaredSpeech = false;
let speechActivations = 0;
let activationReady = Promise.resolve();
let releaseSpeechActivation!: () => void;
const speechManifest = JSON.stringify({ name: 'speech', publisher: 'example', version: '1.0.0', contributes: { speechProviders: [{ name: 'example.recognition', description: 'Recognition' }] } });
const speechExtensions = resources.add(new TestExtensionService({
	list: async () => {
		if (!declaredSpeech) return { generation: 1, extensions: [], diagnostics: [] };
		const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(speechManifest)))].map(value => value.toString(16).padStart(2, '0')).join('');
		return { generation: 2, diagnostics: [], extensions: [{ id: 'example.speech', name: 'speech', publisher: 'example', version: '1.0.0', displayName: 'Recognition', sourceKind: 'user', manifestJson: speechManifest, manifestSha256: `sha256:${digest}`, packageSha256: `sha256:${'b'.repeat(64)}` }] };
	},
	resources: new ExtensionResourceLoaderService(async () => { throw new Error('Speech metadata must not read resources'); }),
}));
services.registerInstance(IExtensionService, speechExtensions);
const transcriptionBackend = createTestDictationBackend(resources, {
	getOptions: async () => ({ inputDevices: [{ id: 'microphone-1', label: 'Test microphone', isDefault: true }], languages: ['en', 'zh'] }), start: async (_options, onTranscript: (text: string, isFinal: boolean) => void) => { starts++; transcript = onTranscript; return { stop: async () => { stops++; }, cancel: async () => { stops++; } }; },
});
transcriptionBackend.pushAudio = async (_resourceId, audio) => {
	if (!audio || atob(audio).length % 2 !== 0) throw new Error('Invalid PCM16 from renderer');
	audioPackets++;
};
services.registerInstance(IVoiceCodeTranscriptionBackendService, new URLSearchParams(location.search).has('extensionOnly') ? undefined : transcriptionBackend);
services.registerSingleton(ISpeechService, () => services.createInstance(SpeechService));
if (!services.has(IChatSpeechToTextService)) services.registerSingleton(IChatSpeechToTextService, () => services.createInstance(ChatSpeechToTextService));
registerTestVoiceInputServices(services);
registerCodeEditorServices(services);
services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
const dictationSettingsServices = resources.add(services.createChild());
dictationSettingsServices.registerInstance(IConfigurationService, resources.add(new WorkbenchConfigurationService({ source: '{"dictation.backend":"local"}' })));
const dictationContent = createContributedSettingsSection(dictationSettingsServices, resources, root, 'workbench', localDictationModelsSection);
const dictationRenderer = resources.add(dictationSettingsServices.createInstance(SettingsRenderer, root, {}));
const dictationTree = resources.add(new SettingsTreeModel<ISetting | SettingsSectionReference>());
resources.add(dictationRenderer.registerPages([dictationContent]));
resources.add(dictationRenderer.createTree(root, { model: dictationTree, rootClassName: 'ash-settings-content-tree', groupClassName: 'ash-settings-content-group', groupDescriptionClassName: 'ash-settings-group-description', itemsClassName: 'ash-configuration-settings-list' }));
const renderDictation = () => {
	dictationTree.setChildren(dictationContent.getNodes());
	dictationRenderer.updatePageVisibility(dictationTree, true);
};
resources.add(dictationContent.onDidChange(renderDictation));
renderDictation();
const editor = resources.add(services.createInstance(ChatInputEditor, { container: inputContainer, ariaLabel: 'Dictation draft', placeholder: '', slashCommands: new SlashCommandCatalog([], []), skills: new SkillSelectorCatalog() }));
services.registerInstance(IPreferencesService, { openSettings: async () => { } } as unknown as IPreferencesService);
const codeContainer = document.createElement('div');
codeContainer.style.cssText = 'width:600px;height:220px';
document.body.append(codeContainer);
const codeModel = resources.add(new TextModel('before old after'));
const codeEditor = resources.add(services.createInstance(CodeEditorWidget, { container: codeContainer, model: codeModel, ariaLabel: 'Ordinary dictation editor' }));
codeEditor.setModel(codeModel);
codeEditor.layout({ width: 600, height: 220 });
services.get(IKeybindingService);

const dictationSession = resources.add(services.createInstance(DictationInput, editor, preview, () => true, async () => { }, 'chat'));
const contextViews = services.get(IContextViewService);
const secondInputServices = resources.add(services.createChild());
secondInputServices.registerSingleton(ILanguageModelToolsService, () => createTestLanguageModelToolsService());
const secondInput = resources.add(secondInputServices.createInstance(ChatInputPart, document.body, {} as ChatInputDelegate, secondInputServices.get(IContextMenuService), contextViews, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService, notifications, {
	create: (options: ChatInputEditorOptions) => services.createInstance(ChatInputEditor, options),
}, [], { agentPicker: 'visible', modelPickerPosition: 'leading' }));
secondInput.element.id = 'second-input';
resources.add(services.get(IChatWidgetService).register({
	domNode: secondInput.element, inputEditor: secondInput.inputEditor,
	get visible() { return !secondInput.element.hidden; },
	onDidChangeVisibility: Event.None, onDidHide: Event.None, onDidChangeViewModel: Event.None,
} as unknown as IChatWidget));
secondInput.render({ queuedMessages: 0, approvalMode: 'manual', phase: 'ready', canInterrupt: false, models: [], isAutomaticModel: true, slashCommands: [], skillSelectors: [], canSelectAgent: false });
let extensionStarts = 0;
let extensionLanguage: string | undefined;
let extensionEmit: ((text: string, final: boolean) => void) | undefined;
const speechEvents = new Map<string, JsonValue[]>();
const speechSnapshot = (admitted: boolean): ExtensionHostFleetSnapshot => ({
	generation: 1, extensions: [{
		id: 'example.speech', version: '1', packageDigest: `sha256:${'a'.repeat(64)}`, runtimeApiVersion: 1,
		incarnation: 1, activationGeneration: 1, lifecycle: 'ready', failure: undefined, stderr: '', outputEvents: [],
		registrations: admitted ? [{ registrationId: 'speech', kind: 'speechProvider', registrationGeneration: 1, identifier: 'example.recognition' }] : [],
	}]
});
const speechApi: IExtensionHostApi = {
	onDidChange: Event.None, onConnectionState: Event.None,
	getConnectionState: async () => 'ready', isAvailable: async () => true,
	list: async () => speechSnapshot(true), start: async () => speechSnapshot(true), reconcile: async () => speechSnapshot(true), activateByEvent: async () => speechSnapshot(true),
	registerClientHandler: () => ({ dispose() { } }),
	invoke: async (request, signal): Promise<JsonValue> => {
		signal.throwIfAborted();
		const payload = request.payload as { readonly sessionId: string; readonly kind?: string; readonly language?: string; };
		if (request.operation === 'createSpeechSession') {
			if (payload.kind !== 'speechToText') throw new Error('Only transcription is used in this UI fixture');
			extensionStarts++;
			extensionLanguage = payload.language;
			speechEvents.set(payload.sessionId, [{ status: 1 }]);
			extensionEmit = (text, final) => speechEvents.get(payload.sessionId)?.push({ status: final ? 3 : 2, text });
			return {};
		}
		if (request.operation === 'closeSpeechSession') { speechEvents.delete(payload.sessionId); return {}; }
		if (request.operation === 'readSpeechSession') return { events: speechEvents.get(payload.sessionId)?.splice(0) ?? [], closed: !speechEvents.has(payload.sessionId) };
		throw new Error('Unexpected speech operation');
	},
};
const speechBridge = resources.add(new MainThreadSpeech(1000, speechApi, services.get(ISpeechService)));
resources.add(speechExtensions.registerActivationHandler(async (event, signal) => {
	if (event !== 'onSpeech' || !declaredSpeech) return;
	speechActivations++;
	await activationReady;
	signal?.throwIfAborted();
	speechBridge.update(speechSnapshot(true));
}));
const searchSaved: string[] = [];
let policySettings: WorkbenchConfigurationService | undefined;
let setSettingsPolicy: ((managed: boolean) => void) | undefined;
window.ashTableIntegration = {
	showSelectSettings: async (presentation, options) => {
		const registry = new ConfigurationRegistry();
		for (const [key, choices] of [
			['choice', options],
			['minimum', [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]],
			['maximum', [{ value: 'short', label: 'Short' }, { value: 'long', label: 'A very long option label '.repeat(12) }]],
		] as const) {
			registry.registerConfiguration({
				key: `width.${key}`, defaultValue: choices[0].value, parse: value => value as string,
				setting: { valueType: 'select', title: key, description: '', options: choices },
			});
		}
		registry.registerConfiguration({
			key: 'width.font', defaultValue: 'system-ui', parse: value => value as string,
			schema: { type: 'string', format: 'font-family' },
			setting: { valueType: 'text', title: 'Font', description: '', placeholder: '' },
		});
		const configuration = resources.add(new WorkbenchConfigurationService({ registry }));
		const scope = resources.add(services.createChild());
		scope.registerInstance(IConfigurationService, configuration);
		const root = document.createElement('div');
		root.id = 'select-settings';
		root.className = 'ash-settings-editor';
		root.style.width = '720px';
		document.body.append(root);
		resources.add(toDisposable(() => root.remove()));
		for (const setting of new DefaultSettings(registry).all) {
			const widget = resources.add(createSettingWidget(root, { ...setting, presentation }, {
				onStatus: (message, error) => { if (error) throw new Error(message); },
			}, scope));
			// Also exercise a wide form column, where the shared maximum must cap the control.
			if (setting.id === 'width.maximum') widget.domNode.style.gridTemplateColumns = 'minmax(0, 1fr) 320px';
			root.append(widget.domNode);
		}
	},
	showPolicySettings: async presentation => {
		const registry = new ConfigurationRegistry();
		registry.registerConfiguration({ key: 'policy.flag', defaultValue: false, parse: value => value as boolean, policy: { name: 'ManagedFlag' }, setting: { valueType: 'boolean', title: 'Flag', description: '' } });
		registry.registerConfiguration({ key: 'policy.count', defaultValue: 0, parse: value => value as number, policy: { name: 'ManagedCount' }, setting: { valueType: 'number', title: 'Count', description: '', minimum: 0, maximum: 10 } });
		registry.registerConfiguration({ key: 'policy.text', defaultValue: 'same', parse: value => value as string, policy: { name: 'ManagedText' }, setting: { valueType: 'text', title: 'Text', description: '', placeholder: '' } });
		registry.registerConfiguration({ key: 'policy.channel', defaultValue: 'stable', parse: value => value as string, policy: { name: 'ManagedChannel' }, setting: { valueType: 'select', title: 'Channel', description: '', options: [{ value: 'stable', label: 'Stable' }, { value: 'latest', label: 'Latest' }] } });
		class Policies extends AbstractPolicyService {
			set(managed: boolean): void { this.accept(managed ? { ManagedFlag: false, ManagedCount: 0, ManagedText: 'same', ManagedChannel: 'stable' } : {}); }
			protected async refresh(): Promise<void> { }
		}
		const policies = resources.add(new Policies());
		policySettings = resources.add(new WorkbenchConfigurationService({ registry, source: '{ "policy.flag": false, "policy.count": 0, "policy.text": "same", "policy.channel": "stable" }' }));
		await policySettings.initialize(policySettings.fileService, policies);
		setSettingsPolicy = managed => policies.set(managed);
		const scope = services.createChild();
		resources.add(scope);
		scope.registerInstance(IConfigurationService, policySettings);
		const root = document.createElement('div');
		root.id = 'policy-settings';
		root.style.width = '720px';
		document.body.append(root);
		resources.add(toDisposable(() => root.remove()));
		for (const setting of new DefaultSettings(registry).all) {
			const widget = resources.add(createSettingWidget(root, { ...setting, presentation }, { onStatus: (message, error) => { if (error) throw new Error(message); } }, scope));
			root.append(widget.domNode);
		}
	},
	setSettingsPolicy: managed => setSettingsPolicy!(managed),
	readPolicySettings: async () => (await policySettings!.read()).source,
	get searchSaved() { return searchSaved; },
	showCodebaseSettings: () => {
		let engine: 'tgrep' | 'ripgrep' = 'tgrep';
		let revision = 1;
		services.registerInstance(ICodebaseService, {
			onDidChangeConfig: Event.None,
			readConfig: async () => ({ revision, generation: revision, codebase: { automaticContext: 'off' } }),
			configure: async () => { throw new Error('Unexpected Codebase write'); },
			status: async () => { throw new Error('Unexpected Codebase status read'); },
		});
		services.registerInstance(IContentSearchConfigurationService, {
			read: async () => ({ revision, engine }),
			configure: async (next, expected) => {
				if (expected !== revision) throw new Error('stale revision');
				engine = next;
				revision++;
				searchSaved.push(next);
			},
		});
		services.registerInstance(IAppServerRemoteAgentService, { connectionState: 'connected', onDidChangeConnection: Event.None, onDidChangeConnectionState: Event.None } as IAppServerRemoteAgentService);
		const root = document.createElement('div');
		root.id = 'codebase-settings';
		document.body.append(root);
		const model = resources.add(services.createInstance(CodebaseSettingsModel));
		const renderer = resources.add(services.createInstance(ManagementFormRenderer, root, model, AccessibleViewProviderId.ContentSearchSettings, AccessibilityVerbositySettingId.ContentSearchSettings));
		const node = renderer.getNodes()[0].element;
		if (node.kind !== 'item' || !('rendererId' in node.value)) throw new Error('Missing Codebase settings');
		root.append(renderer.renderItem(node.value));
		renderer.setVisible(true);
	},
	showCredentialSettings: () => {
		credentialSettings = true;
		const root = document.createElement('div');
		root.id = 'credential-settings';
		document.body.append(root);
		const content = createContributedSettingsSection(services, resources, root, 'workbench', languageModelSettings) as SettingsPageRenderer<SettingsSectionReference>;
		const model = resources.add(new SettingsTreeModel<SettingsSectionReference>());
		resources.add(new SettingsTree(root, {
			model, rootClassName: 'ash-models-settings', groupClassName: 'ash-settings-content-group', groupDescriptionClassName: 'ash-settings-group-description', itemsClassName: 'ash-settings-list', renderReference: header => content.renderItem(header), renderItem: item => content.renderItem(item.value),
		}));
		resources.add(content.onDidChange(() => model.setChildren(content.getNodes())));
		content.setVisible(true);
	},
	setCredentialStorage: (status, notify = true) => {
		credentialStorage = status;
		if (notify) { modelChanges.fire(); }
	},
	setCredentialStorageMode: mode => { credentialStorageMode = mode; modelChanges.fire(); },
	setCredentialStorageType: type => { credentialStorageType = type; modelChanges.fire(); },
	credentialOperations,
	extensionSpeech: async (admitted, lazy = false) => {
		if (!lazy && !declaredSpeech) { speechBridge.update(speechSnapshot(admitted)); if (!admitted) extensionEmit = undefined; return; }
		declaredSpeech = admitted && lazy;
		await speechExtensions.reload();
		speechBridge.update(speechSnapshot(admitted && !lazy));
		if (!admitted) extensionEmit = undefined;
	},
	holdSpeechActivation: () => { activationReady = new Promise(resolve => { releaseSpeechActivation = resolve; }); },
	releaseSpeechActivation: () => releaseSpeechActivation(),
	get speechActivations() { return speechActivations; },
	get extensionStarts() { return extensionStarts; },
	get extensionLanguage() { return extensionLanguage; },
	setSpeechLanguage: language => configuration.updateValue(SPEECH_LANGUAGE_CONFIG, language),
	get speechFlags() {
		const context = services.get(IContextKeyService).getContext();
		return ['hasSpeechProvider', 'speechToTextInProgress', 'textToSpeechInProgress'].map(key => context.getValue(key) === true);
	},
	cancelSpeechCommand: () => services.get(ICommandService).executeCommand('workbench.action.chat.cancelSpeechToText'),
	toggleDictationCommand: () => services.get(ICommandService).executeCommand('workbench.action.chat.toggleSpeechToText'),
	disableDictation: async () => {
		await services.get(ICommandService).executeCommand('workbench.action.chat.cancelSpeechToText');
		await configuration.updateValue('dictation.enabled', false);
	},
	setDictationButton: visible => configuration.updateValue('dictation.showButton', visible),
	codeDictation: async () => { codeEditor.focus(); await services.get(ICommandService).executeCommand('workbench.action.editorDictation.start'); },
	get codeText() { return codeModel.getValue(); },
	get microphone() { return configuration.getValue<string>(DictationConfiguration.inputDevice); },
	get starts() { return starts; },
	get stops() { return stops; },
	get audioPackets() { return audioPackets; },
	get analysing() { return !!services.get(IChatSpeechToTextService).analyserNode; },
	secondDraft: async () => (await secondInput.captureDraft())?.draft.text ?? '',
	operations,
	startDictation: async () => { await dictationSession.action.run(); },
	stopDictation: () => services.get(IChatSpeechToTextService).stopAndTranscribe(),
	hideSecondInput: () => { secondInput.setVisible(false); secondInput.element.hidden = true; },
	transcript: (text, final) => { if (extensionEmit) extensionEmit(text, final); else transcript?.(text, final); },
	get draft() { return editor.value; },
	progress: percent => {
		const downloadedBytes = Math.ceil(modelDownloadSizeBytes * percent / 100);
		publish({ state: DictationModelState.Downloading, file: 'decoder.onnx', downloadedBytes, packageDownloadedBytes: downloadedBytes });
	},
	finish: () => {
		models = models.map(model => model.model === DEFAULT_LOCAL_TRANSCRIPTION_MODEL ? { ...model, available: true, sizeBytes: 2 * 1024 * 1024, status: { state: DictationModelState.Ready } } : model);
		changed.fire();
		finish?.(DictationModelState.Ready);
	},
	theme: name => theme.setColorTheme(({ dark: darkColorTheme, light: lightColorTheme, hcDark: highContrastDarkColorTheme, hcLight: highContrastLightColorTheme })[name]!),
	dispose: () => resources.dispose(),
};
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
