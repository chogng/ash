import { addDisposableListener } from '../../dom.js';
import { DisposableStore } from '../../../common/lifecycle.js';

/** The owner commits dismissal after any validation or unsaved changes checks. */
export function registerModalDismissal(element: HTMLDialogElement, dismiss: () => void, lightDismiss = false): DisposableStore {
	const listeners = new DisposableStore();
	listeners.add(addDisposableListener(element, 'cancel', event => {
		event.preventDefault();
		dismiss();
	}));
	if (!lightDismiss) return listeners;
	if (typeof element.closedBy === 'string') {
		element.setAttribute('closedby', 'any');
	} else {
		// The dialog also receives clicks on its own padding. Check where the pointer started and ended.
		const isBackdrop = (event: MouseEvent) => {
			if (event.target !== element) return false;
			const { left, top, right, bottom } = element.getBoundingClientRect();
			return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
		};
		let pressedBackdrop = false;
		listeners.add(addDisposableListener(element, 'pointerdown', event => {
			pressedBackdrop = event.isPrimary && event.button === 0 && isBackdrop(event);
		}));
		listeners.add(addDisposableListener(element, 'click', event => {
			if (!pressedBackdrop || event.detail === 0 || !isBackdrop(event)) return;
			event.stopPropagation();
			dismiss();
		}));
	}
	return listeners;
}

export function showModal(element: HTMLDialogElement): void {
	if (element.open) return;
	if (typeof element.showModal === 'function') element.showModal();
	else element.open = true;
}

export function closeModal(element: HTMLDialogElement): void {
	if (!element.open) return;
	if (typeof element.close === 'function') element.close();
	else element.open = false;
}
