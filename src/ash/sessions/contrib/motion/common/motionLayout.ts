import { scaleObject } from '../../canvasEditor/common/commands/documentCommands.js';
import { translateCanvasMotion, type CanvasSceneAnchor } from '../../canvasEditor/common/model/canvasDocument.js';
import { motionSizes, type MotionFrame, type MotionRatio } from './motion.js';

function placement(anchor: CanvasSceneAnchor | undefined, ratio: MotionRatio) {
	if (ratio === '16:9') return { x: 0, y: 0, scale: 1 };
	const { width, height } = motionSizes[ratio];
	if (!anchor) {
		const scale = width / 1280;
		return { x: 0, y: (height - 720 * scale) / 2, scale };
	}
	const scale = Math.min(width / 720, height / 1170) * anchor.scale;
	const x = width / 2 - anchor.x * scale;
	return {
		x: anchor.bleed ? Math.min(0, Math.max(x, width - 1280 * scale)) : x,
		y: anchor.at * height - anchor.y * scale,
		scale,
	};
}

/** A preset's source coordinate system must stay in sync with its anchors. */
export function canReframeMotion(frame: MotionFrame): boolean {
	return !frame.locked && (!frame.scene.portrait?.length || !frame.autoLayout && !frame.children.some(child => child.locked));
}

/** Transform from the current layout, preserving manual offsets, animations and newly inserted layers. */
export function reframeMotion(frame: MotionFrame, ratio: MotionRatio): MotionFrame {
	if (frame.scene.ratio === ratio || !canReframeMotion(frame)) return frame;
	const previous = frame.scene.ratio ?? '16:9';
	const scene = { ...frame.scene, ratio };
	const anchors = frame.scene.portrait;
	if (ratio === previous || !anchors?.length) return { ...frame, scene };
	const children = frame.children.map(child => {
		const anchor = anchors.find(item => item.id === child.id);
		const from = placement(anchor, previous), to = placement(anchor, ratio);
		const factor = to.scale / from.scale;
		const scaled = scaleObject(child, factor);
		const moved = { ...scaled, x: to.x + (child.x - from.x) * factor, y: to.y + (child.y - from.y) * factor };
		return scaled.motion ? { ...moved, motion: translateCanvasMotion(scaled.motion, scaled, moved) } : moved;
	});
	return { ...frame, ...motionSizes[ratio], scene, children };
}
