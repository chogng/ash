import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { animateElement, isReducedMotion, UI_ANIMATION_DURATION } from '../../../../base/browser/ui/animations/animations.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { clamp } from '../../../../base/common/numbers.js';
import type { IndexRailList } from './indexRailList.js';

const curve = [0.32, 0.72, 0, 1] as const;
const duration = UI_ANIMATION_DURATION.normal;
const easing = `cubic-bezier(${curve.join(', ')})`;

// Web Animations reports eased progress. Find the time on the opposite curve
// that puts the card at exactly the same scale when the pointer turns back.
function timeAtProgress(progress: number): number {
	if (progress <= 0 || progress >= 1) return progress * duration;
	const coordinate = (t: number, a: number, b: number) =>
		t * (3 * (1 - t) * ((1 - t) * a + t * b) + t * t);
	let low = 0, high = 1;
	for (let i = 0; i < 20; i++) {
		const t = (low + high) / 2;
		if (coordinate(t, curve[1], curve[3]) < progress) low = t;
		else high = t;
	}
	return duration * coordinate((low + high) / 2, curve[0], curve[2]);
}

/** The frame, its contents and the marks share a transform but become visible at different times. */
export class IndexRailOverlay extends Disposable {
	readonly card: HTMLElement;
	private readonly surface: HTMLElement;
	private readonly listeners = this._register(new DisposableStore());
	private animations: Animation[] = [];
	private first = 0;
	private current = 0;

	constructor(
		private readonly details: HTMLDetailsElement,
		private readonly list: Pick<IndexRailList<unknown>, 'element' | 'view'>,
		private readonly marks: HTMLElement,
		private readonly dismiss: () => void,
	) {
		super();
		const panel = this.panel;
		this.surface = h(panel.ownerDocument, 'div', { className: 'ash-index-rail-surface', attributes: { 'aria-hidden': 'true' } });
		this.card = h(panel.ownerDocument, 'div', { className: 'ash-index-rail-card' }, this.surface, panel);
		details.append(this.card);
		this._register(toDisposable(() => this.cancelMotion()));
	}

	private get panel(): HTMLElement { return this.list.element; }

	get closing(): boolean { return this.details.open && this.panel.inert; }

	/** Keep consecutive rows under the marks, fading the ends when more rows lie beyond them. */
	setRange(total: number, index: number): void {
		const count = this.marks.childElementCount;
		this.current = Math.max(0, index);
		this.first = Math.round((total - count) * this.current / Math.max(1, total - 1));
		for (const [i, mark] of Array.from(this.marks.children).entries()) {
			const active = i + this.first === this.current;
			const fromStart = this.first > 0 ? i : Infinity;
			const fromEnd = this.first + count < total ? count - i - 1 : Infinity;
			const edge = Math.min(fromStart, fromEnd);
			mark.classList.toggle('active', active);
			(mark as HTMLElement).style.opacity = !active && edge < 3 ? String((edge + 0.5) / 3) : '';
		}
	}

	show(pointerY?: number): void {
		const { details, panel } = this;
		panel.inert = false;
		this.transition(true, pointerY);
		const view = this.list.view!;
		// Keep the handle above the rows until the pointer intentionally moves into the list.
		if (pointerY !== undefined) {
			const handle = details.querySelector('summary')!;
			details.classList.add('guarded');
			this.listeners.add(addDisposableListener(details, 'pointermove', event => {
				if (details.classList.contains('guarded') && event.clientX >= handle.getBoundingClientRect().right) {
					details.classList.remove('guarded');
				}
			}));
			this.listeners.add(addDisposableListener(handle, 'wheel', event => {
				if (event.ctrlKey || event.metaKey) return;
				stopEvent(event);
				view.scrollBy(event.deltaY * (event.deltaMode === 2 ? view.renderHeight : event.deltaMode === 1 ? 16 : 1));
			}, { passive: false }));
		}

		const owner = details.ownerDocument;
		this.listeners.add(addDisposableListener(owner, 'pointerdown', event => {
			if (!details.contains(event.target as Node)) this.dismiss();
		}, true));
		this.listeners.add(addDisposableListener(owner, 'keydown', event => {
			// A hover preview must not take keyboard focus away from the editor.
			if (event.key !== 'Escape' || event.defaultPrevented || details.contains(event.target as Node)) return;
			stopEvent(event);
			this.dismiss();
		}, true));
		this.listeners.add(addDisposableListener(getWindow(details), 'blur', this.dismiss));
	}

	hide(immediate: boolean): void {
		this.listeners.clear();
		this.details.classList.remove('guarded');
		if (immediate) {
			this.cancelMotion();
			this.details.open = false;
			this.panel.inert = false;
		} else if (this.details.open && !this.closing) {
			this.panel.inert = true;
			this.transition(false);
		}
	}

	private cancelMotion(): void {
		for (const animation of this.animations) animation.cancel();
		this.animations = [];
	}

