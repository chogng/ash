import { slideCurves } from '../../browser/slideCurves.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { PptxHandler } from 'pptx-viewer-core';
import { createZip } from '../../../../../base/common/zip.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { office, openOfficePackage, readOfficePackage } from '../../../../../base/browser/officePackage.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument, type CanvasShape } from '../../../canvasEditor/common/model/canvasDocument.js';
import { presetMotion, type SlideEffect } from '../../common/slideAnimation.js';
import { PptxWorker } from '../../browser/pptxWorker.js';
import { drawAnimations, drawGeometry, drawText, emuPerPixel, powerPointAnimations, powerPointScrollGroups, slideBounds } from '../../browser/slideDrawing.js';
import { equationPreview } from '../../browser/slideEquation.js';

const bounds = { x: 10, y: 10, width: 320, height: 180, rotation: 0 };

function drawingParts(xml: string): Record<string, string> {
	return {
		'_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="id1" Type="${office}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
		'ppt/presentation.xml': `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${office}"><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
		'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="${office}/slide" Target="slides/slide1.xml"/></Relationships>`,
		'ppt/slides/slide1.xml': `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${xml}</p:spTree></p:cSld></p:sld>`,
	};
}

function drawing(xml: string) {
	const files = drawingParts(xml);
	return new PptxWorker({ $readXml: async path => files[path] }).$parse(Object.keys(files));
}

test('PowerPoint writes native click groups, paths and later exits against the painted layer IDs', async () => {
	const page = { width: 1280, height: 720 };
	const animated = (id: string, effect: SlideEffect, step: number, index = 0) => ({
		...bounds, id, kind: 'rectangle' as const, fill: '#abcdef',
		motion: presetMotion(bounds, effect, false, { step, index, after: false, delay: 50 + index * 25 }),
	});
	const title = animated('title', 'rise', 1);
	const shapes = [
		animated('photo', 'grow', 1, 1), animated('mark', 'fade', 0),
		{
			...title, motion: {
				...title.motion, duration: 450, out: {
					step: 2, index: 0, after: true, delay: 125, duration: 750, effect: 'right' as const, exit: true as const,
				}
			}
		},
		animated('badge', 'move', 3),
	];
	const targets = new Map(shapes.map(({ id }, i) => [id, { start: i, end: i + 1, scale: id === 'badge' ? 0.8 : 1 }]));
	const worker = new PptxWorker({ $readXml: async () => assert.fail('Export should not read a source deck') });
	const data = await worker.$export([...slideCurves.value], 'Sequence', page.width * emuPerPixel, page.height * emuPerPixel, [{
		background: '#ffffff', layers: shapes.map(({ id }) => ({ kind: 'addText', args: [id, bounds] })),
		animations: powerPointAnimations(shapes, targets, page),
	}]);
	const [slide] = (await new PptxHandler().load(data)).slides;
	const names = new Map(slide.elements.map(element => [element.id, element.type === 'text' && element.text]));
	assert.deepEqual(slide.nativeAnimations?.map(a => [names.get(a.targetId!), a.presetClass, a.startMode, a.durationMs, a.delayMs]), [
		['mark', 'entr', 'withPrevious', 380, 50],
		['title', 'entr', 'onClick', 450, 50],
		['photo', 'entr', 'withPrevious', 380, 75],
		['title', 'exit', 'afterPrevious', 750, 125],
		['badge', 'path', 'onClick', 1000, 50],
	]);
	assert.equal(slide.nativeAnimations?.at(-1)?.attributeAnimations?.[0].keyframes?.at(-1)?.value, '#ppt_x+0.125000000');
	const tracks = slide.nativeAnimations!;
	assert.equal(tracks[1].attributeAnimations?.[1].keyframes?.[0].value, '#ppt_y+' + 48 / page.height);
	assert.equal(tracks[2].attributeAnimations?.[0].keyframes?.[0].value, '0.8*#ppt_w');
	assert.equal(tracks[3].attributeAnimations?.[0].keyframes?.[1].value, '#ppt_x+' + 72 / page.width);
	assert.equal(tracks[1].effectFilter?.raw, 'fade');
	const animate = drawAnimations(slide, page, () => assert.fail('Unexpected unsupported animation'));
	const restored: CanvasShape[] = [];
	for (const element of slide.elements) {
		restored.push({ ...bounds, id: element.id, kind: 'rectangle', fill: '#abcdef' });
		animate(element.id, restored, restored.length - 1);
	}
	assert.deepEqual(restored.map(shape => shape.motion?.cue?.effect), ['grow', 'fade', 'rise', 'move']);
	assert.equal(restored[2].motion?.out?.effect, 'right');
	assert.equal(restored[2].motion?.out?.after, true);
	assert.equal(restored[3].motion?.keyframes.at(-1)?.x, bounds.x + 160);
	assert.equal(restored[3].motion?.cue?.easing, 'ease-in-out');
});

