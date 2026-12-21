import { addDisposableListener, getActiveElement, getShadowRoot } from '../../dom.js';
import { toDisposable, type IDisposable } from '../../../common/lifecycle.js';

/** Follow the composed tree so embedded controls keep their native modal scope. */
export function containingDialog(target: Element | null): HTMLDialogElement | undefined {
	for (let node = target; node; node = getShadowRoot(node)?.host ?? null) {
		const dialog = node.closest<HTMLDialogElement>('dialog[open]');
		if (dialog) return dialog;
	}
	return undefined;
}

/** A point menu may have no trigger element, e.g. a right click on an unfocused field. */
export function pointOwner(document: Document, x: number, y: number): Element | null {
	return document.elementFromPoint?.(x, y) ?? getActiveElement(document);
}

/** Keep DOM ownership for focus and events, but use viewport coordinates above clipped hosts. */
export function mountOverlay(element: HTMLElement, anchor: Element | null, dismiss: () => void, menu?: { shield?: HTMLElement; }): IDisposable {
	const parent = element.parentNode;
	const current = containingDialog(element);
	const dialog = containingDialog(anchor) ?? current;
	const move = dialog && dialog !== current && !element.contains(dialog);
	if (move) dialog.append(element);
	const close = dialog && addDisposableListener(dialog, 'close', () => {
		if (!dialog.open) dismiss();
	});
	const topLayer = menu || dialog || anchor?.closest(':popover-open');
	if (topLayer && element.isConnected && typeof element.showPopover === 'function') {
		// Mount the pointer shield first, after reparenting, so it covers the viewport behind the menu.
		if (menu?.shield) {
			menu.shield.popover = 'manual';
			menu.shield.showPopover();
		}
		element.popover = 'manual';
		element.showPopover();
	}
	return toDisposable(() => {
		close?.dispose();
		if (menu?.shield?.matches(':popover-open')) menu.shield.hidePopover();
		if (element.popover === 'manual') {
			if (element.matches(':popover-open')) element.hidePopover();
			element.removeAttribute('popover');
		}
		if (move && parent && element.parentNode === dialog) parent.appendChild(element);
	});
}
