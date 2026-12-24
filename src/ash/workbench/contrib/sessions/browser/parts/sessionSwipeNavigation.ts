import { addDisposableListener, getWindow, isElement } from '../../../../../base/browser/dom.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import type { IDisposable } from '../../../../../base/common/lifecycle.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';

export const SESSION_SWIPE_SETTING = 'sessions.swipeToNavigate';
export const PREVIOUS_SESSION_COMMAND = 'sessionsViewPane.navigatePreviousSession';
export const NEXT_SESSION_COMMAND = 'sessionsViewPane.navigateNextSession';

function canStartSwipe(target: EventTarget | null): boolean {
	if (!isElement(target)) return false;
	const transcript = target.closest('.ash-chat-transcript-viewport');
	if (!transcript || target.closest('.ash-chat-code-block-editor, input, textarea, [contenteditable="true"]')) return false;
	// A nested scroller owns the entire gesture, including momentum at its edges.
	for (let node: Element | null = target; node && node !== transcript; node = node.parentElement) {
		if (node.parentElement === transcript && node.classList.contains('ash-scrollbar-viewport')) continue;
		if (node.scrollWidth <= node.clientWidth) continue;
		const overflow = getWindow(node).getComputedStyle(node).overflowX;
		if (overflow === 'auto' || overflow === 'scroll') return false;
	}
	return true;
}

/** Keep the gesture on the grid so replacing a transcript cannot rearm its momentum. */
export function registerSessionSwipeNavigation(container: HTMLElement, configuration: IConfigurationService, commands: ICommandService): IDisposable {
	let lastTime = -Infinity;
	let distance = 0;
	let tracking = false;
	return addDisposableListener(container, 'wheel', event => {
		const start = event.timeStamp - lastTime > 200;
		lastTime = event.timeStamp;
		if (start) {
			distance = 0;
			tracking = true;
		}
		if (!tracking) return;
		if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
			event.deltaMode !== 0 || Math.abs(event.deltaX) <= 1.5 * Math.abs(event.deltaY) ||
			(start && (!configuration.getValue<boolean>(SESSION_SWIPE_SETTING) || !canStartSwipe(event.target)))) {
			tracking = false;
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		distance += event.deltaX;
		if (Math.abs(distance) < 100) return;
		tracking = false;
		void commands.executeCommand(distance > 0 ? NEXT_SESSION_COMMAND : PREVIOUS_SESSION_COMMAND).catch(onUnexpectedError);
	}, { capture: true, passive: false });
}
