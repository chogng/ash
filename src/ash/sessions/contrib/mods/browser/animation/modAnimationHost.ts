import type { ModAnimationBounds, ModAnimationLayout, ModAnimationPointer, ModAnimationRenderer } from '@ash/sdk';
import type { AnimationConnection, AnimationMount } from '../../../../../../../sdk/builtin-mod/animationCanvas.js';
import { addDisposableListener, h, isElement } from '../../../../../base/browser/dom.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import './media/modAnimationHost.css';

interface ModAnimationHostOptions<Layout extends ModAnimationLayout> {
	readonly className?: string;
	readonly slotClassName?: string;
	readonly mount: AnimationMount<Layout>;
	readonly attach: AnimationConnection['attach'];
	getLayout(layout: ModAnimationLayout, bounds: DOMRectReadOnly): Layout;
}

/** The host owns the mount point and routes bounded input to the active Mod. */
export class ModAnimationHost<Layout extends ModAnimationLayout> extends Disposable {
	private readonly root: HTMLElement;
	private readonly renderer: ModAnimationRenderer<Layout>;
	private handles: readonly ModAnimationBounds[] = [];
	private captured?: number;
	private dark = false;
	private reduced = false;
	private outside = true;
	private visible = false;

	constructor(private readonly slot: HTMLElement, private readonly options: ModAnimationHostOptions<Layout>) {
		super();
		const doc = slot.ownerDocument;
		const win = doc.defaultView!;
		this.root = h(doc, 'div', { className: 'ash-mod-animation', attributes: { 'aria-hidden': 'true' } });
		if (options.className) this.root.classList.add(options.className);
		slot.append(this.root);
		try {
			this.renderer = options.mount(this.root, {
				attach: options.attach,
				setHandles: handles => {
					this.handles = Array.isArray(handles) && handles.length <= 48 && handles.every(box => box
						&& [box.x, box.y, box.width, box.height].every(Number.isFinite)
						&& box.width > 0 && box.height > 0 && box.height <= 80) ? handles : [];
				},
			});
		} catch (error) {
			this.root.remove();
			this.dispose();
			throw error;
		}
		if (options.slotClassName) slot.classList.add(options.slotClassName);
		const resize = () => this.update(this.dark, this.reduced);
		this._register(observeResize(this.root, resize));
		this._register(addDisposableListener(doc, 'visibilitychange', resize));
		this._register(addDisposableListener(win, 'resize', resize));
		this._register(addDisposableListener(slot, 'scroll', resize, true));
		this._register(addDisposableListener(win, 'blur', () => this.leave()));
		for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'] as const) {
			this._register(addDisposableListener(slot, type, event => this.pointer(event)));
		}
		this._register(toDisposable(() => {
			this.release();
			try { this.renderer.dispose(); }
			finally {
				this.root.remove();
				if (options.slotClassName) slot.classList.remove(options.slotClassName);
			}
		}));
	}

	inputActivity(): void {
		if (!this.isDisposed && this.visible && !this.reduced) this.renderer.inputActivity?.();
	}

	update(dark: boolean, reduced: boolean): void {
		if (this.isDisposed) return;
		this.dark = dark;
		this.reduced = reduced;
		const doc = this.slot.ownerDocument;
		const bounds = this.root.getBoundingClientRect();
		const { width, height } = bounds;
		this.visible = !!width && !!height && !doc.hidden;
		if (reduced || !this.visible) this.leave();
		this.renderer.layout(this.options.getLayout({
			width, height, pixelRatio: doc.defaultView!.devicePixelRatio, dark, reducedMotion: reduced, visible: this.visible,
		}, bounds));
	}

	private leave(): void {
		this.release();
		if (!this.outside) this.renderer.pointer({ kind: 'leave', x: 0, y: 0 });
		this.outside = true;
	}

	private release(): void {
		const id = this.captured;
		this.captured = undefined;
		if (id !== undefined && this.slot.hasPointerCapture(id)) this.slot.releasePointerCapture(id);
		this.slot.classList.remove('ash-mod-grab', 'ash-mod-grabbing');
	}

	private pointer(event: PointerEvent): void {
		if (!this.visible || this.reduced || !event.isPrimary || this.captured !== undefined && this.captured !== event.pointerId) return;
		const bounds = this.root.getBoundingClientRect();
		const x = Math.round(event.clientX - bounds.left), y = Math.round(event.clientY - bounds.top);
		const drag = this.captured !== undefined;
		const target = drag ? this.slot.ownerDocument.elementFromPoint(event.clientX, event.clientY) : event.target;
		if (event.type === 'pointerleave' || event.type === 'pointercancel' || event.type === 'lostpointercapture'
			|| !isElement(target) || !this.slot.contains(target)
			|| target.closest('form, button, a, input, textarea, [role="button"], [contenteditable], [tabindex="0"]')) {
			this.leave();
			return;
		}
		let kind: ModAnimationPointer['kind'] = 'move';
		if (event.type === 'pointerup') {
			if (!drag) return;
			this.release();
			kind = 'up';
		} else if (!drag) {
			const hit = this.handles.some(box => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height);
			this.slot.classList.toggle('ash-mod-grab', hit);
			if (event.type === 'pointerdown') {
				if (!hit || event.button !== 0) return;
				event.preventDefault();
				this.captured = event.pointerId;
				this.slot.setPointerCapture(event.pointerId);
				this.slot.classList.add('ash-mod-grabbing');
				kind = 'down';
			}
		}
		this.outside = false;
		this.renderer.pointer({ kind, x, y });
	}
}
