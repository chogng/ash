import { addDisposableListener } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { Disposable } from '../../../../base/common/lifecycle.js';

type Viewport = Pick<VisualViewport, 'offsetLeft' | 'offsetTop' | 'width' | 'height' | 'scale'>;

/** Only remove the part of the host obscured by the keyboard. Pinch zoom stays browser-owned. */
export function visibleBounds(host: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, viewport: Viewport | null) {
	const { width, height } = host;
	if (!viewport || viewport.scale !== 1) return { left: 0, top: 0, width, height };
	const x = viewport.offsetLeft - host.left;
	const y = viewport.offsetTop - host.top;
	const left = Math.max(0, x);
	const top = Math.max(0, y);
	return {
		left, top,
		width: Math.max(0, Math.min(width, x + viewport.width) - left),
		height: Math.max(0, Math.min(height, y + viewport.height) - top),
	};
}

/** Resize the real layout root so all consumers, including pickers, see the same viewport. */
export class MobileVisualViewport extends Disposable {
	constructor(root: HTMLElement) {
		super();
		const host = root.parentElement!;
		const viewport = root.ownerDocument.defaultView!.visualViewport;
		if (!viewport) return;
		const update = () => {
			const rect = host.getBoundingClientRect();
			const bounds = visibleBounds(rect, viewport);
			root.style.left = bounds.left + 'px';
			root.style.top = bounds.top + 'px';
			root.style.width = bounds.width + 'px';
			root.style.height = bounds.height + 'px';
			root.style.setProperty('--ash-mobile-left', rect.left + bounds.left + 'px');
			root.style.setProperty('--ash-mobile-top', rect.top + bounds.top + 'px');
			root.style.setProperty('--ash-mobile-bottom', rect.top + bounds.top + bounds.height + 'px');
			root.style.setProperty('--ash-mobile-width', bounds.width + 'px');
			root.style.setProperty('--ash-mobile-height', bounds.height + 'px');
		};
		this._register(observeElementSize(host, update));
		this._register(addDisposableListener(viewport, 'resize', update));
		this._register(addDisposableListener(viewport, 'scroll', update));
		update();
	}
}
