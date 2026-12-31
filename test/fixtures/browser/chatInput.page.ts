import { NullTelemetryService } from '../../../src/ash/platform/telemetry/common/telemetryUtils.js';
import { InMemoryStorageService, IStorageService } from '../../../src/ash/platform/storage/common/storage.js';
import { AgentHostQuestionAnswerCompletions } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/editor/agentHostQuestionAnswerCompletions.js';
import { AgentHostInputCompletions } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/editor/agentHostInputCompletions.js';
import { IChatSessionsService } from '../../../src/ash/workbench/contrib/chat/common/chatSessionsService.js';
import { ChatSessionsService } from '../../../src/ash/workbench/contrib/chat/browser/chatSessions/chatSessions.contribution.js';
import '../../../src/ash/workbench/contrib/screenshotTool/browser/screenshotTool.contribution.js';
import { ISessionProviderScopeService } from '../../../src/ash/workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IFileDialogService, type IOpenDialogOptions } from '../../../src/ash/platform/dialogs/common/dialogs.js';
import { IWebviewService } from '../../../src/ash/workbench/contrib/webview/browser/webview.js';
import { WebviewService } from '../../../src/ash/workbench/contrib/webview/browser/webviewService.js';
import { ImageResizeService } from '../../../src/ash/platform/imageResize/browser/imageResizeService.js';
import { IImageResizeService } from '../../../src/ash/platform/imageResize/common/imageResizeService.js';
import { IScreenshotToolService } from '../../../src/ash/workbench/contrib/screenshotTool/browser/screenshotTool.js';
import { ScreenshotToolService } from '../../../src/ash/workbench/contrib/screenshotTool/browser/screenshotToolService.js';
import { registerTestWorkbenchHostServices } from '../../../src/ash/workbench/test/common/workbenchHostTestServices.js';
import { constObservable, observableValue } from '../../../src/ash/base/common/observable.js';
import { IAgentVoiceService } from '../../../src/ash/platform/agentHost/common/agentService.js';
import type { AgentVoiceSessionState, ChatContentPart } from '../../../src/ash/platform/agentHost/common/agent.js';
import { AGENTS_VOICE_TOGGLE_MUTE_COMMAND_ID } from '../../../src/ash/workbench/contrib/agentsVoice/common/agentsVoice.js';
import '../../../src/ash/workbench/contrib/agentsVoice/browser/agentsVoice.contribution.js';
import { BtwSlashCommandContribution } from '../../../src/ash/workbench/contrib/chat/browser/btwSlashCommand.js';
import { SideChatSlashCommandContribution } from '../../../src/ash/workbench/contrib/chat/browser/sideChatSlashCommand.js';
import { IChatSlashCommandService, ChatSlashCommandService } from '../../../src/ash/workbench/contrib/chat/common/participants/chatSlashCommands.js';
import { IChatSideChatService, ChatSideChatService } from '../../../src/ash/workbench/contrib/chat/common/chatSideChatService.js';
import { getSingletonServiceDescriptors } from '../../../src/ash/platform/instantiation/common/extensions.js';
import { IActionViewItemService } from '../../../src/ash/platform/actions/browser/actionViewItemService.js';
import { ChatQueuePickerRendering } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatQueuePickerActionItem.js';
import { IAgentHostInputCompletionService } from '../../../src/ash/platform/agentHost/common/agentService.js';
import type { AgentHostInputCompletionItem } from '../../../src/ash/platform/agentHost/common/agent.js';
import { IChatContextPickService, picksWithPromiseFn } from '../../../src/ash/workbench/contrib/chat/browser/attachments/chatContextPickService.js';
import { IChatContextService } from '../../../src/ash/workbench/contrib/chat/browser/contextContrib/chatContextService.js';
import { IsSessionsWindowContext } from '../../../src/ash/workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../src/ash/workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IChatWidgetService, type IChatWidget, type IWorkspacePickerItem } from '../../../src/ash/workbench/contrib/chat/browser/chat.js';
import { OpenWorkspacePickerAction } from '../../../src/ash/workbench/contrib/chat/browser/actions/chatExecuteActions.js';
import { ChatContextContributions, ChatReferenceContextContribution } from '../../../src/ash/workbench/contrib/chat/browser/actions/chatContext.js';
import { ChatReferenceAttachmentWidgetContribution } from '../../../src/ash/workbench/contrib/chat/browser/attachments/chatReferenceAttachmentWidget.contribution.js';
import { captureTimedComments } from '../../../src/ash/workbench/contrib/mediaPreview/browser/mediaCommentCapture.js';
import audioFixture from '../../../crates/utils/audio/tests/fixtures/tone.wav?url';
import videoFixture from '../../smoke/fixtures/media-preview.webm?url';
import { startImageEditorFixture } from './imageEditorFixture.js';
import { registerTestCodeEditorFeatures } from '../codeEditorFeatures.js';
const codeFeatures = registerTestCodeEditorFeatures();
import { BrowserImageEditorService } from '../../../src/ash/workbench/services/imageEditor/browser/browserImageEditorService.js';
import { IImageEditorService } from '../../../src/ash/workbench/services/imageEditor/common/imageEditorService.js';
import { VSBuffer } from '../../../src/ash/base/common/buffer.js';
import { IWebWorkerService } from '../../../src/ash/platform/webWorker/browser/webWorkerService.js';
import { WebWorkerService } from '../../../src/ash/platform/webWorker/browser/webWorkerServiceImpl.js';
import { IDiffProviderFactoryService, WorkerBasedDiffProviderFactoryService } from '../../../src/ash/editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { IDiffService } from '../../../src/ash/workbench/services/diff/common/diffService.js';
import { DiffService } from '../../../src/ash/workbench/services/diff/browser/diffService.js';
import { ILinkPresentationService } from '../../../src/ash/platform/dataChannel/common/dataChannel.js';
import { LinkPresentationService } from '../../../src/ash/workbench/services/dataChannel/browser/dataChannelService.js';
import { ISessionSummaryHoverService, SessionSummaryHoverService } from '../../../src/ash/workbench/contrib/chat/browser/agentSessions/sessionSummaryHoverService.js';
import { IChatSpeechToTextService, ChatSpeechToTextService } from '../../../src/ash/workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { createTestLanguageModelToolsService } from '../../../src/ash/workbench/contrib/chat/test/common/tools/testLanguageModelToolsService.js';
import { createDiffEditorInput } from '../../../src/ash/workbench/common/editor/diffEditorInput.js';
import { IPathService } from '../../../src/ash/platform/path/common/pathService.js';
import { BrowserPathService } from '../../../src/ash/workbench/services/path/browser/pathService.js';

import { createDisconnectedRendererApi } from '../../../src/ash/workbench/browser/rendererApi.js';
import { ISearchService } from '../../../src/ash/workbench/services/search/common/search.js';
import { SearchService } from '../../../src/ash/workbench/services/search/common/searchService.js';
import { IContentSearchService } from '../../../src/ash/platform/search/common/search.js';
import { IFileTextModelService } from '../../../src/ash/workbench/services/textmodelResolver/common/textModelResourceService.js';
import { emptyEditorServiceState } from '../../../src/ash/workbench/test/common/testEditorService.js';
import type { IResourceEditorInput } from '../../../src/ash/workbench/common/editor.js';
import '../../../src/ash/workbench/common/theme.js';
import '../../../src/ash/workbench/browser/media/style.css';
import '../../../src/ash/workbench/contrib/chat/browser/widgetHosts/viewPane/media/chatViewPane.css';
import { TerminalConfigurationService } from '../../../src/ash/workbench/contrib/terminal/browser/terminalConfigurationService.js';
import { ITerminalConfigurationService } from '../../../src/ash/workbench/contrib/terminal/browser/terminal.js';
import { ITerminalLogService } from '../../../src/ash/platform/terminal/common/terminal.js';
import { TerminalLogService } from '../../../src/ash/platform/terminal/common/terminalLogService.js';
import { ILoggerService, NullLoggerService } from '../../../src/ash/platform/log/common/log.js';
import { IMenuService, MenuRegistry } from '../../../src/ash/platform/actions/common/actions.js';
import { MenuService } from '../../../src/ash/platform/actions/common/menuService.js';
import { ContextKeyService, IContextKeyService } from '../../../src/ash/platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../src/ash/platform/contextkey/common/contextkey.js';
import { extensionMenuId } from '../../../src/ash/workbench/services/actions/common/menusExtensionPoint.js';
import { Lxicon } from '../../../src/ash/base/common/lxicons.js';
import { setIconResolver } from '../../../src/ash/base/browser/ui/lxicons/lxicon.js';
import { getIconDefinition } from '../../../src/ash/platform/theme/common/iconRegistry.js';
import { IMessageHistoryService, NullMessageHistoryService, type MessageHistoryEntry, type MessageHistoryQuery } from '../../../src/ash/platform/messageHistory/common/messageHistory.js';
import '../../../src/ash/workbench/contrib/chat/browser/chat.shared.contribution.js';
import { ILanguageModelToolsService } from '../../../src/ash/workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { IInstructionService } from '../../../src/ash/platform/instructions/common/instructionService.js';
import { IAppServerRemoteAgentService } from '../../../src/ash/workbench/services/remote/common/appServerRemoteAgentService.js';
import { ILanguageFeaturesService } from '../../../src/ash/editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../src/ash/editor/common/services/languageFeaturesService.js';
import { withAbortSignal } from '../../../src/ash/base/common/cancellation.js';
import { SymbolKind } from '../../../src/ash/editor/common/languages.js';
import { ITerminalService, type ITerminalInstance } from '../../../src/ash/workbench/contrib/terminal/browser/terminal.js';
import { IViewsService } from '../../../src/ash/workbench/services/views/common/viewsService.js';
import { IOutputService } from '../../../src/ash/workbench/services/output/common/output.js';
import '../../../src/ash/workbench/contrib/output/browser/outputServices.js';
import { TERMINAL_VIEW_ID } from '../../../src/ash/workbench/contrib/terminal/common/terminal.js';
import { SEARCH_VIEW_ID } from '../../../src/ash/workbench/contrib/search/common/constants.js';
import { XtermTerminal } from '../../../src/ash/workbench/contrib/terminal/browser/xterm/xtermTerminal.js';
import { IAccessibilitySignalService } from '../../../src/ash/platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IThemeService, noFileIconTheme } from '../../../src/ash/platform/theme/common/themeService.js';
import { IResourceIconRenderer } from '../../../src/ash/workbench/browser/labels.js';
import { Disposable, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { IFileSearchService } from '../../../src/ash/platform/search/common/fileSearch.js';
import { BrowserFileSearchService } from '../../../src/ash/platform/search/browser/browserFileSearchService.js';
import '../../../src/ash/base/browser/ui/styles.css';
import { IOpenerService } from '../../../src/ash/platform/opener/common/opener.js';
import { ICommandService, CommandsRegistry } from '../../../src/ash/platform/commands/common/commands.js';
import { URI } from '../../../src/ash/base/common/uri.js';
import { FileKind, IFileService } from '../../../src/ash/platform/files/common/files.js';
import { IUriIdentityService } from '../../../src/ash/platform/uriIdentity/common/uriIdentity.js';
import { TestUriIdentityServices } from '../../../src/ash/platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { IWorkspaceContextService } from '../../../src/ash/platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../src/ash/workbench/services/configuration/test/common/testServices.js';
import { IEditorGroupsService } from '../../../src/ash/workbench/services/editor/common/editorGroupsService.js';
import { IWorkingCopyService } from '../../../src/ash/workbench/services/workingCopy/common/workingCopyService.js';
import { IHistoryService } from '../../../src/ash/workbench/services/history/common/history.js';
import { IEditorService } from '../../../src/ash/workbench/services/editor/common/editorService.js';
import '../../../src/ash/workbench/contrib/quickaccess/browser/quickAccess.contribution.js';
import { IQuickInputService } from '../../../src/ash/platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../src/ash/platform/quickinput/test/browser/testQuickInputService.js';

import { INotificationService } from '../../../src/ash/platform/notification/common/notification.js';
import { ActionWidgetService, IActionWidgetService } from '../../../src/ash/platform/actionWidget/browser/actionWidget.js';
import { DisposableStore } from '../../../src/ash/base/common/lifecycle.js';
import type { ModelCatalogEntry, ModelReasoningEffort } from '../../../src/ash/workbench/services/chat/common/modelCatalog.js';
import type { ChatContextUsage, ModelRef } from '../../../src/ash/workbench/services/chat/common/chatService.js';
import { Emitter, Event } from '../../../src/ash/base/common/event.js';
import '../../../src/ash/workbench/contrib/chat/browser/widget/media/chat.css';
import { ChatInputPart } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ChatInputTipPresenter } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputTipPresenter.js';
import { ChatTipService, IChatTipService } from '../../../src/ash/workbench/contrib/chat/browser/chatTipService.js';
import { registerChatActions } from '../../../src/ash/workbench/contrib/chat/browser/actions/chatActions.js';
import { IVoiceModeOnboardingService } from '../../../src/ash/workbench/contrib/agentsVoice/browser/voiceModeOnboarding.js';
import { IPreferencesService } from '../../../src/ash/workbench/services/preferences/common/preferences.js';
import { ChatInputEditors } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputEditorRegistry.js';
import { ChatInputEditor } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputEditor.js';
import { CopyPasteController } from '../../../src/ash/editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { ChatInputSessionLinkProvider } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/editor/chatInputSessionLinkProvider.js';
import { LinkDetector } from '../../../src/ash/editor/contrib/links/browser/links.js';
import { CopyTextProvider } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/editor/chatPasteProviders.js';
import { ICodeEditorService } from '../../../src/ash/editor/browser/services/codeEditorService.js';
import { registerCodeEditorServices } from '../../../src/ash/editor/test/browser/testCodeEditor.js';
import { CodeEditorWidget } from '../../../src/ash/editor/browser/widget/codeEditor/codeEditorWidget.js';
import { TextModel } from '../../../src/ash/editor/common/model/textModel.js';
import type { ITextModel } from '../../../src/ash/editor/common/model.js';
import { Selection } from '../../../src/ash/editor/common/core/selection.js';
import { Range } from '../../../src/ash/editor/common/core/range.js';
import { registerChatContextActions, registerChatScreenshotActions } from '../../../src/ash/workbench/contrib/chat/browser/actions/chatContextActions.js';
import { CHAT_VIEW_ID } from '../../../src/ash/workbench/contrib/chat/common/chat.js';
import type { ChatInputDelegate, ChatInputState } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInput.js';
import { InstantiationService } from '../../../src/ash/platform/instantiation/common/instantiationService.js';
import { IContextViewService, IContextMenuService } from '../../../src/ash/platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../src/ash/platform/contextview/browser/contextViewService.js';
import { ContextMenuService } from '../../../src/ash/platform/contextview/browser/contextMenuService.js';
import { WorkbenchKeybindingService } from '../../../src/ash/workbench/services/keybinding/browser/keybindingService.js';
import { BrowserKeyboardLayoutService } from '../../../src/ash/workbench/services/keybinding/browser/keyboardLayoutService.js';
import { IUserDataProfileService } from '../../../src/ash/workbench/services/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../../../src/ash/workbench/services/userDataProfile/browser/userDataProfileService.js';
import type { IKeybindingService } from '../../../src/ash/platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../src/ash/platform/label/common/label.js';
import { IAccessibleViewService } from '../../../src/ash/platform/accessibility/browser/accessibleView.js';
import { TestNotificationService } from './notificationFixture.js';
import { IConfigurationService } from '../../../src/ash/platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../src/ash/platform/configuration/common/inMemoryConfigurationService.js';
import { ILanguageModelsService } from '../../../src/ash/workbench/contrib/chat/common/languageModels.js';
import { IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService } from '../../../src/ash/platform/dictation/common/dictation.js';
import { ISpeechService } from '../../../src/ash/workbench/contrib/speech/common/speechService.js';
import { SpeechService } from '../../../src/ash/workbench/contrib/speech/browser/speechService.js';
import { createTestDictationBackend, installTestDictationAudio, registerTestVoiceInputServices } from '../../../src/ash/workbench/test/common/testDictationServices.js';
import { setNlsMessages } from '../../../src/ash/nls.js';
import { productLanguagePackCatalogs } from '../../../src/ash/workbench/services/localization/common/localizationCatalogs.js';
import { bindTestColorTheme } from './themeFixture.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../src/ash/platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../src/ash/platform/theme/test/common/testThemeService.js';
import { EventType, Gesture } from '../../../src/ash/base/browser/touch.js';
import { addDisposableListener, stopEvent } from '../../../src/ash/base/browser/dom.js';
import { setARIAContainer } from '../../../src/ash/base/browser/ui/aria/aria.js';
import { IClipboardService } from '../../../src/ash/platform/clipboard/common/clipboardService.js';
import { BrowserLayoutService, ILayoutService } from '../../../src/ash/platform/layout/browser/layoutService.js';
import '../../../src/ash/sessions/browser/media/style.css';
import '../../../src/ash/workbench/contrib/sessions/common/theme.js';
import { SESSIONS_CHAT_INPUT_EXPANDED_LINES, SESSIONS_CHAT_INPUT_HEIGHT } from '../../../src/ash/workbench/contrib/sessions/browser/chat/chatPresentation.js';
import { observeSessionsChatInputLayout, SessionsConfiguration } from '../../../src/ash/workbench/services/sessions/common/configuration.js';
import '../../../src/ash/workbench/contrib/sessions/browser/chat/media/chatInputCard.css';
import { ChatDraftProjectPicker, type ChatDraftProjectPickerSource, type ChatDraftProjectPickerState } from '../../../src/ash/sessions/contrib/chat/browser/chatDraftProjectPicker.js';
import { IProjectService } from '../../../src/ash/platform/projects/common/projectService.js';
import { IProjectsViewService, type ProjectsState } from '../../../src/ash/workbench/contrib/sessions/browser/projects/projectsView.js';
import type { ChatInputControlHosts } from '../../../src/ash/workbench/contrib/chat/browser/widget/input/chatInputSurface.js';
import { IHostService } from '../../../src/ash/workbench/services/host/browser/host.js';
import { IChatSessionNavigationService } from '../../../src/ash/workbench/services/chat/common/chatSessionNavigationService.js';
import { IChatService } from '../../../src/ash/workbench/services/chat/common/chatService.js';
import { LocalChatSessionUri } from '../../../src/ash/workbench/contrib/chat/common/model/chatUri.js';
import { sessionPointerDrag } from '../../../src/ash/workbench/contrib/sessions/browser/dnd.js';
import { IGitHubService } from '../../../src/ash/platform/github/common/githubService.js';
import { AccessibleViewRegistry } from '../../../src/ash/platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleViewType } from '../../../src/ash/platform/accessibility/browser/accessibleView.js';
import { HoverService, IHoverService } from '../../../src/ash/platform/hover/browser/hoverService.js';
import { setHoverDelegate } from '../../../src/ash/base/browser/ui/hover/hoverDelegate.js';

