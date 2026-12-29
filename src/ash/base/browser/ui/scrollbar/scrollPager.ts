import { addDisposableListener, getWindow, isHTMLElement } from '../../dom.js';
import { getTabbableElements, isTabbable } from '../../focus.js';
import { isReducedMotion } from '../animations/animations.js';
import { Button } from '../button/button.js';
import { ScrollableElement, type ScrollableElementOptions } from './scrollableElement.js';
import { Lxicon } from '../../../common/lxicons.js';
import { localize } from '../../../../nls.js';
import './scrollPager.css';

/** Pages a row of items in contentElement. Items may contain their own focusable controls. */
export class ScrollPager extends ScrollableElement {
	constructor(container: HTMLElement, options: Pick<ScrollableElementOptions, 'wheel'> = {}) {
		super(container, {
			direction: 'horizontal', horizontal: 'hidden', tabIndex: -1, scrollbarTabStop: false,
			wheel: { scrollYToX: false, ...options.wheel },
		});
		this.element.classList.add('ash-scroll-pager');
		this.addControl('left', localize('scrollLeft', 'Scroll left'));
		this.addControl('right', localize('scrollRight', 'Scroll right'));
		this._register(addDisposableListener(this.contentElement, 'focusin', event => {
			// Do not move a pressed item before its click completes.
			const target = event.target;
			if (isHTMLElement(target) && target.matches(':focus-visible')) {
				const item = this.items().find(item => item.contains(target));
				(item ?? target).scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		}));
	}

	private addControl(side: 'left' | 'right', label: string): void {
		const left = side === 'left';
		const button = this._register(new Button(this.element, {
			label, iconOnly: true, icon: left ? Lxicon.chevronLeft : Lxicon.chevronRight,
			presentation: 'secondary', onClick: () => this.page(side),
		}));
		button.element.setAttribute('aria-controls', this.scrollableElement.id);
		button.element.classList.add('ash-scroll-pager-control', side);
		this.registerWheelTarget(button.element);
		if (left) this.element.prepend(button.element);
		this._register(this.onDidScroll(() => {
			if (button.element.matches(':focus') && !this.element.classList.contains(`can-scroll-${side}`)) {
				const item = this.items().at(left ? 0 : -1);
				const target = item && (isHTMLElement(item) && isTabbable(item) ? item : getTabbableElements(item)[0]);
				(target ?? this.scrollableElement).focus({ preventScroll: true });
			}
		}));
	}

	/** A display:contents group contributes its children to the flex row. */
	private items(): Element[] {
		const window = getWindow(this.contentElement);
		return Array.from(this.contentElement.children).flatMap(child =>
			window.getComputedStyle(child).display === 'contents' ? Array.from(child.children) : [child]);
	}

	private page(side: 'left' | 'right'): void {
		const viewport = this.scrollableElement;
		const bounds = viewport.getBoundingClientRect();
		const padding = parseFloat(getWindow(viewport).getComputedStyle(viewport).scrollPaddingLeft);
		// Bring the first clipped item fully into view, even when the items vary in width.
		const left = side === 'left';
		const items = this.items();
		let distance = (left ? -1 : 1) * bounds.width / 2;
		for (const item of left ? items.reverse() : items) {
			const rect = item.getBoundingClientRect();
			if (!rect.width) continue;
			// Center a wide item when it cannot fit between the two fades.
			const inset = Math.min(padding, Math.max(0, (bounds.width - rect.width) / 2));
			const start = bounds.left + inset;
			const end = bounds.right - inset;
			if (left ? rect.left >= start - 0.5 : rect.right <= end + 0.5) continue;
			const delta = left ? rect.right - end : rect.left - start;
			if (left ? delta < -0.5 : delta > 0.5) distance = delta;
			break;
		}
		viewport.scrollBy({ left: distance, behavior: isReducedMotion(viewport) ? 'instant' : 'smooth' });
	}
}
