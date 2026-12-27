import { localize, localize2 } from '../../../../../nls.js';
import { getActiveDocument, h } from '../../../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, MenuItemAction, MenusRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IAppServerApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import { buildOpenSessionLinkUri } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWebWorkerService } from '../../../../../platform/webWorker/browser/webWorkerService.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IChatService, type ThreadRead } from '../../../../services/chat/common/chatService.js';
import { IChatSessionNavigationService, withChatConversation } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { getCompletedChatResponseSource, type IChatListItem } from '../../common/model/chatViewModel.js';
import { ChatContextMenuActionContext, ChatMessageActionContext, IChatWidgetService, unwrapChatResponseActionContext } from '../chat.js';
import { renderChatClipboardHtml, toPortableMarkdown } from '../widget/chatClipboard.js';
import { expandChatRichContentForCopy } from '../widget/chatMarkdownRichContent.js';
import { CopyActionViewItem, type CopyActionOperation } from '../widget/copyActionViewItem.js';

// Single-host owners retain the established local address namespace.
const connectionAuthority = 'local';
export const CopyItemActionId = 'workbench.action.chat.copyItem';

export class ChatCopyActionViewItem extends CopyActionViewItem {
	private status: HTMLElement | undefined;

	constructor(action: MenuItemAction, options: ActionViewItemOptions, @IAccessibilityService private readonly accessibility: IAccessibilityService) {
		super(action, { ...options, iconOnly: true });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const row = this.actionContext;
		const status = this.status = h(container.ownerDocument, 'span', { className: 'ash-chat-message-copy-status', attributes: { role: 'status' } });
		(row instanceof ChatMessageActionContext ? row.actions : container).append(status);
		this._register(toDisposable(() => status.remove()));
	}

	override setActionContext(context: unknown): void {
		super.setActionContext(context);
		if (this.status && context instanceof ChatMessageActionContext && this.status.parentElement !== context.actions) {
			context.actions.append(this.status);
		}
	}

	protected override getCopyOperation(): CopyActionOperation | undefined {
		const row = this.actionContext;
		const status = this.status;
		if (!(row instanceof ChatMessageActionContext) || !status) return undefined;
		const item = row.item;
		return {
			isCurrent: () => this.actionContext === row && row.visible && row.item === item && !!item.text,
			run: () => {
				status.textContent = '';
				return this.action.run(item);
			},
			onSuccess: () => this.accessibility.status(localize('chat.message.copied', 'Message copied.')),
			onError: error => { status.textContent = localize('chat.message.copyFailed', 'Could not copy message: {0}', String(error)); },
		};
	}
}

export class ChatCopyActionRendering extends Disposable {
	static readonly ID = 'chat.copyActionRendering';

	constructor(@IActionViewItemService presentations: IActionViewItemService) {
		super();
		for (const menu of [MenuId.ChatMessageTitle, MenuId.ChatMessageFooter]) {
			this._register(presentations.register(menu, CopyItemActionId, (action, options, instantiation) =>
				action instanceof MenuItemAction ? instantiation.createInstance(ChatCopyActionViewItem, action, options) : undefined));
		}
	}
}

export class CopyChatSessionLinkAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.copySessionLink',
			title: localize2('chat.copySessionLink', 'Chat: Copy Chat Link'),
			shortTitle: localize2('chat.copySessionLink.label', 'Copy Chat Link'),
			icon: Lxicon.share,
			f1: true,
			menu: [
				{ id: MenuId.ChatTitle, group: '1_cutcopypaste', order: 10 },
				{
					id: MenuId.ChatMessageFooter,
					group: 'navigation',
					order: 11,
					when: ContextKeyExpr.and(ContextKeyExpr.not(IsSessionsWindowContext.key), ChatContextKeys.enabled.isEqualTo(true), ChatContextKeys.responseHasConversationLink.isEqualTo(true)),
				},
			],
		});
	}

	override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
		context = unwrapChatResponseActionContext(context);
		const navigation = accessor.get(IChatSessionNavigationService);
		const selected = context === undefined ? navigation.getActiveConversation() : getCompletedChatResponseSource(context) ?? context;
		if (!selected || typeof selected !== 'object' || !('sessionId' in selected) || !('threadId' in selected)
			|| typeof selected.sessionId !== 'string' || !selected.sessionId || typeof selected.threadId !== 'string' || !selected.threadId) {
			throw new Error(localize('chat.sessionLink.draft', 'Send a message in this chat before copying its link.'));
		}
		// Capture the command target before asynchronous reads; later selection changes cannot redirect it.
		const { sessionId, threadId } = selected;
		const clipboard = accessor.get(IClipboardService);
		const accessibility = accessor.get(IAccessibilityService);
		if (navigation.prepareConversationLink) {
			const address = await navigation.prepareConversationLink(sessionId, threadId);
			await clipboard.writeText(buildOpenSessionLinkUri(address.sessionId, address.threadId, address.connectionAuthority).toString());
		} else {
			await withChatConversation(accessor.get(IChatService), accessor.get(IAppServerApi), sessionId, threadId,
				() => clipboard.writeText(buildOpenSessionLinkUri(sessionId, threadId, connectionAuthority).toString()));
		}
		accessibility.status(localize('chat.sessionLink.copied', 'Chat link copied to clipboard'));
	}
}

