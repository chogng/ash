import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { createZip } from '../../../../../base/common/zip.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { office, readOfficePackage } from '../../../../../base/browser/officePackage.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument } from '../../../canvasEditor/common/model/canvasDocument.js';
import { PptxImportWorker } from '../../browser/pptxImportWorker.js';
import { drawGeometry, drawText, slideBounds } from '../../browser/slideDrawing.js';
import { equationPreview } from '../../browser/slideEquation.js';

const bounds = { x: 10, y: 10, width: 320, height: 180, rotation: 0 };

function drawing(xml: string) {
	const files = {
		'_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="id1" Type="${office}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
		'ppt/presentation.xml': `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${office}"><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
		'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="${office}/slide" Target="slides/slide1.xml"/></Relationships>`,
		'ppt/slides/slide1.xml': `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${xml}</p:spTree></p:cSld></p:sld>`,
	};
	const archive = createZip(Object.entries(files).map(([path, value]) => ({ path, contents: VSBuffer.fromString(value) })));
	return new PptxImportWorker().$parse(archive.buffer.buffer as ArrayBuffer);
}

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
