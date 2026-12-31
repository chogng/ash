import { resolveCanvasScene } from '../../canvasEditor/browser/rendering/canvasScene.js';
import { visibleMotionLayers } from '../common/motion.js';
import type { MotionRenderRequest } from '../common/motionRender.js';

/** Project only drawable state. Comments, links, file names and other editor metadata stay local. */
export async function nativeMotionScene(request: MotionRenderRequest) {
	const shapes = request.scenes.map(({ frame }) => visibleMotionLayers(frame.children));
	const frames = await Promise.all(request.scenes.map(scene => resolveCanvasScene(scene.frame)));
	const versions = new Map(request.images.map(image => [image.id, image]));
	const assets = new Set<string>();
	const images = new Map<string, { id: string; sha256: string; }>();
	const scenes = request.scenes.map(({ frame, videos }, index) => {
		const layers = new Map(shapes[index].map(shape => [shape.id, shape]));
		const { duration, sourceStart, sourceDuration, caption } = frame.scene;
		const clips = new Set(videos.map(video => video.shapeId));
		for (const shape of layers.values()) {
			if (shape.kind !== 'image' || clips.has(shape.id)) continue;
			const { id, sha256 } = versions.get(shape.assetVersionId)!;
			images.set(id, { id, sha256 });
			assets.add(sha256);
		}
		return {
			frame: frames[index], timing: { duration, sourceStart, sourceDuration, caption },
			videos: videos.map(({ shapeId, sha256, mediaType }) => {
				const shape = layers.get(shapeId);
				if (shape?.kind !== 'image') throw new Error('Missing video layer');
				const { width, height } = versions.get(shape.assetVersionId)!;
				assets.add(sha256);
				return { shapeId, sha256, mediaType, width, height };
			}),
		};
	});
	const { settings, background, sourceTime } = request;
	return { assets, manifest: JSON.stringify({ settings, background, sourceTime, scenes, images: [...images.values()] }) };
}
