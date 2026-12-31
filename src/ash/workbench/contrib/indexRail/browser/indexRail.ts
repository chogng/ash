import { addDisposableListener, h, isHTMLElement, stopEvent } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { GridListLayout } from '../../../../base/browser/ui/list/gridList.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IndexRailOverlay } from './indexRailOverlay.js';
import { IndexRailList, type IndexRailListOptions } from './indexRailList.js';
import { IndexRailRuler, type IndexRailRulerOptions } from './indexRailRuler.js';
import { groupIndexRailItems } from './indexRailLayout.js';
import './media/indexRail.css';

export type { IndexRailItem, IndexRailItemRenderer } from './indexRailList.js';

type StripOptions<T> = IndexRailListOptions<T> & {
	readonly placement?: 'beside' | 'overlay';
	readonly steps?: { readonly previous: string; readonly next: string; };
};

/** A persistent row of items whose widths are supplied by their renderers. */
type HorizontalOptions<T> = IndexRailListOptions<T> & {
	readonly placement: 'horizontal';
	/** Horizontal gestures belong to the renderer. ListView reorder handles only apply to inline lists and grids. */
	readonly reorder?: never;
};

export type IndexRailOptions<T> = StripOptions<T> | HorizontalOptions<T> | (IndexRailListOptions<T> & IndexRailRulerOptions<T>);

/** Shared selection and navigation for a horizontal list, compact strip or proportional ruler. */
export class IndexRail<T> extends Disposable {
	readonly element: HTMLElement;
	private readonly list: IndexRailList<T>;
	private readonly track?: IndexRailStrip<T> | IndexRailRuler<T>;
	private autoSizedItems?: readonly T[];
	private hostHeight = 0;

	constructor(host: HTMLElement, options: IndexRailOptions<T>) {
		super();
		this.list = this._register(new IndexRailList(host.ownerDocument, options, () => this.track?.dismiss()));
		if (options.placement === 'horizontal') {
			this.element = this.list.element;
			this.element.classList.replace('ash-index-rail-panel', 'ash-index-rail-horizontal');
			this.element.setAttribute('aria-label', options.label);
			host.append(this.element);
			return;
		}
		this.element = h(host.ownerDocument, 'div', { className: 'ash-index-rail' });
		this.track = options.placement === 'ruler'
			? new IndexRailRuler(this.element, this.list, options)
			: this._register(new IndexRailStrip(this.element, this.list, options));
		host.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		this._register(observeElementSize(host, size => {
			if (this.hostHeight === size.height) return;
			this.hostHeight = size.height;
			if (this.autoSizedItems) this.track?.render(this.autoSizedItems, size.height);
		}));
	}

	/** Omit height to follow the host. A separate viewport can supply its own height. */
	setItems(items: readonly T[], height?: number): void {
		if (!this.track) {
			this.list.render(items);
			return;
		}
		this.autoSizedItems = height === undefined ? items : undefined;
		this.track.render(items, height ?? this.hostHeight);
	}

	setActive(id: string | undefined, reveal = true): void {
		if (this.list.activeId === id) return;
		this.list.setActive(id);
		this.track?.updateMarks();
		if (!reveal) return;
		if (!this.track) {
			if (this.element.scrollWidth > this.element.clientWidth) this.list.revealCurrent();
		} else if (this.track instanceof IndexRailStrip) this.track.revealCurrent();
	}

	setInlineHost(host: HTMLElement | undefined, layout?: GridListLayout<T>): void {
		if (this.track instanceof IndexRailStrip) this.track.setInlineHost(host, layout);
	}

	close(): void {
		this.track?.close();
	}
}

const hoverDelay = 60;
const stepHoverDelay = 200;
const stepHoverTolerance = 3;
const leaveDelay = 100;

class IndexRailStrip<T> extends Disposable {
	private readonly details: HTMLDetailsElement;
	private readonly handle: HTMLElement;
	private readonly panel: HTMLElement;
	private readonly marks: HTMLElement;
	private readonly previous?: Button;
	private readonly next?: Button;
	private items: readonly T[] = [];
	private buckets: readonly (readonly T[])[] = [];
	private pinned = false;
	private readonly overlay?: IndexRailOverlay;
	private pointerY?: number;
	private stepEntry?: number;
	private closingOnLeave = false;
	private suppressHover = false;
	private readonly showOnHover = this._register(new RunOnceScheduler(() => this.open(this.pointerY), hoverDelay));
	private readonly hideOnLeave = this._register(new RunOnceScheduler(() => this.close('leave'), leaveDelay));
	private preview: Element | undefined;

