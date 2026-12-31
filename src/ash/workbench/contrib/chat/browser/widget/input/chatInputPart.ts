import { IImageResizeService } from '../../../../../../platform/imageResize/common/imageResizeService.js';
import { IChatUserImageAttachmentService, getAddedImageIds } from '../../attachments/chatUserImageAttachments.js';
import { ChatToolConfirmationCarouselPart } from '../chatContentParts/toolInvocationParts/chatToolConfirmationCarouselPart.js';
import { ExtensionsInstallConfirmationWidgetSubPart } from '../chatContentParts/toolInvocationParts/chatExtensionsInstallToolSubPart.js';
import { ChatToolAuthenticationSubPart } from '../chatContentParts/toolInvocationParts/chatToolAuthenticationSubPart.js';
import { ChatSandboxPrerequisiteConfirmationSubPart } from '../chatContentParts/toolInvocationParts/chatSandboxPrerequisiteConfirmationSubPart.js';
import { ChatAgentFeedbackReviewConfirmationSubPart } from '../chatContentParts/toolInvocationParts/chatAgentFeedbackReviewConfirmationSubPart.js';
import { ChatModifiedFilesConfirmationSubPart } from '../chatContentParts/toolInvocationParts/chatModifiedFilesConfirmationSubPart.js';
import { ChatOtherClientToolProgressPart } from '../chatContentParts/toolInvocationParts/chatOtherClientToolProgressPart.js';
import { ToolConfirmationSubPart } from '../chatContentParts/toolInvocationParts/chatToolConfirmationSubPart.js';
import { ChatToolPostExecuteConfirmationPart } from '../chatContentParts/toolInvocationParts/chatToolPostExecuteConfirmationPart.js';
import { ChatTerminalToolConfirmationSubPart } from '../chatContentParts/toolInvocationParts/chatTerminalToolConfirmationSubPart.js';
import { BuiltinDynamicCompletions, chatCommandIcon, ChatConversationCompletions, type ChatConversationCompletionHost } from './editor/chatInputCompletions.js';
import { InputEditorDecorations } from './editor/chatInputEditorContrib.js';
import { IChatSlashCommandService } from '../../../common/participants/chatSlashCommands.js';
import { IChatService, type QueuedMessage } from '../../../../../services/chat/common/chatService.js';
import type { IChatWidget } from '../../chat.js';
import { InputBox } from '../../../../../../base/browser/ui/inputbox/inputbox.js';
import { setupLabelHover } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../../../base/browser/ui/dialog/dialog.js';
import { defaultInputBoxStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { createWorkbenchDialogOptions } from '../../../../../browser/parts/dialogs/dialog.js';
import { LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { markLocalAttachment, restoreChatVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import type { IWorkspacePickerDelegate } from '../../chat.js';
import { WorkspacePickerActionItem } from './workspacePickerActionItem.js';
import { captureChatDraft } from '../../../../../services/chat/common/chatContextService.js';
import { IChatContextService } from '../../contextContrib/chatContextService.js';
import { OPEN_CHAT_PERMISSIONS_COMMAND_ID, type ChatChangedFileTarget } from '../../../common/chat.js';
import type { IChatAcceptInputOptions } from '../../chat.js';
import { ContextKeyExpr, RawContextKey, type IContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import type { IChatWidgetModel } from '../chatWidget.js';
import { ILifecycleService } from '../../../../../services/lifecycle/common/lifecycle.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { Event } from '../../../../../../base/common/event.js';
import { IScreenshotToolService } from '../../../../screenshotTool/browser/screenshotTool.js';
import { encodeBase64, VSBuffer } from '../../../../../../base/common/buffer.js';
import { createImageAttachment } from '../../chatImageUtils.js';
import { convertBufferToScreenshotVariable } from '../../attachments/chatScreenshotContext.js';
import { ChatPasteProvidersFeature } from './editor/chatPasteProviders.js';
import { EditorOption } from '../../../../../../editor/common/config/editorOptions.js';
import { ChatDragAndDrop } from '../chatDragAndDrop.js';
import { raceCancellationError } from '../../../../../../base/common/async.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { CHAT_INPUT_VOICE_ACTION_ID, ChatInputAction, ChatInputButtonViewItem, ChatInputSurface, type ChatInputCompactControls, type ChatInputControlHosts, type ChatInputLayout, type ChatInputModelPickerPosition } from './chatInputSurface.js';
import { ImageAttachmentWidget, type IChatImageAnnotationTarget } from '../../attachments/chatAttachmentWidgets.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { ChatInputChangesRow } from './chatInputChangesRow.js';
import { ChatSessionWorkingSet } from './chatSessionWorkingSet.js';
import { ChatWorkingLogo } from '../chatWorkingLogo.js';
import type { SkillReference } from '../../../../../../platform/agentHost/common/appServerApi.js';
import { trackFocus } from '../../../../../../base/browser/focus.js';
import { registerAndCreateHistoryNavigationContext } from '../../../../../../platform/history/browser/contextScopedHistoryWidget.js';
import { ChatHistoryNavigator } from '../../../common/widget/chatWidgetHistoryService.js';
import type { MessageHistoryEntry } from '../../../../../../platform/messageHistory/common/messageHistory.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import type { ChatInputEditorSelection } from './chatInputEditorRegistry.js';
import '../media/chat.css';
import { IChatSpeechToTextService, ChatSpeechToTextState } from '../../speechToText/chatSpeechToTextService.js';
import { DictationControls, DictationToolbarAction } from '../../speechToText/dictationActionViewItem.js';
import { DictationWaveformViewItem } from '../../speechToText/dictationMicFeedback.js';
import { addMicButtonContextMenuListener, getDictationContextMenuActions } from '../../speechToText/micButtonMenuActions.js';
import { IVoiceInputModeService } from '../../voiceInputMode/voiceInputMode.js';
import { VoiceInputModeActionViewItem, isVoiceInputModeAvailable } from '../../voiceInputMode/voiceInputModeActionViewItem.js';
import { IDictationOnboardingService } from '../../speechToText/dictationOnboarding.js';
import { DictationInput } from '../../speechToText/dictationInputController.js';
import { notifyDictationSubmitted } from '../../speechToText/dictationSession.js';
import { addDisposableListener, h, stopEvent } from '../../../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Action, Separator, type IAction } from '../../../../../../base/common/actions.js';
import type { Icon } from '../../../../../../base/common/icon.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { Emitter, PauseableEmitter } from '../../../../../../base/common/event.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { localize, localize2, onDidChangeLanguage } from '../../../../../../nls.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../../../platform/actions/browser/toolbar.js';
import { MenuEntryActionViewItem } from '../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId, MenuItemAction, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import type { IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { derived, observableFromEvent, observableValue, type IObservable, type IReader } from '../../../../../../base/common/observable.js';
import { ICanvasContextService } from '../../../../canvases/common/canvas.js';
import { CanvasesPillControl } from '../../../../canvases/browser/canvasesPillControl.js';
import type { IOpenAgentsWindowOptions } from '../../../../../../platform/native/common/nativeHost.js';
import type { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import type { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import type { ModelCatalogEntry } from '../../../../../services/chat/common/chatService.js';
import type { ChatAgent } from '../../../../../services/chat/common/chatService.js';
import { isMacintosh, isNative } from '../../../../../../base/common/platform.js';
import { pickFiles } from '../../../../../../base/browser/fileAccess.js';
import { AttachContextAction } from '../../actions/chatContextActions.js';
import { ChatInputAttachMenu, type ChatInputAttachMenuOptions } from './chatInputAttachMenu.js';
import { OpenWorkspacePickerAction } from '../../actions/chatExecuteActions.js';
import { status as announceStatus } from '../../../../../../base/browser/ui/aria/aria.js';
import { ChatAttachmentModel } from '../../attachments/chatAttachmentModel.js';
import { ChatDynamicVariableModel } from '../../attachments/chatDynamicVariables.js';
import { projectChatDraftReferences } from '../../../common/attachments/chatInlineAttachments.js';
import { ChatWidgetPasteTarget } from '../../attachments/chatWidgetPasteTarget.js';
import { createChatFileAttachments, getChatTransferFiles, IChatAttachmentResolveService, type ChatFileSource } from '../../attachments/chatAttachmentResolveService.js';
import { CopyPasteController } from '../../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { SuggestController } from '../../../../../../editor/contrib/suggest/browser/suggestController.js';
import type { ModelReasoningEffort } from '../../../../../services/chat/common/modelCatalog.js';
import type { ChatContextAttachment, ChatDraftMedia, ChatImageCapture, IChatComposerDraft } from '../../../../../services/chat/common/chatContextService.js';
import type { ModelRef } from '../../../../../services/chat/common/chatService.js';
import { DesktopSlashCommands, parseSlashCommandInput, SlashCommandCatalog, type SlashCommandInput } from '../../../common/slashCommands.js';
import { SkillSelectorCatalog } from '../../../common/skillSelectors.js';
import { ILanguageModelToolsService } from '../../../common/tools/languageModelToolsService.js';
import { ChatElicitationContentPart } from '../chatContentParts/chatElicitationContentPart.js';
import { ChatQuestionCarouselPart } from '../chatContentParts/chatQuestionCarouselPart.js';
import { ChatPlanReviewPart, type PlanReviewDraft } from '../chatContentParts/chatPlanReviewPart.js';
import { ChatFollowups } from './chatFollowups.js';
import { renderChatMarkdownPlaintext } from '../chatMarkdownRichContent.js';
import type { ChatQuestionAnswerDraft, ChatQuestionAnswerEditor } from '../chatContentParts/chatQuestionAnswerEditor.js';
import { canChangeChatContext, deepSearchTitle, hasChatAgentPicker, type ChatInputDelegate, type ChatInputState, type IChatInputDraft } from './chatInput.js';
import { ChatInputEditors, createChatInputUri, type IChatInputEditor, type IChatInputEditorProvider } from './chatInputEditorRegistry.js';
import { ChatInputPickerResponsiveLayout, type IChatInputPickerResponsiveLayoutItem } from './chatInputPickerResponsiveLayout.js';
import {
	chatInputStackClass, chatInputStackSlotClass, ChatInputStackSlot,
	refreshChatInputStack, setChatInputStackInputFocused, setChatInputStackSlot,
} from './chatInputStack.js';
import { ChatInputNoticeHost } from './chatInputNoticeHost.js';
import { IChatInputNoticeHubService } from './chatInputNoticeHub.js';
import { registerChatInputOnboardingHosts } from './chatInputOnboardingHosts.js';
import { getChatInputAccessibilityHelp, getReplyInputAccessibilityHelp } from '../../actions/chatAccessibilityHelp.js';
import { ChatInputNotificationWidget } from './chatInputNotificationWidget.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotificationService } from './chatInputNotificationService.js';
import { IVoiceModeOnboardingService } from '../../../../agentsVoice/browser/voiceModeOnboarding.js';
import { getModelBadge } from './modelPicker/modelPickerBadges.js';
import { ModelPickerActionItem } from './modelPicker/modelPickerActionItem.js';
import { ChatInputModelSelectionController } from './chatInputModelSelectionController.js';
import { findModelForChatInput, getNextModelInCycle, sameModel } from './chatInputModelUtils.js';
import { approvalModeDefinition, approvalModeDefinitions } from '../../../../../../platform/agentHost/common/approvalModes.js';
import { approvalModeIcons, PermissionAttachActionViewItem, PermissionPickerActionItem, type PermissionMenuProvider } from './permissionPickerActionItem.js';
import { AgentPickerActionItem } from './agentPickerActionItem.js';
import { ChatContextUsageWidget } from '../../widgetHosts/viewPane/chatContextUsageWidget.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { IChatWidgetService } from '../../chat.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { CHAT_SETUP_ACTION_ID } from '../../actions/chatActions.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import type { IMenu } from '../../../../../../platform/actions/common/actions.js';
import { SubmenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { ChatInputQueue } from './chatInputQueue.js';
import type { ChatQueuePickerOptions } from './chatQueuePickerActionItem.js';
import { ChatSubmitAction, type IChatExecuteActionContext } from '../../actions/chatExecuteActions.js';
import { ChatQueueMessageAction, ChatSteerWithMessageAction } from '../../actions/chatQueueActions.js';
import { ChatConfiguration, CONFIGURE_CUSTOM_AGENTS_COMMAND_ID } from '../../../common/constants.js';
import { ChatRequestQueueKind, isTaskSlashCommand, ProductSlashCommands } from '../../../../../services/chat/common/chatService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';

interface ChatInputToolbarState {
	readonly voiceAvailable: boolean;
	readonly voiceActive: boolean;
	readonly voiceConnecting: boolean;
	readonly voiceConnected: boolean;
	readonly voiceConnectedPlaceholder?: string;
	readonly canSubmit: boolean;
	readonly hasInput: boolean;
	readonly canInterrupt: boolean;
	readonly inputKind: 'message' | 'command';
	readonly models: readonly ModelCatalogEntry[];
	readonly canSelectModel?: boolean;
	readonly selectedModel?: ModelRef;
	readonly selectedModelEntry?: ModelCatalogEntry;
	readonly selectedReasoningEffort?: ModelReasoningEffort;
	readonly selectedPreset?: string;
	readonly isAutomaticModel: boolean;
	readonly selectedAgent?: ChatAgent;
	readonly selectedTaskCommand?: ChatInputState['selectedTaskCommand'];
	readonly agentName?: string;
	readonly canSelectAgent: boolean;
}

function agentTaskModes(): readonly { command: NonNullable<ChatInputState['selectedTaskCommand']>; label: string; description: string; }[] {
	return [
		{ command: 'plan', label: localize('chat.agentPicker.plan', 'Plan'), description: localize('chat.agentPicker.planDescription', 'Propose an implementation plan') },
		{ command: 'debug', label: localize('chat.agentPicker.debug', 'Debug'), description: localize('chat.agentPicker.debugDescription', 'Find the root cause') },
		{ command: 'swarm', label: localize('chat.agentPicker.swarm', 'Multitask'), description: localize('chat.agentPicker.swarmDescription', 'Coordinate work across multiple agents') },
		{ command: 'ask', label: localize('chat.agentPicker.ask', 'Ask'), description: localize('chat.agentPicker.askDescription', 'Answer questions without editing') },
	];
}

const deepSearchId = 'ash.chat.input.deepSearch';
const deepSearchSelected = new RawContextKey<boolean>('chatInputDeepSearchSelected', false);
MenuRegistry.appendMenuItem(MenuId.ChatInput, {
	command: { id: deepSearchId, title: deepSearchTitle, icon: Lxicon.telescope },
	when: deepSearchSelected.isEqualTo(true), group: 'navigation', order: 2,
});

const attachActionId = 'ash.chat.input.attach';
const canAttach = new RawContextKey<boolean>('chatInputCanAttach', true);
const attachFilesOnly = new RawContextKey<boolean>('chatInputAttachFilesOnly', false);
class AttachMenuContext {
	constructor(readonly input: ChatInputPart, readonly anchor: HTMLElement, readonly selectFirstItem: boolean) { }
}

CommandsRegistry.register(attachActionId, (_accessor, context) => {
	if (context instanceof AttachMenuContext) context.input.openAttachMenu(context.anchor, context.selectFirstItem);
});
for (const filesOnly of [false, true]) {
	for (const [windowContext, icon] of [
		[IsSessionsWindowContext.isEqualTo(true), Lxicon.addLarge],
		[ContextKeyExpr.not(IsSessionsWindowContext.key), Lxicon.add],
	] as const) {
		MenuRegistry.appendMenuItem(MenuId.ChatInput, {
			command: {
				id: attachActionId, icon, precondition: canAttach.isEqualTo(true),
				title: filesOnly ? localize2('chat.input.attachFiles', 'Attach files') : localize2('chat.context.add', 'Add context'),
			},
			when: ContextKeyExpr.and(windowContext, attachFilesOnly.isEqualTo(filesOnly)), group: 'navigation', order: 1,
		});
	}
}

/** Picker composition is selected by the host; input state and operations keep one owner. */
export interface ChatInputPartOptions {
	/** An embedded composer has no registered widget. Route Send to its own delegate. */
	readonly embedded?: { onDidSend(): void; };
	readonly agentPicker: 'visible' | 'hidden';
	/** A reply composer sends messages without local task controls. */
	readonly replyOnly?: true;
	/** Lets a reply composer expose the Side Chat controls for an Ash conversation. */
	readonly replySideChat?: true;
	/** Enables skill suggestions for reply composers that support skill references. */
	readonly replySkills?: true;
	/** Inline places the model before voice and send controls in an adaptive input. */
	readonly modelPickerPosition: ChatInputModelPickerPosition;
	/** Keep the microphone beside the primary action in Agent Window Chat and Code. */
	readonly agentWindowControls?: boolean;
	readonly configureModelInMenu?: boolean;
	/** The host supplies its own catalog and model settings when false. */
	readonly useWorkbenchModelManagement?: boolean;
	readonly chatModelSlider?: boolean;
	readonly workspacePickerDelegate?: IWorkspacePickerDelegate;
	/** Mounts host controls beside the attachment button and in the compact footer. */
	readonly renderCompactControls?: (hosts: ChatInputControlHosts) => ChatInputCompactControls;
	/** Keep attachment and dictation or stop beside the editor and submit with Enter. */
	readonly layout?: ChatInputLayout;
	/** Automatic reserves two lines on the welcome page and fits replies to the composer. */
	readonly layoutPreference?: IObservable<'auto' | 'compact' | 'stacked'>;
	/** Places captured images in the attachment row, outside the editable message text. */
	readonly stageImages?: boolean;
	readonly inputLabel?: string;
	/** Keeps a host-specific recipient prompt for replies. */
	readonly followUpPlaceholder?: string;
	readonly renderSecondaryToolbar?: boolean;
	/** Shows the compact context meter in the host's composer footer. */
	readonly contextUsageInFooter?: boolean;
	readonly accessibilityHelp?: () => string;
	/** Lets the host adapt status text using its conversation and attachment policy. */
	readonly statusText?: (state: ChatInputState, contexts: readonly ChatContextAttachment[], defaultText: string) => string;
	/** Sessions composers already own persisted drafts; the regular input retains them in memory. */
	readonly draftStorage?: 'input' | 'host';
	/** Allows a conversation host to store GitHub references beyond the current draft. */
	readonly attachGitHubReference?: (kind: 'issue' | 'pullRequest', signal: AbortSignal) => Promise<boolean>;
	readonly footerPermissions?: PermissionMenuProvider;
	readonly attachMenuHost?: ChatInputAttachMenuOptions['host'];
}

/** The product supplies its existing workspace draft store; the input owns snapshots and async writes. */
export interface IChatDraftStorage {
	/** A host that replaces composers can keep unresolved attachments across navigation. */
	readonly pending?: {
		get(identity: string): IChatComposerDraft | undefined;
		set(identity: string, draft: IChatComposerDraft): void;
		delete(identity: string): void;
	};
	read(identity: string): NonNullable<IOpenAgentsWindowOptions['draft']> | undefined;
	write(identity: string, draft: NonNullable<IOpenAgentsWindowOptions['draft']> | undefined): void;
	flush(): Promise<void>;
}

/** Input operations consumed by a Chat pane, independent of its product's composer layout. */
export interface IChatInputPart extends IDisposable {
	readonly inputUri: URI;
	readonly completionSessionResource: URI | undefined;
	readonly inputSignal: AbortSignal;
	readonly completionSkills: SkillSelectorCatalog | undefined;
	captureSkill(skill: SkillReference): void;
	acceptResourceCompletion(resource: URI, isDirectory: boolean, replacement: { start: number; end: number; }, signal: AbortSignal): Promise<void>;
	readonly noticeHost: ChatInputNoticeHost;
	readonly attachmentHintContainerElement: HTMLElement;
	readonly inputEditor?: IChatInputEditor['codeEditor'];
	readonly isSubmitting?: boolean;
	/** A provisional composer can be released only while it has no input or pending work. */
	readonly canDiscardDraft: boolean;
	readonly changesActionsHost?: HTMLElement;
	readonly changesSummaryVisible?: IObservable<boolean>;
	readonly composerForm?: HTMLElement;
	readonly queueHost?: HTMLElement;
	readonly attachmentModel: ChatAttachmentModel;
	readonly replyOnly?: boolean;
	/** The tool catalog of the provider that owns this input. */
	readonly languageModelTools: ILanguageModelToolsService;
	readonly element: HTMLElement;
	/** Retires asynchronous input work without clearing or restoring the next conversation’s draft. */
	invalidatePendingInput(): void;
	focus(): void;
	addContext(attachment: ChatContextAttachment): void;
	captureScreenshot(capture?: ChatImageCapture): Promise<void>;
	attachFiles(files: readonly File[], signal?: AbortSignal): Promise<void>;
	acquireContext(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>, signal?: AbortSignal): Promise<readonly ChatContextAttachment[]>;
	captureDraft(): Promise<{ readonly draft: NonNullable<IOpenAgentsWindowOptions['draft']>; clear(): void; } | undefined>;
	/** Moves the live draft between retained composers for the same conversation. */
	moveDraftTo(target: Pick<IChatInputPart, 'replaceDraft'>): void;
	replaceDraft(draft: IChatComposerDraft): void;
	appendToDraft(text: string, media?: ChatDraftMedia): void;
	/** Inserts a source-qualified Skill selector and retains its exact revision for submission. */
	attachSkill(skill: SkillReference): void;
	restoreDraft(draft: NonNullable<IOpenAgentsWindowOptions['draft']>): void;
	acceptInput(value?: string, options?: IChatAcceptInputOptions): Promise<void>;
	openModelPicker(): void;
	switchToNextModel(): Promise<void>;
	openAgentPicker(): void;
	openPermissionPicker(): void;
	openWorkspacePicker(): void;
	openAttachMenu(anchor?: HTMLElement): void;
	openContextPicker(): void;
	triggerUploadOrAddFiles(): void;
	/** Current model admission shared with registered image context sources. */
	supportsImages(): boolean;
	acceptActiveToolConfirmation(): Promise<void>;
	skipActiveToolConfirmation(): Promise<void>;
	acceptActiveToolPostConfirmation(): Promise<void>;
	skipActiveToolPostConfirmation(): Promise<void>;
	acceptElicitation(): void;
	focusConfirmation(): boolean;
	setVisible(visible: boolean): void;
	setHasConversation(hasConversation: boolean): void;
	render(state: ChatInputState): void;
}

interface InputHistoryDraft {
	readonly deepSearch?: boolean;
	readonly text: string;
	readonly selection: ChatInputEditorSelection;
	readonly attachments: readonly ChatContextAttachment[];
	readonly skills: readonly SkillReference[];
}

type HistorySearchItem = IQuickPickItem & ({ readonly kind: 'entry'; readonly entry: MessageHistoryEntry; } | { readonly kind: 'more'; readonly before: string; });

/** Owns the complete input region and all user-facing interactions for one Chat pane. */
export class ChatInputPart extends Disposable implements IChatInputPart {
	private toolConfirmation: ChatTerminalToolConfirmationSubPart | ChatToolAuthenticationSubPart | ChatToolPostExecuteConfirmationPart | undefined;
	public readonly attachmentHintContainerElement: HTMLElement;
	public readonly inputUri = createChatInputUri();
	readonly noticeHost = this._register(new ChatInputNoticeHost(() => { if (!this.isDisposed && this.visible) this.focus(); }));
	private readonly notificationVisible = observableValue(this, true);
	private readonly noticeRegistration = this._register(new MutableDisposable());
	private readonly voiceOnboardingContainer: HTMLElement;
	private readonly dictationOnboardingContainer: HTMLElement;
	private readonly followups: ChatFollowups;
	readonly element: HTMLElement;
	private readonly history: ChatHistoryNavigator<InputHistoryDraft>;
	private readonly historySearch = this._register(new MutableDisposable<DisposableStore>());
	private applyingHistory = false;
	private historyInputRevision = 0;
	private draftSkills: { readonly text: string; readonly references: readonly SkillReference[]; } | undefined;
	private persistentDrafts = false;
	private ownsDraftStorage = true;
	private retireDraftWrite?: () => void;
	private draftIdentity: ChatInputState['draftIdentity'];
	private readonly conversationDrafts = new Map<string, InputHistoryDraft>();
	private readonly inputChanges = this._register(new PauseableEmitter<void>({ merge: () => undefined }));
	protected readonly onDidChangeInput = this.inputChanges.event;
	private readonly delegate: ChatInputDelegate;
	private readonly interactionListeners = this._register(new DisposableStore());
	private answerEditors: readonly ChatQuestionAnswerEditor[] = [];
	private renderedInteraction: ChatInputState['interaction'];
	private questionDraft: { readonly requestId: string; readonly fields: Map<string, ChatQuestionAnswerDraft>; plan?: PlanReviewDraft; } | undefined;
	private renderedToolIdentity: string | undefined;
	private confirmationCarousel: ChatToolConfirmationCarouselPart | undefined;
	private readonly elicitationFocused: IContextKey<boolean>;
	private readonly stagedFiles: StagedFileList;
	private applyingModelDraft = false;
	private readonly attachContext = this._register(new MutableDisposable<AttachContextAction>());
	private readonly attachMenu = this._register(new MutableDisposable<ChatInputAttachMenu>());
	private readonly attachEnabled: IContextKey<boolean>;
	private readonly deepSearch: IContextKey<boolean>;
	private inputMenuActions: readonly IAction[] = [];
	public readonly attachmentModel = this._register(new ChatAttachmentModel());
	private readonly inlineContext: ChatDynamicVariableModel;
	private readonly pasteTarget: ChatWidgetPasteTarget;
	private synchronizingSourceContext = false;
	private readonly status: HTMLDivElement;
	private readonly statusLabel: HTMLSpanElement;
	private readonly workingLogo: ChatWorkingLogo | undefined;
	private readonly dictationPreview: HTMLDivElement;
	private readonly interaction: HTMLDivElement;
	protected readonly inputContainer: HTMLFormElement;
	protected readonly input: IChatInputEditor;
	private readonly inputToolbar: WorkbenchToolBar | undefined;
	private readonly executeMenu: IMenu;
	private readonly executeContext: IContextKeyService;
	private readonly agentPickerHidden: IContextKey<boolean>;
	private readonly executeInstantiation: IInstantiationService;
	private readonly queueDefault: IContextKey<string>;
	private readonly queueContextKeys: { hasText: IContextKey<boolean>; startsTaskCommand: IContextKey<boolean>; running: IContextKey<boolean>; blocked: IContextKey<boolean>; progress: IContextKey<boolean>; };
	private readonly inlineActionsToolbar: WorkbenchToolBar | undefined;
	protected readonly inputFooter: HTMLElement | undefined;
	private readonly changesRow: ChatInputChangesRow;
	private readonly sessionWorkingSet: ChatSessionWorkingSet;
	private readonly canvasPills: CanvasesPillControl | undefined;
	private readonly conversation = observableValue<ChatInputState['conversation']>(this, undefined);
	private readonly hasConversation = observableValue(this, false);
	private readonly secondaryToolbarContainer: HTMLElement | undefined;
	private readonly footerChanged = this._register(new Emitter<void>());
	private workspaceWidget: WorkspacePickerActionItem | undefined;
	private workspaceDelegate: IWorkspacePickerDelegate | undefined;
	private workspaceHost: HTMLElement | undefined;
	private readonly workspacePresentation = this._register(new MutableDisposable<WorkspacePickerActionItem>());
	private permissionWidget: PermissionPickerActionItem | undefined;
	private readonly contextUsageWidget: ChatContextUsageWidget | undefined;
	// Retaining this action keeps the open picker and its focused switch alive when the selection changes.
	private readonly modelAction = new ChatInputAction('ash.chat.input.model', '', '', undefined, true, 'model', () => { });
	private readonly modelPickerPresentationChanged = this._register(new Emitter<void>());
	private updatingToolbarContext = false;
	private readonly modelSelection = this._register(new ChatInputModelSelectionController());
	// The toolbar owns the retained item; commands open it without synthesizing DOM events.
	private modelPickerActionItem: ModelPickerActionItem | undefined;
	private agentPickerActionItem: AgentPickerActionItem | undefined;
	private readonly inputDecorations: InputEditorDecorations | undefined;
	private readonly pickerResponsiveLayout: ChatInputPickerResponsiveLayout | undefined;
	private readonly slashCommands: SlashCommandCatalog;
	private readonly skills = new SkillSelectorCatalog();
	readonly queueHost?: HTMLElement;
	private inputQueue: ChatInputQueue | undefined;
	private state: ChatInputState = { queuedMessages: 0, approvalMode: 'manual', phase: 'loading', canInterrupt: false, models: [], isAutomaticModel: false, slashCommands: [], skillSelectors: [], canSelectAgent: false };
	private toolbarState: ChatInputToolbarState = { voiceAvailable: false, voiceActive: false, voiceConnecting: false, voiceConnected: false, canSubmit: false, hasInput: false, canInterrupt: false, inputKind: 'message', models: [], isAutomaticModel: false, canSelectAgent: false };
	private draftPlaceholder: string | undefined;
	private onboardingPlaceholder: string | undefined;
	private placeholderPreview: string | undefined;
	private serverSlashCommands: ChatInputState['slashCommands'] = [];
	private skillSelectors: ChatInputState['skillSelectors'] = [];
	private readonly dictationSession: DictationInput;
	private readonly dictationWaveform = this._register(new Action('ash.chat.input.dictationWaveform', '', '', false));
	private dictationSample: { text: string; backend: string; } | undefined;
	private measuringDictation = false;
	private measureWholeDraft = false;
	protected visible = true;
	private draftRevision = 0;
	private textRevision = 0;
	private acceptingContext = false;
	private submitting = false;
	// Retained panes can change conversation without disposing their editor.
	private inputLifecycle = new AbortController();

	constructor(
		container: HTMLElement,
		delegate: ChatInputDelegate,
		contextMenuService: IContextMenuService,
		contextViewService: IContextViewService,
		private readonly accessibleViewService: IAccessibleViewService,
		private readonly notifications: INotificationService,
		editorProvider: Pick<IChatInputEditorProvider, 'create'> = ChatInputEditors,
		private readonly additionalActions: readonly IAction[] = [],
		private readonly options: ChatInputPartOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatSpeechToTextService private readonly speechToText: IChatSpeechToTextService,
		@IVoiceInputModeService private readonly voiceInputMode: IVoiceInputModeService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IMenuService menuService: IMenuService,
		@IChatAttachmentResolveService private readonly attachmentResolver: IChatAttachmentResolveService,
		@IImageResizeService private readonly imageResize: IImageResizeService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IChatInputNoticeHubService private readonly noticeHub: IChatInputNoticeHubService,
		@IChatInputNotificationService private readonly inputNotifications: IChatInputNotificationService,
		@IDictationOnboardingService private readonly dictationOnboarding: IDictationOnboardingService,
		@IVoiceModeOnboardingService private readonly voiceOnboarding: IVoiceModeOnboardingService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IActionViewItemService private readonly presentations: IActionViewItemService,
		@IChatWidgetService private readonly chatWidgets: IChatWidgetService,
		@ICommandService private readonly commands: ICommandService,
		@IChatSlashCommandService private readonly clientCommands: IChatSlashCommandService,
		@IScreenshotToolService private readonly imageEditors: IScreenshotToolService,
		@IChatUserImageAttachmentService private readonly userImages: IChatUserImageAttachmentService,
		@IChatContextService private readonly providedContexts: IChatContextService,
		@ILanguageModelToolsService readonly languageModelTools: ILanguageModelToolsService,
	) {
		super();
		const lifecycle = instantiationService.invokeFunction(accessor => accessor.getOptional(ILifecycleService));
		if (lifecycle?.registerWindowReuseBlocker) {
			this._register(lifecycle.registerWindowReuseBlocker(() => this.speechToText.isBusy || this.delegate.voiceConversation?.isActive === true));
		}
		// Client commands have their own host-neutral handlers; product and server commands belong to Code.
		const localCommands = () => delegate.executeServerCommand
			? DesktopSlashCommands.filter(command => delegate.isLocalSlashActionAvailable?.(command.actionId) !== false)
			: [];
		this.slashCommands = new SlashCommandCatalog(localCommands(), []);
		if (delegate.executeServerCommand && delegate.isLocalSlashActionAvailable) {
			this._register(CommandsRegistry.onDidChangeCommands(() => this.slashCommands.setLocalCommands(localCommands())));
		}
		const ownerDocument = container.ownerDocument;
		this.delegate = delegate;
		const updateClientCommands = () => {
			this.slashCommands.setClientCommands(clientCommands.getCommands().filter(command => {
				if (command.ui) return !command.ui.requiresTaskInput || !this.replyOnly && !!delegate.executeServerCommand;
				if (command.command === 'btw' && !delegate.supportsInlineFollowUps) return false;
				return !this.replyOnly || !!options.replySideChat && (command.command === ProductSlashCommands.side.name || command.command === 'btw');
			}));
		};
		updateClientCommands();
		this._register(clientCommands.onDidChangeCommands(updateClientCommands));
		this.history = this._register(instantiationService.createInstance(ChatHistoryNavigator<InputHistoryDraft>));
		this.element = h(ownerDocument, 'div');
		this.element.className = `ash-chat-input-part ${chatInputStackClass}`;
		container.append(this.element);
		this._register(instantiationService.createInstance(ChatInputNotificationWidget, {
			container: this.element,
			noticeHost: this.noticeHost,
			inputUri: this.inputUri,
			hostVisible: this.notificationVisible,
			focusInput: () => { if (!this.isDisposed && this.visible) this.focus(); },
			modelSelection: { openPicker: () => this.openModelPicker() },
		}));
		this._register(toDisposable(() => this.clearInputNotifications()));
		this.attachmentHintContainerElement = h(ownerDocument, 'div', { className: `ash-chat-input-notice-slot ${chatInputStackSlotClass}` });
		this.element.append(this.attachmentHintContainerElement);
		this.voiceOnboardingContainer = h(ownerDocument, 'div', { className: `ash-chat-input-notice-slot ${chatInputStackSlotClass}` });
		this.dictationOnboardingContainer = h(ownerDocument, 'div', { className: `ash-chat-input-notice-slot ${chatInputStackSlotClass}` });
		this.element.append(this.voiceOnboardingContainer, this.dictationOnboardingContainer);
		const context = this._register(contextKeys.createScoped(this.element));
		this.attachEnabled = canAttach.bindTo(context);
		this.deepSearch = deepSearchSelected.bindTo(context);
		attachFilesOnly.bindTo(context).set(!!delegate.draft);
		this.agentPickerHidden = ChatContextKeys.agentPickerHidden.bindTo(context);
		ChatContextKeys.replyOnlyInput.bindTo(context).set(this.replyOnly);
		ChatContextKeys.replySideChatInput.bindTo(context).set(this.replyOnly && options.replySideChat === true);
		this.executeContext = context;
		this.queueContextKeys = {
			hasText: ChatContextKeys.inputHasText.bindTo(context), running: ChatContextKeys.requestInProgress.bindTo(context),
			startsTaskCommand: ChatContextKeys.inputStartsTaskCommand.bindTo(context),
			blocked: ChatContextKeys.inputBlocked.bindTo(context), progress: ChatContextKeys.transcriptProgressActive.bindTo(context),
		};
		this.executeInstantiation = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, context])));
		this.executeMenu = this._register(menuService.createMenu(MenuId.ChatExecute, context, { emitEventsForSubmenuChanges: true }));
		this.queueDefault = context.createKey(`config.${ChatConfiguration.RequestQueueingDefaultAction}`, this.defaultFollowUpAction());
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatConfiguration.RequestQueueingDefaultAction)) this.queueDefault.set(this.defaultFollowUpAction());
		}));

		const cursorAtTop = ChatContextKeys.inputCursorAtTop.bindTo(context);
		this.status = h(ownerDocument, 'div');
		this.status.className = 'ash-chat-status';
		this.status.setAttribute('role', 'status');
		this.status.hidden = true;
		this.statusLabel = h(ownerDocument, 'span');
		if (!delegate.responseProgressInTranscript) {
			this.workingLogo = this._register(instantiationService.createInstance(ChatWorkingLogo, ownerDocument));
			this.workingLogo.setVisible(false);
			this.status.append(this.workingLogo.domNode);
		}
		this.status.append(this.statusLabel);
		this._register(setupLabelHover(this.status));
		this.dictationPreview = h(ownerDocument, 'div');
		this.dictationPreview.className = 'ash-chat-dictation-preview';
		this.dictationPreview.setAttribute('aria-hidden', 'true');
		this.dictationPreview.hidden = true;
		this.interaction = h(ownerDocument, 'div');
		this.interaction.className = 'ash-chat-interaction';
		const interactionContext = this._register(context.createScoped(this.interaction));
		this.elicitationFocused = interactionContext.createKey('chatElicitationFocused', false);
		this.interaction.setAttribute('aria-live', 'polite');
		this.followups = this._register(new ChatFollowups(ownerDocument, prompt => {
			if (!this.canUseFollowups()) return;
			this.appendToDraft(prompt);
			this.focus();
		}));
		const { layoutPreference } = options;
		const surface = this._register(new ChatInputSurface(this.element, contextMenuService, {
			instantiationService,
			contextKeyService: context,
			createEditor: editorHost => {
				const editorContext = this._register(context.createScoped(editorHost));
				ChatContextKeys.inChatInput.bindTo(editorContext).set(true);
				const dictationConfigured = ChatContextKeys.speechToTextConfigured.bindTo(editorContext);
				dictationConfigured.set(this.speechToText.isConfigured);
				this._register(this.speechToText.onDidChangeState(() => dictationConfigured.set(this.speechToText.isConfigured)));
				return editorProvider.create({
					inputUri: this.inputUri,
					container: editorHost,
					placeholder: 'Ask Ash',
					ariaLabel: options.inputLabel ?? 'Chat message',
					slashCommands: this.slashCommands,
					skills: this.skills,
					hostCompletions: true,
					imageAnnotationTarget: () => this.getImageAnnotationTarget(),
				});
			},
			submit: () => {
				const lifecycle = this.inputLifecycle.signal;
				const submit = this.delegate.draft || this.options.embedded ? this.acceptInput() : this.commands.executeCommand(this.followUpCommand(), this.executionContext());
				void submit.catch(error => {
					if (!this.isDisposed && !lifecycle.aborted && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
				});
			},
			modelPickerPosition: options.modelPickerPosition,
			layout: options.layout,
			preferredRows: layoutPreference && derived(reader => {
				const layout = layoutPreference.read(reader);
				if (layout === 'compact') return 'inline';
				if (layout === 'stacked' || !this.hasConversation.read(reader)) return 'tall';
				return 'auto';
			}),
			renderCompactControls: options.renderCompactControls,
			actionViewItemProvider: action => this.createToolbarViewItem(action, contextViewService),
		}));
		this.inputContainer = surface.form;
		this.inputContainer.classList.add(chatInputStackSlotClass);
		setChatInputStackSlot(this.inputContainer, ChatInputStackSlot.Standalone);
		this.input = surface.editor;
		const draft = delegate.draft;
		this.stagedFiles = this._register(new StagedFileList(this.inputContainer, draft ? {
			imageAnnotationTarget: () => this.getImageAnnotationTarget(),
			readImage: draft.readImage,
			removeFile: id => { this.focus(); draft.removeFile(id); },
			retryFile: id => { this.focus(); void draft.retryFile(id).catch(error => this.notifications.error(error)); },
		} : {
			imageAnnotationTarget: () => this.getImageAnnotationTarget(),
			readImage: async id => (await this.inlineContext.stagedMedia.find(item => item.id === id)?.resolve())?.content,
			removeFile: id => {
				const item = this.inlineContext.stagedMedia.find(item => item.id === id);
				if (!item) return;
				this.focus();
				this.attachmentModel.delete(id);
				announceStatus(localize('chat.context.removed', 'Removed {0}', item.name));
			},
		}, instantiationService));
		this.inputToolbar = surface.toolbar;
		this.inlineActionsToolbar = surface.inlineActionsToolbar;
		this.inputFooter = surface.footer;
		if (options.footerPermissions && this.inputFooter) {
			this.createFooterPermissionPicker(this.inputFooter, options.footerPermissions);
		}
		if (options.agentWindowControls && this.inputFooter) {
			this._register(onDidChangeLanguage(() => this.updatePlaceholder()));
		}
		if (this.inputToolbar) {
			this.pickerResponsiveLayout = this._register(new ChatInputPickerResponsiveLayout(this.inputToolbar.element));
		}
		const editor = this.input.codeEditor;
		const editorKeys = editor?.invokeWithinContext(accessor => accessor.getOptional(IContextKeyService));
		if (editorKeys) {
			// Keep suggestion visibility local to this input without observing every editor DOM change.
			const updateSuggestions = () => this.element.classList.toggle('ash-chat-input-suggest-visible', !!editorKeys.getValue('suggestWidgetVisible'));
			this._register(editorKeys.onDidChangeContext(event => {
				if (event.keys.has('suggestWidgetVisible')) updateSuggestions();
			}));
			updateSuggestions();
		}
		const focus = editor ? { onDidFocus: editor.onDidFocusEditorText, onDidBlur: editor.onDidBlurEditorText }
			: this._register(trackFocus(this.input.element));
		const navigation = this._register(registerAndCreateHistoryNavigationContext(context.getContextKeyService(this.input.element), {
			element: this.input.element,
			onDidFocus: focus.onDidFocus,
			onDidBlur: focus.onDidBlur,
			showPreviousValue: () => this.navigateHistory('previous'),
			showNextValue: () => this.navigateHistory('next'),
		}));
		const updateHistoryNavigation = () => {
			const atTop = this.input.isAtHistoryBoundary('previous');
			cursorAtTop.set(atTop);
			navigation.historyNavigationBackwardsEnablement.set(this.history.available && (this.history.active || atTop));
			navigation.historyNavigationForwardsEnablement.set(this.history.available && (this.history.active || this.input.isAtHistoryBoundary('next')));
		};
		this._register(this.history.onDidChangeActive(updateHistoryNavigation));
		this._register(this.input.onDidChange(updateHistoryNavigation));
		this._register(focus.onDidFocus(updateHistoryNavigation));
		if (editor) {
			this._register(editor.onDidChangeCursorSelection(updateHistoryNavigation));
			this._register(editor.onDidLayoutChange(updateHistoryNavigation));
		} else {
			// Textarea selectionchange can lag the next key in a held arrow sequence.
			for (const event of ['keyup', 'click', 'select', 'selectionchange'] as const) {
				this._register(addDisposableListener(this.input.element, event, updateHistoryNavigation));
			}
		}
		updateHistoryNavigation();
		this.inlineContext = this._register(new ChatDynamicVariableModel(this.input, this.attachmentModel, options.stageImages));
		this.pasteTarget = this._register(instantiationService.createInstance(ChatWidgetPasteTarget, this.input, this.inlineContext, this.attachmentModel));
		this._register(addDisposableListener(this.inputContainer, 'keydown', (event: KeyboardEvent) => {
			if ((isMacintosh ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey && (event.key === 'u' || event.key === 'U')) {
				stopEvent(event);
				this.triggerUploadOrAddFiles();
			}
		}));
		if (this.input.codeEditor) {
			this.inputDecorations = this._register(new InputEditorDecorations(this.input.codeEditor,
				() => this.visible && !this.state.aiDisabled ? this.state.selectedAgent : undefined));
			if (!delegate.draft) this._register(instantiationService.createInstance(BuiltinDynamicCompletions, this.input, {
				getAttachments: () => this.contexts,
				getSessionId: () => this.state.conversation?.sessionId,
				acquire: (prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>, signal: AbortSignal) => this.attachmentModel.acquireContext(prepare, AbortSignal.any([signal, this.inputLifecycle.signal]), (attachments) => {
					if (!this.visible) { throw new CancellationError(); }
					if (!this.supportsImages() && attachments.some(attachment => attachment.kind === 'image')) { throw new Error(localize('chat.image.unsupported', 'The selected model does not support images')); }
					for (const attachment of attachments) { this.pasteTarget.addInlineReference(attachment); }
					for (const attachment of attachments) { announceStatus(localize('chat.context.added', 'Added {0}', attachment.name)); }
					return this.contexts;
				}).catch(error => {
					if (!isCancellationError(error)) { this.notifications.error(error); }
					throw error;
				}),
			}));
		}
		if (!delegate.draft && this.input.codeEditor && this.input.getModel) {
			this._register(instantiationService.createInstance(ChatConversationCompletions, this.input, {
				getDestination: () => {
					const { conversation, draftIdentity, draftReferenceProviderId } = this.state;
					return conversation ?? (draftIdentity && draftReferenceProviderId ? { providerId: draftReferenceProviderId, draft: draftIdentity } : undefined);
				},
				accept: async (replacement, attachment, signal) => {
					const accepted = await this.acceptContextCompletion(replacement, async () => [attachment], signal);
					if (accepted?.length && !signal.aborted) announceStatus(localize('chat.context.added', 'Added {0}', attachment.name));
				},
			} satisfies ChatConversationCompletionHost));
			this._register(instantiationService.createInstance(ChatPasteProvidersFeature, this.input, () => this.inputLifecycle.signal, () => this.supportsImages()));
		}
		this.secondaryToolbarContainer = options.renderSecondaryToolbar === false
			? undefined
			: this.createSecondaryToolbar();
		const contextHost = options.contextUsageInFooter ? this.inputFooter : this.secondaryToolbarContainer;
		if (contextHost) {
			const presentation = options.contextUsageInFooter ? 'bar' : 'ring';
			this.contextUsageWidget = this._register(instantiationService.createInstance(ChatContextUsageWidget, contextHost, presentation));
			if (contextHost === this.secondaryToolbarContainer) this.status.before(this.contextUsageWidget.domNode);
		}
		this.changesRow = this._register(instantiationService.createInstance(ChatInputChangesRow, this.element, () => {
			void this.runSecondaryAction(async () => { await this.delegate.openChanges?.(this.state.changesRevision); });
		}, () => this.focus(), this.delegate.readWorkspaceChanges));
		this.sessionWorkingSet = this._register(instantiationService.createInstance(ChatSessionWorkingSet, this.changesRow.actionsDomNode,
			async (revision: string, file: ChatChangedFileTarget) => {
				const lifecycle = this.inputLifecycle.signal;
				try {
					await this.delegate.openChanges?.(revision, file);
				} catch (error) {
					if (!this.isDisposed && !lifecycle.aborted) this.notifications.error(toErrorMessage(error));
				}
			}, () => { if (this.visible) this.focus(); }));
		const canvasContexts = instantiationService.getOptional(ICanvasContextService);
		if (canvasContexts) {
			this.canvasPills = this._register(instantiationService.createInstance(CanvasesPillControl, this.element, derived((reader: IReader) => {
				const conversation = this.conversation.read(reader);
				return conversation ? canvasContexts.contexts.read(reader).find(context => context.owner.session.path.slice(1) === conversation.sessionId && context.owner.chat.path.slice(1) === conversation.threadId) : undefined;
			}), () => this.focus()));
		}
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 95, name: `chatAttachments-${type}-${generateUuid()}`,
				getProvider: () => {
					const focused = this.element.ownerDocument.activeElement as HTMLElement | null;
					const plan = this.state.interaction?.request;
					if (plan?.type === 'userInput' && plan.request.planReview && focused?.closest('.ash-chat-plan-review')
						&& this.interaction.contains(focused) && this.visible && !this.interaction.hidden) {
						const review = plan.request.planReview;
						const reason = plan.request.questions.find(question => question.id === review.decisionQuestionId)?.question;
						return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type },
							() => type === AccessibleViewType.Help ? this.getAccessibilityHelpContent()
								: [localize('chat.planReview.title', 'Review proposed plan'), reason, renderChatMarkdownPlaintext(review.markdown)].filter(Boolean).join('\n\n'),
							() => focused.isConnected ? focused.focus() : this.focus(), AccessibilityVerbositySettingId.Chat);
					}
					const resultReview = focused?.closest<HTMLElement>('.ash-chat-tool-result-review');
					if (resultReview && this.interaction.contains(resultReview) && this.visible && !this.interaction.hidden) {
						return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type },
							() => type === AccessibleViewType.Help ? this.getAccessibilityHelpContent()
								: [resultReview.getAttribute('aria-label'), ...[...resultReview.querySelectorAll('p, pre, button, figcaption')].map(element => element.textContent), ...[...resultReview.querySelectorAll('img')].map(image => image.alt)].filter(Boolean).join('\n'),
							() => focused?.isConnected ? focused.focus() : this.focus(), AccessibilityVerbositySettingId.Chat);
					}
					if (focused && this.canvasPills?.domNode.contains(focused)) {
						const provider = new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type }, () => type === AccessibleViewType.View ? this.canvasPills!.getAccessibleContent() : localize('canvas.pillHelp', 'Canvas buttons open interactive pages from this chat. Use Tab to reach an Open Canvas or Close Canvas button, and Enter or Space to activate it. Close Canvas ends its page. Closing the editor tab only hides it; use its Canvas button or Open Canvas to reopen it. Canvas actions do not attach content to the message.'), () => focused.isConnected ? focused.focus() : this.focus(), AccessibilityVerbositySettingId.Chat);
						provider.onDidChangeContent = this.canvasPills.onDidChangeContent;
						return provider;
					}
					const agentPreview = focused?.closest<HTMLElement>('.ash-chat-agent-hover');
					if (agentPreview && this.input.codeEditor && agentPreview.dataset.chatInputId === this.input.codeEditor.getId()) {
						return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type },
							() => type === AccessibleViewType.Help ? this.getAccessibilityHelpContent()
								: [...agentPreview.children].map(element => element.textContent).join('\n'),
							() => focused?.isConnected ? focused.focus() : this.focus(), AccessibilityVerbositySettingId.Chat);
					}
					const footerFocused = focused && (this.inputFooter?.contains(focused) || this.secondaryToolbarContainer?.contains(focused));
					const changesFocused = focused && this.changesRow.domNode.contains(focused);
					const referencePreview = focused?.closest<HTMLElement>('.ash-chat-context-reference-preview');
					const previewAttachment = referencePreview && this.inlineContext.variables.find(reference => reference.id === referencePreview.dataset.attachmentId);
					const previewName = previewAttachment?.name ?? this.state.draft?.files.find(file => file.id === referencePreview?.dataset.attachmentId)?.name;
					const previewOwned = !!referencePreview && previewName !== undefined;
					const composerHelpFocused = type === AccessibleViewType.Help && focused && this.element.contains(focused);
					if (!focused || (!composerHelpFocused && !previewOwned && !footerFocused && !changesFocused && !this.input.element.contains(focused) && !this.inputToolbar?.element.querySelector('[data-action-id="ash.chat.input.attach"]')?.contains(focused))) { return undefined; }
					if ((footerFocused || changesFocused) && type === AccessibleViewType.View) { return undefined; }
					if (type === AccessibleViewType.View && this.contexts.length === 0 && !previewOwned) { return undefined; }
					return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type }, () => {
						if (previewOwned) {
							if (previewAttachment?.terminalSnapshot) return localize('terminal.chat.previewAccessibility', 'Saved terminal output: {0}\nThis preview is read only and retains the output captured when attached. Press Escape or Close terminal preview to return to the message.\n\n{1}', previewAttachment.name, previewAttachment.terminalSnapshot.text);
							if (referencePreview.getAttribute('aria-busy') === 'true') return localize('chat.context.imageLoading', 'Loading preview: {0}', previewName);
							const image = referencePreview.querySelector<HTMLImageElement>(':scope > .ash-chat-image-hover > img');
							if (!image?.naturalWidth) return localize('chat.context.previewFailed', 'Preview unavailable: {0}', previewName);
							return localize('chat.context.imagePreviewAccessibility', 'Image preview: {0}\nDimensions: {1} × {2}\nPress Escape or activate Close image preview to return. This view identifies the image; it does not describe its contents.', previewName, image.naturalWidth, image.naturalHeight);
						}
						const names = this.contexts.map(attachment => attachment.name).join('\n');
						return type === AccessibleViewType.View ? names : this.getAccessibilityHelpContent();
					}, () => focused.isConnected ? focused.focus() : this.focus(), AccessibilityVerbositySettingId.Chat);
				},
			}));
		}

		this.dictationSession = this._register(instantiationService.createInstance(DictationInput, this.input, this.dictationPreview, () => this.visible, () => this.delegate.openModelSettings('dictation'), 'chat'));
		this._register(this.voiceInputMode.voiceAvailable.onDidChange(() => this.options.embedded ? this.renderToolbar() : this.renderToolbarActions()));
		this._register(this.voiceInputMode.dictationAvailable.onDidChange(() => this.renderToolbarActions()));
		let previousDictationLabel: string | undefined;
		const renderDictation = (): void => {
			const label = this.dictationSession.preparationLabel ?? this.dictationPlaceholder;
			if (label && label !== previousDictationLabel && this.visible) announceStatus(label);
			previousDictationLabel = label;
			this.updatePlaceholder();
			this.renderStatus();
			this.renderToolbarActions();
		};
		this._register(Event.any(this.speechToText.onDidChangeState, Event.map(this.dictationSession.onDidChange, () => this.speechToText.state))(() => {
			if (this.dictationSession.isActive && this.speechToText.state === ChatSpeechToTextState.Recording && !this.measuringDictation) {
				this.measuringDictation = true;
				this.measureWholeDraft = !this.input.codeEditor && this.input.value.length === 0;
				this.dictationSample = undefined;
			}
			if (!this.speechToText.isBusy) this.measuringDictation = false;
			if (this.dictationSession.isStarting) this.inputNotifications.deleteNotification(this.notificationId('dictation'));
			renderDictation();
		}));
		this._register(this.speechToText.onDidUpdateTranscript(event => {
			if (this.dictationSession.isActive && this.measureWholeDraft && event.finalizedText) this.dictationSample = { text: event.finalizedText, backend: this.speechToText.currentBackend };
		}));
		const onDidChangeDictationPreparation = Event.any(this.speechToText.onDidChangePreparingModel, this.speechToText.onDidChangeDownloadingModel);
		this._register(onDidChangeDictationPreparation(renderDictation));
		this._register(this.dictationSession.onDidEnd(error => {
			// The speech service can become idle before the input session releases its active state.
			renderDictation();
			if (error) { this.publishDictationError(error); }
		}));
		if (!this.secondaryToolbarContainer) this.element.append(this.status);
		this.element.append(this.dictationPreview, this.interaction, this.followups.domNode, this.changesRow.domNode, this.sessionWorkingSet.domNode, this.inputContainer);
		if (options.agentWindowControls && !this.delegate.draft) {
			this.queueHost = h(this.element.ownerDocument, 'div', { className: 'ash-chat-input-queue' });
			this.queueHost.hidden = true;
			this.inputContainer.before(this.queueHost);
		}
		if (this.canvasPills) { this.element.insertBefore(this.canvasPills.domNode, this.changesRow.domNode); }
		if (this.inputFooter) this.element.append(this.inputFooter);
		if (this.secondaryToolbarContainer) this.element.append(this.secondaryToolbarContainer);
		refreshChatInputStack(this.element);
		this.updateNoticeHosts();
		this._register(focus.onDidFocus(() => {
			this.inputContainer.classList.add('focused');
			setChatInputStackInputFocused(this.inputContainer, true);
			const hint = this.accessibleViewService.getOpenAriaHint(AccessibilityVerbositySettingId.Chat);
			if (hint) { announceStatus(hint); }
		}));
		this._register(focus.onDidBlur(() => {
			this.inputContainer.classList.remove('focused');
			setChatInputStackInputFocused(this.inputContainer, false);
		}));
		this._register(this.input.onDidChange(() => {
			if (!this.applyingModelDraft && this.state.draft?.text !== this.input.value) this.delegate.draft?.setText(this.input.value);
			if (!this.applyingHistory && this.draftSkills) this.draftSkills = { text: this.input.value, references: this.skills.referencesIn(this.input.value, this.draftSkills.references) };
			this.textRevision++;
			this.draftRevision++;
			if (!this.applyingHistory) { this.history.reset(); this.historyInputRevision++; }
			this.inputChanges.fire();
			this.renderStatus();
			this.renderToolbar();
		}));
		this._register(addDisposableListener(this.input.element, 'keydown', event => this.handleInputKeyDown(event), true));

		this._register(this.inlineContext.onDidChangeReferences(() => {
			this.draftRevision++;
			this.renderToolbar();
			this.inputChanges.fire();
		}));
		this._register(this.inlineContext.onDidRemoveReference(context => {
			if (context.lifetime === 'source' && !this.synchronizingSourceContext) this.attachmentModel.delete(context.id);
		}));
		this._register(this.attachmentModel.onDidChange(() => {
			if (!draft) {
				const files = this.inlineContext.stagedMedia.map(item => ({
					id: item.id, name: item.name, status: 'ready' as const, audio: item.kind === 'audio' ? item : undefined,
				}));
				this.stagedFiles.render({ files, readOnly: false });
			}
			this.draftRevision++;
			this.renderToolbar();
			this.inputChanges.fire();
		}));
		this._register(this.attachmentModel.onDidChangePendingContext(() => {
			this.draftRevision++;
			if (!this.applyingHistory) { this.history.reset(); this.historyInputRevision++; }
			this.renderToolbar();
			this.inputChanges.fire();
		}));
		this._register(addDisposableListener(this.inputContainer, 'paste', event => {
			const transfer = event.clipboardData;
			if (!transfer?.files?.length) return;
			stopEvent(event);
			const before = this.attachmentModel.attachments;
			const signal = this.inputLifecycle.signal;
			void this.attachFiles(contextKeys.getValue(IsSessionsWindowContext.key) ? transfer : [...transfer.files], signal).then(() => {
				if (!signal.aborted && !this.isDisposed) {
					this.userImages.didAttachImages({ inputUri: this.inputUri, attachmentIds: getAddedImageIds(before, this.attachmentModel.attachments), gesture: 'paste' });
				}
			});
		}, true));
		this._register(instantiationService.createInstance(ChatDragAndDrop, this, () => this.state.conversation,
			(files: readonly ChatFileSource[], signal: AbortSignal) => this.prepareFiles(files, signal)))
			.addOverlay(this.inputContainer, this.inputContainer, delegate.draft ? () => this.state.draft?.canAttachFiles === true : undefined);
		if (!surface.attachmentToolbar) {
			// The regular composer places input menu actions alongside its model and execution controls.
			const inputMenu = this._register(menuService.createMenu(MenuId.ChatInput, context, { emitEventsForSubmenuChanges: true }));
			const updateInputActions = () => {
				this.inputMenuActions = inputMenu.getActions({ shouldForwardArgs: true }).flatMap(([, actions]) => actions);
			};
			updateInputActions();
			this._register(inputMenu.onDidChange(() => {
				updateInputActions();
				this.renderToolbarActions();
			}));
		}
		this._register(this.executeMenu.onDidChange(() => this.renderToolbarActions()));
		this._register(presentations.onDidChange(menu => { if (menu === MenuId.ChatExecute) this.renderToolbarActions(); }));
		this.renderToolbarActions();
		if (options.statusText) {
			this._register(this.onDidChangeInput(() => this.renderStatus()));
			this.renderStatus();
		}
		this._register(toDisposable(() => this.element.remove()));
		this._register(toDisposable(() => this.inputLifecycle.abort()));
		this._register(toDisposable(() => this.conversationDrafts.clear()));
		this._register(toDisposable(() => { this.logDictationSample(false); void this.stopDictation().catch(() => undefined); }));
	}

	public setHistoryScope(scope: string | undefined): void {
		if (!this.history.setScope(scope)) return;
		this.historyInputRevision++;
		this.historySearch.clear();
	}

	private captureHistoryDraft(): InputHistoryDraft {
		return {
			deepSearch: this.deepSearch.get(), text: this.input.value,
			selection: this.input.getSelection(), attachments: this.contexts,
			skills: this.draftSkills?.text === this.input.value ? this.draftSkills.references : this.skills.referencesIn(this.input.value),
		};
	}

	private applyHistoryDraft(draft: InputHistoryDraft): void {
		this.inputChanges.pause();
		this.applyingHistory = true;
		try {
			this.setInputValue(draft.text);
			this.deepSearch.set(!!draft.deepSearch && this.supportsDeepSearch);
			this.setReferenceState(draft.attachments);
			this.input.setSelection(draft.selection);
			this.draftSkills = { text: draft.text, references: draft.skills };
		} finally {
			this.applyingHistory = false;
			// Draft consumers must observe references and selection together with the restored text.
			if (!this.isDisposed) this.inputChanges.resume();
		}
	}

	private applyHistoryEntry(entry: MessageHistoryEntry): void {
		this.applyingHistory = true;
		try {
			this.setInputValue(entry.text);
			this.input.setSelection({ anchor: entry.text.length, active: entry.text.length });
			this.attachmentModel.cancelPendingContext();
			this.setReferenceState([]);
			this.draftSkills = undefined;
		} finally {
			this.applyingHistory = false;
		}
		announceStatus(localize('chat.history.recalled', 'Recalled input. Press Escape to restore your draft.'));
	}

	private handleInputKeyDown(event: KeyboardEvent): void {
		if (event.isComposing || event.defaultPrevented) return;
		if (event.ctrlKey && !event.shiftKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'r') {
			stopEvent(event);
			if (!this.history.available) {
				this.notifications.info(localize('chat.history.unavailable', 'Input history is unavailable on this connection.'));
				return;
			}
			this.showHistorySearch();
			return;
		}
		const codeEditor = this.input.codeEditor;
		const completing = codeEditor && SuggestController.get(codeEditor)?.widget.visible;
		if (event.key === 'Escape' && completing) return;
		if (event.key === 'Escape' && this.dictationSession.isActive) {
			stopEvent(event);
			void this.dictationSession.cancel().catch(() => undefined);
			return;
		}
		if (event.key === 'Escape' && this.history.active) {
			stopEvent(event);
			const draft = this.history.restore();
			if (draft) this.applyHistoryDraft(draft);
			return;
		}
		if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
		if (event.key === 'Escape' && this.options.agentWindowControls && this.toolbarState.canInterrupt) {
			stopEvent(event);
			if (!event.repeat) void this.interrupt();
			return;
		}
	}

	private navigateHistory(direction: 'previous' | 'next'): void {
		if (!this.visible || !this.history.available || !this.history.active && !this.input.isAtHistoryBoundary(direction)) return;
		const revision = this.historyInputRevision;
		const operation = direction === 'previous' ? this.history.previous(this.captureHistoryDraft()) : this.history.next();
		void operation.then(result => {
			if (!result || this.isDisposed || revision !== this.historyInputRevision) return;
			if (result.kind === 'history') this.applyHistoryEntry(result.entry);
			else this.applyHistoryDraft(result.draft);
		}).catch(error => {
			if (!this.isDisposed && revision === this.historyInputRevision) this.notifications.error(localize('chat.history.readFailed', 'Could not read input history: {0}', String(error)));
		});
	}

	private showHistorySearch(): void {
		this.historySearch.clear();
		this.history.invalidatePending();
		const draft = this.captureHistoryDraft();
		const revision = this.historyInputRevision;
		const resources = new DisposableStore();
		const picker = resources.add(this.quickInput.createQuickPick<HistorySearchItem>());
		this.historySearch.value = resources;
		picker.placeholder = localize('chat.history.searchPlaceholder', 'Search input history. Enter restores the selected text; Escape keeps your draft.');
		picker.ariaLabel = localize('chat.history.searchLabel', 'Search input history');
		picker.sortByLabel = false;
		picker.filterValue = () => '';
		let accepted = false;
		let closed = false;
		let generation = 0;
		let entries: HistorySearchItem[] = [];
		resources.add(toDisposable(() => { closed = true; generation++; }));
		const load = async (text: string, before?: string): Promise<void> => {
			const token = ++generation;
			picker.busy = true;
			if (!before) { picker.items = []; entries = []; }
			try {
				const page = await this.history.search(text, before);
				if (closed || this.isDisposed || token !== generation) return;
				const rows: HistorySearchItem[] = page.entries.map(entry => ({
					kind: 'entry', entry, label: entry.text.split(/\r?\n/u)[0] || entry.text,
					detail: entry.text, description: new Date(entry.submittedAtMs).toLocaleString(),
				}));
				entries = before ? [...entries, ...rows] : rows;
				picker.items = page.nextBefore ? [...entries, { kind: 'more', before: page.nextBefore, label: localize('chat.history.loadMore', 'Load more inputs') }] : entries;
			} catch (error) {
				if (!closed && !this.isDisposed && token === generation) this.notifications.error(localize('chat.history.readFailed', 'Could not read input history: {0}', String(error)));
			} finally {
				if (!closed && token === generation) picker.busy = false;
			}
		};
		resources.add(picker.onDidChangeValue(text => { void load(text); }));
		resources.add(picker.onDidAccept(() => {
			const item = picker.selectedItems[0];
			if (!item) return;

			if (item.kind === 'more') { void load(picker.value, item.before); return; }
			if (!this.isDisposed && revision === this.historyInputRevision) {
				accepted = true;
				this.history.select(item.entry, draft);
				this.applyHistoryEntry(item.entry);
			}
			picker.hide();

		}));
		resources.add(picker.onDidHide(() => {
			if (closed) return;
			closed = true;
			generation++;
			if (!this.isDisposed) {
				if (!accepted && revision === this.historyInputRevision) this.applyHistoryDraft(draft);
				this.focus();
			}
			this.historySearch.clear();
		}));
		picker.show();
		void load('');
	}

	private async submit(draft: InputHistoryDraft, textRevision: number, lifecycle: AbortSignal, operation: () => Promise<void>): Promise<void> {
		if (this.input.codeEditor) notifyDictationSubmitted(this.input.codeEditor);
		this.logDictationSample(true, draft.text);
		if (this.delegate.draft) {
			// The model consumes the draft only after its backing service accepts it.
			await operation();
			return;
		}
		const kind = this.parseInput(this.commandText(draft.text, draft.attachments)).kind === 'command' ? 'command' : 'agent';
		const recordHistory = () => void this.history.record(draft.text, kind).catch(error => {
			if (!this.isDisposed && !lifecycle.aborted) this.notifications.error(localize('chat.history.saveFailed', 'Could not save input history: {0}', String(error)));
		});
		const recordAfterMaterialization = kind === 'agent' && this.history.scope !== undefined && !this.executionContext().widget?.sessionId;
		if (!recordAfterMaterialization) recordHistory();
		// Preparation can finish after the user has started another input; never erase that text.
		const cleared = this.textRevision === textRevision;
		let revision = this.draftRevision;
		if (cleared) {
			this.inputChanges.pause();
			try {
				this.setInputValue('');
				if (this.isDisposed || lifecycle.aborted || !this.visible) return;
				this.setReferenceState([]);
				this.deepSearch.reset();
				this.pasteTarget.addAttachments(draft.attachments.filter(context => context.kind === 'toolSelection'));
				// A consumer can start a new draft as soon as the completed clear is published.
				// Its edits must fall outside the revision owned by this request's recovery.
				revision = this.draftRevision;
			} finally {
				if (!this.isDisposed) this.inputChanges.resume();
			}
		}
		this.renderToolbar();
		try {
			// Clearing the editor notifies owners synchronously and can retire this submission.
			if (this.isDisposed || lifecycle.aborted || !this.visible) return;
			await operation();
			if (this.isDisposed || lifecycle.aborted) return;
			if (recordAfterMaterialization && this.history.scope !== undefined) recordHistory();
		} catch (error) {
			if (!this.isDisposed && !lifecycle.aborted && cleared && this.draftRevision === revision) {
				this.applyHistoryDraft(draft);
				this.renderToolbar();
			}
			throw error;
		}
	}

	focus(): void {
		this.input.focus();
	}

	get inputSignal(): AbortSignal { return this.inputLifecycle.signal; }

	get completionSessionResource(): URI | undefined {
		if (this.delegate.draft || !this.visible || this.state.aiDisabled) return undefined;
		const { conversation, draftReferenceProviderId } = this.state;
		return conversation ? LocalChatSessionUri.forSession(conversation.sessionId, conversation.threadId)
			: LocalChatSessionUri.forDraft(draftReferenceProviderId);
	}

	get completionSkills(): SkillSelectorCatalog | undefined {
		return !this.replyOnly || this.options.replySkills ? this.skills : undefined;
	}

	get inputEditor(): IChatInputEditor['codeEditor'] { return this.input.codeEditor; }
	get inlineReferences(): Pick<ChatDynamicVariableModel, 'variables' | 'onDidChangeReferences' | 'addReference'> { return this.inlineContext; }

	get isSubmitting(): boolean { return this.submitting; }
	get canDiscardDraft(): boolean {
		return !this.isDisposed && !this.submitting && !this.dictationSession.isActive && !this.input.value
			&& !this.state.draft?.files.length && !this.attachmentModel.hasPendingContext && this.attachmentModel.size === 0;
	}

	get changesActionsHost(): HTMLElement { return this.changesRow.domNode; }
	get replyOnly(): boolean { return this.options.replyOnly === true; }
	get changesSummaryVisible(): IObservable<boolean> { return this.changesRow.summaryVisible; }
	get composerForm(): HTMLElement { return this.inputContainer; }
	get usesInlineVoiceControls(): boolean { return this.inlineActionsToolbar !== undefined; }
	get composerFooter(): HTMLElement | undefined { return this.inputFooter; }

	/** Switch the retained composer between its welcome and follow-up layouts. */
	setHasConversation(hasConversation: boolean): void {
		if (!this.options.agentWindowControls || !this.inputFooter || this.hasConversation.get() === hasConversation) return;
		this.hasConversation.set(hasConversation, undefined);
		this.element.classList.toggle('has-conversation', hasConversation);
		this.updatePlaceholder();
		if (this.options.modelPickerPosition === 'inline') {
			this.inputContainer.classList.toggle('model-picker-inline', this.isModelPickerInline);
			this.renderToolbarActions();
		}
	}

	private get isModelPickerInline(): boolean {
		return this.inlineActionsToolbar !== undefined && this.options.modelPickerPosition === 'inline'
			&& !this.hasConversation.get();
	}

	public useResponsiveFooter(getLeadingPickers: () => readonly IChatInputPickerResponsiveLayoutItem[] = () => []): void {
		if (!this.inputFooter) return;
		this.pickerResponsiveLayout?.setFooter(this.inputFooter, () => [
			getLeadingPickers(),
			[
				this.agentPickerActionItem,
				this.isModelPickerInline ? undefined : this.modelPickerActionItem,
				this.permissionWidget,
			].flatMap(item => item && !item.isDisposed ? [item] : []),
		]);
	}

	addContext(attachment: ChatContextAttachment): void {
		if (attachment.lifetime === 'source') this.attachmentModel.addContext(attachment);
		else {
			this.pasteTarget.addAttachments([attachment]);
			this.focus();
		}
		announceStatus(this.inlineContext.shouldStageMedia(attachment)
			? localize('chat.context.added', 'Added {0}', attachment.name)
			: localize('chat.context.insertedReference', 'Inserted {0} at the message cursor', attachment.name));
	}


	protected get contexts(): readonly ChatContextAttachment[] {
		return this.inlineContext.variables;
	}

	private setInputValue(value: string): void {
		if (value !== this.input.value) this.logDictationSample(false);
		// Clearing or restoring a draft is not a user revocation of live App context.
		const synchronizing = this.synchronizingSourceContext;
		this.synchronizingSourceContext = true;
		try { this.input.value = value; }
		finally { this.synchronizingSourceContext = synchronizing; }
	}

	private logDictationSample(submitted: boolean, text = this.input.value): void {
		const sample = this.dictationSample;
		this.dictationSample = undefined;
		if (sample) this.speechToText.logDictationAccuracy({ dictatedText: sample.text, submittedText: text, backend: sample.backend, surface: 'chat', submitted });
	}

	private setReferenceState(contexts: readonly ChatContextAttachment[]): void {
		this.inlineContext.setInputState(contexts);
	}

	/** Context selectors borrow this composer’s pending owner; they retain their own error presentation. */
	acquireContext(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>, signal?: AbortSignal): Promise<readonly ChatContextAttachment[]> {
		if (!this.visible) return Promise.reject(new CancellationError());
		return this.attachmentModel.acquireContext(prepare, signal, (attachments, acquisitionSignal) => {
			// Capabilities can change while a picker, capture or resource read is pending.
			if (!this.supportsImages() && attachments.some(attachment => attachment.kind === 'image')) {
				throw new Error(localize('chat.image.unsupported', 'The selected model does not support images'));
			}
			this.acceptingContext = true;
			try {
				return this.pasteTarget.addAttachments(attachments, acquisitionSignal);
			} finally {
				this.acceptingContext = false;
			}
		});
	}

	async acceptResourceCompletion(resource: URI, isDirectory: boolean, replacement: { start: number; end: number; }, signal: AbortSignal): Promise<void> {
		await this.acceptContextCompletion(replacement, async draftSignal => [await this.attachmentResolver.resolveResourceAttachContext(resource, isDirectory, draftSignal)], signal);
	}

	/** Replaces the completion query only after its context is ready and the input still owns the selection. */
	async acceptContextCompletion(
		replacement: { readonly start: number; readonly end: number; },
		prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>,
		signal: AbortSignal,
	): Promise<readonly ChatContextAttachment[] | undefined> {
		const model = this.input.getModel!();
		const version = model.getVersionId();
		const selection = this.input.getSelection();
		const preparation = new AbortController();
		using edits = this.input.onDidChange(() => preparation.abort());
		using cursor = this.input.codeEditor?.onDidChangeCursorSelection(() => preparation.abort());
		const lifetime = AbortSignal.any([signal, preparation.signal, this.inputLifecycle.signal]);
		try {
			return await this.attachmentModel.acquireContext(
				prepare,
				lifetime,
				(attachments, acquisitionSignal) => {
					const current = this.input.getSelection();
					if (!this.visible || this.state.aiDisabled || model.getVersionId() !== version || current.anchor !== selection.anchor || current.active !== selection.active) {
						throw new CancellationError();
					}
					if (!attachments.length) return [];
					if (!this.supportsImages() && attachments.some(attachment => attachment.kind === 'image')) {
						throw new Error(localize('chat.image.unsupported', 'The selected model does not support images'));
					}
					this.acceptingContext = true;
					try {
						// Stop observing before the accepted reference moves its own cursor.
						edits.dispose();
						cursor?.dispose();
						this.input.setSelection({ anchor: replacement.start, active: replacement.end });
						return this.pasteTarget.addAttachments(attachments, acquisitionSignal);
					} finally {
						this.acceptingContext = false;
					}
				},
			);
		} catch (error) {
			if (!this.isDisposed && !lifetime.aborted && !isCancellationError(error)) {
				this.notifications.error(localize('chat.context.failed', 'Could not add context: {0}', String(error)));
			}
		}
	}

	async captureScreenshot(capture?: ChatImageCapture): Promise<void> {
		if (this.isDisposed || !this.visible || this.attachmentModel.hasPendingContext) return;
		const lifecycle = this.inputLifecycle.signal;
		try {
			if (!capture && !this.supportsImages()) throw new Error(localize('chat.image.unsupported', 'The selected model does not support images'));
			const attachments = await this.acquireContext(async signal => {
				const image = await (capture ? capture(signal) : this.imageEditors.capture(signal));
				const selection = image && !signal.aborted ? await convertBufferToScreenshotVariable(image, this.imageResize) : undefined;
				if (selection && !this.supportsImages()) throw new Error(localize('chat.image.unsupported', 'The selected model does not support images'));
				return selection ? [selection] : [];
			}, lifecycle);
			if (attachments[0]) announceStatus(localize('chat.context.added', 'Added {0}', attachments[0].name));
		} catch (error) {
			if (!this.isDisposed && !lifecycle.aborted && !isCancellationError(error)) this.notifications.error(localize('chat.context.failed', 'Could not add context: {0}', String(error)));
		} finally {
			if (!this.isDisposed && this.visible && !lifecycle.aborted) this.focus();
		}
	}

	/** Reports preparation failures once. Pending submissions still observe the original rejection. */
	async attachFiles(source: readonly File[] | DataTransfer, signal?: AbortSignal): Promise<void> {
		if (this.isDisposed || !this.visible) return;
		try {
			await this.addFiles(source, signal);
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(localize('chat.attach.failed', 'Could not attach files: {0}', String(error)));
		}
	}

	private async addFiles(source: readonly File[] | DataTransfer, signal?: AbortSignal): Promise<void> {
		if (this.delegate.draft) {
			const files = 'files' in source ? [...source.files] : source;
			if (files.length && this.state.draft?.canAttachFiles && !signal?.aborted) await this.delegate.draft.attachFiles(files);
			return;
		}
		const files = 'files' in source ? getChatTransferFiles(source) : source;
		if (!files.length) return;
		await this.acquireContext(draftSignal => this.prepareFiles(files, draftSignal), signal);
		if (!this.isDisposed && this.visible && !signal?.aborted) announceStatus(localize('chat.context.filesAdded', 'Added {0} attachments', files.length));
	}

	/** Capture the owner before a dialog or preview yields control to another composer. */
	private captureInputTarget() {
		const signal = this.inputLifecycle.signal;
		const identity = this.state.draftIdentity;
		const conversation = this.state.conversation;
		const current = () => !signal.aborted && !this.isDisposed && this.visible
			&& this.state.draftIdentity?.id === identity?.id && this.state.draftIdentity?.generation === identity?.generation
			&& this.state.conversation?.sessionId === conversation?.sessionId && this.state.conversation?.threadId === conversation?.threadId;
		return { signal, current };
	}

	private getImageAnnotationTarget(): IChatImageAnnotationTarget | undefined {
		const { signal, current } = this.captureInputTarget();
		const canAttach = () => !this.state.aiDisabled && (this.delegate.draft ? this.state.draft?.canAttachFiles === true : this.supportsImages());
		if (!current() || !canAttach()) return undefined;
		return {
			signal,
			appendComment: text => {
				if (current() && canAttach()) this.appendToDraft(text);
			},
			accessibleHelp: localize('chat.image.annotationHelp', 'Choose Annotate image to draw in the preview. Use Undo stroke or Cancel annotation to make changes, or Done annotating to add the image to this draft.'),
			attach: async (file, previewSignal) => {
				if (!current() || previewSignal.aborted) throw new CancellationError();
				if (!canAttach()) throw new Error(localize('chat.image.annotationAttachUnavailable', 'Could not add the annotated image to this draft.'));
				const lifetime = AbortSignal.any([signal, previewSignal]);
				const existing = new Set(this.state.draft?.files.map(item => item.id));
				const staged = () => this.state.draft?.files.some(item => item.name === file.name && !existing.has(item.id));
				const completion = this.addFiles([file], lifetime);
				if (this.delegate.draft && staged()) {
					// The provider owns upload after it has staged the new file in this draft.
					void completion.catch(error => { if (current()) this.notifications.error(error); });
					return;
				}
				await completion;
				if (!current() || previewSignal.aborted) throw new CancellationError();
				if (this.delegate.draft && !staged()) throw new Error(localize('chat.image.annotationAttachUnavailable', 'Could not add the annotated image to this draft.'));
			},
			focus: () => { if (current()) this.focus(); },
		};
	}

	private async prepareFiles(files: readonly ChatFileSource[], signal: AbortSignal): Promise<readonly ChatContextAttachment[]> {
		using previews = new DisposableStore();
		using cancelPreviews = addDisposableListener(signal, 'abort', () => previews.dispose());
		return await createChatFileAttachments(files, signal, () => this.supportsImages(), this.attachmentResolver, (file, mimeType) => {
			const image = file.type === mimeType ? file : file.slice(0, file.size, mimeType);
			previews.add(this.stagedFiles.showPreparingImage(file.name, image));
		});
	}

	/** Persistence and handoff retain user references; live producer references stay with their owner. */
	protected snapshotDraftReferences(): { text: string; contexts: readonly ChatContextAttachment[]; } {
		return projectChatDraftReferences(this.input.value, this.contexts);
	}

	async captureDraft(): Promise<{ readonly draft: NonNullable<IOpenAgentsWindowOptions['draft']>; clear(): void; } | undefined> {
		const lifecycle = this.inputLifecycle.signal;
		while (this.attachmentModel.hasPendingContext) {
			await this.attachmentModel.resolvePendingContext();
			if (lifecycle.aborted) return undefined;
		}
		if (this.isDisposed || lifecycle.aborted) return undefined;
		const { text, contexts: attachments } = this.snapshotDraftReferences();

		if (!text.trim() && attachments.length === 0) return undefined;
		const revision = this.draftRevision;
		const draft = await captureChatDraft(text, attachments);
		if (this.isDisposed || lifecycle.aborted) return undefined;
		if (this.draftRevision !== revision) throw new Error(localize('chat.draftChangedDuringHandoff', 'The draft changed while opening Agents Window. Try again.'));
		return {
			draft,
			clear: () => {
				if (this.isDisposed || lifecycle.aborted || this.draftRevision !== revision) return;
				this.setInputValue('');
				this.deepSearch.reset();
				this.attachmentModel.cancelPendingContext();
				this.setReferenceState([]);
				this.draftRevision++;
				this.renderToolbar();
				this.inputChanges.fire();
			},
		};
	}

	private checkMediaSupport(kinds: readonly string[], preparing = false): void {
		const image = kinds.includes('image');
		const audio = kinds.includes('audio');
		if (!image && !audio) return;
		const selected = this.state.selectedModelEntry ?? findModelForChatInput(this.state.models, this.state.selectedModel);
		const candidates = this.state.isAutomaticModel ? this.state.models : selected ? [selected] : [];
		const known = candidates.filter(entry => entry.inputModalities != null);
		if (known.some(({ inputModalities }) => (!image || inputModalities?.includes('image')) && (!audio || inputModalities?.includes('audio')))) return;
		if (!candidates.length || known.length < candidates.length) {
			// The catalog may still be loading, or a provider may not declare its modalities.
			if (preparing) this.notifications.warn(localize('chat.media.unknown', 'Model support for these attachments is unknown. Check the model before sending.'));
			return;
		}
		if (image && !known.some(entry => entry.inputModalities?.includes('image'))) throw new Error(localize('chat.image.unsupported', 'The selected model does not support images'));
		if (image && audio) throw new Error(localize('chat.media.mixed', 'Choose a model that supports both images and audio, or exclude the video soundtrack.'));
		throw new Error(localize('chat.audio.unsupported', 'Audio input is unavailable. Choose a model that supports audio or remove the audio clip.'));
	}

	private async appendMediaDraft(text: string, media: ChatDraftMedia): Promise<void> {
		const lifecycle = this.inputLifecycle.signal;
		try {
			if (this.isDisposed || !this.visible || this.state.aiDisabled) throw new CancellationError();
			if (this.delegate.draft) throw new Error(localize('chat.media.commentUnavailable', 'This composer cannot attach media from comments.'));
			this.checkMediaSupport([...this.contexts.map(item => item.kind), ...media.kinds], true);
			await this.attachmentModel.acquireContext(async signal => {
				const items = await media.capture(signal);
				const attachments: ChatContextAttachment[] = [];
				for (const item of items) {
					if (signal.aborted) throw new CancellationError();
					if (item.kind === 'image') {
						attachments.push(await createImageAttachment(item.name, item.bytes, item.mimeType, this.imageResize));
					} else {
						const name = item.name;
						const content = 'data:audio/wav;base64,' + encodeBase64(VSBuffer.wrap(item.bytes));
						attachments.push({ id: 'audio:' + generateUuid(), kind: 'audio', name, resolve: async () => ({ kind: 'audio', name, content }) });
					}
				}
				if (media.kinds.some(kind => !attachments.some(item => item.kind === kind))) throw new Error(localize('chat.media.empty', 'No media could be extracted for this comment.'));
				return attachments;
			}, lifecycle, (attachments, signal) => {
				if (this.isDisposed || !this.visible || this.state.aiDisabled) throw new CancellationError();
				this.checkMediaSupport([...this.contexts, ...attachments].map(item => item.kind));
				// Add both parts only once extraction succeeds and the original draft still owns the operation.
				this.acceptingContext = true;
				try {
					const names = attachments.length > 1 || attachments[0]?.kind === 'audio' ? attachments.map(item => item.name).join(' · ') + '\n' : '';
					this.appendToDraft(names ? text.trimEnd() + '\n' + names : text);
					return this.pasteTarget.addAttachments(attachments, signal);
				} finally { this.acceptingContext = false; }
			});
		} catch (error) {
			if (!this.isDisposed && !lifecycle.aborted && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		}
	}

	appendToDraft(text: string, media?: ChatDraftMedia): void {
		if (media) { void this.appendMediaDraft(text, media); return; }
		const previous = this.input.value;
		const suffix = previous ? `\n\n${text}` : text;
		if (suffix) {
			this.logDictationSample(false);
			// Replacing the rich model would retire inline references and their
			// captured snapshots even when their visible labels stay unchanged.
			this.input.setSelection({ anchor: previous.length, active: previous.length });
			this.input.insertText(suffix);
		}
		this.renderToolbar();
	}

	attachSkill(skill: SkillReference): void {
		if (this.isDisposed || !this.visible || this.state.aiDisabled) return;
		this.appendToDraft(`$${skill.id.name}`);
		this.captureSkill(skill);
	}

	captureSkill(skill: SkillReference): void {
		const captured = this.draftSkills?.references.filter(reference => reference.id.name !== skill.id.name) ?? [];
		this.draftSkills = { text: this.input.value, references: this.skills.referencesIn(this.input.value, [...captured, skill]) };
	}

	restoreDraft(draft: NonNullable<IOpenAgentsWindowOptions['draft']>): void {
		// Live context can already be projected in a composer without any user draft.
		const current = this.snapshotDraftReferences();
		if (current.text.trim() || current.contexts.length > 0 || this.attachmentModel.hasPendingContext) {
			throw new Error(localize('chat.draftHandoffConflict', 'The Agents Window already has an unsent draft in this chat.'));
		}
		this.applyDraft({ ...draft, contexts: draft.contexts.map(restoreChatVariableEntry) });
	}

	moveDraftTo(target: Pick<IChatInputPart, 'replaceDraft'>): void {
		target.replaceDraft(this.snapshotDraftReferences());
		this.ownsDraftStorage = false;
		this.retireDraftWrite?.();
		// Clearing the retained composer must never erase the active composer's saved draft.
		this.applyDraft({ text: '', contexts: [] });
	}

	replaceDraft(draft: IChatComposerDraft): void {
		this.ownsDraftStorage = true;
		this.applyDraft(draft);
	}

	private applyDraft(draft: IChatComposerDraft): void {
		this.inputChanges.pause();
		try {
			this.deepSearch.reset();
			const { text, contexts } = this.options.stageImages
				? projectChatDraftReferences(draft.text, draft.contexts, true)
				: draft;
			this.setInputValue(text !== draft.text && !text.trim() && !contexts.some(context => context.reference) ? '' : text);
			const references: ChatContextAttachment[] = [];
			const legacyReferences: ChatContextAttachment[] = [];
			for (const attachment of contexts) {
				if (attachment.reference || this.inlineContext.shouldStageMedia(attachment)) references.push(attachment);
				else legacyReferences.push(attachment);
			}
			this.setReferenceState(references);
			// Older drafts have snapshots without text positions; retain each as a reference at the message end.
			for (const attachment of legacyReferences) this.inlineContext.addReference(attachment, false);
			this.draftRevision++;
			this.renderToolbar();
			this.inputChanges.fire();
		} finally {
			this.inputChanges.resume();
		}
	}

	async acceptInput(value?: string, options?: IChatAcceptInputOptions): Promise<void> {
		if (this.isDisposed || !this.visible) { return; }
		if (this.replyOnly && isTaskSubmission(options, this.options.replySideChat)) return;
		const queue = options?.queue;
		const intent = this.parseInput(value ?? this.commandText());
		const sendInBackground = options?.background ? this.delegate.sendInBackground : undefined;
		if (options?.background && (!sendInBackground || intent.kind !== 'message' || queue || options.sideChat || options.cancelCurrentRequest)) return;
		if (queue && intent.kind === 'command') {
			throw new Error(localize('chat.queue.messageOnly', 'Queue and steering actions accept messages, not slash commands.'));
		}
		// Local product settings must remain available while the model catalog is loading.
		const localCommand = this.isManagementCommand(intent);
		if (this.submitting || this.isSubmissionBlocked(localCommand) || intent.kind === 'command' && intent.binding.origin === 'client' && this.state.canInterrupt && !intent.binding.executeDuringRequest) return;
		if (value !== undefined) {
			const tools = this.contexts.filter(context => context.kind === 'toolSelection');
			this.setInputValue(value);
			this.pasteTarget.addAttachments(tools);
			this.setReferenceState(this.inlineContext.variables);
		}
		// Interim speech is not part of the draft until stopping flushes the transcript.
		if (!this.dictationSession.isActive && !this.commandText().trim() && !this.state.draft?.files.length && !this.attachmentModel.hasPendingContext && !this.contexts.some(attachment => attachment.kind !== 'toolSelection')) return;
		const lifecycle = this.inputLifecycle.signal;
		const sendSignal = intent.kind === 'message' ? this.delegate.getPendingSendSignal?.() : undefined;
		const prepareContext = () => {
			const resolving = this.attachmentModel.resolvePendingContext();
			return sendSignal ? raceCancellationError(resolving, sendSignal) : resolving;
		};
		this.submitting = true;
		this.renderToolbar();
		try {
			if (this.dictationSession.isActive) await this.stopDictation();
			if (this.isDisposed || lifecycle.aborted || !this.visible) return;
			// Prepared files become part of the message. Capture their text and metadata in the same revision.
			if ((intent.kind === 'message' || intent.kind === 'command' && intent.binding.origin === 'client') && this.attachmentModel.hasPendingMessageContext) {
				let edited = false;
				using listener = this.input.onDidChange(() => { if (!this.acceptingContext) edited = true; });
				await prepareContext();
				// A waiting Send covers prepared references, never subsequent edits to an unsent draft.
				if (edited) return;
			}
			if (this.isDisposed || lifecycle.aborted || !this.visible) return;
			const draft = this.captureHistoryDraft();
			const textRevision = this.textRevision;

			const input = this.parseInput(this.commandText(draft.text, draft.attachments));
			if (sendInBackground && input.kind !== 'message') return;
			// Speech and prepared context can change the parsed input after initial admission.
			if (queue && input.kind === 'command') {
				throw new Error(localize('chat.queue.messageOnly', 'Queue and steering actions accept messages, not slash commands.'));
			}
			// Commands do not submit context. Their settings and management actions remain available during reads.
			const contexts = (input.kind === 'message' || input.kind === 'command' && input.binding.origin === 'client') && this.attachmentModel.hasPendingContext
				? [...new Map([...draft.attachments, ...await prepareContext()].map(attachment => [attachment.id, attachment])).values()] : draft.attachments;
			// Workspace values are captured at Send, independently of editable draft references and history.
			const requestContexts: readonly ChatContextAttachment[] = !this.delegate.draft && (input.kind === 'message' || input.kind === 'command' && input.binding.origin === 'client')
				? [...contexts, ...this.providedContexts.getWorkspaceContextItems().map(item => ({
					id: item.id, kind: item.kind, name: item.name,
					resolve: async () => ({ name: item.name, content: item.modelDescription ? `${item.modelDescription}\n\n${item.value}` : item.value }),
				}))] : contexts;
			if (this.isDisposed || lifecycle.aborted || sendSignal?.aborted || !this.visible) return;
			const localCommand = this.isManagementCommand(input);
			// Preparation can outlast the permission to send. Recheck before consuming the draft or recording history.
			if (this.isSubmissionBlocked(localCommand)) return;
			if (!this.commandText(draft.text, contexts).trim() && !this.state.draft?.files.length && !contexts.some(attachment => attachment.kind !== 'toolSelection')) return;
			if (input.kind === 'command' && input.binding.origin === 'ui') {
				// A draft has an input URI even before a session or a model exists.
				await this.clientCommands.executeCommand(input.command.name, input.argumentsText, this.inputUri, { signal: lifecycle });
				if (!this.isDisposed && !lifecycle.aborted && this.textRevision === textRevision) {
					this.setInputValue('');
				}
				return;
			}
			if (input.kind === 'message' || input.kind === 'command' && input.binding.origin === 'client') {
				try { this.checkMediaSupport(contexts.map(attachment => attachment.kind)); }
				catch (error) { this.notifications.error(toErrorMessage(error)); return; }
			}
			if (options?.sideChat || input.kind === 'command' && input.binding.origin === 'client') {
				const widget = this.executionContext().widget;
				if (!widget?.sessionId || !widget.threadId) throw new Error(localize('chat.btw.unavailable', 'Send a message in this chat before starting a side chat.'));
				const offset = input.kind === 'command' ? Math.max(0, draft.text.indexOf(input.argumentsText, input.invokedName.length + 1)) : 0;
				const query = draft.text.slice(offset);
				const attachedContext = requestContexts.map(context => context.reference ? { ...context, reference: context.reference.start >= offset ? { start: context.reference.start - offset, end: context.reference.end - offset } : undefined } : context);
				await this.submit(draft, textRevision, lifecycle, () => this.clientCommands.executeCommand(input.kind === 'command' ? input.command.name : ProductSlashCommands.side.name, query, LocalChatSessionUri.forSession(widget.sessionId!, widget.threadId!), { attachedContext, signal: lifecycle }));
				return;
			}
			if (input.kind === 'command' && input.binding.origin === 'local') {
				const invocation = { commandId: input.binding.actionId, argumentsText: input.argumentsText };
				await this.submit(draft, textRevision, lifecycle, () => this.delegate.executeCommand(invocation, lifecycle));
				return;
			}
			if (input.kind === 'command' && input.binding.origin === 'server') {
				await this.submit(draft, textRevision, lifecycle, () => this.delegate.executeServerCommand!({ name: input.command.name, argumentsText: input.argumentsText }, lifecycle));
				return;
			}
			await this.submit(draft, textRevision, lifecycle, async () => {
				if (sendSignal?.aborted) throw new CancellationError();
				if (options?.cancelCurrentRequest) {
					const interrupt = this.delegate.interrupt();
					const nextSignal = this.delegate.getPendingSendSignal?.();
					await interrupt;
					if (this.isDisposed || lifecycle.aborted || nextSignal?.aborted || !this.visible) throw new CancellationError();
				}
				const skills = draft.skills.length > 0 ? draft.skills : undefined;
				if (sendInBackground) await sendInBackground(draft.text, skills, requestContexts, lifecycle);
				else await this.delegate.send(draft.text, skills, requestContexts, {
					signal: lifecycle,
					...(queue && { queue }),
					...(draft.deepSearch && { deepSearch: true }),
				});
				if (!this.isDisposed && !lifecycle.aborted) this.inputNotifications.handleMessageSent({ inputUri: this.inputUri });
			});
		} finally {
			// An old send must not release the new conversation’s in-flight submission.
			if (!lifecycle.aborted && !this.isDisposed) {
				this.submitting = false;
				this.renderToolbar();
				this.inputChanges.fire();
			}
		}
		if (!lifecycle.aborted && this.options.embedded && this.canDiscardDraft) this.options.embedded.onDidSend();
	}

	invalidatePendingInput(): void {
		this.inputQueue?.closeMenu();
		this.agentPickerActionItem?.hide();
		this.permissionWidget?.hide();
		this.modelPickerActionItem?.hide();
		if (this.input.codeEditor) {
			SuggestController.get(this.input.codeEditor)?.cancel();
			CopyPasteController.get(this.input.codeEditor)?.clearWidgets();
		}
		for (const answer of this.answerEditors) {
			SuggestController.get(answer.editor)?.cancel();
			CopyPasteController.get(answer.editor)?.clearWidgets();
		}
		const previous = this.inputLifecycle;
		this.inputLifecycle = new AbortController();
		previous.abort();
		this.submitting = false;
		this.attachmentModel.cancelPendingContext();
		this.history.invalidatePending();
		this.historyInputRevision++;
		this.historySearch.clear();
		this.attachContext.clear();
		this.attachMenu.clear();
		// Retiring capture must not post its eventual failure into the next input lifetime.
		void this.dictationSession.cancel().catch(() => undefined);
	}

	async switchToNextModel(): Promise<void> {
		if (this.isDisposed || !this.visible || this.state.aiDisabled || this.state.canSelectModel === false
			|| this.state.phase === 'submitting' || this.submitting) return;
		const current = this.state.isAutomaticModel ? undefined : this.state.selectedModel;
		const next = getNextModelInCycle(this.state.models, current);
		if (!next || sameModel(next.model, current)) return;
		const selected = await this.modelSelection.run(this.inputLifecycle.signal, () => this.delegate.selectModel(next.model));
		if (selected) announceStatus(localize('chat.input.modelSelected', 'Selected model: {0}', next.displayName));
	}

	openModelPicker(): void {
		if (this.isDisposed || !this.visible || this.state.aiDisabled) return;
		if (this.inputToolbar || this.isModelPickerInline) {
			this.modelPickerActionItem?.openModelPicker();
		} else {
			// Model recovery actions still work in a composer with no picker trigger.
			this.modelPickerActionItem ??= this._register(this.createModelPickerActionItem(this.modelAction));
			this.modelPickerActionItem.openModelPicker(this.inputContainer);
		}
	}

	openAgentPicker(): void {
		if (this.isDisposed || !this.visible || this.agentPickerHidden.get()) return;
		this.agentPickerActionItem?.focus();
		this.agentPickerActionItem?.show();
	}

	openPermissionPicker(): void {
		if (this.isDisposed || !this.visible || this.state.aiDisabled || this.replyOnly) return;
		if (this.options.attachMenuHost?.permissions) {
			this.getAttachMenu().showPermissions();
		} else if (this.permissionWidget) {
			this.permissionWidget.focus();
			this.permissionWidget.show();
		} else {
			// Hosts without a permission trigger already provide the /permission flow.
			void this.runSecondaryAction(() => this.delegate.executeCommand({ commandId: OPEN_CHAT_PERMISSIONS_COMMAND_ID, argumentsText: '' }, this.inputLifecycle.signal));
		}
	}

	public openWorkspacePicker(): void {
		if (this.isDisposed || !this.visible || this.state.aiDisabled || this.state.phase === 'submitting') {
			return;
		}
		this.workspaceWidget?.focus();
		this.workspaceWidget?.show();
	}

	public openAttachMenu(anchor?: HTMLElement, selectFirstItem = true): void {
		if (this.isDisposed || !this.visible) return;
		this.getAttachMenu(anchor).show(selectFirstItem);
	}

	private get supportsDeepSearch(): boolean {
		return this.options.attachMenuHost?.mode === 'chat' && !!this.state.supportsDeepSearch && !this.delegate.draft;
	}

	private getDeepSearchAction(): IAction | undefined {
		if (!this.supportsDeepSearch) return undefined;
		const lifecycle = this.inputLifecycle.signal;
		const checked = !!this.deepSearch.get();
		return {
			id: deepSearchId,
			label: deepSearchTitle.value,
			tooltip: localize('chat.input.deepSearchHint', 'Search original sources and verify citations for this message.'),
			icon: Lxicon.telescope,
			enabled: !this.submitting && canChangeChatContext(this.state),
			checked,
			run: () => { if (!lifecycle.aborted) this.setDeepSearch(!checked); },
		};
	}

	private setDeepSearch(selected: boolean): void {
		if (this.isDisposed || !this.visible || !this.supportsDeepSearch || this.submitting || !canChangeChatContext(this.state)) return;
		this.deepSearch.set(selected);
		this.draftRevision++;
		this.focus();
		announceStatus(selected
			? localize('chat.input.deepSearchSelected', 'Deep search selected for this message.')
			: localize('chat.input.deepSearchRemoved', 'Deep search removed.'));
	}

	private getAttachMenu(anchor?: HTMLElement): ChatInputAttachMenu {
		const targetAnchor = anchor
			?? this.element.querySelector<HTMLElement>('[data-action-id="ash.chat.input.attach"] button')
			?? this.element.querySelector<HTMLElement>('[data-action-id="ash.chat.input.attach"]')
			?? this.inputContainer;
		if (this.attachMenu.value?.anchor === targetAnchor) {
			return this.attachMenu.value;
		}
		this.attachMenu.value = this.instantiationService.createInstance(ChatInputAttachMenu, {
			anchor: targetAnchor,
			onUploadFiles: () => this.triggerUploadOrAddFiles(),
			onAddFolder: this.delegate.draft ? undefined : () => void this.showFolderPicker(),
			onSearchAttachments: this.delegate.draft ? undefined : () => this.openContextPicker(targetAnchor),
			onAttachSkill: (skill: SkillReference) => this.attachSkill(skill),
			getSkills: () => this.skills.matching(''),
			host: this.options.attachMenuHost,
			getDeepSearchAction: () => this.getDeepSearchAction(),
			focusInput: () => this.focus(),
		} satisfies ChatInputAttachMenuOptions);
		return this.attachMenu.value;
	}

	public openContextPicker(anchor?: HTMLElement): void {
		if (this.isDisposed || !this.visible || this.delegate.draft || !this.attachEnabled.get()) return;
		const action = this.attachContext.value ??= this.instantiationService.createInstance(AttachContextAction, {
			target: this,
			container: this.inputContainer,
			focusInput: () => this.focus(),
			supportsImages: () => this.supportsImages(),
			attachGitHubReference: this.options.attachGitHubReference,
		});
		void action.run(anchor ?? this.inputContainer);
	}

	private async showFolderPicker(): Promise<void> {
		const lifecycle = this.inputLifecycle.signal;
		try {
			const folders = await this.acquireContext(async signal => {
				const label = localize('chat.attach.addFolder', 'Add folder');
				const resources = await this.instantiationService.get(IFileDialogService).showOpenDialog({
					title: label, openLabel: label,
					canSelectFiles: false, canSelectFolders: true, canSelectMany: isNative,
					availableFileSystems: ['file'],
				});
				const attachments = await Promise.all((resources ?? []).map(resource => this.attachmentResolver.resolveResourceAttachContext(resource, true, signal)));
				return attachments.map(markLocalAttachment);
			}, lifecycle);
			if (folders.length > 1) announceStatus(localize('chat.context.filesAdded', 'Added {0} attachments', folders.length));
			else if (folders[0]) announceStatus(localize('chat.context.added', 'Added {0}', folders[0].name));
		} catch (error) {
			if (!this.isDisposed && !lifecycle.aborted && !isCancellationError(error)) this.notifications.error(localize('chat.context.failed', 'Could not add context: {0}', String(error)));
		} finally {
			if (!this.isDisposed && this.visible && !lifecycle.aborted) this.focus();
		}
	}

	public triggerUploadOrAddFiles(): void {
		void this.showFilePicker();
	}

	private async showFilePicker(): Promise<void> {
		const { signal, current } = this.captureInputTarget();
		if (!current() || this.state.aiDisabled) return;
		const files = await pickFiles({
			ownerDocument: this.inputContainer.ownerDocument,
			selection: 'multiple',
			signal,
			ariaLabel: localize('chat.attach.files', 'Attach files'),
		});
		if (files?.length && current() && !this.state.aiDisabled) {
			await this.attachFiles(files, signal);
		}
	}

	/** Compose product help inside this provider so registry priority cannot hide it. */
	protected getAccessibilityHelpContent(): string {
		const request = this.state.interaction?.request;
		const commands = this.slashCommands.commands;
		const taskCommands = commands.flatMap(command => {
			const binding = this.slashCommands.binding(command.name);
			return binding?.origin === 'server' && binding.delivery === 'message' ? [`/${command.name}`] : [];
		});
		return [
			this.replyOnly && this.state.aiDisabled && this.statusText(this.state),
			this.replyOnly
				? getReplyInputAccessibilityHelp(!!this.delegate.draft, commands.length > 0, {
					hasModelControl: !!this.inputToolbar || this.isModelPickerInline,
					chatMenu: this.options.attachMenuHost?.mode === 'chat',
					agentWindowControls: this.options.agentWindowControls,
				})
				: getChatInputAccessibilityHelp(this.imageEditors.accessibilityHelp, !!this.secondaryToolbarContainer, commands.length > 0,
					{
						changes: this.delegate.readWorkspaceChanges ? 'workspace' : this.delegate.openChanges ? 'conversation' : undefined,
						canEditCode: this.executeContext.getValue(ChatContextKeys.messageActionSurface.key) !== 'chat',
						folderMenu: this.options.attachMenuHost?.mode === 'code',
						agentWindowControls: this.options.agentWindowControls,
						agentPicker: this.agentPickerHidden.get() ? 'hidden' : 'visible',
					}),
			taskCommands.length > 0 && localize('chat.input.taskSlashCommandsHelp', 'Type / to find available task commands ({0}).', taskCommands.join(', ')),
			taskCommands.includes('/plan') && localize('chat.input.planCommandHelp', 'Use /plan to investigate and propose a plan. Send a separate request to implement it.'),
			this.slashCommands.binding('permission') && localize('chat.input.permissionCommandHelp', 'Use /permission to choose the next turn’s permissions. You can also type the exact permission name after the command.'),
			this.delegate.draft?.readImage ? localize('chat.input.stagedImageHelp', 'Pasted images appear above the message text inside the input. Use Tab to reach Preview or Remove, and Enter or Space to activate. Escape closes the preview and returns focus to the image.') : '',
			this.state.interaction?.request.type === 'toolResultReview' ? localize('chat.resultReview.help', 'This tool has already executed. Tab to Results awaiting review to read its captured output. Share results sends it to the model; Skip results withholds it without undoing changes. Restoring supported file changes is a separate checkpoint operation.') : '',
			this.toolConfirmation instanceof ChatToolAuthenticationSubPart ? localize('chat.tool.authHelp', 'Use Tab to reach Sign in. The sign-in result appears in the approval. Review the tool and choose whether to approve it afterwards.') : '',
			this.state.toolInvocation?.call.itemId === this.state.interaction?.itemId
				&& this.state.toolInvocation?.call.binding?.activity?.type === 'confirmation'
				&& this.state.toolInvocation.call.binding.activity.presentation?.type === 'extensionsInstall'
				? localize('chat.tool.findExtensionHelp', 'Tab to Find in Extensions to review the requested package. Return to Chat to approve or decline the tool request.') : '',
			request?.type === 'userInput' && request.request.planReview ? localize('chat.planReview.help', 'Tab to the proposed plan or open Accessible View to read it. Choose Open plan in editor to add line comments. You can also enter overall feedback before choosing Keep planning or Approve and continue.') : '',
			this.state.followups && this.canUseFollowups() ? localize('chat.followups.help', 'From the message input, use Shift+Tab to reach suggested follow-ups. Press Enter or Space to add one to your draft.') : '',
			this.sessionWorkingSet.available ? localize('chat.changes.reviewFilesHelp', 'Use Review changed files to expand the list. Activate a file to open its comparison. Escape closes the list and returns focus to Review changed files.') : '',
			this.options.workspacePickerDelegate ? localize('chat.workspace.help', 'The workspace picker chooses the Welcome submission target. In an empty window, use Tab to reach Workspace and Enter, Space or an arrow key to open it, or run Chat: Open Workspace Picker from the Command Palette. Use arrow keys to choose a trusted recent folder or workspace, Enter to select and Escape to return. With a target selected, submitting opens that workspace with the draft and attachments prefilled; it never sends automatically. A failed open keeps your draft.') : '',
			this.options.stageImages ? localize('chat.input.stagedImagesHelp', 'Attached images appear above the message. From the message field, use Shift+Tab to reach the image controls. Press Enter or Space to open the image preview or remove an image. With the image control focused, use <keybinding:workbench.action.showHover> to show its hover preview. Press Escape to close the preview.') : '',
			this.contexts.map(attachment => attachment.name).join('\n'),
			this.options.accessibilityHelp?.(),
		].filter(Boolean).join('\n');
	}

	public focusConfirmation(): boolean {
		if (this.isDisposed || !this.visible || this.interaction.hidden) { return false; }
		if (this.confirmationCarousel && !this.interaction.contains(this.interaction.ownerDocument.activeElement)) return this.confirmationCarousel.focusCurrentConfirmation();
		const control = [...this.interaction.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type="hidden"]), textarea:not(:disabled), select:not(:disabled), .ash-chat-question-answer-editor')]
			.find(element => !element.closest('[hidden]'));
		if (!control) { return false; }
		if (this.interaction.contains(this.interaction.ownerDocument.activeElement)) { this.focus(); }
		else {
			control.scrollIntoView({ block: 'nearest' });
			const answer = this.answerEditors.find(answer => answer.domNode === control);
			if (answer) answer.focus();
			else control.focus({ preventScroll: true });
		}
		return true;
	}

	public acceptActiveToolConfirmation(): Promise<void> { return this.confirmTool('approveOnce'); }
	public skipActiveToolConfirmation(): Promise<void> { return this.confirmTool('decline'); }
	public acceptActiveToolPostConfirmation(): Promise<void> { return this.reviewToolResult('share'); }
	public skipActiveToolPostConfirmation(): Promise<void> { return this.reviewToolResult('skip'); }

	private reviewToolResult(decision: 'share' | 'skip'): Promise<void> {
		const interaction = this.state.interaction;
		if (!interaction || interaction.request.type !== 'toolResultReview') { return Promise.resolve(); }
		return this.resolveInteraction(interaction, { type: 'toolResultReview', response: { decision } });
	}

	private confirmTool(decision: 'approveOnce' | 'decline'): Promise<void> {
		const interaction = this.state.interaction;
		if (!interaction || interaction.request.type !== 'approval' || this.state.aiDisabled || this.state.phase === 'submitting') { return Promise.resolve(); }
		return this.resolveInteraction(interaction, { type: 'approval', response: { decision } });
	}

	public acceptElicitation(): void {
		if (this.isDisposed || !this.visible || this.state.aiDisabled || this.state.phase === 'submitting' || this.state.interaction?.request.type !== 'userInput') { return; }
		this.interaction.querySelector<HTMLFormElement>('form')?.requestSubmit();
	}

	private resolveInteraction(interaction: NonNullable<ChatInputState['interaction']>, response: Parameters<ChatInputDelegate['resolveInteraction']>[0]): Promise<void> {
		if (this.isDisposed || !this.visible || this.state.aiDisabled || this.state.phase === 'submitting'
			|| this.renderedInteraction !== interaction || this.state.interaction !== interaction) {
			return Promise.resolve();
		}
		if (response.type === 'approval') {
			if (this.confirmationCarousel && !this.confirmationCarousel.isCurrentSelected) return Promise.resolve();
			if (interaction.request.type !== 'approval') { return Promise.resolve(); }
			const decisions = interaction.request.request.allowedDecisions ?? ['approveOnce', 'decline'];
			if (!decisions.includes(response.response.decision)) { return Promise.resolve(); }
		}
		return this.delegate.resolveInteraction(response, interaction.requestId);
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.toolConfirmation?.setVisible(visible && !this.state.aiDisabled && this.state.phase !== 'submitting');
		this.inputDecorations?.update();
		this.changesRow.setVisible(visible);
		this.renderSessionWorkingSet();
		this.updateNoticeHosts();
		this.renderStatus();
		this.renderFollowups();
		// Both editor implementations observe their host. Measuring here forces
		// a layout before the enclosing pane finishes its visibility changes.
		if (!visible) {
			this.invalidatePendingInput();
			this.stagedFiles.pause();
			this.permissionWidget?.hide();
			this.workspaceWidget?.hide();
		}
	}

	private updateNoticeHosts(): void {
		if (!this.visible || this.state.aiDisabled) {
			this.noticeRegistration.clear();
		} else {
			this.noticeRegistration.value ??= registerChatInputOnboardingHosts(
				this.noticeHost, this.element, this.voiceOnboardingContainer, this.dictationOnboardingContainer,
				() => { if (!this.isDisposed && this.visible) this.focus(); },
				this.noticeHub, this.voiceOnboarding, this.dictationOnboarding,
			);
		}
	}

	render(state: ChatInputState): void {
		if (state.draftIdentity?.id !== this.state.draftIdentity?.id
			|| state.draftIdentity?.generation !== this.state.draftIdentity?.generation
			|| state.conversation?.sessionId !== this.state.conversation?.sessionId
			|| state.conversation?.threadId !== this.state.conversation?.threadId) {
			this.clearInputNotifications();
			this.deepSearch.reset();
			this.renderedInteraction = undefined;
			this.questionDraft = undefined;
		}
		if (!state.supportsDeepSearch && this.deepSearch.get()) this.deepSearch.reset();
		this.selectDraft(state.draftIdentity);
		if (this.serverSlashCommands !== state.slashCommands) {
			this.slashCommands.setServerCommands(this.delegate.executeServerCommand ? state.slashCommands : []);
			this.serverSlashCommands = state.slashCommands;
		}
		if (this.skillSelectors !== state.skillSelectors) {
			this.skills.setSkills(state.skillSelectors);
			this.skillSelectors = state.skillSelectors;
		}
		const previousDraft = this.state.draft;
		const wasSleeping = this.state.persistent?.kind === 'sleeping';
		this.state = state;
		if (wasSleeping !== (state.persistent?.kind === 'sleeping')) {
			this.queueDefault.set(this.defaultFollowUpAction());
			this.updatePlaceholder();
		}
		if (this.queueHost && state.pendingRequests?.length && !this.inputQueue) {
			this.inputQueue = this._register(this.executeInstantiation.createInstance(ChatInputQueue, this.queueHost, () => this.executionContext().widget));
		}
		this.inputQueue?.render(state);
		if (state.draft) {
			if (previousDraft?.readOnly === false && state.draft.readOnly) {
				void this.dictationSession.cancel().catch(() => undefined);
			}
			this.input.setReadOnly(state.draft.readOnly);
			this.attachEnabled.set(state.draft.canAttachFiles);
			if (state.draft.text !== this.input.value) {
				this.applyingModelDraft = true;
				try { this.setInputValue(state.draft.text); }
				finally { this.applyingModelDraft = false; }
			}
		}
		if (previousDraft?.files !== state.draft?.files || previousDraft?.readOnly !== state.draft?.readOnly) this.stagedFiles.render(state.draft);
		this.inputDecorations?.update();
		this.updateNoticeHosts();
		this.conversation.set(state.conversation, undefined);
		this.changesRow.render(state.changes, this.delegate.openChanges !== undefined, state.changesScope, state.changesError);
		this.renderSessionWorkingSet();
		this.renderStatus();
		this.renderInteraction(state);
		const readOnly = !!state.aiDisabled || state.phase === 'submitting';
		for (const { editor } of this.answerEditors) {
			if (editor.getOption(EditorOption.readOnly) !== readOnly) editor.updateOptions({ readOnly });
		}
		this.renderFollowups();
		this.renderToolbar();
		// Publish only after installing the new identity and state: the owner can render synchronously.
	}

	private renderSessionWorkingSet(): void {
		const { conversation, draftIdentity, changesScope, changesError, changesRevision, changesRepositories } = this.state;
		const available = this.visible && this.delegate.openChanges && conversation && changesScope !== 'workspace' && !changesError
			&& changesRevision && changesRepositories && changesRepositories.some(repository => repository.files.length > 0);
		this.sessionWorkingSet.render(available ? {
			owner: JSON.stringify([conversation, draftIdentity]), revision: changesRevision, repositories: changesRepositories,
		} : undefined);
	}


	/** Returns a checkpoint for hosts that must save the current draft before releasing this composer. */
	bindDraftStorage(model: IChatWidgetModel, storage: IChatDraftStorage, onWillShutdown: ILifecycleService['onWillShutdown']): () => Promise<void> {
		if (this.persistentDrafts) throw new Error('Chat composer already has a draft store');
		this.persistentDrafts = true;
		const draftIdentity = () => model.threadId ?? `untitled:${model.untitledSessionId!}`;
		let identity = draftIdentity();
		let generation = model.composerGeneration;
		let wasUntitled = model.threadId === undefined;
		let restoring = false;
		let restoreFailed = false;
		let hasWritten = false;
		// A thread can be reopened before its attachments finish serializing.
		const pendingDrafts = storage.pending ?? new Map<string, IChatComposerDraft>();
		let lastWrite: IChatComposerDraft | undefined;
		this.retireDraftWrite = () => {
			if (pendingDrafts.get(identity) === lastWrite) pendingDrafts.delete(identity);
		};
		const pending = new Set<Promise<void>>();
		const restore = (): void => {
			restoreFailed = false;
			try {
				const saving = pendingDrafts.get(identity);
				if (saving) this.applyDraft(saving);
				else {
					const draft = storage.read(identity);
					if (draft) this.restoreDraft(draft);
				}
			}
			catch (error) {
				restoreFailed = true;
				this.notifications.error(localize('sessions.chat.draftRestoreFailed', 'Could not restore the Chat draft: {0}', String(error)));
			}
		};
		const write = async (): Promise<void> => {
			const draftId = identity;
			const snapshot = this.snapshotDraftReferences();
			// Send clears the editor before preparation. Keep the first request recoverable
			// until promotion or the input change published when submission settles.
			if (wasUntitled && this.submitting && !snapshot.text && !snapshot.contexts.length) return;
			hasWritten = true;
			if (!snapshot.contexts.length) {
				pendingDrafts.delete(draftId);
				storage.write(draftId, { text: snapshot.text, contexts: [] });
				return;
			}
			lastWrite = snapshot;
			pendingDrafts.set(draftId, snapshot);
			try {
				const draft = await captureChatDraft(snapshot.text, snapshot.contexts);
				if (pendingDrafts.get(draftId) === snapshot) storage.write(draftId, draft);
			} catch (error) {
				if (pendingDrafts.get(draftId) === snapshot) throw error;
			} finally {
				if (pendingDrafts.get(draftId) === snapshot) pendingDrafts.delete(draftId);
				if (lastWrite === snapshot) lastWrite = undefined;
			}
		};
		const save = (reportError = true): Promise<void> | undefined => {
			if (!this.ownsDraftStorage || restoreFailed || restoring) return;
			const operation = write();
			pending.add(operation);
			void operation.then(() => pending.delete(operation), error => {
				pending.delete(operation);
				if (reportError && !this.isDisposed) this.notifications.error(localize('sessions.chat.draftFailed', 'Could not save the Chat draft: {0}', String(error)));
			});
			return operation;
		};
		restoring = true;
		restore();
		restoring = false;
		this._register(this.onDidChangeInput(() => { if (!restoring) { restoreFailed = false; save(); } }));
		this._register(onWillShutdown(event => {
			const snapshot = this.snapshotDraftReferences();
			// An untouched empty composer has no content to protect. In particular,
			// its global storage flush must not veto closing over unrelated UI state.
			if (!hasWritten && !this.attachmentModel.hasPendingContext && snapshot.text.length === 0 && snapshot.contexts.length === 0) return;
			event.join((async () => {
				// File selection can still be preparing its snapshot when the window closes.
				while (this.attachmentModel.hasPendingContext) await this.attachmentModel.resolvePendingContext();
				const draft = this.snapshotDraftReferences();
				if (this.visible || draft.text.length > 0 || draft.contexts.length > 0) save();
				await Promise.all([...pending]);
				await storage.flush();
			})(), 'Chat composer draft');
		}));
		if (pendingDrafts instanceof Map) this._register(toDisposable(() => pendingDrafts.clear()));
		this._register(model.onDidChange(() => {
			const nextIdentity = draftIdentity();
			const nextGeneration = model.composerGeneration;
			if (identity === nextIdentity) {
				generation = nextGeneration;
				return;
			}
			const transfer = wasUntitled && model.threadId !== undefined && generation === nextGeneration
				|| !wasUntitled && model.threadId === undefined && model.keepInputOnDraftRecovery;
			if (transfer && this.ownsDraftStorage) {
				// Promotion and missing-thread recovery retain the live input, including pending attachments.
				pendingDrafts.delete(identity);
				hasWritten = true;
				storage.write(identity, undefined);
			} else if (!transfer) {
				save();
				restoring = true;
				this.setInputValue('');
				this.attachmentModel.clear();
			}
			generation = nextGeneration;
			wasUntitled = model.threadId === undefined;
			identity = nextIdentity;
			if (!transfer && this.ownsDraftStorage) restore();
			restoring = false;
			save();
		}));
		return async () => {
			const lifecycle = this.inputLifecycle.signal;
			const draftId = identity;
			// Edits can supersede a write while an attachment is being serialized.
			// Wait for the current snapshot before the host replaces this input.
			while (!this.isDisposed && !lifecycle.aborted && identity === draftId) {
				if (this.attachmentModel.hasPendingContext) {
					await this.attachmentModel.resolvePendingContext();
					continue;
				}
				const revision = this.draftRevision;

				await save(false);
				if (this.draftRevision === revision && !this.attachmentModel.hasPendingContext) return;
			}
		};
	}

	private selectDraft(identity: ChatInputState['draftIdentity']): void {
		if (!identity || this.persistentDrafts || this.options.draftStorage === 'host') return;
		const previous = this.draftIdentity;
		this.draftIdentity = identity;
		if (!previous || previous.id === identity.id || previous.generation === identity.generation) return;
		// A retained Session composer lends its live input to one Thread at a time.
		// Park user-owned references with their draft; live App context never follows navigation.
		const snapshot = this.snapshotDraftReferences();
		if (snapshot.text || snapshot.contexts.length) {
			this.conversationDrafts.set(previous.id, { ...this.captureHistoryDraft(), text: snapshot.text, attachments: snapshot.contexts });
		} else {
			this.conversationDrafts.delete(previous.id);
		}
		this.invalidatePendingInput();
		this.attachmentModel.clear();
		const draft = this.conversationDrafts.get(identity.id);
		this.conversationDrafts.delete(identity.id);
		this.applyHistoryDraft(draft ?? { text: '', selection: { anchor: 0, active: 0 }, attachments: [], skills: [] });
		this.draftRevision++;
		this.inputChanges.fire();
	}

	/** Persistent tool configuration labels must not enable Send or obscure a leading slash command. */
	private parseInput(text: string): SlashCommandInput {
		const input = parseSlashCommandInput(text, this.slashCommands);
		if (input.kind === 'command' && input.binding.origin === 'server' && input.binding.delivery === 'message'
			|| input.kind === 'unknown' && !this.delegate.executeServerCommand) {
			return { kind: 'message', text };
		}
		return input;
	}

	private commandText(text = this.input.value, contexts = this.contexts): string {
		for (const context of [...contexts].reverse()) {
			if (context.kind === 'toolSelection' && context.reference) text = text.slice(0, context.reference.start) + text.slice(context.reference.end);
		}
		return text.trim();
	}

	private isManagementCommand(input: SlashCommandInput): boolean {
		return input.kind === 'command' && (input.binding.origin === 'local' || input.binding.origin === 'ui'
			|| input.binding.origin === 'server' && input.command.name === 'advisor' && !input.argumentsText.trim());
	}

	private isSubmissionBlocked(localCommand: boolean): boolean {
		return this.state.phase === 'submitting' || (!localCommand && (this.state.inputBlocked === true || this.state.phase === 'loading'
			|| this.state.draft?.files.some(file => file.status !== 'ready') === true));
	}

	private renderToolbar(): void {
		const input = this.parseInput(this.commandText());
		this.queueContextKeys.startsTaskCommand.set(!!this.delegate.executeServerCommand && input.kind === 'message' && isTaskSlashCommand(input.text));
		const canSubmitIntent = input.kind === 'message' ? input.text.trim().length > 0 || !!this.state.draft?.files.length || this.attachmentModel.hasPendingContext || this.contexts.some(attachment => attachment.kind !== 'toolSelection') : true;
		const localCommand = this.isManagementCommand(input);
		const state: ChatInputToolbarState = {
			voiceAvailable: !this.state.aiDisabled && this.delegate.voiceConversation?.isAvailable === true,
			voiceActive: this.delegate.voiceConversation?.isActive === true,
			voiceConnecting: this.delegate.voiceConversation?.isConnecting === true,
			voiceConnected: this.delegate.voiceConversation?.isConnected === true,
			voiceConnectedPlaceholder: this.delegate.voiceConversation?.connectedPlaceholder,
			canSubmit: canSubmitIntent && !this.submitting && !this.isSubmissionBlocked(localCommand) && !(input.kind === 'command' && input.binding.origin === 'client' && this.state.canInterrupt && !input.binding.executeDuringRequest),
			hasInput: canSubmitIntent,
			canInterrupt: this.state.canInterrupt,
			inputKind: input.kind === 'message' ? 'message' : 'command',
			models: this.state.models,
			canSelectModel: this.state.canSelectModel,
			selectedModel: this.state.selectedModel,
			selectedModelEntry: this.state.selectedModelEntry,
			selectedReasoningEffort: this.state.selectedReasoningEffort,
			selectedPreset: this.state.selectedPreset,
			isAutomaticModel: this.state.isAutomaticModel,
			selectedAgent: this.state.selectedAgent,
			selectedTaskCommand: this.state.selectedTaskCommand,
			agentName: this.state.agentName,
			canSelectAgent: this.state.canSelectAgent,
		};
		const agentPickerHidden = state.inputKind === 'command' || !hasChatAgentPicker(this.state, this.options.agentPicker);
		const sameModelPresentation = state.models === this.toolbarState.models &&
			state.canSelectModel === this.toolbarState.canSelectModel &&
			sameModel(state.selectedModel, this.toolbarState.selectedModel) &&
			state.selectedModelEntry === this.toolbarState.selectedModelEntry &&
			state.selectedReasoningEffort === this.toolbarState.selectedReasoningEffort &&
			state.selectedPreset === this.toolbarState.selectedPreset &&
			state.isAutomaticModel === this.toolbarState.isAutomaticModel;
		if (
			agentPickerHidden === this.agentPickerHidden.get() &&
			state.voiceAvailable === this.toolbarState.voiceAvailable &&
			state.voiceActive === this.toolbarState.voiceActive &&
			state.voiceConnecting === this.toolbarState.voiceConnecting &&
			state.voiceConnected === this.toolbarState.voiceConnected &&
			state.voiceConnectedPlaceholder === this.toolbarState.voiceConnectedPlaceholder &&
			state.canSubmit === this.toolbarState.canSubmit &&
			state.hasInput === this.toolbarState.hasInput &&
			state.canInterrupt === this.toolbarState.canInterrupt &&
			state.inputKind === this.toolbarState.inputKind &&
			sameModelPresentation &&
			state.selectedAgent?.name === this.toolbarState.selectedAgent?.name &&
			state.selectedAgent?.sourceId === this.toolbarState.selectedAgent?.sourceId &&
			state.selectedTaskCommand === this.toolbarState.selectedTaskCommand &&
			state.agentName === this.toolbarState.agentName &&
			state.canSelectAgent === this.toolbarState.canSelectAgent
		) return;
		if (state.voiceConnected && !this.toolbarState.voiceConnected) announceStatus(localize('chat.voice.connected', 'Voice chat connected.'));
		else if (state.voiceActive && !this.toolbarState.voiceActive) announceStatus(localize('chat.voice.connecting', 'Connecting voice chat.'));
		else if (!state.voiceActive && this.toolbarState.voiceActive) announceStatus(localize('chat.voice.stopped', 'Voice chat stopped.'));
		this.toolbarState = state;
		this.updatePlaceholder();
		// Menu listeners fire synchronously as the buffer drains. Render once with
		// both the final context keys and the updated input actions.
		this.updatingToolbarContext = true;
		try {
			this.executeContext.bufferChangeEvents(() => {
				this.agentPickerHidden.set(agentPickerHidden);
				this.queueContextKeys.hasText.set(state.hasInput && state.inputKind === 'message');
				this.queueContextKeys.running.set(state.canInterrupt);
				this.queueContextKeys.blocked.set(!state.canSubmit);
				this.queueContextKeys.progress.set(this.state.inputBlocked === true);
			});
		} finally {
			this.updatingToolbarContext = false;
		}
		this.renderToolbarActions(!sameModelPresentation);
	}

	public setPlaceholderPreview(placeholder: string | undefined): void {
		this.placeholderPreview = placeholder;
		this.updatePlaceholder();
	}

	public setDraftPlaceholder(placeholder: string | undefined): void {
		this.draftPlaceholder = placeholder;
		this.updatePlaceholder();
	}

	public setOnboardingPlaceholder(placeholder: string | undefined): void {
		if (this.onboardingPlaceholder === placeholder || this.isDisposed) return;
		this.onboardingPlaceholder = placeholder;
		this.updatePlaceholder();
	}

	private get dictationPlaceholder(): string | undefined {
		if (!this.dictationSession.isActive) return undefined;
		if (this.dictationSession.preparationLabel) return undefined;
		if (this.dictationSession.isStarting) return localize('chat.input.dictationStarting', 'Starting dictation…');
		if (this.speechToText.state === ChatSpeechToTextState.Transcribing) return localize('chat.input.dictationTranscribing', 'Transcribing…');
		if (this.speechToText.state === ChatSpeechToTextState.Recording) return localize('chat.input.dictationListening', 'Listening…');
		return undefined;
	}

	private updatePlaceholder(): void {
		const inlineVoice = this.inlineActionsToolbar && this.delegate.voiceConversation?.isConnecting !== undefined;
		const wake = this.state.persistent?.kind === 'sleeping' ? localize('chat.persistent.wake', 'Send a message to wake Ash') : undefined;
		const followUp = this.hasConversation.get()
			? this.options.followUpPlaceholder ?? localize('chat.input.followUpPlaceholder', 'Write a message…') : undefined;
		this.input.setPlaceholder(inlineVoice && this.toolbarState.voiceConnecting ? localize('chat.voice.connectingPlaceholder', 'Connecting…')
			: inlineVoice && this.toolbarState.voiceConnected ? this.toolbarState.voiceConnectedPlaceholder ?? localize('chat.voice.listeningPlaceholder', 'Listening…')
				: this.dictationPlaceholder ?? wake ?? this.placeholderPreview ?? this.onboardingPlaceholder ?? this.draftPlaceholder ?? followUp);
	}

	private renderToolbarActions(updateModelPresentation = true): void {
		if (this.updatingToolbarContext) return;
		const hasWorkspaceAgentCatalog = this.state.agentChoices !== undefined;
		const defaultAgentLabel = hasWorkspaceAgentCatalog ? localize('chat.agentPicker.agent', 'Agent') : localize('chat.agentPicker.default', 'Default Agent');
		const taskModes = hasWorkspaceAgentCatalog ? agentTaskModes() : [];
		const selectedTask = taskModes.find(mode => mode.command === this.state.selectedTaskCommand);
		const agentName = this.state.selectedAgent?.name ?? this.state.agentName;
		const selectAgentLabel = localize('chat.agentPicker.select', 'Select Agent');
		const agentLabel = selectedTask?.label ?? agentName ?? (hasWorkspaceAgentCatalog ? defaultAgentLabel : selectAgentLabel);
		const agentAction = this.agentPickerHidden.get()
			? undefined
			: new SelectorAction(
				'ash.chat.input.agent',
				agentLabel,
				selectedTask || agentName ? localize('chat.agentPicker.selected', 'Agent: {0}', agentLabel) : selectAgentLabel,
				selectedTask ? chatCommandIcon(selectedTask.command, this.element.ownerDocument) : Lxicon.unlimited,
				'mode',
				async () => {
					let agents: readonly ChatAgent[] = [];
					if (this.state.canSelectAgent) {
						try {
							agents = this.state.agentChoices ?? await this.delegate.listAgents();
						} catch {
							// The default Agent remains available if custom Agents cannot be listed.
						}
					}
					const agentOptions: IAction[] = [];
					if (this.state.canSelectAgent) {
						agentOptions.push(new ChatInputAction('ash.chat.input.agent.default', defaultAgentLabel, defaultAgentLabel, Lxicon.unlimited, true, 'mode', () => {
							this.delegate.selectAgent(undefined);
							if (hasWorkspaceAgentCatalog) this.focus();
						}, !this.state.selectedAgent && !this.state.selectedTaskCommand));
						agentOptions.push(...taskModes.map(mode => new ChatInputAction(
							`ash.chat.input.agent.${mode.command}`, mode.label, mode.description, chatCommandIcon(mode.command, this.element.ownerDocument), true, 'mode',
							() => {
								this.delegate.selectAgent(undefined, mode.command);
								this.focus();
							},
							this.state.selectedTaskCommand === mode.command,
						)));
					} else if (agentName) {
						agentOptions.push(new ChatInputAction('ash.chat.input.agent.current', agentName, agentName, Lxicon.unlimited, false, 'mode', () => { }, true));
					}
					const customAgentOptions = agents.map(agent => new ChatInputAction(
						`ash.chat.input.agent.${agent.sourceId}.${agent.name}`,
						agent.name,
						agent.description,
						undefined,
						true,
						'mode',
						() => this.delegate.selectAgent(agent),
						this.state.selectedAgent?.name === agent.name && this.state.selectedAgent.sourceId === agent.sourceId,
					));
					if (!hasWorkspaceAgentCatalog) return [...agentOptions, ...customAgentOptions];
					return Separator.join(agentOptions, customAgentOptions, [{
						id: CONFIGURE_CUSTOM_AGENTS_COMMAND_ID,
						label: localize('chat.agentPicker.configure', 'Configure Custom Agents…'),
						tooltip: '',
						enabled: true,
						run: () => this.runSecondaryAction(() => this.delegate.executeCommand({ commandId: CONFIGURE_CUSTOM_AGENTS_COMMAND_ID, argumentsText: '' }, this.inputLifecycle.signal)),
					}]);
				},
			);
		const micAction = this.dictationSession.action;
		const voice = this.delegate.voiceConversation;
		const commandInput = this.toolbarState.inputKind === 'command';
		const { agentWindowControls } = this.options;
		const closeIcon = agentWindowControls ? Lxicon.closeLarge : Lxicon.close;
		const segmentedVoice = !this.inlineActionsToolbar && !this.state.aiDisabled && voice?.isActive &&
			(isVoiceInputModeAvailable(this.voiceInputMode) === 'both' || this.voiceInputMode.voiceAvailable.get() && voice.isConnected);
		const recording = !segmentedVoice && !this.state.aiDisabled && !commandInput &&
			this.dictationSession.isActive && this.speechToText.state === ChatSpeechToTextState.Recording;
		const beforeDictation: IAction[] = [];
		const trailingActions: IAction[] = [];
		const executionActions = this.delegate.draft || this.options.embedded ? [] : this.executeMenu.getActions({ arg: this.executionContext() }).flatMap(([, actions]) => actions);
		const canSubmitDictation = !!this.delegate.draft && this.dictationSession.isActive && !this.submitting && !this.isSubmissionBlocked(false);
		const showSend = this.toolbarState.hasInput || !agentWindowControls && canSubmitDictation;
		// A sendable follow-up takes Stop's place. Keep Stop reachable when the draft is blocked.
		const showStop = this.toolbarState.canInterrupt && (!agentWindowControls || !showSend || !this.toolbarState.canSubmit || recording);
		const showSubmission = !agentWindowControls || !showStop;
		const showIdleVoice = agentWindowControls
			? !voice?.isActive
			: !commandInput && !showSend && executionActions.length === 0 &&
			(!this.inlineActionsToolbar || !voice?.isActive && (this.delegate.draft || !this.toolbarState.canInterrupt));
		if (!recording && !segmentedVoice && showIdleVoice) {
			const label = voice?.isActive ? localize('chat.voice.stop', 'Stop voice chat') : localize('chat.input.voice', 'Voice chat');
			const enabled = voice?.isActive === true || this.toolbarState.voiceAvailable && (!this.speechToText.isBusy || this.dictationSession.isActive);
			const actions = agentWindowControls && (showSend || this.toolbarState.canInterrupt || executionActions.length) ? beforeDictation : trailingActions;
			actions.push(new ChatInputAction(CHAT_INPUT_VOICE_ACTION_ID, label, this.toolbarState.voiceAvailable || voice?.isActive ? label : localize('chat.input.voiceUnavailable', 'Voice chat is unavailable'), Lxicon.voiceMode, enabled, 'voice', () => this.toggleVoiceInput()));
		}
		if (recording) {
			trailingActions.push(new ChatInputAction('ash.chat.input.finishDictation', micAction.label, micAction.tooltip, agentWindowControls ? Lxicon.checkLarge : Lxicon.check, micAction.enabled, 'dictation-finish', () => this.stopDictation().catch(() => undefined)));
		}
		if (showSubmission && executionActions.length) {
			trailingActions.push(...executionActions);
		} else if (showSubmission && !recording && showSend) {
			const label = localize('chat.input.send', 'Send');
			const tooltip = commandInput ? localize('chat.input.runCommand', 'Run command') : localize('chat.input.sendMessage', 'Send message');
			const icon = commandInput || agentWindowControls ? Lxicon.arrowUp : Lxicon.enter;
			trailingActions.push(new ChatInputAction('ash.chat.input.send', label, tooltip, icon, this.toolbarState.canSubmit || canSubmitDictation, 'send', () => this.inputContainer.requestSubmit()));
		}
		if (showStop) {
			const label = this.state.interruptKind === 'reply' ? localize('chat.input.stopReply', 'Stop') : localize('chat.input.stopTask', 'Stop task');
			trailingActions.push(new ChatInputAction('ash.chat.input.interrupt', label, label, this.inlineActionsToolbar ? Lxicon.stop : closeIcon, true, 'interrupt', () => void this.interrupt()));
		}
		if (voice?.isActive) {
			if (this.inlineActionsToolbar) {
				if (agentWindowControls || !this.toolbarState.canInterrupt) {
					const actions = this.toolbarState.canInterrupt ? beforeDictation : trailingActions;
					const stop = () => voice.toggle();
					if (voice.isConnecting !== undefined && (this.toolbarState.voiceConnecting || this.toolbarState.voiceConnected)) {
						const connecting = this.toolbarState.voiceConnecting;
						const label = connecting ? localize('chat.voice.cancel', 'Cancel') : localize('chat.voice.stopLabel', 'Stop');
						const tooltip = connecting ? localize('chat.voice.cancelConnection', 'Cancel voice connection') : localize('chat.voice.stop', 'Stop voice chat');
						actions.push(new ChatInputAction(CHAT_INPUT_VOICE_ACTION_ID, label, tooltip, undefined, true, 'voice-session', stop));
					} else {
						const label = localize('chat.voice.stop', 'Stop voice chat');
						actions.push(new ChatInputAction(CHAT_INPUT_VOICE_ACTION_ID, label, label, Lxicon.primitiveSquareFilled, true, 'voice', stop));
					}
				}
			} else {
				if (this.toolbarState.hasInput && !segmentedVoice) trailingActions.push(new ChatInputAction('ash.chat.input.voiceStop', localize('chat.voice.stop', 'Stop voice chat'), localize('chat.voice.stop', 'Stop voice chat'), Lxicon.voiceMode, true, 'voice', () => this.delegate.voiceConversation?.toggle()));
				trailingActions.push(new ChatInputAction('ash.chat.input.voiceInterrupt', localize('chat.voice.interrupt', 'Interrupt voice reply'), localize('chat.voice.interrupt', 'Interrupt voice reply'), closeIcon, this.toolbarState.voiceConnected, 'voice', () => this.delegate.voiceConversation?.interrupt()));
			}
		}
		// Localized getters must be evaluated for each presentation; ActionBar retains identical action objects.
		const additionalActions = this.additionalActions.filter(action => action.id !== attachActionId).map(action => ({ ...action, run: (...args: readonly unknown[]) => action.run(...args) }));
		const inlineModelPicker = this.isModelPickerInline;
		const pickerActions: IAction[] = agentAction ? [agentAction] : [];
		if (!inlineModelPicker && (!commandInput || this.hasConversation.get())) pickerActions.push(this.modelAction);
		const dictationActions: IAction[] = [];
		if (segmentedVoice) {
			dictationActions.push(new ChatInputAction(
				'workbench.action.chat.voiceInputMode', localize('chat.input.voice', 'Voice chat'), '', Lxicon.voiceMode,
				voice?.isActive === true || !this.speechToText.isBusy || this.dictationSession.isActive, 'voice', () => this.toggleVoiceInput(),
			));
		} else if (recording) {
			const cancel = localize({ bundle: 'ash', key: 'dictation.cancel' }, 'Cancel dictation');
			dictationActions.push(
				this.dictationWaveform,
				new ChatInputAction(micAction.id, cancel, cancel, closeIcon, true, 'dictation-cancel', async () => {
					this.focus();
					await this.runSecondaryAction(() => this.dictationSession.cancel());
				}),
			);
		} else {
			dictationActions.push(new DictationToolbarAction(micAction));
		}
		const inputActions = commandInput ? pickerActions : [...additionalActions, ...pickerActions, ...(this.inlineActionsToolbar ? [] : dictationActions)];
		if (!commandInput || this.secondaryToolbarContainer) inputActions.unshift(...this.inputMenuActions);
		const showInlineDictation = recording || trailingActions.length === 0
			|| !voice?.isActive && (agentWindowControls || executionActions.length === 0 && !this.toolbarState.canInterrupt);
		this.inlineActionsToolbar?.setActions([
			...(inlineModelPicker ? [this.modelAction] : []),
			...beforeDictation,
			...(showInlineDictation ? dictationActions : []),
			...trailingActions,
		]);
		this.inputToolbar?.setActions(this.inlineActionsToolbar ? inputActions : [...inputActions, ...trailingActions]);
		if (this.inputFooter) this.inputToolbar?.element.classList.toggle('empty', inputActions.length === 0);
		if (updateModelPresentation) this.modelPickerPresentationChanged.fire();
		this.pickerResponsiveLayout?.scheduleLayout();
	}

	public supportsImages(): boolean {
		if (this.state.isAutomaticModel) return true;
		const selected = this.state.selectedModelEntry ?? findModelForChatInput(this.state.models, this.state.selectedModel);
		return selected?.inputModalities == null || selected.inputModalities.includes('image');
	}

	private async toggleVoiceInput(): Promise<void> {
		const voice = this.delegate.voiceConversation;
		if (!voice || this.state.aiDisabled) {
			return;
		}
		const lifetime = this.inputLifecycle.signal;
		if (!voice.isActive && this.dictationSession.isActive) {
			await this.dictationSession.cancel();
		}
		if (this.isDisposed || lifetime.aborted || !this.visible || this.state.aiDisabled) {
			return;
		}
		await voice.toggle();
	}

	private async toggleInputDictation(): Promise<void> {
		const lifetime = this.inputLifecycle.signal;
		if (this.delegate.voiceConversation?.isActive) {
			await this.delegate.voiceConversation.toggle();
		}
		if (this.isDisposed || lifetime.aborted || !this.visible || this.state.aiDisabled) {
			return;
		}
		await this.dictationSession.action.run();
	}

	private async stopDictation(): Promise<void> {
		const lifetime = this.inputLifecycle.signal;
		try { await this.dictationSession.stop(); }
		catch (error) {
			if (!lifetime.aborted) this.publishDictationError(error);
			throw error;
		}
	}

	private createFooterPermissionPicker(footer: HTMLElement, provider: PermissionMenuProvider): void {
		const slot = h(footer.ownerDocument, 'div', { className: 'ash-chat-input-permission-slot' });
		footer.append(slot);
		let current: PermissionMenuProvider['indicator'];
		const update = () => {
			current = provider.indicator;
			slot.hidden = !current;
			slot.classList.toggle('warning', current?.warning ?? false);
		};
		update();
		this._register(provider.onDidChange(update));
		const picker = this.permissionWidget = this._register(this.instantiationService.createInstance(PermissionPickerActionItem, {
			id: 'ash.chat.input.permissions',
			get label() { return current?.label ?? ''; },
			get tooltip() { return current?.description ?? ''; },
			get enabled() { return !!current?.enabled; },
			run: () => this.openPermissionPicker(),
		}, provider.onDidChange, {
			getActions: () => provider.getMenu()?.actions.map(action => ({
				id: action.id, label: action.label, checked: action.checked, enabled: action.enabled,
				tooltip: action.menuDescription ?? action.tooltip, run: () => action.run(),
			})) ?? [],
		}));
		picker.render(slot);
	}

	private createSecondaryToolbar(): HTMLElement {
		const container = h(this.element.ownerDocument, 'div');
		container.className = 'ash-chat-secondary-toolbar';
		const owner = this;
		const permissions: IAction = {
			id: 'ash.chat.input.permissions',
			get label() {
				const definition = approvalModeDefinition(owner.state.approvalMode);
				return localize(definition.label.key, definition.label.text);
			},
			get tooltip() { return localize('chat.input.permissionsLabel', 'Permissions: {0}', this.label); },
			get enabled() { return owner.delegate.selectApprovalMode !== undefined; },
			run: async () => this.permissionWidget?.show(),
		};
		this.workspaceHost = h(container.ownerDocument, 'div', { className: 'ash-chat-input-workspace-slot' });
		container.append(this.workspaceHost);

		const secondaryToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, container, MenuId.ChatInputSecondary, {
			ariaLabel: localize('chat.input.secondaryActions', 'Chat secondary actions'),
			leadingActions: [permissions],
			presentation: 'inherit-foreground',
			toolbarOptions: { primaryGroup: () => true },
			actionViewItemProvider: action => {
				if (action !== permissions) return undefined;
				this.permissionWidget = this.instantiationService.createInstance(PermissionPickerActionItem, action, this.footerChanged.event, {
					getActions: () => approvalModeDefinitions.map(definition => ({
						id: definition.id,
						label: localize(definition.label.key, definition.label.text),
						icon: approvalModeIcons[definition.id],
						tooltip: localize(definition.description.key, definition.description.text),
						enabled: permissions.enabled,
						checked: definition.id === this.state.approvalMode,
						run: () => this.runSecondaryAction(async () => {
							if (!this.isDisposed && this.visible) await this.delegate.selectApprovalMode?.(definition.id);
						}),
					})),
				});
				return this.permissionWidget;
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		secondaryToolbar.element.classList.add('ash-chat-secondary-input-toolbar');
		this.status.className = 'ash-chat-status-summary';
		container.append(this.status);
		const statusToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, container, MenuId.ChatInputStatus, {
			ariaLabel: localize('chat.input.statusActions', 'Chat status actions'),
			presentation: 'inherit-foreground',
			// Status indicators stay inline instead of disappearing into More Actions.
			toolbarOptions: { primaryGroup: () => true },
		} satisfies IMenuWorkbenchToolBarOptions));
		statusToolbar.element.classList.add('ash-chat-input-status-toolbar');
		this.renderFooter();
		return container;
	}

	protected renderStatus(): void {
		const defaultText = this.statusText(this.state);
		const text = this.options.statusText?.(this.state, this.contexts, defaultText) ?? defaultText;
		const showNotifications = !this.state.aiDisabled && (!this.state.inputBlocked || !!this.delegate.draft);
		const error = showNotifications && (this.state.error || (this.state.phase === 'error' ? text : ''));
		this.notificationVisible.set(this.visible && showNotifications, undefined);
		if (error) {
			this.inputNotifications.setNotification({
				id: this.notificationId('model'), inputUri: this.inputUri,
				severity: ChatInputNotificationSeverity.Error, message: error,
				actions: [], dismissible: false, autoDismissOnMessage: false,
			}, { inPlace: true });
		} else {
			this.inputNotifications.deleteNotification(this.notificationId('model'));
		}
		if (this.state.modelsError) {
			this.inputNotifications.setNotification({
				id: this.notificationId('catalog'), inputUri: this.inputUri,
				severity: ChatInputNotificationSeverity.Warning, message: this.state.modelsError,
				actions: [
					{ kind: ChatInputNotificationActionKind.OpenModelPicker, label: localize('chat.notice.chooseModel', 'Choose a model') },
					{ kind: ChatInputNotificationActionKind.Command, commandId: CHAT_SETUP_ACTION_ID, label: localize('chat.setup.action', 'Set Up Chat') },
				],
				dismissible: true, autoDismissOnMessage: true,
			}, { inPlace: true });
		} else {
			this.inputNotifications.deleteNotification(this.notificationId('catalog'));
		}
		const summary = error ? '' : text;
		if (this.statusLabel.textContent !== summary) this.statusLabel.textContent = summary;
		this.status.hidden = !summary;
		const working = !this.state.aiDisabled && !this.state.inputBlocked && !error
			&& (this.state.phase === 'submitting' || this.state.phase === 'ready' && this.state.canInterrupt);
		this.workingLogo?.setVisible(this.visible && working && !!summary);
		this.workingLogo?.setActive(working);
		this.renderFooter();
	}

	private notificationId(source: 'model' | 'catalog' | 'dictation'): string {
		return `${this.inputUri.toString()}/${source}`;
	}

	private clearInputNotifications(): void {
		for (const source of ['model', 'catalog', 'dictation'] as const) this.inputNotifications.deleteNotification(this.notificationId(source));
	}

	private publishDictationError(error: unknown): void {
		if (this.isDisposed || !this.visible || this.state.aiDisabled) return;
		this.inputNotifications.setNotification({
			id: this.notificationId('dictation'), inputUri: this.inputUri,
			severity: ChatInputNotificationSeverity.Error,
			message: localize('chat.input.dictationFailed', 'Dictation failed: {0}', String(error)),
			actions: [{ kind: ChatInputNotificationActionKind.Command, commandId: 'workbench.action.openManagement', commandArgs: ['dictation'], label: localize('dictation.openSettings', 'Dictation settings') }],
			dismissible: true, autoDismissOnMessage: true,
		});
	}

	private renderWorkspacePicker(): void {
		if (!this.workspaceHost) { return; }
		const delegate = this.options.workspacePickerDelegate;
		this.workspaceHost.hidden = !delegate;
		if (delegate !== this.workspaceDelegate) {
			this.workspacePresentation.clear();
			this.workspaceDelegate = delegate;
			this.workspaceWidget = undefined;
			if (delegate) {
				const owner = this;
				const picker = this.instantiationService.createInstance(WorkspacePickerActionItem, {
					id: OpenWorkspacePickerAction.ID, label: localize('chat.workspace.label', 'Workspace'),
					tooltip: localize('chat.workspace.choose', 'Choose a workspace'), icon: Lxicon.folder,
					get enabled() { return !owner.state.aiDisabled && owner.state.phase !== 'submitting'; },
					run: () => this.openWorkspacePicker(),
				}, delegate, this.footerChanged.event);
				this.workspacePresentation.value = this.workspaceWidget = picker;
				picker.render(this.workspaceHost);
			}
		}
		if (!this.visible || this.state.aiDisabled || this.state.phase === 'submitting') { this.workspaceWidget?.hide(); }
	}

	private renderFooter(): void {
		this.renderWorkspacePicker();
		if (this.contextUsageWidget) {
			const usage = this.visible ? this.state.contextUsage : undefined;
			const selected = usage && (this.state.selectedModelEntry ?? findModelForChatInput(this.state.models, this.state.selectedModel));
			// Auto can have no window of its own. Use the model that served the request.
			const modelWindow = selected?.contextWindow || findModelForChatInput(this.state.models, usage?.model)?.contextWindow;
			this.contextUsageWidget.update(usage, modelWindow ?? undefined);
		}
		this.footerChanged.fire();
	}

	private async interrupt(): Promise<void> {
		const lifecycle = this.inputLifecycle.signal;
		try {
			await this.delegate.interrupt();
		} catch (error) {
			if (!this.isDisposed && !lifecycle.aborted && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		}
	}

	private async runSecondaryAction(run: () => Promise<void>): Promise<void> {
		try {
			await run();
		} catch (error) {
			if (!this.isDisposed) {
				this.notifications.error(localize('chat.input.actionFailed', 'Could not open Chat action: {0}', String(error)));
			}
		}
	}

	private createModelPickerActionItem(action: IAction): ModelPickerActionItem {
		const options = this.options;
		return this.instantiationService.createInstance(ModelPickerActionItem, action, {
			keybindingTarget: this.input.element,
			configureInMenu: options.configureModelInMenu,
			useWorkbenchModelManagement: options.useWorkbenchModelManagement,
			get chatModelSlider() { return options.chatModelSlider; },
			onDidChangePresentation: this.modelPickerPresentationChanged.event,
			selection: this.modelSelection,
			getInputLifecycle: () => this.inputLifecycle.signal,
			getModels: () => this.state.models,
			getModelNotice: (model: ModelCatalogEntry) => getModelBadge(model, {})?.text,
			canSelectModel: () => this.state.canSelectModel !== false,
			getSelectedModel: () => this.state.selectedModel,
			getSelectedModelEntry: () => this.state.selectedModelEntry ?? findModelForChatInput(this.state.models, this.state.selectedModel),
			getSelectedReasoningEffort: () => this.state.selectedReasoningEffort,
			getSelectedPreset: () => this.state.selectedPreset,
			isAutomaticModel: () => this.state.isAutomaticModel,
			getModelsError: () => this.state.modelsError,
			selectModel: (model: ModelRef) => this.delegate.selectModel(model),
			selectPreset: (presetId: string) => this.delegate.selectPreset?.(presetId) ?? Promise.resolve(),
			selectAutomaticModel: this.delegate.selectAutomaticModel,
			selectReasoningEffort: (effort: ModelReasoningEffort | undefined) => this.delegate.selectReasoningEffort(effort),
			openSettings: () => this.delegate.openModelSettings(),
		});
	}

	private createToolbarViewItem(action: IAction, contextViewService: IContextViewService): ActionViewItem | undefined {
		if (action.id === 'workbench.action.chat.voiceInputMode') {
			return this.instantiationService.createInstance(VoiceInputModeActionViewItem, action, {
				toggleDictation: () => void this.runSecondaryAction(() => this.toggleInputDictation()),
				isDictationActive: this.dictationSession.activeState,
				isVoiceActive: observableFromEvent(this, this.modelPickerPresentationChanged.event, () => this.delegate.voiceConversation?.isActive === true),
			});
		}
		if (action instanceof SubmenuItemAction) {
			const factory = this.presentations.lookUp(MenuId.ChatExecute, action.item.submenu);
			if (factory) {
				const options: ChatQueuePickerOptions = {
					buttonStyles: defaultButtonStyles, actionContext: this.executionContext(),
					singleButton: this.options.agentWindowControls,
				};
				return factory(action, options, this.executeInstantiation, 0);
			}
		}
		if (action.id === deepSearchId) {
			const remove = localize('chat.input.removeDeepSearch', 'Remove deep search');
			const selected = new ChatInputAction(deepSearchId, action.label, remove, Lxicon.telescope, true, 'deep-search', () => this.setDeepSearch(false));
			return new ChatInputButtonViewItem(selected, { iconOnly: false, buttonPresentation: 'secondary' });
		}
		if (action.id === attachActionId && action instanceof MenuItemAction) {
			const menuTrigger = (anchor: HTMLElement, fromKeyboard: boolean) => new AttachMenuContext(this, anchor, fromKeyboard || !this.options.attachMenuHost);
			const permissions = this.options.attachMenuHost?.permissions;
			return permissions
				? new PermissionAttachActionViewItem(action, { menuTrigger }, permissions)
				: new MenuEntryActionViewItem(action, { menuTrigger });
		}
		if (action instanceof DictationToolbarAction) {
			const controls = this.instantiationService.createInstance(DictationControls, this.dictationSession.activeState);
			return controls.createViewItem(action, this.options.agentWindowControls === true);
		}
		if (action === this.dictationWaveform) {
			return this.instantiationService.createInstance(DictationWaveformViewItem, action);
		}
		if (!(action instanceof ChatInputAction)) return undefined;
		if (action.presentation === 'send' && this.options.agentWindowControls) {
			return new ChatInputButtonViewItem(action, { buttonPresentation: 'primary', iconOnly: true });
		}
		if (action.presentation === 'dictation-cancel') {
			return this.instantiationService.createInstance(DictationCancelActionViewItem, action);
		}
		if (action.presentation === 'model') {
			return this.modelPickerActionItem = this.createModelPickerActionItem(action);
		}
		if (action instanceof SelectorAction) {
			return this.agentPickerActionItem = this.instantiationService.createInstance(AgentPickerActionItem, action, () => {
				const lifetime = this.inputLifecycle.signal;
				return () => !this.isDisposed && !lifetime.aborted && !this.state.aiDisabled;
			}, () => {
				this.renderToolbarActions();
			}, () => !this.state.aiDisabled ? this.state.selectedAgent : undefined);
		}
		return undefined;
	}

	private executionContext(): IChatExecuteActionContext {
		return { widget: this.chatWidgets.getAllWidgets().find(widget => widget.input === this) };
	}

	private defaultFollowUpAction(): string {
		return this.state.persistent?.kind === 'sleeping' ? 'steer' : this.configuration.getValue<string>(ChatConfiguration.RequestQueueingDefaultAction) ?? 'steer';
	}

	private followUpCommand(): string {
		if (this.replyOnly || !this.state.canInterrupt || this.toolbarState.inputKind !== 'message') return ChatSubmitAction.ID;
		const editing = this.executeContext.getValue(ChatContextKeys.editingRequestType.key);
		const queue = editing === ChatContextKeys.EditingRequestType.Queue || editing !== ChatContextKeys.EditingRequestType.Steer && this.queueDefault.get() === 'queue';
		return queue ? ChatQueueMessageAction.ID : ChatSteerWithMessageAction.ID;
	}

	private renderInteraction(state: ChatInputState): void {
		const interaction = state.interaction;
		const questionRequestId = interaction?.request.type === 'userInput' ? interaction.requestId : state.pendingUserInputRequestId;
		if (this.questionDraft?.requestId !== questionRequestId) {
			this.questionDraft = questionRequestId ? { requestId: questionRequestId, fields: new Map() } : undefined;
		}
		this.toolConfirmation?.setVisible(this.visible && !state.aiDisabled && state.phase !== 'submitting');
		this.elicitationFocused.set(interaction?.request.type === 'userInput' && !state.aiDisabled);
		// Streaming and catalog updates must not replace the approval button under keyboard focus.
		const tool = state.toolInvocation?.call.itemId === interaction?.itemId ? state.toolInvocation : undefined;
		const adjacent = state.toolInvocations?.filter(item => item.call.turnId === tool?.call.turnId) ?? [];
		const toolIdentity = tool ? JSON.stringify([tool.call.turnId, tool.call.itemId, tool.call.name, tool.call.binding]) : undefined;
		if (interaction && interaction === this.renderedInteraction && this.renderedToolIdentity === toolIdentity) {
			if (tool) this.confirmationCarousel?.render(adjacent, tool.call.itemId);
			return;
		}
		this.renderedToolIdentity = toolIdentity;
		this.confirmationCarousel = undefined;
		this.renderedInteraction = interaction;
		this.toolConfirmation = undefined;
		this.interactionListeners.clear();
		this.answerEditors = [];
		this.interaction.replaceChildren();
		if (!interaction) {
			this.interaction.hidden = true;
			return;
		}
		this.interaction.hidden = false;
		const request = interaction.request;
		// Detached forms and buttons must never answer a successor interaction.
		const resolve = (response: Parameters<ChatInputDelegate['resolveInteraction']>[0]): Promise<void> => this.resolveInteraction(interaction, response);
		switch (request.type) {
			case 'toolResultReview': {
				const confirmation = this.interactionListeners.add(this.instantiationService.createInstance(ChatToolPostExecuteConfirmationPart, this.element.ownerDocument, request.request, resolve));
				this.toolConfirmation = confirmation;
				confirmation.setVisible(this.visible && !state.aiDisabled && state.phase !== 'submitting');
				this.interaction.append(confirmation.domNode);
				break;
			}
			case 'approval': {
				const conversation = state.conversation;
				const explanationContext = conversation ? {
					resource: LocalChatSessionUri.forSession(conversation.sessionId, conversation.threadId),
					isCurrent: () => !this.isDisposed && this.visible && !this.state.aiDisabled && this.state.phase !== 'submitting'
						&& this.renderedInteraction === interaction && this.state.interaction === interaction
						&& this.state.conversation?.sessionId === conversation.sessionId
						&& this.state.conversation?.threadId === conversation.threadId,
				} : undefined;
				const activity = tool?.call.binding?.activity;
				const presentation = activity?.type === 'confirmation' ? activity.presentation : undefined;
				const server = tool?.call.binding?.sourceChain.slice().reverse().find(source => source.type === 'mcp');
				const specialized = presentation?.type === 'modifiedFiles' ? new ChatModifiedFilesConfirmationSubPart(this.element.ownerDocument, resolve, presentation)
					: presentation?.type === 'agentFeedbackReview' ? new ChatAgentFeedbackReviewConfirmationSubPart(this.element.ownerDocument, resolve, presentation)
						: presentation?.type === 'sandboxPrerequisite' ? new ChatSandboxPrerequisiteConfirmationSubPart(this.element.ownerDocument, resolve, presentation)
							: presentation?.type === 'extensionsInstall' ? this.instantiationService.createInstance(ExtensionsInstallConfirmationWidgetSubPart, this.element.ownerDocument, resolve, presentation)
								: presentation?.type === 'authentication' && server?.type === 'mcp' ? this.instantiationService.createInstance(ChatToolAuthenticationSubPart, this.element.ownerDocument, resolve, presentation, server.serverId)
									: undefined;
				const confirmation = this.interactionListeners.add(specialized ?? (request.request.command || request.request.sandboxDenial
					? this.instantiationService.createInstance(ChatTerminalToolConfirmationSubPart, this.element.ownerDocument, resolve, explanationContext)
					: new ToolConfirmationSubPart(this.element.ownerDocument, resolve)));
				confirmation.render(request.request);
				if (confirmation instanceof ChatTerminalToolConfirmationSubPart || confirmation instanceof ChatToolAuthenticationSubPart) {
					this.toolConfirmation = confirmation;
					confirmation.setVisible(this.visible && !state.aiDisabled && state.phase !== 'submitting');
				}
				if (tool && adjacent.length > 1) {
					const carousel = this.confirmationCarousel = this.interactionListeners.add(new ChatToolConfirmationCarouselPart(this.element.ownerDocument, confirmation.domNode));
					carousel.render(adjacent, tool.call.itemId);
					this.interaction.append(carousel.domNode);
				} else this.interaction.append(confirmation.domNode);
				break;
			}
			case 'permissions': {
				const permission = this.interactionListeners.add(new ChatElicitationContentPart(this.element.ownerDocument, request.request, resolve));
				this.interaction.append(permission.domNode);
				break;
			}
			case 'userInput': {
				const draft = this.questionDraft!;
				const plan = request.request.planReview;
				if (plan && draft.plan?.markdown !== plan.markdown) {
					draft.plan = {
						markdown: plan.markdown,
						resource: URI.from({ scheme: 'ash-plan-review', path: `/${generateUuid()}/plan` }),
						comments: new Map(),
					};
				}
				const conversation = !this.delegate.draft ? state.conversation : undefined;
				const sessionResource = conversation && LocalChatSessionUri.forSession(conversation.sessionId, conversation.threadId);
				const questions = this.interactionListeners.add(plan
					? this.instantiationService.createInstance(ChatPlanReviewPart, this.interaction, request.request, sessionResource, draft.fields, draft.plan!, resolve)
					: this.instantiationService.createInstance(ChatQuestionCarouselPart, this.interaction, request.request, sessionResource, draft.fields, resolve));
				this.interaction.append(questions.domNode);
				this.answerEditors = questions.answerEditors;
				break;
			}
			case 'dynamicTool': {
				const progress = this.interactionListeners.add(new ChatOtherClientToolProgressPart(this.element.ownerDocument, request.call, resolve));
				this.interaction.append(progress.domNode);
				break;
			}
		}
	}

	private canUseFollowups(): boolean {
		const { phase, canInterrupt, queuedMessages, aiDisabled, inputBlocked, interaction, draft } = this.state;
		return !this.isDisposed && this.visible && !this.submitting && phase === 'ready' && !canInterrupt && !queuedMessages
			&& !aiDisabled && !inputBlocked && !interaction && !draft?.readOnly;
	}

	private renderFollowups(): void {
		const { followups, conversation, draftIdentity } = this.state;
		const scope = followups && conversation && this.canUseFollowups()
			? JSON.stringify([conversation, draftIdentity, followups.responseId]) : undefined;
		this.followups.render(scope, followups?.prompts ?? []);
	}

	protected statusText(state: ChatInputState): string {
		if (state.aiDisabled) return localize('chat.ai.disabled.message', 'AI features are disabled. Turn off Disable AI features in Settings to send messages.');
		if (state.error) return state.error;
		if (state.status !== undefined) return state.status;
		if (state.inputBlocked && state.phase !== 'loading') return '';
		if (this.dictationSession.isActive) return '';
		switch (state.phase) {
			case 'loading':
				return localize('chat.input.loading', 'Loading chat…');
			case 'submitting':
				return this.delegate.responseProgressInTranscript ? '' : localize('chat.input.working', 'Working…');
			case 'error':
				return localize('chat.input.unavailable', 'Chat is unavailable.');
			case 'ready':
				if (state.queuedMessages > 0 && !this.queueHost) return localize('chat.input.queuedMessages', '{0} messages queued', state.queuedMessages);
				return state.canInterrupt && !this.delegate.responseProgressInTranscript ? localize('chat.input.working', 'Working…') : '';
		}
	}
}

