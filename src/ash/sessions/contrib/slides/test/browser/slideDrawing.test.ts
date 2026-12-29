import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { createZip } from '../../../../../base/common/zip.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { office, readOfficePackage } from '../../../../../base/browser/officePackage.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument } from '../../../canvasEditor/common/model/canvasDocument.js';
import { child, drawGeometry, drawText } from '../../browser/slideDrawing.js';
import { equationPreview } from '../../browser/slideEquation.js';

const bounds = { x: 10, y: 10, width: 320, height: 180, rotation: 0 };

test('DrawingML retains leading paragraphs, no-wrap labels, inherited colors and mixed run styles', () => {
	const dom = new JSDOM(`<root>
		<sp><txBody><lstStyle><lvl1pPr><defRPr sz="2400"><solidFill><schemeClr val="bg1"/></solidFill></defRPr></lvl1pPr></lstStyle></txBody></sp>
		<clrScheme><lt1><srgbClr val="FFFFFF"/></lt1></clrScheme>
		<txBody><bodyPr wrap="none" lIns="0" tIns="0"/><p/><p><r><t>Cost </t></r><r><rPr b="1"><solidFill><srgbClr val="993C56"/></solidFill></rPr><t>curve</t></r></p></txBody>
	</root>`, { contentType: 'application/xml' });
	try {
		const root = dom.window.document.documentElement;
		const text = drawText(child(root, 'txBody')!, child(root, 'sp'), undefined, bounds, false, child(root, 'clrScheme'));
		assert.ok(text?.kind === 'text');
		assert.equal(text.text, '\nCost curve');
		assert.equal(text.textAutoResize, 'width');
		assert.equal(text.fontSize, 32);
		assert.deepEqual(text.textRuns?.map(run => [run.start, run.end, run.style.fill, run.style.fontWeight]), [
			[1, 6, '#FFFFFF', 400], [6, 11, '#993C56', 700],
		]);
		const copy = parseCanvasDocument(serializeCanvasDocument(documentFromShapes([text])));
		assert.deepEqual(copy.shapes[0], text);
	} finally { dom.window.close(); }
});

test('DrawingML keeps arrows, line direction and gradients as editable geometry', () => {
	const dom = new JSDOM(`<root>
		<cxnSp><spPr><xfrm flipH="1"/><prstGeom prst="line"/><ln w="19050"><solidFill><srgbClr val="455566"/></solidFill><tailEnd type="triangle"/></ln></spPr></cxnSp>
		<sp><spPr><prstGeom prst="roundRect"/><gradFill><gsLst>
		<gs pos="100000"><srgbClr val="FFFFFF"/></gs><gs pos="0"><srgbClr val="441122"><alpha val="50000"/></srgbClr></gs>
		</gsLst><lin ang="0"/></gradFill></spPr></sp>
	</root>`, { contentType: 'application/xml' });
	try {
		const [line, box] = Array.from(dom.window.document.documentElement.children, element => drawGeometry(element, child(element, 'spPr'), bounds));
		assert.ok(line?.kind === 'path' && box?.kind === 'path');
		assert.equal(line.strokeWidth, 2);
		assert.deepEqual(line.nodes.map(node => node.x), [1, 0]);
		assert.equal(line.nodes[1].endpoint, 'triangle-arrow');
		const fill = box.fills?.[0];
		assert.ok(fill?.type === 'linear');
		assert.deepEqual(fill.stops.map(stop => stop.position), [0, 1]);
		assert.equal(box.nodes.length, 8);
		assert.equal(parseCanvasDocument(serializeCanvasDocument(documentFromShapes([line, box]))).shapes.length, 2);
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