test('PowerPoint keeps CSS timing distinct for simultaneous moves and a clipped scroll', async () => {
	const page = { width: 1280, height: 720 };
	const curves = ['ease', 'ease-in-out', 'ease-in', 'ease-out', 'linear'] as const;
	const worker = new PptxWorker({ $readXml: async () => assert.fail() });
	const data = await worker.$export([...slideCurves.value], 'Curves', page.width * emuPerPixel, page.height * emuPerPixel, [{
		background: '#ffffff', layers: curves.map(() => ({ kind: 'addShape', args: ['rect', bounds] })),
		animations: curves.map((easing, layer) => ({
			easing, layer, trigger: layer ? 'withPrevious' : 'onClick', durationMs: 4000,
			motionPath: layer === 1 ? 'M 0 0 L 0 -0.3333333333333333 E' : 'M 0 0 L 0.15625 0 E',
		})),
	}]);
	const [slide] = (await new PptxHandler().load(data)).slides;
	const animate = drawAnimations(slide, page, () => assert.fail('Unrecognized movement'));
	const shapes: CanvasShape[] = [];
	for (const element of slide.elements) {
		shapes.push({ ...bounds, id: element.id, kind: 'rectangle', fill: '#abcdef' });
		animate(element.id, shapes, shapes.length - 1);
	}
	assert.deepEqual(shapes.map(shape => shape.motion?.cue?.easing), curves);
	assert.ok(Math.abs(shapes[1].motion!.keyframes.at(-1)!.y - bounds.y + 240) < 0.001);
	assert.equal(slide.nativeAnimations?.[0].attributeAnimations?.[0].keyframes?.[16].tm, 31250);
	assert.equal(slide.nativeAnimations?.[1].attributeAnimations?.[0].keyframes?.[16].tm, 50000);
});

