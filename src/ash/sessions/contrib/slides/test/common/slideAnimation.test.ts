import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, translateCanvasMotion, type CanvasShape } from '../../../canvasEditor/common/model/canvasDocument.js';
import { adjacentStep, animationPreview, animationRows, changeDirection, changeEffect, changeStart, motionCue, moveAnimations, presetMotion, scheduleSlide, slideSteps, type AnimatedShape } from '../../common/slideAnimation.js';

function object(step: number, duration = 334, delay = 0, after = false, index = 0): AnimatedShape {
	const shape: CanvasShape = { id: generateUuid(), kind: 'rectangle', x: 10, y: 20, width: 120, height: 40, rotation: 0, fill: '#ffffff' };
	return { ...shape, motion: { ...presetMotion(shape, 'fade', false, { step, index, delay, after }), duration } };
}

test('Slide timing waits for the longest parallel effect and resets the clock on each click', () => {
	const a = object(0, 400), b = object(2, 800, 150), c = object(2, 200, 250, false, 1);
	const d = object(4, 334, 50, true), e = object(5, 600, 200);
	const steps = slideSteps([d, c, e, b, a]);
	assert.deepEqual(animationRows(steps).map(row => [row.start, row.click]), [['open', 0], ['click', 1], ['with', 1], ['after', 1], ['click', 2]]);
	assert.deepEqual(scheduleSlide(steps).map(item => [item.shape.id, item.offset]), [[a.id, 0], [b.id, 150], [c.id, 250], [d.id, 1000], [e.id, 200]]);
	assert.deepEqual(scheduleSlide(steps, true).map(item => item.offset), [0, 950, 1050, 2200, 3134]);
});

test('Animation groups can join, split and move without altering paint order or rewriting keyframes', () => {
	const a = object(1), b = object(2), c = object(3);
	let shapes = [c, a, b];
	const apply = (updates: AnimatedShape[]) => {
		shapes = shapes.map(shape => updates.find(item => item.id === shape.id) ?? shape);
		return slideSteps(shapes);
	};
	let steps = slideSteps(shapes);
	steps = apply(changeStart(steps, [animationRows(steps)[1]], 'with'));
	assert.deepEqual(steps[1].shapes.map(shape => shape.id), [a.id, b.id]);
	steps = apply(changeStart(steps, [animationRows(steps)[1]], 'after'));
	assert.deepEqual(steps.map(step => step.start), ['open', 'click', 'after', 'click']);
	steps = apply(moveAnimations(steps, new Set([c.id]), { after: 0, start: 'click' }));
	assert.deepEqual(animationRows(steps).map(row => row.shape.id), [c.id, a.id, b.id]);
	assert.deepEqual(shapes.map(shape => shape.id), [c.id, a.id, b.id]);
	assert.equal(shapes[0].motion.keyframes, c.motion.keyframes);
	const exit = { ...c, motion: presetMotion(c, 'drop', true) };
	steps = slideSteps([exit]);
	assert.equal(adjacentStep(steps, animationRows(steps)[0], -1), undefined);
	const [automatic] = changeStart(steps, animationRows(steps), 'open');
	assert.equal(motionCue(automatic).after, true);
	assert.equal(motionCue(automatic).step, 1);
});

function withExit(shape: AnimatedShape, step: number, after = false): AnimatedShape {
	return {
		...shape, motion: {
			...shape.motion, out: {
				effect: 'rise', exit: true, step, index: 0, after, delay: 275, duration: 890, easing: 'ease-in',
			}
		}
	};
}

