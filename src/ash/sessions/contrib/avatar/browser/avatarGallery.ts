import '../../../../base/browser/ui/edgeFade.css';
import { addDisposableListener, getWindow, h, isElement } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { isReducedMotion } from '../../../../base/browser/ui/animations/animations.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { clamp } from '../../../../base/common/numbers.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { avatarId, collections, paintPreset, type AvatarPreset, type AvatarStyle } from './avatarPresets.js';

const ROW_RATIO = 0.88;
const ELLIPSE_RX = 4.55;
const ELLIPSE_RY = 2.7;
const ELLIPSE_CUTOFF = 1.08;
const EDGE_START = 0.48;
const MAX_BLUR_PX = 5.4;

const WHEEL_TAU = 0.06;
const CENTER_OMEGA = 13.5;
const COAST_OMEGA = 4.8;
const VELOCITY_WINDOW_MS = 90;
const RELEASE_PAUSE_MS = 70;
const MIN_FLICK_SPEED = 1.0;
const SNAP_FLICK_SPEED = 3.5;
const MAX_FLICK_SPEED = 24;
const MAX_OFFSCREEN_ELLIPSE = 0.94;
const POSITION_EPSILON = 0.002;
const VELOCITY_EPSILON = 0.02;

interface PositionSample {
	readonly time: number;
	readonly x: number;
	readonly y: number;
}

type GalleryMotion = 'idle' | 'wheel' | 'coast' | 'spring';

function wrap(value: number, count: number): number {
	return (value % count + count) % count;
}

function stagger(row: number): number {
	return wrap(row, 2) / 2;
}