test('PowerPoint preserves path offsets and scrolls along the rotated local axis', async () => {
	const page = { width: 1280, height: 720 };
	const motion = presetMotion(bounds, 'move', false, { step: 1, index: 0, after: false, delay: 0 });
	const first = motion.keyframes[0];
	const scrolls = [
		{ rotation: 30, dx: 120, dy: -120 * Math.sqrt(3) },
		{ rotation: 90, dx: 240, dy: 0 },
		{ rotation: 180, dx: 0, dy: 240 },
		{ rotation: -30, dx: -120, dy: -120 * Math.sqrt(3) },
		{ rotation: -90, dx: -240, dy: 0 },
	];
	const shapes: CanvasShape[] = [
		{
			...bounds, id: 'arc', kind: 'rectangle', fill: '#0000ff', motion: {
				...motion, keyframes: [first, { ...first, offset: .5, x: 90, y: -170 }, { ...first, offset: 1, x: 330 }],
			}
		},
		...scrolls.map(({ rotation }, i): CanvasShape => ({
			...bounds, id: 'scroll' + i, rotation, kind: 'frame', fill: '#ffffff', clip: true, children: [],
			motion: presetMotion({ ...bounds, rotation }, 'scroll', false, { step: 1, index: i + 1, after: false, delay: 0 }),
		})),
	];
	const animations = powerPointAnimations(shapes, new Map(shapes.map(({ id }, layer) => [id, {
		start: layer, end: layer + 1, scale: 1, scroll: layer ? { layer, distance: 240 } : undefined,
	}])), page);
	const worker = new PptxWorker({ $readXml: async () => assert.fail() });
	const data = await worker.$export([...slideCurves.value], 'Arc', page.width * emuPerPixel, page.height * emuPerPixel, [{
		background: '#ffffff', layers: shapes.map(() => ({ kind: 'addShape', args: ['rect', bounds] })), animations,
	}]);
	const [slide] = (await new PptxHandler().load(data)).slides;
	const animate = drawAnimations(slide, page, () => assert.fail('Unrecognized path'));
	const restored: CanvasShape[] = [];
	for (const element of slide.elements) {
		restored.push({ ...bounds, id: element.id, kind: 'rectangle', fill: '#abcdef' });
		animate(element.id, restored, restored.length - 1);
	}
	const peak = restored[0].motion!.keyframes.find(frame => frame.offset === .5)!;
	assert.deepEqual([peak.x, peak.y], [90, -170]);
	for (const [i, { rotation, dx, dy }] of scrolls.entries()) {
		const end = restored[i + 1].motion!.keyframes.at(-1)!;
		assert.ok(Math.abs(end.x - bounds.x - dx) < .001, 'Horizontal displacement at ' + rotation);
		assert.ok(Math.abs(end.y - bounds.y - dy) < .001, 'Vertical displacement at ' + rotation);
	}
});

test('nested scrolls rotate around each group center and apply the combined scale once', () => {
	const viewport = { x: 10, y: 20, width: 80, height: 60, rotation: 0 };
	const scroll: CanvasShape = {
		...viewport, id: 'viewport', kind: 'frame', clip: true, fill: '#ffffff', children: [],
		motion: presetMotion(viewport, 'scroll', false, { step: 1, index: 0, after: false, delay: 0 }),
	};
	const group = { kind: 'group' as const, rotation: 90, contentWidth: 200, contentHeight: 200, fill: '#ffffff' };
	const inner: CanvasShape = { ...group, id: 'inner', x: 40, y: 60, width: 80, height: 80, children: [scroll] };
	const outer: CanvasShape = { ...group, id: 'outer', x: 100, y: 50, width: 400, height: 400, children: [inner] };
	const [parent] = powerPointScrollGroups([outer]);
	assert.ok(parent.kind === 'group');
	const child = parent.children[0];
	assert.ok(child.kind === 'group');
	assert.deepEqual([parent.rotation, child.rotation, child.x, child.y], [0, 0, 60, 40]);
	const frame = child.children[0];
	assert.deepEqual([frame.rotation, frame.x, frame.y], [180, 110, 120]);
	const scale = parent.width / parent.contentWidth * child.width / child.contentWidth;
	const [animation] = powerPointAnimations([parent], new Map([
		[frame.id, { start: 0, end: 3, scale, scroll: { layer: 1, distance: 100 } }],
	]), { width: 1280, height: 720 });
	assert.equal(animation.layer, 1);
	assert.equal(Number(animation.motionPath!.split(' ')[5]) * 720, 80);
	assert.equal(outer.rotation, 90);
});