test('A source-defined exit plays after the entrance without a second editable row', () => {
	const shape = withExit(object(1, 650, 125), 2);
	const moved = { ...shape, x: 87, y: 95, rotation: 16 };
	const motion = translateCanvasMotion(shape.motion, shape, moved);
	const file = serializeCanvasDocument(documentFromShapes([{ ...moved, motion }]));
	const restored = parseCanvasDocument(file);
	assert.ok(Object.isFrozen(restored.shapes[0].motion?.out));
	const reloaded = slideSteps(restored.shapes);
	const rows = animationRows(reloaded);
	assert.equal(rows.length, 1);
	assert.equal(motionCue(rows[0].shape).effect, 'fade');
	const schedule = scheduleSlide(reloaded);
	assert.deepEqual(schedule.map(item => [item.click, item.offset, item.shape.motion.duration]), [[1, 125, 650], [2, 275, 890]]);
	const second = schedule[1].shape;
	assert.equal(motionCue(second).easing, 'ease-in');
	assert.equal(motionCue(second).effect, 'rise');
	assert.deepEqual(second.motion.keyframes[0], { offset: 0, x: 87, y: 95, rotation: 16, opacity: 1 });
	assert.equal(second.motion.keyframes[1].y, 143);
	assert.equal(second.motion.keyframes[1].opacity, 0);
	for (const invalid of [{ step: 1 }, { exit: false }, { effect: 'move' }, { duration: 0 }, { delay: -1 }, { nested: true }]) {
		const document = JSON.parse(file);
		Object.assign(document.artifacts[document.artifactOrder[0]].objects[shape.id].motion.out, invalid);
		assert.throws(() => parseCanvasDocument(JSON.stringify(document)), TypeError);
	}
});

function reopen(shape: AnimatedShape): AnimatedShape {
	const file = serializeCanvasDocument(documentFromShapes([shape]));
	return animationRows(slideSteps(parseCanvasDocument(file).shapes))[0].shape;
}

test('Type reverses the editable effect and retains the original exit through saving and further edits', () => {
	const shape = withExit(object(1, 650, 125), 2);
	const original = { ...shape, motion: { ...shape.motion, cue: { ...motionCue(shape), easing: 'ease-in-out' as const } } };
	const exit = reopen({ ...original, motion: changeDirection(original, true, 3) });
	assert.deepEqual(exit.motion.out, original.motion.out);
	assert.deepEqual(motionCue(exit), { ...motionCue(original), exit: true });
	assert.deepEqual(exit.motion.keyframes.map(frame => frame.opacity), [1, 0]);
	assert.equal(exit.motion.duration, 650);
	assert.equal(slideSteps([exit]).length, 2);
	assert.equal(scheduleSlide(slideSteps([exit])).length, 1);
	assert.deepEqual(changeDirection(exit, false, 2), original.motion);
	assert.equal(changeDirection(exit, true, 2), exit.motion);

	const edited = reopen({ ...exit, motion: changeEffect(exit, 'left', 2, 0) });
	assert.equal(motionCue(edited).exit, true);
	assert.equal(motionCue(edited).delay, 125);
	assert.equal(motionCue(edited).easing, undefined);
	const entrance = reopen({ ...edited, motion: changeDirection(edited, false, 2) });
	assert.deepEqual(entrance.motion.out, original.motion.out);
	const steps = slideSteps([entrance]);
	assert.equal(animationRows(steps).length, 1);
	assert.deepEqual(scheduleSlide(steps).map(({ shape, click, offset }) => [click, motionCue(shape).effect, offset, shape.motion.duration]),
		[[1, 'left', 125, 380], [2, 'rise', 275, 890]]);
	const single = object(1);
	assert.equal(changeDirection(single, true, 2).out, undefined);
});

