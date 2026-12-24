import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { View } from '../../../../browser/view.js';
import type { Position } from '../../../../common/core/position.js';

export class InlineCompletionsHintsWidget extends Disposable {
	constructor(view: View, position: Position, always: boolean, index: number, count: number, cycle: (delta: number) => void, accept: () => void, dismiss: () => void) {
		super();
		const root = view.domNode.domNode;
		const doc = root.ownerDocument;
		const bar = doc.createElement('div');
		bar.className = 'inline-suggestion-toolbar';
		bar.hidden = !always;
		bar.setAttribute('role', 'toolbar');
		bar.setAttribute('aria-label', localize('inlineSuggestions', 'Inline Suggestions'));
		const button = (label: string, title: string, run: () => void) => {
			const element = doc.createElement('button');
			element.type = 'button';
			element.textContent = label;
			element.title = title;
			element.setAttribute('aria-label', title);
			this._register(addDisposableListener(element, 'click', run));
			bar.append(element);
		};
		if (count > 1) {
			button('‹', localize('inlineSuggest.previous', 'Show Previous Inline Suggestion'), () => cycle(-1));
			const counter = doc.createElement('span');
			counter.textContent = (index + 1) + '/' + count;
			bar.append(counter);
			button('›', localize('inlineSuggest.next', 'Show Next Inline Suggestion'), () => cycle(1));
		}
		button(localize('inlineSuggest.accept', 'Accept'), localize('inlineSuggest.commit', 'Accept Inline Suggestion'), accept);
		button('×', localize('inlineSuggest.hide', 'Hide Inline Suggestion'), dismiss);
		this._register(addDisposableListener(bar, 'mousedown', event => event.preventDefault()));
		root.append(bar);
		this._register(toDisposable(() => bar.remove()));
		const layout = () => {
			if (bar.hidden) return;
			const point = view.getPositionContentCoordinates(position);
			const { scrollPosition, viewportSize } = view.viewportLayout;
			const y = point.top - scrollPosition.top;
			bar.style.top = (y > bar.offsetHeight ? y - bar.offsetHeight : y + point.height) + 'px';
			bar.style.left = Math.max(0, Math.min(viewportSize.width - bar.offsetWidth, point.left - scrollPosition.left)) + 'px';
		};
		if (!always) {
			const hide = this._register(new RunOnceScheduler(() => { bar.hidden = true; }, 250));
			this._register(addDisposableListener(root, 'mouseover', event => {
				const target = event.target as HTMLElement | null;
				if (target?.closest('.stanza-editor-inline-completion, .inline-suggestion-toolbar')) {
					hide.cancel();
					bar.hidden = false;
					layout();
				} else if (!bar.hidden) hide.schedule();
			}));
			this._register(addDisposableListener(root, 'mouseleave', () => hide.schedule()));
		}
		this._register(view.onDidChangeLayout(layout));
		layout();
	}
}
