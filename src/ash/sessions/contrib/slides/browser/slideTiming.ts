import type { PptxAnimation, PptxLayer } from './pptxWorker.js';
import { motionCue, scrollDistance, type AnimatedShape } from '../common/slideAnimation.js';
import { cubicBezierPoint } from '../../canvasEditor/common/canvasGeometry.js';
import type { CanvasMotionCue } from '../../canvasEditor/common/model/canvasDocument.js';

type Curve = Exclude<CanvasMotionCue['easing'], 'linear' | undefined>;
const controls: Record<Curve, number[]> = {
	ease: [.25, .1, .25, 1], 'ease-in': [.42, 0, 1, 1], 'ease-out': [0, 0, .58, 1], 'ease-in-out': [.42, 0, .58, 1],
};

/** Sample CSS curves parametrically. DrawingML uses 100000 time units per effect. */
function sampleCurve([x1, y1, x2, y2]: number[]) {
	return Array.from({ length: 33 }, (_, i) => {
		const point = cubicBezierPoint({ x: 0, y: 0 }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x: 1, y: 1 }, i / 32);
		return { tm: Math.round(point.x * 100000), progress: point.y };
	});
}

export const slideCurves = new Map((Object.keys(controls) as Curve[]).map(name => [name, sampleCurve(controls[name])] as const));
const defaults = { exit: [.45, 0, .85, .6], pop: [.34, 1.56, .64, 1], entrance: [.2, .7, .2, 1] };
const defaultCurves = new Map(Object.values(defaults).map(points => [points, sampleCurve(points)]));

export function slideEasing(cue: CanvasMotionCue) {
	if (cue.easing) return cue.easing;
	if (cue.effect === 'move' || cue.effect === 'scroll') return 'ease-in-out';
	return cue.exit ? defaults.exit : cue.effect === 'pop' ? defaults.pop : defaults.entrance;
}

export interface LayerMotion {
	readonly shape: AnimatedShape;
	readonly click: number;
	readonly offset: number;
	readonly center?: { x: number; y: number; };
	readonly scale: number;
	readonly index: number;
	readonly cover: boolean;
}

function progressAt(item: LayerMotion, click: number, time: number) {
	const cue = motionCue(item.shape);
	const fraction = click === item.click ? Math.min(1, Math.max(0, (time - item.offset) / item.shape.motion.duration)) : Number(click > item.click);
	const easing = slideEasing(cue);
	if (easing === 'linear') return fraction;
	const samples = typeof easing === 'string' ? slideCurves.get(easing)! : defaultCurves.get(easing)!;
	const tm = fraction * 100000;
	const i = samples.findIndex((point, index) => index > 0 && point.tm >= tm);
	const a = samples[i - 1], b = samples[i];
	return a.progress + (b.progress - a.progress) * (tm - a.tm) / (b.tm - a.tm);
}

/** PowerPoint rotates each layer about its own center. Move that center along the group orbit,
 * including the portion of the scroll already played at each sample. */
export function composeGroupMotion(animations: PptxAnimation[], items: LayerMotion[], layer: PptxLayer, page: { width: number; height: number; }) {
	const box = layer.args[1];
	if (!box || !items.some(item => item.center)) return;
	const scroll = items.find(item => !item.center);
	const angle = (scroll?.shape.rotation ?? 0) * Math.PI / 180;
	const distance = scroll ? scrollDistance(scroll.shape) * (motionCue(scroll.shape).scroll ?? 100) / 100 * scroll.scale : 0;
	const dx = Math.sin(angle) * distance, dy = -Math.cos(angle) * distance;
	const sample = (item: LayerMotion, at: (progress: number, time: number) => number[]) => Array.from({ length: 65 }, (_, i) => {
		const time = item.offset + item.shape.motion.duration * i / 64;
		return { tm: Math.round(i * 100000 / 64), values: at(progressAt(item, item.click, time), time) };
	});
	let scrollPoints = scroll && sample(scroll, p => [dx * p / page.width, dy * p / page.height]);
	for (const item of items) {
		if (!item.center) continue;
		const { shape, center, index, cover } = item;
		const cue = motionCue(shape);
		const spin = animations[index].emphasis === 'spin';
		const x = (box.x ?? 0) + (box.width ?? 0) / 2 - center.x;
		const y = (box.y ?? 0) + (box.height ?? 0) / 2 - center.y;
		const frames = shape.motion.keyframes;
		const rotation = (p: number) => {
			const i = frames.findIndex((frame, index) => index > 0 && frame.offset >= p);
			const a = frames[i - 1], b = frames[i];
			return a.rotation - shape.rotation + (b.rotation - a.rotation) * (p - a.offset) / (b.offset - a.offset);
		};
		const points = sample(item, (p, time) => {
			const scrolled = scroll ? progressAt(scroll, item.click, time) : 0;
			const u = x + dx * scrolled, v = y + dy * scrolled;
			const degrees = spin ? rotation(p) : 0;
			const radians = degrees * Math.PI / 180;
			const k = spin ? 1 : 1 - (cue.effect === 'pop' ? .5 : .2) * (cue.exit ? p : 1 - p);
			const cos = k * Math.cos(radians), sin = k * Math.sin(radians);
			return [((cos - 1) * u - sin * v) / page.width, (sin * u + (cos - 1) * v) / page.height,
			...(spin ? [(box.rotation ?? 0) + degrees] : [k, k])];
		});
		animations[index] = {
			...animations[index], ...(spin ? {} : cue.exit ? { exit: 'zoomOut' } : { entrance: 'zoomIn' }),
			transform: { points, cover }, timingCurve: 'linear', additiveMotion: !!scroll && scroll.index < index
		};
		// After the group stops rotating, the rest of the scroll follows its final local axis.
		if (spin && scroll && scrollPoints) {
			const end = progressAt(scroll, item.click, item.offset + shape.motion.duration);
			const r = rotation(1) * Math.PI / 180;
			scrollPoints = sample(scroll, p => {
				const rest = Math.max(0, p - end);
				return [(dx * p + ((Math.cos(r) - 1) * dx - Math.sin(r) * dy) * rest) / page.width,
				(dy * p + (Math.sin(r) * dx + (Math.cos(r) - 1) * dy) * rest) / page.height];
			});
		}
	}
	if (scroll && scrollPoints) animations[scroll.index] = { ...animations[scroll.index], transform: { points: scrollPoints }, additiveMotion: true };
}
