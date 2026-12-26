/** The tree supplies ancestor guides and tracks their active state. Only draw the
 * levels that actually reserve an inset, including retained shortcuts moved between groups. */
export function updateSessionIndent(element: HTMLElement, parent: HTMLElement | undefined): void {
	const nested = parent?.dataset.item !== undefined && parent.dataset.section === undefined;
	const depth = nested ? Math.min(4, Number(parent.dataset.threadDepth ?? 0) + 1) : 0;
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