type StagedFile = (IChatInputDraft['files'][number] & { readonly audio?: ChatContextAttachment; }) | { readonly id: string; readonly name: string; readonly status: 'preparing'; readonly error?: undefined; };

interface StagedFileActions {
	readImage?(id: string): Promise<Blob | string | undefined>;
	imageAnnotationTarget?(): IChatImageAnnotationTarget | undefined;
	retryFile?(id: string): void;
	removeFile?(id: string): void;
}

/** Keeps local preview controls stable as the provider updates upload state. */
class StagedFileList extends Disposable {
	private readonly list: HTMLElement;
	private readonly rows = this._register(new DisposableMap<string, StagedFileRow | StagedAudioRow>());

	constructor(
		private readonly form: HTMLFormElement,
		private readonly actions: StagedFileActions | undefined,
		private readonly instantiation: IInstantiationService,
	) {
		super();
		this.list = h(form.ownerDocument, 'div', {
			className: 'ash-chat-staged-files',
			attributes: { role: 'list', 'aria-label': localize('chat.input.stagedFiles', 'Attachments'), 'aria-live': 'polite' },
			properties: { hidden: true },
		});
		form.prepend(this.list);
		this._register(toDisposable(() => {
			this.list.remove();
			form.classList.remove('has-staged-files');
		}));
	}

