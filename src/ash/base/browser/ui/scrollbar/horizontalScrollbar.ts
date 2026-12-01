import {
	AbstractScrollbar,
	type AbstractScrollbarOptions,
} from './abstractScrollbar.js';

/** Horizontal track and thumb behavior owned by a scrollable element. */
export class HorizontalScrollbar extends AbstractScrollbar {
	constructor(container: HTMLElement, options: AbstractScrollbarOptions) {
		super(container, 'horizontal', options);
	}

	protected override pointerCoordinate(
		event: Pick<PointerEvent, 'clientX'>,
	): number {
		return event.clientX;
	}

	protected override trackPointerCoordinate(
		event: Pick<PointerEvent, 'clientX'>,
		bounds: DOMRect,
	): number {
		return event.clientX - bounds.left;
	}

	protected override keyboardDelta(
		key: string,
		step: number,
	): number | undefined {
		if (key === 'ArrowLeft') return -step;
		if (key === 'ArrowRight') return step;
		return undefined;
	}
}
