// Keep worker startup synchronous. Importing canvasGeometry would await Canvas WASM before the first RPC listener is installed.
import { cubicBezierPoint } from '../../canvasEditor/common/canvasBezier.js';
import type { CanvasMotionCue } from '../../canvasEditor/common/model/canvasDocument.js';

type Curve = Exclude<CanvasMotionCue['easing'], 'linear' | undefined>;
const controls: Record<Curve, number[]> = {
	ease: [.25, .1, .25, 1], 'ease-in': [.42, 0, 1, 1], 'ease-out': [0, 0, .58, 1], 'ease-in-out': [.42, 0, .58, 1],
};

/** Sample CSS curves parametrically. DrawingML uses 100000 time units per effect. */
export function sampleCurve([x1, y1, x2, y2]: number[]) {
	return Array.from({ length: 33 }, (_, i) => {
		const point = cubicBezierPoint({ x: 0, y: 0 }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x: 1, y: 1 }, i / 32);
		return { tm: Math.round(point.x * 100000), progress: point.y };
	});
}

export const slideCurves = new Map((Object.keys(controls) as Curve[]).map(name => [name, sampleCurve(controls[name])] as const));
