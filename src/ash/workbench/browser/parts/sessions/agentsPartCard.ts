import type { WorkbenchPartView } from '../../workbenchPartView.js';

export const AgentsPartCard = {
	GAP: 4,
	BORDER_WIDTH: 1,
} as const;

/** Reserves the outline outside the Part. Adjacent details paint their shared edge. */
export function applyAgentsPartCardFrame(
	view: WorkbenchPartView<string>,
	options: { readonly leadingGap: boolean; readonly joinsDetails: boolean; },
): void {
	const { GAP, BORDER_WIDTH } = AgentsPartCard;
	const { leadingGap, joinsDetails } = options;
	view.frame.classList.add('ash-sessions-content-frame');
	view.frame.classList.toggle('joins-details', joinsDetails);
	view.setFrameInsets({
		top: BORDER_WIDTH,
		right: joinsDetails ? 0 : GAP + BORDER_WIDTH,
		bottom: GAP + BORDER_WIDTH,
		left: (leadingGap ? GAP : 0) + BORDER_WIDTH,
	});
}
