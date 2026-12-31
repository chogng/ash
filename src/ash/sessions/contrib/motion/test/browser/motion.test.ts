import assert from 'node:assert/strict';
import { test } from 'mocha';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { canvasEdits } from '../../../canvasEditor/common/commands/canvasEdits.js';
import { DocumentCommands } from '../../../canvasEditor/common/commands/documentCommands.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../../canvasEditor/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../../canvasEditor/common/model/canvasShapes.js';
import { CanvasModel } from '../../../canvasEditor/common/model/canvasModel.js';
import { resolveSceneCharts } from '../../common/motionChart.js';
import { fillMotionScene, isMotionFrame, motionSizes, MotionTimeline, MotionTracks, sampleDesignMotion, type MotionFrame } from '../../common/motion.js';
import { mediaStream, parseMotionPlan } from '../../browser/motionRender.js';
import { MotionCommands } from '../../common/motionCommands.js';
import { filmPalettes } from '../../common/motionPalette.js';
import { createMotionTemplate, motionTemplates } from '../../common/motionTemplates.js';

test('Motion templates are native editable documents with exact total lengths and finite poses', () => {
	for (const template of motionTemplates()) {
		const frames = createMotionTemplate({ template, ratio: '16:9', seconds: 15 });
		const saved = serializeCanvasDocument(documentFromShapes(frames));
		const reopened = parseCanvasDocument(saved);
		const film = new MotionTimeline(reopened.shapes);
		assert.equal(film.duration, 15000);
		assert.equal(film.shots.length, frames.length);
		if (template.id === 'explainer') {
			assert.deepEqual(film.shots.map(shot => shot.frame.scene.duration), [3500, 3500, 2500, 3000, 2500]);
			assert.ok(flattenCanvasShapes(film.shots[0].frame.children).some(layer => layer.kind === 'text' && layer.text === 'The city'));
		}
	}
});

test('Motion keeps hand edits, anchors and local keyframes through reframing, duplication and reload', () => {
	for (const template of motionTemplates()) {
		using model = new CanvasModel();
		const commands = new DocumentCommands(model);
		const edits = new MotionCommands(model, commands);
		const frames = () => model.value.shapes.filter(isMotionFrame);
		model.replace(documentFromShapes(createMotionTemplate({ template, ratio: '9:16', seconds: 15 })));
		const title = flattenCanvasShapes(frames()).find(layer => layer.kind === 'text');
		assert.ok(title);
		commands.updateShape({ ...title, text: 'Edited title' });
		const original = frames();
		const copy = edits.copy(original[0]);
		assert.ok(copy);
		for (const ratio of ['1:1', '4:5', '16:9', '9:16'] as const) {
			edits.reframe(ratio);
			const reopened = parseCanvasDocument(serializeCanvasDocument(model.value)).shapes.filter(isMotionFrame);
			for (const frame of reopened) {
				assert.equal(frame.width, motionSizes[ratio].width);
				assert.equal(frame.height, motionSizes[ratio].height);
				assert.equal(frame.scene.ratio, ratio);
				assert.ok(frame.scene.portrait?.every(anchor => frame.children.some(item => item.id === anchor.id)));
			}
			assert.ok(flattenCanvasShapes(reopened).some(layer => layer.id === title.id && layer.kind === 'text' && layer.text === 'Edited title'));
		}
		const after = frames().filter(frame => frame.id !== copy);
		assert.deepEqual(after.map(frame => frame.id), original.map(frame => frame.id));
		for (const [index, frame] of after.entries()) {
			for (const [i, child] of frame.children.entries()) {
				const before = original[index].children[i];
				assert.ok(Math.abs(child.x - before.x) < 1e-8 && Math.abs(child.y - before.y) < 1e-8);
				assert.ok(Math.abs(child.width - before.width) < 1e-8 && Math.abs(child.height - before.height) < 1e-8);
				if (child.kind === 'group' && before.kind === 'group') assert.deepEqual(child.children, before.children);
			}
		}
	}
});