	constructor(private readonly element: HTMLElement, private readonly list: IndexRailList<T>, private readonly options: StripOptions<T>) {
		super();
		const owner = element.ownerDocument;
		const { steps } = options;
		const overlay = options.placement === 'overlay';
		const panel = this.panel = list.element;
		this.element.classList.toggle('overlay', overlay);
		this.marks = h(owner, 'span', { className: 'ash-index-rail-marks', attributes: { 'aria-hidden': 'true' } });
		this.handle = h(owner, 'summary', { attributes: { 'aria-label': options.label } }, this.marks);
		this.details = h(owner, 'details', {}, this.handle, panel);
		if (overlay) {
			this.overlay = this._register(new IndexRailOverlay(this.details, list, this.marks, () => this.close()));
		}
		if (steps) this.previous = this.addStep(-1, steps.previous);
		this.element.append(this.details);
		if (steps) this.next = this.addStep(1, steps.next);
		this.handle.onclick = event => {
			event.preventDefault();
			// When the list replaces the marks, a click opens it without selecting the row underneath.
			if (event.pointerType === 'mouse') {
				if (overlay) { this.open(event.clientY); return; }
				const index = isHTMLElement(event.target) && event.target.parentElement === this.marks
					? Number(event.target.dataset.indexRailMark) : -1;
				const item = this.buckets[index]?.[0];
				if (item !== undefined) {
					this.close();
					options.onSelect(options.getId(item), 'activate');
					return;
				}
			}
			if (this.pinned) { this.close(); return; }
			this.pinned = true;
			this.open();
			this.list.focus();
		};
		this.details.onpointerenter = event => {
			if (event.pointerType === 'touch') return;
			this.hideOnLeave.cancel();
			if (event.buttons || this.suppressHover) return;
			if (!overlay) { this.open(); return; }
			// Animated content crossing a stationary pointer must not undo Escape or activation.
			if (this.overlay?.closing) {
				if (this.closingOnLeave) this.open(event.clientY);
				return;
			}
			if (this.details.open) return;
			this.pointerY = event.clientY;
			this.stepEntry = this.previous?.element.contains(event.relatedTarget as Node | null) || this.next?.element.contains(event.relatedTarget as Node | null) ? event.clientY : undefined;
			this.showOnHover.schedule(this.stepEntry === undefined ? hoverDelay : stepHoverDelay);
		};
		this.details.onpointermove = event => {
			if (event.pointerType === 'touch' || this.suppressHover) return;
			if (event.buttons) { this.showOnHover.cancel(); return; }
			// Returning from a just-selected row to the handle need not leave <details>.
			if (event.target === this.handle && this.overlay?.closing) {
				this.open(event.clientY);
				return;
			}
			if (!this.showOnHover.isScheduled()) return;
			this.pointerY = event.clientY;
			// Passing between the arrows should not open the list under a moving pointer.
			if (this.stepEntry !== undefined && Math.abs(event.clientY - this.stepEntry) > stepHoverTolerance) {
				this.stepEntry = event.clientY;
				this.showOnHover.schedule(stepHoverDelay);
			}
		};
		this.details.onpointerleave = event => {
			if (event.pointerType === 'touch') return;
			this.suppressHover = false;
			this.showOnHover.cancel();
			this.clearPreview();
			if (this.pinned || !this.details.open || this.overlay?.closing) return;
			if (overlay) this.hideOnLeave.schedule();
			else this.close();
		};
		this.marks.onpointerleave = () => this.clearPreview();
		this._register(addDisposableListener(panel, 'focusin', () => {
			this.hideOnLeave.cancel();
			this.pinned = this.details.open;
		}));
		this._register(addDisposableListener<FocusEvent>(this.details, 'focusout', event => {
			if (event.relatedTarget && !this.details.contains(event.relatedTarget as Node)) this.close();
		}));
		this.details.onkeydown = event => {
			if (event.key === 'Escape' && this.details.open) {
				stopEvent(event);
				this.dismiss();
			}
		};
	}

	private addStep(direction: number, label: string): Button {
		return this._register(new Button(this.element, {
			label, presentation: 'quiet', iconOnly: true, icon: direction < 0 ? Lxicon.chevronUp : Lxicon.chevronDown,
			onClick: () => {
				const index = this.items.findIndex(item => this.options.getId(item) === this.list.activeId);
				const target = this.items[index + direction];
				if (target !== undefined) this.options.onSelect(this.options.getId(target), 'step');
			},
		}));
	}

