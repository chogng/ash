import { svg } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import type { CanvasImageSource } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { attachCanvasVideo } from '../../canvasEditor/browser/rendering/canvasRaster.js';
import { canvasAnimation, renderCanvasShape, serializeCanvasSvg } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import { flattenCanvasShapes, type CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { MotionTimeline, motionVideos, sampleDesignMotion, scenePreviewProgress, type MotionFrame, type MotionShot } from '../common/motion.js';

/** Build the artwork once per shot. Playback, thumbnail sampling and export move only the animated layers. */
export class MotionRenderer extends Disposable {
	readonly element: SVGSVGElement;
	private readonly moving: { shape: CanvasShape; element: SVGGraphicsElement; }[] = [];
	private readonly videos: { video: HTMLVideoElement; image: SVGImageElement; }[] = [];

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
		for (const { element, shape } of this.moving) {
			const { x, y, rotation, opacity } = sampleDesignMotion(shape, sourceTime);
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

	/** Only the current scene allocates decoders. The strip uses the persisted posters. */
	attachVideos(copy: CanvasWorkingCopy, mode: 'preview' | 'export'): void {
		const doc = this.element.ownerDocument;
		for (const { shape, version, source } of motionVideos(this.frame, copy.model.value.assets)) {
			const image = this.element.querySelector<SVGImageElement>(`[data-shape-id="${shape.id}"] > image`);
			if (!image) continue;
			const video = doc.createElement('video');
			video.muted = true;
			video.playsInline = true;
			video.preload = 'auto';
			video.preservesPitch = false;
			this._register(attachCanvasVideo(video, copy.readMedia(source), source.mediaType));
			this.videos.push({ video, image });
			if (mode === 'preview') {
				const foreign = svg(doc, 'foreignObject', { attributes: { width: String(version.width), height: String(version.height) } });
				video.width = version.width;
				video.height = version.height;
				foreign.append(video);
				image.after(foreign);
			}
		}
	}

	get hasVideo(): boolean { return this.videos.length > 0; }

	syncVideos(sourceTime: number, playing: boolean, volume: number): void {
		const { duration, sourceDuration = duration } = this.frame.scene;
		const speed = sourceDuration / duration;
		for (const { video } of this.videos) {
			const time = sourceTime / 1000;
			const play = playing && speed >= 0.25 && speed <= 4 && !(time >= video.duration);
			video.muted = volume === 0;
			video.volume = volume;
			if (!play && !video.paused) video.pause();
			if (Math.abs(video.currentTime - time) > (play ? 0.12 : 0.001)) video.currentTime = Math.min(time, video.duration || time);
			if (play && video.paused) {
				video.playbackRate = speed;
				void video.play().catch(() => { /* Scrubbing remains available if playback is blocked. */ });
			}
		}
	}

	/** Replace only the image payload, preserving crop, vector layers, clip and transforms. */
	async captureVideoFrames(sourceTime: number, signal: AbortSignal): Promise<void> {
		for (const { video, image } of this.videos) {
			if (video.readyState < 2) await waitForVideo(video, 'loadeddata', signal);
			const time = Math.max(0, Math.min(sourceTime / 1000, video.duration - 0.001));
			if (Math.abs(time - video.currentTime) > 0.0001) {
				video.currentTime = time;
				await waitForVideo(video, 'seeked', signal);
			}
			const canvas = this.element.ownerDocument.createElement('canvas');
			canvas.width = image.width.baseVal.value;
			canvas.height = image.height.baseVal.value;
			const context = canvas.getContext('2d');
			if (!context) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
			context.drawImage(video, 0, 0, canvas.width, canvas.height);
			image.setAttribute('href', canvas.toDataURL('image/jpeg', 0.96));
		}
	}
}

/** One script-free SVG. The poster remains visible with reduced motion or CSS disabled. */
export function renderMotionSvg(frames: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, animate: boolean): string {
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
		using renderer = new MotionRenderer(owner, frame, film, images);
		renderer.sample(film.at(start + frame.scene.duration * scenePreviewProgress)!.sourceTime);
		output.append(renderer.element);
		if (!animate) break;
		const name = 'scene-' + index;
		renderer.element.classList.add(name);
		if (index) renderer.element.setAttribute('opacity', '0');
		const fill = end === film.duration ? 'forwards' : 'none';
		rules.push(`.${name}{opacity:0;animation:scene ${end - start}ms linear ${start}ms 1 ${fill}}`);
		renderer.animate(shot, rules);
	}
	if (animate) output.prepend(svg(owner, 'style', {}, `@media (prefers-reduced-motion: no-preference){${rules.join('\n')}}`));
	return serializeCanvasSvg(output);
}

function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	const controller = new AbortController();
	const options = { signal: controller.signal };
	return new Promise<void>((resolve, reject) => {
		const fail = () => reject(new Error(localize('sessions.design.videoDecodeFailed', 'This video could not be decoded. Choose a playable MP4 or WebM file.')));
		if (video.error) { fail(); return; }
		video.addEventListener(event, () => resolve(), options);
		video.addEventListener('error', fail, options);
		signal.addEventListener('abort', () => reject(signal.reason), options);
		AbortSignal.timeout(15000).addEventListener('abort', fail, options);
	}).finally(() => controller.abort());
}
