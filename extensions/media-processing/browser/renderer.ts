import { localize } from '../../../sdk/builtin-editor/nls.js';
import {
	assembleMp4, attachCanvasVideo, byteSource, CanvasRenderer, DisposableStore, flattenCanvasShapes, MediaBuffer,
	MotionTimeline, timeout, visibleMotionLayers, waitForVideo,
	type LayoutProvider, type MotionOutput, type MotionRenderPlan, type MotionRenderRequest,
} from '../../../sdk/builtin-editor/media.js';
import { encodeMotionAudio } from './motionAudio.js';
import { createMotionEncoder, MotionGif } from './motionEncoder.js';

export interface MotionRenderHost {
	load(hash: string): Promise<Blob>;
	readonly layout: LayoutProvider;
	report(fraction: number): void;
}

async function seekVideo(video: HTMLVideoElement, sourceTime: number, signal: AbortSignal) {
	if (video.readyState < 2) await waitForVideo(video, 'loadeddata', signal);
	const time = Math.max(0, Math.min(sourceTime / 1000, video.duration - 0.001));
	if (Math.abs(video.currentTime - time) > 0.0001) {
		video.currentTime = time;
		await waitForVideo(video, 'seeked', signal);
	}
}

/** Decoders and the retained raster surface live only for the selected shot. */
async function prepareShot(
	context: CanvasRenderingContext2D, request: MotionRenderRequest, index: number,
	host: MotionRenderHost, signal: AbortSignal, store: DisposableStore,
) {
	const { frame, videos } = request.scenes[index];
	const renderer = store.add(await CanvasRenderer.create(context, frame, request.settings, frame.scene.caption));
	const clips = new Map<string, HTMLVideoElement>();
	for (const source of videos) {
		signal.throwIfAborted();
		const blob = await host.load(source.sha256);
		signal.throwIfAborted();
		const video = document.createElement('video');
		video.muted = true;
		video.preload = 'auto';
		store.add(attachCanvasVideo(video, blob.slice(0, blob.size, source.mediaType), source.mediaType));
		clips.set(source.shapeId, video);
	}
	const versions = new Set(visibleMotionLayers(frame.children).flatMap(layer =>
		layer.kind === 'image' && !clips.has(layer.id) ? [layer.assetVersionId] : []));
	for (const source of request.images) {
		if (!versions.has(source.id)) continue;
		signal.throwIfAborted();
		const image = await createImageBitmap(await host.load(source.sha256));
		try {
			signal.throwIfAborted();
			renderer.setImage(source.id, image);
		} finally {
			image.close();
		}
	}
	return { index, renderer, clips };
}

/** Web export uses local browser codecs and the WebAssembly planner. */
export async function renderMotion(request: MotionRenderRequest, plan: MotionRenderPlan, host: MotionRenderHost, signal: AbortSignal): Promise<MotionOutput> {
	signal.throwIfAborted();
	const { format, frameRate, frames, sound } = plan;
	const film = new MotionTimeline(request.scenes.map(scene => scene.frame));
	const shapes = flattenCanvasShapes(film.shots.map(shot => shot.frame));
	const canvas = document.createElement('canvas');
	canvas.width = plan.width;
	canvas.height = plan.height;
	const context = canvas.getContext('2d', { willReadFrequently: format === 'gif' });
	if (!context) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
	const output = new MediaBuffer();
	const audioOutput = sound ? new MediaBuffer() : undefined;
	const dispose = async () => { await Promise.all([output.dispose(), audioOutput?.dispose()]); };
	using store = new DisposableStore();
	let current: Awaited<ReturnType<typeof prepareShot>> | undefined;
	let encoder: Awaited<ReturnType<typeof createMotionEncoder>> | undefined;
	let completed = false;
	try {
		encoder = format === 'mp4' ? await createMotionEncoder(canvas, output, frameRate) : undefined;
		const gif = format === 'gif' ? new MotionGif(context, shapes.map(shape => shape.fill), output, frameRate) : undefined;
		const audioWeight = audioOutput ? 0.1 : 0;
		const audio = audioOutput ? await encodeMotionAudio(request, film.shots, plan, host.load, audioOutput, signal, fraction => host.report(audioWeight * fraction)) : undefined;
		for (let index = 0; index < frames; index++) {
			signal.throwIfAborted();
			const { shot, sourceTime } = film.at(index * 1000 / frameRate)!;
			if (current?.index !== shot.index) {
				store.clear();
				current = await prepareShot(context, request, shot.index, host, signal, store);
			}
			const time = request.sourceTime ?? sourceTime;
			for (const [id, video] of current.clips) {
				await seekVideo(video, time, signal);
				current.renderer.setVideo(id, video);
			}
			signal.throwIfAborted();
			current.renderer.render(time, format === 'png' ? undefined : request.background || '#ffffff');
			if (gif) await gif.add(index);
			else if (encoder) await encoder.add(index);
			if (index % 5 === 0 || index === frames - 1) {
				host.report(audioWeight + (1 - audioWeight) * (index + 1) / frames);
				if (index < frames - 1) await timeout(0);
			}
		}
		signal.throwIfAborted();
		let stream;
		if (encoder) stream = await assembleMp4(host.layout, await encoder.finish(frames), audio, signal);
		else if (gif) stream = await gif.finish();
		else {
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
			if (!blob) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
			stream = byteSource(new Uint8Array(await blob.arrayBuffer()));
		}
		completed = true;
		return { ...stream, dispose };
	} finally {
		encoder?.dispose();
		if (!completed) await dispose();
	}
}
