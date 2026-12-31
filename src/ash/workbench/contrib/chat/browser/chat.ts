import type { ChatResponseFileChangesPresentation } from './chatResponseFileChangesService.js';
import type { ChatInputPartOptions, IChatInputPart } from './widget/input/chatInputPart.js';
import type { ChatInputDelegate } from './widget/input/chatInput.js';
import type { ChatRequestQueueKind, QueuedMessage, TaskSlashCommandName } from '../../../services/chat/common/chatService.js';
import type { IView } from '../../../common/views.js';
import type { AgentSessionsViewerOrientation } from './agentSessions/agentSessions.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { h } from '../../../../base/browser/dom.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import type { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ISessionMcpServerManagement } from '../../../../platform/mcp/common/mcpServerManagementService.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ChatContextAttachment } from '../../../services/chat/common/chatContextService.js';
import type { IRange } from '../../../../editor/common/core/range.js';
import type { IChatCopiedInlinePrompt } from './attachments/chatVariables.js';
import type { Selection } from '../../../../editor/common/core/selection.js';
import type { ChatListWidget } from './widget/chatListWidget.js';
import type { ChatWidget } from './widget/chatWidget.js';
import type { IChatListItem } from '../common/model/chatViewModel.js';
import type { ChatEditorInput } from './widgetHosts/editor/chatEditorInput.js';

export const CHAT_WIDGET_VIEW_STATE_CACHE_LIMIT = 100;

/** Captures the transcript selection for copy and draft actions. */
export class ChatContextMenuActionContext {
	constructor(
		readonly text: string,
		readonly html: string,
		readonly addToChat: (() => void) | undefined,
		readonly sideChat?: { readonly resource: URI; readonly turnId: string; readonly isCurrent: () => boolean; },
	) { }
}

/** Binds a toolbar action to its rendered message and row lifetime. */
export class ChatMessageActionContext extends Disposable {
	constructor(
		private currentItem: IChatListItem,
		readonly actions: HTMLElement,
		private readonly isVisible: () => boolean,
		readonly surface?: IChatWidgetViewOptions['messageActionSurface'],
	) { super(); }

	get visible(): boolean { return !this.isDisposed && this.isVisible(); }
	get item(): IChatListItem { return this.currentItem; }

	update(item: IChatListItem): void {
		this.currentItem = item;
	}
}

export class ChatRequestActionContext extends ChatMessageActionContext {
	constructor(
		item: IChatListItem, actions: HTMLElement, isVisible: () => boolean,
		readonly startEditing: (requestId: string) => void | Promise<void>,
		surface?: IChatWidgetViewOptions['messageActionSurface'],
	) {
		super(item, actions, isVisible, surface);
	}
}

/** Binds reply actions and playback to the row's lifetime. */
export class ChatResponseActionContext extends ChatMessageActionContext {
	private playback: AbortController | undefined;
	private status: HTMLElement | undefined;

	constructor(
		item: IChatListItem,
		actions: HTMLElement,
		isVisible: () => boolean,
		private readonly setReading: (reading: boolean) => void,
		surface?: IChatWidgetViewOptions['messageActionSurface'],
	) { super(item, actions, isVisible, surface); }

	get isReading(): boolean { return !!this.playback; }

	override update(item: IChatListItem): void {
		const previous = this.item;
		super.update(item);
		if (previous.text !== item.text || previous.attachmentSource?.sessionId !== item.attachmentSource?.sessionId
			|| previous.attachmentSource?.threadId !== item.attachmentSource?.threadId) this.stop();
	}

	async read(run: (signal: AbortSignal) => Promise<void>): Promise<void> {
		if (!this.visible || this.playback || this.item.transient || !this.item.text) return;
		const controller = this.playback = new AbortController();
		if (!this.status) {
			this.status = h(this.actions.ownerDocument, 'span', { className: 'ash-chat-message-read-status', attributes: { role: 'status' } });
			this.actions.append(this.status);
		}
		this.status.textContent = '';
		this.setReading(true);
		try {
			await run(controller.signal);
		} catch (error) {
			if (this.playback === controller && !isCancellationError(error)) {
				this.status.textContent = localize('chat.message.readAloudFailed', 'Could not read response aloud: {0}', String(error));
			}
		} finally {
			if (this.playback === controller) this.stop();
		}
	}

