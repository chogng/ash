import { addDisposableListener, getWindow, h, isElement } from '../../../base/browser/dom.js';
import { observeElementSize } from '../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../base/browser/scheduler.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { clamp } from '../../../base/common/numbers.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { avatarId, collections, paintPreset, type AvatarPreset, type AvatarStyle } from './avatarPresets.js';

function wrap(value: number, count: number): number {
	return (value % count + count) % count;
}

function stagger(row: number): number {
	return wrap(row, 2) / 2;
}

// Offset each row by seven shapes and one palette step. Six consecutive rows
// cover every shape/color pair once, including across the negative axes.
export function presetAt(style: AvatarStyle, column: number, row: number): AvatarPreset {
	const collection = collections[style];
	const shape = wrap(column + row * 7, collection.shapes.length);
	return { style, shape, color: wrap(shape + row, collection.colors.length) };
}

function presetLabel({ style, shape, color }: AvatarPreset): string {
	const collection = collections[style];
	return localize('sessions.avatar.name', '{0}, {1}', collection.shapes[shape].label.value, collection.colors[color].label.value);
}

export class AvatarGallery extends Disposable {
	readonly element: HTMLElement;
	private readonly frame: AnimationFrameScheduler;
	private readonly options = new Map<string, HTMLElement>();
	private readonly colorOffsets = new Map<string, number>();
	private x = 0;
	private y = 0;
	private step = 56;
	private selected: AvatarPreset;
	private highlight = true;

	constructor(parent: HTMLElement, initial: AvatarPreset, private readonly onSelect: (preset: AvatarPreset) => void) {
		super();
		const gallery = this.element = h(parent.ownerDocument, 'div', {
			className: 'ash-avatar-gallery', properties: { tabIndex: 0 },
			attributes: { role: 'listbox', 'aria-label': localize('sessions.avatar.gallery', 'Avatars, use arrow keys to select') },
		});
		parent.append(gallery);
		this.selected = initial;
		this.frame = this._register(new AnimationFrameScheduler(getWindow(gallery), () => {
			gallery.classList.remove('centering');
			this.layout();
		}));
		this._register(observeElementSize(gallery, size => {
			if (!size.width) return;
			this.step = size.width / 8.6;
			this.layout();
		}));
		this._register(addDisposableListener(gallery, 'wheel', event => {
			if (event.ctrlKey || event.metaKey) return;
			event.preventDefault();
			event.stopPropagation();
			const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? gallery.clientHeight : 1;
			this.pan(event.deltaX * unit, event.deltaY * unit);
		}, { passive: false }));

		let drag: { id: number; x: number; y: number; moved: boolean; } | undefined;
		this._register(addDisposableListener(gallery, 'pointerdown', event => {
			if (!event.isPrimary || event.button !== 0) return;
			drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
		}));
		this._register(addDisposableListener(gallery, 'pointermove', event => {
			if (!drag || drag.id !== event.pointerId || !event.buttons) return;
			const dx = drag.x - event.clientX;
			const dy = drag.y - event.clientY;
			if (!drag.moved) {
				if (Math.hypot(dx, dy) < 4) return;
				gallery.setPointerCapture(event.pointerId);
				drag.moved = true;
			}
			this.pan(dx, dy);
			drag.x = event.clientX;
			drag.y = event.clientY;
		}));
		this._register(addDisposableListener(gallery, 'pointercancel', () => drag = undefined));
		this._register(addDisposableListener(gallery, 'click', event => {
			if (drag?.moved && event.detail) return;
			const target = isElement(event.target) && event.target.closest<HTMLElement>('[role=option]');
			if (target) this.choose(Number(target.dataset.column), Number(target.dataset.row));
		}));
		this._register(addDisposableListener(gallery, 'keydown', event => {
			if (event.ctrlKey || event.metaKey || event.altKey) return;
			const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
			const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
			if (!dx && !dy && event.key !== ' ' && event.key !== 'Enter') return;
			event.preventDefault();
			event.stopPropagation();
			const row = Math.round(this.y);
			this.choose(Math.round(this.x - stagger(row)) + dx, row + dy);
		}));
	}

	// Rotate just this shape's palette so changing its background doesn't move the neighbors.
	recolor(color: number): void {
		const { style, shape } = this.selected;
		const key = collections[style].shapes[shape].id;
		this.colorOffsets.set(key, (this.colorOffsets.get(key) ?? 0) + color - this.selected.color);
		this.onSelect({ style, shape, color });
	}

	private at(column: number, row: number): AvatarPreset {
		const preset = presetAt(this.selected.style, column, row);
		const collection = collections[preset.style];
		const offset = this.colorOffsets.get(collection.shapes[preset.shape].id) ?? 0;
		return { ...preset, color: wrap(preset.color + offset, collection.colors.length) };
	}

	center(preset: AvatarPreset, highlight = true): void {
		this.highlight = highlight;
		this.selected = preset;
		const collection = collections[preset.style];
		const offset = this.colorOffsets.get(collection.shapes[preset.shape].id) ?? 0;
		this.y = wrap(preset.color - offset - preset.shape, collection.colors.length);
		this.x = preset.shape - this.y * 7 + stagger(this.y);
		this.element.classList.toggle('centering', this.options.has(avatarId(preset)));
		this.layout();
	}

	private choose(column: number, row: number): void {
		this.onSelect(this.at(column, row));
	}

	private pan(dx: number, dy: number): void {
		this.x += dx / this.step;
		this.y += dy / (this.step * 0.88);
		this.frame.schedule();
	}

	private layout(): void {
		const visible = new Set<string>();
		const selected = this.highlight ? avatarId(this.selected) : undefined;
		for (let row = Math.round(this.y) - 3; row <= Math.round(this.y) + 3; row++) {
			const y = row - this.y;
			for (let column = Math.floor(this.x) - 5; column <= Math.floor(this.x) + 5; column++) {
				const x = column + stagger(row) - this.x;
				const distance = Math.hypot(x / 4.45, y / 2.7);
				if (distance >= 1.08) continue;
				const preset = this.at(column, row);
				const id = avatarId(preset);
				visible.add(id);
				let item = this.options.get(id);
				if (!item) {
					item = h(this.element.ownerDocument, 'div', {
						properties: { id: generateUuid() }, attributes: { role: 'option', 'aria-label': presetLabel(preset) },
					});
					paintPreset(item, preset);
					this.options.set(id, item);
					this.element.append(item);
				}
				if (item.dataset.column !== String(column)) item.dataset.column = String(column);
				if (item.dataset.row !== String(row)) item.dataset.row = String(row);
				if (item.ariaSelected !== String(selected === id)) item.ariaSelected = String(selected === id);
				// Compress spacing along with the silhouettes so the rim stays softly packed.
				const spacing = this.step * (1.12 - distance * distance * 0.18);
				const scale = 0.93 - distance * distance * 0.34;
				const edge = clamp((distance - 0.68) / 0.4, 0, 1);
				item.style.transform = `translate(-50%, -50%) translate(${x * spacing}px, ${y * spacing * 0.88}px) scale(${scale})`;
				item.style.opacity = String(1 - edge * edge);
				item.style.filter = edge > 0 ? `blur(${edge * 2.6}px)` : '';
			}
		}
		for (const [id, item] of this.options) {
			if (!visible.has(id)) {
				item.remove();
				this.options.delete(id);
			}
		}
		const active = selected && this.options.get(selected);
		if (!active) this.element.removeAttribute('aria-activedescendant');
		else if (this.element.getAttribute('aria-activedescendant') !== active.id) this.element.setAttribute('aria-activedescendant', active.id);
	}
}