declare global {
	interface Window { ashChatInputIntegration: {
		appendCommentMedia(kind: 'video' | 'audio'): Promise<void>;
		retireContextProviders(): void;
		setWorkspaceContext(value: string): void;
		contextProviderOpens(): number;
		voiceInputState(): { starts: number; stops: number; muted: boolean; dictationCancelled: number; };
		isDictationReady(): boolean;
		setVoiceAvailable(available: boolean): void;
		openWorkspace(): Promise<unknown>;
		showVoiceIntroduction(): void;
		showDictationIntroduction(): Promise<void>;
		showSandboxApproval(): void;
		showResultReview(markdown?: string): void;
		commandExplanations(): readonly { readonly resource: string; readonly command: string; readonly aborted: boolean; }[];
		triggerInputSuggestions(): Promise<unknown>;
		completionProviderRevision(): number;
		hostCompletionRequests(): readonly { text: string; offset: number; }[];
		setInputReadOnly(readOnly: boolean): void;
		setAgent(agent: ChatInputState['selectedAgent']): void;
		showAgentHover(): void;
		agentHoverAccessibility(): { help?: string; content?: string; };
		setCatalogError(message: string | undefined): void;
		toggleNoticeFocus(): Promise<unknown>;
		noticeAccessibility(): { help?: string; content?: string; };
		dictationState(): { stops: number; errors: string[]; };
		dictationCapture(): { requests: number; activeTracks: number; activeContexts: number; };
		setDictationLevel(level: number): void;
		dictationLevelReads(): number;
		setReduceMotion(value: 'auto' | 'on' | 'off'): Promise<void>;
		emitDictation(text: string, final: boolean): void;
		finishDictation(text: string, error?: string): void;
		setInputBlocked(blocked: boolean): void;
		finishSubmission(error?: string): void;
		replaceDraftOnClear(): void;
		recoveryState(): { pending: boolean; drafts: NonNullable<Parameters<ChatInputPart['restoreDraft']>[0]>[]; };
		setRunning(running: boolean, persistent?: ChatInputState['persistent']): void;
		setHasConversation(value: boolean): void;
		setOnboardingPlaceholder(value: string | undefined): void;
		setLocale(locale: string): void;
		setInputLayout(value: 'auto' | 'stacked' | 'compact'): Promise<void>;
		setPendingRequests(messages: { text: string; id: string; revision?: number; status?: 'pending' | 'rejected' | 'paused' | 'delivering'; contextCount?: number; }[], turnId?: string): void;
		setQueueDefault(value: 'queue' | 'steer'): Promise<void>;
		queueState(): unknown;
		modelSelections(): readonly string[];
		finishModelSelection(index: number, success: boolean): void;
		switchModelSelectionInput(): void;
		setWorkingSet(threadId: string, revision: string, repositories: ChatInputState['changesRepositories']): void;
		finishPaste(): Promise<void>; dropState(): { text: string; pending: boolean; reads: readonly string[]; }; setDropSourceText(text: string): void; releaseDropRead(): void; replaceDropDraft(): void; inputSelection(): { anchor: number; active: number; }; changeTools(): void; setActiveFile(path?: string): void; setActiveDiff(original: string, modified: string, text?: string): void; setChanges(changes: ChatInputState['changes']): void; setChangesScope(scope: 'workspace' | 'conversation'): void; releaseWorkspaceChanges(changes: ChatInputState['changes']): void; workspaceChangesReads(): number; setChangesError(error: string): void; setVisible(visible: boolean): void; inputAccessibility(): string | undefined; contextAccessibility(): { help: string | undefined; content: string | undefined; }; setFooterPhase(phase: ChatInputState['phase'], error?: string): void; setContextUsage(available: boolean, capacity?: number, estimatedTokens?: number): void; setFooterStatus(visible: boolean): void; removeFooterStatus(): void; historyState(): unknown; holdNextHistoryRead(): void; releaseHistorySearch(query: string): void; addHistoryContext(): void; addDeferredContext(content: string): void; addDeferredImageContext(content: string): void; releaseReferencePreview(): void; setHistorySkill(digest: string): void; inputLinkAtCursor(): string | undefined; openInputLink(): Promise<unknown>; setSlashCommands(commands: ChatInputState['slashCommands']): void; refresh(): void; showQuestions(allowCustom?: boolean): void; answerValue(): string | undefined; showModels(): void; openModels(): void; setDescription(description: string | null): void; setModelsAvailable(available: boolean): void; modelState(): unknown; finishModelPreference(success: boolean): void; restoreProviderModels(): void; setImageCapability(capability: 'text' | 'image' | 'unknown'): void; appendToDraft(text: string): void; restoreCapturedDraft(): Promise<string | undefined>; setRetirement(retirement: ModelCatalogEntry['retirement']): void; dispose(): void; releaseFileSearch(index: number): void; releaseGitHubSearch(query: string): void; releaseContextSearch(query: string): void; releaseSymbolSearch(query: string): void; releaseInstructions(): void; changeContextSources(): void; disposeContextTerminal(): void; }; }
}