test('parent movement adds to scrolling and automatic steps wait for the whole group', async () => {
	const page = { width: 1280, height: 720 };
	const targets = new Map([
		['group', { start: 0, end: 5, scale: 1 }],
		['frame', { start: 0, end: 3, scale: 1, scroll: { layer: 1, distance: 180, coverEnd: 5 } }],
	]);
	const worker = new PptxWorker({ $readXml: async () => assert.fail() });
	for (const effect of ['move', 'fade'] as const) {
		const fade = effect === 'fade';
		const scroll = presetMotion(bounds, 'scroll', false, { step: fade ? 2 : 1, index: 1, after: fade, delay: 0 });
		const parent = presetMotion(bounds, effect, false, { step: 1, index: 0, after: false, delay: 50 });
		const group: CanvasShape = {
			...bounds, id: 'group', kind: 'group', contentWidth: 320, contentHeight: 180, fill: '#ffffff',
			children: [{ ...bounds, id: 'frame', kind: 'frame', rotation: 30, clip: true, fill: '#ffffff', children: [], motion: scroll }],
			motion: { ...parent, duration: 800, out: { effect: 'fade', exit: true, step: 3, index: 0, after: false, delay: 0, duration: 500 } },
		};
		const animations = powerPointAnimations([group], targets, page);
		assert.deepEqual(animations.map(a => a.layer), fade ? [0, 1, 2, 1, 0, 1, 2] : [0, 1, 2, 3, 4, 1, 0, 1, 2]);
		const data = await worker.$export([...slideCurves.value], 'Parent', page.width * emuPerPixel, page.height * emuPerPixel, [{
			background: '#ffffff', layers: Array.from({ length: 5 }, () => ({ kind: 'addShape', args: ['rect', bounds] })), animations,
		}]);
		const [slide] = (await new PptxHandler().load(data)).slides;
		const tracks = slide.nativeAnimations!;
		const content = tracks.at(-4)!;
		assert.equal(content.startMode, fade ? 'afterPrevious' : 'withPrevious');
		assert.equal(content.parGroupDelayMs, fade ? 850 : 0);
		assert.equal(content.attributeAnimations?.[0].keyframes?.at(-1)?.value, fade ? '#ppt_x+0.070312500' : '0+0.070312500');
		assert.equal(tracks.at(-3)!.startMode, 'onClick');
	}
});

test('PowerPoint rotates the scroll vector and scales each layer around the same group center', async () => {
	const page = { width: 1000, height: 500 };
	const targets = new Map([
		['group', { start: 0, end: 3, scale: 1, center: { x: 200, y: 150 } }],
		['frame', { start: 0, end: 2, scale: 1, scroll: { layer: 0, distance: 100, coverEnd: 3 } }],
	]);
	const worker = new PptxWorker({ $readXml: async () => assert.fail() });
	for (const mode of ['simultaneous', 'separate', 'grow', 'pop']) {
		const spin = mode === 'simultaneous' || mode === 'separate';
		const parent = presetMotion(bounds, spin ? 'move' : mode === 'pop' ? 'pop' : 'grow', false);
		const motion = spin ? { ...parent, keyframes: [parent.keyframes[0], { ...parent.keyframes[0], offset: 1, rotation: 90 }] } : parent;
		const group: CanvasShape = {
			...bounds, id: 'group', kind: 'group', contentWidth: 320, contentHeight: 180, fill: '#ffffff', motion,
			children: [{
				...bounds, id: 'frame', kind: 'frame', clip: true, fill: '#ffffff',
				children: [{ ...bounds, y: 100, id: 'strip', kind: 'rectangle', fill: '#abcdef' }],
				motion: presetMotion(bounds, 'scroll', false, { step: mode === 'separate' ? 2 : 1, index: 1, after: false, delay: 0 }),
			}],
		};
		const layers = [200, 150, 300].map(y => ({ kind: 'addShape' as const, args: ['rect' as const, { ...bounds, x: 40, y: y - 90 }] as ['rect', typeof bounds] }));
		const animations = powerPointAnimations([group], targets, page, layers);
		const end = animations[0].transform!.points.at(-1)!.values;
		const scroll = animations[3].transform!.points.at(-1)!.values;
		assert.equal(animations[3].trigger, mode === 'separate' ? 'onClick' : 'withPrevious');
		assert.ok(Math.abs((end[0] + scroll[0]) * page.width - (spin ? 50 : 0)) < .001);
		assert.ok(Math.abs((end[1] + scroll[1]) * page.height - (spin ? -50 : -100)) < .001);
		const data = await worker.$export([...slideCurves.value], 'Transforms', page.width * emuPerPixel, page.height * emuPerPixel, [{ background: '#ffffff', layers, animations }]);
		const [slide] = (await new PptxHandler().load(data)).slides;
		const effects = slide.nativeAnimations!;
		assert.equal(effects.length, 4);
		const track = effects[0].attributeAnimations!.find(a => a.attrName === (spin ? 'r' : 'ppt_w'))!;
		assert.equal(track.keyframes!.length, 65);
		if (spin) assert.equal(Number(track.keyframes!.at(-1)!.value), 90);
		else {
			assert.equal(track.keyframes![0].value, mode === 'grow' ? '0.800000000*#ppt_w' : '0.500000000*#ppt_w');
			assert.equal(effects[2].effectFilter, undefined);
		}
	}
});

