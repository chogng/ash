import { addDisposableListener, getActiveElement, h, type IDimension } from '../../../../base/browser/dom.js';
import { DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, createServiceIdentifier, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { DockedEditorInput } from '../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { EditorPane, EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { EditorInputCapabilities, type IResourceEditorInput } from '../../../../workbench/common/editor.js';
import type { ChatParagraphSourcesOpener } from '../../../../workbench/contrib/chat/browser/widget/chatContentParts/chatMarkdownDecorationsRenderer.js';
import { ChatRichLinkDecorator, createChatLinkPreview, createChatLinkPreviewRow } from '../../../../workbench/contrib/chat/browser/widget/chatContentParts/chatRichLink.js';
import { chatSourcePreviewClass } from '../../../../workbench/contrib/chat/browser/widget/chatMarkdownRichContent.js';
import { EditorInputSerializers, requireRecord, requireString } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { Menus } from '../../../browser/menus.js';
import { AgentWindowModeContext, ChatConversationPageContext, SessionBrowserTabsAvailableContext } from '../../../common/contextkeys.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import './media/chatParagraphSources.css';

const sourceTitle = localize2('sessions.chat.paragraphSources.title', 'Sources');
const sourceIcon = Lxicon.library;
const sourceFocus = new RawContextKey('sessionsChatParagraphSourcesFocused', false);
const sourcesAvailable = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('chat'), ChatConversationPageContext.isEqualTo(true), SessionBrowserTabsAvailableContext.isEqualTo(true))!;

type ParagraphSourcesRequest = Parameters<ChatParagraphSourcesOpener>[0];
interface ParagraphSelection {
	readonly sources: ParagraphSourcesRequest['sources'];
	readonly anchor?: HTMLButtonElement;
	readonly openLink: (href: string) => void;
}

class ChatParagraphSourcesInput extends DockedEditorInput {
	static readonly ID = 'sessions.editorInput.paragraphSources';
	readonly resource: URI;
	readonly label = sourceTitle.value;
	private readonly current = observableValue<ParagraphSelection | undefined>(this, undefined);
	readonly selection: IObservable<ParagraphSelection | undefined> = this.current;

	constructor(id: string = generateUuid()) {
		super();
		this.capabilities = EditorInputCapabilities.Singleton;
		this.resource = URI.from({ scheme: 'ash-chat-sources', path: `/${id}` });
	}

	getIcon(): typeof sourceIcon { return sourceIcon; }

	canMove(sourceGroup: number, targetGroup: number): true | string {
		return sourceGroup === targetGroup || localize('sessions.chat.paragraphSources.move', 'Sources stays in its Chat editor group.');
	}

	select(selection: ParagraphSelection): void {
		this.current.set(selection, undefined);
	}

	detachAnchor(selection: ParagraphSelection): void {
		if (this.current.get() === selection) this.current.set({ sources: selection.sources, openLink: selection.openLink }, undefined);
	}
}

export const IChatParagraphSources = createServiceIdentifier<ChatParagraphSources>('chatParagraphSources');

/** A conversation's browser group owns its Sources editor alongside the webpages it opens. */
class ChatParagraphSources {
	constructor(
		@IAgentWindowService private readonly window: IAgentWindowService,
		@IEditorService private readonly editors: IEditorService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@INotificationService private readonly notifications: INotificationService,
	) { }

	open(request: ParagraphSourcesRequest, openLink: ParagraphSelection['openLink']): IDisposable {
		const selection = { ...request, openLink };
		let current = true;
		let input: ChatParagraphSourcesInput | undefined;
		void this.openEditor(candidate => {
			if (!current) return false;
			input = candidate;
			candidate.select(selection);
			return true;
		}).catch(error => { if (current) this.notifications.error(String(error)); });
		return toDisposable(() => {
			current = false;
			input?.detachAnchor(selection);
		});
	}

	reveal(): Promise<void> { return this.openEditor(); }

	private async openEditor(select?: (input: ChatParagraphSourcesInput) => boolean): Promise<void> {
		if (!this.contexts.contextMatchesRules(sourcesAvailable)) return;
		await this.window.openConversationBrowser(async target => {
			if (!this.contexts.contextMatchesRules(sourcesAvailable)) return;
			const input = this.window.conversationEditors.find((entry): entry is ChatParagraphSourcesInput => entry instanceof ChatParagraphSourcesInput)
				?? new ChatParagraphSourcesInput();
			if (select?.(input) === false) return;
			await this.editors.openEditor(input, { pinned: true }, target);
		});
	}
}

