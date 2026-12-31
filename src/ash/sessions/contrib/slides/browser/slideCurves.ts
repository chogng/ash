import { Lazy } from '../../../../base/common/lazy.js';
import { canvasRuntime } from '../../canvasEditor/common/engine/canvasRuntime.js';
import type { CanvasMotionCue } from '../../canvasEditor/common/model/canvasDocument.js';

type Curve = Exclude<CanvasMotionCue['easing'], 'linear' | undefined>;
const controls: Record<Curve, number[]> = {
	ease: [.25, .1, .25, 1], 'ease-in': [.42, 0, 1, 1], 'ease-out': [0, 0, .58, 1], 'ease-in-out': [.42, 0, .58, 1],
};

/** Sample CSS curves parametrically. DrawingML uses 100000 time units per effect. */
export function sampleCurve([x1, y1, x2, y2]: number[]) {
	const times = Float64Array.from({ length: 33 }, (_, i) => i / 32);
	const points = canvasRuntime().cubicSamples(Float64Array.of(0, 0, x1, y1, x2, y2, 1, 1), times);
	return Array.from(times, (_, i) => ({ tm: Math.round(points[i * 2] * 100000), progress: points[i * 2 + 1] }));
}

export const slideCurves = new Lazy(() => new Map((Object.keys(controls) as Curve[]).map(name => [name, sampleCurve(controls[name])] as const)));
export type SlideCurveTable = (readonly [Curve, ReturnType<typeof sampleCurve>])[];