function setLocale(locale: string): void {
	const catalog = productLanguagePackCatalogs.find(candidate => candidate.locale === locale)!;
	setNlsMessages(catalog.locale, catalog.bundles);
}
const locale = new URLSearchParams(location.search).get('locale');
if (locale) setLocale(locale);
if (new URLSearchParams(location.search).has('resourceMenus')) {
	await import('../../../src/ash/workbench/contrib/files/browser/fileActions.contribution.js');
}
const resources = new DisposableStore();
setIconResolver(document, icon => getIconDefinition(icon));
setARIAContainer(document.body);
const themes = { dark: darkColorTheme, light: lightColorTheme, hcDark: highContrastDarkColorTheme, hcLight: highContrastLightColorTheme };
const themeName = new URLSearchParams(location.search).get('theme') as keyof typeof themes | null;
const theme = resources.add(new TestThemeService(themes[themeName ?? 'dark']));
resources.add(bindTestColorTheme(theme, document.body));
const services = resources.add(new InstantiationService());
const uriIdentityServices = resources.add(new TestUriIdentityServices());
services.registerInstance(IUriIdentityService, uriIdentityServices.get(IUriIdentityService));
const agentScreenshot = new URLSearchParams(location.search).has('agentScreenshot');
const compact = new URLSearchParams(location.search).has('compact');
const replyChat = new URLSearchParams(location.search).has('replyChat');
const screenshotContainer = document.querySelector('main')!;
if (agentScreenshot) screenshotContainer.classList.add('ash-sessions-window');
services.registerInstance(ILayoutService, resources.add(new BrowserLayoutService({ root: screenshotContainer })));
if (new URLSearchParams(location.search).has('gestureAncestor')) {
	const main = document.querySelector('main')!;
	resources.add(Gesture.addTarget(main));
	resources.add(addDisposableListener(main, EventType.Tap, event => { stopEvent(event); document.querySelector('output')!.textContent = 'Ancestor tap'; }));
}
let folderPickerOpened = false;
services.registerInstance(IFileDialogService, {
	showSaveDialog: async () => undefined,
	showOpenDialog: async (options: IOpenDialogOptions) => {
		if (options.canSelectFiles !== false || !options.canSelectFolders || options.availableFileSystems?.join() !== 'file') {
			throw new Error('Expected a local folder picker');
		}
		if (!folderPickerOpened) {
			folderPickerOpened = true;
			return undefined;
		}
		return [URI.file('/outside/Brief')];
	},
} as unknown as IFileDialogService);
services.registerSingleton(IWebviewService, () => services.createInstance(WebviewService));
services.registerInstance(IAppServerRemoteAgentService, {
	_serviceBrand: undefined,
	connection: undefined, connectionState: undefined,
	onDidChangeConnection: Event.None, onDidChangeConnectionState: Event.None,
	reconnect: async () => { throw new Error('This fixture has no remote connection'); },
	rollbackRuntime: async () => { throw new Error('This fixture has no remote runtime'); },
});
const historyEnabled = new URLSearchParams(location.search).has('history');
let historyEntries: MessageHistoryEntry[] = [
	{ id: '3', text: 'third input', kind: 'agent', submittedAtMs: 3 },
	{ id: '2', text: 'second input\nsecond line', kind: 'agent', submittedAtMs: 2 },
	{ id: '1', text: 'first input', kind: 'agent', submittedAtMs: 1 },
];
const historyWrites: string[] = [];
const queueEvents: unknown[] = [];
const commandExplanations: { resource: string; command: string; signal: AbortSignal | undefined; }[] = [];
const historySubmissions: { text: string; skills: unknown; }[] = [];
const historyReads: MessageHistoryQuery[] = [];
const historyWaits = new Map<string, () => void>();
let holdHistoryRead = false;
const historyData = (query: MessageHistoryQuery) => {
	const matches = historyEntries.filter(entry => (!query.before || Number(entry.id) < Number(query.before)) && entry.text.toLowerCase().includes(query.text.toLowerCase()));
	const entries = matches.slice(0, 2);
	return { entries, nextBefore: matches.length > 2 ? entries.at(-1)!.id : undefined };
};
services.registerInstance(IMessageHistoryService, historyEnabled ? {
	_serviceBrand: undefined,
	isAvailable: true,
	append: async submission => {
		historyWrites.push(submission.text);
		const entry = { ...submission, id: String(Number(historyEntries[0]?.id ?? 0) + 1), submittedAtMs: 4 };
		historyEntries.unshift(entry);
		return entry;
	},
	read: async query => {
		historyReads.push(query);
		if (holdHistoryRead || query.text.startsWith('wait')) {
			holdHistoryRead = false;
			await new Promise<void>(resolve => { historyWaits.set(query.text, resolve); });
		}
		return historyData(query);
	},
	clear: async () => { historyEntries = []; },
} : NullMessageHistoryService);
const destinations = document.createElement('output');
destinations.setAttribute('aria-label', 'Opened sources');
destinations.textContent = '[]';
document.body.append(destinations);
const recordDestination = (value: unknown): void => { destinations.textContent = JSON.stringify([...JSON.parse(destinations.textContent!), value]); };
services.registerInstance(IThemeService, theme);
services.registerInstance(IResourceIconRenderer, { _serviceBrand: undefined, onDidChangeResourceIcons: Event.None, getFileIconTheme: () => noFileIconTheme, renderFileIcon() { } });
services.registerInstance(IOpenerService, { _serviceBrand: undefined, open: async (resource, options) => { recordDestination({ resource: resource.toString(), options }); return true; } } as IOpenerService);
services.registerInstance(ICommandService, { executeCommand: async (id: string, resource?: unknown) => { if (id === 'history.showPrevious' || id === 'history.showNext' || id === 'ash.chat.input.attach' || id === AGENTS_VOICE_TOGGLE_MUTE_COMMAND_ID || id === 'workbench.action.chat.askInSideChat' || id === 'workbench.action.chat.submit' || id === 'workbench.action.chat.cancel' || id === 'workbench.action.chat.queueMessage' || id === 'workbench.action.chat.steerWithMessage' || id === 'git.getRepositoryContexts' || id === 'editor.action.openLink' || id === 'editor.action.showHover' || id === 'editor.action.selectAll' || id === 'workbench.action.chat.attachSelection' || id === 'workbench.action.screenshot.capture' || id === 'workbench.action.chat.attachScreenshot' || id === 'undo' || id === 'redo') { return CommandsRegistry.getCommand(id)!(services, resource); } recordDestination({ command: id, ...(resource !== undefined ? { resource: URI.isUri(resource) ? resource.toString() : resource } : {}) }); } } as unknown as ICommandService);
services.registerInstance(IImageResizeService, services.createInstance(ImageResizeService));
const contextKeys = resources.add(new ContextKeyService());
const draftProject = new URLSearchParams(location.search).has('draftProject');
const codeMenu = new URLSearchParams(location.search).has('codeMenu');
if (draftProject || codeMenu) IsSessionsWindowContext.bindTo(contextKeys).set(true);
services.registerInstance(IContextKeyService, contextKeys);
contextKeys.createKey('chatIsEnabled', true);
const composerHidden = resources.add(new Emitter<void>());
const composerChanged = resources.add(new Emitter<void>());
let composerVisible = true;
const composerWidget = {
	domNode: document.querySelector('main')!, get input() { return part; }, get visible() { return composerVisible; }, sessionId: 'input-session', threadId: 'input-thread',
	onDidHide: composerHidden.event, onDidChangeViewModel: composerChanged.event,
	model: { thread: { turns: [{ turnId: 'current-turn' }] }, queueRepliesByDefault: true },
	focusInput: () => part.focus(),
	startEditing: async (message: { commandId: string }) => { queueEvents.push({ kind: 'edit', id: message.commandId }); },
	cancelTranscriptProgress: () => { queueEvents.push({ kind: 'interrupt' }); return true; },
	acceptInput: ((text, options) => part.acceptInput(text, options)) satisfies IChatWidget['acceptInput'],
} as unknown as IChatWidget;
services.registerInstance(IChatWidgetService, { get lastFocusedWidget() { return composerWidget; }, getAllWidgets: () => [composerWidget], getWidgetByInputUri: (uri: URI) => part.inputUri.toString() === uri.toString() ? composerWidget : undefined } as unknown as IChatWidgetService);
if (!services.has(IActionViewItemService)) {
	const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IActionViewItemService)![1];
	services.registerSingleton(IActionViewItemService, () => services.createInstance(descriptor) as IActionViewItemService);
}
services.registerSingleton(IChatSlashCommandService, () => new ChatSlashCommandService());
services.registerSingleton(IChatSideChatService, () => new ChatSideChatService());
resources.add(services.createInstance(ChatQueuePickerRendering));
const sideChatFixture = new URLSearchParams(location.search).has('sideChat');
if (sideChatFixture) {
	resources.add(services.get(IChatSideChatService).registerProvider({
		canAskInSideChat: () => true,
		openSideChatWithSelection: async (_resource, turnId, selection) => { queueEvents.push({ kind: 'branch', turnId, text: selection.text }); },
		askInSideChat: async (resource, query, selection, options) => {
			queueEvents.push({ kind: 'sideChat', query, ...(options?.presentation && { presentation: options.presentation }) });
			if (selection) {
				commandExplanations.push({ resource: resource.toString(), command: selection.text, signal: options?.signal });
				if (new URLSearchParams(location.search).has('holdExplanation') && options?.signal) {
					await new Promise<void>(resolve => options.signal!.addEventListener('abort', () => resolve(), { once: true }));
				}
			}
		},
		observeSideChatOrigin: () => constObservable(undefined),
		revealSideChatSource: async () => { },
	}));
	resources.add(services.createInstance(SideChatSlashCommandContribution));
	resources.add(services.createInstance(BtwSlashCommandContribution));
}