	render(draft: { readonly files: readonly StagedFile[]; readonly readOnly: boolean; } | undefined): void {
		const files = draft?.files ?? [];
		const ids = new Set(files.map(file => file.id));
		for (const id of this.rows.keys()) {
			if (!ids.has(id)) this.rows.deleteAndDispose(id);
		}
		let next = this.list.firstElementChild;
		for (const file of files) {
			const row = this.rows.get(file.id) ?? this.rows.set(file.id, 'audio' in file && file.audio
				? new StagedAudioRow(this.list.ownerDocument, file.audio, this.actions)
				: new StagedFileRow(this.list.ownerDocument, file, this.instantiation, this.actions));
			if (row.domNode !== next) this.list.insertBefore(row.domNode, next);
			next = row.domNode.nextElementSibling;
			row.update(file, draft?.readOnly === true);
		}
		this.updateVisibility();
	}

	/** The preparing operation owns this row until it accepts or discards the file. */
	showPreparingImage(name: string, image: Blob): IDisposable {
		const file: StagedFile = { id: generateUuid(), name, status: 'preparing' };
		const row = new StagedFileRow(this.list.ownerDocument, file, this.instantiation, { readImage: async () => image });
		row.update(file, true);
		this.list.append(row.domNode);
		this.updateVisibility();
		return toDisposable(() => {
			row.dispose();
			this.updateVisibility();
		});
	}

