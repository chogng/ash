import { addDisposableListener, isElement } from '../../../../../../base/browser/dom.js';
import { Lazy } from '../../../../../../base/common/lazy.js';
import { type DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { type ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';

// Find and tree navigation only know the ancestor element. Keep the lookup weak
// so an evicted row never needs a transcript-wide subscription or a retained DOM.
const expansions = new WeakMap<HTMLDetailsElement, Lazy<ISettableObservable<boolean>>>();

/** Bind a mounted Chat disclosure to its local state. History stores plain snapshots. */
export function bindChatDisclosure(
	store: DisposableStore, details: HTMLDetailsElement,
	onChange: (open: boolean) => void, initial = details.open,
): void {
	if (details.open !== initial) details.open = initial;
	// A long history can contain hundreds of untouched groups in screen reader
	// mode. Only allocate the observable and subscription on first interaction.
	expansions.set(details, new Lazy(() => {
		const expanded = observableValue('chatDisclosure', initial);
		store.add(expanded.onDidChange(open => {
			if (details.open !== open) details.open = open;
			onChange(open);
		}));
		return expanded;
	}));
	store.add(toDisposable(() => expansions.delete(details)));
}

/** Share listeners across the transcript, including nested command panels. */
export function installChatDisclosureListeners(store: DisposableStore, transcript: HTMLElement): void {
	// The transcript's managed wheel handler runs before native scrolling.
	// Leave the browser in charge while any inner disclosure can still move.
	store.add(addDisposableListener(transcript, 'wheel', event => {
		if (!event.deltaY || !isElement(event.target)) return;
		const selector = '.ash-chat-disclosure-scroll';
		let node = event.target.closest(selector);
		while (node && transcript.contains(node)) {
			// The rounded heights can differ from the actual scroll range by one pixel.
			if (event.deltaY < 0 ? node.scrollTop > 0 : node.scrollHeight - node.clientHeight - node.scrollTop > 1) {
				event.stopPropagation();
				return;
			}
			node = node.parentElement?.closest(selector) ?? null;
		}
	}, { passive: true }));
	// Keyboard activation of a native summary also generates a click. Commit
	// before paint instead of waiting for the browser's coalesced toggle task.
	store.add(addDisposableListener(transcript, 'click', event => {
		if (event.defaultPrevented || !event.cancelable || !isElement(event.target)) return;
		const trigger = event.target.closest('summary, a, button, input, select, textarea, [contenteditable]');
		if (trigger?.tagName !== 'SUMMARY') return;
		const details = trigger.parentElement as HTMLDetailsElement;
		if (!expansions.has(details)) return;
		event.preventDefault();
		setChatDisclosureExpanded(details, !details.open);
	}));
	// Native toggle doesn't bubble. Capture browser reveals and external .open
	// writes. Observable equality suppresses the delayed echo of our own changes.
	store.add(addDisposableListener(transcript, 'toggle', event => {
		const details = event.target as HTMLDetailsElement;
		expansions.get(details)?.value.set(details.open);
	}, true));
}

/** Returns whether changing the model triggered the disclosure's render callback. */
export function setChatDisclosureExpanded(details: HTMLDetailsElement, open: boolean): boolean {
	const expanded = expansions.get(details)?.value;
	if (expanded && expanded.get() !== open) {
		expanded.set(open);
		return true;
	}
	// An external write can precede its toggle event. Also support plain
	// details in Markdown that have no Chat state or lazy render callback.
	if (details.open !== open) details.open = open;
	return false;
}
