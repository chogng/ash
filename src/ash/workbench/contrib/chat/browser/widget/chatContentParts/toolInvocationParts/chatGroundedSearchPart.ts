import { addDisposableListener, h } from '../../../../../../../base/browser/dom.js';
import { sanitizeHtmlToFragment } from '../../../../../../../base/browser/domSanitize.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { localize } from '../../../../../../../nls.js';
import type { GroundedWebAnswer, WebSearchSource } from '../../../../../../../platform/agentHost/common/agent.js';
import { IAgentThreadService } from '../../../../../../../platform/agentHost/common/agentService.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { BaseChatToolInvocationSubPart } from './chatToolInvocationSubPart.js';
import '../media/chatGroundedSearchPart.css';

/** Only the live view may consume this answer. Never send it to Markdown previews or persistence. */
export class ChatGroundedSearchPart extends BaseChatToolInvocationSubPart {
	private live = true;
	get keepMounted(): boolean { return this.live; }

	constructor(
		document: Document,
		source: WebSearchSource,
		@IAgentThreadService threads: IAgentThreadService,
		@IOpenerService private readonly opener: IOpenerService,
	) {
		super(h(document, 'section', { className: 'ash-chat-grounded-search' }));
		const controller = new AbortController();
		this._register(toDisposable(() => controller.abort()));
		void threads.takeWebSearchAnswer(source, controller.signal).then(answer => {
			if (!controller.signal.aborted && (!answer || !this.render(answer))) this.unavailable();
		}).catch(() => {
			if (!controller.signal.aborted) this.unavailable();
		});
	}

	private unavailable(): void {
		this.live = false;
		this.domNode.textContent = localize('chat.tool.groundingExpired', 'This Google Search result was only available in the live conversation.');
		this.changedHeight.fire();
	}

	private render(answer: GroundedWebAnswer): boolean {
		const document = this.domNode.ownerDocument;
		const suggestions = h(document, 'div', { className: 'ash-chat-search-suggestions' });
		const fragment = sanitizeHtmlToFragment('<div>' + answer.suggestionsHtml + '</div>', {
			ownerDocument: document,
			config: {
				allowedTags: { override: ['div', 'style', 'span', 'a', 'svg', 'path', 'g', 'circle', 'rect', 'br'] },
				allowedAttributes: { override: ['href', 'class', 'title', 'style', 'role', 'viewbox', 'width', 'height', 'd', 'fill', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width', 'transform', 'cx', 'cy', 'r', 'x', 'y'] },
				allowedLinkProtocols: { override: ['https'] },
				allowDataAttributes: false,
			},
		});
		// The Search Suggestions widget uses inline CSS and a static SVG logo. Keep
		// those styles isolated and reject resource loads, escapes and host selectors.
		for (const element of fragment.querySelectorAll('style, [style], [fill], [stroke]')) {
			const styles = [element.localName === 'style' ? element.textContent : '', ...['style', 'fill', 'stroke'].map(key => element.getAttribute(key))];
			if (styles.some(value => value && /\\|@(?!media\b)|:host|::slotted|(?:url|image|image-set|src|paint|element)\s*\(/i.test(value.replace(/\/\*[^]*?\*\//g, '')))) return false;
		}
		const anchors = fragment.querySelectorAll('a');
		if (!anchors.length || !answer.text || !answer.sources.length) return false;
		for (const anchor of anchors) {
			if (!this.bindLink(anchor, anchor.getAttribute('href'))) return false;
		}
		suggestions.attachShadow({ mode: 'open' }).append(fragment);
		const body = h(document, 'div', { className: 'ash-chat-grounded-answer' });
		body.textContent = answer.text;
		const sources = h(document, 'div', { className: 'ash-chat-grounded-sources' });
		for (const source of answer.sources) {
			const anchor = h(document, 'a');
			anchor.textContent = source.title;
			if (!this.bindLink(anchor, source.url)) return false;
			sources.append(anchor);
		}
		this.domNode.append(body, sources, suggestions);
		this.changedHeight.fire();
		return true;
	}

	private bindLink(anchor: HTMLAnchorElement, href: string | null): boolean {
		const url = href && URL.parse(href);
		if (!url || url.protocol !== 'https:' || !url.hostname || url.username || url.password) return false;
		anchor.href = url.href;
		anchor.rel = 'noreferrer noopener';
		anchor.target = '_blank';
		this._register(addDisposableListener(anchor, 'click', event => {
			event.preventDefault();
			event.stopPropagation();
			void this.opener.open(URI.parse(url.href), { openExternal: true, allowCommands: false, allowContributedOpeners: false });
		}));
		return true;
	}
}