	/** Use a single list unless the inline host requests a wrapping grid. */
	setInlineHost(host: HTMLElement | undefined, layout?: GridListLayout<T>): void {
		const { panel } = this;
		const target = host ?? this.overlay?.card ?? this.details;
		if (target === panel.parentElement && (!host || this.list.isGrid === !!layout)) return;
		const focused = panel.ownerDocument.activeElement;
		const restoreFocus = this.element.contains(focused) || panel.contains(focused);
		this.close('immediate');
		target.append(panel);
		this.list.setInline(!!host, layout);
		if (host) this.list.render(this.items);
		if (restoreFocus) {
			if (host) this.list.focus();
			else this.handle.focus({ preventScroll: true });
		}
	}

	private open(pointerY?: number): void {
		this.showOnHover.cancel();
		this.hideOnLeave.cancel();
		if (this.element.hidden || !this.details.contains(this.panel)) return;
		if (this.details.open && !this.overlay?.closing) return;
		this.suppressHover = false;
		// Populate on demand, before the overlay measures row spacing and scroll bounds.
		this.details.open = true;
		this.list.render(this.items, !!this.overlay);
		if (this.overlay) this.overlay.show(pointerY);
		else this.list.revealCurrent();
	}

	dismiss(): void {
		if (!this.details.open) return;
		this.handle.focus({ preventScroll: true });
		this.close();
	}

	close(reason: 'dismiss' | 'leave' | 'immediate' = 'dismiss'): void {
		this.showOnHover.cancel();
		this.hideOnLeave.cancel();
		this.pinned = false;
		this.closingOnLeave = reason === 'leave';
		// Escape over the handle keeps it closed until the pointer leaves the trigger.
		if (this.overlay && !this.overlay.closing) this.suppressHover = reason === 'dismiss' && this.handle.matches(':hover');
		if (this.overlay) this.overlay.hide(reason === 'immediate');
		else this.details.open = false;
		this.clearPreview();
	}

	private clearPreview(): void {
		this.preview?.classList.remove('preview');
		this.preview = undefined;
	}

	private previewMark(index: number): void {
		this.clearPreview();
		const panel = this.panel;
		this.preview = panel.children[this.items.indexOf(this.buckets[index][0])];
		if (!this.preview) return;
		this.preview.classList.add('preview');
		// Preview only scrolls the list, never the host.
		const row = this.preview.getBoundingClientRect();
		const bounds = panel.getBoundingClientRect();
		if (row.top < bounds.top) panel.scrollTop += row.top - bounds.top;
		else if (row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom;
	}

	render(items: readonly T[], height: number): void {
		this.items = items;
		const available = height - (this.options.steps ? this.overlay ? 52 : 56 : 0);
		this.element.hidden = !items.length || available < 24;
		if (this.element.hidden) this.close('immediate');
		if (!this.overlay) this.buckets = groupIndexRailItems(items, Math.min(24, Math.floor((available - 12) / 10)));
		const count = this.overlay
			? Math.min(items.length, Math.max(1, Math.floor(Math.min(320, height * 0.7, available - 8) / 8)))
			: this.buckets.length;
		if (this.marks.childElementCount !== count) {
			this.marks.replaceChildren(...Array.from({ length: count }, (_, index) => {
				const mark = this.element.ownerDocument.createElement('span');
				mark.dataset.indexRailMark = String(index);
				if (!this.overlay) mark.onpointerenter = event => {
					if (event.pointerType === 'mouse') this.previewMark(index);
				};
				return mark;
			}));
		}
		this.handle.setAttribute('aria-label', this.options.label);
		if (this.overlay) this.panel.setAttribute('aria-label', this.options.label);
		if (this.listVisible) this.list.render(items, !!this.overlay && this.details.open);
		else this.list.retain(items);
		this.updateMarks();
	}

	private get listVisible(): boolean {
		return !this.details.contains(this.panel) || (this.details.open && !this.overlay?.closing);
	}

	revealCurrent(): void {
		if (this.options.selectOnNavigate && this.listVisible) this.list.revealCurrent();
	}

	updateMarks(): void {
		const { getId } = this.options;
		const id = this.list.activeId;
		const index = this.items.findIndex(item => getId(item) === id);
		if (this.overlay) {
			this.overlay.setRange(this.items.length, index);
		} else {
			const marker = id ?? (this.items.length ? getId(this.items[0]) : undefined);
			for (const [i, mark] of Array.from(this.marks.children).entries()) {
				mark.classList.toggle('active', this.buckets[i].some(item => getId(item) === marker));
			}
		}
		if (this.previous && this.next) {
			this.previous.enabled = index > 0;
			this.next.enabled = index >= 0 && index < this.items.length - 1;
		}
	}
}
