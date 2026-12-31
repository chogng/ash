import { addDisposableListener, getWindow } from '../../../../base/browser/dom.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { type CanvasImageSource, attachCanvasVideo } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { CanvasRenderer } from '../../canvasEditor/browser/rendering/canvasRenderer.js';
import { toCanvasLocal, type CanvasPoint } from '../../canvasEditor/common/canvasGeometry.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { MotionTimeline, motionVideos, sampleDesignMotion, scenePreviewProgress, visibleMotionLayers, type MotionFrame } from '../common/motion.js';

/** A preview owns its surface and clock position, even while WASM or media is loading. */
export class MotionRenderer extends Disposable {
	readonly element: HTMLCanvasElement;
	readonly ready: Promise<void>;
	private renderer?: CanvasRenderer;
	private time = 0;
	private readonly videos: { id: string; video: HTMLVideoElement; }[] = [];

	constructor(
		owner: Document,
		readonly frame: MotionFrame,
		private readonly output: Pick<MotionTimeline, 'width' | 'height'>,
		images: ReadonlyMap<string, CanvasImageSource>,
		maxEdge = 1920,
	) {
		super();
		const scale = Math.min(1, maxEdge / Math.max(output.width, output.height));
		this.element = owner.createElement('canvas');
		this.element.width = Math.max(1, Math.round(output.width * scale));
		this.element.height = Math.max(1, Math.round(output.height * scale));
		const layers = visibleMotionLayers(frame.children);
		const text = layers.flatMap(layer => layer.kind === 'text' ? [layer.text] : []);
		if (frame.scene.caption) text.push(frame.scene.caption);
		this.element.textContent = text.join('\n');
		this.element.setAttribute('role', 'img');
		this.element.setAttribute('aria-label', text.join('\n') || frame.name || localize('sessions.motion.preview', 'Motion preview'));
		this.ready = this.initialize(layers, images);
		void this.ready.catch(error => { if (!this.isDisposed) onUnexpectedError(error); });
	}

	private async initialize(layers: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>): Promise<void> {
		if (!getWindow(this.element).CanvasRenderingContext2D) return;
		const context = this.element.getContext('2d');
		if (!context) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
		const renderer = await CanvasRenderer.create(context, this.frame, this.output, this.frame.scene.caption);
		if (this.isDisposed) { renderer.dispose(); return; }
		this._register(renderer);
		const versions = new Set(layers.flatMap(layer => layer.kind === 'image' ? [layer.assetVersionId] : []));
		for (const version of versions) {
			const source = images.get(version);
			if (!source) throw new Error('Missing canvas media');
			const image = this.element.ownerDocument.createElement('img');
			image.src = source.url;
			await image.decode();
			if (this.isDisposed) return;
			renderer.setImage(version, image);
		}
		this.renderer = renderer;
		this.sample(this.time);
	}

	sample(sourceTime: number): void {
		this.time = sourceTime;
		if (!this.renderer || this.isDisposed) return;
		for (const { id, video } of this.videos) {
			if (video.readyState >= 2 && !video.seeking) this.renderer.setVideo(id, video);
		}
		this.renderer.render(sourceTime);
	}

	/** Map drops through the same contain fit and root pose as the scene. */
	localPoint(client: CanvasPoint): CanvasPoint | undefined {
		const { frame, output } = this;
		const box = this.element.getBoundingClientRect();
		if (!box.width || !box.height) return undefined;
		const fit = Math.min(output.width / frame.width, output.height / frame.height);
		const pose = sampleDesignMotion(frame, this.time);
		return toCanvasLocal({ ...frame, ...pose }, {
			x: frame.x + frame.width / 2 + ((client.x - box.left) / box.width - 0.5) * output.width / fit,
			y: frame.y + frame.height / 2 + ((client.y - box.top) / box.height - 0.5) * output.height / fit,
		});
	}

	/** The current shot owns decoders. The strip and library use persisted posters. */
	async attachVideos(copy: CanvasWorkingCopy): Promise<void> {
		for (const { shape, source } of motionVideos(this.frame, copy.model.value.assets)) {
			const bytes = await copy.loadVideo(source);
			if (this.isDisposed) return;
			const video = this.element.ownerDocument.createElement('video');
			video.muted = true;
			video.playsInline = true;
			video.preload = 'auto';
			video.preservesPitch = false;
			this._register(attachCanvasVideo(video, bytes, source.mediaType));
			this.videos.push({ id: shape.id, video });
			for (const event of ['loadeddata', 'seeked']) {
				this._register(addDisposableListener(video, event, () => this.sample(this.time)));
			}
			this.element.append(video);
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
}

export async function renderMotionCover(owner: Document, frames: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, signal: AbortSignal): Promise<string | undefined> {
	signal.throwIfAborted();
	const film = new MotionTimeline(frames);
	const first = film.shots[0];
	if (!first) return undefined;
	using renderer = new MotionRenderer(owner, first.frame, film, images, 640);
	renderer.sample(film.at(first.frame.scene.duration * scenePreviewProgress)!.sourceTime);
	await renderer.ready;
	signal.throwIfAborted();
	return renderer.element.toDataURL();
}