test('PowerPoint composes nested rotation, scaling and scrolling in hierarchy order', async () => {
	const page = { width: 1000, height: 500 };
	const targets = new Map([
		['outer', { start: 0, end: 1, scale: 1, center: { x: 200, y: 200 } }],
		['inner', { start: 0, end: 1, scale: 1, center: { x: 260, y: 240 } }],
		['frame', { start: 0, end: 1, scale: 1, scroll: { layer: 0, distance: 100 } }],
	]);
	const layers = [{ kind: 'addShape' as const, args: ['rect', { ...bounds, x: 140, y: 210 }] as ['rect', typeof bounds] }];
	const worker = new PptxWorker({ $readXml: async () => assert.fail() });
	for (const reverse of [false, true]) {
		const group = { ...bounds, kind: 'group' as const, contentWidth: 320, contentHeight: 180, fill: '#ffffff' };
		const initial = presetMotion(bounds, 'move', false);
		const spin = { ...initial, keyframes: [initial.keyframes[0], { ...initial.keyframes[0], offset: 1, rotation: 90 }] };
		const zoom = { ...presetMotion(bounds, 'grow', false), duration: 1000, cue: { ...initial.cue, effect: 'grow' as const, index: 1 } };
		const frame: CanvasShape = {
			...bounds, id: 'frame', kind: 'frame', clip: true, fill: '#ffffff', children: [],
			motion: presetMotion(bounds, 'scroll', false, { step: 1, index: 2, after: false, delay: 0 })
		};
		const inner = { ...group, id: 'inner', motion: reverse ? spin : zoom, children: [frame] };
		const outer = { ...group, id: 'outer', motion: reverse ? zoom : spin, children: [inner] };
		const animations = powerPointAnimations([outer], targets, page, layers);
		assert.deepEqual(animations.map(a => a.trigger), ['onClick', 'withPrevious', 'withPrevious']);
		assert.equal(animations[0].entrance, 'zoomIn');
		assert.deepEqual(animations.map(a => a.additiveMotion), [false, true, true]);
		const position = (axis: number) => 300 + animations.reduce((sum, a) => sum + a.transform!.points[32].values[axis], 0) * (axis ? page.height : page.width);
		// Halfway through, the layer center has scrolled from (300,300) to (300,250).
		const expected = reverse ? [254 + 27 * Math.SQRT1_2, 236 + 45 * Math.SQRT1_2] : [200 + 47 * Math.SQRT1_2, 200 + 145 * Math.SQRT1_2];
		for (const axis of [0, 1]) assert.ok(Math.abs(position(axis) - expected[axis]) < .001);
		const data = await worker.$export([...slideCurves.value], 'Nested', page.width * emuPerPixel, page.height * emuPerPixel, [{ background: '#ffffff', layers, animations }]);
		const [slide] = (await new PptxHandler().load(data)).slides;
		assert.deepEqual(slide.nativeAnimations?.map(a => a.startMode), ['onClick', 'withPrevious', 'withPrevious']);
	}
});

