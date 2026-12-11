import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ProductSlashCommands } from '../../../services/chat/common/chatService.js';
import { IChatSideChatService } from '../common/chatSideChatService.js';
import { IChatSlashCommandService } from '../common/participants/chatSlashCommands.js';
import { LocalChatSessionUri } from '../common/model/chatUri.js';
import { IChatWidgetService } from './chat.js';
import { captureSideChatSelection } from './chatSideChat.js';

/** Registers /btw as an inline follow-up in the source conversation. */
export class BtwSlashCommandContribution extends Disposable {
	static readonly ID = 'workbench.contrib.btwSlashCommand';

	constructor(
		@IChatSlashCommandService commands: IChatSlashCommandService,
		@IChatSideChatService sideChats: IChatSideChatService,
		@IChatWidgetService widgets: IChatWidgetService,
	) {
		super();
		const inline = ProductSlashCommands.btw;
		this._register(commands.registerSlashCommand({
			command: inline.name,
			detail: localize('chat.btw.description', 'Ask a follow-up inline with its own context'),
			argumentHint: inline.argumentHint,
			executeDuringRequest: true,
		}, async (prompt, resource, options) => {
			if (!prompt.trim()) throw new Error(localize('chat.btw.inlineMissingPrompt', 'Enter a question after /btw.'));
			if (!sideChats.canAskInSideChat(resource, 'inline')) {
				throw new Error(localize('chat.btw.inlineUnavailable', 'An inline follow-up needs a conversation with history on a supported host.'));
			}
			const source = LocalChatSessionUri.parse(resource);
			const widget = source && widgets.getAllWidgets().find(widget => widget.visible && widget.sessionId === source.sessionId && widget.threadId === source.threadId);
			await sideChats.askInSideChat(resource, prompt, captureSideChatSelection(widget), { ...options, presentation: 'inline' });
		}));
	}
}
