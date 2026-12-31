import { createDocsPackage } from '../../browser/docsWriter.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { unzipFiles } from '../../../../../base/browser/zip.js';
import { decodeBase64 } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { docx } from './docsFixture.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { openWordDocument } from '../../../../../../../extensions/office/browser/word/api.js';
import { documentEditRanges } from '../../browser/docsDocument.js';
import { DocsWorkingCopy } from '../../browser/docsWorkingCopy.js';
import { isLocalDocx } from '../../common/docs.js';

const resource = URI.file('/reports/example.DOCX');
const signal = new AbortController().signal;
const owner = new JSDOM().window.document;
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const formatted = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Friday</w:t></w:r><w:r><w:t> report</w:t></w:r></w:p>';

test('DOCX patches run text and preserves opaque parts', async () => {
	const bytes = docx(formatted + paragraph('中文🙂'));
	const model = await openWordDocument(bytes, owner, signal);
	model.apply(documentEditRanges(model.text, [{ type: 'replace', old: 'Friday', text: 'Monday' }, { type: 'replace', old: '中文🙂', text: '中文编辑' }, { type: 'append', text: 'One\nTwo' }]));
	assert.equal(model.text, 'Monday report\n中文编辑\nOne\nTwo');
	const parts = await unzipFiles(model.serialize(), signal);
	for (const [name, original] of await unzipFiles(bytes, signal)) {
		if (name !== 'word/document.xml') assert.deepEqual(parts.get(name), original);
	}
	const xml = new TextDecoder().decode(parts.get('word/document.xml'));
	assert.match(xml, /<w:b\s*\/><\/w:rPr><w:t>Monday<\/w:t>/u);
	assert.ok(xml.indexOf('Two') < xml.indexOf('<w:sectPr'));
	assert.equal((await openWordDocument(model.serialize(), owner, signal)).text, model.text);
});

test('DOCX refuses unsafe packages and never partly applies ambiguous, protected or overlapping edits', async () => {
	assert.equal(isLocalDocx(resource), true);
	assert.equal(isLocalDocx(URI.parse('https://example.com/a.docx')), false);
	await assert.rejects(openWordDocument(docx('', { 'word/vbaProject.bin': 'x' }), owner, signal));
	await assert.rejects(openWordDocument(docx('', { '_xmlsignatures/sig1.xml': 'signed' }), owner, signal));
	await assert.rejects(openWordDocument(docx('', { 'word/document.xml': '<!DOCTYPE doc><doc/>' }), owner, signal));
	const model = await openWordDocument(docx(paragraph('Same') + paragraph('Same') + '<w:p><w:hyperlink><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>' + formatted), owner, signal);
	const before = model.text;
	for (const old of ['Link', 'Same', 'missing', 'Same\nLink', 'day report']) {
		assert.throws(() => model.apply(documentEditRanges(model.text, [{ type: 'replace', old, text: 'New' }, { type: 'replace', old: 'Friday', text: 'Monday' }])));
		assert.equal(model.text, before);
	}
});

test('a field spanning paragraphs protects even its plain-text results and leaves later text editable', async () => {
	const marker = (type: string) => `<w:p><w:r><w:fldChar w:fldCharType="${type}"/></w:r></w:p>`;
	const model = await openWordDocument(docx(marker('begin') + marker('separate') + paragraph('Contents') + marker('end') + paragraph('Body')), owner, signal);
	assert.throws(() => model.apply(documentEditRanges(model.text, [{ type: 'replace', old: 'Contents', text: 'Heading' }])));
	assert.throws(() => model.apply([{ start: 2, end: 10, text: 'Heading' }]));
	model.apply(documentEditRanges(model.text, [{ type: 'replace', old: 'Body', text: 'New body' }]));
	assert.equal(model.text, '\n\nContents\n\nNew body');
});

