import type { PptxAnimation, PptxLayer } from './pptxWorker.js';
import { motionCue, type AnimatedShape } from '../common/slideAnimation.js';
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
	readonly order: number;
	readonly offset: number;
	readonly center?: { x: number; y: number; };
	readonly distance: number;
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

function layerTransform(item: LayerMotion, spin: boolean, p: number) {
	const { shape } = item;
	const cue = motionCue(shape);
	if (!item.center) {
		const angle = shape.rotation * Math.PI / 180;
		const distance = item.distance * p;
		return { dx: Math.sin(angle) * distance, dy: -Math.cos(angle) * distance, degrees: 0, scale: 1 };
	}
	let degrees = 0, scale = 1;
	if (spin) {
		const frames = shape.motion.keyframes;
		const i = frames.findIndex((frame, index) => index > 0 && frame.offset >= p);
		const a = frames[i - 1], b = frames[i];
		degrees = a.rotation - shape.rotation + (b.rotation - a.rotation) * (p - a.offset) / (b.offset - a.offset);
	} else {
		scale -= (cue.effect === 'pop' ? .5 : .2) * (cue.exit ? p : 1 - p);
	}
	return { dx: 0, dy: 0, degrees, scale };
}

/** Apply child transforms before their ancestors, regardless of click or paint order. */
export function composeGroupMotion(animations: PptxAnimation[], items: LayerMotion[], layer: PptxLayer, page: { width: number; height: number; }) {
	const box = layer.args[1];
	if (!box || !items.some(item => item.center)) return;
	const x = (box.x ?? 0) + (box.width ?? 0) / 2;
	const y = (box.y ?? 0) + (box.height ?? 0) / 2;
	const end = (item: LayerMotion) => item.offset + item.shape.motion.duration;
	const byEnd = [...items].sort((a, b) => a.click - b.click || end(a) - end(b));
	const chain: LayerMotion[] = [];
	// Each track adds the difference between two successive compositions. Include earlier
	// finishing effects first so their contributions can hold when their PowerPoint tracks end.
	for (const item of byEnd) {
		chain.push(item);
		chain.sort((a, b) => b.order - a.order);
		const { shape, index, cover } = item;
		const spin = animations[index].emphasis === 'spin';
		const points = Array.from({ length: 65 }, (_, i) => {
			const time = item.offset + shape.motion.duration * i / 64;
			let px = x, py = y, dx = 0, dy = 0;
			const values: number[] = [];
			for (const part of chain) {
				if (part.click === item.click && time < part.offset) continue;
				const p = progressAt(part, item.click, time);
				const t = layerTransform(part, animations[part.index].emphasis === 'spin', p);
				const angle = t.degrees * Math.PI / 180;
				const cos = t.scale * Math.cos(angle), sin = t.scale * Math.sin(angle);
				const u = px - (part.center?.x ?? 0), v = py - (part.center?.y ?? 0);
				const tx = (cos - 1) * u - sin * v + t.dx, ty = sin * u + (cos - 1) * v + t.dy;
				if (part === item) {
					dx = tx; dy = ty;
					if (spin) values.push((box.rotation ?? 0) + t.degrees);
					else if (part.center) values.push(t.scale, t.scale);
				} else {
					px += tx; py += ty;
					[dx, dy] = [cos * dx - sin * dy, sin * dx + cos * dy];
				}
			}
			return { tm: Math.round(i * 100000 / 64), values: [dx / page.width, dy / page.height, ...values] };
		});
		const zoom = item.center && !spin;
		animations[index] = {
			...animations[index], ...(zoom ? motionCue(shape).exit ? { exit: 'zoomOut' } : { entrance: 'zoomIn' } : {}),
			transform: { points, cover }, timingCurve: 'linear', additiveMotion: item !== items[0] || animations[index].additiveMotion,
		};
	}
}
