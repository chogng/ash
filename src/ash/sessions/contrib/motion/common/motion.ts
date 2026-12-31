import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { canvasRuntime } from '../../canvasEditor/common/engine/canvasRuntime.js';
import type { CanvasAsset, CanvasKeyframe, CanvasSceneTiming, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';

const motionKeys = new WeakCachedFunction((keys: readonly CanvasKeyframe[]) => {
	const rows = new Float64Array(keys.length * 5);
	for (const [i, key] of keys.entries()) rows.set([key.offset, key.x, key.y, key.rotation, key.opacity], i * 5);
	return rows;
});

/** Linear interpolation matches the CSS animation emitted by the code generator. */
export function sampleDesignMotion(shape: CanvasShape, time: number): CanvasKeyframe {
	const motion = shape.motion;
	if (!motion) { return { offset: 0, x: shape.x, y: shape.y, rotation: shape.rotation, opacity: shape.opacity ?? 1 }; }
	const [offset, x, y, rotation, opacity] = canvasRuntime().sampleMotion(motionKeys.get(motion.keyframes), time, motion.duration, motion.loop);
	return { offset, x, y, rotation, opacity };
}

/** Retain one ordered keyframe table per immutable scene. The output buffer
 * has x, y, rotation and opacity for each animated layer in traversal order. */
export class MotionTracks {
	private readonly tracks = new (canvasRuntime().CanvasMotionTracks)();
	readonly duration: number;
	readonly animated: boolean;
	readonly looping: boolean;

	constructor(readonly roots: readonly CanvasShape[], layers = flattenCanvasShapes(roots)) {
		try {
			for (const { motion } of layers) {
				if (motion) this.tracks.add(motionKeys.get(motion.keyframes), motion.duration, motion.loop);
			}
			const duration = this.tracks.duration();
			this.duration = Math.max(1000, duration);
			this.animated = duration > 0;
			this.looping = this.tracks.looping();
		} catch (error) {
			this.tracks.free();
			throw error;
		}
	}

	sample(time: number): Float64Array { return this.tracks.sample(time); }
	dispose(): void { this.tracks.free(); }
	[Symbol.dispose](): void { this.dispose(); }
}

export function designMotionDuration(shapes: readonly CanvasShape[]): number {
	using tracks = new MotionTracks(shapes);
	return tracks.duration;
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

export const minSceneDuration = 100;
export const maxSceneDuration = 600000;

export type MotionFrame = Extract<CanvasShape, { kind: 'frame'; }> & { readonly scene: CanvasSceneTiming; };

export function isMotionFrame(shape: CanvasShape): shape is MotionFrame {
	return shape.kind === 'frame' && !!shape.scene;
}

/** The first clip fills the empty scene in local coordinates and starts its own clock. */
export function fillMotionScene(frame: MotionFrame, image: Extract<CanvasShape, { kind: 'image'; }>, seconds?: number): MotionFrame {
	const scale = Math.min(frame.width / image.width, frame.height / image.height);
	const width = image.width * scale, height = image.height * scale;
	const child = { ...image, x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
	const duration = seconds && Number.isFinite(seconds) ? Math.max(minSceneDuration, Math.min(maxSceneDuration, Math.round(seconds * 1000))) : undefined;
	const scene = duration ? { ...frame.scene, duration, sourceStart: undefined, sourceDuration: undefined } : frame.scene;
	return { ...frame, scene, children: [child] };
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

	private readonly cuts: Float64Array;

	constructor(shapes: readonly CanvasShape[]) {
		const frames = shapes.filter(isMotionFrame).filter(frame => frame.visible !== false && frame.opacity !== 0);
		this.cuts = new Float64Array(frames.length * 4);
		for (const [i, { scene }] of frames.entries()) {
			this.cuts.set([0, scene.duration, scene.sourceStart ?? 0, scene.sourceDuration ?? scene.duration], i * 4);
		}
		canvasRuntime().motionCuts(this.cuts);
		this.shots = frames.map((frame, index) => ({ frame, index, start: this.cuts[index * 4 - 4] ?? 0, end: this.cuts[index * 4] }));
		this.duration = this.shots.at(-1)?.end ?? 0;
		const first = this.shots[0]?.frame;
		const size = first?.scene.ratio ? motionSizes[first.scene.ratio] : first ?? motionSizes['16:9'];
		this.width = size.width;
		this.height = size.height;
	}

	/** Cuts are half-open. Stopping at the end holds the final output frame, even for looping layers. */
	at(time: number): MotionPosition | undefined {
		const position = canvasRuntime().motionPosition(this.cuts, time, motionFps);
		if (!position) return undefined;
		const [index, progress, sourceTime] = position;
		return { shot: this.shots[index], progress, sourceTime };
	}

	/** Preserve the point inside the same scene across timing, order and content edits. */
	restore(previous: MotionPosition | undefined): number {
		if (!previous) return 0;
		const shot = this.shots.find(item => item.frame.id === previous.shot.frame.id);
		if (!shot) return this.shots[Math.min(previous.shot.index, this.shots.length - 1)]?.start ?? 0;
		return canvasRuntime().restoreMotion(shot.start, shot.end, this.duration, shot.frame.scene.duration, previous.progress, motionFps);
	}
}

export function splitScene(scene: CanvasSceneTiming, at: number): readonly [CanvasSceneTiming, CanvasSceneTiming] {
	const { duration, sourceStart = 0, sourceDuration = duration } = scene;
	const [cut, remaining, start, length] = canvasRuntime().splitMotion(duration, sourceStart, sourceDuration, at);
	return [
		{ ...scene, duration: at, sourceDuration: cut },
		{ ...scene, duration: remaining, sourceStart: start, sourceDuration: length },
	];
}
