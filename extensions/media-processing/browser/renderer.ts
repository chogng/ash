import { localize } from '../../../sdk/builtin-editor/nls.js';
import {
	assembleMp4, byteSource, decodeCanvasSvg, flattenCanvasShapes, loadCanvasVectorGeometry, MediaBuffer,
	MotionRenderer, MotionTimeline, timeout, waitForVideo,
	type CanvasImageSource, type LayoutProvider, type MotionOutput, type MotionRenderPlan, type MotionRenderRequest,
} from '../../../sdk/builtin-editor/media.js';
import { encodeMotionAudio } from './motionAudio.js';
import { createMotionEncoder, MotionGif } from './motionEncoder.js';

export interface MotionRenderHost {
	load(hash: string): Promise<Blob>;
	readonly layout: LayoutProvider;
	report(fraction: number): void;
}

async function imageSources(request: MotionRenderRequest, load: MotionRenderHost['load'], signal: AbortSignal) {
	const images = new Map<string, CanvasImageSource>();
	for (const image of request.images) {
		signal.throwIfAborted();
		const blob = await load(image.sha256);
		const url = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(blob.slice(0, blob.size, image.mediaType));
		});
		images.set(image.id, { url, width: image.width, height: image.height });
	}
	return images;
}

/** Preserve the artwork's crop, filters and transform by replacing only the image payload. */
async function captureVideoFrame(video: HTMLVideoElement, image: SVGImageElement, sourceTime: number, signal: AbortSignal) {
	if (video.readyState < 2) await waitForVideo(video, 'loadeddata', signal);
	const time = Math.max(0, Math.min(sourceTime / 1000, video.duration - 0.001));
	if (Math.abs(video.currentTime - time) > 0.0001) {
		video.currentTime = time;
		await waitForVideo(video, 'seeked', signal);
	}
	const canvas = document.createElement('canvas');
	canvas.width = image.width.baseVal.value;
	canvas.height = image.height.baseVal.value;
	const context = canvas.getContext('2d');
	if (!context) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
	context.drawImage(video, 0, 0, canvas.width, canvas.height);
	image.setAttribute('href', canvas.toDataURL('image/jpeg', 0.96));
}

/** Web export uses local browser codecs and the WebAssembly planner. */
export async function renderMotion(request: MotionRenderRequest, plan: MotionRenderPlan, host: MotionRenderHost, signal: AbortSignal): Promise<MotionOutput> {
	signal.throwIfAborted();
	const { format, frameRate, frames, sound } = plan;
	const film = new MotionTimeline(request.scenes.map(scene => scene.frame));
	const shapes = flattenCanvasShapes(film.shots.map(shot => shot.frame));
	if (shapes.some(shape => shape.kind === 'group' && shape.booleanOperation)) await loadCanvasVectorGeometry();
	await document.fonts.ready;
	signal.throwIfAborted();
	const images = await imageSources(request, host.load, signal);
	const canvas = document.createElement('canvas');
	canvas.width = plan.width;
	canvas.height = plan.height;
	const context = canvas.getContext('2d', { willReadFrequently: format === 'gif' });
	if (!context) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
	const image = document.createElement('img');
	const serializer = new XMLSerializer();
	const output = new MediaBuffer();
	const audioOutput = sound ? new MediaBuffer() : undefined;
	const dispose = async () => { await Promise.all([output.dispose(), audioOutput?.dispose()]); };
	let renderer: MotionRenderer | undefined;
	const videos: { video: HTMLVideoElement; image: SVGImageElement; }[] = [];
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
			if (renderer?.frame !== shot.frame) {
				renderer?.dispose();
				videos.length = 0;
				renderer = new MotionRenderer(document, shot.frame, request.settings, images);
				renderer.element.setAttribute('width', String(plan.width));
				renderer.element.setAttribute('height', String(plan.height));
				for (const source of request.scenes[shot.index].videos) {
					const blob = await host.load(source.sha256);
					signal.throwIfAborted();
					const attached = renderer.attachVideo(source.shapeId, blob.slice(0, blob.size, source.mediaType), source.mediaType);
					if (attached) videos.push(attached);
				}
			}
			const time = request.sourceTime ?? sourceTime;
			renderer.sample(time);
			for (const layer of videos) await captureVideoFrame(layer.video, layer.image, time, signal);
			await decodeCanvasSvg(image, serializer.serializeToString(renderer.element));
			signal.throwIfAborted();
			context.clearRect(0, 0, plan.width, plan.height);
			if (format !== 'png') {
				context.fillStyle = request.background || '#ffffff';
				context.fillRect(0, 0, plan.width, plan.height);
			}
			context.drawImage(image, 0, 0, plan.width, plan.height);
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
		renderer?.dispose();
		encoder?.dispose();
		if (!completed) await dispose();
	}
}