test('separate connected edits keep untouched styled runs through save, undo and redo', async () => {
	using files = new FileService();
	using provider = new InMemoryFileSystemProvider();
	using registration = files.registerProvider('file', provider);
	await files.createDirectory(URI.file('/reports'));
	await files.writeFileBytes(resource, docx('<w:p><w:r><w:t>Alpha</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Keep</w:t></w:r><w:r><w:t>Omega</w:t></w:r></w:p>'));
	using copy = await DocsWorkingCopy.open(resource, files, owner, signal);
	const check = async (expected: string) => {
		const { bytes } = await files.readFileBytes(resource);
		assert.equal((await openWordDocument(bytes, owner, signal)).text, expected);
		const xml = new TextDecoder().decode((await unzipFiles(bytes, signal)).get('word/document.xml'));
		assert.match(xml, /<w:b\s*\/><\/w:rPr><w:t>Keep<\/w:t>/u);
	};
	await copy.editFromChat(copy.editVersion, [{ type: 'replace', old: 'Alpha', text: 'One' }, { type: 'replace', old: 'Omega', text: 'Two' }], signal);
	await check('OneKeepTwo');
	copy.model.undo();
	await copy.save(signal);
	await check('AlphaKeepOmega');
	copy.model.redo();
	copy.model.applyOperations([{ range: copy.model.getRangeAt(0, 3), text: 'Next' }]);
	await copy.save(signal);
	await check('NextKeepTwo');
});

test('a connected DOCX shares manual and chat revisions, rejects stale writes and recovers dirty content', async () => {
	using files = new FileService();
	using provider = new InMemoryFileSystemProvider();
	using registration = files.registerProvider('file', provider);
	await files.createDirectory(URI.file('/reports'));
	await files.writeFileBytes(resource, docx());
	using copy = await DocsWorkingCopy.open(resource, files, owner, signal);
	const stale = copy.editVersion;
	copy.model.applyOperations([{ range: copy.model.getRangeAt(0, 6), text: 'Monday' }]);
	await assert.rejects(copy.editFromChat(stale, [{ type: 'append', text: 'Stale' }], signal));
	assert.equal(copy.model.getValue(), 'Monday report');
	await copy.editFromChat(copy.editVersion, [{ type: 'append', text: 'Summary' }], signal);
	assert.equal(copy.isDirty, false);
	assert.equal((await openWordDocument((await files.readFileBytes(resource)).bytes, owner, signal)).text, 'Monday report\nSummary');
	copy.model.undo();
	const backup = copy.backup();
	const changed = new Promise<void>(resolve => {
		const listener = copy.onDidChangeExternalChange(() => { listener.dispose(); resolve(); });
	});
	await files.writeFileBytes(resource, docx(paragraph('External')), { create: false, overwrite: true });
	await changed;
	assert.equal(copy.hasExternalChange, true);
	await assert.rejects(copy.save(signal));
	assert.equal(copy.model.getValue(), 'Monday report');
	const other = URI.file('/reports/copy.docx');
	await copy.saveAs(other, signal);
	await assert.rejects(copy.saveAs(other, signal));
	await copy.revert(signal);
	assert.equal(copy.model.getValue(), 'External');
	await copy.restoreBackup(backup);
	assert.equal(copy.model.getValue(), 'Monday report');
	assert.ok(copy.hasExternalChange && copy.isDirty);
	await assert.rejects(copy.save(signal));
});

