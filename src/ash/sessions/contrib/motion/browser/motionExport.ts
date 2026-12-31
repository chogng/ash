import { localize } from '../../../../nls.js';
import type { ArtifactExportFormat } from '../../artifact/browser/artifactExport.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { canvasSvgExport } from '../../canvasEditor/browser/controller/canvasFileActions.js';
import type { CanvasAssetVersion, CanvasVideoSource } from '../../canvasEditor/common/model/canvasDocument.js';
import { flattenCanvasShapes, getCanvasImage } from '../../canvasEditor/common/model/canvasShapes.js';
import { MotionTimeline, motionVideos } from '../common/motion.js';
import { IMotionExportService, type MotionFormat, type MotionRenderRequest } from '../common/motionRender.js';
import type { MotionEditor } from './motionEditor.js';

interface MotionExportScope {
	readonly frameId?: string;
	readonly time?: number;
	readonly isCurrent?: () => boolean;
}

export function motionExports(copy: CanvasWorkingCopy, player?: MotionEditor): readonly ArtifactExportFormat[] {
	const timeline = new MotionTimeline(copy.model.value.shapes);
	const common = [canvasSvgExport(copy)];
	if (!timeline.duration) return common;
	const video = timeline.shots.some(({ frame }) => motionVideos(frame, copy.model.value.assets).length > 0);
	const action = (extension: MotionFormat, name: string, target: 'film' | 'scene' | 'frame' = 'film', sound = false): ArtifactExportFormat => {
		const scene = target === 'scene';
		const label = scene ? localize('sessions.motion.exportSceneFormat', 'Current scene · {0}', name) : name;
		return {
			id: 'sessions.motion.export.' + (target === 'film' ? '' : target + '.') + extension + (sound ? '.audio' : ''), label,
			onDidChange: scene && sound ? player?.onDidChangeShot : undefined,
			get enabled() {
				if (copy.isDisposed || copy.isBusy) return false;
				if (!scene || !sound) return true;
				const frame = player?.currentFrame;
				return !!frame && motionVideos(frame, copy.model.value.assets).length > 0;
			},
			run() {
				const position = player?.captureExport();
				if (target !== 'film' && !position) return;
				const scope = { frameId: scene ? position?.frameId : undefined, time: target === 'frame' ? position?.time : undefined, isCurrent: position?.isCurrent };
				const snapshot = copy.model.value;
				const name = copy.name.replace(/[\\/:*?"<>|]/gu, '-').slice(0, 100) || 'motion';
				const suffix = scope.frameId ? '-' + (new MotionTimeline(snapshot.shapes).shots.findIndex(shot => shot.frame.id === scope.frameId) + 1) : '';
				return copy.exportDocument({
					title: label, extension, filename: name + suffix + '.' + extension,
					isCurrent: () => snapshot === copy.model.value && scope.isCurrent?.() !== false,
					generate: (signal, report, services) => {
						const { request, read } = captureMotion(copy, scope, extension, sound);
						return services.invokeFunction(accessor => accessor.get(IMotionExportService).render(request, read, signal, report));
					},
				});
			},
		};
	};
	const movies = (target: 'film' | 'scene') => [
		...(video ? [action('mp4', localize('sessions.motion.soundMp4', 'Export MP4 with original audio'), target, true)] : []),
		action('mp4', video ? localize('sessions.motion.silentMp4', 'Export MP4 without audio') : localize('sessions.motion.mp4', 'Export MP4'), target),
		action('gif', localize('sessions.motion.gif', 'Export animated GIF'), target),
	];
	return [
		...movies('film'),
		...(player ? [action('png', localize('sessions.motion.png', 'Export current frame as PNG'), 'frame'), ...movies('scene')] : []),
		action('png', localize('sessions.motion.coverPng', 'Export cover as PNG')),
		...common,
	];
}

/** Bind media reads to the versions present in this snapshot. Never resolve caller-supplied paths. */
function captureMotion(copy: CanvasWorkingCopy, scope: MotionExportScope, format: MotionFormat, sound: boolean) {
	const snapshot = copy.model.value;
	const film = new MotionTimeline(snapshot.shapes);
	const still = format === 'png' ? film.at(scope.time ?? 0) : undefined;
	const shots = still ? [still.shot] : scope.frameId ? film.shots.filter(shot => shot.frame.id === scope.frameId) : film.shots;
	if (!shots.length) throw new Error(localize('sessions.motion.missing', 'The scene is no longer available.'));
	const media = new Map<string, CanvasAssetVersion | CanvasVideoSource>();
	const images = new Map<string, MotionRenderRequest['images'][number]>();
	const scenes = shots.map(({ frame }) => {
		for (const shape of flattenCanvasShapes([frame])) {
			if (shape.kind !== 'image' || images.has(shape.assetVersionId)) continue;
			const { version } = getCanvasImage(snapshot, shape)!;
			const { id, width, height, sha256, mediaType } = version;
			images.set(id, { id, width, height, sha256, mediaType });
			media.set(sha256, version);
		}
		const videos = motionVideos(frame, snapshot.assets).map(({ shape, source }) => {
			media.set(source.sha256, source);
			return { shapeId: shape.id, sha256: source.sha256, mediaType: source.mediaType };
		});
		return { frame, videos };
	});
	const request: MotionRenderRequest = {
		settings: { format, sound, width: film.width, height: film.height, duration: shots.reduce((ms, shot) => ms + shot.frame.scene.duration, 0) },
		background: snapshot.background, sourceTime: still?.sourceTime, scenes, images: [...images.values()],
	};
	return {
		request,
		async read(digest: string) {
			const source = media.get(digest);
			if (!source) throw new Error('Unknown Motion media reference');
			return copy.mediaSource(source);
		},
	};
}
