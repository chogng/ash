import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IndexRail, type IndexRailItem, type IndexRailItemRenderer } from '../../../../workbench/contrib/indexRail/browser/indexRail.js';
import type { CanvasImageSource } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { maxSceneDuration, minSceneDuration, scenePreviewProgress, type MotionFrame, type MotionPosition, type MotionShot, type MotionTimeline } from '../common/motion.js';
import { sceneLabel } from '../common/motionCommands.js';
import { MotionRenderer } from './motionRenderer.js';

interface StripActions {
	seek(time: number): void;
	preview(time: number | undefined): void;
	menu(shot: MotionShot, anchor: HTMLElement): void;
	resize(frame: MotionFrame, duration: number): void;
	move(frame: MotionFrame, target: MotionFrame, side: 'before' | 'after'): void;
}

interface SceneItem {
	readonly shot: MotionShot;
	readonly timeline: MotionTimeline;
	readonly images: ReadonlyMap<string, CanvasImageSource>;
	readonly outputKey: string;
}

interface SceneCard {
	readonly shot: MotionShot;
	readonly element: HTMLElement;
	readonly select: HTMLButtonElement;
	readonly duration: HTMLElement;
}

type Gesture = { readonly pointerId: number; readonly card: SceneCard; readonly start: number; } & (
	| { readonly type: 'scrub'; }
	| { readonly type: 'resize'; readonly width: number; duration: number; }
	| { readonly type: 'move'; target?: SceneCard; side: 'before' | 'after'; }
);

export function sceneLength(ms: number): string {
	return localize('sessions.motion.seconds', '{0}s', Number((ms / 1000).toFixed(3)));
}

/** Pointer coordinates stay relative to each card, including when short scenes hit their minimum width. */
export class MotionStrip extends Disposable {
	readonly element: HTMLElement;
	private readonly rail: IndexRail<SceneItem>;
	private readonly playhead: HTMLElement;
	private readonly cards: SceneCard[] = [];
	private gesture: Gesture | undefined;

	constructor(host: HTMLElement, private readonly actions: StripActions) {
		super();
		const owner = host.ownerDocument;
		this.rail = this._register(new IndexRail<SceneItem>(host, {
			placement: 'horizontal', listClassName: 'ash-motion-strip', selectOnNavigate: true,
			label: localize('sessions.motion.storyboard', 'Storyboard'),
			getId: item => item.shot.frame.id,
			createItem: row => this.createCard(row),
			onSelect: id => {
				const card = this.cards.find(card => card.shot.frame.id === id);
				if (card) this.actions.seek(card.shot.start);
			},
		}));
		this.element = this.rail.element;
		this.element.setAttribute('aria-description', localize('sessions.motion.stripHelp', 'Drag to seek. Shift-drag to move a scene. Drag the selected edge to change length. Use the scene menu for keyboard actions.'));
		this.playhead = h(owner, 'span', { className: 'ash-motion-playhead' });
		this._register(addDisposableListener(this.element, 'pointerdown', event => this.begin(event)));
		this._register(addDisposableListener(this.element, 'pointermove', event => this.drag(event)));
		this._register(addDisposableListener(this.element, 'pointerleave', () => { if (!this.gesture) this.actions.preview(undefined); }));
		this._register(addDisposableListener(this.element, 'pointerup', event => this.finish(event)));
		this._register(addDisposableListener(this.element, 'lostpointercapture', () => this.cancel()));
		this._register(addDisposableListener(this.element, 'pointercancel', () => this.cancel()));
	}

	update(timeline: MotionTimeline, images: ReadonlyMap<string, CanvasImageSource>): void {
		this.cancel();
		const outputKey = JSON.stringify([timeline.width, timeline.height, ...Array.from(images, ([id, image]) => [id, image.url])]);
		this.cards.length = 0;
		this.rail.setItems(timeline.shots.map(shot => ({ shot, timeline, images, outputKey })));
		if (!this.cards.length) this.rail.setActive(undefined);
	}