	stop(): boolean {
		const controller = this.playback;
		if (!controller) return false;
		this.playback = undefined;
		controller.abort();
		if (!this.isDisposed) this.setReading(false);
		return true;
	}

	protected override disposeCore(): void {
		this.stop();
		this.status?.remove();
		this.status = undefined;
		super.disposeCore();
	}
}

export function unwrapChatResponseActionContext(context: unknown): unknown {
	return context instanceof ChatResponseActionContext ? context.item : context;
}

/** Retained transcript presentation independent of the host's visibility and DOM focus. */
export type IChatWidgetViewState = Omit<ReturnType<ChatListWidget['getViewState']>, 'visible' | 'focus'>;

export interface IChatAcceptInputOptions {
	readonly background?: boolean;
	readonly queue?: ChatRequestQueueKind;
	readonly cancelCurrentRequest?: boolean;
	readonly sideChat?: boolean;
}

/** A rendered code block borrows its editor and current model from its content owner. */
export interface IChatCodeBlockInfo {
	readonly ownerMarkdownPartId: string;
	readonly codeBlockIndex: number;
	readonly elementId: string;
	readonly uri: URI | undefined;
	readonly languageId: string | undefined;
	focus(): void;
}

/** The Welcome host owns the available targets and the current selection. */
export interface IWorkspacePickerItem {
	readonly uri: URI;
	readonly label: string;
	readonly isFolder: boolean;
}

export interface IWorkspacePickerDelegate {
	getWorkspaces(): IWorkspacePickerItem[];
	getSelectedWorkspace(): IWorkspacePickerItem | undefined;
	setSelectedWorkspace(workspace: IWorkspacePickerItem | undefined): void;
	readonly onDidChangeSelectedWorkspace: Event<IWorkspacePickerItem | undefined>;
	readonly onDidChangeWorkspaces: Event<void>;
	readonly openFolderCommand: string;
}

/** Host routing receives the accepted snapshot before model send; the live editor may already hold another draft. */
export interface IChatWidgetViewOptions {
	/** Styles the widget and its transcript using the host's presentation. */
	readonly classPrefix?: string;
	readonly showWelcome?: boolean;
	/** Use the default title for undefined, or hide the welcome for null. */
	readonly welcomeTitle?: import('../../../../base/common/observable.js').IObservable<string | null | undefined>;
	readonly configureModelInMenu?: boolean;
	readonly chatModelSlider?: boolean;
	readonly showPromptTimeline?: boolean;
	/** Minimum number of loaded rows for virtualization. Undefined keeps the full transcript mounted. */
	readonly virtualizeHistoryFrom?: import('../../../../base/common/observable.js').IObservable<number | undefined>;
	readonly promptTimelineChanges?: ChatResponseFileChangesPresentation['getChangesForPrompt'];
	readonly getTurnChanges?: ChatResponseFileChangesPresentation['getChangesForResponse'];
	readonly openTurnChanges?: ChatTurnChangesOpener;
	/** The product host owns placement of web links opened from its transcript. */
	readonly openWebLink?: (resource: URI) => Promise<void>;
	readonly openParagraphSources?: import('./widget/chatContentParts/chatMarkdownDecorationsRenderer.js').ChatParagraphSourcesOpener;
	readonly changes?: {
		refreshConversation(): Promise<void>;
		/** Allows a host with a dedicated review pane to open the same checkpoint. */
		readonly openConversation?: ChatInputDelegate['openChanges'];
		/** Only hosts that own a window workspace may supply its change summary. */
		readonly readWorkspace?: ChatInputDelegate['readWorkspaceChanges'];
	};
	readonly messagePresentation?: ChatMessagePresentation;
	/** Retained with the transcript even when its window switches workspaces. */
	readonly messageActionSurface?: 'chat' | 'code';
	readonly codeBlockPresentation?: 'card';
	readonly agentPicker?: ChatInputPartOptions['agentPicker'];
	readonly workspacePickerDelegate?: IWorkspacePickerDelegate;
	/** Embedded chat can set a default slash command for plain input. */
	readonly defaultTaskCommand?: TaskSlashCommandName;
	readonly submitHandler?: (query: string, attachedContext: readonly ChatContextAttachment[], signal?: AbortSignal, taskCommand?: TaskSlashCommandName) => Promise<boolean>;
}

