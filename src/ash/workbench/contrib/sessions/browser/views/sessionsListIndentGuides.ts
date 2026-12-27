import type { SessionListElement } from './sessionsListCommon.js';

/** Project the model's group and thread depth onto a reusable row. */
export function updateSessionIndent(element: HTMLElement, row: SessionListElement): void {
	if (row.groupDepth) {
		element.dataset.groupDepth = String(row.groupDepth);
		element.style.setProperty('--sessions-group-depth', String(row.groupDepth));
	} else if (element.dataset.groupDepth) {
		delete element.dataset.groupDepth;
		element.style.removeProperty('--sessions-group-depth');
	}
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