	private createCard({ button, store }: IndexRailItem): IndexRailItemRenderer<SceneItem> {
		const owner = button.ownerDocument;
		const element = h(owner, 'div', { className: 'ash-motion-scene' }, button);
		const title = h(owner, 'span');
		const duration = h(owner, 'span', { className: 'ash-motion-length' });
		const handle = h(owner, 'span', { className: 'ash-motion-resize', attributes: { 'aria-hidden': 'true' } });
		button.classList.add('ash-motion-shot');
		button.append(h(owner, 'span', { className: 'ash-motion-shot-info' }, title, duration));
		let current: MotionShot;
		let thumbnail: HTMLCanvasElement | undefined;
		const pending = store.add(new MutableDisposable<MotionRenderer>());
		const menu = store.add(new Button(element, {
			...defaultButtonStyles, label: '', icon: Lxicon.ellipsis, iconOnly: true, size: 'small', presentation: 'quiet',
			onClick: () => this.actions.menu(current, menu.element),
		}));
		menu.element.setAttribute('aria-haspopup', 'menu');
		store.add(addDisposableListener(element, 'contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			this.actions.menu(current, button);
		}));
		return {
			element, update: ({ shot, timeline, images, outputKey }, index, previous) => {
				current = shot;
				this.cards[index] = { shot, element, select: button, duration };
				const { frame } = shot;
				const name = frame.name || sceneLabel(index);
				const length = sceneLength(frame.scene.duration);
				if (title.textContent !== name || duration.textContent !== length) {
					title.textContent = name;
					duration.textContent = length;
					button.setAttribute('aria-label', localize('sessions.motion.shot', '{0}, {1}', name, length));
					menu.label = localize('sessions.motion.sceneMenu', 'Scene options for {0}', name);
				}
				if (previous?.shot.frame.scene.duration !== frame.scene.duration) element.style.flexGrow = String(frame.scene.duration);
				if (frame.locked) handle.remove();
				else if (!handle.parentElement) element.append(handle);

				// Edits to other scenes must not recreate this preview or move keyboard focus.
				if (previous?.outputKey === outputKey && structuralEquals(previous.shot.frame, frame)) return;
				const renderer = pending.value = new MotionRenderer(owner, frame, timeline, images, 160);
				renderer.sample((frame.scene.sourceStart ?? 0) + (frame.scene.sourceDuration ?? frame.scene.duration) * scenePreviewProgress);
				if (thumbnail) thumbnail.replaceWith(renderer.element);
				else button.prepend(renderer.element);
				thumbnail = renderer.element;
				// The bitmap survives after the one-shot scene and its buffers are freed.
				const release = () => { if (pending.value === renderer) pending.clear(); };
				void renderer.ready.then(release, release);
			}
		};
	}

	position(position: MotionPosition, reveal: boolean): void {
		const card = this.cards[position.shot.index];
		if (!card) return;
		if (this.playhead.parentElement !== card.element) {
			this.rail.setActive(position.shot.frame.id, reveal && !this.gesture);
			card.element.append(this.playhead);
		}
		this.playhead.style.left = `${position.progress * 100}%`;
	}

	private hit(x: number): SceneCard | undefined {
		return this.cards.find(card => x < card.element.getBoundingClientRect().right) ?? this.cards.at(-1);
	}

	private time(card: SceneCard, x: number): number {
		const bounds = card.element.getBoundingClientRect();
		const progress = Math.max(0, Math.min(1, (x - bounds.left) / bounds.width));
		return card.shot.start + progress * card.shot.frame.scene.duration;
	}

	private begin(event: PointerEvent): void {
		if (event.button !== 0 || this.gesture || !event.isPrimary || (event.target as Element).closest('.ash-button')) return;
		const handle = (event.target as Element).closest('.ash-motion-resize');
		const card = handle ? this.cards.find(item => item.element.contains(handle)) : this.hit(event.clientX);
		if (!card) return;
		event.preventDefault();
		this.element.setPointerCapture(event.pointerId);
		card.select.focus({ preventScroll: true });
		const start = { pointerId: event.pointerId, card, start: event.clientX };
		if (handle) {
			this.gesture = { ...start, type: 'resize', width: card.element.getBoundingClientRect().width, duration: card.shot.frame.scene.duration };
		} else if (event.shiftKey) {
			this.gesture = { ...start, type: 'move', side: 'before' };
		} else {
			this.gesture = { ...start, type: 'scrub' };
			this.actions.seek(this.time(card, event.clientX));
		}
	}

	private drag(event: PointerEvent): void {
		const gesture = this.gesture;
		const target = this.hit(event.clientX);
		if (!target) return;
		if (!gesture) {
			if (!event.buttons && event.pointerType === 'mouse') this.actions.preview(this.time(target, event.clientX));
			return;
		}
		if (gesture.pointerId !== event.pointerId) return;
		const { card } = gesture;
		if (gesture.type === 'resize') {
			const next = card.shot.frame.scene.duration * (1 + (event.clientX - gesture.start) / gesture.width);
			gesture.duration = Math.min(maxSceneDuration, Math.max(minSceneDuration, Math.round(next / 100) * 100));
			card.duration.textContent = sceneLength(gesture.duration);
			card.element.style.flexGrow = String(gesture.duration);
		} else if (gesture.type === 'move') {
			if (gesture.target) delete gesture.target.element.dataset.drop;
			gesture.target = target;
			const rect = target.element.getBoundingClientRect();
			gesture.side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
			target.element.dataset.drop = gesture.side;
		} else {
			this.actions.seek(this.time(target, event.clientX));
		}
	}

	private finish(event: PointerEvent): void {
		const gesture = this.gesture;
		if (!gesture || gesture.pointerId !== event.pointerId) return;
		this.cancel();
		if (gesture.type === 'resize') this.actions.resize(gesture.card.shot.frame, gesture.duration);
		if (gesture.type === 'move' && gesture.target) this.actions.move(gesture.card.shot.frame, gesture.target.shot.frame, gesture.side);
	}

	cancel(): void {
		const gesture = this.gesture;
		this.gesture = undefined;
		if (!gesture) return;
		if (this.element.hasPointerCapture(gesture.pointerId)) this.element.releasePointerCapture(gesture.pointerId);
		if (gesture.type === 'move' && gesture.target) delete gesture.target.element.dataset.drop;
		if (gesture.type === 'resize') {
			gesture.card.element.style.flexGrow = String(gesture.card.shot.frame.scene.duration);
			gesture.card.duration.textContent = sceneLength(gesture.card.shot.frame.scene.duration);
		}
	}
}