	pause(): void {
		for (const player of this.list.querySelectorAll('audio')) if (!player.paused) player.pause();
	}

	private updateVisibility(): void {
		const hasFiles = this.list.firstElementChild !== null;
		this.list.hidden = !hasFiles;
		this.form.classList.toggle('has-staged-files', hasFiles);
	}
}

class StagedAudioRow extends Disposable {
	readonly domNode: HTMLElement;
	private readonly remove: Button;

	constructor(document: Document, item: ChatContextAttachment, actions?: StagedFileActions) {
		super();
		const audio = h(document, 'audio', { attributes: { 'aria-label': item.name, controls: '', preload: 'metadata' } });
		this.domNode = h(document, 'div', { className: 'ash-chat-staged-file audio', attributes: { role: 'listitem' } },
			h(document, 'span', {}, item.name), audio);
		this.remove = this._register(new Button(this.domNode, {
			label: localize('chat.input.removeFile', 'Remove {0}', item.name), icon: Lxicon.close, iconOnly: true, presentation: 'quiet',
			onClick: () => actions?.removeFile?.(item.id),
		}));
		void item.resolve().then(({ content }) => {
			if (!this.isDisposed && content.startsWith('data:audio/wav;base64,')) audio.src = content;
		}, () => { /* A failed snapshot remains removable. Submission reports the error. */ });
		this._register(toDisposable(() => {
			if (!audio.paused) audio.pause();
			audio.removeAttribute('src');
			this.domNode.remove();
		}));
	}

