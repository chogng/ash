import { Disposable, DisposableMap, type IDisposable } from '../../../../base/common/lifecycle.js';

/** Keeps mounted templates in document order and a bounded set of detached headers. */
export class VirtualizedItemManager<TItem extends IDisposable & { readonly domNode: HTMLElement; }> extends Disposable {
	private start = 0;
	private end = 0;
	private readonly detached = this._register(new DisposableMap<number, TItem>());
	private readonly visible = new Map<number, TItem>();

	constructor(
		private readonly container: HTMLElement,
		private readonly createItem: (index: number, cached?: TItem) => TItem,
		private readonly releaseItem: (index: number, item: TItem) => void,
		private readonly canReuse?: (item: TItem) => boolean,
	) {
		super();
	}

	public get(index: number): TItem | undefined {
		return this.visible.get(index);
	}

	public values(): IterableIterator<TItem> {
		return this.visible.values();
	}

	public entries(): IterableIterator<[number, TItem]> {
		return this.visible.entries();
	}

	/** Keep already rendered headers on short reversals without starting offscreen work. */
	public retainHeaders(start: number, end: number): { start: number; end: number; } {
		const limit = end - start + 24;
		while (start > this.start && start <= this.end && end - start < limit && this.canReuse?.(this.visible.get(start - 1)!)) start--;
		while (end < this.end && end >= this.start && end - start < limit && this.canReuse?.(this.visible.get(end)!)) end++;
		return { start, end };
	}

	public setVisibleRange(start: number, end: number): void {
		if (start === this.start && end === this.end) return;
		for (const [index, item] of this.visible) {
			if (index >= start && index < end) continue;
			this.releaseItem(index, item);
			if (start < end && this.canReuse?.(item)) {
				item.domNode.remove();
				this.detached.set(index, item);
			} else item.dispose();
			this.visible.delete(index);
		}
		for (let index = start; index < end; index++) {
			if (this.visible.has(index)) continue;
			const cached = this.detached.deleteAndLeak(index);
			if (cached && !this.canReuse?.(cached)) {
				cached.dispose();
				this.visible.set(index, this.createItem(index));
			} else {
				this.visible.set(index, this.createItem(index, cached));
			}
		}
		// Cover a typical Changes viewport when toggling all files or reversing scroll.
		while (this.detached.size > 24) this.detached.deleteAndDispose(this.detached.keys().next().value!);
		if (start === end) this.detached.clearAndDisposeAll();
		// Keep keyboard navigation in file order when scrolling back toward earlier items.
		let next: HTMLElement | null = null;
		for (let index = end - 1; index >= start; index--) {
			const node = this.visible.get(index)!.domNode;
			if (node.parentNode !== this.container || node.nextSibling !== next) this.container.insertBefore(node, next);
			next = node;
		}
		this.start = start;
		this.end = end;
	}

	public override dispose(): void {
		this.setVisibleRange(0, 0);
		super.dispose();
	}
}