/** Advances a critically damped spring analytically so motion stays smooth at any frame rate. */
function stepSpring(current: number, target: number, velocity: number, omega: number, dt: number): [number, number] {
	const offset = current - target;
	const decay = Math.exp(-omega * dt);
	const slope = velocity + omega * offset;
	return [
		target + (offset + slope * dt) * decay,
		(velocity - omega * slope * dt) * decay,
	];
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
	private readonly stage: HTMLElement;
	private readonly frame: AnimationFrameScheduler;
	private readonly options = new Map<string, HTMLElement>();
	private readonly colorOffsets = new Map<string, number>();
	private x = 0;
	private y = 0;
	private vx = 0;
	private vy = 0;
	private targetX = 0;
	private targetY = 0;
	private motion: GalleryMotion = 'idle';
	private omega = CENTER_OMEGA;
	private lastFrameTime: number | undefined;
	private step = 56;
	private selected: AvatarPreset;
	private highlight = true;

	constructor(parent: HTMLElement, initial: AvatarPreset, private readonly onSelect: (preset: AvatarPreset) => void) {
		super();
		const gallery = this.element = h(parent.ownerDocument, 'div', {
			className: 'ash-avatar-gallery', properties: { tabIndex: 0 },
			attributes: { role: 'listbox', 'aria-label': localize('sessions.avatar.gallery', 'Avatars, use arrow keys to select') },
		});
		const stage = this.stage = h(parent.ownerDocument, 'div', {
			className: 'ash-avatar-stage',
			attributes: { role: 'presentation' },
		});
		gallery.append(stage);
		parent.append(gallery);
		this.selected = initial;
		const targetWindow = getWindow(gallery);
		this.frame = this._register(new AnimationFrameScheduler(targetWindow, () => this.tick()));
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
			this.wheelPan(event.deltaX * unit, event.deltaY * unit);
		}, { passive: false }));

		let drag: { id: number; x: number; y: number; moved: boolean; samples: PositionSample[]; } | undefined;
		let suppressClick = false;
		const finishDrag = (applyCoast: boolean): void => {
			const active = drag;
			drag = undefined;
			gallery.classList.remove('dragging');
			if (!active) return;
			if (gallery.hasPointerCapture?.(active.id)) gallery.releasePointerCapture(active.id);
			if (!active.moved) return;
			suppressClick = true;
			if (!applyCoast || isReducedMotion(gallery)) return;
			const now = targetWindow.performance.now();
			const last = active.samples.at(-1);
			if (!last || now - last.time > RELEASE_PAUSE_MS) return;
			const cutoff = now - VELOCITY_WINDOW_MS;
			let anchor = active.samples[0];
			for (let index = active.samples.length - 1; index >= 0; index--) {
				const sample = active.samples[index];
				if (sample.time <= cutoff) {
					anchor = sample;
					break;
				}
				anchor = sample;
			}
			const span = Math.max((now - anchor.time) / 1000, 0.016);
			let vx = (this.x - anchor.x) / span;
			let vy = (this.y - anchor.y) / span;
			const speed = Math.hypot(vx, vy);
			if (speed < MIN_FLICK_SPEED) return;
			if (speed > MAX_FLICK_SPEED) {
				const scale = MAX_FLICK_SPEED / speed;
				vx *= scale;
				vy *= scale;
			}
			this.startCoast(vx, vy);
		};

		this._register(addDisposableListener(gallery, 'pointerdown', event => {
			if (!event.isPrimary || event.button !== 0) return;
			suppressClick = false;
			this.stopMotion();
			drag = {
				id: event.pointerId, x: event.clientX, y: event.clientY, moved: false,
				samples: [{ time: targetWindow.performance.now(), x: this.x, y: this.y }],
			};
		}));
		this._register(addDisposableListener(gallery, 'pointermove', event => {
			if (!drag || drag.id !== event.pointerId || !event.buttons) return;
			const dx = drag.x - event.clientX;
			const dy = drag.y - event.clientY;
			if (!drag.moved) {
				if (Math.hypot(dx, dy) < 4) return;
				gallery.setPointerCapture(event.pointerId);
				gallery.classList.add('dragging');
				drag.moved = true;
			}
			this.x += dx / this.step;
			this.y += dy / (this.step * ROW_RATIO);
			const now = targetWindow.performance.now();
			drag.samples.push({ time: now, x: this.x, y: this.y });
			const cutoff = now - VELOCITY_WINDOW_MS;
			while (drag.samples.length > 2 && drag.samples[1].time < cutoff) drag.samples.shift();
			drag.x = event.clientX;
			drag.y = event.clientY;
			this.frame.schedule();
		}));
		this._register(addDisposableListener(gallery, 'pointerup', event => {
			if (drag?.id === event.pointerId) finishDrag(true);
		}));
		this._register(addDisposableListener(gallery, 'pointercancel', event => {
			if (drag?.id === event.pointerId) finishDrag(false);
		}));
		this._register(addDisposableListener(gallery, 'lostpointercapture', event => {
			if (drag?.id === event.pointerId) finishDrag(false);
		}));
		this._register(addDisposableListener(targetWindow, 'blur', () => {
			finishDrag(false);
			this.stopMotion();
		}));
		this._register(addDisposableListener(gallery, 'click', event => {
			if (suppressClick && event.detail) {
				suppressClick = false;
				return;
			}
			suppressClick = false;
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
			const baseX = this.motion === 'spring' || this.motion === 'wheel' ? this.targetX : this.x;
			const baseY = this.motion === 'spring' || this.motion === 'wheel' ? this.targetY : this.y;
			const row = Math.round(baseY);
			this.choose(Math.round(baseX - stagger(row)) + dx, row + dy);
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

	private canonicalCoords(preset: AvatarPreset): [number, number] {
		const collection = collections[preset.style];
		const offset = this.colorOffsets.get(collection.shapes[preset.shape].id) ?? 0;
		const y = wrap(preset.color - offset - preset.shape, collection.colors.length);
		return [preset.shape - y * 7 + stagger(y), y];
	}

	private nearestCoords(preset: AvatarPreset): [number, number] {
		const collection = collections[preset.style];
		const rowPeriod = collection.colors.length;
		const colPeriod = collection.shapes.length;
		const [baseX, baseY] = this.canonicalCoords(preset);
		const rowPeriods = Math.round((this.y - baseY) / rowPeriod);
		const y = baseY + rowPeriods * rowPeriod;
		const shiftedX = baseX - rowPeriods * rowPeriod * 7;
		const x = shiftedX + Math.round((this.x - shiftedX) / colPeriod) * colPeriod;
		return [x, y];
	}

	center(preset: AvatarPreset, highlight = true): void {
		const previousStyle = this.selected.style;
		const animate = this.options.size > 0 && previousStyle === preset.style && !isReducedMotion(this.element);
		this.highlight = highlight;
		this.selected = preset;
		if (!animate) {
			this.stopMotion();
			[this.x, this.y] = this.canonicalCoords(preset);
			this.layout();
			return;
		}
		const [tx, ty] = this.nearestCoords(preset);
		const dx = tx - this.x;
		const dy = ty - this.y;
		if (Math.hypot(dx, dy) < POSITION_EPSILON) {
			this.stopMotion();
			this.x = tx;
			this.y = ty;
			this.layout();
			return;
		}
		// Keep distant selections (such as Shuffle) entering gracefully from the softened rim.
		const ellipseDistance = Math.hypot(dx / ELLIPSE_RX, dy / ELLIPSE_RY);
		if (!this.options.has(avatarId(preset)) && ellipseDistance > MAX_OFFSCREEN_ELLIPSE) {
			const ratio = MAX_OFFSCREEN_ELLIPSE / ellipseDistance;
			this.x = tx - dx * ratio;
			this.y = ty - dy * ratio;
			this.vx = 0;
			this.vy = 0;
		}
		this.motion = 'spring';
		this.omega = CENTER_OMEGA;
		this.targetX = tx;
		this.targetY = ty;
		this.layout();
		this.startAnimation();
	}

	private choose(column: number, row: number): void {
		this.onSelect(this.at(column, row));
	}

	private wheelPan(dx: number, dy: number): void {
		const gx = dx / this.step;
		const gy = dy / (this.step * ROW_RATIO);
		if (isReducedMotion(this.element)) {
			this.stopMotion();
			this.x += gx;
			this.y += gy;
			this.frame.schedule();
			return;
		}
		if (this.motion !== 'wheel') {
			this.targetX = this.x;
			this.targetY = this.y;
			this.vx = 0;
			this.vy = 0;
			this.motion = 'wheel';
		}
		this.targetX += gx;
		this.targetY += gy;
		this.startAnimation();
	}

	private startCoast(vx: number, vy: number): void {
		this.vx = vx;
		this.vy = vy;
		if (Math.hypot(vx, vy) >= SNAP_FLICK_SPEED) {
			const endX = this.x + vx / COAST_OMEGA;
			const endY = this.y + vy / COAST_OMEGA;
			const row = Math.round(endY);
			const snapX = Math.round(endX - stagger(row)) + stagger(row);
			if ((snapX - this.x) * vx + (row - this.y) * vy > 0) {
				this.motion = 'spring';
				this.omega = COAST_OMEGA;
				this.targetX = snapX;
				this.targetY = row;
				this.startAnimation();
				return;
			}
		}
		this.motion = 'coast';
		this.startAnimation();
	}

	private stopMotion(): void {
		this.motion = 'idle';
		this.vx = 0;
		this.vy = 0;
		this.lastFrameTime = undefined;
	}

	private startAnimation(): void {
		if (this.lastFrameTime === undefined) {
			this.lastFrameTime = getWindow(this.element).performance.now();
		}
		this.frame.schedule();
	}

	private tick(): void {
		if (this.motion !== 'idle') {
			const now = getWindow(this.element).performance.now();
			const rawDt = this.lastFrameTime === undefined ? 0.016 : (now - this.lastFrameTime) / 1000;
			const dt = clamp(rawDt, 0.001, 0.05);
			this.lastFrameTime = now;
			if (this.motion === 'wheel') {
				const factor = 1 - Math.exp(-dt / WHEEL_TAU);
				this.x += (this.targetX - this.x) * factor;
				this.y += (this.targetY - this.y) * factor;
				if (Math.hypot(this.targetX - this.x, this.targetY - this.y) < POSITION_EPSILON) {
					this.x = this.targetX;
					this.y = this.targetY;
					this.stopMotion();
				}
			} else if (this.motion === 'coast') {
				const decay = Math.exp(-COAST_OMEGA * dt);
				const travel = (1 - decay) / COAST_OMEGA;
				this.x += this.vx * travel;
				this.y += this.vy * travel;
				this.vx *= decay;
				this.vy *= decay;
				if (Math.hypot(this.vx, this.vy) < VELOCITY_EPSILON) this.stopMotion();
			} else {
				[this.x, this.vx] = stepSpring(this.x, this.targetX, this.vx, this.omega, dt);
				[this.y, this.vy] = stepSpring(this.y, this.targetY, this.vy, this.omega, dt);
				if (Math.hypot(this.targetX - this.x, this.targetY - this.y) < POSITION_EPSILON
					&& Math.hypot(this.vx, this.vy) < VELOCITY_EPSILON) {
					this.x = this.targetX;
					this.y = this.targetY;
					this.stopMotion();
				}
			}
		}
		this.layout();
		if (this.motion !== 'idle') this.frame.schedule();
	}

	private layout(): void {
		const visible = new Set<string>();
		const selected = this.highlight ? avatarId(this.selected) : undefined;
		for (let row = Math.round(this.y) - 3; row <= Math.round(this.y) + 3; row++) {
			const y = row - this.y;
			for (let column = Math.floor(this.x) - 5; column <= Math.floor(this.x) + 5; column++) {
				const x = column + stagger(row) - this.x;
				const distance = Math.hypot(x / ELLIPSE_RX, y / ELLIPSE_RY);
				if (distance >= ELLIPSE_CUTOFF) continue;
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
					this.stage.append(item);
				}
				if (item.dataset.column !== String(column)) item.dataset.column = String(column);
				if (item.dataset.row !== String(row)) item.dataset.row = String(row);
				const isSelected = selected === id;
				item.classList.toggle('selected', isSelected);
				if (item.ariaSelected !== String(isSelected)) item.ariaSelected = String(isSelected);
				// Compress spacing and soften depth-of-field gradually toward the feathered rim.
				const d2 = distance * distance;
				const spacing = this.step * (1.1 - d2 * 0.21);
				const scale = 0.95 - d2 * 0.39;
				const edge = clamp((distance - EDGE_START) / (ELLIPSE_CUTOFF - EDGE_START), 0, 1);
				const fade = edge * edge * (3 - 2 * edge);
				const opacity = 1 - fade;
				const blur = edge > 0 ? `blur(${(Math.pow(edge, 1.35) * MAX_BLUR_PX).toFixed(2)}px)` : '';
				item.style.transform = `translate(-50%, -50%) translate(${(x * spacing).toFixed(2)}px, ${(y * spacing * ROW_RATIO).toFixed(2)}px) scale(${scale.toFixed(4)})`;
				item.style.opacity = opacity.toFixed(4);
				if (item.style.filter !== blur) item.style.filter = blur;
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
