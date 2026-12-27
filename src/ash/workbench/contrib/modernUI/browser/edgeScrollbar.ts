import { addDisposableListener, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { getVerticalScrollbar } from '../../../../base/browser/ui/scrollbar/verticalScrollbar.js';
import { DisposableStore, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

const verticalTrack = '.ash-scrollbar-track-vertical';
const terminalTrack = '.xterm-scrollable-element > .xterm-scrollbar.xterm-vertical';
const maxTrackInset = 12;
const collapsedEdgeSash = '.ash-sash-vertical.ash-sash-maximum';

/** Extends the outer Part's native scrollbar input into the window gutter. */
export function registerEdgeScrollbar(container: HTMLElement): IDisposable {
	const listeners = new DisposableStore();
	let hovered: HTMLElement | undefined;
	const setHovered = (track: HTMLElement | undefined, event?: PointerEvent): void => {
		if (hovered === track) return;
		if (hovered) setEdgeHover(hovered, false, event);
		hovered = track;
		if (track) setEdgeHover(track, true);
	};
	const getTarget = (event: PointerEvent): Element | undefined => {
		const track = findEdgeTrack(container, event);
		const owner = track?.parentElement;
		if (!track || !owner) {
			if (event.type === 'pointermove') setHovered(undefined, event);
			return;
		}
		setHovered(track, event);
		const { left, width } = track.getBoundingClientRect();
		const hit = container.ownerDocument.elementFromPoint(left + width / 2, event.clientY);
		if (hit && (track.contains(hit) || hit.parentElement === owner && hit.matches('.ash-scrollbar-arrow-vertical:not(:disabled)'))) {
			return hit;
		}
		// xterm reveals on a timer. A press can arrive before its track accepts pointer events.
		if (track.matches(terminalTrack) && owner.contains(hit)) {
			if (event.type === 'pointerdown') {
				for (const control of track.querySelectorAll('.xterm-slider, .xterm-scra')) {
					const bounds = control.getBoundingClientRect();
					if (event.clientY >= bounds.top && event.clientY < bounds.bottom) return control;
				}
				return track;
			}
			return;
		}
		// A widget above the rail keeps its own hit area.
		setHovered(undefined);
	};
	listeners.add(addDisposableListener(container, 'pointermove', (event: PointerEvent) => {
		if (event.pointerType === 'mouse') getTarget(event);
	}, true));
	listeners.add(addDisposableListener(container, 'pointerdown', (event: PointerEvent) => {
		if (event.pointerType !== 'mouse' || event.button !== 0 || event.defaultPrevented) return;
		const target = getTarget(event);
		const window = container.ownerDocument.defaultView;
		if (!target || !window) return;
		// Retarget onto the actual thumb, track or arrow. Its existing handlers own
		// scrolling and pointer capture, including the real pointer's drag lifetime.
		const handled = !target.dispatchEvent(new window.PointerEvent('pointerdown', {
			bubbles: true, cancelable: true, composed: true,
			pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: event.isPrimary,
			button: event.button, buttons: event.buttons, clientX: event.clientX, clientY: event.clientY,
			altKey: event.altKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, metaKey: event.metaKey,
		}));
		if (handled) {
			event.preventDefault();
			event.stopPropagation();
		}
	}, true));
	listeners.add(addDisposableListener(container, 'pointerleave', (event: PointerEvent) => {
		if (event.pointerType === 'mouse') setHovered(undefined);
	}));
	listeners.add(toDisposable(() => setHovered(undefined)));
	return listeners;
}

function setEdgeHover(track: HTMLElement, hovered: boolean, event?: PointerEvent): void {
	if (track.matches(verticalTrack)) {
		getVerticalScrollbar(track)?.setEdgeHover(hovered);
		return;
	}
	// xterm owns its hover state. Moving into its content continues the same hover.
	const owner = track.parentElement;
	if (!owner) return;
	const window = getWindow(owner);
	if (!hovered && event && owner.contains(window.document.elementFromPoint(event.clientX, event.clientY))) return;
	owner.dispatchEvent(new window.MouseEvent(hovered ? 'mouseover' : 'mouseleave'));
}

function findEdgeTrack(container: HTMLElement, event: PointerEvent): HTMLElement | undefined {
	let surface = event.target;
	if (!isHTMLElement(surface)) return;
	if (surface.matches(collapsedEdgeSash)) {
		// The last CSS pixel is the window edge. The rest of the sash remains
		// available to reopen a collapsed Part by dragging toward the editor.
		if (event.clientX < container.getBoundingClientRect().right - 1) return;
		surface = container.ownerDocument.elementsFromPoint(event.clientX, event.clientY)
			.find(element => !element.matches(collapsedEdgeSash)) ?? null;
	}
	if (!isHTMLElement(surface) || !surface.matches('.ash-workbench-part, .ash-workbench-part-frame')) return;
	const frame = surface.closest<HTMLElement>('.ash-workbench-part-frame');
	const part = surface === frame
		? frame.querySelector<HTMLElement>(':scope > .ash-workbench-part')
		: surface;
	if (!part || !container.contains(part)) return;
	const outside = (frame ?? part).getBoundingClientRect();
	const bounds = part.getBoundingClientRect();
	if (outside.right < container.getBoundingClientRect().right - 1 || event.clientX < bounds.right - 1) return;

	let closest: HTMLElement | undefined;
	// An editor border or terminal padding may separate the rail from the Part.
	// A rail farther inside belongs to a different column or nested surface.
	let closestRight = bounds.right - maxTrackInset;
	for (const track of part.querySelectorAll<HTMLElement>(`${verticalTrack}, ${terminalTrack}`)) {
		const rect = track.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0 || rect.right <= closestRight || rect.right > event.clientX) continue;
		const ownerBounds = track.parentElement!.getBoundingClientRect();
		if (event.clientY < ownerBounds.top || event.clientY >= ownerBounds.bottom) continue;
		if (track.matches(verticalTrack)) {
			if (!getVerticalScrollbar(track)?.canDelegatePointerDown()) continue;
		} else {
			const thumb = track.querySelector('.xterm-slider');
			const arrows = track.querySelectorAll('.xterm-scra');
			const arrowHeight = Math.max(0, ...Array.from(arrows, arrow => arrow.getBoundingClientRect().height));
			if (!thumb || thumb.getBoundingClientRect().height >= rect.height - 2 * arrowHeight - 1) continue;
		}
		closest = track;
		closestRight = rect.right;
	}
	return closest;
}
