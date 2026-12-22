import { bindChatDisclosure, setChatDisclosureExpanded } from './chatDisclosure.js';
import { h } from '../../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { DomWidget } from '../../../../../../platform/domWidget/browser/domWidget.js';

/** A stable native disclosure shared by transcript content parts. */
export abstract class ChatCollapsibleContentPart extends DomWidget {
	readonly domNode: HTMLDetailsElement;
	get element(): HTMLElement { return this.domNode; }
	protected readonly summary: HTMLElement;
	protected readonly changedHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this.changedHeight.event;

	protected constructor(document: Document, className?: string, expanded = false) {
		super();
		this.domNode = h(document, 'details', { className });
		this.summary = h(document, 'summary');
		this.domNode.append(this.summary);
		bindChatDisclosure(this._store, this.domNode, open => {
			this.expansionDidChange(open);
			this.changedHeight.fire();
		}, expanded);
		this._register(toDisposable(() => this.domNode.remove()));
	}

	setExpanded(expanded: boolean): void {
		setChatDisclosureExpanded(this.domNode, expanded);
	}

	protected expansionDidChange(_expanded: boolean): void { }
}