class ChatParagraphSourcesEditor extends EditorPane {
	static readonly ID = 'sessions.editor.paragraphSources';
	readonly id = ChatParagraphSourcesEditor.ID;
	private body!: HTMLElement;
	private count!: HTMLElement;
	private content!: HTMLElement;
	private input: ChatParagraphSourcesInput | undefined;
	private readonly mount = this._register(new MutableDisposable<DisposableStore>());
	private readonly visible = observableValue(this, false);

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super(ChatParagraphSourcesEditor.ID, theme, storage);
	}

	override create(parent: HTMLElement): void {
		this.body = h(parent.ownerDocument, 'div', { className: 'ash-chat-paragraph-sources', attributes: { tabindex: '-1', role: 'region', 'aria-label': sourceTitle.value } });
		this.count = h(parent.ownerDocument, 'div', { className: 'ash-chat-paragraph-sources-count', attributes: { role: 'status' } });
		this.content = h(parent.ownerDocument, 'div');
		this.body.append(this.count, this.content);
		parent.append(this.body);
		super.create(this.body);
		this.bindEditorContextKey(this.contexts, sourceFocus, true);
		this.registerEditorKeydown(event => {
			const input = this.input;
			if (event.key !== 'Escape' || event.defaultPrevented || !input || !this.group) return;
			event.preventDefault();
			event.stopPropagation();
			const anchor = input.selection.get()?.anchor;
			void this.group.closeEditor(input).then(closed => {
				if (closed && anchor?.isConnected) anchor.focus({ preventScroll: true });
			});
		});
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		if (!(input instanceof ChatParagraphSourcesInput)) throw new TypeError('Invalid paragraph sources input');
		this.clearInput();
		this.input = input;
		const resources = this.mount.value = new DisposableStore();
		const presentation = resources.add(new MutableDisposable<DisposableStore>());
		resources.add(autorun(reader => {
			const selection = input.selection.read(reader);
			presentation.clear();
			this.content.replaceChildren();
			this.count.textContent = !selection ? localize('sessions.chat.paragraphSources.empty', 'Choose a source label in the conversation to see the links from its paragraph.')
				: selection.sources.length === 1 ? localize('sessions.chat.paragraphSources.single', 'This paragraph · 1 link')
					: localize('sessions.chat.paragraphSources.multiple', 'This paragraph · {0} links', selection.sources.length);
			if (!selection) return;
			const store = presentation.value = new DisposableStore();
			const decorator = store.add(this.instantiation.createInstance(ChatRichLinkDecorator, selection.openLink));
			const anchors = selection.sources.map(source => {
				const row = createChatLinkPreviewRow(this.body.ownerDocument, source.href, source.title);
				if (source.preview) {
					row.classList.add(chatSourcePreviewClass);
					row.title = source.preview;
				}
				decorator.decorate(row, source.href, store);
				store.add(addDisposableListener(row, 'click', event => {
					event.preventDefault();
					selection.openLink(source.href);
				}));
				return row;
			});
			const preview = createChatLinkPreview(this.body.ownerDocument, anchors);
			this.content.append(preview);
			decorator.loadPreviewIcons(preview, store);
		}));
		const anchorState = resources.add(new MutableDisposable());
		resources.add(autorun(reader => {
			const anchor = input.selection.read(reader)?.anchor;
			anchorState.clear();
			if (this.visible.read(reader) && anchor) {
				anchor.setAttribute('aria-expanded', 'true');
				anchorState.value = toDisposable(() => anchor.setAttribute('aria-expanded', 'false'));
			}
		}));
	}

	override clearInput(): void {
		this.input = undefined;
		this.mount.clear();
	}

	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.visible.set(visible, undefined);
	}

	override layout({ height }: IDimension): void { this.body.style.height = `${height}px`; }
	override focus(): void { (this.body.querySelector<HTMLAnchorElement>('a[href]') ?? this.body).focus({ preventScroll: true }); }

	getAccessibleContent(): string {
		const selection = this.input?.selection.get();
		return selection?.sources.map(source => `${source.title}\n${source.href}`).join('\n\n') ?? this.count.textContent ?? '';
	}
}

export function getChatParagraphSourcesAccessibilityHelp(): string {
	return localize('sessions.chat.paragraphSources.openHelp', 'Press Enter on the website label at the end of a paragraph to open its links in the Sources tab. Press F2 on the label to focus the link preview. Use Tab to select a link, Enter to open it, and Escape to return to the label. In Chat, Sources is also available from Add Tab. Press Escape in Sources to close its tab and return to the label.');
}

export function registerChatParagraphSources(): void {
	registerSingleton(IChatParagraphSources, ChatParagraphSources, InstantiationType.Delayed);
	registerEditorPane({
		id: ChatParagraphSourcesEditor.ID,
		name: sourceTitle.value,
		canOpen: input => input instanceof ChatParagraphSourcesInput ? EditorPaneMatch.Default : EditorPaneMatch.None,
		create: options => options.instantiationService!.createInstance(ChatParagraphSourcesEditor),
	});
	EditorInputSerializers.registerStatic({
		typeId: ChatParagraphSourcesInput.ID,
		canSerialize: input => input instanceof ChatParagraphSourcesInput,
		serialize: input => ({ id: input.resource.path.slice(1) }),
		deserialize: value => new ChatParagraphSourcesInput(requireString(requireRecord(value, 'Sources input').id, 'Sources tab ID')),
	});
	registerAction2(class OpenChatSources extends Action2 {
		constructor() {
			super({
				id: 'ash.sessions.openChatSources', title: sourceTitle, icon: sourceIcon, precondition: sourcesAvailable,
				menu: { id: Menus.EditorAddTab, when: sourcesAvailable, group: 'navigation', order: 5 },
			});
		}
		override run(accessor: ServicesAccessor): Promise<void> { return accessor.get(IChatParagraphSources).reveal(); }
	});
	for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
		AccessibleViewRegistry.register({
			type, priority: 110, name: `${sourceFocus.key}${type}`, when: ContextKeyExpr.has(sourceFocus.key),
			getProvider: accessor => {
				const pane = accessor.get(IEditorService).activeEditorPane;
				if (!(pane instanceof ChatParagraphSourcesEditor)) return;
				const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
				return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type }, () => type === AccessibleViewType.Help
					? localize('sessions.chat.paragraphSources.help', 'The Sources tab lists links from the selected paragraph. Use Tab to move between links and Enter to open them in browser tabs. Press Escape to close Sources and return to the paragraph. Open Accessible View to read the links as text.')
					: pane.getAccessibleContent(), () => focused?.focus(), AccessibilityVerbositySettingId.Chat);
			},
		});
	}
}
