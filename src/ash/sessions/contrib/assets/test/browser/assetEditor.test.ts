import { expect, type Page } from '@playwright/test';
import { suite, test } from 'mocha';
import { PptxHandler } from 'pptx-viewer-core';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { createZip } from '../../../../../base/common/zip.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

function presentation(embeddedCover = false, extraParts: Record<string, string> = {}) {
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
		...extraParts,
	};
	const photo = VSBuffer.wrap(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg==', 'base64'));
	return Buffer.from(createZip([
		...Object.entries(files).map(([path, text]) => ({ path, contents: VSBuffer.fromString(text) })),
		{ path: 'ppt/media/photo.png', contents: photo },
		...(embeddedCover ? [{ path: 'docProps/thumbnail.png', contents: photo }] : []),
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

	test('an unsaved pasted asset survives switching Custom Views until canceled', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'multiHost');
		const library = await openLibrary(page);
		await library.evaluate(element => {
			const clipboardData = new DataTransfer();
			clipboardData.setData('text/plain', 'Original');
			element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
		});
		const name = library.getByLabel('Asset name');
		const text = library.getByLabel('Text content');
		await name.fill('Draft name');
		await text.fill('Edited draft');
		const projects = page.locator('[data-action-id="sessions.open.projects"] button').first();
		await projects.click();
		await expect(library).toHaveCount(0);
		await openLibrary(page);
		await expect(name).toHaveValue('Draft name');
		await expect(text).toHaveValue('Edited draft');
		await text.press('Escape');
		await projects.click();
		await openLibrary(page);
		await expect(text).toHaveCount(0);
	});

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
		const chat = page.locator('.ash-sessions-titlebar-side-pane').getByRole('button', { name: 'Chat', exact: true });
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
		await expect(canvas).not.toContainText('Closing notes');
		await preview.press('ArrowRight');
		await expect(preview.getByRole('status')).toHaveText('2 of 2');
		await expect(preview).toContainText('Closing notes');
		await preview.press('ArrowLeft');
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

	test('exports editable PowerPoint slides, a paged PDF and only the current slide as PNG', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1780, height: 900 });
		await openSessionsPage(page, 'multiHost');
		const library = await openLibrary(page);
		await library.locator('input[type=file]').setInputFiles({ name: 'Trip.pptx', mimeType: 'application/octet-stream', buffer: presentation() });
		await library.getByRole('button', { name: 'Open Trip.pptx', exact: true }).click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const header = page.locator('.ash-artifact-editor-header');
		await expect(canvas).toContainText('Coastal route');
		await header.getByRole('button', { name: 'View', exact: true }).click();
		await page.locator('.ash-slides-view-menu').getByText('Speaker notes', { exact: true }).click();
		await canvas.getByRole('textbox', { name: 'Speaker notes' }).fill('Presenter only');
		await canvas.press('r');
		await canvas.locator('.ash-canvas-viewport').click();

		const save = async (extension: 'pptx' | 'pdf' | 'png') => {
			await page.evaluate(ext => window.ashSessionsIntegration.chooseExportFile(ext), extension);
			await header.getByRole('button', { name: 'Artifact menu' }).click();
			await page.getByRole('menuitem', { name: 'Export', exact: true }).click();
			await page.getByRole('menuitem', { name: 'Export ' + extension.toUpperCase(), exact: true }).click();
			await expect(page.locator('.ash-sessions-design-message')).toHaveText('Exported export.' + extension);
			return Buffer.from(await page.evaluate(async ext => {
				const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('inputs');
				const file = await (await dir.getFileHandle('export.' + ext)).getFile();
				return Array.from(new Uint8Array(await file.arrayBuffer()));
			}, extension));
		};

		// No visit to the second slide before saving. The exporter must resolve the pending source page.
		const bytes = await save('pptx');
		const { slides, width, height } = await new PptxHandler().load(Uint8Array.from(bytes).buffer);
		expect([width, height]).toEqual([1280, 720]);
		expect(slides).toHaveLength(2);
		expect(slides[0].notes).toContain('Presenter only');
		expect(slides[0].elements).toEqual(expect.arrayContaining([
			expect.objectContaining({ type: 'text', text: 'Coastal route' }),
			expect.objectContaining({ type: 'picture', imagePath: expect.stringMatching(/\.png$/u) }),
			expect.objectContaining({ type: 'shape', shapeType: 'rect', width: 160, height: 100 }),
		]));
		expect(slides[1].elements).toContainEqual(expect.objectContaining({ type: 'text', text: 'Closing notes' }));
		for (const [index, slide] of slides.entries()) {
			const title = slide.elements.find(element => element.type === 'text' && element.text === ['Coastal route', 'Closing notes'][index]);
			expect(slide.nativeAnimations).toEqual([expect.objectContaining({
				targetId: title!.id, presetClass: 'entr', presetId: 10, durationMs: 125, startMode: 'onClick',
			})]);
		}
		const pdf = (await save('pdf')).toString('latin1');
		expect(pdf).toMatch(/^%PDF-/u);
		expect(pdf.match(/\/MediaBox \[0 0 960 540\]/gu)).toHaveLength(2);
		expect(pdf).not.toContain('Presenter only');

		await canvas.locator('.ash-slide-thumbnail').nth(1).click();
		await expect(canvas.locator('.ash-sessions-design-shapes')).toContainText('Closing notes');
		await header.getByRole('button', { name: 'Show Canvas Properties' }).click();
		await page.getByRole('button', { name: 'Slide background', exact: true }).click();
		const color = page.getByRole('textbox', { name: 'Slide background color', exact: true });
		await color.fill('aadaff');
		await color.press('Enter');
		await page.keyboard.press('Escape');
		const png = await save('png');
		expect(png.subarray(1, 4).toString()).toBe('PNG');
		expect(await page.evaluate(async () => {
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('inputs');
			const image = await createImageBitmap(await (await dir.getFileHandle('export.png')).getFile());
			const context = new OffscreenCanvas(1, 1).getContext('2d')!;
			context.drawImage(image, 0, 0);
			const result = [image.width, image.height, ...context.getImageData(0, 0, 1, 1).data];
			image.close();
			return result;
		})).toEqual([2560, 1440, 170, 218, 255, 255]);

		const reopened = await openLibrary(page);
		await reopened.locator('input[type=file]').setInputFiles({ name: 'Exported.pptx', mimeType: 'application/octet-stream', buffer: bytes });
		await reopened.getByRole('button', { name: 'Open Exported.pptx', exact: true }).click();
		await expect(canvas.locator('.ash-sessions-design-shapes')).toContainText('Coastal route');
		await expect(canvas.locator('.ash-sessions-design-shapes image').first()).toBeVisible();
		await header.getByRole('button', { name: 'Present', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Presentation preview' });
		const animated = preview.locator('[data-shape-id]').filter({ hasText: 'Coastal route' }).last();
		await expect(animated).toHaveCSS('opacity', '0');
		await preview.press('ArrowRight');
		await expect(animated).toHaveCSS('opacity', '1');
		await expect(preview.getByRole('status')).toHaveText('1 of 2');
	});

	test('removing the original keeps unopened slides in the editable presentation', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1580, height: 900 });
		await openSessionsPage(page, 'multiHost');
		const library = await openLibrary(page);
		await library.locator('input[type=file]').setInputFiles({ name: 'Source.pptx', mimeType: 'application/octet-stream', buffer: presentation() });
		const card = library.getByRole('button', { name: 'Open Source.pptx', exact: true });
		await card.click();
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await expect(canvas).toContainText('Coastal route');
		await expect(canvas).not.toContainText('Closing notes');
		await openLibrary(page);
		await card.hover();
		await library.getByRole('button', { name: 'More actions for Source.pptx' }).click();
		await page.getByRole('menuitem', { name: 'Remove from library…' }).click();
		await page.getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(card).toHaveCount(0);
		await library.getByRole('tab', { name: 'Artifacts', exact: true }).click();
		await library.getByRole('button', { name: /^Source,/ }).click();
		await page.getByRole('button', { name: 'Present', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Presentation preview' });
		await preview.press('ArrowRight');
		await preview.press('ArrowRight');
		await expect(preview).toContainText('Closing notes');
	});

	test('shows the first page and slide on file cards and folder covers before opening either file', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'projectCreation&projectPdfPreview');
		const library = await openLibrary(page);
		const button = (name: string) => library.getByRole('button', { name, exact: true });
		await library.locator('input[type=file]').setInputFiles([
			{ name: 'Report.PDF', mimeType: 'application/octet-stream', buffer: Buffer.from('%PDF-1.7\nLibrary test') },
			{ name: 'Trip.PPTX', mimeType: 'application/octet-stream', buffer: presentation() },
		]);
		const pdf = button('Open Report.PDF').locator('.ash-library-cover img');
		const slide = button('Open Trip.PPTX').locator('.ash-library-cover img');
		await expect(pdf).toHaveJSProperty('naturalWidth', 1);
		await expect(slide).toBeVisible();
		// Only the first slide in presentation order (slide2.xml) has a red picture.
		const pixel = await slide.evaluate(async (image: HTMLImageElement) => {
			await image.decode();
			const context = document.createElement('canvas').getContext('2d')!;
			context.drawImage(image, 0, 0, 160, 90);
			return Array.from(context.getImageData(16, 36, 1, 1).data);
		});
		expect(pixel[0]).toBeGreaterThan(pixel[1]);
		await library.screenshot({ path: browser.info.outputPath('asset-file-covers.png') });
		await library.getByRole('tab', { name: 'Artifacts', exact: true }).click();
		await expect(library.locator('.ash-artifacts-card.slides').filter({ hasText: 'Trip' })).toHaveCount(0);
		await library.getByRole('tab', { name: 'Assets', exact: true }).click();
		await button('List view').click();
		await expect(slide).toBeHidden();
		await button('Grid view').click();
		await expect(slide).toBeVisible();
		await library.getByRole('checkbox', { name: 'Select all results' }).check();
		await button('New folder').click();
		await page.getByPlaceholder('Folder name').fill('Travel');
		await page.getByRole('button', { name: 'Create', exact: true }).click();
		await button('Back to assets').click();
		await expect(button('Travel').locator('.ash-library-folder-preview img')).toHaveCount(2);
		await page.reload();
		await openLibrary(page);
		await expect(button('Travel').locator('.ash-library-folder-preview img')).toHaveCount(2);
	});

	test('PowerPoint checks every part name but only reads the cover, XML and referenced media', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'multiHost');
		const library = await openLibrary(page);
		const card = (title: string) => library.getByRole('button', { name: 'Open ' + title, exact: true });
		const deck = presentation(true, { 'ppt/fonts/font.fntdata': 'unused-font', 'ppt/media/hidden.png': 'unused-picture', 'ppt/unused.xml': 'unused-xml' });
		// Bad checksums on unused parts must not break a valid cover or slide.
		for (const marker of ['unused-font', 'unused-picture', 'unused-xml']) deck[deck.indexOf(marker)] ^= 1;
		const brokenCover = presentation(true);
		brokenCover[brokenCover.indexOf('docProps/thumbnail.png') + 'docProps/thumbnail.png'.length] ^= 1;
		await library.locator('input[type=file]').setInputFiles([
			{ name: 'Unused.pptx', mimeType: 'application/octet-stream', buffer: deck },
			{ name: 'Fallback.pptx', mimeType: 'application/octet-stream', buffer: brokenCover },
			{ name: 'Active.pptx', mimeType: 'application/octet-stream', buffer: presentation(true, { 'ppt/activeX/control.bin': 'blocked' }) },
		]);
		await expect(card('Unused.pptx').locator('img')).toHaveJSProperty('naturalWidth', 1);
		await expect(card('Fallback.pptx').locator('img')).toHaveJSProperty('naturalWidth', 640);
		await expect(card('Active.pptx').locator('.ash-library-cover')).toBeEmpty();
		await card('Unused.pptx').click();
		await expect(page.getByRole('region', { name: 'Design canvas' })).toContainText('Coastal route');
	});

	test('uses embedded PowerPoint covers, renders legacy PPT and keeps damaged files accessible', async () => {
		const { page } = browser;
		const handler = new PptxHandler();
		const { slides } = await handler.load(Uint8Array.from(presentation()).buffer);
		const legacy = await handler.save(slides, { outputFormat: 'ppt' });
		await openSessionsPage(page, 'multiHost');
		const library = await openLibrary(page);
		const card = (title: string) => library.locator('.ash-asset-open').filter({ hasText: title });
		await library.locator('input[type=file]').setInputFiles([
			{ name: 'Embedded.pptx', mimeType: 'application/octet-stream', buffer: presentation(true) },
			{ name: 'Broken.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from('broken') },
			{ name: 'Legacy.PPT', mimeType: 'application/vnd.ms-powerpoint', buffer: Buffer.from(legacy) },
		]);
		await expect(card('Legacy.PPT').locator('img')).toBeVisible();
		await expect(card('Embedded.pptx').locator('img')).toHaveJSProperty('naturalWidth', 1);
		await expect(card('Broken.pptx').locator('.ash-library-cover')).toBeEmpty();
		await expect(card('Broken.pptx').locator('.ash-library-illustration > .ash-icon')).toBeVisible();
		await library.screenshot({ path: browser.info.outputPath('powerpoint-covers.png') });
		await card('Legacy.PPT').click();
		await expect(page.locator('.ash-asset-editor:visible').getByRole('button', { name: 'Save as…' })).toBeVisible();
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
		const csv = library.getByRole('button', { name: 'Edit Trip.csv', exact: true });
		await expect(csv.locator('.ash-library-cover')).toHaveCount(0);
		await csv.click();
		await expect(page.locator('.ash-asset-editor:visible').getByRole('button', { name: 'Save as…' })).toBeVisible();
	});
});