	private transition(opening: boolean, pointerY?: number): void {
		const { card, surface, panel, marks, details } = this;
		const finish = () => {
			if (!opening) {
				details.open = false;
				panel.inert = false;
			}
			this.cancelMotion();
		};
		const view = this.list.view;
		if (!view?.renderHeight || !view.items.length || !marks.childElementCount) { finish(); return; }
		// The first and last marks can both point outside the mounted window.
		const center = (index: number) => view.getElementTop(index) + view.getElementHeight(index) / 2;
		const pitch = view.getElementHeight(this.current);
		// A single row has no neighbors from which to measure the distance between marks.
		const rowSpacing = view.items.length === 1 ? 29 : pitch;
		const scale = clamp(marks.offsetHeight / marks.childElementCount / rowSpacing, 0.01, 1);
		const midpoint = (center(this.first) + center(this.first + marks.childElementCount - 1)) / 2;
		const height = view.renderHeight;
		const overflow = view.scrollElement.scrollHeight - height;
		if (opening && !this.animations.length && overflow > 0) {
			// Expand around the pointer, keeping the current row in view when both can fit.
			const track = marks.getBoundingClientRect();
			const offset = pointerY === undefined ? 0 : pointerY - track.top - track.height / 2;
			const current = center(this.current);
			const target = pointerY === undefined ? current : midpoint + offset / scale;
			let top = target - height / 2 - offset;
			if (Math.abs(current - target) <= height - 2 * pitch) {
				top = clamp(top, current + pitch - height, current - pitch);
			}
			// Snap to row boundaries so the top edge doesn't cut through a text label.
			view.scrollTop = top < pitch / 2 ? 0 : top > overflow - pitch / 2 ? overflow : view.getElementTop(view.indexAt(top + pitch / 2));
		}
		if (isReducedMotion(card)) { finish(); return; }

		// Fit the full list (including scrolled-out rows) to the marks. Apply the inverse
		// transform to the marks so each stroke travels with its corresponding row.
		// A preview can start after a page number. Undo any in-flight scaling before
		// measuring its inset so that a reversal follows the same path.
		const anchor = view.domNode.querySelector('[data-index-rail-anchor]');
		const bounds = anchor && card.getBoundingClientRect();
		const dx = anchor && bounds?.width
			? Math.round((anchor.getBoundingClientRect().left - bounds.left) * card.offsetWidth / bounds.width)
			: view.domNode.offsetLeft;
		const dy = midpoint - view.scrollTop - height / 2;
		const inset = marks.offsetLeft - card.offsetLeft;
		const compact = `translate(${inset - dx * scale}px, calc(-50% - ${dy * scale}px)) scale(${scale})`;
		const expanded = 'translate(0px, -50%) scale(1)';
		// Once the marks have grown by half they are invisible. Stop scaling them there.
		const fade = Math.min(0.5, 0.5 * scale / (1 - scale));
		const progress = 1 - (this.animations[0]?.effect?.getComputedTiming().progress ?? 1);
		const elapsed = timeAtProgress(progress);
		// Preserve each layer's opacity on reversal, even if its fade has already begun.
		const opacity = (node: HTMLElement, target: number, start: number, end: number) => {
			const from = this.animations.length ? Number(getWindow(node).getComputedStyle(node).opacity) : 1 - target;
			const offset = Math.max(start, progress);
			return [
				{ opacity: from, offset: 0 }, { opacity: from, offset },
				{ opacity: target, offset: Math.min(1, offset + (end - start)) }, { opacity: target, offset: 1 },
			];
		};
		const background = opening ? opacity(surface, 1, 0, fade) : opacity(surface, 0, 0.96 - fade, 1 - 0.4 * fade);
		const content = opening ? opacity(panel, 1, 0.6 * fade, fade + 0.2) : opacity(panel, 0, 0.88 - fade, 1 - 0.6 * fade);
		const lines = opening ? opacity(marks, 0, 0, fade) : opacity(marks, 1, 1 - fade, 1 - 0.1 * fade);
		this.cancelMotion();
		const play = (node: HTMLElement, frames: Keyframe[]) => {
			const animation = animateElement(node, frames, { duration, easing });
			if (animation) {
				if (elapsed) animation.currentTime = elapsed;
				this.animations.push(animation);
			}
			return animation;
		};
		const path = [{ transform: compact }, { transform: expanded }];
		const motion = play(card, opening ? path : path.reverse());
		play(surface, background);
		play(panel, content);
		play(marks, lines.map(frame => {
			const amount = Math.min(fade, opening ? frame.offset : 1 - frame.offset);
			const transform = `translate(${(dx - inset) * amount}px, ${dy * amount}px) scale(${1 + amount * (1 / scale - 1)})`;
			return { ...frame, transform, visibility: 'visible' };
		}));
		if (!motion) { finish(); return; }
		motion.onfinish = () => { if (this.animations[0] === motion) finish(); };
	}
}
