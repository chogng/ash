import { expect, type Page } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('chatScreenshot browser component', () => {
	const browserTests = useBrowserTests();
	async function openFixture(page: Page, url: string): Promise<void> {
		await page.goto(url);
		await page.waitForFunction(() => !!window.ashChatInputIntegration);
	}
	async function openScreenshot(page: Page, chinese = false): Promise<void> {
		await page.getByRole('button', { name: chinese ? '添加上下文' : 'Add context', exact: true }).press('Enter');
		await page.getByRole('menuitem', { name: chinese ? '搜索附件' : 'Search attachments', exact: true }).click();
		const calls = await page.evaluate(() => window.ashScreenshotIntegration.state().calls);
		await page.getByRole('dialog').getByRole('option', { name: chinese ? '快照…' : 'Screenshot…', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashScreenshotIntegration.state().calls)).toBe(calls + 1);
		await expect(page.getByRole('dialog', { name: chinese ? '屏幕快照' : 'Screen Capture', exact: true })).toBeVisible();
	}

	test('the existing screenshot shortcut opens the built-in editor and preserves the draft', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1&inlineCode=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		const input = page.getByRole('textbox', { name: 'Chat message', exact: true });
		await input.focus();
		await page.keyboard.insertText('Shortcut draft');
		await page.keyboard.press(process.platform === 'darwin' ? 'Control+Meta+A' : 'Control+Alt+S');
		const overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		await expect(overlay).toBeVisible();
		await overlay.getByRole('button', { name: 'Entire screen', exact: true }).click();
		await expect(overlay.getByRole('button', { name: 'Copy', exact: true })).toHaveClass(/primary/);
		await expect(overlay.getByRole('button', { name: 'Add to Chat', exact: true })).not.toHaveClass(/primary/);
		expect(await page.evaluate(() => window.ashScreenshotIntegration.state().pending)).toBe(false);
		await page.keyboard.press('Escape');
		await expect(page.locator('.ash-screenshot-overlay')).toHaveCount(0);
		expect(await page.evaluate(() => window.ashScreenshotIntegration.draft())).toBe('Shortcut draft');
	});

	test('the standalone shortcut copies on Enter and double-click with AI disabled, and Escape preserves the clipboard', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1&inlineCode=1&disableAI=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await page.getByRole('textbox', { name: 'Chat message', exact: true }).focus();
		const overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		const surface = overlay.getByRole('group', { name: 'Frozen screen and region selection' });
		const clipboard = () => page.evaluate(() => Array.from(window.ashScreenshotIntegration.clipboard() ?? []));
		let first: number[] = [];
		for (const action of ['Enter', 'Escape', 'doubleClick']) {
			await page.keyboard.press(process.platform === 'darwin' ? 'Control+Meta+A' : 'Control+Alt+S');
			await expect(overlay, action).toBeVisible();
			await overlay.getByRole('button', { name: 'Entire screen', exact: true }).click();
			await expect(overlay.getByRole('button', { name: 'Add to Chat', exact: true })).toHaveCount(0);
			if (action === 'doubleClick') await surface.dblclick();
			else await surface.press(action);
			await expect(overlay).toHaveCount(0);
			const bytes = await clipboard();
			expect(bytes.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
			if (action === 'Enter') first = bytes;
			else if (action === 'Escape') expect(bytes).toEqual(first);
			else expect(bytes).not.toEqual(first);
			expect(await page.evaluate(() => window.ashScreenshotIntegration.state().pending)).toBe(false);
		}
	});

	test('a second confirmation cannot race the PNG export', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await openScreenshot(page);
		const overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		await overlay.getByRole('button', { name: 'Entire screen', exact: true }).click();
		const disabled = await overlay.getByRole('button', { name: 'Copy', exact: true }).evaluate(element => {
			const copy = element as HTMLButtonElement;
			copy.click();
			const blocked = copy.disabled;
			copy.click();
			return blocked;
		});
		expect(disabled).toBe(true);
		await expect(overlay).toHaveCount(0);
		expect(await page.evaluate(() => window.ashScreenshotIntegration.clipboard()?.byteLength)).toBeGreaterThan(0);
	});

	test('Agent Window uses the download, cancel and clipboard actions in Chinese', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1&agentScreenshot=1&locale=zh-CN&theme=light');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		const overlay = page.getByRole('dialog', { name: '屏幕快照', exact: true });
		const toolbar = overlay.getByRole('toolbar', { name: '快照工具', exact: true });
		const surface = overlay.getByRole('group', { name: '冻结的屏幕与区域选择' });
		const selectEntire = () => overlay.getByRole('button', { name: '整个屏幕', exact: true }).click();
		const download = toolbar.getByRole('button', { name: '下载快照', exact: true });
		const cancel = toolbar.getByRole('button', { name: '取消', exact: true });
		const confirm = toolbar.getByRole('button', { name: '复制到剪贴板', exact: true });
		await openScreenshot(page, true);
		await selectEntire();
		await expect(overlay.getByRole('button', { name: '快照帮助', exact: true })).toHaveCount(0);
		await expect(toolbar.locator('.ash-icon-copy, .ash-icon-save')).toHaveCount(0);
		await expect(download.locator('.ash-icon-download')).toBeVisible();
		await expect(cancel.locator('.ash-icon-close')).toBeVisible();
		await expect(confirm.locator('.ash-icon-check')).toHaveCSS('font-family', '"Ash UI Variable"');
		await expect(confirm.locator('.ash-icon-check')).toHaveCSS('font-size', '20px');
		await expect(confirm).toHaveCSS('width', '28px');
		await expect(confirm).toHaveCSS('color', 'rgb(16, 124, 16)');
		await expect(cancel).toHaveCSS('color', 'rgb(161, 38, 13)');
		for (const button of [cancel, confirm]) await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(toolbar.getByRole('button').nth(-2)).toHaveAccessibleName('取消');
		await expect(toolbar.getByRole('button').last()).toHaveAccessibleName('复制到剪贴板');
		await surface.press('Alt+F1');
		await expect(page.getByRole('dialog', { name: '快照帮助', exact: true }).getByRole('textbox')).toHaveValue(/按 Enter 或双击选区可复制并关闭/);
		await page.keyboard.press('Escape');
		await download.click();
		await expect(overlay).toHaveAttribute('aria-busy', 'false');
		await expect(download).toBeEnabled();
		await cancel.press('ArrowRight');
		await expect(confirm).toBeFocused();
		await cancel.click();
		await expect(overlay).toHaveCount(0);
		expect(await page.evaluate(() => window.ashScreenshotIntegration.clipboard())).toBeUndefined();

		for (const action of ['click', 'enter', 'doubleClick'] as const) {
			await openScreenshot(page, true);
			await selectEntire();
			if (action === 'click') await confirm.click();
			else if (action === 'doubleClick') await surface.dblclick();
			else await surface.press('Enter');
			await expect(overlay).toHaveCount(0);
			const dimensions = await page.evaluate(async () => {
				const png = window.ashScreenshotIntegration.clipboard()!;
				const bitmap = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
				try { return [bitmap.width, bitmap.height]; }
				finally { bitmap.close(); }
			});
			expect(dimensions).toEqual([800, 480]);
			expect(await page.evaluate(() => window.ashScreenshotIntegration.state().pending)).toBe(false);
		}
	});

	test('Agent Window annotates with a secondary toolbar and restores selection when a tool is toggled off', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1&agentScreenshot=1&locale=zh-CN&theme=light');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await openScreenshot(page, true);
		const overlay = page.getByRole('dialog', { name: '屏幕快照', exact: true });
		await overlay.getByRole('button', { name: '整个屏幕', exact: true }).click();
		const toolbar = overlay.getByRole('toolbar', { name: '快照工具' });
		const options = overlay.getByRole('group', { name: '标注选项' });
		const canvas = overlay.locator('canvas');
		const shape = toolbar.getByRole('button', { name: '图形' });
		const width = options.getByRole('slider', { name: '线宽' });
		const colors = options.getByRole('group', { name: '标注颜色' });
		const handles = overlay.locator('.ash-screenshot-handle');
		const pixel = (x: number, y: number) => canvas.evaluate((element, [x, y]) => {
			return [...(element as HTMLCanvasElement).getContext('2d')!.getImageData(x, y, 1, 1).data];
		}, [x, y]);
		const drag = async (x1: number, y1: number, x2: number, y2: number) => {
			const { x, y, width, height } = (await canvas.boundingBox())!;
			await page.mouse.move(x + x1 * width / 800, y + y1 * height / 480);
			await page.mouse.down();
			await page.mouse.move(x + x2 * width / 800, y + y2 * height / 480, { steps: 4 });
			await page.mouse.up();
		};

		await expect(toolbar.locator('.ash-icon-cursor')).toHaveCount(0);
		await expect(options).toBeHidden();
		await expect(handles.first()).toBeVisible();
		await shape.click();
		await expect(shape).toHaveAttribute('aria-expanded', 'true');
		expect((await options.boundingBox())!.y).toBeGreaterThanOrEqual((await toolbar.boundingBox())!.y + (await toolbar.boundingBox())!.height);
		await shape.press('ArrowDown');
		await expect(options.getByRole('button', { name: '矩形' })).toBeFocused();
		await options.getByRole('button', { name: '填充' }).click();
		await colors.getByRole('button', { name: '蓝色' }).click();
		await drag(80, 60, 180, 140);
		expect(await pixel(130, 100)).toEqual([59, 130, 246, 255]);
		await options.getByRole('button', { name: '椭圆' }).click();
		await drag(210, 60, 310, 140);
		expect(await pixel(260, 100)).toEqual([59, 130, 246, 255]);
		expect(await pixel(211, 61)).not.toEqual([59, 130, 246, 255]);
		await options.getByRole('button', { name: '直线' }).click();
		await expect(options.getByRole('button', { name: '填充' })).toBeDisabled();
		await width.fill('10');
		await expect(width).toHaveAttribute('aria-valuetext', '10 像素');
		await drag(340, 100, 450, 100);
		expect(await pixel(390, 103)).toEqual([59, 130, 246, 255]);
		const custom = colors.getByRole('button', { name: '自定义颜色' });
		await custom.click();
		const picker = page.getByRole('dialog', { name: '自定义颜色', exact: true });
		const value = picker.getByRole('textbox', { name: '颜色值' });
		await value.fill('#c026d3');
		await value.press('Enter');
		await page.keyboard.press('Escape');
		await expect(custom).toBeFocused();
		await expect(custom).toHaveAttribute('aria-pressed', 'true');
		await toolbar.getByRole('button', { name: '箭头' }).click();
		await expect(toolbar.locator('.ash-icon-arrow-up-right')).toBeVisible();
		await expect(width).toHaveValue('10');
		await expect(options.getByRole('button', { name: '直线' })).toBeHidden();
		await drag(80, 180, 180, 180);
		expect(await pixel(130, 180)).toEqual([192, 38, 211, 255]);
		await toolbar.getByRole('button', { name: '画笔' }).click();
		await expect(toolbar.locator('.ash-icon-edit-line')).toBeVisible();
		await expect(colors).toBeVisible();
		await toolbar.getByRole('button', { name: '文字' }).click();
		await expect(colors).toBeHidden();
		await options.getByRole('slider', { name: '字号' }).fill('32');
		await expect(options.getByRole('slider')).toHaveAttribute('aria-valuetext', '32 像素');
		const mosaic = toolbar.getByRole('button', { name: '马赛克' });
		await mosaic.click();
		await expect(mosaic.locator('.ash-icon-mosaic')).toBeVisible();
		await expect(options).toBeHidden();
		await expect(handles.first()).toBeHidden();
		await mosaic.click();
		await expect(mosaic).toHaveAttribute('aria-pressed', 'false');
		await expect(handles.first()).toBeVisible();
	});

	test('the built-in screenshot command creates a code image from unsaved selected text without capturing the screen', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1&inlineCode=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await page.getByRole('button', { name: 'Create code image', exact: true }).click();
		const overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		await expect(overlay).toBeVisible();
		const greenPixels = await overlay.locator('canvas').evaluate(canvas => {
			const element = canvas as HTMLCanvasElement;
			const image = element.getContext('2d')!.getImageData(0, 0, element.width, element.height).data;
			let count = 0;
			for (let offset = 0; offset < image.length; offset += 4) if (image[offset] === 0 && image[offset + 1] === 170 && image[offset + 2] === 0) count++;
			return count;
		});
		expect(greenPixels).toBeGreaterThan(10);
		const surface = overlay.getByRole('group', { name: 'Frozen screen and region selection' });
		await surface.press('Alt+F2');
		const summary = page.getByRole('dialog', { name: 'Screenshot selection', exact: true });
		await expect(summary.getByRole('textbox')).toHaveValue(/const unsaved = 42;\nreturn unsaved;/);
		await page.keyboard.press('Escape');
		await overlay.getByRole('button', { name: 'Add to Chat', exact: true }).click();
		const image = await submittedImage(page);
		expect(image.width).toBeGreaterThan(400);
		expect(image.pixel).toEqual([99, 102, 241, 255]);
		expect(await page.evaluate(() => window.ashScreenshotIntegration.state().calls)).toBe(0);
	});

	test('retiring the screenshot service closes its direct component and prevents further capture', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await openScreenshot(page);
		await expect(page.locator('iframe')).toHaveCount(0);
		await page.evaluate(() => window.ashScreenshotIntegration.stopImageEditor());
		await expect(page.locator('.ash-screenshot-overlay')).toHaveCount(0);
		await expect.poll(() => page.evaluate(() => window.ashScreenshotIntegration.state().pending)).toBe(false);
		await page.getByRole('button', { name: 'Add context', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Search attachments', exact: true }).click();
		await page.getByRole('dialog').getByRole('option', { name: 'Screenshot…', exact: true }).click();
		await expect(page.getByLabel('Context error')).toContainText('The screenshot tool is unavailable');
		expect(await page.evaluate(() => window.ashScreenshotIntegration.state().calls)).toBe(1);
	});

	test('independent code images survive a draft switch and attach only when requested', async function () {
		const { page } = browserTests;
		await openFixture(page, '/chatInput.html?screenshotFixture=1&inlineCode=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await page.getByRole('button', { name: 'Create code image', exact: true }).click();
		await expect(page.getByRole('dialog', { name: 'Screen Capture', exact: true })).toBeVisible();
		expect(await page.evaluate(() => window.ashScreenshotIntegration.state().pending)).toBe(false);
		await page.evaluate(() => window.ashScreenshotIntegration.switchDraft());
		const overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		await expect(overlay).toBeVisible();
		await overlay.getByRole('button', { name: 'Add to Chat', exact: true }).click();
		await expect(page.locator('.ash-screenshot-overlay')).toHaveCount(0);
		expect(await page.evaluate(() => window.ashScreenshotIntegration.draft())).toMatch(/^Next conversation/);
		expect(await page.evaluate(() => window.ashScreenshotIntegration.state().pending)).toBe(false);
		expect((await submittedImage(page)).width).toBeGreaterThan(400);
	});

	async function submittedImage(page: Page): Promise<{ width: number; height: number; pixel: number[]; }> {
		await page.locator('[data-action-id="ash.chat.input.send"] button').click();
		await expect(page.getByLabel('Submission')).not.toBeEmpty();
		return page.evaluate(async () => {
			const [attachment] = JSON.parse(document.querySelector('[aria-label="Submission"]')!.textContent!);
			const bitmap = await createImageBitmap(await (await fetch(attachment.content)).blob());
			try {
				const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
				const context = canvas.getContext('2d')!;
				context.drawImage(bitmap, 0, 0);
				return { width: bitmap.width, height: bitmap.height, pixel: [...context.getImageData(0, 0, 1, 1).data] };
			} finally { bitmap.close(); }
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`frozen code images reset annotations without recapturing in ${locale}`, async function () {
			const { page } = browserTests;
			const chinese = locale === 'zh-CN';
			await openFixture(page, `/chatInput.html?screenshotFixture=1&inlineCode=1&locale=${locale}`);
			await page.evaluate(() => window.ashChatInputIntegration.showModels());
			await page.getByRole('button', { name: 'Create code image', exact: true }).click();
			const overlay = page.getByRole('dialog', { name: chinese ? '屏幕快照' : 'Screen Capture', exact: true });
			const canvas = overlay.locator('canvas');
			const original = await canvas.evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL());
			await expect(overlay.getByRole('button', { name: chinese ? '重新拍摄' : 'Retake', exact: true })).toHaveCount(0);
			await overlay.getByRole('button', { name: chinese ? '矩形' : 'Rectangle', exact: true }).click();
			const bounds = (await canvas.boundingBox())!;
			await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.2);
			await page.mouse.down();
			await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height * 0.7, { steps: 3 });
			await page.mouse.up();
			expect(await canvas.evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).not.toBe(original);
			const reset = overlay.getByRole('button', { name: chinese ? '重置标注' : 'Reset annotations', exact: true });
			await reset.focus();
			await reset.press('Enter');
			await expect(overlay).toBeVisible();
			expect(await canvas.evaluate(canvas => (canvas as HTMLCanvasElement).toDataURL())).toBe(original);
			const surface = overlay.getByRole('group', { name: chinese ? '冻结的屏幕与区域选择' : 'Frozen screen and region selection' });
			await expect(surface).toBeFocused();
			await surface.press('Alt+F1');
			await expect(page.getByRole('dialog', { name: chinese ? '快照帮助' : 'Screenshot Help', exact: true }).getByRole('textbox')).toHaveValue(new RegExp(chinese ? '重置标注' : 'Reset annotations'));
			await page.keyboard.press('Escape');
			await overlay.getByRole('button', { name: chinese ? '加入聊天' : 'Add to Chat', exact: true }).click();
			expect((await submittedImage(page)).pixel).toEqual([99, 102, 241, 255]);
			expect(await page.evaluate(() => window.ashScreenshotIntegration.state().calls)).toBe(0);
		});
	}

	for (const [locale, theme] of [['en', 'light'], ['zh-CN', 'dark'], ['en', 'hcDark'], ['zh-CN', 'hcLight']]) {
		test(`screen selection, keyboard adjustment, accessible help and export in ${locale} ${theme}`, async function () {
			const { page } = browserTests;

			await openFixture(page, `/chatInput.html?screenshotFixture=1&locale=${locale}&theme=${theme}`);
			await page.evaluate(() => window.ashChatInputIntegration.showModels());
			const chinese = locale === 'zh-CN';
			await openScreenshot(page, chinese);
			const overlay = page.getByRole('dialog', { name: chinese ? '屏幕快照' : 'Screen Capture', exact: true });
			const surface = overlay.getByRole('group', { name: chinese ? '冻结的屏幕与区域选择' : 'Frozen screen and region selection' });
			await expect(surface).toBeFocused();
			const bounds = (await overlay.locator('canvas').boundingBox())!;
			await page.mouse.move(bounds.x + bounds.width * 0.75, bounds.y + bounds.height * 0.75);
			await page.mouse.down();
			await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.5, { steps: 4 });
			await expect(overlay.locator('.ash-screenshot-toolbar')).toBeHidden();
			await page.mouse.up();
			const toolbar = overlay.getByRole('group', { name: chinese ? '快照工具' : 'Screenshot tools' });
			await expect(toolbar).toBeVisible();
			// The directly mounted component must load its bundled font; labels remain discoverable without visible text.
			await expect.poll(() => toolbar.evaluate(element => {
				return [...element.ownerDocument.fonts].some(font => font.family.replaceAll(/["']/g, '') === 'Ash Snapshot Icons' && font.status === 'loaded');
			})).toBe(true);
			const buttons = toolbar.getByRole('button');
			expect(await buttons.count()).toBe(14);
			for (const action of await buttons.all()) {
				await expect(action).toHaveText('');
				await expect(action).toHaveAttribute('aria-label', /\S/);
				await expect(action).toHaveAttribute('title', /\S/);
				const glyph = action.locator('[aria-hidden="true"]');
				await expect(glyph).toHaveAttribute('data-glyph', /\S/);
				await expect(glyph).toHaveCSS('font-size', '16px');
				const box = (await action.boundingBox())!;
				expect({ width: box.width, height: box.height }).toEqual({ width: 24, height: 24 });
			}
			await expect(toolbar.getByRole('button', { name: chinese ? '选择' : 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true');
			await overlay.getByRole('button', { name: chinese ? '坐标' : 'Coordinates', exact: true }).click();
			await expect(overlay.getByLabel('X', { exact: true })).toHaveValue('400');
			await expect(overlay.getByLabel(chinese ? '宽度' : 'Width', { exact: true })).toHaveValue('200');
			await surface.focus();
			await surface.press('ArrowRight');
			await surface.press('Shift+ArrowRight');
			await expect(overlay.getByLabel('X', { exact: true })).toHaveValue('401');
			await expect(overlay.getByLabel(chinese ? '宽度' : 'Width', { exact: true })).toHaveValue('201');
			await surface.press('ArrowLeft');
			await surface.press('Shift+ArrowLeft');
			await surface.press('Alt+F1');
			const help = page.getByRole('dialog', { name: chinese ? '快照帮助' : 'Screenshot Help', exact: true });
			await expect(help.getByRole('textbox')).toHaveValue(new RegExp(chinese ? 'Shift\\+方向键' : 'Shift\\+arrow keys'));
			await page.keyboard.press('Escape');
			await expect(surface).toBeFocused();
			await surface.press('Alt+F2');
			const summary = page.getByRole('dialog', { name: chinese ? '快照选区' : 'Screenshot selection', exact: true });
			await expect(summary.getByRole('textbox')).toHaveValue(new RegExp(chinese ? '宽度 200' : 'Width 200'));
			await page.keyboard.press('Escape');
			expect(await overlay.locator('.ash-screenshot-toolbar').evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
			await page.screenshot({ path: browserTests.info.outputPath(`screen-selection-${locale}-${theme}.png`) });
			await overlay.getByRole('button', { name: chinese ? '加入聊天' : 'Add to Chat', exact: true }).click();
			await expect(page.locator('.ash-screenshot-overlay')).toHaveCount(0);
			await expect(page.getByRole('textbox', { name: 'Chat message', exact: true })).toBeFocused();
			expect(await submittedImage(page)).toEqual({ width: 200, height: 120, pixel: [255, 255, 0, 255] });
		});
	}

	test('selection handles, text, ink, mosaic and undo share the exported image history', async function () {
		const { page } = browserTests;

		await openFixture(page, '/chatInput.html?screenshotFixture=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await openScreenshot(page);
		const overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		await expect(overlay.getByRole('button', { name: 'Pin', exact: true })).toHaveCount(0);
		await overlay.getByRole('button', { name: 'Entire screen', exact: true }).click();
		const image = (await overlay.locator('canvas').boundingBox())!;
		const point = (x: number, y: number) => ({ x: image.x + x * image.width / 800, y: image.y + y * image.height / 480 });
		await overlay.getByRole('button', { name: 'Rectangle', exact: true }).click();
		await page.mouse.move(point(100, 80).x, point(100, 80).y);
		await page.mouse.down();
		await page.mouse.move(point(300, 160).x, point(300, 160).y, { steps: 3 });
		await page.mouse.up();
		expect(await overlay.locator('canvas').evaluate(canvas => [...(canvas as HTMLCanvasElement).getContext('2d')!.getImageData(200, 80, 1, 1).data])).toEqual([239, 68, 68, 255]);
		await overlay.getByRole('button', { name: 'Text', exact: true }).click();
		await page.mouse.click(point(120, 180).x, point(120, 180).y);
		await overlay.getByLabel('Annotation text', { exact: true }).fill('Synthetic label');
		await overlay.getByLabel('Annotation text', { exact: true }).press('Enter');
		await expect(overlay.getByRole('status')).toContainText('Annotations: 2');
		await overlay.getByRole('button', { name: 'Mosaic', exact: true }).click();
		await page.mouse.move(point(400, 240).x, point(400, 240).y);
		await page.mouse.down();
		await page.mouse.move(point(600, 360).x, point(600, 360).y, { steps: 3 });
		await page.mouse.up();
		await expect(overlay.getByRole('status')).toContainText('Annotations: 3');
		await overlay.getByRole('button', { name: 'Undo', exact: true }).click();
		await expect(overlay.getByRole('status')).toContainText('Annotations: 2');
		await overlay.getByRole('button', { name: 'Select', exact: true }).click();
		const handle = overlay.locator('[data-handle="se"]');
		await handle.hover();
		await page.mouse.down();
		await page.mouse.move(point(700, 420).x, point(700, 420).y, { steps: 3 });
		await page.mouse.up();
		await overlay.getByRole('button', { name: 'Add to Chat', exact: true }).click();
		const result = await submittedImage(page);
		expect(result.width).toBe(700);
		expect(result.height).toBe(420);
	});

	test('Retake removes the frozen overlay and captures a fresh image', async function () {
		const { page } = browserTests;

		await openFixture(page, '/chatInput.html?screenshotFixture=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		await openScreenshot(page);
		let overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		await overlay.getByRole('button', { name: 'Entire screen', exact: true }).click();
		await overlay.getByRole('button', { name: 'Retake', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashScreenshotIntegration.state().calls)).toBe(2);
		overlay = page.getByRole('dialog', { name: 'Screen Capture', exact: true });
		await overlay.getByRole('button', { name: 'Entire screen', exact: true }).click();
		await overlay.getByRole('button', { name: 'Add to Chat', exact: true }).click();
		expect(await page.evaluate(() => window.ashScreenshotIntegration.state().overlays)).toEqual([0, 0]);
		expect(await submittedImage(page)).toEqual({ width: 800, height: 480, pixel: [0, 0, 255, 255] });
	});

	for (const phase of ['capturing', 'selection']) {
		test(`switching drafts cancels ${phase} and ignores late screenshot results`, async function () {
			const { page } = browserTests;

			await openFixture(page, `/chatInput.html?screenshotFixture=1${phase === 'capturing' ? '&holdScreenshot=1' : ''}`);
			await page.evaluate(() => window.ashChatInputIntegration.showModels());
			if (phase === 'selection') await openScreenshot(page);
			else {
				await page.getByRole('button', { name: 'Add context', exact: true }).click();
				await page.getByRole('menuitem', { name: 'Search attachments', exact: true }).click();
				await page.getByRole('dialog').getByRole('option', { name: 'Screenshot…', exact: true }).click();
			}
			await expect.poll(() => page.evaluate(() => window.ashScreenshotIntegration.state().calls)).toBe(1);
			await page.evaluate(() => window.ashScreenshotIntegration.switchDraft());
			await expect(page.getByRole('dialog')).toHaveCount(0);
			await page.evaluate(() => window.ashScreenshotIntegration.release());
			await expect(page.getByRole('textbox', { name: 'Chat message', exact: true })).toHaveValue('Next conversation');
			expect((await page.evaluate(() => window.ashScreenshotIntegration.state())).pending).toBe(false);
		});
	}

	test('Escape restores the unsent draft without adding an image', async function () {
		const { page } = browserTests;

		await openFixture(page, '/chatInput.html?screenshotFixture=1');
		await page.evaluate(() => window.ashChatInputIntegration.showModels());
		const input = page.getByRole('textbox', { name: 'Chat message', exact: true });
		await input.fill('Keep my draft');
		await openScreenshot(page);
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('Keep my draft');
	});
});
