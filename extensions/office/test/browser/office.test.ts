import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { createZip, VSBuffer } from '../../../../sdk/builtin-editor/office.js';
import { office, openOfficePackage, readOfficePackage } from '../../browser/officePackage.js';
import { openPowerPointPreview } from '../../browser/powerPoint/api.js';
import { openWordDocument, readWordExcerpt, updateWordText, writeWordContent } from '../../browser/word/api.js';
import { TestWebWorkerService } from '../../../../src/ash/platform/webWorker/test/browser/testWebWorkerService.js';
import { readSlide } from '../../browser/powerPoint/drawing.js';
import { PptxWorker } from '../../browser/powerPoint/pptxWorker.js';
import { XlsImportWorker } from '../../browser/excel/xlsImportWorker.js';
import { xlsFixture } from './excelFixture.js';
import { drawingParts } from './powerPointFixture.js';

test('XLS import rejects renamed text and oversized sparse worksheets without importing a partial table', async () => {
	const reader = new XlsImportWorker();
	assert.deepEqual(reader.$open(new TextEncoder().encode('A,B\n1,2')), []);
	reader.$open(xlsFixture(true));
	assert.deepEqual(reader.$worksheet('销售明细', 100, 1000), { error: 'size' });
	assert.deepEqual(reader.$worksheet('unknown', 100, 1000), { error: 'invalid' });
});

test('PowerPoint projects nested drawing, media and timing data before crossing the worker boundary', () => {
	// A native property that cannot cross a structured-clone boundary catches accidental object spreads.
	const extra = { nativeOnly: () => assert.fail() };
	const box = { ...extra, x: 10, xEmu: 100000, y: 20, width: 200, height: 100 };
	const image = { ...extra, imageData: 'private bytes', imageEffects: { ...extra, alphaModFix: 65 }, cropLeft: .2 };
	const stops = [{ ...extra, color: '#222222', position: 10 }, { ...extra, color: '#ffffff', position: 100 }];
	const slide = readSlide({
		...extra, id: 'slide', rId: 'r1', slideNumber: 1,
		backgroundGradientFill: { ...extra, fillGradientStops: stops }, backgroundImagePath: 'bg.png', backgroundImageProperties: image,
		elements: [{
			...box, id: 'group', type: 'group', children: [
				{
					...box, id: 'label', type: 'shape', shapeType: 'roundRect', shapeAdjustments: { adj: 10000 },
					shapeStyle: { ...extra, fillGradientStops: stops, shadowColor: '#123456', shadowBlur: 3 },
					textSegments: [
						{ ...extra, text: 'one', style: { ...extra, bold: true }, paragraphProperties: { ...extra, align: 'right', paragraphSpacingAfter: 10 } },
						{ ...extra, text: 'two', style: { ...extra, characterSpacing: 150, lineSpacingExactPt: 12 } },
					],
				},
				{ ...box, ...image, id: 'photo', type: 'picture', imagePath: 'photo.png' },
				{ ...box, id: 'movie', type: 'media', mediaType: 'video', mediaPath: 'clip.mp4', posterFramePath: 'poster.png' },
			],
		}],
		nativeAnimations: [{ ...extra, presetClass: 'entr', targetId: 'label', presetId: 2, presetSubtype: 8, startMode: 'onClick' }],
	}, { width: 1280, height: 720 });
	const copy = structuredClone(slide);
	assert.equal(copy.partial, false);
	assert.equal(copy.backgroundImage?.opacity, .65);
	assert.equal(copy.backgroundGradient?.stops[0].position, .1);
	assert.ok(!JSON.stringify(copy).includes('private bytes'));
	const group = copy.elements[0];
	assert.equal(group.kind, 'group');
	assert.equal(group.bounds.x, 100000 / 9525);
	const [label, photo, movie] = group.children;
	assert.equal(label.bounds.x, 10);
	assert.equal(label.kind, 'drawing');
	assert.equal(label.drawing.radius, 10);
	assert.equal(label.drawing.shadow?.blur, 3);
	const [first, second] = label.drawing.text!.runs;
	assert.equal(first.spaceAfter, 10);
	assert.equal(second.alignment, 'right');
	assert.equal(second.bold, undefined);
	assert.equal(second.letterSpacing, 2);
	assert.equal(second.lineHeight, 16);
	assert.equal(photo.kind, 'picture');
	assert.equal(photo.picture.crop.x, .2);
	assert.equal(movie.kind, 'picture');
	assert.equal(movie.picture.video?.id, 'clip.mp4');
	assert.deepEqual(copy.animations.map(cue => [cue.targetId, cue.effect, cue.start]), [['label', 'flyFromLeft', 'onClick']]);
});