test('Motion applies palettes in one undo and skips a layout change that would move locked art', () => {
	using model = new CanvasModel();
	const commands = new DocumentCommands(model);
	const edits = new MotionCommands(model, commands);
	model.replace(documentFromShapes(createMotionTemplate({ template: motionTemplates()[0], ratio: '16:9', seconds: 15 })));
	const original = serializeCanvasDocument(model.value);
	for (const { colors } of filmPalettes().slice(1)) {
		edits.applyPalette(colors);
		assert.equal(model.value.shapes[0].fill, colors[0]);
		model.undo();
		assert.equal(serializeCanvasDocument(model.value), original);
	}
	const child = model.value.shapes.filter(isMotionFrame)[0].children[0];
	commands.updateShape({ ...child, locked: true });
	const locked = model.value;
	assert.equal(edits.canReframe, false);
	edits.reframe('9:16');
	assert.equal(model.value, locked);
});

test('Motion links chart values across editable scenes, tool edits, cuts, undo and reload', () => {
	using model = new CanvasModel(undefined, undefined, { resolveTextChanges: resolveSceneCharts });
	const commands = new DocumentCommands(model);
	const edits = new MotionCommands(model, commands);
	model.applyEdit(createMotionTemplate({ template: motionTemplates()[0], ratio: '16:9', seconds: 15 }));
	const frames = () => model.value.shapes.filter(isMotionFrame);
	const headline = flattenCanvasShapes(frames()[1].children).find(child => child.kind === 'text');
	assert.ok(headline);
	const check = (scenes: readonly MotionFrame[], value: number) => {
		for (const frame of scenes) {
			const chart = frame.scene.chart;
			if (!chart) continue;
			const layers = new Map(flattenCanvasShapes(frame.children).map(layer => [layer.id, layer]));
			const text = layers.get(chart.headline);
			assert.ok(text?.kind === 'text' && text.text.startsWith(String(value)));
			if (chart.kind === 'columns') {
				const column = chart.columns[chart.primary];
				const label = layers.get(column.label), bar = layers.get(column.bar)!;
				assert.ok(label?.kind === 'text' && label.text === value + '%');
				assert.equal(bar.height, Math.max(0.01, value / Math.max(value, 24) * 409));
				assert.equal(bar.y + bar.height, 575);
				assert.equal(bar.motion?.keyframes.at(-1)?.y, bar.y);
			} else {
				assert.equal(chart.markers.filter(id => layers.get(id)?.opacity === 1).length, value);
			}
		}
	};
	commands.updateShape({ ...headline, text: '24%' });
	check(frames(), 24);
	model.undo();
	check(frames(), 18);
	model.redo();
	for (const value of [0, 100, 24]) {
		const current = flattenCanvasShapes(frames()[1].children).find(child => child.id === headline.id);
		assert.ok(current?.kind === 'text');
		commands.updateShape({ ...current, text: value + '%' });
		check(frames(), value);
	}
	const copy = edits.copy(frames()[1], 2000);
	assert.ok(copy);
	const saved = serializeCanvasDocument(model.value);
	check(parseCanvasDocument(saved).shapes.filter(isMotionFrame), 24);
	const second = frames().find(frame => frame.id === copy)!;
	assert.notEqual(second.scene.chart?.headline, headline.id);
	const next = canvasEdits('motion', saved, [{ type: 'update', id: second.scene.chart!.headline, fields: { text: '32%' } }], undefined, resolveSceneCharts);
	check(next.shapes.filter(isMotionFrame), 32);
	assert.throws(() => parseCanvasDocument(saved.replace(/"primary":\s*2/, '"primary":99')));
});

function shot(duration = 3000): MotionFrame {
	const child: CanvasShape = {
		id: generateUuid(), x: 50, y: 10, width: 100, height: 100, rotation: 0, fill: '#ec7830', kind: 'ellipse',
		motion: {
			duration: 1000, loop: true, keyframes: [
				{ offset: 0, x: 0, y: 10, rotation: 0, opacity: 0.2 },
				{ offset: 1, x: 100, y: 10, rotation: 180, opacity: 1 },
			]
		},
	};
	return {
		id: generateUuid(), x: 0, y: 0, width: 1280, height: 720, rotation: 0, fill: '#fffafa',
		kind: 'frame', clip: true, children: [child], scene: { duration, caption: 'Morning' },
	};
}

