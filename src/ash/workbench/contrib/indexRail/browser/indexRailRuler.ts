import { h, stopEvent } from '../../../../base/browser/dom.js';
import { groupIndexRailItems } from './indexRailLayout.js';
import type { IndexRailList, IndexRailListOptions } from './indexRailList.js';

export interface IndexRailRulerOptions<T> {
	readonly placement: 'ruler';
	/** Normalized position within the indexed content. */
	readonly getPosition: (item: T) => number;
	readonly getMarkLabel: (first: T, count: number) => string;
}

const markGap = 24;

/** Keep markers near their content positions while reserving space for the remaining markers. */
function spaceMarkCenters(positions: readonly number[], height: number): number[] {
	let previous = -markGap / 2;
	return positions.map((position, index) => {
		const limit = height - markGap / 2 - (positions.length - index - 1) * markGap;
		previous = Math.min(limit, Math.max(previous + markGap, position * height));
		return previous;
	});
}

/** Each positioned marker opens just the items in its group. */
export class IndexRailRuler<T> {
	private readonly marks: HTMLElement;
	private openIndex: number | undefined;
	private buckets: readonly (readonly T[])[] = [];

	constructor(
		private readonly element: HTMLElement,
		private readonly list: IndexRailList<T>,
		private readonly options: IndexRailListOptions<T> & IndexRailRulerOptions<T>,
	) {
		element.classList.add('ruler');
		element.setAttribute('role', 'group');
		element.setAttribute('aria-label', options.label);
		this.marks = h(element.ownerDocument, 'div');
		list.element.hidden = true;
		element.append(this.marks, list.element);
		element.onkeydown = event => {
			if (event.key === 'Escape' && this.openIndex !== undefined) {
				stopEvent(event);
				this.close(true);
			}
		};
	}

	dismiss(): void {
		this.close(true);
	}

	close(restoreFocus = false): void {
		if (this.openIndex === undefined) return;
		const trigger = this.marks.children[this.openIndex] as HTMLButtonElement;
		this.openIndex = undefined;
		trigger.setAttribute('aria-expanded', 'false');
		this.list.element.hidden = true;
		if (restoreFocus) trigger.focus();
	}

	private toggle(index: number): void {
		const wasOpen = this.openIndex === index;
		this.close();
		if (wasOpen) return;
		this.openIndex = index;
		this.list.render(this.buckets[index]);
		this.list.element.hidden = false;
		this.marks.children[index].setAttribute('aria-expanded', 'true');
		this.list.focus();
	}

	render(items: readonly T[], height: number): void {
		this.element.hidden = items.length < 2 || height < markGap;
		if (this.element.hidden) this.close();
		const buckets = groupIndexRailItems(items, Math.min(24, Math.floor(height / markGap)));
		const { getId, getPosition, getMarkLabel } = this.options;
		const centers = spaceMarkCenters(buckets.map(bucket => getPosition(bucket[0])), height);
		if (this.openIndex !== undefined) {
			const previous = this.buckets[this.openIndex];
			const next = buckets[this.openIndex];
			if (!next || next.length !== previous.length || next.some((item, i) => getId(item) !== getId(previous[i]))) this.close();
			else this.list.render(next);
		}
		if (this.openIndex === undefined) this.list.retain(items);
		this.buckets = buckets;
		while (this.marks.childElementCount > buckets.length) this.marks.lastElementChild!.remove();
		for (const [index, bucket] of buckets.entries()) {
			let mark = this.marks.children[index] as HTMLButtonElement | undefined;
			if (!mark) {
				mark = h(this.element.ownerDocument, 'button', { className: 'ash-index-rail-mark', properties: { type: 'button' }, attributes: { 'aria-expanded': 'false' } }, '•');
				mark.onclick = () => this.toggle(index);
				this.marks.append(mark);
			}
			const label = getMarkLabel(bucket[0], bucket.length);
			mark.style.top = `${centers[index]}px`;
			mark.setAttribute('aria-label', label);
			mark.title = label;
		}
		this.updateMarks();
	}

	updateMarks(): void {
		const id = this.list.activeId;
		for (const [index, mark] of Array.from(this.marks.children).entries()) {
			if (this.buckets[index].some(item => this.options.getId(item) === id)) mark.setAttribute('aria-current', this.options.ariaCurrent ?? 'true');
			else mark.removeAttribute('aria-current');
		}
	}
}