export function registerChatCopyActions(): void {
	for (const finalResponse of [false, true]) {
		registerAction2(class CopyAllAction extends Action2 {
			constructor() {
				super({
					id: finalResponse ? 'workbench.action.chat.copyFinalResponse' : 'workbench.action.chat.copyAll',
					title: finalResponse ? localize2('chat.copyFinalResponse', 'Chat: Copy Final Response') : localize2('chat.copyAll', 'Chat: Copy Chat'),
					precondition: ChatContextKeys.enabled.isEqualTo(true),
					f1: true,
				});
			}

			public override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
				const navigation = accessor.get(IChatSessionNavigationService);
				const widget = accessor.get(IChatWidgetService).lastFocusedWidget;
				const selected = context === undefined ? widget ?? navigation.getActiveConversation() : context;
				if (!selected || typeof selected !== 'object' || !('sessionId' in selected) || !('threadId' in selected)
					|| typeof selected.sessionId !== 'string' || !selected.sessionId || typeof selected.threadId !== 'string' || !selected.threadId) {
					return;
				}
				const { sessionId, threadId } = selected;
				const chat = accessor.get(IChatService);
				const clipboard = accessor.get(IClipboardService);
				const accessibility = accessor.get(IAccessibilityService);
				const copy = async (conversation: ThreadRead): Promise<void> => {
					// Read the owning transcript, including history outside the mounted list.
					const messages: string[] = [];
					for (const entry of conversation.transcript.entries) {
						if (finalResponse && !(entry.type === 'item' && entry.item.type === 'agentMessage' && !entry.transient && (entry.item.phase == null || entry.item.phase === 'final_answer')
							|| entry.type === 'voiceTranscript' && entry.transcript.speaker !== 'user')) { continue; }
						let speaker: string;
						let text: string;
						if (entry.type === 'item' && (entry.item.type === 'userMessage' || entry.item.type === 'agentMessage')) {
							speaker = entry.item.type === 'userMessage' ? localize('chat.copyAll.user', 'User') : localize('chat.copyAll.assistant', 'Assistant');
							text = entry.item.text;
						} else if (entry.type === 'voiceTranscript') {
							speaker = entry.transcript.speaker === 'user' ? localize('chat.copyAll.user', 'User') : localize('chat.copyAll.assistant', 'Assistant');
							text = entry.transcript.text;
						} else {
							continue;
						}
						if (text) {
							if (finalResponse) { messages.splice(0, messages.length, text); }
							else { messages.push(`${speaker}: ${text}`); }
						}
					}
					if (messages.length) {
						await clipboard.writeText(toPortableMarkdown(messages.join('\n\n')));
						accessibility.status(finalResponse ? localize('chat.copyFinalResponse.copied', 'Final response copied to clipboard') : localize('chat.copyAll.copied', 'Chat copied to clipboard'));
					}
				};
				const connection = navigation.captureConnection?.(sessionId);
				try {
					if (connection) {
						await connection.assertCurrent();
						const conversation = await chat.readThread(sessionId, threadId);
						await connection.assertCurrent();
						await copy(conversation);
					} else {
						const appServer = accessor.get(IAppServerApi);
						await withChatConversation(chat, appServer, sessionId, threadId, copy);
					}
				} finally {
					connection?.dispose();
				}
			}
		});

	}

	registerAction2(class CopyItemAction extends Action2 {
		constructor() {
			super({
				id: CopyItemActionId,
				title: localize2('chat.message.copy', 'Copy message'),
				icon: Lxicon.copy,
				precondition: ContextKeyExpr.or(ChatContextKeys.requestHasText.isEqualTo(true), ChatContextKeys.responseHasText.isEqualTo(true)),
				menu: [
					{ id: MenuId.ChatMessageTitle, group: 'navigation', order: 1 },
					{ id: MenuId.ChatMessageFooter, group: 'navigation', order: 1 },
				],
			});
		}
		public override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
			if (context instanceof ChatContextMenuActionContext) {
				const clipboard = accessor.get(IClipboardService);
				const accessibility = accessor.get(IAccessibilityService);
				if (clipboard.writeTextWithHtml) {
					await clipboard.writeTextWithHtml(context.text, Promise.resolve(context.html));
				} else {
					await clipboard.writeText(context.text);
				}
				accessibility.status(localize('chat.selection.copied', 'Selection copied.'));
				return;
			}
			context = unwrapChatResponseActionContext(context);
			if (!context || typeof context !== 'object' || !('text' in context) || typeof context.text !== 'string' || !('type' in context) || context.type !== 'agentMessage' && context.type !== 'userMessage') return;
			const clipboard = accessor.get(IClipboardService);
			if (context.type === 'userMessage') {
				await clipboard.writeText(context.text);
				return;
			}
			const richContent = (context as IChatListItem).markdown?.richContent;
			const text = toPortableMarkdown(expandChatRichContentForCopy(context.text, richContent));
			if (clipboard.writeTextWithHtml && richContent?.parts.some(part => part.kind === 'image')) {
				const html = renderChatClipboardHtml(context.text, richContent, getActiveDocument(), accessor.get(IWebWorkerService));
				await clipboard.writeTextWithHtml(text, html);
			} else {
				await clipboard.writeText(text);
			}
		}
	});
	MenusRegistry.appendMenuItem(MenuId.ChatContext, {
		command: {
			id: CopyItemActionId,
			get title() { return localize2('chat.message.copyTooltip', 'Copy'); },
			icon: Lxicon.copy,
		},
		group: 'navigation',
		order: 1,
	});
	registerAction2(CopyChatSessionLinkAction);
}
