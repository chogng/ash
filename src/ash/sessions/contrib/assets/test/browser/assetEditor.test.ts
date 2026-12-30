import { expect, type Page } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { createZip } from '../../../../../base/common/zip.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

function presentation() {
	const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
	const rels = (...items: string[][]) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
		items.map(([id, type, path]) => `<Relationship Id="${id}" Type="${office}/${type}" Target="${path}"/>`).join('') + '</Relationships>';
	const namespaces = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${office}"`;
	const slide = (text: string, image = '') => `<p:sld ${namespaces}><p:cSld><p:spTree>${image}<p:sp>
		<p:nvSpPr><p:cNvPr id="3" name="Title"/></p:nvSpPr>
		<p:spPr><a:xfrm><a:off x="400000" y="300000"/><a:ext cx="7400000" cy="1100000"/></a:xfrm></p:spPr>
		<p:txBody><a:p><a:r><a:rPr sz="2800"/><a:t>${text}</a:t></a:r></a:p></p:txBody>
	</p:sp></p:spTree></p:cSld>
	<p:timing><p:tnLst><p:par><p:cTn presetClass="entr" nodeType="clickEffect"><p:childTnLst>
		<p:animEffect filter="fade"><p:cBhvr><p:cTn dur="125"/><p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cBhvr></p:animEffect>
	</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>`;
	const files = {
		'_rels/.rels': rels(['id1', 'officeDocument', 'ppt/presentation.xml']),
		'ppt/presentation.xml': `<p:presentation ${namespaces}><p:sldIdLst><p:sldId id="256" r:id="two"/><p:sldId id="257" r:id="one"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
		'ppt/_rels/presentation.xml.rels': rels(['one', 'slide', 'slides/slide1.xml'], ['two', 'slide', 'slides/slide2.xml']),
		'ppt/slides/slide1.xml': slide('Closing notes'),
		'ppt/slides/slide2.xml': slide('Coastal route', `<p:pic><p:nvPicPr><p:cNvPr id="2" name="Photo"/></p:nvPicPr>
			<p:blipFill><a:blip r:embed="photo"/></p:blipFill>
			<p:spPr><a:xfrm><a:off x="400000" y="2000000"/><a:ext cx="1800000" cy="1800000"/></a:xfrm></p:spPr></p:pic>`),
		'ppt/slides/_rels/slide2.xml.rels': rels(['photo', 'image', '../media/photo.png'], ['layout', 'slideLayout', '../slideLayouts/layout.xml']),
		'ppt/slideLayouts/layout.xml': `<p:sldLayout ${namespaces}><p:cSld><p:spTree>
			<p:sp><p:spPr><a:xfrm><a:off x="400000" y="5000000"/><a:ext cx="2000000" cy="500000"/></a:xfrm></p:spPr>
			<p:txBody><a:p><a:r><a:t>Itinerary</a:t></a:r></a:p></p:txBody></p:sp>
		</p:spTree></p:cSld></p:sldLayout>`,
		'ppt/embeddings/unused.bin': 'inert',
	};
	return Buffer.from(createZip([
		...Object.entries(files).map(([path, text]) => ({ path, contents: VSBuffer.fromString(text) })),
		{ path: 'ppt/media/photo.png', contents: VSBuffer.wrap(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg==', 'base64')) },
	]).buffer);
}

async function openLibrary(page: Page) {
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
	const library = page.locator('.ash-library-home');
	await library.getByRole('tab', { name: 'Assets', exact: true }).click();
	return library;
}

suite('Library file editors', () => {
	const browser = useBrowserTests();
	checkSessionsErrors(browser);

	test('opens an editable presentation in package order, reuses its edits and starts Chat on demand', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1580, height: 900 });
		await openSessionsPage(page, 'multiHost');
		const library = await openLibrary(page);
		await library.locator('input[type=file]').setInputFiles({ name: 'Trip.PPTX', mimeType: 'application/octet-stream', buffer: presentation() });
		const card = library.getByRole('button', { name: 'Open Trip.PPTX', exact: true });
		await card.click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await expect(canvas).toBeVisible();
		await expect(canvas).toContainText('Coastal route');
		await expect(canvas).toContainText('Itinerary');
		await expect(canvas.locator('image').first()).toBeVisible();
		const chat = page.locator('.ash-artifact-editor-header').getByRole('button', { name: 'Chat', exact: true });
		const editor = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		await expect(chat).toBeVisible();
		await expect(editor).toBeHidden();
		await expect(page.getByRole('button', { name: 'Restore split view' })).toBeHidden();
		await page.screenshot({ path: browser.info.outputPath('standalone-slides.png') });
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Presentation preview' });
		const title = preview.locator('[data-shape-id]').filter({ hasText: 'Coastal route' }).last();
		await expect(title).toHaveCSS('opacity', '0');
		await preview.press('ArrowRight');
		await expect(title).toHaveCSS('opacity', '1');
		await expect(preview.getByRole('status')).toHaveText('1 of 2');
		await preview.press('Escape');
		const heading = canvas.locator('.ash-sessions-design-shapes [data-artifact-canvas-text]:visible').filter({ hasText: 'Coastal route' }).first();
		const box = await heading.boundingBox();
		expect(box).toBeTruthy();
		await page.mouse.dblclick(box!.x + 30, box!.y + 14);
		const text = canvas.getByRole('textbox', { name: 'Edit text' });
		await expect(text).toBeFocused();
		await page.keyboard.press('ControlOrMeta+a');
		await page.keyboard.type('Mountain route');
		await page.keyboard.press('Escape');
		await expect(canvas).toContainText('Mountain route');
		const add = page.getByRole('button', { name: 'Add slide', exact: true });
		await add.click();
		await expect(canvas.getByRole('button', { name: /^Slide 3\b/ })).toBeVisible();
		await openLibrary(page);
		await card.press('Enter');
		await expect(canvas.getByRole('button', { name: /^Slide 3\b/ })).toBeVisible();
		await expect(canvas).toContainText('Mountain route');
		await openLibrary(page);
		await library.locator('input[type=file]').setInputFiles({ name: 'Broken.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from('invalid') });
		await library.getByRole('button', { name: 'Open Broken.pptx', exact: true }).click();
		await expect(page.locator('.ash-asset-editor:visible').getByRole('button', { name: 'Save as…' })).toBeVisible();
		await page.locator('[data-part="titlebar"]').getByRole('tab', { name: 'Trip', exact: true }).click();
		await expect(canvas).toBeVisible();
		await expect(editor).toBeHidden();
		await chat.click();
		await expect(editor).toBeVisible();
		await expect(chat).toBeHidden();
		await expect(canvas).toBeVisible();
		await editor.click();
		await page.keyboard.insertText('Keep the first slide');
		await expect(editor).toContainText('Keep the first slide');
		await openLibrary(page);
		await card.click();
		await chat.click();
		await expect(editor).toContainText('Keep the first slide');
	});

	test('opens a stored PDF in its reader tab and retains the original download and file fallback', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'projectCreation&projectPdfPreview');
		const library = await openLibrary(page);
		const buffer = Buffer.from('%PDF-1.7\nLibrary test');
		await library.locator('input[type=file]').setInputFiles([
			{ name: 'Report.PDF', mimeType: 'application/octet-stream', buffer },
			{ name: 'Trip.csv', mimeType: 'text/csv', buffer: Buffer.from('Place,Distance') },
		]);
		const card = library.getByRole('button', { name: 'Open Report.PDF', exact: true });
		await expect(card).toBeVisible();
		await page.reload();
		await openLibrary(page);
		await card.press('Enter');
		const reader = page.locator('.ash-sessions-pdf-preview:visible');
		await expect(reader).toContainText('Page 1 of 1');
		await expect(page.locator('.ash-asset-form:visible')).toHaveCount(0);
		await page.reload();
		await expect(reader).toContainText('Page 1 of 1');
		await openLibrary(page);
		await card.press('Shift+F10');
		const download = page.waitForEvent('download');
		await page.getByRole('menuitem', { name: 'Save as…' }).click();
		const copy = await download;
		expect(copy.suggestedFilename()).toBe('Report.PDF');
		const chunks: Buffer[] = [];
		for await (const chunk of await copy.createReadStream()) chunks.push(chunk);
		expect(Buffer.concat(chunks)).toEqual(buffer);
		await library.getByRole('button', { name: 'Edit Trip.csv', exact: true }).click();
		await expect(page.locator('.ash-asset-editor:visible').getByRole('button', { name: 'Save as…' })).toBeVisible();
	});
});
