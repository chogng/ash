import { findLastIdx } from '../../../../base/common/arraysFind.js';
import { defaultCanvasTransitionDuration, isCanvasTransitionEffect, type CanvasMotion, type CanvasMotionCue, type CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';

export type SlideEffect = NonNullable<CanvasMotionCue['effect']>;
export type SlideStart = 'open' | 'click' | 'with' | 'after';
export type AnimatedShape = CanvasShape & { readonly motion: CanvasMotion; };
export interface SlideStep {
	readonly start: Exclude<SlideStart, 'with'>;
	readonly shapes: readonly AnimatedShape[];
	/** A document can supply a later exit. It plays without creating a second editable row. */
	readonly exits?: readonly AnimatedShape[];
}
export interface SlideAnimationRow {
	readonly shape: AnimatedShape;
	readonly step: number;
	readonly click: number;
	readonly start: SlideStart;
	readonly first: boolean;
	readonly trigger: SlideStep['start'];
}

export function scrollDistance(shape: CanvasShape): number {
	if (shape.kind !== 'frame' || !shape.clip) return 0;
	return shape.children.reduce((height, child) => child.scrollPosition === 'fixed' ? height : Math.max(height, child.y + child.height), shape.height) - shape.height;
}

/** Older slides contain only keyframes. Leave unrecognized paths intact when changing their timing. */
export function motionCue(shape: AnimatedShape): CanvasMotionCue {
	if (shape.motion.cue) return shape.motion.cue;
	const { keyframes, loop } = shape.motion;
	const [from, to] = keyframes;
	let effect: SlideEffect | undefined;
	if (!loop && keyframes.length === 2 && from.opacity === 0 && to.opacity === (shape.opacity ?? 1)
		&& from.rotation === shape.rotation && to.rotation === shape.rotation && to.x === shape.x && to.y === shape.y) {
		if (from.x === to.x) effect = from.y === to.y ? 'fade' : from.y > to.y ? 'rise' : 'drop';
		else if (from.y === to.y) effect = from.x < to.x ? 'left' : 'right';
	}
	return { step: 0, index: 0, after: false, delay: 0, easing: 'linear', effect };
}

export function presetMotion(shape: Pick<CanvasShape, 'x' | 'y' | 'rotation' | 'opacity'>, effect: SlideEffect, exit: boolean, previous?: CanvasMotionCue): CanvasMotion & { readonly cue: CanvasMotionCue; } {
	const { x, y, rotation, opacity = 1 } = shape;
	const dx = effect === 'left' ? -72 : effect === 'right' ? 72 : 0;
	const dy = effect === 'rise' ? 48 : effect === 'drop' ? -48 : 0;
	const stationary = { x, y, rotation, opacity };
	const hidden = { x: x + dx, y: y + dy, rotation, opacity: 0 };
	const destination = effect === 'move' ? { ...stationary, x: x + 200 } : stationary;
	const inPlace = effect === 'move' || effect === 'scroll';
	const cue: CanvasMotionCue = {
		step: previous?.step ?? 1, index: previous?.index ?? 0, after: previous?.after ?? false,
		delay: previous?.delay ?? 0, effect, exit: exit && !inPlace,
		...(inPlace && { easing: 'ease-in-out' }), ...(effect === 'scroll' && { scroll: 100 }),
	};
	return {
		duration: inPlace ? 1000 : defaultCanvasTransitionDuration, loop: false, cue,
		keyframes: [{ offset: 0, ...(!cue.exit && !inPlace ? hidden : stationary) }, { offset: 1, ...(cue.exit ? hidden : destination) }],
	};
}

/** The inspector edits the primary cue. A later exit keeps its own timing even while suppressed. */
function sourceExit(out: CanvasMotion['out'], cue: CanvasMotionCue, order?: number): CanvasMotion['out'] {
	if (!out || cue.exit) return out;
	const step = order ?? out.step;
	if (step <= cue.step) return { ...out, step: cue.step + 1, after: false };
	return step === out.step ? out : { ...out, step };
}

export function changeEffect(shape: CanvasShape, effect: SlideEffect, step: number, index: number): CanvasMotion {
	const cue = shape.motion ? motionCue({ ...shape, motion: shape.motion }) : { step, index, after: false, delay: 0 };
	const motion = presetMotion(shape, effect, !!cue.exit, cue);
	const out = sourceExit(shape.motion?.out, motion.cue);
	return out ? { ...motion, out } : motion;
}

export function changeDirection(shape: AnimatedShape, exit: boolean, nextStep: number): CanvasMotion {
	const previous = motionCue(shape);
	if (!isCanvasTransitionEffect(previous.effect) || !!previous.exit === exit) return shape.motion;
	const cue = { ...previous, exit, ...(exit && !previous.step && { step: nextStep, after: false }) };
	const keyframes = shape.motion.keyframes.map(frame => ({ ...frame, offset: 1 - frame.offset })).reverse();
	const out = sourceExit(shape.motion.out, cue);
	return { ...shape.motion, cue, keyframes, ...(out && { out }) };
}

function exitMotion(shape: AnimatedShape, out: NonNullable<CanvasMotion['out']>): CanvasMotion {
	const { duration, ...cue } = out;
	const resting = shape.motion.keyframes.at(-1)!;
	return { ...presetMotion(resting, cue.effect, true), cue, duration };
}

/** Compact gaps left by deleting or duplicating shapes without rewriting the document on read. */
export function slideSteps(shapes: readonly CanvasShape[]): SlideStep[] {
	type Group = { shapes: AnimatedShape[]; exits: AnimatedShape[]; };
	const groups = new Map<number, Group>([[0, { shapes: [], exits: [] }]]);
	const add = (shape: AnimatedShape, kind: keyof Group) => {
		const step = shape.motion.cue?.step ?? 0;
		const group = groups.get(step) ?? { shapes: [], exits: [] };
		group[kind].push(shape);
		groups.set(step, group);
	};
	for (const shape of flattenCanvasShapes(shapes)) {
		if (!shape.motion) continue;
		const animated = shape as AnimatedShape;
		add(animated, 'shapes');
		if (shape.motion.out && !shape.motion.cue?.exit) add({ ...shape, motion: exitMotion(animated, shape.motion.out) }, 'exits');
	}
	return [...groups].sort(([a], [b]) => a - b).map(([step, { shapes, exits }]) => {
		shapes.sort((a, b) => (a.motion.cue?.index ?? 0) - (b.motion.cue?.index ?? 0));
		const first = shapes[0] ?? exits[0];
		return { start: step === 0 ? 'open' : first.motion.cue?.after ? 'after' : 'click', shapes, exits };
	});
}

export function animationRows(steps: readonly SlideStep[]): SlideAnimationRow[] {
	let click = 0;
	return steps.flatMap(({ start, shapes }, step) => {
		if (start === 'click') click++;
		return shapes.map((shape, index) => ({
			shape, step, click, trigger: start, first: index === 0, start: index === 0 || step === 0 ? start : 'with',
		}));
	});
}

/** Preview the selected row through any document-supplied exits before the next editable step. */
export function animationPreview(steps: readonly SlideStep[], step: number): readonly SlideStep[] {
	let end = step + 1;
	if (step > 0) {
		while (end < steps.length && !steps[end].shapes.length) end++;
	}
	return steps.slice(step, end);
}

export type SlideDrop = { join: number; } | { after: number; start: 'click' | 'after'; };

export function adjacentStep(steps: readonly SlideStep[], row: SlideAnimationRow, direction: -1 | 1): SlideDrop | undefined {
	const { step, shape } = row;
	if (step === 0 && direction < 0) return;
	if (!step || steps[step].shapes.length > 1) return { after: direction < 0 ? step - 1 : step, start: 'click' };
	let next = step + direction;
	while (next > 0 && steps[next]?.shapes.length === 0) next += direction;
	if (!steps[next] || (next === 0 && shape.motion.cue?.exit)) return;
	return next === 0 || steps[next].start === steps[step].start
		? { join: next } : { after: direction < 0 ? next - 1 : next, start: steps[step].start === 'after' ? 'after' : 'click' };
}

/** Keep the order and trigger of each group consistent in one undoable edit. */
export function moveAnimations(steps: readonly SlideStep[], ids: ReadonlySet<string>, drop: SlideDrop): AnimatedShape[] {
	const moving = steps.flatMap(step => step.shapes.filter(shape => ids.has(shape.id)));
	if (!moving.length) return [];
	// Exits requested at slide open run automatically just after the opening group.
	if ('join' in drop && drop.join === 0 && moving.some(shape => shape.motion.cue?.exit)) drop = { after: 0, start: 'after' };
	const groups = steps.map(step => ({ ...step, shapes: step.shapes.filter(shape => !ids.has(shape.id)) }));
	if ('join' in drop) groups[drop.join].shapes.push(...moving);
	else groups.splice(drop.after + 1, 0, { start: drop.start, shapes: moving });
	return groupUpdates(groups);
}

function groupUpdates(groups: readonly SlideStep[]): AnimatedShape[] {
	const ordered = groups.filter(group => group.shapes.length || group.exits?.length || group.start === 'open');
	const exitSteps = new Map<string, number>();
	ordered.forEach((group, step) => group.exits?.forEach(shape => exitSteps.set(shape.id, step)));
	const updates: AnimatedShape[] = [];
	for (const [step, group] of ordered.entries()) {
		for (const [index, shape] of group.shapes.entries()) {
			const cue = motionCue(shape);
			const after = group.start === 'after';
			const next = { ...cue, step, index, after };
			const out = sourceExit(shape.motion.out, next, exitSteps.get(shape.id));
			if (cue.step === step && cue.index === index && cue.after === after && out === shape.motion.out) continue;
			if (shape.locked) return [];
			updates.push({ ...shape, motion: { ...shape.motion, cue: next, ...(out && { out }) } });
		}
	}
	return updates;
}

export function changeStart(steps: readonly SlideStep[], rows: readonly SlideAnimationRow[], start: SlideStart): AnimatedShape[] {
	if (!rows.length) return [];
	const ids = new Set(rows.map(row => row.shape.id));
	if (start === 'open') return moveAnimations(steps, ids, { join: 0 });
	// Edit each selected group independently. Only changing the leading row retimes its followers.
	const groups: SlideStep[] = [];
	let appended: SlideStep | undefined;
	for (const step of steps) {
		const selected = step.shapes.filter(shape => ids.has(shape.id));
		const leader = selected[0] === step.shapes[0];
		if (!selected.length || start === 'with' && (!leader || step.start === 'open')) {
			groups.push(step);
			continue;
		}
		const remaining = step.shapes.filter(shape => !ids.has(shape.id));
		if (start === 'with') {
			const index = findLastIdx(groups, group => group.start === 'open' || group.shapes.length > 0);
			const previous = groups[index];
			if (previous.start === 'open' && selected.some(shape => shape.motion.cue?.exit)) groups.push({ start: 'after', shapes: selected });
			else groups[index] = { ...previous, shapes: [...previous.shapes, ...selected] };
			if (remaining.length || step.exits?.length) groups.push({ ...step, shapes: remaining });
		} else if (leader && step.start !== 'open') {
			groups.push({ ...step, start });
		} else {
			groups.push({ ...step, shapes: remaining });
			if (step.start === 'open' && start === 'click') appended = { start, shapes: selected };
			else groups.push({ start, shapes: selected });
		}
	}
	if (appended) groups.push(appended);
	return groupUpdates(groups);
}

/** Resolve offsets within each click. Parallel objects share an origin and the longest one gates the next automatic step. */
export function scheduleSlide(steps: readonly SlideStep[], preview = false): { shape: AnimatedShape; click: number; offset: number; }[] {
	let click = 0;
	let end = 0;
	return steps.flatMap(step => {
		if (step.start === 'click') {
			click++;
			if (!preview) end = 0;
		}
		const origin = end + (preview && end ? 400 : 0);
		const playing = step.exits?.length ? [...step.shapes, ...step.exits] : step.shapes;
		return playing.map(shape => {
			const offset = origin + (shape.motion.cue?.delay ?? 0);
			end = Math.max(end, offset + shape.motion.duration);
			return { shape, click, offset };
		});
	});
}
