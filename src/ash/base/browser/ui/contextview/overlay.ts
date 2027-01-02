import { addDisposableListener, closestAcrossShadowRoots, getActiveElement, getShadowRoot, isComposedAncestor, isHTMLElement } from '../../dom.js';
import { onUnexpectedError } from '../../../common/errors.js';
import { toDisposable, type IDisposable } from '../../../common/lifecycle.js';

export interface IOverlayPresentation {
	/** Cover the parent menu while a child is open, including its pointer targets. */
	readonly modalSubmenus?: boolean;
	/** Return a lifetime when the host owns placement. The control still owns dismissal and focus. */
	present(kind: 'menu' | 'picker' | 'dialog', host: HTMLElement, content: HTMLElement, dismiss: () => void): IDisposable | undefined;
}

const presentations = new WeakMap<HTMLElement, IOverlayPresentation>();
const overlayContainers = new WeakSet<HTMLElement>();

/** Marks a window or workbench surface as the popup host for controls inside it. */
export function registerOverlayContainer(root: HTMLElement): IDisposable {
	overlayContainers.add(root);
	return toDisposable(() => overlayContainers.delete(root));
}

/** Resolves the nearest modal dialog, registered overlay host, shadow root, or theme root. */
export function resolveOverlayContainer(anchor: Element): HTMLElement | ShadowRoot {
	for (let current: Element | null = anchor; current; current = current.parentElement) {
		if (isHTMLElement(current) && (current.tagName === 'DIALOG' || overlayContainers.has(current))) {
			return current;
		}
	}
	return getShadowRoot(anchor) ?? anchor.closest<HTMLElement>('[data-color-scheme]') ?? anchor.ownerDocument.body;
}

/** Limit alternative overlay placement to a single workbench, including its nested popovers. */
export function registerOverlayPresentation(root: HTMLElement, presentation: IOverlayPresentation): IDisposable {
	presentations.set(root, presentation);
	return toDisposable(() => presentations.delete(root));
}

export function getOverlayPresentation(element: HTMLElement): IOverlayPresentation | undefined {
	for (let parent = element.parentElement; parent; parent = parent.parentElement) {
		const presentation = presentations.get(parent);
		if (presentation) return presentation;
	}
	return undefined;
}

/** Follow the composed tree so embedded controls keep their native modal scope. */
export function containingDialog(target: Element | null): HTMLDialogElement | undefined {
	return closestAcrossShadowRoots<HTMLDialogElement>(target, 'dialog[open]') ?? undefined;
}

/** A point menu may have no trigger element, e.g. a right click on an unfocused field. */
export function pointOwner(document: Document, x: number, y: number): Element | null {
	return document.elementFromPoint?.(x, y) ?? getActiveElement(document);
}

function openPopover(element: HTMLElement): boolean {
	element.popover = 'manual';
	element.showPopover();
	// A beforetoggle listener can cancel opening without throwing.
	return element.matches(':popover-open');
}

function closePopover(element: HTMLElement): void {
	if (element.popover !== 'manual') return;
	if (element.matches(':popover-open')) element.hidePopover();
	element.removeAttribute('popover');
}

/** Keep DOM ownership in the top layer. A failed or cancelled mount is rolled back and returns undefined. */
export function mountOverlay(element: HTMLElement, anchor: Element | null, dismiss: () => void, menu?: { shield?: HTMLElement; }): IDisposable | undefined {
	const parent = element.parentNode;
	const current = containingDialog(element);
	const dialog = containingDialog(anchor) ?? current;
	const move = dialog && dialog !== current && !isComposedAncestor(dialog, element);
	if (move) dialog.append(element);
	const close = dialog && addDisposableListener(dialog, 'close', () => {
		if (!dialog.open) dismiss();
	});
	const mount = toDisposable(() => {
		close?.dispose();
		if (menu?.shield) closePopover(menu.shield);
		closePopover(element);
		if (move && parent && element.parentNode === dialog) parent.appendChild(element);
	});
	if (!element.isConnected || typeof element.showPopover !== 'function') return mount;
	if (!menu && !dialog && !closestAcrossShadowRoots(anchor, ':popover-open')) return mount;
	// Only expose the menu if both layers opened, with the shield underneath.
	try {
		if ((!menu?.shield || openPopover(menu.shield)) && openPopover(element)) return mount;
	} catch (error) {
		mount.dispose();
		onUnexpectedError(error);
		return undefined;
	}
	mount.dispose();
	return undefined;
}
