import { animateElement } from '../../../../base/browser/ui/animations/animations.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';

/** Read all destinations before animating so one moving cell cannot affect another measurement. */
export class PartGridReflow extends Disposable {
	constructor(before: ReadonlyMap<HTMLElement, DOMRect>) {
		super();
		const targets = Array.from(before, ([element, from]) => ({ element, from, to: element.getBoundingClientRect() }));
		for (const { element, from, to } of targets) {
			if (!from.width || !from.height || !to.width || !to.height) continue;
			const x = from.left - to.left;
			const y = from.top - to.top;
			if (!x && !y && from.width === to.width && from.height === to.height) continue;
			const animation = animateElement(element, [
				{ transformOrigin: '0 0', transform: `translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})` },
				{ transformOrigin: '0 0', transform: 'none' },
			], { fill: 'none' });
			if (animation) this._register(toDisposable(() => animation.cancel()));
		}
	}
}
