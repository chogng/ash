import { h } from '../../../../../base/browser/dom.js';
import { RangeMap } from '../../../../../base/browser/ui/list/rangeMap.js';
import { equals } from '../../../../../base/common/arrays.js';
import type { IChatListItem } from '../../common/model/chatViewModel.js';

export interface ChatRowWindow {
	readonly start: number;
	readonly end: number;
}

/** Variable-height rows in native document flow. The owner supplies scroll
 * coordinates and owns row lifetimes. Only the gaps belong to this window. */
export class ChatVirtualRows<T> {
	private readonly geometry = new RangeMap();
	private readonly indices = new Map<string, number>();
	private readonly heights = new Map<string, number>();
	private measuredWidth: number | undefined;
	private items: readonly T[] = [];
	private estimates: readonly number[] = [];
	private readonly gaps = new Map<number, { readonly end: number; readonly element: HTMLDivElement; }>();
	private window?: ChatRowWindow;
	private pins: readonly number[] = [];
	private buffered = false;

	constructor(private readonly getId: (item: T) => string, private readonly estimate: (item: T) => number) { }

	static forTranscript(): ChatVirtualRows<IChatListItem> {
		return new ChatVirtualRows(item => item.id, estimateHeight);
	}

	get size(): number { return this.geometry.size; }

	get count(): number { return this.items.length; }

	get measurements(): readonly [string, number][] { return [...this.heights]; }

	itemAt(index: number): T | undefined { return this.items[index]; }

	has(id: string): boolean { return this.indices.has(id); }

	indexOf(id: string): number | undefined { return this.indices.get(id); }

	indexAt(top: number): number { return this.geometry.indexAt(Math.max(0, top)); }

	positionAt(index: number): number { return index === this.count ? this.size : this.geometry.positionAt(index); }

	setItems(items: readonly T[], measurements?: readonly [string, number][]): void {
		if (this.items === items && !measurements) return;
		this.items = items;
		this.estimates = items.map(this.estimate);
		this.indices.clear();
		for (const [index, item] of items.entries()) this.indices.set(this.getId(item), index);
		for (const id of this.heights.keys()) if (!this.indices.has(id)) this.heights.delete(id);
		if (measurements) {
			for (const [id, height] of measurements) if (this.indices.has(id)) this.heights.set(id, height);
		}
		this.buffered = false;
		this.geometry.splice(0, this.geometry.count, items.map((_, index) => ({ size: this.heightAt(index) })));
	}

	private heightAt(index: number): number {
		return this.heights.get(this.getId(this.items[index])) ?? this.estimates[index];
	}

	measure(width: number | undefined, rows: readonly { readonly id: string; readonly height: number; }[]): boolean {
		// Offscreen rows have no ResizeObserver. Their old wrapping no longer applies.
		let changed = this.measuredWidth !== width;
		if (changed) {
			this.measuredWidth = width;
			this.heights.clear();
		}
		for (const { id, height } of rows) {
			if (!this.indices.has(id) || this.heights.get(id) === height) continue;
			this.heights.set(id, height);
			changed = true;
		}
		if (changed) {
			this.buffered = false;
			this.geometry.remeasure(index => this.heightAt(index));
			for (const [start, { end, element }] of this.gaps) this.sizeGap(element, start, end);
		}
		return changed;
	}

	windowAt(top: number, height: number, overscan: number, neighbors = 0): ChatRowWindow {
		const end = top + height;
		const window = this.window;
		// A tall row can fill the pixel buffer on its own. Keep the requested
		// keyboard neighbors outside that buffer even when reusing a window.
		if (this.buffered && window && (window.start === 0 || this.positionAt(window.start + neighbors) <= top - overscan / 3)
			&& (window.end === this.count || this.positionAt(window.end - neighbors) >= end + overscan / 3)) return window;
		return {
			start: Math.max(0, Math.min(this.count - 1, this.indexAt(top - overscan) - neighbors)),
			end: Math.min(this.count, this.indexAt(end + overscan) + 1 + neighbors),
		};
	}

	/** Pins keep focus and selections attached without mounting all intervening rows.
	 * An unchanged scroll needs neither row reconciliation nor DOM writes. */
	render(document: Document, window: ChatRowWindow, pinned: ReadonlySet<number>, viewportOnly: boolean): readonly (T | HTMLDivElement)[] | undefined {
		const pins = [...pinned].filter(index => index < window.start || index >= window.end).sort((a, b) => a - b);
		this.buffered = true;
		if (viewportOnly && this.window?.start === window.start && this.window.end === window.end && equals(pins, this.pins)) return undefined;
		this.window = window;
		this.pins = pins;
		const entries: (T | HTMLDivElement)[] = [];
		const gaps = new Set<number>();
		let next = 0;
		const gapTo = (end: number) => {
			if (next === end) return;
			const element = this.gaps.get(next)?.element ?? h(document, 'div', { className: 'ash-chat-transcript-gap', attributes: { 'aria-hidden': 'true' } });
			this.sizeGap(element, next, end);
			this.gaps.set(next, { end, element });
			gaps.add(next);
			entries.push(element);
		};
		const add = (index: number) => {
			gapTo(index);
			entries.push(this.items[index]);
			next = index + 1;
		};
		for (const index of pins) if (index < window.start) add(index);
		for (let index = window.start; index < window.end; index++) add(index);
		for (const index of pins) if (index >= window.end) add(index);
		gapTo(this.count);
		for (const [start, gap] of this.gaps) {
			if (gaps.has(start)) continue;
			gap.element.remove();
			this.gaps.delete(start);
		}
		return entries;
	}

	private sizeGap(element: HTMLElement, start: number, end: number): void {
		element.style.height = `${this.positionAt(end) - this.positionAt(start)}px`;
	}

	clearWindow(): void {
		for (const gap of this.gaps.values()) gap.element.remove();
		this.gaps.clear();
		this.window = undefined;
		this.pins = [];
	}
}

function estimateHeight(item: IChatListItem): number {
	if (item.toolInvocation) return 52;
	// Each row contributes its trailing margin, even when represented by a gap.
	// Count line breaks as well as wraps to approximate Markdown and fenced code.
	let lines = 1;
	let lineStart = 0;
	for (let end = item.text.indexOf('\n'); end >= 0; end = item.text.indexOf('\n', lineStart)) {
		lines += Math.max(1, Math.ceil((end - lineStart) / 82));
		lineStart = end + 1;
	}
	lines += Math.floor((item.text.length - lineStart) / 82);
	return (item.type === 'userMessage' ? 50 : 66) + 21 * lines;
}