test('An empty scene fits the first clip and uses its duration without carrying over an earlier cut', () => {
	const original = shot();
	const frame = { ...original, children: [], scene: { ...original.scene, sourceStart: 500, sourceDuration: 6000 } };
	const image: Extract<CanvasShape, { kind: 'image'; }> = {
		kind: 'image', id: generateUuid(), assetId: generateUuid(), assetVersionId: generateUuid(),
		x: 12, y: 30, width: 100, height: 200, rotation: 0, fill: '#ffffff', crop: { x: 0, y: 0, width: 1, height: 1 },
	};
	const clip = fillMotionScene(frame, image, 2.375);
	assert.deepEqual(clip.children, [{ ...image, x: 460, y: 0, width: 360, height: 720 }]);
	assert.equal(clip.scene.duration, 2375);
	assert.equal(clip.scene.caption, frame.scene.caption);
	assert.equal(clip.scene.sourceStart, undefined);
	assert.equal(clip.scene.sourceDuration, undefined);
	assert.equal(fillMotionScene(frame, image).scene, frame.scene);
	assert.equal(fillMotionScene(frame, image, 0.01).scene.duration, 100);
	assert.equal(fillMotionScene(frame, image, 700).scene.duration, 600000);
});

test('Motion plays finite scenes, samples loops locally and holds the last frame', () => {
	const first = shot();
	const second = shot(2000);
	const timeline = new MotionTimeline([first, { ...shot(), visible: false }, second]);
	assert.equal(timeline.duration, 5000);
	assert.equal(timeline.at(2999)?.shot.frame.id, first.id);
	assert.equal(timeline.at(3000)?.shot.frame.id, second.id);
	assert.equal(timeline.at(3000)?.sourceTime, 0);
	assert.equal(timeline.at(5000)?.progress, 1);
	const moved = new MotionTimeline([second, first]);
	assert.equal(moved.at(moved.restore(timeline.at(5000)))?.shot.frame.id, second.id);
	assert.ok(Math.abs(timeline.at(5000)!.sourceTime - (2000 - 1000 / 30)) < 1e-8);
	const time = timeline.at(4250)!.sourceTime;
	assert.equal(sampleDesignMotion(second.children[0], time).x, 25);
	assert.equal(sampleDesignMotion({ ...second, opacity: 0.4 }, time).opacity, 0.4);
	assert.equal(new MotionTimeline([]).at(0), undefined);
});

test('Motion samples nested layers in preorder and retains independent loop settings across frames', () => {
	const frame = shot();
	const child = frame.children[0];
	const fixed = { ...child, id: generateUuid(), motion: { ...child.motion!, loop: false, duration: 1500 } };
	using tracks = new MotionTracks([frame, fixed]);
	assert.equal(tracks.animated, true);
	assert.equal(tracks.looping, true);
	assert.equal(tracks.duration, 1500);
	for (const time of [0, 450, 1500, 1750, 250]) {
		assert.deepEqual(Array.from(tracks.sample(time)), [child, fixed].flatMap(shape => {
			const { x, y, rotation, opacity } = sampleDesignMotion(shape, time);
			return [x, y, rotation, opacity];
		}));
	}
});

test('Motion splits a retimed shot without resetting its animation and restores both cuts', () => {
	using model = new CanvasModel();
	const edits = new MotionCommands(model, new DocumentCommands(model));
	const timeline = () => new MotionTimeline(model.value.shapes);
	model.replace(documentFromShapes([shot()]));
	const original = timeline().shots[0].frame;
	const before = timeline().at(750);
	edits.retime(original, 6000);
	assert.equal(timeline().restore(before), 1500);
	assert.equal(edits.copy(timeline().shots[0].frame, 0), undefined);
	const right = edits.copy(timeline().shots[0].frame, 2500);
	assert.equal(timeline().duration, 6000);
	assert.equal(timeline().at(2500)?.sourceTime, 1250);
	assert.equal(timeline().at(4500)?.sourceTime, 2250);
	assert.equal(timeline().at(2500)?.shot.frame.id, right);
	assert.notEqual(timeline().shots[1].frame.children[0].id, original.children[0].id);
	const saved = serializeCanvasDocument(model.value);
	assert.equal(new MotionTimeline(parseCanvasDocument(saved).shapes).at(2500)?.sourceTime, 1250);
	model.undo();
	assert.equal(timeline().shots.length, 1);
	model.redo();
	assert.equal(serializeCanvasDocument(model.value), saved);
	edits.reframe('9:16');
	assert.equal(timeline().width, 720);
	edits.reframe('16:9');
	assert.deepEqual(timeline().shots[0].frame.children, original.children);
	const playhead = timeline().at(3000);
	edits.move(timeline().shots[1].frame, timeline().shots[0].frame, 'before');
	assert.equal(timeline().restore(playhead), 500);
	assert.equal(timeline().shots[0].frame.id, right);
});