export interface ChatMessagePresentation {
	readonly user: { readonly name: string; readonly icon?: Icon; };
	readonly assistant: { readonly name: string; readonly icon?: Icon; readonly renderAvatar?: (element: HTMLElement) => IDisposable; };
	readonly getReferences?: (item: IChatListItem) => readonly ChatMessageReference[];
}

export interface ChatMessageReference {
	readonly id: string;
	readonly label: string;
	open(trigger: HTMLElement): void;
}

export type ChatTurnChangesOpener = (source: NonNullable<IChatListItem['feedbackSource']>, signal: AbortSignal) => Promise<void>;

/** The live presentation owns the input; the registry never owns a conversation model. */
export interface IChatWidget {
	getFileTreeInfosForResponse(response: IChatListItem): readonly IChatFileTreeInfo[];
	getLastFocusedFileTreeForResponse(response: IChatListItem): IChatFileTreeInfo | undefined;
	readonly model?: Pick<import('./widget/chatWidget.js').IChatWidgetModel, 'onDidChange' | 'inputState' | 'queueRepliesByDefault' | 'commandInterpretation' | 'thread' | 'composerGeneration' | 'items' | 'olderHistory' | 'loadOlderHistory' | 'toolScope'>;
	readonly defaultTaskCommand?: IChatWidgetViewOptions['defaultTaskCommand'];
	readonly input: IChatInputPart;
	readonly sessionId: string | undefined;
	readonly untitledSessionId?: string;
	readonly sessionMcpServers?: ISessionMcpServerManagement;
	readonly threadId: string | undefined;
	readonly domNode: HTMLElement;
	readonly visible: boolean;
	readonly onDidChangeVisibility: Event<void>;
	readonly inputEditor: ICodeEditor | undefined;
	readonly isTranscriptProgressActive: boolean;
	readonly showInlineFollowUp?: (threadId: string) => void;
	readonly onDidHide: Event<void>;
	readonly onDidChangeViewModel: Event<void>;
	acceptInput(query?: string, options?: IChatAcceptInputOptions): Promise<void>;
	/** Submit an independent composer's snapshot without reading or replacing this widget's draft. */
	readonly sendReply?: ChatInputDelegate['send'];
	/** Opens a sent request by row ID, or edits a queued request. */
	startEditing(request: string | QueuedMessage): void | Promise<void>;
	cancelEditing?(): boolean;
	cancelTranscriptProgress?(): boolean;
	retryFailedTurn(turnId?: string): Promise<void>;
	getFindController(): IChatFindController | undefined;
	focusResponseItem(lastFocused?: boolean): void;
	focusCodeBlock(reverse?: boolean): void;
	focusInput(): void;
	getFocus(): IChatListItem | undefined;
	/** An absent item selects the first or last boundary of the current transcript. */
	getSibling(item: IChatListItem | undefined, type: 'next' | 'previous'): IChatListItem | undefined;
	focus(item: IChatListItem): void;
	reveal(item: IChatListItem): void;
	startVoiceConversation(): Promise<void>;
	/** Prepares references within this composer’s draft lifetime and admission rules. */
	acquireContext(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>, signal?: AbortSignal): Promise<readonly ChatContextAttachment[]>;
}

export interface IChatFileTreeInfo {
	readonly treeDataId: string;
	readonly treeIndex: number;
	focus(): void;
}