	update(_file: StagedFile, readOnly: boolean): void { this.remove.enabled = !readOnly; }
}

class StagedFileRow extends Disposable {
	readonly domNode: HTMLElement;
	private readonly stateLabel: HTMLElement;
	private readonly error: HTMLElement;
	private readonly retry?: Button;
	private readonly image: ImageAttachmentWidget;

	constructor(document: Document, file: StagedFile, instantiation: IInstantiationService, actions?: StagedFileActions) {
		super();
		const row = this.domNode = h(document, 'div', { className: 'ash-chat-staged-file preview-loading', attributes: { role: 'listitem' } });
		this._register(toDisposable(() => row.remove()));
		this.image = this._register(instantiation.createInstance(ImageAttachmentWidget, {
			id: file.id, name: file.name,
			resolve: async () => ({ content: await actions?.readImage?.(file.id) }),
		}, { imagePresentation: 'thumbnail', supportsDeletion: !!actions?.removeFile, shouldFocusClearButton: false, imageAnnotationTarget: actions?.imageAnnotationTarget }, row));
		this._register(this.image.onDidResolvePreview(hasPreview => {
			row.classList.toggle('image', hasPreview);
			row.classList.remove('preview-loading');
		}));
		this._register(this.image.onDidDelete(() => actions?.removeFile?.(file.id)));
		this.stateLabel = h(document, 'span', { className: 'ash-chat-staged-file-status' });
		this.error = h(document, 'div', { className: 'ash-chat-staged-file-error' });
		row.append(this.stateLabel, this.error);
		if (actions?.retryFile) {
			this.retry = this._register(new Button(row, {
				...defaultButtonStyles, label: localize('chat.input.retryFile', 'Retry {0}', file.name), size: 'small', presentation: 'quiet',
				onClick: () => actions.retryFile?.(file.id),
			}));
			this.retry.element.classList.add('ash-chat-staged-file-retry');
		}
	}

