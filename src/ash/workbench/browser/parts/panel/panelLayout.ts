import { type Position, positionToString } from '../../../services/layout/browser/layoutService.js';

/** The layout owns the panel state. The Part paints its shared edge, while the host arranges adjacent surfaces. */
export function updatePanelLayout(
	container: HTMLElement,
	panel: HTMLElement,
	state: { readonly position: Position; readonly visible: boolean; readonly maximized: boolean; readonly flat: boolean; },
): void {
	const position = positionToString(state.position);
	const previous = container.dataset.panelPosition;
	if (previous !== position) {
		if (previous) panel.classList.remove(previous);
		panel.classList.add(position);
		container.dataset.panelPosition = position;
	}
	if (container.dataset.panelVisible !== String(state.visible)) container.dataset.panelVisible = String(state.visible);
	if (container.dataset.panelMaximized !== String(state.maximized)) container.dataset.panelMaximized = String(state.maximized);
	panel.classList.toggle('has-separator', state.flat && !state.maximized);
}