test('expanded groups share a trigger, scroll only moves the content and a reversed cue suppresses its later exit', () => {
	const group = presetMotion(bounds, 'pop', true, { step: 1, index: 0, delay: 0, after: false });
	const shapes: CanvasShape[] = [
		{
			...bounds, id: 'group', kind: 'group', contentWidth: 320, contentHeight: 180, fill: '#ffffff', children: [], motion: {
				...group, out: { effect: 'fade', exit: true, step: 2, index: 0, after: false, delay: 0, duration: 380 },
			}
		},
		{ ...bounds, id: 'scroll', kind: 'frame', clip: true, fill: '#ffffff', children: [], motion: presetMotion(bounds, 'scroll', false, { step: 3, index: 0, after: true, delay: 0 }) },
	];
	const animations = powerPointAnimations(shapes, new Map([
		['group', { start: 3, end: 5, scale: 1 }],
		['scroll', { start: 0, end: 3, scale: 0.5, scroll: { layer: 1, distance: 360 } }],
	]), { width: 1280, height: 720 });
	assert.deepEqual(animations.map(a => [a.layer, a.trigger, a.exit ?? a.motionPath]), [
		[3, 'onClick', 'bounceOut'], [4, 'withPrevious', 'bounceOut'], [1, 'afterPrevious', 'M 0 0 L 0 -0.25 E'],
	]);
});

test('reading a slide reads only its requested XML parts, once each', async () => {
	const files = drawingParts('');
	files['ppt/presentation.xml'] = files['ppt/presentation.xml'].replace('</p:sldIdLst>', '<p:sldId id="257" r:id="s2"/></p:sldIdLst>');
	files['ppt/_rels/presentation.xml.rels'] = files['ppt/_rels/presentation.xml.rels'].replace('</Relationships>',
		`<Relationship Id="s2" Type="${office}/slide" Target="slides/slide2.xml"/></Relationships>`);
	files['ppt/slides/slide2.xml'] = files['ppt/slides/slide1.xml'];
	files['unused.xml'] = 'unreferenced';
	const reads: string[] = [];
	const worker = new PptxWorker({ $readXml: async path => { reads.push(path); return files[path]; } });
	const preview = await worker.$parse(Object.keys(files), [0]);
	assert.deepEqual(preview.slides.map(slide => slide.id), ['ppt/slides/slide1.xml']);
	assert.ok(reads.includes('ppt/slides/slide1.xml'));
	assert.ok(!reads.includes('ppt/slides/slide2.xml'));
	assert.ok(!reads.includes('unused.xml'));
	assert.equal(reads.length, new Set(reads).size);
	reads.length = 0;
	const second = await worker.$parse(Object.keys(files), [1]);
	assert.deepEqual(second.slides.map(slide => slide.id), ['ppt/slides/slide2.xml']);
	assert.ok(!reads.includes('ppt/slides/slide1.xml'));
});

