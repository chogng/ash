import { svg } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import type { CanvasImageSource } from '../../canvas/browser/rendering/canvasMedia.js';
import { canvasAnimation, renderCanvasShape } from '../../canvas/browser/rendering/svg/canvasSvgRenderer.js';
import { serializeCanvasSvg } from '../../canvas/browser/export/canvasSvgExport.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../canvas/common/model/canvasShapes.js';
import { MotionTimeline, MotionTracks, scenePreviewProgress, type MotionFrame, type MotionShot } from '../common/motion.js';

/** Public sharing keeps vector paths and CSS animation without a player runtime. */
class MotionSvgScene extends Disposable {
	readonly element: SVGSVGElement;
	private readonly tracks: MotionTracks | undefined;
	private readonly moving: { shape: CanvasShape; element: SVGGraphicsElement; }[] = [];

	constructor(owner: Document, readonly frame: MotionFrame, output: Pick<MotionTimeline, 'width' | 'height'>, images: ReadonlyMap<string, CanvasImageSource>) {
		super();
		const { width, height } = output;
		const scale = Math.min(width / frame.width, height / frame.height);
		const content = svg(owner, 'g', {
			attributes: {
				transform: `translate(${(width - frame.width * scale) / 2} ${(height - frame.height * scale) / 2}) scale(${scale}) translate(${-frame.x} ${-frame.y})`,
			}
		});
		this.element = svg(owner, 'svg', {
			attributes: { viewBox: `0 0 ${width} ${height}`, width: String(width), height: String(height), overflow: 'hidden', 'aria-hidden': 'true' },
		});
		if (scale * frame.width !== width || scale * frame.height !== height) {
			this.element.append(svg(owner, 'rect', { attributes: { width: '100%', height: '100%', fill: frame.fill } }));
		}
		this.element.append(content);
		content.append(renderCanvasShape({ ...frame, clip: true }, undefined, images));
		for (const guide of content.querySelectorAll('[data-layout-guide]')) guide.remove();
		const animated = new Map(flattenCanvasShapes([frame]).filter(shape => shape.motion).map(shape => [shape.id, shape]));
		for (const element of content.querySelectorAll<SVGGraphicsElement>('[data-shape-id]')) {
			const shape = animated.get(element.dataset.shapeId!);
			if (shape) this.moving.push({ element, shape });
		}
		if (this.moving.length) this.tracks = this._register(new MotionTracks([frame], this.moving.map(item => item.shape)));
		if (frame.scene.caption?.trim()) this.addCaption(frame.scene.caption.trim(), width, height);
	}

	private addCaption(caption: string, width: number, height: number): void {
		const doc = this.element.ownerDocument;
		const size = Math.min(width / 23, height / 18);
		const length = Math.min(1, (width * 0.85) / (size * caption.length));
		const y = height * 0.9;
		const text = svg(doc, 'text', {
			attributes: {
				x: String(width / 2), y: String(y), 'text-anchor': 'middle', 'font-size': String(size * length),
				'font-weight': '600', 'font-family': 'sans-serif', fill: '#ffffff', 'paint-order': 'stroke',
				stroke: '#000000', 'stroke-opacity': '0.65', 'stroke-width': String(size * 0.12), 'stroke-linejoin': 'round',
			}
		}, caption);
		this.element.append(text);
	}

	sample(sourceTime: number): void {
		if (!this.tracks) return;
		const poses = this.tracks.sample(sourceTime);
		let i = 0;
		for (const { element, shape } of this.moving) {
			const x = poses[i++], y = poses[i++], rotation = poses[i++], opacity = poses[i++];
			element.setAttribute('transform', `translate(${x - shape.x} ${y - shape.y}) rotate(${rotation} ${shape.x + shape.width / 2} ${shape.y + shape.height / 2})`);
			element.setAttribute('opacity', String(opacity));
		}
	}

	/** CSS runs on the film clock. A negative delay resumes a split layer at its original offset. */
	animate(shot: MotionShot, rules: string[]): void {
		const { duration, sourceStart = 0, sourceDuration = duration } = shot.frame.scene;
		const scale = duration / sourceDuration;
		for (const { shape, element } of this.moving) {
			const motion = shape.motion!;
			const name = 'layer-' + rules.length;
			element.classList.add(name);
			const animation = canvasAnimation(shape, name, rules);
			const iterations = (sourceStart + sourceDuration) / motion.duration;
			rules.push(`.${name}{transform-origin:${shape.x + shape.width / 2}px ${shape.y + shape.height / 2}px;animation:${animation};animation-duration:${motion.duration * scale}ms;animation-delay:${shot.start - sourceStart * scale}ms;animation-iteration-count:${motion.loop ? iterations : Math.min(1, iterations)}}`);
		}
	}
}

/** One script-free SVG. The poster remains visible with reduced motion or CSS disabled. */
export function renderMotionSvg(frames: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>): string {
	const film = new MotionTimeline(frames);
	const owner = mainWindow.document;
	const output = svg(owner, 'svg', {
		attributes: {
			viewBox: `0 0 ${film.width} ${film.height}`, width: String(film.width), height: String(film.height),
		}
	});
	const rules: string[] = ['@keyframes scene{from,to{opacity:1}}'];
	for (const shot of film.shots) {
		const { frame, index, start, end } = shot;
		using renderer = new MotionSvgScene(owner, frame, film, images);
		renderer.sample(film.at(start + frame.scene.duration * scenePreviewProgress)!.sourceTime);
		output.append(renderer.element);
		const name = 'scene-' + index;
		renderer.element.classList.add(name);
		if (index) renderer.element.setAttribute('opacity', '0');
		const fill = end === film.duration ? 'forwards' : 'none';
		rules.push(`.${name}{opacity:0;animation:scene ${end - start}ms linear ${start}ms 1 ${fill}}`);
		renderer.animate(shot, rules);
	}
	output.prepend(svg(owner, 'style', {}, `@media (prefers-reduced-motion: no-preference){${rules.join('\n')}}`));
	return serializeCanvasSvg(output);
}
