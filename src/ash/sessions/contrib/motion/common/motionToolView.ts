import { localize } from '../../../../nls.js';
import type { CanvasDocument, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { isMotionFrame, MotionTimeline, type MotionFrame } from './motion.js';

function layerInfo(layer: CanvasShape) {
	const { id, name, kind, x, y, width, height, rotation, visible, locked, opacity, fill, motion } = layer;
	return {
		id, name, kind, x, y, width, height, rotation, visible, locked, opacity, fill,
		...(layer.kind === 'text' && { text: layer.text, font: layer.fontSize, fontFamily: layer.fontFamily }),
		...(layer.kind === 'image' && { assetId: layer.assetId, assetVersionId: layer.assetVersionId }),
		...((layer.kind === 'group' || layer.kind === 'frame') && { childCount: layer.children.length }),
		...(motion && { motion: { duration: motion.duration, repeat: motion.loop, keyframeCount: motion.keyframes.length } }),
	};
}

function sceneInfo(frame: MotionFrame, index: number) {
	const { chart, portrait: _anchors, ...timing } = frame.scene;
	return {
		id: frame.id, name: frame.name, position: index + 1, ...timing,
		visible: frame.visible !== false && frame.opacity !== 0, locked: frame.locked, fill: frame.fill,
		...(chart && { chart: { kind: chart.kind, headline: chart.headline, link: chart.link } }),
		texts: flattenCanvasShapes(frame.children).flatMap(layer => layer.kind === 'text'
			? [{ id: layer.id, text: layer.text, visible: layer.visible, locked: layer.locked }] : []),
	};
}

/** Large vector scenes remain addressable without sending every control point and keyframe on each read. */
export function motionToolView(document: CanvasDocument) {
	const scenes = document.shapes.filter(isMotionFrame);
	if (!scenes.length) return undefined;
	return {
		format: 'ash-motion-json',
		inspect(objectId?: string): string {
			if (objectId === undefined) {
				const { width, height, duration } = new MotionTimeline(scenes);
				const otherRoots = document.shapes.filter(shape => !isMotionFrame(shape)).map(layerInfo);
				return JSON.stringify({ width, height, duration, scenes: scenes.map(sceneInfo), otherRoots });
			}
			const layer = flattenCanvasShapes(document.shapes).find(shape => shape.id === objectId);
			if (!layer) throw new Error(localize('sessions.motion.missingLayer', 'The layer is no longer available. Read the film again.'));
			const motion = layer.motion;
			return JSON.stringify({
				...layerInfo(layer),
				...(motion && { motion: { duration: motion.duration, repeat: motion.loop, keyframes: motion.keyframes } }),
				...(layer.kind === 'frame' && { clip: layer.clip, scene: layer.scene }),
				...(layer.kind === 'group' && { contentWidth: layer.contentWidth, contentHeight: layer.contentHeight }),
				...((layer.kind === 'frame' || layer.kind === 'group') && { children: layer.children.map(layerInfo) }),
			});
		},
	};
}