test('the XML host strips external relationships and refuses markup declarations and binary parts', async () => {
	const dom = new JSDOM();
	const files = drawingParts('');
	files['ppt/slides/_rels/slide1.xml.rels'] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
		<Relationship Id="internal" Type="${office}/image" Target="../media/photo.png"/>
		<Relationship Id="remote" Type="${office}/image" TargetMode="External" Target="https://example.invalid/remote.png"/>
	</Relationships>`;
	files['ppt/media/photo.png'] = 'image';
	files['ppt/embeddings/ignored.xml'] = 'object';
	files['unused.xml'] = '<!DOCTYPE item><item/>';
	const archive = createZip(Object.entries(files).map(([path, text]) => ({ path, contents: VSBuffer.fromString(text) })));
	try {
		const owner = dom.window.document;
		const source = await openOfficePackage(archive.buffer, new AbortController().signal, () => { throw new Error('invalid package'); }, { discardEmbeddings: true });
		assert.equal((await source.readMain(owner)).document.documentElement.localName, 'presentation');
		const rels = await source.readXml('ppt/slides/_rels/slide1.xml.rels', owner);
		assert.match(rels, /internal/);
		assert.doesNotMatch(rels, /remote/);
		for (const path of ['ppt/media/photo.png', 'ppt/embeddings/ignored.xml', 'unknown.xml']) {
			assert.ok(!source.xmlPaths.includes(path));
			await assert.rejects(source.readXml(path, owner), /invalid package/);
		}
		await assert.rejects(source.readXml('unused.xml', owner), /invalid package/);
	} finally { dom.window.close(); }
});

test('DrawingML retains leading paragraphs, no-wrap labels, inherited colors and mixed run styles', async () => {
	const deck = await drawing(`<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/></p:nvSpPr>
		<p:spPr><a:xfrm><a:off x="95250" y="95250"/><a:ext cx="3048000" cy="1714500"/></a:xfrm></p:spPr>
		<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0"/><a:lstStyle><a:lvl1pPr><a:defRPr sz="2400"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>
		<a:p/><a:p><a:r><a:t>Cost </a:t></a:r><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="993C56"/></a:solidFill></a:rPr><a:t>curve</a:t></a:r></a:p></p:txBody>
	</p:sp>`);
	const shape = deck.slides[0].elements[0];
	assert.ok(shape.type === 'text' || shape.type === 'shape');
	assert.deepEqual(slideBounds(shape), bounds);
	const text = drawText(shape, bounds);
	assert.ok(text?.kind === 'text');
	assert.equal(text.text, '\nCost curve');
	assert.equal(text.textAutoResize, 'width');
	assert.equal(text.fontSize, 32);
	assert.deepEqual(text.textRuns?.map(run => [run.start, run.end, run.style.fill, run.style.fontWeight]), [
		[1, 6, '#FFFFFF', 400], [6, 11, '#993C56', 700],
	]);
	const copy = parseCanvasDocument(serializeCanvasDocument(documentFromShapes([text])));
	assert.deepEqual(copy.shapes[0], text);
});

test('Rounded shape labels preserve the next paragraph spacing and do not inherit the first run weight', () => {
	const shape = {
		...bounds, id: 'label', type: 'shape' as const, shapeType: 'roundRect', shapeAdjustments: { adj: 10000 },
		textStyle: { fontSize: 28, bold: true, bodyInsetLeft: 10, bodyInsetRight: 10, vAlign: 'middle' as const },
		textSegments: [
			{ text: 'Step one', style: { fontSize: 28, bold: true }, paragraphProperties: { paragraphSpacingAfter: 10 } },
			{ text: '\n', style: {} },
			{ text: 'Try another direction.', style: { fontSize: 20 }, paragraphProperties: { paragraphSpacingBefore: 2 } },
		],
	};
	const text = drawText(shape, bounds);
	assert.ok(text?.kind === 'text');
	assert.ok(text.width < bounds.width - 20);
	assert.equal(text.text, 'Step one\nTry another direction.');
	assert.deepEqual(text.textRuns?.map(run => [run.style.paragraphSpacing, run.style.fontWeight]), [[0, 700], [12, 400]]);
	const label = drawText({ ...shape, textSegments: shape.textSegments.slice(0, 1) }, { ...bounds, height: 52 });
	assert.equal(label?.width, bounds.width - 20);
});

test('DrawingML keeps arrows, line direction and gradients as editable geometry', async () => {
	const deck = await drawing(`<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="2" name="Line"/></p:nvCxnSpPr>
		<p:spPr><a:xfrm flipH="1"><a:off x="0" y="0"/><a:ext cx="3048000" cy="1714500"/></a:xfrm>
		<a:prstGeom prst="line"/><a:ln w="19050"><a:solidFill><a:srgbClr val="455566"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>
		<p:sp><p:nvSpPr><p:cNvPr id="3" name="Box"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3048000" cy="1714500"/></a:xfrm>
		<a:prstGeom prst="roundRect"/><a:gradFill><a:gsLst>
		<a:gs pos="100000"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="0"><a:srgbClr val="441122"><a:alpha val="50000"/></a:srgbClr></a:gs>
		</a:gsLst><a:lin ang="0"/></a:gradFill></p:spPr></p:sp>`);
	const [line, box] = deck.slides[0].elements.map(element => {
		assert.ok(element.type === 'connector' || element.type === 'shape');
		return drawGeometry(element, bounds);
	});
	assert.ok(line?.kind === 'path' && box?.kind === 'path');
	assert.equal(line.strokeWidth, 2);
	assert.deepEqual(line.nodes.map(node => node.x), [1, 0]);
	assert.equal(line.nodes[1].endpoint, 'triangle-arrow');
	const fill = box.fills?.[0];
	assert.ok(fill?.type === 'linear');
	assert.deepEqual(fill.stops.map(stop => stop.position), [0, 1]);
	assert.equal(fill.stops[0].color, '#44112280');
	assert.equal(box.nodes.length, 8);
	assert.equal(parseCanvasDocument(serializeCanvasDocument(documentFromShapes([line, box]))).shapes.length, 2);
});

test('Only opt-in importers discard embedded documents, and ActiveX is always rejected', async () => {
	const dom = new JSDOM();
	const read = (path: string, discardEmbeddings?: boolean) => {
		const archive = createZip([
			{ path: '_rels/.rels', contents: VSBuffer.fromString(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="id1" Type="${office}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`) },
			{ path: 'ppt/presentation.xml', contents: VSBuffer.fromString('<presentation/>') },
			{ path, contents: VSBuffer.fromString('ignored') },
		]);
		return readOfficePackage(archive.buffer, dom.window.document, new AbortController().signal, () => { throw new Error('invalid package'); }, { discardEmbeddings });
	};
	try {
		const embedded = 'ppt/embeddings/object.bin';
		await assert.rejects(read(embedded), /invalid package/);
		assert.equal((await read(embedded, true)).files.has(embedded), false);
		await assert.rejects(read('ppt/activeX/control.bin', true), /invalid package/);
	} finally { dom.window.close(); }
});

