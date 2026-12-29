import { addDisposableListener, getWindow } from '../../../../base/browser/dom.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { canvasAnimationKeyframes } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import type { CanvasMotionCue, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { motionCue, scheduleSlide, scrollDistance, slideSteps, type AnimatedShape, type SlideStep } from '../common/slideAnimation.js';

function easingFor(cue: CanvasMotionCue): string {
	if (cue.easing) return cue.easing;
	if (cue.effect === 'move' || cue.effect === 'scroll') return 'ease-in-out';
	if (cue.exit) return 'cubic-bezier(0.45, 0, 0.85, 0.6)';
	return cue.effect === 'pop' ? 'cubic-bezier(0.34, 1.56, 0.64, 1)' : 'cubic-bezier(0.2, 0.7, 0.2, 1)';
}

function framesFor(shape: AnimatedShape): Keyframe[] {
	const cue = motionCue(shape);
	const transformOrigin = `${shape.x + shape.width / 2}px ${shape.y + shape.height / 2}px`;
	const frames: Keyframe[] = canvasAnimationKeyframes(shape).map(frame => ({ ...frame, transformOrigin }));
	if (cue.effect === 'grow' || cue.effect === 'pop') {
		const hidden = cue.exit ? frames.at(-1)! : frames[0];
		hidden.transform += cue.effect === 'grow' ? ' scale(0.8)' : ' scale(0.5)';
	}
	// Hidden objects, including links, cannot receive input before entry or after exit.
	for (const frame of frames) frame.visibility = frame.opacity === 0 ? 'hidden' : 'visible';
	return frames;
}

/** Both inspector previews and presentation navigation render the same native animations. */
function play(scene: Element, steps: readonly SlideStep[], store: DisposableStore, current?: number, animate = true): Animation[] {
	const elements = new Map(Array.from(scene.querySelectorAll<SVGGraphicsElement>('[data-shape-id]'), node => [node.dataset.shapeId, node]));
	const animations: Animation[] = [];
	const timeline = scheduleSlide(steps, current === undefined);
	const exits = new Map(timeline.filter(item => item.shape.motion.cue?.exit).map(item => [item.shape.id, item.click]));
	const entrances = new Map<string, number>();
	for (const { shape, click, offset } of timeline) {
		const element = elements.get(shape.id);
		if (!element) continue;
		const cue = motionCue(shape);
		// Only one direction owns a static frame. An automatic exit on the same click
		// must not fill backwards over the entrance during its delay.
		const exitClick = cue.exit ? undefined : exits.get(shape.id);
		if (exitClick !== undefined) {
			entrances.set(shape.id, click);
			// Scroll targets the children, so its final position must survive the frame's exit.
			if (cue.effect !== 'scroll' && current !== undefined && exitClick <= current && (!animate || click !== current)) continue;
		}
		const entrance = cue.exit ? entrances.get(shape.id) : undefined;
		if (entrance !== undefined && current !== undefined && click > current) continue;
		const followsAnimation = entrance !== undefined && (current === undefined || entrance === click);
		const run = (target: SVGGraphicsElement, frames: Keyframe[]) => {
			if (!animate || current !== undefined && click !== current) {
				const frame = current !== undefined && click > current ? frames[0] : frames.at(-1)!;
				for (const key of ['transform', 'transformOrigin', 'opacity', 'visibility', 'translate'] as const) {
					if (frame[key] === undefined) continue;
					const previous = target.style[key];
					target.style[key] = String(frame[key]);
					store.add(toDisposable(() => { target.style[key] = previous; }));
				}
				return;
			}
			const animation = target.animate(frames, {
				duration: shape.motion.duration, delay: offset, easing: easingFor(cue), fill: followsAnimation ? 'forwards' : 'both',
				iterations: shape.motion.loop && current !== undefined ? Infinity : 1,
			});
			animations.push(animation);
			store.add(toDisposable(() => animation.cancel()));
		};
		if (cue.effect === 'scroll' && shape.kind === 'frame') {
			const y = -scrollDistance(shape) * (cue.scroll ?? 100) / 100;
			for (const child of shape.children) {
				const node = elements.get(child.id);
				if (node && child.scrollPosition !== 'fixed') run(node, [{ translate: '0 0' }, { translate: `0 ${y}px` }]);
			}
		} else run(element, framesFor(shape));
	}
	return animations;
}

export function previewSlideAnimations(scene: Element, steps: readonly SlideStep[], store: DisposableStore, done: () => void): void {
	const animations = play(scene, steps, store);
	void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
		if (!store.isDisposed) done();
	});
}

export function presentSlideAnimations(pages: CanvasFrameNavigator, scene: SVGSVGElement, shapes: readonly CanvasShape[], backwards: boolean, store: DisposableStore): void {
	const steps = slideSteps(shapes);
	const media = getWindow(scene).matchMedia?.('(prefers-reduced-motion: reduce)');
	const playing = store.add(new DisposableStore());
	let current = 0;
	const render = (step: number, animate: boolean) => {
		current = step;
		playing.clear();
		if (steps.length > 1 || steps[0].shapes.length) play(scene, steps, playing, step, animate && !media?.matches);
	};
	if (media) store.add(addDisposableListener(media, 'change', () => render(current, false)));
	pages.setPreviewSteps(steps.filter(step => step.start === 'click').length, render, backwards);
}