test('An automatic document exit follows the entrance on the same click and never duplicates an Exit override', () => {
	const shape = withExit(object(1, 700, 150), 2, true);
	const next = object(3);
	const timings = (first: AnimatedShape) => scheduleSlide(slideSteps([first, next])).map(({ click, offset }) => [click, offset]);
	assert.deepEqual(timings(shape), [[1, 150], [1, 1125], [2, 0]]);
	const exit = reopen({ ...shape, motion: changeDirection(shape, true, 4) });
	assert.deepEqual(timings(exit), [[1, 150], [2, 0]]);
	const restored = reopen({ ...exit, motion: changeDirection(exit, false, 4) });
	assert.deepEqual(timings(restored), timings(shape));
	assert.deepEqual(restored.motion.out, shape.motion.out);
	for (const invalid of [
		{ ...exit.motion, cue: { ...exit.motion.cue, effect: 'move' } },
		{ ...exit.motion, cue: { ...exit.motion.cue, step: 0 } },
		{ ...exit.motion, out: { ...exit.motion.out, step: 0 } },
		{ ...exit.motion, loop: true },
	]) {
		const data = JSON.parse(serializeCanvasDocument(documentFromShapes([exit])));
		data.artifacts[data.artifactOrder[0]].objects[exit.id].motion = invalid;
		assert.throws(() => parseCanvasDocument(JSON.stringify(data)), TypeError);
	}
});

test('Reordering in Exit mode leaves the inactive exit intact and restores it after the edited step', () => {
	const opening = withExit(object(0), 1);
	const exit = reopen({ ...opening, motion: changeDirection(opening, true, 2) });
	assert.equal(motionCue(exit).step, 2);
	assert.equal(motionCue(exit).after, false);
	assert.deepEqual(exit.motion.out, opening.motion.out);
	const other = object(3);
	const steps = slideSteps([exit, other]);
	const updates = moveAnimations(steps, new Set([exit.id]), { after: 2, start: 'after' });
	const moved = reopen(updates.find(shape => shape.id === exit.id)!);
	assert.equal(motionCue(moved).after, true);
	assert.deepEqual(moved.motion.out, opening.motion.out);
	const restored = reopen({ ...moved, motion: changeDirection(moved, false, 3) });
	assert.deepEqual(restored.motion.out, { ...opening.motion.out, step: 3, after: false });
	assert.deepEqual(scheduleSlide(slideSteps([restored])).map(({ click }) => click), [0, 1]);
});

test('A custom entrance keeps its keyframes and later exit when retimed', () => {
	const base = withExit(object(1), 2);
	const [first, last] = base.motion.keyframes;
	const keyframes = [first, { ...first, offset: 0.4, opacity: 0.7, x: 50 }, last];
	const custom = reopen({ ...base, motion: { ...base.motion, keyframes, cue: { ...motionCue(base), effect: undefined } } });
	assert.equal(changeDirection(custom, true, 3), custom.motion);
	const steps = slideSteps([custom]);
	const [edited] = changeStart(steps, animationRows(steps), 'after');
	assert.deepEqual(edited.motion.keyframes, keyframes);
	assert.deepEqual(edited.motion.out, base.motion.out);
	assert.equal(changeEffect(edited, 'fade', 3, 0).out, edited.motion.out);
});

test('Move and Scroll keep the document exit and play it from the final position', () => {
	const shape = withExit(object(1), 2);
	const exit = { ...shape, motion: changeDirection(shape, true, 3) };
	const moving = reopen({ ...exit, motion: changeEffect(exit, 'move', 2, 0) });
	const [move, out] = scheduleSlide(slideSteps([moving]));
	assert.deepEqual(moving.motion.out, shape.motion.out);
	assert.equal(motionCue(moving).exit, false);
	assert.equal(move.shape.motion.keyframes[1].x, shape.x + 200);
	assert.equal(out.shape.motion.keyframes[0].x, move.shape.motion.keyframes[1].x);
	assert.equal(changeDirection(moving, true, 3), moving.motion);
	const frame: AnimatedShape = { ...shape, kind: 'frame', clip: true, children: [{ ...object(1), motion: undefined, y: 100 }] };
	const scrolling = reopen({ ...frame, motion: changeEffect(frame, 'scroll', 3, 0) });
	assert.deepEqual(scheduleSlide(slideSteps([scrolling])).map(({ shape }) => motionCue(shape).effect), ['scroll', 'rise']);
});