	update(file: StagedFile, readOnly: boolean): void {
		const failed = file.status === 'failed';
		const status = file.status === 'preparing' ? localize('chat.input.filePreparing', 'Preparing…')
			: file.status === 'uploading' ? localize('chat.input.fileUploading', 'Added to draft. Uploading in background.')
				: failed ? localize('chat.input.fileUploadFailed', 'Upload failed') : localize('chat.input.fileReady', 'Ready');
		if (this.stateLabel.textContent !== status) this.stateLabel.textContent = status;
		if (this.error.textContent !== (file.error ?? '')) this.error.textContent = file.error ?? '';
		this.domNode.classList.toggle('ready', file.status === 'ready');
		const pending = file.status === 'preparing' || file.status === 'uploading';
		this.domNode.classList.toggle('pending', pending);
		this.image.setThumbnailState(file.status === 'preparing', readOnly);
		this.error.hidden = !file.error;
		if (this.retry) {
			this.retry.element.hidden = !failed;
			this.retry.enabled = !readOnly;
		}
	}
}

class SelectorAction extends ChatInputAction {
	readonly actions: readonly IAction[] | (() => Promise<readonly IAction[]>);

	constructor(id: string, label: string, tooltip: string, icon: Icon | undefined, presentation: 'mode' | 'model', actions: readonly IAction[] | (() => Promise<readonly IAction[]>), enabled = true) {
		super(id, label, tooltip, icon, enabled, presentation, () => { });
		this.actions = actions;
	}
}