test('a clean connection follows external changes and input during a save stays dirty', async () => {
	using files = new FileService();
	let resume!: () => void;
	const gate = new Promise<void>(resolve => { resume = resolve; });
	using provider = new class extends InMemoryFileSystemProvider {
		override async writeFile(...args: Parameters<InMemoryFileSystemProvider['writeFile']>) {
			if (args[2].expectedRevision) await gate;
			return super.writeFile(...args);
		}
	}();
	using registration = files.registerProvider('file', provider);
	await files.createDirectory(URI.file('/reports'));
	await files.writeFileBytes(resource, docx());
	using copy = await DocsWorkingCopy.open(resource, files, owner, signal);
	const loaded = new Promise<void>(resolve => {
		const listener = copy.onDidChangeContent(() => { listener.dispose(); resolve(); });
	});
	await files.writeFileBytes(resource, docx(paragraph('Outside')), { create: false, overwrite: true });
	await loaded;
	assert.equal(copy.model.getValue(), 'Outside');
	assert.equal(copy.isDirty, false);
	copy.model.applyOperations([{ range: copy.model.getRangeAt(0, 7), text: 'First' }]);
	const writing = copy.save(signal);
	copy.model.applyOperations([{ range: copy.model.getRangeAt(0, 5), text: 'Second' }]);
	resume();
	await writing;
	assert.equal(copy.model.getValue(), 'Second');
	assert.equal(copy.isDirty, true);
	assert.equal((await openWordDocument((await files.readFileBytes(resource)).bytes, owner, signal)).text, 'First');
	await copy.save(signal);
	assert.equal(copy.isDirty, false);
	assert.equal((await openWordDocument((await files.readFileBytes(resource)).bytes, owner, signal)).text, 'Second');
});

test('a broad unique anchor preserves unchanged run formatting and emoji pairs', async () => {
	const model = await openWordDocument(docx(formatted + paragraph('🙂')), owner, signal);
	model.apply(documentEditRanges(model.text, [{ type: 'replace', old: 'Friday report', text: 'Friday summary' }, { type: 'replace', old: '🙂', text: '😀' }]));
	assert.equal(model.text, 'Friday summary\n😀');
	const xml = new TextDecoder().decode((await unzipFiles(model.serialize(), signal)).get('word/document.xml'));
	assert.match(xml, /<w:b\s*\/><\/w:rPr><w:t>Friday<\/w:t>/u);
});