test('Ordering objects keeps source-defined exits in the playback sequence', () => {
	const shape = withExit(object(1), 2);
	const other = object(3);
	const steps = slideSteps([shape, other]);
	const rows = animationRows(steps);
	assert.deepEqual(rows.map(row => [row.shape.id, row.click]), [[shape.id, 1], [other.id, 3]]);
	assert.deepEqual(scheduleSlide(animationPreview(steps, 1), true).map(item => [item.shape.id, item.offset]), [[shape.id, 0], [shape.id, 1009]]);
	assert.equal(adjacentStep(slideSteps([shape]), rows[0], 1), undefined);
	assert.deepEqual(adjacentStep(steps, rows[0], 1), { join: 3 });
	const joined = changeStart(steps, [rows[1]], 'with');
	assert.equal(joined.find(item => item.id === other.id)?.motion.cue?.step, 1);
	const updates = moveAnimations(steps, new Set([other.id]), { after: 0, start: 'click' });
	assert.equal(updates.length, 2);
	const motion = updates.find(item => item.id === shape.id)!.motion;
	assert.equal(motion.cue?.step, 2);
	assert.equal(motion.out?.step, 3);
	const [shifted] = moveAnimations(steps, new Set([shape.id]), { after: 3, start: 'click' }).filter(item => item.id === shape.id);
	assert.ok(shifted.motion.out!.step > shifted.motion.cue!.step);
});

test('Editing starts across groups keeps distinct steps and parallel followers', () => {
	const a = object(1), b = object(1, 334, 0, false, 1), c = object(2);
	const steps = slideSteps([a, b, c]);
	const [first, follower, last] = animationRows(steps);
	assert.deepEqual(changeStart(steps, [follower], 'with'), []);
	const changed = changeStart(steps, [first, last], 'after');
	assert.deepEqual(changed.map(shape => [shape.id, shape.motion.cue?.step, shape.motion.cue?.after]), [
		[a.id, 1, true], [b.id, 1, true], [c.id, 2, true],
	]);
	const split = changeStart(steps, [follower, last], 'click');
	assert.deepEqual(split.map(shape => [shape.id, shape.motion.cue?.step]), [[b.id, 2], [c.id, 3]]);
});

test('Canvas files preserve slide cues, custom motion and relative movement across editing and reload', () => {
	const a = object(1);
	const move = presetMotion(a, 'move', false, { step: 2, index: 0, delay: 125, after: true });
	const position = { ...a, x: 90, y: 55 };
	const motion = translateCanvasMotion({ ...move, cue: { ...move.cue!, easing: 'ease-in-out' } }, a, position);
	const b = object(0);
	const { cue: _, ...legacy } = b.motion;
	const file = serializeCanvasDocument(documentFromShapes([{ ...position, motion }, { ...b, motion: legacy }]));
	const restored = parseCanvasDocument(file);
	assert.deepEqual(restored.shapes[0].motion, motion);
	assert.equal(restored.shapes[0].motion?.keyframes[1].x, 290);
	assert.ok(Object.isFrozen(restored.shapes[0].motion?.cue));
	const rows = animationRows(slideSteps(restored.shapes));
	assert.equal(rows[0].start, 'open');
	assert.equal(motionCue(rows[0].shape).effect, 'fade');
	assert.equal(motionCue(rows[0].shape).easing, 'linear');
	assert.equal(rows[1].start, 'after');
	assert.equal(motionCue({ ...b, motion: { ...legacy, loop: true } }).effect, undefined);
	for (const invalid of [{ step: -1 }, { index: 0.1 }, { after: 1 }, { delay: -2 }, { effect: 'invalid' }, { easing: 'invalid' }, { scroll: 101 }, { extra: 0 }]) {
		const document = JSON.parse(file);
		Object.assign(document.artifacts[document.artifactOrder[0]].objects[a.id].motion.cue, invalid);
		assert.throws(() => parseCanvasDocument(JSON.stringify(document)), TypeError);
	}
});