class DictationCancelActionViewItem extends ChatInputButtonViewItem {
	constructor(
		action: ChatInputAction,
		@ICommandService private readonly commands: ICommandService,
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
	) { super(action); }

	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.classList.add('ash-chat-input-mic-action');
		this.button.element.setAttribute('aria-pressed', 'true');
		this._register(addMicButtonContextMenuListener(container, () =>
			getDictationContextMenuActions(this.commands, this.keybindings, this.action.id), this.contextMenus));
	}
}

function isTaskSubmission(options: IChatAcceptInputOptions | undefined, allowSideChat = false): boolean {
	return options?.queue === ChatRequestQueueKind.Steering || options?.cancelCurrentRequest === true || (!allowSideChat && options?.sideChat === true);
}

/** One paused queue revision owns its editor; the regular composer and frozen attachments stay intact. */
export class ChatQueueEditor extends Disposable {
	private submitEdit: ((value?: string, options?: IChatAcceptInputOptions) => Promise<void>) | undefined;

	constructor(
		private readonly widget: IChatWidget,
		private readonly original: QueuedMessage,
		@IChatService private readonly chat: IChatService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IMenuService private readonly menus: IMenuService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IActionViewItemService private readonly presentations: IActionViewItemService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) { super(); }

	acceptInput(value?: string, options?: IChatAcceptInputOptions): Promise<void> {
		if (this.widget.input.replyOnly && isTaskSubmission(options)) return Promise.resolve();
		if (options?.sideChat) return Promise.reject(new Error(localize('chat.queue.sideChatUnavailable', 'Save or cancel the queued message edit before starting a side chat.')));
		return this.submitEdit?.(value, options) ?? Promise.resolve();
	}

