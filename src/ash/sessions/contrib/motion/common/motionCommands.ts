import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { CanvasBounds } from '../../canvasEditor/common/canvasGeometry.js';
import type { DocumentCommands } from '../../canvasEditor/common/commands/documentCommands.js';
import { offsetCanvasShape, type CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasModel } from '../../canvasEditor/common/model/canvasModel.js';
import { designMotionDuration, isMotionFrame, maxSceneDuration, minSceneDuration, motionSizes, splitScene, type MotionFrame, type MotionRatio } from './motion.js';
import { paletteChanges } from './motionPalette.js';
import { canReframeMotion, reframeMotion } from './motionLayout.js';

export function sceneLabel(index: number): string {
	return localize('sessions.motion.sceneNumber', 'Scene {0}', index + 1);
}

/** Each operation commits a complete change. Media versions are shared, while duplicated artwork gets fresh IDs. */
export class MotionCommands {
	constructor(private readonly model: CanvasModel, private readonly commands: DocumentCommands) { }

	private get nextX(): number {
		return Math.max(0, ...this.model.value.shapes.map(shape => shape.x + shape.width + 40));
	}

	/** Explicit conversion preserves all the artwork in an older, simultaneous animation. */
	convert(bounds: CanvasBounds): void {
		const { shapes, background } = this.model.value;
		if (!shapes.length || shapes.some(isMotionFrame)) return;
		const scene = { duration: Math.min(maxSceneDuration, Math.round(designMotionDuration(shapes))) };
		const first = shapes[0];
		if (shapes.length === 1 && first.kind === 'frame' && !first.motion && !first.rotation && first.clip) {
			this.model.applyEdit([{ ...first, scene }]);
			return;
		}
		this.model.applyEdit([{
			id: generateUuid(), kind: 'frame', ...bounds, rotation: 0, fill: background ?? '#ffffff', clip: true, scene,
			children: shapes.map(shape => offsetCanvasShape(shape, -bounds.x, -bounds.y)),
		}]);
	}

	add(after?: MotionFrame, size: { width: number; height: number; } = motionSizes['16:9']): string {
		const shapes = [...this.model.value.shapes];
		const frame: MotionFrame = {
			id: generateUuid(), kind: 'frame', ...size, clip: true,
			x: this.nextX, y: 0, rotation: 0, fill: after?.fill ?? '#ffffff',
			children: [], scene: { duration: 3000, ratio: after?.scene.ratio },
		};
		shapes.splice(after ? shapes.indexOf(after) + 1 : shapes.length, 0, frame);
		this.model.applyEdit(shapes);
		return frame.id;
	}

	addText(frame: MotionFrame): string {
		const id = generateUuid();
		const fontSize = Math.min(frame.width, frame.height) * 0.09;
		const text: CanvasShape = {
			id, kind: 'text', text: localize('sessions.motion.title', 'Title'), fontWeight: 600, fontSize, textAlign: 'center',
			x: frame.width * 0.1, y: (frame.height - fontSize * 1.3) / 2, width: frame.width * 0.8, height: fontSize * 1.3, rotation: 0,
			fill: contrastingText(frame.fill),
		};
		this.commands.updateShape({ ...frame, children: [...frame.children, text] });
		return id;
	}

	retime(frame: MotionFrame, duration: number, undoGroup?: object): void {
		if (frame.locked || frame.scene.duration === duration) return;
		if (!Number.isInteger(duration) || duration < minSceneDuration || duration > maxSceneDuration) {
			throw new TypeError(localize('sessions.motion.invalidDuration', 'Scene length must be between 0.1 and 600 seconds.'));
		}
		const { sourceDuration = frame.scene.duration, ...rest } = frame.scene;
		const scene = { ...rest, duration, ...(sourceDuration === duration ? {} : { sourceDuration }) };
		this.commands.updateShapes([{ ...frame, scene }], undefined, undoGroup);
	}

	copy(frame: MotionFrame, cut?: number): string | undefined {
		const shapes = [...this.model.value.shapes];
		const start = shapes.indexOf(frame);
		if (start < 0 || frame.locked || frame.component || (cut !== undefined && (!Number.isInteger(cut) || cut < minSceneDuration || cut > frame.scene.duration - minSceneDuration))) return;
		const copy = this.commands.createObjectCloner([frame], { x: this.nextX - frame.x, y: 0 })(frame);
		if (!isMotionFrame(copy)) return;
		if (cut === undefined) {
			shapes.splice(start + 1, 0, copy);
		} else {
			const [left, right] = splitScene(frame.scene, cut);
			// Keep the cloned layer references, replacing only the source interval and length.
			const scene = { ...copy.scene, duration: right.duration, sourceStart: right.sourceStart, sourceDuration: right.sourceDuration };
			shapes.splice(start, 1, { ...frame, scene: left }, { ...copy, scene });
		}
		this.model.applyEdit(shapes);
		return copy.id;
	}

	move(frame: MotionFrame, target: MotionFrame, side: 'before' | 'after'): void {
		if (!frame.locked && frame !== target) this.commands.placeFrame(frame.id, target.id, side);
	}

	applyPalette(colors: readonly string[]): void {
		const changes = paletteChanges(this.model.value.shapes.filter(isMotionFrame), colors);
		if (changes.length) this.commands.updateShapes(changes);
	}

	get canReframe(): boolean {
		return this.model.value.shapes.filter(isMotionFrame).every(canReframeMotion);
	}

	/** Keep the output framing when the first scene is reordered, hidden or removed. */
	reframe(ratio: MotionRatio): void {
		if (!this.canReframe) return;
		const frames = this.model.value.shapes.filter(isMotionFrame).filter(frame => frame.scene.ratio !== ratio);
		if (frames.length) this.commands.updateShapes(frames.map(frame => reframeMotion(frame, ratio)));
	}
}

function contrastingText(color: string): string {
	const [r, g, b] = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
	return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#181818' : '#ffffff';
}
