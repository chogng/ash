import './media/chatArtifactCard.css';
import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../../../base/common/icon.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';

interface CardContent {
	readonly title: string;
	readonly detail: string;
	readonly icon: Icon;
}

/** Native creations and delivered files share the same focusable row. Hosts own opening and optional actions. */
export class ChatArtifactCard extends Disposable {
	readonly element: HTMLElement;
	readonly button: HTMLButtonElement;

	constructor(document: Document, content: CardContent, open: () => void) {
		super();
		this.button = h(document, 'button', { className: 'ash-chat-created-artifact', attributes: { type: 'button' } });
		this.element = h(document, 'div', { className: 'ash-chat-created-artifact-row ash-action-row' }, this.button);
		this._register(toDisposable(() => this.element.remove()));
		this._register(addDisposableListener(this.button, 'click', open));
		this.update(content);
	}

	update({ title, detail, icon }: CardContent): void {
		const doc = this.button.ownerDocument;
		const glyph = h(doc, 'span', { attributes: { 'aria-hidden': 'true' } });
		appendIcon(icon, glyph);
		this.button.replaceChildren(glyph, h(doc, 'span', {}, title), h(doc, 'span', {}, detail));
	}
}