test('Equation previews accept bounded text records and reject malformed or unknown drawing records', () => {
	const data = new Uint8Array(122);
	const view = new DataView(data.buffer);
	const word = (offset: number, value: number) => view.setUint16(offset, value, true);
	view.setUint32(0, 0x9ac6cdd7, true);
	word(10, 320); word(12, 180); word(24, 9); word(32, 1);
	let cursor = 40;
	function record(kind: number, length: number) {
		const start = cursor;
		view.setUint32(start, length / 2, true);
		word(start + 4, kind);
		cursor += length;
		return start + 6;
	}
	word(record(0x012e, 8), 25);
	const font = record(0x02fb, 32);
	word(font, -32);
	data.set(new TextEncoder().encode('Symbol'), font + 18);
	record(0x012d, 8);
	word(record(0x0214, 10), 90);
	const text = record(0x0a32, 18);
	word(text + 4, 1);
	data[text + 8] = 0x71;
	word(text + 10, 18);
	const end = record(0, 6);
	const group = equationPreview(data.subarray(0, cursor), bounds);
	assert.ok(group?.kind === 'group' && group.children[0].kind === 'text');
	assert.equal(group.children[0].text, '\u03b8');
	assert.equal(equationPreview(data.subarray(0, cursor - 1), bounds), undefined);
	word(end - 2, 0x7fff);
	assert.equal(equationPreview(data, bounds), undefined);
});
