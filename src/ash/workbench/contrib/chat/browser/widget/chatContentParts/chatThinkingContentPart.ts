import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import type { IChatListItem } from '../../../common/model/chatViewModel.js';
import { ChatThinkingTitleController } from '../chatThinkingTitleController.js';
import { ChatCollapsibleMarkdownContentPart } from './chatCollapsibleMarkdownContentPart.js';
import type { ChatMarkdownContentPart } from './chatMarkdownContentPart.js';
import './media/chatThinkingContent.css';

/** Owns the disclosure around a row-owned Markdown part; transcript data determines its status. */
export class ChatThinkingContentPart extends ChatCollapsibleMarkdownContentPart {
	private readonly title: ChatThinkingTitleController;

	constructor(
		document: Document,
		markdown: ChatMarkdownContentPart,
		options: { readonly expanded: boolean; readonly visible: boolean; readonly scrollable: boolean; },
	) {
		super(document, markdown, { ...options, className: 'ash-chat-thinking' });
		this.title = new ChatThinkingTitleController(this.domNode, this.summary);
		if (options.scrollable) {
			const body = markdown.domNode;
			body.classList.add('ash-fade-vertical');
			this._register(addDisposableListener(body, 'wheel', event => {
				// The transcript consumes wheel events before native scrolling runs.
				// Let it take over only when the body can't move in this direction.
				if (event.deltaY < 0 ? body.scrollTop > 0
					: event.deltaY > 0 && Math.ceil(body.scrollTop) < body.scrollHeight - body.clientHeight) {
					event.stopPropagation();
				}
			}, { passive: true }));
		}
	}

	public updateThinking(item: IChatListItem): void {
		this.title.update(item);
		this.markdown.tryIncrementalUpdate({ value: item.text, supportThemeIcons: true, supportAlertSyntax: true }, item.transient);
	}
}