test('Motion converts a legacy composite only on request and keeps its design coordinates on undo', () => {
	using model = new CanvasModel();
	const commands = new MotionCommands(model, new DocumentCommands(model));
	const source = documentFromShapes([shot().children[0], { ...shot().children[0], x: 420 }]);
	model.replace(source);
	assert.equal(new MotionTimeline(model.value.shapes).shots.length, 0);
	commands.convert({ x: -20, y: 10, width: 540, height: 200 });
	const first = new MotionTimeline(model.value.shapes).shots[0].frame;
	assert.equal(first.children.length, 2);
	assert.equal(first.children[0].motion?.keyframes[0].x, 20);
	model.undo();
	assert.equal(serializeCanvasDocument(model.value), serializeCanvasDocument(source));
});

test('Canvas tools create, retime and reorder only Motion root frames with valid intervals', () => {
	const id = generateUuid();
	const second = shot();
	const base = serializeCanvasDocument(documentFromShapes([second]));
	const next = canvasEdits('motion', base, [
		{ type: 'add', id, shape: { kind: 'frame', bounds: { x: 1300, y: 0, width: 1280, height: 720 }, fill: '#ffffff', clip: true } },
		{ type: 'scene', id, name: 'Opening', duration: 2000, position: 1, caption: 'Hello' },
		{ type: 'scene', id, duration: 4000 },
		{ type: 'update', id: second.children[0].id, fields: { x: 80, rotation: 30 } },
	]);
	const [opening, last] = next.shapes.filter(isMotionFrame);
	assert.equal(opening.id, id);
	assert.equal(opening.name, 'Opening');
	assert.deepEqual(opening.scene, { duration: 4000, sourceDuration: 2000, caption: 'Hello' });
	assert.equal(last.children[0].motion?.keyframes[0].x, 30);
	assert.equal(last.children[0].motion?.keyframes[1].rotation, 210);
	assert.throws(() => canvasEdits('slides', base, [{ type: 'scene', id: second.id, duration: 1000 }]));
	assert.throws(() => canvasEdits('motion', base, [{ type: 'scene', id: second.children[0].id, duration: 1000 }]));
	for (const duration of [-100, 0, 1, 234.5, 600001]) {
		assert.throws(() => canvasEdits('motion', base, [{ type: 'scene', id: second.id, duration }]));
	}
	assert.throws(() => canvasEdits('motion', base, [{ type: 'scene', id: second.id, position: 2 }]));
	for (const invalid of [{ sourceStart: -1 }, { sourceDuration: 0 }, { sourceStart: 599999 }, { ratio: 'any' }, { caption: 123 }, { extra: true }]) {
		const doc = documentFromShapes([{ ...second, scene: { ...second.scene, ...invalid } } as MotionFrame]);
		assert.throws(() => parseCanvasDocument(serializeCanvasDocument(doc)));
	}
});

test('Motion rejects a render plan that changes the requested format or sound', () => {
	const settings = { width: 1280, height: 720, duration: 5000, sound: false, format: 'png' } as const;
	const request = { settings, scenes: [], images: [] };
	const plan = { width: 1280, height: 720, format: 'png', sound: false, frameRate: 1, frames: 1 };
	assert.deepEqual(parseMotionPlan(plan, request), plan);
	for (const override of [{ frames: 2 }, { sound: true }, { format: 'mp4' }, { width: 0 }, { frameRate: NaN }]) {
		assert.throws(() => parseMotionPlan({ ...plan, ...override }, request), /Invalid Motion render plan/);
	}
});

test('Motion streams pinned assets only on demand and stops the producer on cancellation', async () => {
	const controller = new AbortController();
	let reads = 0;
	let closed = false;
	const source = {
		size: 2,
		async *stream() {
			try {
				while (reads < 2) yield Uint8Array.of(++reads);
			} finally { closed = true; }
		},
	};
	const reader = mediaStream(source, controller.signal).getReader();
	assert.equal(reads, 0);
	assert.deepEqual((await reader.read()).value, Uint8Array.of(1));
	controller.abort();
	await assert.rejects(reader.read(), { name: 'AbortError' });
	assert.equal(reads, 1);
	assert.equal(closed, true);
});
