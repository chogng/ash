import { addDisposableListener } from '../../../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../../nls.js';
import type { ICodeEditor } from '../../../../../../browser/editorBrowser.js';
import type { View } from '../../../../../../browser/view.js';
import type { Position } from '../../../../../../common/core/position.js';

export interface InlineEditAction {
	readonly label: string;
	run(): void;
}

export class GutterIndicatorView extends Disposable {
	constructor(editor: ICodeEditor, view: View, target: Position, actions: readonly InlineEditAction[]) {
		super();
		const root = view.domNode.domNode;
		const doc = root.ownerDocument;
		const button = doc.createElement('button');
		button.type = 'button';
		button.className = 'inline-edits-view-gutter-indicator';
		button.title = localize('inlineSuggestions', 'Inline Suggestions');
		button.setAttribute('aria-label', button.title);
		button.textContent = '→';
		const bar = doc.createElement('div');
		bar.className = 'inline-suggestion-toolbar inline-edit-actions';
		bar.setAttribute('role', 'toolbar');
		bar.setAttribute('aria-label', button.title);
		const setOpen = (open: boolean) => {
			bar.hidden = !open;
			button.setAttribute('aria-expanded', String(open));
		};
		setOpen(false);
		for (const action of actions) {
			const item = doc.createElement('button');
			item.type = 'button';
			item.textContent = action.label;
			this._register(addDisposableListener(item, 'click', () => {
				setOpen(false);
				action.run();
			}));
			bar.append(item);
		}
		const layout = () => {
			const { scrollPosition, viewportSize, lineHeight } = view.viewportLayout;
			const top = view.getPositionContentCoordinates(target).top - scrollPosition.top;
			const left = editor.getLayoutInfo().contentLeft;
			button.hidden = top < 0 || top >= viewportSize.height || left < 14;
			if (button.hidden) setOpen(false);
			button.style.left = Math.max(0, left - lineHeight) + 'px';
			button.style.top = top + 'px';
			button.style.width = Math.min(left, lineHeight) + 'px';
			button.style.height = lineHeight + 'px';
			if (!bar.hidden) {
				bar.style.left = Math.max(0, Math.min(left, viewportSize.width - bar.offsetWidth)) + 'px';
				bar.style.top = Math.max(0, Math.min(top, viewportSize.height - bar.offsetHeight)) + 'px';
			}
		};
		this._register(addDisposableListener(button, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(bar, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(button, 'click', () => {
			setOpen(!!bar.hidden);
			layout();
		}));
		this._register(addDisposableListener(root, 'mousedown', e => {
			if (e.target !== button && !bar.contains(e.target as Node)) setOpen(false);
		}));
		this._register(view.onDidChangeLayout(layout));
		root.append(button, bar);
		this._register(toDisposable(() => { button.remove(); bar.remove(); }));
		layout();
	}
}
