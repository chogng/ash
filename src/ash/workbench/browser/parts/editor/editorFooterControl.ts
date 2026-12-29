import './media/editorFooterControl.css';
import { h } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';

/** Stacks pane-owned rows below the viewport inside the pane's fullscreen boundary. */
export class EditorFooterControl extends Disposable {
	readonly domNode: HTMLElement;

	constructor(parent: HTMLElement, ...rows: HTMLElement[]) {
		super();
		this.domNode = h(parent.ownerDocument, 'div', { className: 'ash-editor-footer-control' }, ...rows);
		parent.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
	}
}