services.registerSingleton(IStorageService, () => new InMemoryStorageService());
services.registerSingleton(IMenuService, () => services.createInstance(MenuService));
const footerStatusVisible = contextKeys.createKey<boolean>('test.chat.status.visible', false);
const footerStatus = new URLSearchParams(location.search).has('footerStatus')
	? resources.add(MenuRegistry.appendMenuItem(extensionMenuId('chat/input/status'), {
		command: { id: 'test.chat.status', title: 'Extension status', icon: Lxicon.chat },
		when: ContextKeyExpr.has('test.chat.status.visible'), group: 'status',
	})) : undefined;
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg=='), character => character.charCodeAt(0));
let screenshotClipboard: Uint8Array | undefined;
services.registerInstance(IClipboardService, {
	_serviceBrand: undefined,
	triggerPaste: () => undefined,
	read: async () => [],
	readFindText: async () => '',
	writeFindText: async () => { },
	readImage: async () => new URLSearchParams(location.search).has('emptyClipboard') ? new Uint8Array() : png,
	writeImage: async image => { screenshotClipboard = await image; },
	readText: async () => '', writeText: async () => { }, readResources: async () => ({ resources: [], operation: 'copy' }), writeResources: async () => { }, hasResources: async () => false,
});
let screenshotCalls = 0;
let screenshotVisibleOverlays: number[] = [];
let releaseScreenshot: (() => void) | undefined;
services.registerInstance(IHostService, {
	focus: async () => { },
	setWindowDimmed: async () => { },
	getWindows: async () => [],
	hasFocus: true, onDidChangeFocus: Event.None, restart: async () => { }, reload: async () => { }, openWindow: async () => { },
	showToast: async () => ({ supported: false, clicked: false }),
	...(new URLSearchParams(location.search).has('imageApp') ? {
		_serviceBrand: undefined,
		openImage: async () => { throw new Error('Unexpected external image open'); },
		listImageOpeningApplications: async () => [{ id: 'photos', name: 'Photos', isDefault: true, icon: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' }],
	} : { _serviceBrand: undefined }),
	async getScreenshot() {
		screenshotCalls++;
		screenshotVisibleOverlays.push([...document.querySelectorAll('dialog[open], [role="dialog"]')].filter(element => element.checkVisibility()).length);
		if (new URLSearchParams(location.search).has('holdScreenshot')) await new Promise<void>(resolve => { releaseScreenshot = resolve; });
		if (new URLSearchParams(location.search).has('cancelScreenshot')) return undefined;
		if (new URLSearchParams(location.search).has('screenshotFixture')) {
			const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 480;
			const context = canvas.getContext('2d')!;
			context.fillStyle = screenshotCalls === 1 ? '#ff0000' : '#0000ff'; context.fillRect(0, 0, 800, 480);
			context.fillStyle = '#ffff00'; context.fillRect(400, 240, 400, 240);
			const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
			return VSBuffer.wrap(new Uint8Array(await blob.arrayBuffer()));
		}
		return VSBuffer.wrap(Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/QAAADggGA8sg/+gAAAABJRU5ErkJggg=='), character => character.charCodeAt(0)));
	}
});
let toolsChanged = false;
const toolCatalogChanges = resources.add(new Emitter<void>());
const scopedTools = new URLSearchParams(location.search).has('scopedTools');
const createToolsService = (isAvailable: boolean) => createTestLanguageModelToolsService({
	isAvailable,
	onDidChangeTools: toolCatalogChanges.event,
	read: async () => {
		if (new URLSearchParams(location.search).has('toolFailure')) { throw new Error('Tool catalog failed'); }
		return {
			sourceGroups: [{ id: 'local', source: 'local', sourceId: 'directory', tools: ['read_file', toolsChanged ? 'added_tool' : 'write_file'] }, { id: 'mcp:docs', source: 'mcp', sourceId: 'docs-server', tools: ['connector_search'] }],
			tools: [
				{ name: 'read_file', description: 'Read a source document', source: 'local', sourceDetails: ['directory'], exposure: 'direct', authority: 'directoryRead' },
				{ name: toolsChanged ? 'added_tool' : 'write_file', description: toolsChanged ? 'Added source document' : 'Write a source document', source: 'local', sourceDetails: ['directory'], exposure: 'direct', authority: 'directoryWrite' },
				{ name: 'connector_search', description: 'Search external references', source: 'mcp', sourceDetails: ['docs-server'], exposure: 'deferred', authority: 'providerDefined' },
				{ name: 'internal_broker', description: 'Hidden broker', source: 'host', sourceDetails: [], exposure: 'hidden', authority: 'productService' },
			],
		};
	},
});
services.registerInstance(ISessionProviderScopeService, {
	getScope: () => ({ backendIdentity: (sessionId: string) => sessionId }),
} as unknown as ISessionProviderScopeService);
services.registerSingleton(ILanguageModelToolsService, () => createToolsService(!scopedTools && !new URLSearchParams(location.search).has('noTools')));
const instructionWaiters: (() => void)[] = [];
services.registerInstance(IInstructionService, {
	_serviceBrand: undefined,
	isAvailable: !new URLSearchParams(location.search).has('noInstructions'),
	list: async sessionId => {
		if (sessionId !== 'active-session') { throw new Error('Unexpected instruction session'); }
		if (new URLSearchParams(location.search).has('instructionFailure')) { throw new Error('Instruction catalog failed'); }
		if (new URLSearchParams(location.search).has('deferInstructions')) { await new Promise<void>(resolve => instructionWaiters.push(resolve)); }
		return [
			{ path: '/workspace/.ash/instructions/review.md', name: 'API review', description: 'Check public contracts', scope: 'directory' },
			{ path: '/home/user/.ash/instructions/style.md', name: 'Writing style', description: 'Short paragraphs', scope: 'user' },
		];
	},
});
const referenceConversations = () => [
	{ providerId: 'local', sessionId: composerWidget.sessionId!, threadId: composerWidget.threadId!, title: 'Current session' },
	{ providerId: 'local', sessionId: 'active-session', threadId: 'active-thread', title: 'Active elsewhere' },
	{ providerId: 'local', sessionId: 'previous-session', threadId: 'previous-thread', title: 'Earlier design' },
];
services.registerInstance(IChatSessionNavigationService, {
	_serviceBrand: undefined,
	createNewConversation: () => { throw new Error('Unexpected draft creation'); },
	revision: 0,
	getActiveConversation: () => ({ sessionId: 'active-session', threadId: 'active-thread' }),
	getConversations: referenceConversations,
	getConversationsForReference: referenceConversations,
	startVoiceConversation: async () => { throw new Error("Unexpected voice start"); },
	appendToActiveDraft: () => { }, captureActiveDraft: async () => undefined, openConversation: async (sessionId, threadId) => { recordDestination({ sessionId, threadId }); },
});
services.registerInstance(IChatService, {
	movePendingRequest: async (target: unknown, direction: string) => { queueEvents.push({ kind: 'move', target, direction }); },
	steerPendingRequest: async (target: unknown, turnId: string) => { queueEvents.push({ kind: 'steer', target, turnId }); },
	removePendingRequest: async (target: unknown) => { queueEvents.push({ kind: 'remove', target }); },
	sendPendingRequestImmediately: async (target: unknown) => { queueEvents.push({ kind: 'immediate', target }); },
	readThread: async () => { throw new Error('Conversation references should be sent as identities'); },
} as unknown as IChatService);
resources.add(CommandsRegistry.register('git.getRepositoryContexts', () => [{ id: 'repo', label: 'workspace', path: '/workspace', root: 'file:///workspace', head: { type: 'branch', name: 'main', objectId: 'abc' }, remotes: [{ name: 'origin', identity: { provider: 'github', host: 'github.com', owner: 'team', repository: 'alpha' } }] }]));

const githubReads = document.createElement('output');
githubReads.setAttribute('aria-label', 'GitHub reads');
githubReads.textContent = '[]';
document.body.append(githubReads);
const recordGitHubRead = (value: unknown): void => { githubReads.textContent = JSON.stringify([...JSON.parse(githubReads.textContent!), value]); };
const gitHubSearchWaiters = new Map<string, () => void>();
const gitHubContextService: Pick<IGitHubService, 'listAccounts' | 'listIssues' | 'readIssue' | 'listPullRequests' | 'readPullRequest' | 'listPullRequestFiles'> = {
	listAccounts: async () => new URLSearchParams(location.search).has('noGitHubAccount') ? [] : [{ id: 'account', login: 'developer', host: 'github.com', status: 'ready', credentialRevision: 1n }, ...(new URLSearchParams(location.search).has('multipleGitHubAccounts') ? [{ id: 'work-account', login: 'work-developer', host: 'github.company.test', status: 'ready' as const, credentialRevision: 2n }] : [])],
	listIssues: async (repository, _state, query, page, token) => {
		recordGitHubRead({ type: 'issues', repository, query, page });
		if (query && new URLSearchParams(location.search).has('deferGitHubSearch')) {
			await new Promise<void>(resolve => gitHubSearchWaiters.set(query, resolve));
			recordGitHubRead({ type: 'completed', repository, query, cancelled: token?.isCancellationRequested });
		}
		return { items: [{ number: page === 1 ? 12 : 13, title: query === 'older' ? 'Old result' : page === 1 ? 'Attachment issue' : 'Follow-up issue', state: 'open', url: '', updatedAt: '', labels: [], assignees: [] }], nextPage: page === 1 ? 2 : null, notice: '' };
	},
	readIssue: async (repository, number) => {
		recordGitHubRead({ type: 'issue', repository, number });
		return { number, title: 'Attachment issue', state: 'open', url: `https://${repository.host}/${repository.owner}/${repository.name}/issues/${number}`, body: 'Issue body', updatedAt: '', labels: [], assignees: [], comments: [{ id: 1, body: 'Issue discussion', url: '', updatedAt: '' }] };
	},
	listPullRequests: async (repository, _state, page) => {
		recordGitHubRead({ type: 'pullRequests', repository, page });
		return { items: [await gitHubContextService.readPullRequest(repository, 24)], nextPage: null };
	},
	readPullRequest: async (repository, number) => {
		recordGitHubRead({ type: 'pullRequest', repository, number });
		return { number, title: 'Picker improvement', state: 'open', url: `https://${repository.host}/${repository.owner}/${repository.name}/pull/${number}`, body: 'PR body', headBranch: 'feature', baseBranch: 'main', headCommit: 'abc123', draft: false, mergedAt: null, mergeable: true, headRepository: null, autoMerge: false };
	},
	listPullRequestFiles: async () => ({ items: [{ status: 'modified', filename: 'picker.ts', patch: '+attach context', additions: 1, deletions: 0, changes: 1, previousFilename: null }], nextPage: null, limitReached: false }),
};
services.registerInstance(IGitHubService, gitHubContextService as unknown as IGitHubService);
services.registerSingleton(IActionWidgetService, () => services.createInstance(ActionWidgetService));
services.registerInstance(IContextViewService, resources.add(agentScreenshot
	? new ContextViewService(screenshotContainer, undefined, 'leading-with-trailing-check')
	: new ContextViewService(document.body)));
services.registerInstance(IWebWorkerService, new WebWorkerService());
services.registerSingleton(IDiffProviderFactoryService, () => services.createInstance(WorkerBasedDiffProviderFactoryService));
services.registerSingleton(IDiffService, () => services.createInstance(DiffService));
services.registerSingleton(ILinkPresentationService, () => services.createInstance(LinkPresentationService));
services.registerSingleton(ISessionSummaryHoverService, () => services.createInstance(SessionSummaryHoverService));
services.registerInstance(ILabelService, { _serviceBrand: undefined, getUriLabel: resource => resource.scheme === 'file' ? resource.fsPath : resource.toString() } as ILabelService);
services.registerSingleton(IContextMenuService, () => new ContextMenuService(
	services.get(IMenuService), contextKeys,
	{ lookupKeybinding: () => undefined } as unknown as IKeybindingService,
	services.get(IContextViewService), services.get(INotificationService),
	NullTelemetryService,
));
const accessibleView = { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService;
services.registerInstance(IAccessibleViewService, accessibleView);
const modelChanged = resources.add(new Emitter<void>());
const preferenceWrites: unknown[] = [];
let selectedReasoningEffort: ModelReasoningEffort | undefined;
const modelOptions = new URLSearchParams(location.search).get('modelOptions');
const chatModelSlider = new URLSearchParams(location.search).has('chatModelSlider');
const multipleAcceleration = new URLSearchParams(location.search).get('acceleration') === 'multiple';
let holdModelPreference = new URLSearchParams(location.search).has('holdModelPreference');
let finishModelPreference: ((success: boolean) => void) | undefined;
const holdModelSelection = new URLSearchParams(location.search).has('holdModelSelection');
const modelSelections: { readonly model: string; readonly complete: (success: boolean) => void; }[] = [];
let modelSelectionGeneration = 0;
let models: readonly ModelCatalogEntry[] = [{
	model: { provider: 'openai', model: 'test-model' }, displayName: 'Test Model',
	inputModalities: new URLSearchParams(location.search).get('imageCapability') === 'text' ? ['text'] : new URLSearchParams(location.search).get('imageCapability') === 'image' ? ['text', 'image'] : null,
	longContext: false, contextWindow: 272_000, defaultContextWindow: 272_000, maximumContextWindow: 872_000,
	description: 'A model for everyday tasks',
	supportedReasoningEfforts: [{ effort: 'low', description: 'Fast responses with lighter reasoning' }, { effort: 'high', description: 'Greater reasoning depth for complex problems' }],
	defaultReasoningEffort: new URLSearchParams(location.search).has('omitEffortDefault') ? undefined : 'low',
	selectedAcceleration: null, accelerationOptions: [{ id: 'priority', name: 'Fast', description: 'Faster responses, increased usage' }, ...(multipleAcceleration ? [{ id: 'ultrafast', name: 'Ultra Fast', description: 'Priority processing, increased usage' }] : [])],
}];
if (modelOptions === 'effort' || modelOptions === 'none') {
	models = models.map(entry => ({ ...entry, longContext: null }));
}
if (modelOptions === 'context' || modelOptions === 'none') {
	models = models.map(entry => ({ ...entry, supportedReasoningEfforts: [] }));
}
if (modelOptions === 'effort' || modelOptions === 'context' || modelOptions === 'none') {
	models = models.map(entry => ({ ...entry, accelerationOptions: [], selectedAcceleration: null }));
}
if (chatModelSlider) {
	const builtin = {
		...models[0],
		source: { providerId: 'openai', connectionId: 'openai', metadata: 'providerSeed' },
		supportedReasoningEfforts: [...models[0].supportedReasoningEfforts ?? [], { effort: 'extraHigh' }],
		ultra: false, ultraDescription: 'Provider Ultra',
	} satisfies ModelCatalogEntry;
	models = [
		builtin,
		{ ...builtin, model: { provider: 'openai', model: 'standard' }, displayName: 'Standard model', accelerationOptions: [], ultra: undefined },
		{ ...builtin, model: { provider: 'custom-fixture', model: 'custom' }, displayName: 'Custom model', source: { providerId: 'custom-fixture', connectionId: 'custom-fixture', metadata: 'providerLive' } },
		{ ...builtin, model: { provider: 'anthropic', model: 'claude-fixture' }, displayName: 'Claude Opus 5.5', source: { providerId: 'anthropic', connectionId: 'anthropic', metadata: 'providerSeed' }, accelerationOptions: [] },
	];
}
if (new URLSearchParams(location.search).get('modelSet') === 'multiple') {
	models = [...models, { ...models[0], model: { provider: 'openai', model: 'extended-model' }, displayName: 'Extended model with a longer display name for coding' }];
}
if (new URLSearchParams(location.search).get('modelSet') === 'providers') {
	models = [...models, ...[
		['anthropic', 'claude-fixture', 'Claude fixture'], ['google', 'gemini-fixture', 'Gemini fixture'],
		['deepseek', 'ds-fixture', 'DeepSeek fixture'], ['qwen', 'qwen-fixture', 'Qwen fixture'],
		['private-endpoint', 'custom-fixture', 'Custom fixture'],
	].map(([provider, model, displayName]) => ({
		...models[0], model: { provider, model }, displayName,
		...(provider === 'google' || provider === 'deepseek' ? { supportedReasoningEfforts: [], longContext: null, accelerationOptions: [], selectedAcceleration: null } : {}),
	}))];
}
const unavailableProvider = new URLSearchParams(location.search).has('unavailableProvider');
const unavailableProviderModels = unavailableProvider ? models.filter(entry => entry.model.provider === 'private-endpoint') : [];
if (unavailableProvider) {
	models = models.filter(entry => entry.model.provider !== 'private-endpoint');
}
let hiddenModels: readonly ModelCatalogEntry[] | undefined;
let selectedModel: ModelRef = models.find(entry => entry.model.provider === new URLSearchParams(location.search).get('initialProvider'))?.model ?? models[0].model;
const hiddenSelectedModel = new URLSearchParams(location.search).has('hideSelectedModel') ? models.find(entry => entry.model === selectedModel) : undefined;
if (hiddenSelectedModel) {
	models = models.filter(entry => entry !== hiddenSelectedModel);
}
let automatic = false;
services.registerInstance(ILanguageModelsService, {
	_serviceBrand: undefined,
	readApprovalReviewModel: async () => ({ type: 'automatic' }),
	setApprovalReviewModel: async () => { },
	onDidChangeModels: modelChanged.event,
	setModelPreferences: async (model, update) => {
		if (holdModelPreference) {
			holdModelPreference = false;
			const success = await new Promise<boolean>(resolve => { finishModelPreference = resolve; });
			finishModelPreference = undefined;
			if (!success) { throw new Error('Preference write failed'); }
		}
		if (new URLSearchParams(location.search).has('modelPreferenceFailure')) { throw new Error('Preference write failed'); }
		preferenceWrites.push({ model, update });
		models = models.map(entry => entry.model.provider === model.provider && entry.model.model === model.model ? {
			...entry,
			selectedAcceleration: update.acceleration !== undefined ? update.acceleration : entry.selectedAcceleration,
			longContext: update.longContext ?? entry.longContext,
			ultra: update.ultra ?? entry.ultra,
			reasoningEffortOverride: model.provider === 'openai' && update.ultra !== undefined
				? update.ultra ? 'extraHigh' : undefined
				: entry.reasoningEffortOverride,
			contextWindow: update.longContext === undefined ? entry.contextWindow : update.longContext ? entry.maximumContextWindow : entry.defaultContextWindow,
		} : entry);
		renderModels();
		modelChanged.fire();
	},
	listModels: async () => models,
	getDefaultNewChatModel: () => undefined,
	rememberSelectedModel: async () => { },
	readModelAvailability: async () => ({ selected: 'unknown', configuredDefault: null, defaultAvailability: 'unknown' }),
	readModelDefaults: async () => ({ codeReviewModel: null, commitMessageModel: null, commitMessageEnabled: false, revision: 1, model: null, reasoningEffort: null }),
	saveReasoningEffort: async () => { },
	listModelCatalog: async () => models,
	listCustomModelProviders: async () => [],
	removeCustomModelProvider: async () => { },
	saveCustomModelProvider: async () => { },
	testProviderConnection: async () => ({ type: 'passed', modelIds: [] }),
	runModelDiagnostics: async () => undefined,
	testProviderModel: async () => ({ type: 'passed' }),
	readProviderSubscriptionQuota: async () => ({ plan: null, membershipStatus: null, monthly: null, renewal: null, limits: [] }),
	setProviderSubscriptionReuse: async () => { },
	listModelProviders: async () => [{ connection: 'private-endpoint', provider: 'custom', displayName: 'Team endpoint',
		access: 'apiKey', active: !unavailableProvider, configured: true, ready: !unavailableProvider, apiKeyPolicy: 'required', apiKeyConfigured: !unavailableProvider }],
	setModelProviderApiKey: async () => { },
	removeModelProviderApiKey: async () => { },
	listAdvisorModels: async () => [],
	refreshModels: async () => [],
	isModelVisible: () => true,
	setModelVisible: async () => { },
	discoverProviderModels: async () => [],
} satisfies ILanguageModelsService);
services.registerInstance(IConfigurationService, resources.add(new InMemoryConfigurationService()));
const voiceFixture = new URLSearchParams(location.search).has('voiceInput');
const voiceChanges = resources.add(new Emitter<void>());
let voiceState: AgentVoiceSessionState | undefined;
let voiceAvailable = voiceFixture;
let voiceStarts = 0;
let voiceStops = 0;
let dictationCancelled = 0;
const voice: IAgentVoiceService = {
	_serviceBrand: undefined,
	get isAvailable() { return voiceAvailable; }, get state() { return voiceState; },
	onDidChange: voiceChanges.event, onDidRequestTask: Event.None,
	getOptions: async () => [],
	start: async source => {
		voiceStarts++;
		voiceState = { ...source, resourceId: 'voice-input', state: 'connected', mediaEpoch: voiceStarts, sequence: 1, inputSequence: 0, inputMode: 'openMic', muted: false, listening: true, usageMilliseconds: 0 };
		voiceChanges.fire();
		return voiceState;
	},
	stop: async () => {
		voiceStops++;
		if (new URLSearchParams(location.search).has('hideOnVoiceStop')) part.setVisible(false);
		if (voiceState) voiceState = { ...voiceState, state: 'ended', listening: false };
		voiceChanges.fire();
	},
	interrupt: async () => { }, rejectTask: async () => { }, setInputMode: async () => { }, pttDown: async () => { }, pttUp: async () => { },
	setMuted: async muted => { if (voiceState) voiceState = { ...voiceState, muted, listening: !muted }; voiceChanges.fire(); },
};
if (voiceFixture) services.registerInstance(IAgentVoiceService, voice);
let dictationStops = 0;
let emitDictation: ((text: string, final: boolean) => void) | undefined;
let finishDictation: ((result: { text: string; error?: string; }) => void) | undefined;
const dictationFixture = new URLSearchParams(location.search).has('dictation');
const dictationConnecting = new URLSearchParams(location.search).has('dictationConnecting');
const dictationAudio = dictationFixture ? resources.add(installTestDictationAudio(window)) : undefined;
if (dictationFixture) {
	await services.get(IConfigurationService).updateValue('dictation.backend', 'cloud');
}
services.registerInstance(IVoiceCodeTranscriptionBackendService, dictationFixture ? createTestDictationBackend(resources, {
	getOptions: async () => ({ inputDevices: [], languages: ['en', 'zh'] }),
	start: async (_options, transcript) => {
		if (dictationConnecting) await new Promise<void>(() => { });
		emitDictation = transcript;
		return {
			stop: async () => {
				dictationStops++;
				const result = await new Promise<{ text: string; error?: string; }>(resolve => { finishDictation = resolve; });
				if (result.error) throw new Error(result.error);
				transcript(result.text, true);
			},
			cancel: async () => { dictationCancelled++; finishDictation?.({ text: '' }); },
		};
	},
}) : NullVoiceCodeTranscriptionBackendService);
services.registerSingleton(IImageEditorService, () => services.createInstance(BrowserImageEditorService));
services.registerSingleton(IScreenshotToolService, () => services.createInstance(ScreenshotToolService));
services.registerSingleton(ISpeechService, () => services.createInstance(SpeechService));
if (!services.has(IChatSpeechToTextService)) services.registerSingleton(IChatSpeechToTextService, () => services.createInstance(ChatSpeechToTextService));
const notifications = resources.add(new TestNotificationService());
services.registerInstance(INotificationService, notifications);
const quickInput = resources.add(new TestQuickInputService({ instantiationService: services, container: document.body }));
services.registerInstance(IQuickInputService, quickInput);
services.registerInstance(IHistoryService, { _serviceBrand: undefined, getHistory: () => [{ resource: URI.file('/workspace/closed.ts') }], remove() { }, goBack: async () => { }, goForward: async () => { }, reopenLastClosedEditor: async () => { } } satisfies IHistoryService);
const openedEditors = document.createElement('output');
openedEditors.setAttribute('aria-label', 'Opened editor count');
openedEditors.textContent = '0';
const savedContentEditors = document.createElement('output');
savedContentEditors.setAttribute('aria-label', 'Opened saved content');
savedContentEditors.textContent = '[]';
document.body.append(savedContentEditors);
document.body.append(openedEditors);
const activeEditorChanged = resources.add(new Emitter<void>());
let activeEditor: IResourceEditorInput | undefined;
services.registerInstance(IEditorService, {
	...emptyEditorServiceState,
	onDidActiveEditorChange: activeEditorChanged.event,
	get activeEditor() { return activeEditor; },
	openEditor: async (input, options) => {
		openedEditors.textContent = String(Number(openedEditors.textContent) + 1);
		savedContentEditors.textContent = JSON.stringify([...JSON.parse(savedContentEditors.textContent!), { resource: input.resource.toString(), label: input.label, text: input.initialText, readOnly: input.readOnly, pinned: options?.pinned }]);
	},
	focusActiveEditor() { },
} satisfies IEditorService);
registerTestVoiceInputServices(services);
const contextPicks = services.get(IChatContextPickService);
const providedContexts = services.get(IChatContextService);
let providerOpens = 0;
if (new URLSearchParams(location.search).has('contextProviders')) {
	providedContexts.setExecuteCommandCallback(async () => { providerOpens++; });
	providedContexts.setChatContextProvider('fixture-records', { title: 'Extension records', icon: Lxicon.file });
	providedContexts.registerChatExplicitContextProvider('fixture-records', {
		provideChatContext: async () => [{
			handle: 901, label: 'Extension record', command: { id: 'fixture.open' }, tooltip: { value: '**Extension source**' },
			iconPath: {
				light: URI.parse('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="black"/></svg>')),
				dark: URI.parse('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="white"/></svg>')),
			},
		}],
		resolveChatContext: async item => ({ ...item, value: 'Captured extension record' }),
	});
	providedContexts.registerChatWorkspaceContextProvider('fixture-workspace', { provideWorkspaceChatContext: async () => [] });
	providedContexts.updateWorkspaceContextItems('fixture-workspace', [{ handle: 902, label: 'Workspace branch', value: 'branch-at-start' }]);
	providedContexts.registerChatResourceContextProvider('fixture-resource', { uri: { pattern: '**/provided.ctx' } }, {
		provideChatContext: async resource => ({ handle: 903, resourceUri: resource, label: 'Provided document' }),
		resolveChatContext: async item => ({ ...item, value: 'Captured extension document' }),
	});
}
const contextSearchWaiters = new Map<string, () => void>();
resources.add(toDisposable(() => { for (const release of contextSearchWaiters.values()) release(); contextSearchWaiters.clear(); }));
resources.add(contextPicks.registerChatContextItem({
	type: 'pickerPick', label: 'Test source', icon: Lxicon.file, isEnabled: () => true,
	asPicker: () => ({
		placeholder: 'Select Test source', picks: picksWithPromiseFn(async query => {
			if (query === 'error') { throw new Error('Context source failed'); }
			const controlledSearch = new URLSearchParams(location.search).has('deferContextSearch');
			if (controlledSearch && query === 'pending') await new Promise<void>(resolve => contextSearchWaiters.set(query, resolve));
			const name = controlledSearch && query ? `Source context: ${query}` : 'Source context';
			const content = controlledSearch && query ? `Registered context content: ${query}` : 'Registered context content';
			return [{ label: name, asAttachment: () => ({ id: 'source', kind: 'source', name, resolve: async () => ({ name, content }) }) }];
		})
	}),
}));
const hasContextSources = new URLSearchParams(location.search).has('contextSources');
const languageFeatures = resources.add(new LanguageFeaturesService());
services.registerInstance(ILanguageFeaturesService, languageFeatures);
const symbolWaiters = new Map<string, () => void>();
const symbolReads = document.createElement('output');
symbolReads.setAttribute('aria-label', 'Symbol reads');
symbolReads.textContent = '[]';
document.body.append(symbolReads);
let symbolSource = 'before\nfunction attach() {\n  return 42;\n}\nafter';
let terminalSource = 'context terminal ready';
let searchSnapshot: { query: string; content: string; matchCount: number; } | undefined = hasContextSources ? { query: 'needle', content: '# Search: needle\n# File: file:///workspace/main.ts\n  2:1-2:7: needle', matchCount: 1 } : undefined;
const reportShellHistory = new URLSearchParams(location.search).has('shellHistory');
const disableCommandStorage = new URLSearchParams(location.search).has('disableCommandStorage');
const terminalInstance: ITerminalInstance = {
	async sendPath() { throw new Error('Chat fixture does not send host paths'); },
	async refreshProperty() { throw new Error('Screen-only fixture has no process properties'); },
	async serializeState() { throw new Error('Screen-only fixture has no process checkpoint'); },
	...Disposable.None, id: 'context-shell', instanceId: 1, dirId: 'workspace', processId: 1, initialCwd: '/workspace', cwd: new URLSearchParams(location.search).get('terminalCwd') ?? undefined, title: 'Shell',
	...(reportShellHistory ? {
		shellIntegration: {
			commandDetection: true, cwdDetection: true, hasRichCommandDetection: true, commandStorageDisabled: disableCommandStorage,
			commands: disableCommandStorage ? [] : [
				{ commandId: 'first', status: 'succeeded' as const, exitCode: 0, command: 'echo 中文; "quoted"', isTrusted: true, cwd: '/workspace' },
				{ commandId: 'second', status: 'failed' as const, exitCode: 9, command: 'unverified\ncommand', isTrusted: false, cwd: '/workspace/current' },
			],
		}
	} : {}),
	profile: { profileId: 'shell', title: 'Shell', isDefault: true }, state: 'running', exitCode: undefined,
	onDidWriteData: Event.None, onDidExit: Event.None, onDidChangeCommandStatus: Event.None, onDidChangeState: Event.None,
	start: () => { }, clearBuffer: () => terminalScreen?.clearBuffer(), reuseTerminal: async () => { throw new Error('Screen-only fixture has no process to reuse'); },
	xterm: undefined, xtermReadyPromise: Promise.resolve(undefined), getContribution: () => null, attachToElement: () => { }, detachFromElement: () => { }, setAutoReplies: async () => { }, sendSignal: async () => { }, sendText: async () => { }, processBinary: async () => { }, resize: () => { }, close: async () => { },
};
const root = URI.file('/workspace');
services.registerInstance(IWorkspaceContextService, resources.add(new TestWorkspaceService({ id: 'workspace', folders: [{ id: 'workspace', index: 0, uri: root, name: 'workspace' }] })));
const terminalHost = document.createElement('div');
document.body.append(terminalHost);
services.registerInstance(IAccessibilitySignalService, { _serviceBrand: undefined, playSignal: async () => { }, playSignalLoop: () => Disposable.None });
if (hasContextSources) services.registerInstance(ITerminalConfigurationService, resources.add(services.createInstance(TerminalConfigurationService)));
if (hasContextSources) {
	services.registerInstance(ILoggerService, resources.add(new NullLoggerService()));
	services.registerSingleton(ITerminalLogService, () => services.createInstance(TerminalLogService));
}
if (hasContextSources) services.registerInstance(IHoverService, resources.add(new HoverService(services.get(IConfigurationService), services.get(IContextViewService), { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu: () => { }, hideContextMenu: () => { } })));
const terminalScreen = hasContextSources ? resources.add(services.createInstance(XtermTerminal, terminalHost, terminalInstance)) : undefined;
terminalScreen?.write(`\x1b[32m${terminalSource}\x1b[0m\r\n`);
const terminalInstances = hasContextSources ? [terminalInstance] : [];
services.registerInstance(ITerminalService, { instances: terminalInstances } as unknown as ITerminalService);
services.registerInstance(IViewsService, {
	openView: async (id: string) => id === CHAT_VIEW_ID ? part : undefined,
	getViewWithId: (id: string) => id === TERMINAL_VIEW_ID && terminalScreen ? { getTerminalOutput: (_instance: ITerminalInstance, limit: number, signal: AbortSignal) => terminalScreen.getBufferText(limit, signal) } : id === SEARCH_VIEW_ID && hasContextSources ? { getSearchResultSnapshot: () => searchSnapshot } : null,
} as unknown as IViewsService);
const edited = URI.file('/workspace/edited.ts');
if (hasContextSources) resources.add(languageFeatures.workspaceSymbolProvider.register('*', {
	provideWorkspaceSymbols: (query, token) => withAbortSignal(token, async signal => {
		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(symbolSource));
		const revision = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
		if (query && new URLSearchParams(location.search).has('deferSymbolSearch')) await new Promise<void>(resolve => symbolWaiters.set(query, resolve));
		symbolReads.textContent = JSON.stringify([...JSON.parse(symbolReads.textContent!), { query, aborted: signal.aborted }]);
		return [{
			name: query || 'attach', kind: SymbolKind.Function, location: { uri: URI.file('/workspace/symbol.ts'), range: new Range(2, 10, 2, 16) },
			data: { source: 'workspaceSymbol', sourceRevision: new URLSearchParams(location.search).has('staleSymbol') ? 'sha256:stale' : `sha256:${revision}`, declarationRange: new Range(2, 1, 4, 2) },
		}];
	}),
}));
let contextEditorInputs: IResourceEditorInput[] = new URLSearchParams(location.search).has('openImageEditor')
	? [{ resource: URI.parse('git-image:/index/picture.PNG'), initialBytes: png, contentType: 'image/png', readOnly: true }]
	: [{ resource: edited, ...(new URLSearchParams(location.search).has('readonlyEditorSnapshot') ? { readOnly: true, initialText: 'Displayed readonly editor version' } : {}) }];
if (new URLSearchParams(location.search).has('contextProviders')) contextEditorInputs = [{ resource: URI.file('/workspace/provided.ctx') }];
services.registerInstance(IEditorGroupsService, { groups: [{ inputs: contextEditorInputs }] } as unknown as IEditorGroupsService);
services.registerInstance(IWorkingCopyService, { get: (resource: URI) => resource.path === '/workspace/symbol.ts' ? [{ backupKind: 'text', backup: () => symbolSource }] : resource.path === edited.path ? [{ backupKind: 'text', isDirty: true, backup: () => 'Unsaved editor text' }] : [] } as unknown as IWorkingCopyService);
const fileSearchWaiters = new Map<number, () => void>();
let fileSearchReads = 0;
let fileSearchCompleted = 0;
const searchReads = document.createElement('output');
searchReads.setAttribute('aria-label', 'File search reads');
const searchCompleted = document.createElement('output');
searchCompleted.setAttribute('aria-label', 'Completed file search reads');
document.body.append(searchReads, searchCompleted);
const dropSources = new URLSearchParams(location.search).has('dropSources');
let dropSourceText = 'first captured line\nsecond captured line\nthird captured line';
let finishDropRead: (() => void) | undefined;
const dropReads: string[] = [];
resources.add(toDisposable(() => finishDropRead?.()));
services.registerInstance(IFileService, {
	hasProvider: () => true,
	onDidChangeFileSystemProviderRegistrations: Event.None,
	onDidChangeFiles: Event.None,
	watch: () => Disposable.None,
	readDirectory: async (resource: URI) => {
		if (dropSources && resource.path === '/workspace/drop-folder') {
			return [{ resource: URI.file('/workspace/drop-folder/child.ts'), name: 'child.ts', kind: FileKind.File }];
		}
		if (resource.path === '/workspace' && new URLSearchParams(location.search).has('deferFileSearch')) {
			searchReads.textContent = String(++fileSearchReads);
			await new Promise<void>(resolve => fileSearchWaiters.set(fileSearchReads, resolve));
			searchCompleted.textContent = String(++fileSearchCompleted);
		}
		return resource.path === '/workspace' ? [
			{ resource: URI.file('/workspace/src'), name: 'src', kind: FileKind.Directory },
			{ resource: URI.file('/workspace/brief.txt'), name: 'brief.txt', kind: FileKind.File },
			...(new URLSearchParams(location.search).has('completionSources') ? [
				{ resource: URI.file('/workspace/drop-pending.ts'), name: 'drop-pending.ts', kind: FileKind.File },
				{ resource: URI.file('/workspace/drop-missing.ts'), name: 'drop-missing.ts', kind: FileKind.File },
			] : []),
			...(dropSources ? [{ resource: URI.file('/workspace/drop-folder'), name: 'drop-folder', kind: FileKind.Directory }] : []),
			...(new URLSearchParams(location.search).has('workspaceImage') ? [{ resource: URI.file('/workspace/picture.PNG'), name: 'picture.PNG', kind: FileKind.File }] : []),
		] : [{ resource: URI.file('/workspace/src/nested.txt'), name: 'nested.txt', kind: FileKind.File }];
	},
	stat: async (resource: URI) => ({ resource, kind: dropSources && ['/workspace/drop-folder', '/workspace/drop-folder.PNG'].includes(resource.path) ? FileKind.Directory : FileKind.File, sizeBytes: png.length, readonly: false, modifiedAtMillis: undefined }),
	readFileBytes: async (resource: URI) => {
		if (dropSources) dropReads.push(`bytes:${resource.toString()}`);
		return { resource, bytes: png, revision: '1' };
	},
	readFile: async (resource: URI) => {
		if (!dropSources) return { resource, content: 'Workspace file content', revision: '1' };
		dropReads.push(resource.toString());
		if (resource.path === '/workspace/drop-missing.ts') throw new Error('Missing dropped source');
		const content = dropSourceText;
		if (resource.path === '/workspace/drop-pending.ts') await new Promise<void>(resolve => { finishDropRead = resolve; });
		return { resource, content, revision: '1' };
	},
} as unknown as IFileService);
services.registerInstance(IFileSearchService, resources.add(services.createInstance(BrowserFileSearchService)));
// Deterministic host boundary for composer admission tests. Catalog/search semantics
// are exercised through the real Rust request in the Desktop smoke suite.
const hostInputCompletions = new URLSearchParams(location.search).has('hostInputCompletions');
const hostCompletionRequests: { text: string; offset: number; }[] = [];
services.registerInstance(IAgentHostInputCompletionService, {
	_serviceBrand: undefined,
	onDidChangeConnection: Event.None, getTriggerCharacters: () => hostInputCompletions ? ['@', '#'] : [],
	complete: async (request, signal) => {
		if (!hostInputCompletions) return [];
		hostCompletionRequests.push({ text: request.text, offset: request.offset });
		const token = /(?:^|\s)([@#])([^\s]*)$/u.exec(request.text.slice(0, request.offset));
		if (!token) return [];
		const query = token[2]!.replace(/^(file|folder):/u, '');
		const start = request.offset - token[2]!.length - 1;
		const end = request.offset + request.text.slice(request.offset).search(/\s|$/u);
		const items: AgentHostInputCompletionItem[] = [];
		for (const directory of request.directories) {
			const add = (resource: URI, path: string, isDirectory: boolean) => items.push({ label: `${token[1]}${path}${isDirectory ? '/' : ''}`, insertText: `${token[1]}${path} `, start, end, preselect: items.length === 0, value: { kind: 'resource', resource, isDirectory } });
			if (!token[2]!.startsWith('folder:')) {
				const result = await services.get(IFileSearchService).fuzzy(directory, { query, maxResults: 50 }, signal);
				for (const file of result.matches) add(file.resource, file.path, false);
			}
			for (const entry of await services.get(IFileService).readDirectory(directory.resource)) {
				if (entry.kind === FileKind.Directory && entry.name.startsWith(query)) add(entry.resource, entry.name, true);
			}
		}
		return items;
	},
});
// Attachment Quick Access uses the same file-query owner as Search. This fixture
// has no shared file models or content query scenario.
services.registerInstance(IContentSearchService, { _serviceBrand: undefined, search: async () => { throw new Error('Chat context fixture does not run content searches'); } });
services.registerInstance(IFileTextModelService, {
	_serviceBrand: undefined,
	...Disposable.None,
	onDidChangeEncoding: Event.None, onModelAdded: Event.None, onModelRemoved: Event.None, onModelLanguageChanged: Event.None,
	onDidRequestLanguageFeatures: Event.None,
	getEncodingSupport: () => undefined, getModel: () => null, getModels: () => [], getModelsRequestingLanguageFeatures: () => [], hasPendingSaveRecovery: () => false,
	addSaveParticipant: () => Disposable.None, addSaveCompletionParticipant: () => Disposable.None,
	waitForSaveRecovery: async () => { }, refresh: async () => { },
	acquire: async () => { throw new Error('Chat context fixture has no shared file models'); },
});
services.registerInstance(ISearchService, resources.add(services.createInstance(SearchService)));
registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
services.registerSingleton(IChatSessionsService, () => services.createInstance(ChatSessionsService));
// Install one instance per fixture window before page load, without waiting for an idle callback.
resources.add(services.createInstance(AgentHostInputCompletions));
resources.add(services.createInstance(AgentHostQuestionAnswerCompletions));
services.registerInstance(IPathService, services.createInstance(BrowserPathService));

const submission = document.createElement('output');
submission.setAttribute('aria-label', 'Submission');
document.body.append(submission);
const errorOutput = document.createElement('output');
errorOutput.setAttribute('aria-label', 'Context error');
document.body.append(errorOutput);
resources.add(notifications.model.onDidAdd(item => { errorOutput.textContent = item.message; }));

if (new URLSearchParams(location.search).has('contextHover') || new URLSearchParams(location.search).has('inlineCode')) {
	const hover = services.has(IHoverService) ? services.get(IHoverService) : resources.add(new HoverService(services.get(IConfigurationService), services.get(IContextViewService), {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom',
		showContextMenu: () => { }, hideContextMenu: () => { }, onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
	}));
	resources.add(setHoverDelegate(hover));
	if (!services.has(IHoverService)) services.registerInstance(IHoverService, hover);
}

let workspaceChangesReads = 0;
let releaseWorkspaceChanges: ((changes: ChatInputState['changes']) => void) | undefined;
let holdNextSubmission = new URLSearchParams(location.search).has('holdSubmission');
let finishSubmission: ((error?: string) => void) | undefined;
const cowork = ['cowork', 'project'].includes(new URLSearchParams(location.search).get('surface') ?? '');
const delegate: ChatInputDelegate = {
	supportsInlineFollowUps: sideChatFixture,
	voiceConversation: voiceFixture ? {
		get isAvailable() { return voiceAvailable; },
		get isActive() { return voiceState?.state === 'connected' || voiceState?.state === 'connecting'; },
		get isConnecting() { return voiceState?.state === 'connecting'; },
		get isConnected() { return voiceState?.state === 'connected'; },
		toggle: async () => {
			if (voiceState?.state === 'connected' || voiceState?.state === 'connecting') await voice.stop();
			else await voice.start({ sessionId: 'session', threadId: 'thread' }, { connectionId: 'test', modelId: 'test' });
		},
		interrupt: () => voice.interrupt(),
	} : undefined,
	send: async (_text, _skills, contexts, options) => {
		queueEvents.push({ kind: 'send', text: _text, queue: options?.queue, ...(options?.deepSearch && { deepSearch: true }) });
		historySubmissions.push({ text: _text, skills: _skills });
		submission.textContent = JSON.stringify(await Promise.all((contexts ?? []).map(context => context.resolve())));
		if (holdNextSubmission) {
			holdNextSubmission = false;
			await new Promise<void>((resolve, reject) => {
				finishSubmission = error => {
					finishSubmission = undefined;
					if (error) reject(new Error(error));
					else resolve();
				};
			});
		}
		if (new URLSearchParams(location.search).has('sendFailure')) { throw new Error('Send failed'); }
	}, executeCommand: async invocation => { recordDestination({ command: invocation.commandId }); }, ...(cowork ? {} : { executeServerCommand: async () => { } }), interrupt: async () => { queueEvents.push({ kind: 'interrupt' }); },
	openChanges: async (revision, file) => { recordDestination(file ? { revision, file } : { changes: true }); },
	readWorkspaceChanges: async () => { workspaceChangesReads++; return new Promise(resolve => { releaseWorkspaceChanges = resolve; }); },
	selectModel: async model => {
		if (holdModelSelection) {
			const generation = modelSelectionGeneration;
			const success = await new Promise<boolean>(complete => modelSelections.push({ model: model.model, complete }));
			if (!success) throw new Error('Model selection failed');
			if (generation !== modelSelectionGeneration) return;
		}
		selectedModel = model;
		automatic = false;
		renderModels();
	}, selectReasoningEffort: async effort => {
		selectedReasoningEffort = effort;
		renderModels();
	}, selectAutomaticModel: async () => {
		automatic = true;
		renderModels();
	},
	listAgents: async () => [], selectAgent: () => { }, selectApprovalMode: async approvalMode => { state = { ...state, approvalMode, interaction: undefined }; part.render(state); recordDestination({ approvalMode }); },
	openModelSettings: async () => { recordDestination({ settings: 'models' }); },
	resolveInteraction: async response => { if (response.type === 'approval' || response.type === 'toolResultReview') document.querySelector('output')!.textContent = response.response.decision; else if (response.type === 'permissions' || response.type === 'userInput') document.querySelector('output')!.textContent = JSON.stringify(response.response); },
};
const inlineCode = new URLSearchParams(location.search).has('inlineCode');
const sessionsComposer = agentScreenshot && compact && inlineCode;
const conversationDrop = new URLSearchParams(location.search).has('conversationDrop');
if (conversationDrop) {
	const row = document.createElement('div');
	row.id = 'conversation-drop-source';
	row.textContent = 'Earlier design';
	document.querySelector('main')!.before(row);
	resources.add(sessionPointerDrag.registerSource(row, () => ({
		handle: row,
		data: LocalChatSessionUri.forSession('previous-session', 'previous-thread'),
		onDragStart: () => ({}),
	})));
}
if (historyEnabled) {
	services.registerInstance(IUserDataProfileService, new UserDataProfileService());
	resources.add(services.createInstance(WorkbenchKeybindingService, {
		ownerDocument: document, commandService: services.get(ICommandService), contextKeyService: contextKeys,
		keyboardLayoutService: resources.add(new BrowserKeyboardLayoutService({ navigator })),
		canDispatchCommand: (id: string) => id.startsWith('history.'),
	}));
}
registerCodeEditorServices(services);
resources.add(services.createInstance(ChatInputSessionLinkProvider));
resources.add(services.createInstance(ChatReferenceAttachmentWidgetContribution));
resources.add(languageFeatures.documentPasteEditProvider.register({ scheme: '*', hasAccessToAllModels: true }, services.createInstance(CopyTextProvider)));
if (inlineCode || new URLSearchParams(location.search).has('screenshotFixture')) {
	const chatEnabled = !new URLSearchParams(location.search).has('disableAI');
	ChatContextKeys.enabled.bindTo(services.get(IContextKeyService)).set(chatEnabled);
	resources.add(registerChatContextActions());
	resources.add(registerChatScreenshotActions(services.get(IImageEditorService), services.get(ICommandService), () => chatEnabled));
}
let inlineEditor: ChatInputEditor | undefined;
const editorProvider = inlineCode ? {
	create: (options: Parameters<typeof ChatInputEditors.create>[0]) => inlineEditor = services.createInstance(ChatInputEditor, sessionsComposer
		? { ...options, height: SESSIONS_CHAT_INPUT_HEIGHT, expandedMinLines: SESSIONS_CHAT_INPUT_EXPANDED_LINES }
		: options),
} : ChatInputEditors;
const imageEditorFixture = new URLSearchParams(location.search).has('screenshotFixture') ? await startImageEditorFixture(services, resources) : undefined;

const workspaceChanged = resources.add(new Emitter<IWorkspacePickerItem | undefined>());
let selectedWorkspace: IWorkspacePickerItem | undefined;
const workspaceChoices = [{ uri: URI.file('/fixture/workspace'), label: 'Fixture workspace', isFolder: true }];
let part!: ChatInputPart;
const inputServices = scopedTools ? resources.add(services.createChild()) : services;
if (scopedTools) inputServices.registerSingleton(ILanguageModelToolsService, () => createToolsService(true));
part = resources.add(inputServices.createInstance(ChatInputPart, document.querySelector('main')!, delegate, services.get(IContextMenuService), services.get(IContextViewService), accessibleView, notifications, editorProvider, [], {
	layout: compact ? 'compact' : undefined,
	layoutPreference: sessionsComposer ? observeSessionsChatInputLayout(services.get(IConfigurationService)) : undefined,
	agentWindowControls: agentScreenshot && compact,
	replyOnly: replyChat || undefined,
	replySideChat: replyChat || undefined,
	attachMenuHost: draftProject ? { mode: 'chat' } : codeMenu ? { mode: 'code' } : undefined,
	renderCompactControls: draftProject ? (hosts: ChatInputControlHosts) => {
		inputServices.registerInstance(IProjectService, createDisconnectedRendererApi().projects);
		inputServices.registerInstance(IProjectsViewService, {
			_serviceBrand: undefined,
			state: constObservable<ProjectsState>({
				scope: 'chat',
				projects: [{ id: 'notes', name: 'Notes', revision: 1, archived: false, sessionCount: 0 }],
				selectedId: undefined, selected: undefined, sortOrder: 'updated', hasLoaded: true, loading: false, busy: false, message: undefined,
			}),
		} as IProjectsViewService);
		const state = observableValue<ChatDraftProjectPickerState>('draft', { identity: 'draft', enabled: true });
		return inputServices.createInstance(ChatDraftProjectPicker, hosts.contextKeyService, constObservable(true), {
			state,
			setProject(project) {
				state.set({ ...state.get(), project }, undefined);
				return true;
			},
		} satisfies ChatDraftProjectPickerSource);
	} : undefined,
	agentPicker: cowork || sessionsComposer ? 'hidden' : 'visible',
	modelPickerPosition: sessionsComposer ? 'inline' : 'leading',
	configureModelInMenu: new URLSearchParams(location.search).has('modelMenuConfiguration'),
	chatModelSlider,
	renderSecondaryToolbar: !cowork && !sessionsComposer,
	contextUsageInFooter: sessionsComposer && !replyChat,
	stageImages: new URLSearchParams(location.search).has('stageImages'),
	workspacePickerDelegate: new URLSearchParams(location.search).has('workspacePicker') ? {
		getWorkspaces: () => workspaceChoices,
		getSelectedWorkspace: () => selectedWorkspace,
		setSelectedWorkspace: (workspace: IWorkspacePickerItem | undefined) => { selectedWorkspace = workspace; workspaceChanged.fire(workspace); },
		onDidChangeSelectedWorkspace: workspaceChanged.event,
		onDidChangeWorkspaces: Event.None,
		openFolderCommand: 'workbench.action.files.openFolder',
	} : undefined,
}));
if (sessionsComposer) {
	part.element.classList.add('ash-sessions-chat-input');
	part.composerForm.classList.add('ash-sessions-chat-input-card', 'floating-card');
	part.useResponsiveFooter();
}
resources.add(services.createInstance(ChatContextContributions));
resources.add(services.createInstance(ChatReferenceContextContribution));
if (new URLSearchParams(location.search).has('notices')) {
	services.registerInstance(IPreferencesService, { openSettings: async () => { } } as unknown as IPreferencesService);
	services.registerSingleton(IChatTipService, () => services.createInstance(ChatTipService));
	const slot = document.createElement('div');
	part.element.prepend(slot);
	resources.add(services.createInstance(ChatInputTipPresenter, { container: slot, isEligible: () => true, focusInput: () => part.focus() }, part.noticeHost));
	registerChatActions();
}
if (inlineCode) {
	if (imageEditorFixture) resources.add(languageFeatures.syntaxProvider.register({
		id: 'test.snapshot.syntax', languageIds: ['typescript'],
		provideTokens: () => ({
			tokens: [
				{ range: new Range(3, 1, 3, 6), tokenType: 'keyword', modifiers: [], presentation: { foreground: '#00aa00', fontStyle: ['bold'] } },
				{ range: new Range(4, 1, 4, 7), tokenType: 'keyword', modifiers: [], presentation: { foreground: '#00aa00', fontStyle: ['bold'] } },
			]
		}),
	}));
	const source = document.createElement('section');
	source.id = 'code-selection-source';
	source.style.cssText = 'width:600px;height:200px;margin-top:24px';
	document.body.append(source);
	let model: ITextModel = resources.add(new TextModel('first\nsecond\nconst unsaved = 42;\nreturn unsaved;\nlast', {
		resource: URI.file('/workspace/example.ts'), languageId: 'typescript',
		...(imageEditorFixture ? { tokenization: { syntaxProviderRegistry: languageFeatures.syntaxProvider } } : {}),
	}));
	if (new URLSearchParams(location.search).has('outputSelection')) {
		const output = services.get(IOutputService);
		const label = new URLSearchParams(location.search).has('multiRootOutput') ? 'rust-analyzer — ash' : 'rust-analyzer';
		const channel = resources.add(output.createChannel({ id: `language-server.rust-analyzer.${'3dad1685'.repeat(8)}`, label, kind: 'log' }));
		channel.append({ text: 'first\nsecond\nSelected log entry\nAnother log entry\nlast' });
		const appendOutput = document.createElement('button');
		appendOutput.id = 'append-output-log';
		appendOutput.textContent = 'Append output';
		appendOutput.onclick = () => channel.append({ text: 'Later log entry\n' });
		document.body.append(appendOutput);
		model = await channel.loadModel();
		// The label must belong to the selected model, even when another channel is active.
		resources.add(output.createChannel({ id: 'other', label: 'Other channel' }));
		output.selectChannel('other');
	}
	if (new URLSearchParams(location.search).has('debugSelection')) {
		model = resources.add(new TextModel('first\nsecond\nDebug result\nDebug detail\nlast', { languageId: 'debug-repl' }));
	}
	const editor = resources.add(services.createInstance(CodeEditorWidget, { container: source, model }));
	editor.layout({ width: 600, height: 200 });
	const add = document.createElement('button');
	add.id = 'add-code-selection';
	add.textContent = 'Add selected code';
	add.onclick = () => {
		editor.setSelection(new Selection(3, 1, 5, 1));
		editor.focus();
		void services.get(ICommandService).executeCommand('workbench.action.chat.attachSelection');
	};
	document.body.append(add);
	if (imageEditorFixture) {
		const capture = document.createElement('button'); capture.id = 'create-code-image'; capture.textContent = 'Create code image';
		resources.add(addDisposableListener(capture, 'click', () => {
			editor.setSelection(new Selection(3, 1, 5, 1)); editor.focus();
			void imageEditorFixture.runCode().catch(error => { document.querySelector<HTMLOutputElement>('[aria-label="Context error"]')!.textContent = String(error); });
		}));
		document.body.append(capture);
	}
}
if (new URLSearchParams(location.search).has('sessionsLayout')) {
	// Exercise the Chat host's production CSS with the real, auto-growing composer.
	const body = document.querySelector('main')!;
	const layout = new URLSearchParams(location.search).get('sessionsLayout');
	const view = document.createElement('section');
	view.className = 'ash-chat-view';
	view.style.cssText = 'width:380px;height:400px';
	body.replaceWith(view);
	view.append(body);
	body.className = `ash-chat-body${layout === 'closed' ? '' : ' sessions-stacked sessions-sidebar-visible'}`;
	const sidebar = document.createElement('aside');
	sidebar.className = 'ash-chat-sessions-sidebar';
	sidebar.hidden = layout === 'closed';
	const sessions = document.createElement('button');
	sessions.textContent = 'Session fixture';
	sidebar.append(sessions);
	const host = document.createElement('div');
	host.className = 'ash-chat-pane-host';
	const chat = document.createElement('div');
	chat.className = new URLSearchParams(location.search).has('newChat') ? 'ash-chat empty' : 'ash-chat has-conversation';
	const transcript = document.createElement('div');
	transcript.className = 'ash-chat-list-widget';
	const message = document.createElement('p');
	message.textContent = 'Retained conversation';
	message.style.height = '1200px';
	transcript.append(message);
	chat.append(transcript, part.element);
	host.append(chat);
	body.append(sidebar, host);
}
function sampleContextCategories(tokens: number): ChatContextUsage['categories'] {
	const systemPrompt = Math.floor(tokens * 0.2);
	const systemTools = Math.floor(tokens * 0.4);
	const memoryFiles = Math.floor(tokens * 0.1);
	const skills = Math.floor(tokens * 0.05);
	return [
		{ category: 'systemPrompt', tokens: systemPrompt },
		{ category: 'systemTools', tokens: systemTools },
		{ category: 'memoryFiles', tokens: memoryFiles },
		{ category: 'skills', tokens: skills },
		{ category: 'conversation', tokens: tokens - systemPrompt - systemTools - memoryFiles - skills },
	];
}

let state: ChatInputState = {
	supportsDeepSearch: draftProject,
	queuedMessages: 0, approvalMode: 'manual', phase: 'ready',
	...(conversationDrop ? { conversation: { sessionId: composerWidget.sessionId!, threadId: composerWidget.threadId! } } : {}),
	contextUsage: { estimatedTokens: 200, contextWindow: 1000, autoCompactAt: 800, categories: sampleContextCategories(200), latestRequestTokens: 180 }, canInterrupt: false, models: [], isAutomaticModel: true, slashCommands: [], skillSelectors: [], canSelectAgent: false,
	interaction: {
		requestId: 'approval', request: {
			type: 'approval', request: {
				reason: 'Review the requested actions', capabilities: [
					{ kind: 'fileRead', scope: '/workspace/file with spaces.ts' },
					{ kind: 'fileWrite', scope: String.raw`C:\Users\name\file.ts` },
					{ kind: 'fileWrite', scope: String.raw`\\server\share\file.ts` },
					{ kind: 'processSpawn', scope: 'pnpm test <script>' },
					{ kind: 'network', scope: 'https://api.example.test' },
					{ kind: 'credentialUse', scope: 'provider-key' },
					{ kind: 'externalMutation', scope: 'issue:42' },
					{ kind: 'systemConfiguration', scope: 'git.user.email' },
					{ kind: 'userInterface', scope: 'current window' },
					{ kind: 'fileWrite', scope: `/workspace/${'a'.repeat(160)}.ts` },
				],
			}
		}
	},
};
if (new URLSearchParams(location.search).has('permissions')) {
	state = {
		...state, interaction: {
			requestId: 'permissions', request: {
				type: 'permissions', request: {
					environmentId: 'local', duration: 'session', reason: 'Read this project',
					directories: [{ path: '/workspace/<img src=x>', permissions: ['readFiles', 'writeFiles'] }], networkHosts: ['api.example.test'],
				}
			}
		}
	};
}
function renderModels(): void {
	const selectedModelEntry = hiddenSelectedModel?.model === selectedModel ? hiddenSelectedModel : undefined;
	state = { ...state, models, selectedModel, selectedModelEntry, isAutomaticModel: automatic, selectedReasoningEffort };
	part.render({ ...state, interaction: undefined });
}
part.render(state);
if (voiceFixture) resources.add(voiceChanges.event(() => part.render(state)));
let replaceDraftOnClear = false;
const recoveryDrafts: Parameters<ChatInputPart['restoreDraft']>[0][] = [];
if (new URLSearchParams(location.search).has('holdSubmission')) {
	part.bindDraftStorage({ threadId: 'recovery-fixture', onDidChange: Event.None } as Parameters<ChatInputPart['bindDraftStorage']>[0], {
		read: () => undefined,
		write: (_identity, draft) => {
			if (draft) recoveryDrafts.push(draft);
			if (!replaceDraftOnClear || draft?.text !== '') return;
			replaceDraftOnClear = false;
			part.appendToDraft('Next request');
			part.addContext({ id: 'next-capture', kind: 'file', name: 'next.txt', resolve: async () => ({ name: 'next.txt', content: 'Next captured content' }) });
		},
		flush: async () => { },
	}, Event.None);
}
let releaseReferencePreview: (() => void) | undefined;
window.ashChatInputIntegration = {
	retireContextProviders: () => {
		for (const id of ['fixture-records', 'fixture-workspace', 'fixture-resource']) providedContexts.unregisterChatContextProvider(id);
	},
	setWorkspaceContext: value => providedContexts.updateWorkspaceContextItems('fixture-workspace', [{ handle: 902, label: 'Workspace branch', value }]),
	contextProviderOpens: () => providerOpens,
	voiceInputState: () => ({ starts: voiceStarts, stops: voiceStops, muted: voiceState?.muted === true, dictationCancelled }),
	isDictationReady: () => emitDictation !== undefined,
	setVoiceAvailable: available => { voiceAvailable = available; voiceChanges.fire(); },
	setAgent: selectedAgent => {
		state = { ...state, selectedAgent, canSelectAgent: true };
		part.render(state);
	},
	showAgentHover: () => services.get(IHoverService).showManagedHover(document.activeElement as HTMLElement),
	agentHoverAccessibility: () => {
		const result: { help?: string; content?: string; } = {};
		for (const entry of AccessibleViewRegistry.getImplementations()) {
			if (!entry.name.startsWith('hover-')) continue;
			const provider = entry.getProvider(services);
			if (!provider) continue;
			try {
				result[entry.type === AccessibleViewType.Help ? 'help' : 'content'] = provider.provideContent();
			} finally {
				provider.dispose();
			}
		}
		return result;
	},
	triggerInputSuggestions: () => Promise.resolve(CommandsRegistry.getCommand('editor.action.triggerSuggest')!(services)),
	completionProviderRevision: () => languageFeatures.completionProvider.providerCatalog.revision,
	hostCompletionRequests: () => [...hostCompletionRequests],
	setInputReadOnly: readOnly => inlineEditor!.setReadOnly(readOnly),
	openWorkspace: async () => services.invokeFunction(CommandsRegistry.getCommand(OpenWorkspacePickerAction.ID)!),
	showDictationIntroduction: async () => { await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.showSpeechToTextIntroduction')!); },
	showVoiceIntroduction: () => { services.get(IVoiceModeOnboardingService).show(); },
	setCatalogError: modelsError => { state = { ...state, modelsError }; part.render(state); },
	toggleNoticeFocus: () => Promise.resolve(CommandsRegistry.getCommand('workbench.action.chat.focusTip')!(services)),
	noticeAccessibility: () => {
		const result: { help?: string; content?: string; } = {};
		for (const entry of AccessibleViewRegistry.getImplementations()) {
			if (!entry.name.startsWith('chatInputNotice-')) continue;
			const provider = entry.getProvider(services);
			if (!provider) continue;
			try { result[entry.type === AccessibleViewType.Help ? 'help' : 'content'] = provider.provideContent(); }
			finally { provider.dispose(); }
		}
		return result;
	},
	finishSubmission: error => finishSubmission?.(error),
	replaceDraftOnClear: () => { replaceDraftOnClear = true; },
	recoveryState: () => ({ pending: finishSubmission !== undefined, drafts: recoveryDrafts }),
	setInputBlocked: inputBlocked => { state = { ...state, inputBlocked }; part.render(state); },
	dictationState: () => ({ stops: dictationStops, errors: notifications.model.getNotifications().map(item => item.message) }),
	dictationCapture: () => ({
		requests: dictationAudio?.requests.length ?? 0,
		activeTracks: dictationAudio?.tracks.filter(track => !track.stopped).length ?? 0,
		activeContexts: dictationAudio?.contexts.filter(context => context.state !== 'closed').length ?? 0,
	}),
	setDictationLevel: level => dictationAudio?.setLevel(level),
	dictationLevelReads: () => dictationAudio?.levelReads ?? 0,
	setReduceMotion: value => services.get(IConfigurationService).updateValue('workbench.reduceMotion', value),
	emitDictation: (text, final) => emitDictation?.(text, final),
	finishDictation: (text, error) => finishDictation?.({ text, error }),
	finishPaste: () => CopyPasteController.get(inlineEditor!.codeEditor)!.finishedPaste(),
	inputSelection: () => inlineEditor!.getSelection(),
	changeTools: () => { toolsChanged = true; toolCatalogChanges.fire(); },
	setActiveDiff: (original, modified, text) => {
		activeEditor = createDiffEditorInput({ resource: URI.parse(original), initialText: 'Original contents', readOnly: true }, { resource: URI.parse(modified), ...(text === undefined ? {} : { initialText: text, readOnly: true }) });
		activeEditorChanged.fire();
	},
	setActiveFile: path => { activeEditor = path ? { resource: URI.parse(path) } : undefined; activeEditorChanged.fire(); },
	setChanges: changes => { state = { ...state, changes, changesError: undefined, interaction: undefined }; part.render(state); },
	setWorkingSet: (threadId, changesRevision, changesRepositories) => {
		state = { ...state, conversation: { sessionId: 'session', threadId }, changesRevision, changesRepositories, changesScope: 'conversation' };
		part.render(state);
	},
	setChangesScope: changesScope => { state = { ...state, changesScope, changes: undefined }; part.render(state); },
	releaseWorkspaceChanges: changes => releaseWorkspaceChanges?.(changes),
	workspaceChangesReads: () => workspaceChangesReads,
	setChangesError: changesError => { state = { ...state, changes: undefined, changesError }; part.render(state); },
	setVisible: visible => { composerVisible = visible; if (!visible) composerHidden.fire(); part.setVisible(visible); },
	inputAccessibility: () => {
		for (const entry of AccessibleViewRegistry.getImplementations()) {
			if (entry.type !== AccessibleViewType.Help || !entry.name.startsWith('chatAttachments-')) continue;
			const provider = entry.getProvider(services);
			if (!provider) continue;
			try { return provider.provideContent(); }
			finally { provider.dispose(); }
		}
		return undefined;
	},
	contextAccessibility: () => {
		const content = (type: AccessibleViewType): string | undefined => {
			const implementations = AccessibleViewRegistry.getImplementations()
				.filter(entry => entry.type === type && (entry.name.startsWith('imagePreviewPopup-') || entry.name.startsWith(inlineCode ? 'chatAttachments-' : 'chatContextUsage-')))
				.sort((left, right) => right.priority - left.priority);
			for (const entry of implementations) {
				const provider = entry.getProvider(services);
				if (!provider) continue;
				try { return provider.provideContent(); }
				finally { provider.dispose(); }
			}
			return undefined;
		};
		return { help: content(AccessibleViewType.Help), content: content(AccessibleViewType.View) };
	},
	setFooterPhase: (phase, error) => { state = { ...state, phase, error, interaction: undefined }; part.render(state); },
	setContextUsage: (available, capacity, estimatedTokens = 200) => { state = { ...state, contextUsage: available ? { estimatedTokens, contextWindow: capacity, categories: sampleContextCategories(estimatedTokens), latestRequestTokens: 180 } : undefined, interaction: undefined }; part.render(state); },
	setFooterStatus: visible => footerStatusVisible.set(visible),
	removeFooterStatus: () => footerStatus?.dispose(),
	historyState: () => ({ writes: historyWrites, submissions: historySubmissions, reads: historyReads }),
	setHasConversation: value => part.setHasConversation(value),
	setOnboardingPlaceholder: value => part.setOnboardingPlaceholder(value),
	setLocale,
	setInputLayout: value => services.get(IConfigurationService).updateValue(SessionsConfiguration.chatInputLayout, value),
	setRunning: (running, persistent) => { state = { ...state, canInterrupt: running, persistent, interaction: undefined }; part.render(state); },
	setPendingRequests: (messages, turnId) => {
		const conversation = { sessionId: 'input-session', threadId: 'input-thread' };
		state = {
			...state, conversation, canInterrupt: !!turnId, steerTurnId: turnId, queuedMessages: messages.length,
			pendingRequests: messages.map(({ text, id, status, revision, contextCount }) => ({
				...conversation, text, status: status ?? 'pending', commandId: id, revision: revision ?? 1, contextCount: contextCount ?? 0, execution: 'agent',
			})),
		};
		part.render(state);
	},
	setQueueDefault: value => services.get(IConfigurationService).updateValue('chat.requestQueuing.defaultAction', value),
	queueState: () => queueEvents,
	dropState: () => ({ text: part.inputEditor!.getModel()!.getValue(), pending: part.attachmentModel.hasPendingContext, reads: [...dropReads] }),
	setDropSourceText: text => { dropSourceText = text; },
	replaceDropDraft: () => {
		state = { ...state, draftIdentity: { id: 'drop-before', generation: 1 } };
		part.render(state);
		state = { ...state, draftIdentity: { id: 'drop-after', generation: 2 } };
		part.render(state);
		part.appendToDraft('Replacement draft');
		composerChanged.fire();
	},
	releaseDropRead: () => { const release = finishDropRead; finishDropRead = undefined; release?.(); },
	holdNextHistoryRead: () => { holdHistoryRead = true; },
	releaseHistorySearch: query => historyWaits.get(query)?.(),
	addHistoryContext: () => part.addContext({ id: 'history-context', kind: 'file', name: 'draft.txt', resource: URI.parse('file:///workspace/draft.txt'), resolve: async () => ({ name: 'draft.txt', content: 'synthetic context' }) }),
	addDeferredContext: content => {
		const pending = new Promise<{ name: string; content: string; }>(resolve => { releaseReferencePreview = () => resolve({ name: 'draft.txt', content }); });
		part.addContext({ id: 'deferred-context', kind: 'file', name: 'draft.txt', resource: URI.file('/workspace/draft.txt'), resolve: () => pending });
	},
	addDeferredImageContext: content => {
		const pending = new Promise<{ name: string; content: string; }>(resolve => { releaseReferencePreview = () => resolve({ name: 'draft.png', content }); });
		part.addContext({ id: 'deferred-image', kind: 'image', name: 'draft.png', resolve: () => pending });
	},
	releaseReferencePreview: () => releaseReferencePreview?.(),
	inputLinkAtCursor: () => {
		const editor = inlineEditor?.codeEditor;
		const position = editor?.getPosition();
		return editor && position ? LinkDetector.get(editor)?.getLinkOccurrence(position)?.target : undefined;
	},
	openInputLink: () => services.get(ICommandService).executeCommand('editor.action.openLink'),
	setSlashCommands: slashCommands => { state = { ...state, slashCommands }; part.render(state); },
	setHistorySkill: digest => part.render({ ...state, skillSelectors: [{ name: 'commit', description: 'Commit the synthetic change', source: 'user', skill: { id: { source: 'user:skill-source:test', name: 'commit' }, version: { type: 'pinnedDigest', digest } } }] }),
	modelState: () => ({ selectedModel, selectedReasoningEffort, automatic, preferences: models.map(({ model, selectedAcceleration, accelerationOptions, longContext }) => ({ model, selectedAcceleration, accelerationOptions, longContext })), preferenceWrites }),
	finishModelPreference: success => finishModelPreference?.(success),
	modelSelections: () => modelSelections.map(selection => selection.model),
	finishModelSelection: (index, success) => modelSelections[index]?.complete(success),
	switchModelSelectionInput: () => { modelSelectionGeneration++; part.invalidatePendingInput(); },
	restoreProviderModels: () => { models = [...models, ...unavailableProviderModels]; renderModels(); modelChanged.fire(); },
	setModelsAvailable: available => { if (available) { models = hiddenModels ?? models; hiddenModels = undefined; } else { hiddenModels = models; models = []; } renderModels(); modelChanged.fire(); },
	setDescription: description => { models = models.map(entry => ({ ...entry, description })); renderModels(); modelChanged.fire(); },
	disposeContextTerminal: () => { terminalScreen?.dispose(); terminalInstances.length = 0; },
	changeContextSources: () => {
		symbolSource = 'changed source';
		terminalSource = 'new terminal output';
		terminalScreen?.write(terminalSource);
		searchSnapshot = undefined;
		terminalInstances.length = 0;
	},
	releaseSymbolSearch: query => { const release = symbolWaiters.get(query)!; symbolWaiters.delete(query); release(); },
	appendToDraft: text => part.appendToDraft(text),
	appendCommentMedia: async kind => {
		models = models.map(entry => ({ ...entry, inputModalities: ['text', 'image', 'audio'] }));
		renderModels();
		const video = kind === 'video';
		const blob = await (await fetch(video ? videoFixture : audioFixture)).blob();
		part.appendToDraft('Check the selection\n', captureTimedComments(document, blob, video ? 2 : 1,
			[{ time: .25, end: .75, area: video ? { x: .1, y: .2, width: .5, height: .5 } : undefined }], video, false));
		await part.attachmentModel.resolvePendingContext();
	},
	restoreCapturedDraft: async () => { const captured = await part.captureDraft(); if (captured) { captured.clear(); part.restoreDraft(captured.draft); } return captured?.draft.text; },
	setImageCapability: capability => { models = models.map(entry => ({ ...entry, inputModalities: capability === 'unknown' ? null : capability === 'text' ? ['text'] : ['text', 'image'] })); renderModels(); modelChanged.fire(); },
	releaseContextSearch: query => { const release = contextSearchWaiters.get(query)!; contextSearchWaiters.delete(query); release(); },
	releaseGitHubSearch: query => { const release = gitHubSearchWaiters.get(query)!; gitHubSearchWaiters.delete(query); release(); },
	releaseFileSearch: index => {
		const release = fileSearchWaiters.get(index)!;
		fileSearchWaiters.delete(index);
		release();
	},
	setRetirement: retirement => {
		models = models.map(entry => ({ ...entry, retirement }));
		renderModels();
		modelChanged.fire();
	},
	releaseInstructions: () => { for (const resolve of instructionWaiters.splice(0)) resolve(); },
	showModels: renderModels,
	openModels: () => part.openModelPicker(),
	dispose: () => resources.dispose(),
	refresh: () => part.render({ ...state, queuedMessages: 1 }),
	showResultReview: markdown => {
		const content: ChatContentPart[] = [{ type: 'text', text: '<img src=x> private evidence\n' + 'long-output'.repeat(100) }];
		if (markdown) {
			content.push({ type: 'artifact', artifact: {
				source: { type: 'embeddedResource', uri: 'docs://review' },
				mimeType: 'text/markdown',
				data: { type: 'text', text: markdown },
				contentDigest: 'review-markdown',
				truncated: false,
			} });
		}
		state = { ...state, interaction: { requestId: 'review-result', request: { type: 'toolResultReview', request: {
			toolCallId: 'captured-call', toolName: 'capture_result', review: { reason: 'Review captured output', isError: false, content },
		} } } };
		part.render(state);
	},
	showSandboxApproval: () => {
		state = {
			...state, conversation: { sessionId: 'input-session', threadId: 'input-thread' }, interaction: {
				requestId: 'sandbox', request: {
					type: 'approval', request: {
						reason: 'Review retry', capabilities: [{ kind: 'network', scope: 'example.test' }],
						riskAssessment: { riskLevel: 'high', reason: 'External publication <script>literal</script>' },
						command: { program: '/bin/curl', arguments: ['https://example.test/' + 'x'.repeat(200)] },
						sandboxDenial: {
							reason: 'Network denied', replaySafety: 'safeToRetry', output: {
								exitStatus: { type: 'code', code: 1 }, stdout: 'stdout', stderr: 'stderr', aggregatedOutput: 'stderr\n<img src=x>\nstdout',
							},
						},
					},
				},
			},
		};
		part.render(state);
	},
	commandExplanations: () => commandExplanations.map(request => ({ resource: request.resource, command: request.command, aborted: request.signal?.aborted === true })),
	answerValue: () => services.get(ICodeEditorService).listCodeEditors().find(editor =>
		editor.getDomNode()?.closest('[data-question-id="text"]'))?.getModel()?.getValue(),
	showQuestions: (allowCustom = false) => part.render({
		...state, interaction: {
			requestId: 'questions', request: {
				type: 'userInput', request: {
					questions: [
						{ id: 'text', header: 'Answer', question: 'Your answer', required: true, allowFreeForm: true },
						{ id: 'choice', header: 'Choice', question: 'Your choice', required: true, allowFreeForm: allowCustom, options: [{ label: 'First', description: 'First option' }] },
					]
				}
			},
		}
	}),
};
part.setVisible(true);
window.addEventListener('pagehide', () => resources.dispose(), { once: true });


declare global {
	interface Window {
		ashScreenshotIntegration: {
			state(): { calls: number; overlays: number[]; pending: boolean; };
			clipboard(): Uint8Array | undefined;
			release(): void;
			stopImageEditor(): Promise<void> | undefined;
			draft(): Promise<string | undefined>;
			switchDraft(): void;
		};
	}
}
window.ashScreenshotIntegration = {
	state: () => ({ calls: screenshotCalls, overlays: screenshotVisibleOverlays, pending: part.attachmentModel.hasPendingContext }),
	clipboard: () => screenshotClipboard,
	release: () => { releaseScreenshot?.(); releaseScreenshot = undefined; },
	stopImageEditor: () => imageEditorFixture?.stop(),
	draft: async () => (await part.captureDraft())?.draft.text,
	switchDraft: () => { part.invalidatePendingInput(); part.restoreDraft({ text: 'Next conversation', contexts: [] }); },
};
