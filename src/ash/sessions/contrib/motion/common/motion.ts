import type { CanvasAsset, CanvasKeyframe, CanvasSceneTiming, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';

/** Linear interpolation matches the CSS animation emitted by the code generator. */
export function sampleDesignMotion(shape: CanvasShape, time: number): CanvasKeyframe {
	const motion = shape.motion;
	if (!motion) { return { offset: 0, x: shape.x, y: shape.y, rotation: shape.rotation, opacity: shape.opacity ?? 1 }; }
	const offset = Math.max(0, motion.loop ? (time % motion.duration) / motion.duration : Math.min(1, time / motion.duration));
	const endIndex = motion.keyframes.findIndex(frame => frame.offset >= offset);
	const end = motion.keyframes[endIndex];
	const start = motion.keyframes[Math.max(0, endIndex - 1)];
	const fraction = start === end ? 0 : (offset - start.offset) / (end.offset - start.offset);
	const interpolate = (field: 'x' | 'y' | 'rotation' | 'opacity'): number => start[field] + (end[field] - start[field]) * fraction;
	return { offset, x: interpolate('x'), y: interpolate('y'), rotation: interpolate('rotation'), opacity: interpolate('opacity') };
}

export function designMotionDuration(shapes: readonly CanvasShape[]): number {
	return Math.max(1000, ...shapes.map(shape => Math.max(shape.motion?.duration ?? 0, shape.kind === 'group' || shape.kind === 'frame' ? designMotionDuration(shape.children) : 0)));
}

export const motionFps = 30;
/** Choose a readable point after the entry animation for thumbnails and inspection. */
export const scenePreviewProgress = 0.45;

export type MotionRatio = NonNullable<CanvasSceneTiming['ratio']>;

export const motionSizes = {
	'16:9': { width: 1280, height: 720 },
	'9:16': { width: 720, height: 1280 },
	'1:1': { width: 1080, height: 1080 },
	'4:5': { width: 864, height: 1080 },
} satisfies Record<MotionRatio, { width: number; height: number; }>;

export type MotionFrame = Extract<CanvasShape, { kind: 'frame'; }> & { readonly scene: CanvasSceneTiming; };

export function isMotionFrame(shape: CanvasShape): shape is MotionFrame {
	return shape.kind === 'frame' && !!shape.scene;
}

export function visibleMotionLayers(shapes: readonly CanvasShape[]): CanvasShape[] {
	return shapes.flatMap(shape => {
		if (shape.visible === false || (!shape.motion && shape.opacity === 0)) return [];
		return shape.kind === 'group' || shape.kind === 'frame' ? [shape, ...visibleMotionLayers(shape.children)] : [shape];
	});
}

/** Only include sources that actually participate in this scene, never other versions of the same asset. */
export function motionVideos(frame: MotionFrame, assets: readonly CanvasAsset[]) {
	if (!assets.length) return [];
	const versions = new Map(assets.flatMap(asset => asset.versions.map(version => [version.id, version] as const)));
	return visibleMotionLayers(frame.children).flatMap(shape => {
		if (shape.kind !== 'image') return [];
		const version = versions.get(shape.assetVersionId);
		return version?.video ? [{ shape, version, source: version.video }] : [];
	});
}

export function editableMotionLayers(frame: MotionFrame): CanvasShape[] {
	const collect = (shape: CanvasShape): CanvasShape[] => {
		if (shape.locked || shape.visible === false || shape.kind === 'frame' && shape.instance) return [];
		return shape.kind === 'group' || shape.kind === 'frame' ? [shape, ...shape.children.flatMap(collect)] : [shape];
	};
	return collect(frame);
}

export interface MotionShot {
	readonly frame: MotionFrame;
	readonly index: number;
	readonly start: number;
	readonly end: number;
}

export interface MotionPosition {
	readonly shot: MotionShot;
	readonly progress: number;
	readonly sourceTime: number;
}

/** A timeline is derived once per document revision. Transport state belongs to the player. */
export class MotionTimeline {
	readonly shots: readonly MotionShot[];
	readonly duration: number;
	readonly width: number;
	readonly height: number;

	constructor(shapes: readonly CanvasShape[]) {
		let end = 0;
		this.shots = shapes.filter(isMotionFrame).filter(frame => frame.visible !== false && frame.opacity !== 0).map((frame, index) => {
			const start = end;
			end += frame.scene.duration;
			return { frame, index, start, end };
		});
		this.duration = end;
		const first = this.shots[0]?.frame;
		const size = first?.scene.ratio ? motionSizes[first.scene.ratio] : first ?? motionSizes['16:9'];
		this.width = size.width;
		this.height = size.height;
	}

	/** Cuts are half-open. Stopping at the end holds the final output frame, even for looping layers. */
	at(time: number): MotionPosition | undefined {
		const last = this.shots.at(-1);
		if (!last) return undefined;
		time = Math.max(0, Math.min(time, this.duration));
		const shot = this.shots.find(item => time < item.end) ?? last;
		const { duration, sourceStart = 0, sourceDuration = duration } = shot.frame.scene;
		const progress = (time - shot.start) / duration;
		const sample = time === this.duration ? (Math.ceil(time * motionFps / 1000) - 1) * 1000 / motionFps : time;
		return { shot, progress, sourceTime: sourceStart + sourceDuration * (sample - shot.start) / duration };
	}

	/** Preserve the point inside the same scene across timing, order and content edits. */
	restore(previous: MotionPosition | undefined): number {
		if (!previous) return 0;
		const shot = this.shots.find(item => item.frame.id === previous.shot.frame.id);
		if (!shot) return this.shots[Math.min(previous.shot.index, this.shots.length - 1)]?.start ?? 0;
		if (previous.progress === 1 && shot.end < this.duration) return shot.end - 1000 / motionFps;
		return shot.start + previous.progress * shot.frame.scene.duration;
	}
}

export function splitScene(scene: CanvasSceneTiming, at: number): readonly [CanvasSceneTiming, CanvasSceneTiming] {
	const { duration, sourceStart = 0, sourceDuration = duration } = scene;
	const cut = sourceDuration * at / duration;
	return [
		{ ...scene, duration: at, sourceDuration: cut },
		{ ...scene, duration: duration - at, sourceStart: sourceStart + cut, sourceDuration: sourceDuration - cut },
	];
}
