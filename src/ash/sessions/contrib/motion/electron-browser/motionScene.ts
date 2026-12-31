import { getCanvasVectorContours, loadCanvasVectorGeometry } from '../../canvasEditor/browser/rendering/canvasVectorGeometry.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasEffects } from '../../canvasEditor/common/model/canvasEffects.js';
import { canvasPathData, canvasPathFillContours, type CanvasPath } from '../../canvasEditor/common/model/canvasVector.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours } from '../../canvasEditor/common/model/canvasVectorStroke.js';
import { visibleMotionLayers } from '../common/motion.js';
import type { MotionRenderRequest } from '../common/motionRender.js';

/** Resolve editor-specific networks and arrowheads once in local coordinates.
 * The plugin samples transforms, crops and draws these curves at output resolution. */
function contours(shape: CanvasPath) {
	const bounds = { x: 0, y: 0, width: shape.width, height: shape.height };
	const fills = canvasPathFillContours(shape);
	const paths: object[] = [...new Set(fills.map(contour => contour.fill))].map(fill => ({
		d: canvasPathData(fills.filter(contour => contour.fill === fill), bounds), fill, fillRule: shape.fillRule,
	}));
	if (shape.strokeWidth) {
		const variable = canvasVariableStrokeContours(shape);
		const stroke = shape.stroke ?? shape.fill;
		if (!variable.length) {
			for (const layer of canvasStrokeLayers(shape)) {
				paths.push({
					d: canvasPathData(layer.contours, bounds), fill: 'none', stroke, strokeWidth: layer.width,
					cap: shape.strokeCap, join: shape.strokeJoin, dash: shape.dashArray?.join(' ')
				});
			}
		}
		const ends = [...variable, ...canvasEndpointContours(shape)];
		if (ends.length) paths.push({ d: canvasPathData(ends, bounds), fill: stroke });
	}
	return paths;
}

function layer(shape: CanvasShape): object {
	const { id, kind, x, y, width, height, rotation, opacity, fill, fills, blendMode, motion } = shape;
	const base = {
		id, kind, x, y, width, height, rotation, opacity, fill, fills, blendMode, effects: canvasEffects(shape).filter(effect => effect.visible !== false),
		motion: motion && { duration: motion.duration, loop: motion.loop, keyframes: motion.keyframes }
	};
	switch (shape.kind) {
		case 'path': return { ...base, paths: contours(shape) };
		case 'rectangle': case 'ellipse': return base;
		case 'image': return { ...base, assetVersionId: shape.assetVersionId, crop: shape.crop };
		case 'text': {
			const { text, fontSize, fontStyle, fontFamily, fontWeight, lineHeight, lineHeightUnit, letterSpacing, letterSpacingUnit, textAlign, textVerticalAlign, textTruncate, textAutoResize, maxLines, textCase, textDecoration, paragraphSpacing } = shape;
			const textRuns = shape.textRuns?.map(({ start, end, style }) => {
				const { fontFamily, fontSize, fontStyle, fontWeight, fill, letterSpacing, letterSpacingUnit, textCase, textDecoration } = style;
				return { start, end, style: { fontFamily, fontSize, fontStyle, fontWeight, fill, letterSpacing, letterSpacingUnit, textCase, textDecoration } };
			});
			return { ...base, text, fontSize, fontStyle, fontFamily, fontWeight, lineHeight, lineHeightUnit, letterSpacing, letterSpacingUnit, textAlign, textVerticalAlign, textTruncate, textAutoResize, maxLines, textCase, textDecoration, paragraphSpacing, textRuns };
		}
		case 'frame': return { ...base, clip: shape.clip, children: children(shape.children) };
		case 'group': {
			if (shape.booleanOperation) {
				const d = canvasPathData(getCanvasVectorContours(shape), { x: 0, y: 0, width, height });
				return { ...base, kind: 'path', paths: [{ d }] };
			}
			return { ...base, contentWidth: shape.contentWidth, contentHeight: shape.contentHeight, children: children(shape.children) };
		}
	}
}

function children(shapes: readonly CanvasShape[]) {
	return shapes.filter(shape => shape.visible !== false && (shape.opacity !== 0 || shape.motion)).map(layer);
}

/** Project only drawable state. Comments, links, file names and other editor metadata stay local. */
export async function nativeMotionScene(request: MotionRenderRequest) {
	const shapes = request.scenes.map(({ frame }) => visibleMotionLayers(frame.children));
	if (shapes.some(layers => layers.some(shape => shape.kind === 'group' && shape.booleanOperation))) await loadCanvasVectorGeometry();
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
			frame: layer(frame), timing: { duration, sourceStart, sourceDuration, caption },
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
