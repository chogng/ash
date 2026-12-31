import { getCanvasVectorContours, ensureCanvasVectorGeometry } from './canvasVectorGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasEffects } from '../../common/model/canvasEffects.js';
import { canvasPathData, canvasPathFillContours, type CanvasPath } from '../../common/model/canvasVector.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours } from '../../common/model/canvasVectorStroke.js';

/** Resolve editor-specific networks and arrowheads once in local coordinates. */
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

/** Project only drawable state. Both hosts resolve paths before crossing the Rust boundary. */
export async function resolveCanvasScene(root: CanvasShape): Promise<object> {
	await ensureCanvasVectorGeometry([root]);
	return layer(root);
}
