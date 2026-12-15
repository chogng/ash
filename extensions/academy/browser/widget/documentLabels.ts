// Block elements can be reused across edits. Keep only their current label, without
// retaining removed nodes or recreating the editable DOM during a language switch.
const labels = new WeakMap<HTMLElement, () => void>();

export function bindDocumentLabel(element: HTMLElement, update: () => void): void {
	labels.set(element, update);
	element.dataset.documentLabel = '';
	update();
}

export function refreshDocumentLabels(container: HTMLElement): void {
	for (const element of container.querySelectorAll<HTMLElement>('[data-document-label]')) labels.get(element)?.();
}
