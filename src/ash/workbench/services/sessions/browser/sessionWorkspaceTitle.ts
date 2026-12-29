import './media/sessionWorkspaceTitle.css';
import { h } from '../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';

/** Titles can change or be resized without recreating the surrounding toolbar. */
export function renderSessionWorkspaceTitle(container: HTMLElement, store: DisposableStore, fallbackHover?: () => string | undefined): HTMLSpanElement {
	const title = h(container.ownerDocument, 'span', { className: 'ash-editable-title' });
	container.append(title);
	store.add(getHoverDelegate().setupDelayedHover(title, () => {
		const name = title.textContent ?? '';
		if (!title.classList.contains('editable')) return { content: fallbackHover?.() ?? name };
		const hint = localize('sessions.titlebar.renameHint', 'Double-click to rename');
		return { content: title.scrollWidth > title.clientWidth ? `${name}\n${hint}` : hint };
	}));
	return title;
}
