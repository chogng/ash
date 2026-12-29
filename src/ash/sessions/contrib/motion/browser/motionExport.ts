import { mainWindow } from '../../../../base/browser/window.js';
import type { IAction } from '../../../../base/common/actions.js';
import { timeout } from '../../../../base/common/async.js';
import { localize } from '../../../../nls.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { loadCanvasVectorGeometry } from '../../canvasEditor/browser/rendering/canvasVectorGeometry.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasDocument.js';
import { MotionTimeline, motionFps, motionVideos } from '../common/motion.js';
import { encodeMotionAudio } from './motionAudio.js';
import { createMotionEncoder, gifFps, MotionGif } from './motionEncoder.js';
import { MotionRenderer } from './motionRenderer.js';

interface MotionExportScope {
	readonly frameId?: string;
	readonly time?: number;
	readonly isCurrent?: () => boolean;
}

type Format = 'mp4' | 'gif' | 'png';

export function motionExportActions(copy: CanvasWorkingCopy, scope: MotionExportScope = {}): readonly IAction[] {
	const timeline = new MotionTimeline(copy.model.value.shapes);
	if (!timeline.duration) return [];
	const video = timeline.shots.some(({ frame }) => (!scope.frameId || scope.frameId === frame.id) && motionVideos(frame, copy.model.value.assets).length > 0);
	const action = (extension: Format, label: string, sound = false): IAction => ({
		id: 'sessions.motion.export.' + extension + (sound ? '.audio' : ''), label, tooltip: '',
		get enabled() { return !copy.isDisposed && !copy.isBusy && scope.isCurrent?.() !== false; },
		run() {
			if (!this.enabled) return;
			const snapshot = copy.model.value;
			const name = copy.name.replace(/[\\/:*?"<>|]/gu, '-').slice(0, 100) || 'motion';
			const suffix = scope.frameId ? '-' + (new MotionTimeline(snapshot.shapes).shots.findIndex(shot => shot.frame.id === scope.frameId) + 1) : '';
			return copy.exportDocument({
				title: label, extension, filename: name + suffix + '.' + extension,
				isCurrent: () => snapshot === copy.model.value && scope.isCurrent?.() !== false,
				generate: (signal, report) => renderMotion(copy, scope, extension, signal, report, sound),
			});
		},
	});
	return [
		...(video ? [action('mp4', localize('sessions.motion.soundMp4', 'Export MP4 with original audio'), true)] : []),
		action('mp4', video ? localize('sessions.motion.silentMp4', 'Export MP4 without audio') : localize('sessions.motion.mp4', 'Export MP4')),
		action('gif', localize('sessions.motion.gif', 'Export animated GIF')),
		action('png', scope.time === undefined ? localize('sessions.motion.coverPng', 'Export cover as PNG') : localize('sessions.motion.png', 'Export current frame as PNG')),
	];
}

/** Offline frame stepping is independent of redraw speed, playback state and the editor's viewport. */
export async function renderMotion(copy: CanvasWorkingCopy, scope: MotionExportScope, format: Format, signal: AbortSignal, report: (progress: number) => void, sound = false): Promise<Uint8Array> {
	const snapshot = copy.model.value;
	const film = new MotionTimeline(snapshot.shapes);
	const selected = scope.frameId ? film.shots.find(shot => shot.frame.id === scope.frameId) : undefined;
	if (!film.duration || scope.frameId && !selected) throw new Error(localize('sessions.motion.missing', 'The scene is no longer available.'));
	const start = selected?.start ?? 0;
	const duration = selected?.frame.scene.duration ?? film.duration;
	const rate = format === 'gif' ? gifFps : motionFps;
	const count = format === 'png' ? 1 : Math.ceil(duration * rate / 1000);
	const shapes = flattenCanvasShapes(selected ? [selected.frame] : film.shots.map(shot => shot.frame));
	const owner = mainWindow.document;
	signal.throwIfAborted();
	if (shapes.some(shape => shape.kind === 'group' && shape.booleanOperation)) await loadCanvasVectorGeometry();
	await owner.fonts.ready;
	signal.throwIfAborted();
	const images = copy.getEmbeddedImageSources(snapshot);
	const canvas = owner.createElement('canvas');
	const limit = format === 'gif' ? 512 : format === 'mp4' ? 1920 : 4096;
	const maxPixels = format === 'mp4' ? 1920 * 1080 : limit ** 2;
	const scale = Math.min(1, limit / Math.max(film.width, film.height), Math.sqrt(maxPixels / (film.width * film.height)));
	const dimension = (value: number) => format === 'mp4' ? Math.max(2, 2 * Math.floor(value * scale / 2)) : Math.max(1, Math.round(value * scale));
	canvas.width = dimension(film.width);
	canvas.height = dimension(film.height);
	const context = canvas.getContext('2d', { willReadFrequently: format === 'gif' });
	if (!context) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
	const image = owner.createElement('img');
	const serializer = new mainWindow.XMLSerializer();
	const encoder = format === 'mp4' ? await createMotionEncoder(canvas) : undefined;
	const gif = format === 'gif' ? new MotionGif(context, shapes.map(shape => shape.fill)) : undefined;
	let renderer: MotionRenderer | undefined;
	try {
		const audioWeight = sound && encoder ? 0.1 : 0;
		const audio = audioWeight ? await encodeMotionAudio(copy, selected ? [selected] : film.shots, count, signal, fraction => report(audioWeight * fraction)) : undefined;
		for (let index = 0; index < count; index++) {
			signal.throwIfAborted();
			const time = format === 'png' ? scope.time ?? start : start + index * 1000 / rate;
			const { shot, sourceTime } = film.at(time)!;
			if (renderer?.frame !== shot.frame) {
				renderer?.dispose();
				renderer = new MotionRenderer(owner, shot.frame, film, images);
				renderer.element.setAttribute('width', String(canvas.width));
				renderer.element.setAttribute('height', String(canvas.height));
				renderer.attachVideos(copy, 'export');
			}
			renderer.sample(sourceTime);
			if (renderer.hasVideo) await renderer.captureVideoFrames(sourceTime, signal);
			// Like canvasRaster, a self-contained data URL keeps foreignObject text readable on the canvas.
			image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(serializer.serializeToString(renderer.element));
			await image.decode();
			signal.throwIfAborted();
			context.clearRect(0, 0, canvas.width, canvas.height);
			if (format !== 'png') {
				context.fillStyle = snapshot.background || '#ffffff';
				context.fillRect(0, 0, canvas.width, canvas.height);
			}
			context.drawImage(image, 0, 0, canvas.width, canvas.height);
			if (gif) gif.add(index);
			else if (encoder) await encoder.add(index);
			if (index % 5 === 0 || index === count - 1) {
				report(audioWeight + (1 - audioWeight) * (index + 1) / count);
				if (index < count - 1) await timeout(0);
			}
		}
		signal.throwIfAborted();
		if (encoder) return await encoder.finish(count, audio);
		if (gif) return gif.finish();
		const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
		if (!blob) throw new Error(localize('sessions.motion.noCanvas', 'Unable to render a video frame.'));
		return new Uint8Array(await blob.arrayBuffer());
	} finally {
		renderer?.dispose();
		encoder?.dispose();
	}
}
