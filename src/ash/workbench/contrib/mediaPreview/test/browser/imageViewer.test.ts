import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('Built-in image viewer', () => {
	const browser = useBrowserTests();
	browser.use({ permissions: ['clipboard-read', 'clipboard-write'] });

	for (const kind of ['audio', 'video'] as const) test(kind + ' comments seek to a range and include it in the draft', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(kind => window.imagePreviewFixture.openPlayer(kind), kind);
		const dialog = page.getByRole('dialog', { name: 'Comments', exact: true });
		await page.getByRole('button', { name: 'Show all comments' }).click();
		await dialog.getByRole('button', { name: 'Add comment' }).click();
		if (kind === 'video') {
			const rect = (await page.locator('.ash-comment-placement').boundingBox())!;
			await page.mouse.move(rect.x + rect.width / 4, rect.y + rect.height / 4);
			await page.mouse.down();
			await page.mouse.move(rect.x + rect.width * .75, rect.y + rect.height * .75);
			await page.mouse.up();
		}
		await dialog.getByRole('spinbutton').fill('0.75');
		const input = dialog.getByRole('textbox', { name: 'Comment text' });
		await input.fill('Trim this part');
		await input.press('Enter');
		const marker = page.getByRole('button', { name: /Comments at 00:00.250 – 00:00.750/ });
		await expect(marker).toBeVisible();
		const area = page.locator('.ash-media-preview-viewport .ash-comment-area');
		if (kind === 'video') await expect(area).toBeVisible();
		await page.locator(kind).evaluate((player: HTMLMediaElement) => {
			player.currentTime = .9;
			player.dispatchEvent(new Event('seeked'));
		});
		await expect(area).toHaveCount(0);
		await marker.click();
		if (kind === 'video') await expect(area).toBeVisible();
		await expect(page.locator('body')).not.toHaveAttribute('data-capture');
		if (kind === 'video') await expect(dialog.getByRole('checkbox')).not.toBeChecked();
		await dialog.getByRole('button', { name: 'Ask Ash', exact: true }).click();
		await expect(page.locator('body')).toHaveAttribute('data-draft', /00:00.250 – 00:00.750[\s\S]+Trim this part/);
		const full = { kind: 'image', width: 64, height: 48 };
		expect(JSON.parse((await page.locator('body').getAttribute('data-media'))!)).toEqual(kind === 'audio'
			? [{ kind: 'audio', duration: .5, audible: true }]
			: [full, { kind: 'image', width: 32, height: 24 }, full, full]);
		expect(await page.locator(kind).evaluate((player: HTMLMediaElement) => player.currentTime)).toBeCloseTo(.25, 2);
	});

	test('Batch audio capture clips point comments at the media boundary and skips resolved ranges', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.openPlayer('audio'));
		const dialog = page.getByRole('dialog', { name: 'Comments', exact: true });
		const all = page.getByRole('button', { name: 'Show all comments' });
		const post = async (comment: string, end?: number) => {
			await all.click();
			await dialog.getByRole('button', { name: 'Add comment' }).click();
			if (end) await dialog.getByRole('spinbutton').fill(String(end));
			const input = dialog.getByRole('textbox', { name: 'Comment text' });
			await input.fill(comment);
			await input.press('Enter');
		};
		await post('Old range', .5);
		await page.getByRole('button', { name: /^Comments at/ }).click();
		await dialog.getByRole('button', { name: 'Resolve thread' }).click();
		await post('Check the onset');
		await post('Review this phrase', .75);
		await expect(page.locator('body')).not.toHaveAttribute('data-capture');
		await all.click();
		await dialog.getByRole('button', { name: 'Ask Ash about open comments' }).click();
		await expect(page.locator('body')).toHaveAttribute('data-draft', /Check the onset[\s\S]*Review this phrase/);
		await expect(page.locator('body')).not.toHaveAttribute('data-draft', /Old range/);
		expect(JSON.parse((await page.locator('body').getAttribute('data-media'))!)).toEqual([
			{ kind: 'audio', duration: 1, audible: true }, { kind: 'audio', duration: .5, audible: true },
		]);
	});

	test('image comments follow the image, survive reopening and stay out of other previews', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		const all = page.getByRole('button', { name: 'Show all comments' });
		const dialog = page.getByRole('dialog', { name: 'Comments', exact: true });
		await all.click();
		await dialog.getByRole('button', { name: 'Add comment' }).click();
		const overlay = page.locator('.ash-comment-placement');
		await expect(overlay).toBeFocused();
		const box = (await overlay.boundingBox())!;
		await page.mouse.move(box.x + box.width * .25, box.y + box.height * .25);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width * .75, box.y + box.height * .75);
		await page.mouse.up();
		const input = dialog.getByRole('textbox', { name: 'Comment text' });
		await expect(input).toBeFocused();
		await input.fill('Soften this area');
		await input.press('Escape');
		await all.click();
		await dialog.getByRole('button', { name: 'Resume draft' }).click();
		await expect(input).toHaveValue('Soften this area');
		await input.press('Enter');
		const marker = page.getByRole('button', { name: /^Comments at/ });
		await expect(marker).toBeVisible();
		expect((await page.locator('.ash-comment-area').boundingBox())!.width).toBeCloseTo(box.width / 2, -1);
		await page.evaluate(() => window.imagePreviewFixture.open('svg'));
		await expect(marker).toHaveCount(0);
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		await marker.click();
		await expect(dialog).toContainText('Soften this area');
		await expect(page.locator('body')).not.toHaveAttribute('data-draft');
		await dialog.getByRole('button', { name: 'Ask Ash', exact: true }).click();
		await expect(page.locator('body')).toHaveAttribute('data-draft', /product.png[\s\S]+Soften this area/);
		await expect(page.locator('body')).toHaveAttribute('data-capture', /^[1-9]\d*$/);
		await dialog.getByRole('button', { name: 'Resolve thread' }).click();
		await expect(marker).toHaveCount(0);
		await all.click();
		await dialog.getByRole('article').getByRole('button').click();
		await dialog.getByRole('button', { name: 'Reopen thread' }).click();
		await expect(marker).toHaveCount(1);
		await marker.click();
		await dialog.getByRole('button', { name: 'Delete comment' }).click();
		await expect(marker).toHaveCount(0);
	});

	test('opens browser-native formats without an extension package and shows their metadata', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.locator('.ash-image-preview-controls, [role="toolbar"]')).toHaveCount(0);
		for (const format of ['png', 'jpg', 'webp', 'gif', 'svg']) {
			await page.evaluate(format => window.imagePreviewFixture.open(format), format);
			await expect(page.locator('.ash-image-viewer img')).toHaveAttribute('alt', `product.${format}`);
			await expect(page.locator('#status')).toContainText(format === 'gif' ? '1 × 1 pixels' : '800 × 600 pixels');
			await expect(page.locator('.ash-image-preview-summary')).toBeHidden();
		}
	});

	test('opens image details, copies metadata and hides only the information entry', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.open('svg', 150, 150));
		const information = page.locator('[data-statusbar-item-id="status.mediaPreview"]').getByRole('button');
		await expect(information).toHaveAttribute('aria-haspopup', 'dialog');
		await information.click();
		const details = page.getByRole('dialog', { name: 'Image information', exact: true });
		await expect(details.locator('dd')).toHaveText(['product.svg', 'image/svg+xml', '150 × 150 pixels', /\d+ bytes/]);
		await expect(information).toHaveAttribute('aria-expanded', 'true');
		await details.getByRole('button', { name: 'Copy dimensions', exact: true }).click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('150 × 150');
		await details.getByRole('button', { name: 'Copy image information', exact: true }).click();
		await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))).toMatch(/^File name: product.svg\nFormat: image\/svg\+xml\nDimensions: 150 × 150 pixels\nFile size: \d+ bytes$/u);
		await page.keyboard.press('Escape');
		await expect(details).toHaveCount(0);
		await expect(information).toBeFocused();
		await expect(information).toHaveAttribute('aria-expanded', 'false');
		await information.press('Enter');
		await details.getByRole('button', { name: 'Hide image information', exact: true }).click();
		await expect(details).toHaveCount(0);
		await expect(information).toHaveCount(0);
		await expect(page.locator('#status')).toHaveText('Fit to window');
		await expect(page.getByLabel('Image viewport', { exact: true })).toBeFocused();
		await page.evaluate(() => window.imagePreviewFixture.configure('showImageInfo', true));
		for (const theme of ['dark', 'light', 'hcDark', 'hcLight']) {
			await page.evaluate(theme => window.imagePreviewFixture.theme(theme), theme);
			await information.click();
			await expect(details).toBeVisible();
			const bounds = await details.boundingBox();
			expect(bounds!.x).toBeGreaterThanOrEqual(0);
			expect(bounds!.y).toBeGreaterThanOrEqual(0);
			await browser.info.attach(`image-info-${theme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
			await details.getByRole('button', { name: 'Close image information', exact: true }).click();
		}
		await information.click();
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		await expect(details).toHaveCount(0);
		await information.click();
		await expect(details.locator('dd').first()).toHaveText('product.png');
		await page.evaluate(() => window.imagePreviewFixture.close());
		await expect(details).toHaveCount(0);
	});

	test('hides image information live while retaining the independent zoom control', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.open('svg', 150, 150));
		await expect(page.locator('#status')).toContainText('150 × 150 pixels');
		await expect(page.locator('#status')).toContainText('Fit to window');
		await page.evaluate(() => window.imagePreviewFixture.configure('showImageInfo', false));
		await expect(page.locator('#status')).toHaveText('Fit to window');
		await page.getByLabel('Image viewport', { exact: true }).press('1');
		await expect(page.locator('#status')).toHaveText('100%');
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		await expect(page.locator('#status')).toHaveText('Fit to window');
		await page.evaluate(() => window.imagePreviewFixture.configure('showImageInfo', true));
		await expect(page.locator('#status')).toContainText('800 × 600 pixels');
		await page.evaluate(() => window.imagePreviewFixture.close());
		await expect(page.locator('#status')).toBeEmpty();
	});

	test('fits within the editor viewport percentage and applies the configured default zoom live', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.configure('fitToWindowPercentage', 50));
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		const viewport = page.getByLabel('Image viewport', { exact: true });
		const fittedWidth = (): Promise<{ actual: number; expected: number; }> => viewport.evaluate(element => {
			const image = element.querySelector('img')!;
			return { actual: image.getBoundingClientRect().width, expected: 800 * Math.min(element.clientWidth / 800 * 0.5, element.clientHeight / 600 * 0.5) };
		});
		const width = await fittedWidth();
		expect(width.actual).toBeCloseTo(width.expected, 1);
		await page.locator('#editor').evaluate(element => { element.style.width = '300px'; });
		await expect.poll(async () => (await fittedWidth()).actual).toBe(150);
		await page.evaluate(() => window.imagePreviewFixture.configure('defaultZoom', 'actualSize'));
		await expect(viewport.locator('img')).toHaveCSS('width', '800px');
		await page.evaluate(() => window.imagePreviewFixture.open('svg'));
		await expect(viewport.locator('img')).toHaveCSS('width', '800px');
		await page.evaluate(() => window.imagePreviewFixture.configure('defaultZoom', 'fit'));
		await expect(viewport.locator('img')).toHaveCSS('width', '150px');
		await page.evaluate(() => window.imagePreviewFixture.configure('fitToWindowPercentage', 100));
		await expect(viewport.locator('img')).toHaveCSS('width', '300px');
		await page.evaluate(() => window.imagePreviewFixture.open('gif'));
		await expect(viewport.locator('img')).toHaveCSS('width', '300px');
		await viewport.press('+');
		await expect(viewport.locator('img')).toHaveCSS('width', '300px');
	});

	test('a 150-pixel SVG grows and shrinks with its editor while actual size stays at 100 percent', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.open('svg', 150, 150));
		const viewport = page.getByLabel('Image viewport', { exact: true });
		const image = viewport.locator('img');
		const height = await viewport.evaluate(element => element.clientHeight);
		await expect(image).toHaveCSS('height', `${height}px`);
		expect(height).toBeGreaterThan(150);
		await expect(image).not.toHaveClass(/pixelated/u);
		await expect(page.locator('#status')).toContainText('150 × 150 pixels');
		await page.locator('#editor').evaluate(element => { element.style.width = '250px'; });
		await expect(image).toHaveCSS('width', '250px');
		await page.locator('#editor').evaluate(element => { element.style.width = '600px'; element.style.height = '700px'; });
		await expect(image).toHaveCSS('width', '600px');
		await expect(image).not.toHaveClass(/pixelated/u);
		await page.evaluate(() => window.imagePreviewFixture.configure('fitToWindowPercentage', 80));
		await expect(image).toHaveCSS('width', '480px');
		await viewport.press('1');
		await expect(image).toHaveCSS('width', '150px');
		await page.locator('#editor').evaluate(element => { element.style.width = '500px'; });
		await expect(image).toHaveCSS('width', '150px');
		await viewport.press('0');
		await expect(image).toHaveCSS('width', '400px');
		await page.evaluate(() => window.imagePreviewFixture.close());
		await page.locator('#editor').evaluate(element => { element.style.width = '350px'; });
		await page.evaluate(() => window.imagePreviewFixture.open('svg', 150, 150));
		await expect(image).toHaveCSS('width', '280px');
		await browser.info.attach('small-svg-fit.png', { body: await page.screenshot(), contentType: 'image/png' });
	});

	test('zooms with keyboard, wheel and click and restores scale and scroll after reopening', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		const viewport = page.getByLabel('Image viewport', { exact: true });
		const image = viewport.locator('img');
		await viewport.focus();
		await viewport.press('1');
		await expect(image).toHaveCSS('width', '800px');
		await viewport.press('+');
		await expect(image).toHaveCSS('width', '1200px');
		await viewport.evaluate(element => { element.scrollLeft = 200; element.scrollTop = 100; });
		await page.evaluate(() => window.imagePreviewFixture.close());
		await expect(page.locator('#status')).toBeEmpty();
		const editor = page.locator('#editor');
		await editor.evaluate(element => element.setAttribute('hidden', ''));
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		await expect(viewport).toBeHidden();
		expect(await page.evaluate(() => window.imagePreviewFixture.state())).toEqual({ scale: 1.5, scrollLeft: 200, scrollTop: 100 });
		await editor.evaluate(element => element.removeAttribute('hidden'));
		await expect.poll(() => viewport.evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop])).toEqual([200, 100]);
		await viewport.focus();
		await viewport.dispatchEvent('wheel', { deltaY: -10, ctrlKey: true, bubbles: true, cancelable: true });
		await expect.poll(async () => (await page.evaluate(() => window.imagePreviewFixture.state()))!.scale).not.toBe(1.5);
		await viewport.click({ position: { x: 200, y: 200 } });
		await expect(page.locator('#status')).toContainText('200%');
		await viewport.press('Shift+F10');
		await expect(page.locator('#menu')).toContainText('Copy image');
	});

	test('previews a pinch without relayout and lets a newer keyboard zoom take precedence', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		const viewport = page.getByLabel('Image viewport', { exact: true });
		const image = viewport.locator('img');
		await viewport.press('1');
		await expect(image).toHaveCSS('width', '800px');

		const pinch = await viewport.evaluate(async element => {
			const image = element.querySelector('img')!;
			const viewportCenter = element.getBoundingClientRect().left + element.clientWidth / 2;
			const imageCenter = () => (viewportCenter - image.getBoundingClientRect().left) / image.getBoundingClientRect().width;
			const centerBefore = imageCenter();
			const scrollBefore = element.scrollWidth;
			const canceled = [-10, -20, 5].map(deltaY => !element.dispatchEvent(
				new WheelEvent('wheel', { ctrlKey: true, deltaY, bubbles: true, cancelable: true }),
			));
			await new Promise(resolve => requestAnimationFrame(resolve));
			return {
				canceled, centerBefore, centerDuring: imageCenter(), scrollBefore, scrollDuring: element.scrollWidth,
				layoutWidth: image.offsetWidth, visualWidth: image.getBoundingClientRect().width,
				pendingState: window.imagePreviewFixture.state(),
			};
		});
		expect(pinch.canceled).toEqual([true, true, true]);
		expect(pinch.layoutWidth).toBe(800);
		expect(pinch.scrollDuring).toBe(pinch.scrollBefore);
		expect(pinch.visualWidth).toBeCloseTo(800 * Math.exp(0.25), 1);
		expect(pinch.centerDuring).toBeCloseTo(pinch.centerBefore, 3);
		expect(pinch.pendingState!.scale).toBeCloseTo(Math.exp(0.25), 10);
		await expect(page.locator('#status')).toContainText('128%');
		await expect.poll(() => viewport.evaluate(element => element.querySelector('img')!.offsetWidth)).toBe(Math.round(pinch.visualWidth));
		const centerAfter = await viewport.evaluate(element => {
			const image = element.querySelector('img')!.getBoundingClientRect();
			return (element.getBoundingClientRect().left + element.clientWidth / 2 - image.left) / image.width;
		});
		expect(centerAfter).toBeCloseTo(pinch.centerBefore, 3);

		await viewport.evaluate(async element => {
			element.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -10, bubbles: true, cancelable: true }));
			element.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true }));
			await new Promise(resolve => requestAnimationFrame(resolve));
		});
		await expect(page.locator('#status')).toContainText('Fit to window');
	});

	test('restores the zoom and projected scroll position when closed mid-pinch', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		const viewport = page.getByLabel('Image viewport', { exact: true });
		await viewport.press('1');
		const expected = await viewport.evaluate(element => {
			const scrollLeft = (element.scrollLeft + element.clientWidth / 2) * 1.5 - element.clientWidth / 2;
			const scrollTop = (element.scrollTop + element.clientHeight / 2) * 1.5 - element.clientHeight / 2;
			element.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -Math.log(1.5) * 100, bubbles: true, cancelable: true }));
			window.imagePreviewFixture.close();
			return { scrollLeft, scrollTop };
		});
		await page.evaluate(() => window.imagePreviewFixture.open('png'));
		await expect(viewport.locator('img')).toHaveCSS('width', '1200px');
		const restored = (await page.evaluate(() => window.imagePreviewFixture.state()))!;
		expect(Math.abs(restored.scrollLeft - expected.scrollLeft)).toBeLessThanOrEqual(1);
		expect(Math.abs(restored.scrollTop - expected.scrollTop)).toBeLessThanOrEqual(1);
	});

	test('copies raster and SVG images to the real browser clipboard as PNG', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		for (const format of ['png', 'jpg', 'svg']) {
			await page.evaluate(format => window.imagePreviewFixture.open(format), format);
			await page.evaluate(() => navigator.clipboard.writeText('before-image-copy'));
			await page.getByLabel('Image viewport', { exact: true }).focus();
			await page.keyboard.press('ControlOrMeta+C');
			await expect.poll(() => page.evaluate(async () => {
				const items = await navigator.clipboard.read();
				const item = items.find(item => item.types.includes('image/png'));
				const png = await item?.getType('image/png');
				if (!png) return undefined;
				const bitmap = await createImageBitmap(png);
				try { return [bitmap.width, bitmap.height]; } finally { bitmap.close(); }
			})).toEqual([800, 600]);
		}
	});

	test('resolves image binary diffs to two previews and keeps themes and keyboard focus visible', async () => {
		const { page } = browser;
		await page.goto('/imagePreview.html');
		await page.evaluate(() => window.imagePreviewFixture.openDiff());
		await expect(page.locator('.ash-image-preview')).toHaveCount(2);
		await expect(page.locator('.ash-image-preview-controls, [role="toolbar"]')).toHaveCount(0);
		await expect(page.locator('.ash-side-by-side-editor-secondary .ash-image-viewer img')).toHaveJSProperty('naturalWidth', 800);
		await expect(page.locator('.ash-side-by-side-editor-primary .ash-image-viewer img')).toHaveJSProperty('naturalWidth', 320);
		for (const theme of ['dark', 'light', 'hcDark', 'hcLight']) {
			await page.evaluate(theme => window.imagePreviewFixture.theme(theme), theme);
			const viewport = page.getByLabel('Image viewport', { exact: true }).first();
			await viewport.focus();
			await page.keyboard.press('1');
			await expect(viewport).toBeFocused();
			await expect(viewport).toHaveCSS('outline-style', 'solid');
			await expect(viewport.locator('img')).toHaveCSS('width', '800px');
			await browser.info.attach(`image-preview-${theme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		}
	});
});
