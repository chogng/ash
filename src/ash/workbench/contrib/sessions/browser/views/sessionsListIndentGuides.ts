import type { SessionListElement } from './sessionsListCommon.js';

/** Project the model's thread depth onto a reusable row. */
export function updateSessionIndent(element: HTMLElement, row: SessionListElement): void {
	const depth = row.threadDepth;
	if (depth) {
		if (element.dataset.threadDepth !== String(depth)) {
			element.dataset.threadDepth = String(depth);
			element.style.setProperty('--sessions-fork-depth', String(depth));
		}
	} else if (element.dataset.threadDepth) {
		delete element.dataset.threadDepth;
		element.style.removeProperty('--sessions-fork-depth');
	}
}
