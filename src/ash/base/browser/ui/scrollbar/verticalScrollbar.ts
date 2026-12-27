import {
	AbstractScrollbar,
	type AbstractScrollbarOptions,
} from './abstractScrollbar.js';

const tracks = new WeakMap<HTMLElement, VerticalScrollbar>();

export function getVerticalScrollbar(element: HTMLElement): VerticalScrollbar | undefined {
	return tracks.get(element);
}

/** Vertical track and thumb behavior owned by a scrollable element. */
export class VerticalScrollbar extends AbstractScrollbar {
	constructor(container: HTMLElement, options: AbstractScrollbarOptions) {
		super(container, 'vertical', options);
		tracks.set(this.track, this);
	}

	public setEdgeHover(hovered: boolean): void {
		this.options.host.onEdgeHover(hovered);
	}

	protected override disposeCore(): void {
		tracks.delete(this.track);
		super.disposeCore();
	}

	protected override pointerCoordinate(
		event: Pick<PointerEvent, 'clientY'>,
	): number {
		return event.clientY;
	}

	protected override trackPointerCoordinate(
		event: Pick<PointerEvent, 'clientY'>,
		bounds: DOMRect,
	): number {
		return event.clientY - bounds.top;
	}

	protected override keyboardDelta(
		key: string,
		step: number,
	): number | undefined {
		if (key === 'ArrowUp') return -step;
		if (key === 'ArrowDown') return step;
		return undefined;
	}
}