test('PowerPoint marks unsupported content and drops linked media targets without losing the poster', () => {
	const box = { x: 0, y: 0, width: 320, height: 180 };
	const base = { id: 'slide', rId: 'r1', slideNumber: 1 };
	const linked = readSlide({
		...base, elements: [{
			...box, type: 'media', id: 'clip', mediaType: 'video', isLinked: true, mediaPath: 'https://example.invalid/clip.mp4', posterFramePath: 'poster.png',
		}]
	}, box);
	assert.equal(linked.partial, true);
	const poster = linked.elements[0];
	assert.equal(poster.kind, 'picture');
	assert.equal(poster.picture.imageId, 'poster.png');
	assert.equal(poster.picture.video, undefined);
	const unknown = readSlide({ ...base, elements: [{ ...box, type: 'unknown', id: 'other' }] }, box);
	assert.equal(unknown.partial, true);
	assert.deepEqual(unknown.elements, []);
	const interactive = readSlide({ ...base, elements: [], nativeAnimations: [{ targetId: 'clip', presetClass: 'entr', triggerShapeId: 'other' }] }, box);
	assert.equal(interactive.partial, true);
	assert.deepEqual(interactive.animations, []);
});

test('PowerPoint maps bitmap padding, equations and unsupported video into editor-ready pictures', () => {
	const box = { x: 0, y: 0, width: 200, height: 100 };
	const slide = readSlide({
		id: 'p1', rId: 'r1', slideNumber: 1, elements: [
			{ ...box, type: 'picture', id: 'p', imagePath: 'media/formula.WMF', cropLeft: -.25, cropRight: .25 },
			{ ...box, type: 'media', id: 'm', mediaType: 'video', mediaPath: 'media/video.avi', posterFramePath: 'media/poster.png' },
			{ ...box, type: 'picture', id: 'empty', imagePath: 'empty.png', cropTop: 1 },
		]
	}, box);
	assert.equal(slide.partial, true);
	assert.equal(slide.elements.length, 2);
	const [formula, video] = slide.elements;
	assert.equal(formula.kind, 'picture');
	assert.equal(formula.picture.name, 'formula.WMF');
	assert.equal(formula.picture.equation, true);
	assert.deepEqual(formula.picture.crop, { x: 0, y: 0, width: .75, height: 1 });
	assert.deepEqual(formula.picture.placement, { x: .25, y: 0, width: .75, height: 1 });
	assert.equal(video.kind, 'picture');
	assert.equal(video.picture.video, undefined);
	assert.equal(video.picture.imageId, 'media/poster.png');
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

test('a cover preview reads only the embedded image and respects cancellation before worker creation', async () => {
	const dom = new JSDOM();
	try {
		const controller = new AbortController();
		const workers = new TestWebWorkerService(() => assert.fail('Preview must not start a parser'));
		const image = VSBuffer.fromString('preview');
		const archive = createZip([{ path: 'docProps/thumbnail.png', contents: image }]);
		const preview = await openPowerPointPreview(workers, dom.window.document, new Blob([archive.buffer.slice()]), controller.signal);
		assert.deepEqual([...preview.thumbnail!], [...image.buffer]);
		controller.abort();
		await assert.rejects(preview.firstPage(), { name: 'AbortError' });
	} finally { dom.window.close(); }
});

test('Word image extents use HTML dimensions and reject missing dimensions', async () => {
	const dom = new JSDOM('<article><p><img width="48" height="32" src="data:image/png;base64,iVBORw0KGgo="></p></article>');
	try {
		const owner = dom.window.document;
		const signal = new AbortController().signal;
		const encode = () => writeWordContent(owner.querySelector('article')!, { headings: 'serif', text: 'sans' }, signal);
		const pkg = await readOfficePackage(encode(), owner, signal, () => assert.fail());
		const extent = pkg.document.getElementsByTagName('wp:extent')[0];
		assert.equal(extent.getAttribute('cx'), '457200');
		assert.equal(extent.getAttribute('cy'), '304800');
		owner.querySelector('img')!.removeAttribute('width');
		assert.throws(encode);
	} finally { dom.window.close(); }
});

const sourcePart = { name: 'notes', namespace: 'urn:example:notes' };

test('Word content round trips without any editor or private draft data', async () => {
	const dom = new JSDOM('<article><h1>Agenda</h1><p>Notes</p></article>');
	try {
		const owner = dom.window.document;
		const signal = new AbortController().signal;
		const bytes = writeWordContent(owner.querySelector('article')!, { headings: 'serif', text: 'sans' }, signal);
		const document = await openWordDocument(bytes, owner, signal);
		assert.equal(document.hasSource(sourcePart), false);
		const result = await document.readContent(async () => assert.fail('No images'));
		assert.equal(result.querySelector('h1')?.textContent, 'Agenda');
		assert.equal(result.querySelector('p')?.textContent, 'Notes');
	} finally { dom.window.close(); }
});

test('Word snapshot recovery retains the styled text between separate changes', async () => {
	const dom = new JSDOM('<article><p>Alpha<strong>Keep</strong>Omega</p></article>');
	try {
		const owner = dom.window.document;
		const signal = new AbortController().signal;
		const bytes = writeWordContent(owner.querySelector('article')!, { headings: 'serif', text: 'sans' }, signal);
		const result = await updateWordText(bytes, 'OneKeepTwo', owner, signal);
		const document = await openWordDocument(result, owner, signal);
		const html = await document.readContent(async () => assert.fail());
		assert.equal(html.querySelector('strong, b')?.textContent, 'Keep');
	} finally { dom.window.close(); }
});

test('Word keeps the original package private and invalidates a stale draft after a text edit', async () => {
	const dom = new JSDOM('<article><p>First</p><p>Last</p></article>');
	try {
		const owner = dom.window.document;
		const signal = new AbortController().signal;
		const bytes = writeWordContent(owner.querySelector('article')!, { headings: 'serif', text: 'sans' }, signal, { ...sourcePart, text: 'Private draft' });
		const document = await openWordDocument(bytes, owner, signal);
		assert.ok(!('pkg' in document) && !('paragraphs' in document));
		assert.equal(document.readSource(sourcePart)?.text, 'Private draft');
		assert.equal(document.readSource(sourcePart)?.matchesBody, true);
		assert.equal(document.readSource({ ...sourcePart, namespace: 'urn:other' }), undefined);
		assert.deepEqual(await readWordExcerpt(bytes, owner, signal, 1), ['First']);
		const source = 'First\nMiddle\nLast';
		const updated = await updateWordText(bytes, source, owner, signal);
		const changed = await openWordDocument(updated, owner, signal);
		assert.equal(changed.text, source);
		assert.equal(changed.readSource(sourcePart)?.matchesBody, false);
		assert.equal(document.text, 'First\nLast');
		assert.throws(() => document.apply([{ start: 0, end: 3, text: 'A' }, { start: 2, end: 4, text: 'B' }]));
		assert.equal(document.text, 'First\nLast');
	} finally { dom.window.close(); }
});