suite('Connected DOCX page layout', () => {
	const browser = useBrowserTests();
	test('Untitled Docs recovers before first save and keeps a cleared document on disk', async () => {
		await browser.page.goto('/arkdown.html');
		await expect(browser.page.locator('body')).toHaveAttribute('data-ready', 'true');
		assert.deepEqual(await browser.page.evaluate(() => window.arkdownFixture.saveUntitledDraft()), {
			blank: true, saved: true, text: 'Draft', cleared: '',
		});
	});
	test('Chat round trips the Arkdown model through DOCX and exports standard Word content', async () => {
		const page = browser.page;
		await page.goto('/arkdown.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const result = await page.evaluate(data => window.arkdownFixture.roundTripDraft(data), Array.from(createDocsPackage('', owner)));
		assert.equal(result.empty, '');
		assert.equal(result.undone, '');
		assert.equal(result.dirty, false);
		assert.equal(result.reopened, '# 标题\n\n**正文**');
		const exported = new Uint8Array(result.exported);
		const parts = await unzipFiles(exported, signal);
		assert.equal(parts.has('customXml/arkdown.xml'), false);
		assert.match(new TextDecoder().decode(parts.get('word/document.xml')), /<w:b\s*\/>/u);
		assert.equal((await openWordDocument(exported, owner, signal)).text, '标题\n正文');
	});
	const open = async (bytes: Uint8Array) => {
		const page = browser.page;
		await page.goto('/arkdown.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(data => window.arkdownFixture.openDocx(data), Array.from(bytes));
		return page.locator('.ash-docx-page');
	};

	test('lays out structured equations and keeps an anchored shape with its text and wrap area', async () => {
		const formula = '<w:p><m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath>' +
			'<m:f><m:num><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:num>' +
			'<m:den><m:rad><m:e><m:r><m:t>3</m:t></m:r></m:e></m:rad></m:den></m:f>' +
			'<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub><m:r><m:t>1</m:t></m:r></m:sub><m:sup><m:r><m:t>5</m:t></m:r></m:sup><m:e><m:r><m:t>n</m:t></m:r></m:e></m:nary>' +
			'<m:d><m:e><m:m><m:mr><m:e><m:r><m:t>A</m:t></m:r></m:e><m:e><m:r><m:t>B</m:t></m:r></m:e></m:mr></m:m></m:e></m:d>' +
			'</m:oMath></m:oMathPara></w:p>';
		const shape = '<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps">' +
			'<w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distL="95250">' +
			'<wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
			'<wp:extent cx="1143000" cy="457200"/><wp:wrapSquare wrapText="bothSides"/><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
			'<wps:spPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:prstGeom prst="roundRect"/><a:solidFill><a:srgbClr val="ACEEDD"/></a:solidFill></wps:spPr>' +
			'<wps:txbx><w:txbxContent>' + paragraph('Label') + '</w:txbxContent></wps:txbx></wps:wsp></wp:anchor></w:drawing>' +
			'</mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent><w:t>' + 'wrap text '.repeat(10) + '</w:t></w:r></w:p>';
		const pages = await open(docx(formula + shape + paragraph('Editable')));
		await expect(pages).toHaveCount(1);
		await expect(pages.locator('math mfrac msup')).toHaveCount(1);
		await expect(pages.locator('math mfrac msqrt')).toHaveCount(1);
		await expect(pages.locator('math munderover')).toHaveCount(1);
		await expect(pages.locator('math mtd')).toHaveCount(2);
		const box = pages.locator('.ash-docx-shape');
		await expect(box).toHaveText('Label');
		await expect(box).toHaveCSS('background-color', 'rgb(172, 238, 221)');
		await expect(box).toHaveCSS('width', '120px');
		assert.equal((await browser.page.evaluate(() => window.arkdownFixture.docxText)).split('Label').length, 2);
		await expect(pages.locator('.ash-docx-anchor')).toHaveCSS('width', '130px');
		const bounds = (await box.boundingBox())!;
		const paper = (await pages.boundingBox())!;
		assert.ok(Math.abs(bounds.x + bounds.width - (paper.x + paper.width - 48)) < 1);
		await expect(pages.locator('[contenteditable]')).toHaveCount(0);
		await browser.page.evaluate(() => window.arkdownFixture.insertDocx('Editable', '!'));
		const bytes = await browser.page.evaluate(() => window.arkdownFixture.saveDocx());
		const xml = new TextDecoder().decode((await unzipFiles(new Uint8Array(bytes), signal)).get('word/document.xml'));
		assert.ok(xml.includes('<m:f>') && xml.includes('<wp:anchor') && xml.includes('Editable!'));
	});

	test('breaks between unequal columns, then jumps to a new page, including a column divider', async () => {
		const across = '<w:p><w:r><w:t>Left</w:t><w:br w:type="column"/><w:t>Right</w:t><w:br w:type="page"/><w:t>Next</w:t></w:r></w:p>';
		const pages = await open(docx(across, {}, '<w:cols w:num="2" w:equalWidth="0" w:sep="1"><w:col w:w="1800" w:space="360"/><w:col w:w="3600"/></w:cols>'));
		await expect(pages).toHaveCount(2);
		const columns = pages.first().locator('.ash-docx-column');
		await expect(columns).toHaveText(['Left', 'Right']);
		await expect(columns.first()).toHaveCSS('width', '120px');
		await expect(columns.last()).toHaveCSS('width', '240px');
		await expect(pages.first().locator('.ash-docx-column-rule')).toHaveCount(1);
		await expect(pages.last().locator('.ash-docx-column').first()).toHaveText('Next');
	});

	test('includes a leading column break in the height of the column it ends', async () => {
		const body = paragraph('One') + '<w:p><w:r><w:br w:type="column"/><w:t>Two</w:t></w:r></w:p>';
		const pages = await open(docx(body, {}, '<w:cols w:num="2" w:sep="1"/>'));
		await expect(pages).toHaveCount(1);
		const divider = pages.locator('.ash-docx-column-rule');
		await expect(divider).toHaveText('One');
		await expect(pages.locator('.ash-docx-column').last()).toHaveText('Two');
		assert.equal(await divider.evaluate(node => getComputedStyle(node, '::after').height), '48px');
	});

	test('flows a single editable paragraph between columns and preserves offsets on later sheets', async () => {
		const source = '多栏排版的内容。'.repeat(50);
		const pages = await open(docx(paragraph(source), {}, '<w:cols w:num="2" w:space="360"/>'));
		assert.ok(await pages.count() > 1);
		const fragments = pages.locator('.ash-docx-column p');
		assert.equal((await fragments.allTextContents()).join(''), source);
		await browser.page.evaluate(value => window.arkdownFixture.insertDocx(value, '末'), source);
		assert.equal(await browser.page.evaluate(() => window.arkdownFixture.docxText), source + '末');
	});

	test('balances equal text columns above a continuous full-width section on the same sheet', async () => {
		const end = '<w:p><w:pPr><w:sectPr><w:pgSz w:w="7200" w:h="5400"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/>' +
			'<w:cols w:num="2" w:space="360"/><w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr></w:pPr><w:r><w:t>Four</w:t></w:r></w:p>';
		const pages = await open(docx(paragraph('One') + paragraph('Two') + paragraph('Three') + end + paragraph('Full width'), {}, '<w:type w:val="continuous"/>'));
		await expect(pages).toHaveCount(1);
		const paragraphs = pages.locator('.ash-docx-body p');
		const first = (await paragraphs.first().boundingBox())!;
		const right = (await paragraphs.nth(2).boundingBox())!;
		const full = (await paragraphs.last().boundingBox())!;
		assert.ok(right.x > first.x + first.width && right.y === first.y);
		assert.ok(full.width > first.width * 2 && full.y >= first.y + first.height * 2);
	});

	test('reserves room for footnotes and moves the note to the page with its reference', async () => {
		const original = docx(paragraph('line').repeat(10) + '<w:p><w:r><w:t>Reference</w:t><w:footnoteReference w:id="42"/></w:r></w:p>', {
			'word/footnotes.xml': '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
				'<w:footnote w:id="-1" w:type="separator">' + paragraph('skip') + '</w:footnote>' +
				'<w:footnote w:id="42"><w:p><w:r><w:footnoteRef/><w:t>Source</w:t></w:r></w:p></w:footnote></w:footnotes>',
		}, '<w:footnotePr><w:numFmt w:val="lowerRoman"/></w:footnotePr>', '<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>');
		const pages = await open(original);
		await expect(pages).toHaveCount(2);
		await expect(pages.first().locator('aside')).toHaveCount(0);
		await expect(pages.last().locator('[data-note]')).toHaveText('i');
		await expect(pages.last().locator('aside')).toHaveText('iSource');
		const note = (await pages.last().locator('aside').boundingBox())!;
		const paper = (await pages.last().boundingBox())!;
		assert.ok(Math.abs(note.y + note.height - (paper.y + paper.height - 48)) < 1);
	});

	test('carries vertical merges across table pages and repeats styled headers without duplicating edit targets', async () => {
		const header = '<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="CCEEDD"/></w:tcPr>' + paragraph('Title') + '</w:tc></w:tr>';
		const rows = Array.from({ length: 13 }, (_, i) => '<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="480"/></w:trPr><w:tc><w:tcPr>' +
			(i ? '<w:vMerge/>' : '<w:vMerge w:val="restart"/>') + '</w:tcPr>' + paragraph(i ? '' : 'Group') + '</w:tc><w:tc>' + paragraph('Item ' + i) + '</w:tc></w:tr>');
		const pages = await open(docx('<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="4000"/><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="2880"/></w:tblGrid>' + header + rows.join('') + '</w:tbl>'));
		await expect(pages).toHaveCount(2);
		await expect(pages.locator('tr[data-repeat]')).toHaveText(['Title', 'Title']);
		await expect(pages.last().locator('tr[data-repeat] [contenteditable]')).toHaveCount(0);
		await expect(pages.last().locator('tr[data-repeat] td')).toHaveCSS('background-color', 'rgb(204, 238, 221)');
		await expect(pages.last().locator('tr[data-repeat] td')).toHaveAttribute('colspan', '2');
		assert.equal(await pages.locator('td[rowspan]').evaluateAll(cells => cells.reduce((n, cell) => n + (cell as HTMLTableCellElement).rowSpan, 0)), 13);
		assert.deepEqual(await pages.locator('tr:not([data-repeat]) td:last-child').allTextContents(), rows.map((_, i) => 'Item ' + i));
		await expect(pages.getByText('Group')).toHaveCount(1);
	});

	test('splits a tall cell at line boundaries without losing its single underlying paragraph', async () => {
		const source = '跨页表格中的长段落。'.repeat(60);
		const pages = await open(docx('<w:tbl><w:tr><w:tc>' + paragraph(source) + '</w:tc></w:tr></w:tbl>'));
		assert.ok(await pages.count() > 1);
		assert.equal((await pages.locator('td p').allTextContents()).join(''), source);
		assert.equal(await browser.page.evaluate(() => window.arkdownFixture.docxText), source);
	});

	test('renders paper at 96 dpi, repeats headers, edits Chinese content and reopens the package', async () => {
		const page = browser.page;
		await page.goto('/arkdown.html?locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
		const bytes = docx(formatted + '<w:p><w:pPr><w:pageBreakBefore/><w:spacing w:line="300" w:lineRule="exact"/></w:pPr><w:r><w:t>第二页</w:t></w:r></w:p>' + '<w:tbl><w:tr><w:tc>' + paragraph('Cell') + '</w:tc></w:tr></w:tbl>', {
			'word/header1.xml': `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:p><w:r><w:drawing><a:blip r:embed="h"/></w:drawing><w:t>Research</w:t></w:r></w:p></w:hdr>`,
			'word/_rels/header1.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="${rel}/image" Target="media/logo.gif"/></Relationships>`,
			'word/media/logo.gif': decodeBase64('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='),
		});
		await page.evaluate(data => window.arkdownFixture.openDocx(data), Array.from(bytes));
		const pages = page.locator('.ash-docx-page');
		await expect(pages).toHaveCount(2);
		await expect(pages.first()).toHaveCSS('width', '480px');
		await expect(pages.first()).toHaveCSS('height', '360px');
		await expect(pages.first()).toHaveAttribute('aria-label', '第 1 页');
		await expect(pages.last().locator('header')).toContainText('Research');
		await expect(pages.last().locator('header img')).toHaveJSProperty('naturalWidth', 1);
		await expect(pages.first().locator('.ash-docx-body p')).toHaveCSS('line-height', '24px');
		await expect(pages.last().locator('.ash-docx-body > p')).toHaveCSS('line-height', '20px');
		await expect(pages.last().locator('td')).toHaveText('Cell');
		await expect(pages.first().locator('.ash-docx-body span').first()).toHaveCSS('font-weight', '700');
		await page.evaluate(() => window.arkdownFixture.insertDocx('Friday report', ' 中文\nNext'));
		const saved = await page.evaluate(() => window.arkdownFixture.saveDocx());
		const reopened = await openWordDocument(new Uint8Array(saved), owner, signal);
		assert.equal(reopened.text, 'Friday report 中文\nNext\n第二页\nCell');
	});

	test('flows long paragraphs across pages without dropping text or splitting the underlying paragraph', async () => {
		const page = browser.page;
		await page.goto('/arkdown.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const text = '一段需要自动换行的中文内容，包含标点。'.repeat(85);
		await page.evaluate(data => window.arkdownFixture.openDocx(data), Array.from(docx(paragraph(text))));
		const fragments = page.locator('.ash-docx-body p');
		assert.ok(await fragments.count() > 1);
		assert.equal((await fragments.allTextContents()).join(''), text);
		await page.evaluate(value => window.arkdownFixture.insertDocx(value, '尾'), text);
		assert.equal(await page.evaluate(() => window.arkdownFixture.docxText), text + '尾');
	});
});