export interface IChatFindController {
	readonly visible: boolean;
	show(seedText?: string, focus?: boolean): void;
	hide(): void;
	next(): void;
	previous(): void;
	toggleCaseSensitive(): void;
	toggleWholeWord(): void;
	toggleRegex(): void;
	focus(): void;
}

export interface IChatWidgetService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeWidgets: Event<void>;
	/** Fires when focus moves between chats or the focused chat changes sessions. */
	readonly onDidChangeFocusedSession: Event<void>;
	/** Most recently focused, still registered and visible Chat in this window. */
	readonly lastFocusedWidget: IChatWidget | undefined;
	getAllWidgets(): readonly IChatWidget[];
	getWidgetByInputUri(uri: URI): IChatWidget | undefined;
	register(newWidget: IChatWidget): IDisposable;
}

export const IChatWidgetService = createServiceIdentifier<IChatWidgetService>('chatWidgetService');

export interface IQuickChatOpenOptions {
	readonly query: string;
	readonly isPartialQuery?: boolean;
	readonly selection?: Selection;
}

export interface IQuickChatService {
	readonly _serviceBrand: undefined;
	readonly onDidClose: Event<void>;
	readonly enabled: boolean;
	readonly focused: boolean;
	readonly sessionResource: URI | undefined;
	toggle(options?: IQuickChatOpenOptions): void;
	open(options?: IQuickChatOpenOptions): void;
	focus(): void;
	close(): void;
	openInChatView(): Promise<void>;
}

export const IQuickChatService = createServiceIdentifier<IQuickChatService>('quickChatService');

/** A borrowed presentation: the Sessions adapter retains its model and draft lifetime. */
export interface IQuickChatSession extends IDisposable {
	readonly widget: ChatWidget;
	readonly onDidDispose: Event<void>;
	setVisible(visible: boolean): void;
	reveal(): void;
}

/** The composer remains the owner of preparation; a target admits references to its input. */
export interface IChatPasteTarget {
	/** Canonical captures in this draft, without positional annotations. */
	readonly attachments: readonly ChatContextAttachment[];
	/** Capture the selection's references relative to the clipboard text before the input changes. */
	getCopiedInlinePrompt(ranges: readonly IRange[], copiedText: string): IChatCopiedInlinePrompt | undefined;
	/** Return the accepted identities and positions for the pending draft snapshot. */
	addAttachments(entries: readonly ChatContextAttachment[], signal?: AbortSignal): readonly ChatContextAttachment[];
	removeAttachments(ids: readonly string[]): void;
	/** Bind a captured snapshot to reference text already inserted by an editor paste. */
	addInlineReference(reference: ChatContextAttachment): void;
}

export interface IChatPasteTargetService {
	readonly _serviceBrand: undefined;
	registerTarget(inputUri: URI, target: IChatPasteTarget): IDisposable;
	getTarget(inputUri: URI): IChatPasteTarget | undefined;
}

export const IChatPasteTargetService = createServiceIdentifier<IChatPasteTargetService>('chatPasteTargetService');

/** Presentation operations for Workbench actions; the product adapter owns selection and drafts. */
export interface IChatViewPane extends IView {
	reopenLastClosedSessionTab(): void;
	createNewChatEditorInput(source?: ChatEditorInput): ChatEditorInput;
	/** Borrowed root used only to measure the host's content frame. */
	readonly element: HTMLElement;
	/** Borrows a retained composer outside the sidebar tabs. Releasing it preserves its model and draft. */
	createEmbeddedChat(parent: HTMLElement, titleId: string, options?: IChatWidgetViewOptions): IQuickChatSession;
	getOptimalWidth(): number;
	getSessionsViewerOrientation(): AgentSessionsViewerOrientation;
	getLastDimensions(orientation: AgentSessionsViewerOrientation): { height: number; width: number; } | undefined;
	toggleSessionsSidebar(options?: { readonly visible: boolean; }): boolean;
	focusInput(): void;
	focusSessions(): boolean;
	moveToEditor(): Promise<void>;
	returnSessionToChatView(resource: URI): Promise<void>;
	openInNewWindow(): Promise<void>;
}