	async show(): Promise<void> {
		const original = this.original;
		const { sessionId, threadId } = original;
		const generation = this.widget.model?.composerGeneration;
		let current = () => !this.isDisposed && this.widget.visible && this.widget.sessionId === sessionId && this.widget.threadId === threadId
			&& this.widget.model?.composerGeneration === generation;
		if (!current()) return;
		const target = (message: QueuedMessage) => ({ sessionId, threadId, commandId: message.commandId, expectedRevision: message.revision });
		const paused = await this.chat.pausePendingRequest(target(original));
		const resume = () => original.status === 'pending' ? this.chat.resumePendingRequest(target(paused)).then(() => undefined) : Promise.resolve();
		if (!current()) { await resume(); return; }
		using lifetime = new DisposableStore();
		const content = h(this.widget.domNode.ownerDocument, 'div');
		const context = lifetime.add(this.contextKeys.createScoped(content));
		const scope = lifetime.add(this.instantiation.createChild(new ServiceCollection([IContextKeyService, context])));
		const replyOnly = this.widget.input.replyOnly === true;
		ChatContextKeys.replyOnlyInput.bindTo(context).set(replyOnly);
		const type = paused.steerTurnId ? ChatContextKeys.EditingRequestType.Steer : ChatContextKeys.EditingRequestType.Queue;
		ChatContextKeys.editingRequestType.bindTo(context).set(type);
		const hasText = ChatContextKeys.inputHasText.bindTo(context);
		const startsTaskCommand = ChatContextKeys.inputStartsTaskCommand.bindTo(context);
		const blocked = ChatContextKeys.inputBlocked.bindTo(context);
		ChatContextKeys.transcriptProgressActive.bindTo(context).set(false);
		const defaultAction = context.createKey(`config.${ChatConfiguration.RequestQueueingDefaultAction}`, this.configuration.getValue<string>(ChatConfiguration.RequestQueueingDefaultAction) ?? 'steer');
		lifetime.add(this.configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatConfiguration.RequestQueueingDefaultAction)) defaultAction.set(this.configuration.getValue<string>(ChatConfiguration.RequestQueueingDefaultAction) ?? 'steer');
		}));
		const input = lifetime.add(new InputBox(content, { flexibleHeight: true, flexibleMaxHeight: 240, ariaLabel: localize('chat.queue.editTitle', 'Edit queued message'), inputBoxStyles: defaultInputBoxStyles }));
		input.value = paused.text;
		ChatContextKeys.inChatInput.bindTo(lifetime.add(context.createScoped(input.inputElement))).set(true);
		const hint = h(content.ownerDocument, 'p');
		hint.textContent = replyOnly
			? localize({ bundle: 'ash.workbench', key: 'chat.queue.replyEditHint' }, 'The message is paused while editing. Press Ctrl or Command+Enter to save, or Escape to cancel. Attached inputs and the unsent draft are kept. Previously paused or failed messages stay paused when cancelled.')
			: localize('chat.queue.editHint', 'The message is paused while editing. Enter keeps its queue or steering action; Alt+Enter uses the other action. Ctrl or Command+Enter saves. Escape cancels. Attached inputs and the unsent draft are kept. Previously paused or failed messages stay paused when cancelled.');
		hint.id = generateUuid();
		input.inputElement.setAttribute('aria-describedby', hint.id);
		const feedback = h(content.ownerDocument, 'p');
		feedback.setAttribute('role', 'alert');
		content.append(hint, feedback);
		const toolbar = lifetime.add(new WorkbenchToolBar(content, this.contextMenus, {
			actionViewItemProvider: (action, options) => action instanceof SubmenuItemAction
				? this.presentations.lookUp(MenuId.ChatExecute, action.item.submenu)?.(action, { ...options, actionContext: { widget: this.widget } }, scope, 0)
				: undefined,
		}));
		const menu = lifetime.add(this.menus.createMenu(MenuId.ChatExecute, context, { emitEventsForSubmenuChanges: true }));
		const renderActions = () => toolbar.setActions(menu.getActions({ arg: { widget: this.widget } }).flatMap(([, actions]) => actions));
		lifetime.add(menu.onDidChange(renderActions));
		const save = lifetime.add(new Button(content, { label: localize('chat.queue.save', 'Save queued message'), presentation: 'primary' }));
		const dialog = this._register(new Dialog(this.widget.domNode, localize('chat.queue.editTitle', 'Edit queued message'), undefined, createWorkbenchDialogOptions({
			disableDefaultAction: true,
			renderBody: container => container.append(content),
		}, this.instantiation.getOptional(IHostService))));
		let saved = false;
		let hidden = false;
		let pending: Promise<void> | undefined;
		const update = (): void => {
			hasText.set(!!input.value.trim()); blocked.set(!!pending);
			startsTaskCommand.set(!replyOnly && isTaskSlashCommand(input.value));
			save.enabled = !!input.value.trim() && !pending;
		};
		this.submitEdit = (value, options) => {
			if (value !== undefined && !pending) input.value = value;
			if (pending || !current() || !input.value.trim()) return pending ?? Promise.resolve();
			input.inputElement.readOnly = true;
			feedback.textContent = '';
			const taskCommand = !replyOnly && isTaskSlashCommand(input.value);
			const commandInterpretation = replyOnly ? undefined : taskCommand ? 'product' : this.widget.model?.commandInterpretation ?? 'product';
			const queue = replyOnly ? undefined : taskCommand ? ChatRequestQueueKind.Queued : options?.queue ?? (paused.steerTurnId ? ChatRequestQueueKind.Steering : ChatRequestQueueKind.Queued);
			pending = (options?.cancelCurrentRequest
				? this.chat.sendPendingRequestImmediately(target(paused), input.value, commandInterpretation)
				: this.chat.editPendingRequest(target(paused), input.value, queue, commandInterpretation))
				.then(() => { saved = true; announceStatus(localize('chat.queue.saved', 'Queued message saved.')); dialog.dispose(); }, error => {
					if (!hidden) feedback.textContent = localize('chat.queue.saveFailed', 'Could not save queued message: {0}', String(error instanceof Error ? error.message : error));
				}).finally(() => { pending = undefined; input.inputElement.readOnly = false; update(); });
			update();
			return pending;
		};
		lifetime.add(save.onDidClick(() => { void this.acceptInput(); }));
		lifetime.add(addDisposableListener(input.inputElement, 'input', update));
		lifetime.add(addDisposableListener(input.inputElement, 'keydown', event => {
			if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { stopEvent(event); void this.acceptInput(); }
		}));
		const retire = () => { current = () => false; dialog.dispose(); };
		lifetime.add(this.widget.onDidHide(retire));
		lifetime.add(this.widget.onDidChangeViewModel(retire));
		update(); renderActions();
		try { await dialog.show(); hidden = true; await pending; }
		finally {
			this.submitEdit = undefined;
			if (!saved) await resume();
			if (current()) this.widget.focusInput();
		}
	}
}
