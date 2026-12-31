import { expectMotionFrame, exportArtifactFormat, openArtifactExport, startArtifactChat } from '../../automation/artifacts.js';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

const test = base.extend({
	page: async ({ page }, use) => {
		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		page.on('console', message => { if (message.type() === 'error') errors.push(message.text() + ' ' + message.location().url); });
		const chinese = await page.evaluate(() => navigator.language === 'zh-CN');
		await page.goto('/sessions.html?artifacts&artifactExamples' + (chinese ? '&locale=zh-CN' : ''));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: chinese ? '资源库' : 'Your library', exact: true }).click();
		await use(page);
		expect(errors).toEqual([]);
		expect(await page.evaluate(() => [...window.ashSessionsIntegration.errors])).toEqual([]);
	},
});

async function expectPreviewColor(player: Locator, rgb: number, leftHalf = false): Promise<void> {
	await expect.poll(() => player.locator('.ash-motion-picture > canvas').evaluate((element, { rgb, leftHalf }) => {
		const canvas = element as HTMLCanvasElement;
		const pixels = canvas.getContext('2d')!.getImageData(0, 0, leftHalf ? canvas.width / 2 : canvas.width, canvas.height).data;
		let count = 0;
		for (let i = 0; i < pixels.length; i += 4) {
			if (pixels[i + 3] === 255 && (pixels[i] << 16 | pixels[i + 1] << 8 | pixels[i + 2]) === rgb) count++;
		}
		return count;
	}, { rgb, leftHalf })).toBeGreaterThan(100);
}

async function expectMediaStorageReleased(page: Page): Promise<void> {
	expect(await page.evaluate(async () => {
		const directory = await navigator.storage.getDirectory();
		const files = [];
		for await (const name of directory.keys()) {
			if (name.startsWith('ash-export-')) files.push(name);
		}
		return files;
	})).toEqual([]);
}

test.use({ viewport: { width: 1400, height: 840 } });

test('Motion draft templates preserve prompt text and explicit settings', async ({ page }, testInfo) => {
	await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
	const start = page.locator('.ash-motion-starter:visible');
	const input = page.locator('.ash-chat-input-editor:visible');
	await expect(start.getByRole('heading')).toHaveText('What do you want to make?');
	await expect(start.locator('.ash-motion-template:not([inert])')).toHaveCount(3);
	await page.screenshot({ path: testInfo.outputPath('motion-new.png') });
	await expect(page.locator('.ash-motion-editor.empty')).toBeVisible();
	await start.getByRole('button', { name: 'Launch video', exact: true }).click();
	await expect(input).toContainText('A launch video for');
	await page.keyboard.insertText('City Lab');
	await start.getByRole('button', { name: 'Video settings' }).click();
	await page.getByRole('menuitem', { name: 'Length', exact: true }).press('ArrowRight');
	await page.getByText('10s', { exact: true }).click();
	await start.getByRole('button', { name: 'Product demo', exact: true }).click();
	await expect(input).toContainText('A product demo of City Lab');
	await expect(start).toContainText('16:9 · 10s · Voiceover');
	await start.getByRole('button', { name: 'Video settings' }).click();
	await expect(page.getByRole('menuitem', { name: 'Aspect ratio' })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('motion-settings.png') });
	await page.keyboard.press('Escape');
	await start.getByRole('button', { name: 'Pause samples' }).click();
	await expect(start.getByRole('button', { name: 'Play samples' })).toBeVisible();
	await page.locator('.ash-chat-input-artifact-pill[data-artifact-kind="motion"] button').click();
	await expect(start).toBeHidden();
	await expect(input).toContainText('A product demo of City Lab');
});

test('Motion opens a local template as editable scenes and restores it from the library', async ({ page }, testInfo) => {
	await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
	const start = page.locator('.ash-motion-starter:visible');
	await start.getByRole('button', { name: 'Launch video', exact: true }).click();
	await page.keyboard.insertText('City Lab');
	await start.getByRole('button', { name: 'Use template' }).click();
	const player = page.locator('.ash-motion-editor:visible');
	await expect(player.locator('.ash-motion-shot')).toHaveCount(3);
	await expect(player.locator('.ash-motion-time')).toHaveText('0:00 / 0:20');
	await expect(start).toBeHidden();
	await expect(page.locator('.ash-chat-input-editor:visible')).toContainText('A launch video for City Lab');
	await page.screenshot({ path: testInfo.outputPath('motion-template.png') });
	await player.locator('.ash-motion-shot').nth(1).click();
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	await player.getByRole('textbox', { name: 'Text 1' }).fill('A place for everyone.');
	await expect(player.locator('.ash-motion-picture')).toContainText('A place for everyone.');
	await page.screenshot({ path: testInfo.outputPath('motion-template-tweaks.png') });
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
	const card = page.locator('.ash-artifacts-card.motion').filter({ hasText: /Untitled motion/i });
	await expect(card).toBeVisible();
	await card.click();
	await expect(player.locator('.ash-motion-shot')).toHaveCount(3);
	await player.locator('.ash-motion-shot').nth(1).click();
	await expect(player.locator('.ash-motion-picture')).toContainText('A place for everyone.');
	await startArtifactChat(page);
	await expect(page.locator('.ash-motion-draft-card:visible')).toContainText('3 scenes · 20s · 16:9');
	await expect(page.locator('.ash-chat-input-editor:visible')).toContainText('A launch video for City Lab');
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
	await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
	await expect(start).toBeVisible();
	await expect(player).toHaveClass(/empty/);
	await expect(page.locator('.ash-motion-draft-card:visible')).toHaveCount(0);
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
	await expect(card).toHaveCount(1);
});

test('Motion edits, scrubs and splits a scene without losing the original animation', async ({ page }, testInfo) => {
	await page.locator('.ash-artifacts-card.motion').click();
	const player = page.locator('.ash-motion-editor:visible');
	const strip = player.locator('.ash-motion-strip');
	await expect(strip.locator('.ash-motion-shot')).toHaveCount(1);
	await expect(strip).toContainText('2.4s');
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	const panel = player.locator('.ash-motion-inspector');
	await panel.getByRole('textbox', { name: 'Name' }).fill('Introduction');
	await panel.getByRole('textbox', { name: 'Text 1' }).fill('A new studio');
	await expect(player.locator('.ash-motion-picture')).toContainText('A new studio');
	await panel.getByRole('button', { name: '0.5×' }).click();
	await expect(strip).toContainText('4.8s');
	await panel.getByRole('textbox', { name: 'Caption' }).fill('Opening day');
	await expect(player.locator('.ash-motion-picture')).toContainText('Opening day');
	await page.screenshot({ path: testInfo.outputPath('motion-inspector.png') });
	await panel.getByRole('button', { name: 'Close settings' }).click();
	await strip.locator('.ash-motion-shot').click();
	await strip.getByRole('button', { name: 'Scene options for Introduction' }).click();
	await page.getByRole('menuitem', { name: 'Split at playhead' }).click();
	await expect(strip.locator('.ash-motion-shot')).toHaveCount(2);
	await player.locator('.ash-motion-stage').press('ControlOrMeta+z');
	await expect(strip.locator('.ash-motion-shot')).toHaveCount(1);
	await player.locator('.ash-motion-stage').press('ControlOrMeta+Shift+z');
	await expect(strip.locator('.ash-motion-shot')).toHaveCount(2);
	await player.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(player.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await player.getByRole('button', { name: 'Pause', exact: true }).click();
	await player.getByRole('button', { name: 'Restart', exact: true }).click();
	await expect(player.locator('.ash-motion-time')).toHaveText('0:00 / 0:04');
	await page.screenshot({ path: testInfo.outputPath('motion-editor.png') });
});

async function openCityFilm(page: Page) {
	await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
	const start = page.locator('.ash-motion-starter:visible');
	await start.getByRole('button', { name: 'Preview Explainer', exact: true }).click();
	await start.getByRole('button', { name: 'Explainer', exact: true }).click();
	await start.getByRole('button', { name: 'Video settings' }).click();
	await page.getByRole('menuitem', { name: 'Length', exact: true }).press('ArrowRight');
	await page.getByText('15s', { exact: true }).click();
	await start.getByRole('button', { name: 'Use template' }).click();
	const player = page.locator('.ash-motion-editor:visible');
	await expect(player.locator('.ash-motion-time')).toHaveText('0:00 / 0:15');
	await expect(player.locator('.ash-motion-shot')).toHaveCount(5);
	return player;
}

test('Motion scene Ask Ash preserves the selected scene and follows the AI setting', async ({ page }) => {
	const player = await openCityFilm(page);
	await player.locator('.ash-motion-shot').nth(1).click();
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Edit scene', exact: true }).click();
	const scene = page.getByRole('region', { name: 'Motion scene' });
	const viewport = scene.locator('.ash-fixed-scene .ash-canvas-viewport');
	const frame = viewport.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
	await expect(frame).toHaveCount(1);
	await expect(viewport).toHaveCSS('background-image', 'none');
	await expect(scene.getByRole('button', { name: /Move canvas|Add frame|Design|Code/ })).toHaveCount(0);
	const world = viewport.locator('.ash-canvas-world');
	const transform = await world.evaluate(node => node.style.transform);
	await viewport.hover();
	await page.mouse.wheel(120, 180);
	await scene.press('h');
	await scene.press('f');
	await scene.press('ArrowRight');
	await expect(frame).toHaveCount(1);
	expect(await world.evaluate(node => node.style.transform)).toBe(transform);
	const ask = page.getByRole('menuitem', { name: 'Ask Ash', exact: true });
	await scene.press('Shift+F10');
	await ask.click();
	await expect(page.locator('.ash-chat-input-editor:visible')).toContainText('Scene 2 “Q3 share”');
	await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('chat.disableAIFeatures', true));
	await scene.press('Shift+F10');
	await expect(ask).toBeDisabled();
});

test('Motion object toolbar opens keyframes for the selected artwork', async ({ page }) => {
	const player = await openCityFilm(page);
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Edit scene', exact: true }).click();
	const canvas = page.getByRole('region', { name: 'Motion scene' });
	await canvas.press('Escape');
	await canvas.press('Shift+F10');
	await expect(page.getByRole('menuitem', { name: 'Back to film', exact: true })).toBeEnabled();
	await page.keyboard.press('Escape');
	await canvas.press('r');
	await canvas.press('Shift+F10');
	await expect(page.getByRole('menuitem', { name: 'Edit keyframes', exact: true })).toBeEnabled();
	await expect(page.getByRole('menuitem', { name: 'Add comment', exact: true })).toBeEnabled();
	await expect(page.getByRole('menuitem', { name: 'Copy', exact: true })).toBeEnabled();
	await expect(page.getByRole('menuitem', { name: 'Ask Ash', exact: true })).toBeEnabled();
	await expect(page.getByRole('menuitem', { name: 'Create component' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	const toolbar = canvas.locator('.ash-canvas-object-toolbar');
	await toolbar.getByRole('button', { name: 'Edit keyframes', exact: true }).click();
	await expect(toolbar).toHaveCount(0);
	await page.getByRole('button', { name: 'Add keyframe', exact: true }).click();
	await page.getByRole('button', { name: 'Back to film', exact: true }).click();
	await expect(player.locator('.ash-motion-shot')).toHaveCount(5);
});

test('Motion shows the shared text toolbar only while editing artwork', async ({ page }) => {
	const player = await openCityFilm(page);
	const toolbar = page.getByRole('toolbar', { name: 'Text formatting' });
	await expect(toolbar).toHaveCount(0);
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Edit scene', exact: true }).click();
	const canvas = page.getByRole('region', { name: 'Motion scene' });
	await canvas.press('t');
	await canvas.locator('.ash-canvas-viewport').click();
	const editor = canvas.getByRole('textbox', { name: 'Edit text' });
	await expect(editor).toBeFocused();
	await page.keyboard.type('Scene title');
	await page.keyboard.press('ControlOrMeta+a');
	await toolbar.getByRole('button', { name: 'Italic', exact: true }).click();
	await expect(editor.locator('span').first()).toHaveCSS('font-style', 'italic');
	await toolbar.getByRole('button', { name: 'Motion', exact: true }).click();
	await expect(toolbar).toHaveCount(0);
	await expect(player.locator('.ash-motion-shot')).toHaveCount(5);
	await expect(player.locator('.ash-motion-picture')).toContainText('Scene title');
});

test('Motion footer keeps playback available and moves editing actions into a keyboard menu', async ({ page }, testInfo) => {
	const player = await openCityFilm(page);
	const footer = player.locator('.ash-editor-footer-control');
	const floating = footer.locator('.ash-floating-toolbar');
	await expect(floating).toHaveCount(1);
	await expect(page.locator('.ash-sessions-design-view:visible .ash-canvas-viewport')).toHaveCount(0);
	const playback = floating.getByRole('toolbar', { name: 'Playback controls' });
	const tools = floating.getByRole('toolbar', { name: 'Motion editor' });
	const add = tools.getByRole('button', { name: 'Add to film' });
	const more = tools.getByRole('button', { name: 'More Actions' });
	await expect(add).toBeVisible();
	await page.setViewportSize({ width: 1130, height: 680 });
	await expect(more).toBeVisible();
	await expect(add).toBeHidden();
	await expect(footer.locator('.ash-motion-shot')).toHaveCount(5);
	await playback.getByRole('button', { name: 'Play', exact: true }).click();
	await playback.getByRole('button', { name: 'Pause', exact: true }).click();
	await playback.getByRole('button', { name: 'Restart' }).click();
	await expect(footer.locator('.ash-motion-time')).toHaveText('0:00 / 0:15');
	const openAdd = async () => {
		await more.press('Enter');
		await page.getByRole('menuitem', { name: 'Add to film', exact: true }).press('ArrowRight');
		await expect(page.getByRole('menuitem', { name: 'Add scene', exact: true })).toBeInViewport({ ratio: 1 });
	};
	await openAdd();
	await page.screenshot({ path: testInfo.outputPath('motion-footer-overflow.png') });
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await expect(more).toBeFocused();
	await openAdd();
	await page.getByRole('menuitem', { name: 'Add scene', exact: true }).press('Enter');
	await expect(footer.locator('.ash-motion-shot')).toHaveCount(6);
	await player.getByRole('button', { name: 'Close settings', exact: true }).click();
	await page.setViewportSize({ width: 1400, height: 840 });
	await expect(add).toBeVisible();
	await expect(more).toBeHidden();
});

test('Motion presents the mounted player and keeps its transport and playhead on exit', async ({ page }, testInfo) => {
	const player = await openCityFilm(page);
	const stage = player.locator('.ash-motion-stage');
	const strip = player.locator('.ash-motion-strip');
	const transport = player.locator('.ash-motion-transport');
	const play = transport.getByRole('button', { name: 'Play', exact: true });
	const pause = transport.getByRole('button', { name: 'Pause', exact: true });
	const present = transport.getByRole('button', { name: 'Present', exact: true });
	const exit = transport.getByRole('button', { name: 'Exit presentation', exact: true });
	const loop = transport.getByRole('button', { name: 'Loop film' });
	const time = transport.locator('.ash-motion-time');
	const fullscreen = () => player.evaluate(node => node.ownerDocument.fullscreenElement === node);
	const original = await player.evaluateHandle(node => Array.from(node.querySelectorAll('.ash-motion-stage, .ash-motion-transport, .ash-motion-volume')));
	await loop.click();
	await stage.press('Shift+ArrowRight');
	await expect(time).not.toHaveText('0:00 / 0:15');
	await play.click();
	await expect(pause).toBeVisible();
	await expect(strip).toBeVisible();
	await expect.poll(fullscreen).toBe(false);
	await present.click();
	await expect.poll(fullscreen).toBe(true);
	await expect(stage).toBeFocused();
	await expect(strip).toBeHidden();
	await expect(pause).toBeVisible();
	await expect(player.locator('.ash-artifact-presentation-toolbar')).toHaveCount(0);
	await page.keyboard.press('Space');
	await expect(play).toBeVisible();
	const position = await time.innerText();
	expect(position).not.toBe('0:00 / 0:15');
	await page.screenshot({ path: testInfo.outputPath('motion-present.png') });
	await exit.click();
	await expect.poll(fullscreen).toBe(false);
	await expect(stage).toBeFocused();
	await expect(strip).toBeVisible();
	await expect(time).toHaveText(position);
	await expect(loop).toHaveAttribute('aria-pressed', 'true');
	await present.click();
	await expect.poll(fullscreen).toBe(true);
	await expect(pause).toBeVisible();
	await page.evaluate(() => document.exitFullscreen());
	await expect(present).toBeVisible();
	await expect(stage).toBeFocused();
	await expect(play).toBeVisible();
	await expect(strip).toBeVisible();
	expect(await original.evaluate(nodes => nodes.length === 3 && nodes.every(node => node.isConnected))).toBe(true);
	await original.dispose();
});

test('Motion stays usable in the pane when full screen is denied', async ({ page }) => {
	const player = await openCityFilm(page);
	await player.evaluate(element => {
		element.requestFullscreen = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
	});
	await player.getByRole('button', { name: 'Present', exact: true }).click();
	await expect(player.getByRole('button', { name: 'Exit presentation' })).toBeVisible();
	await expect(player.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await expect(player.locator('.ash-motion-strip')).toBeHidden();
	await page.keyboard.press('Escape');
	await expect(player.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
	await expect(player.locator('.ash-motion-strip')).toBeVisible();
	await expect(player.locator('.ash-motion-stage')).toBeFocused();
});

test('Motion fits the film above the bottom controls on the Slides workspace background', async ({ page }, testInfo) => {
	const player = await openCityFilm(page);
	const checkFit = async (ratio: number, stacked = false) => {
		const boxes = await player.evaluate(editor => {
			const rect = (selector: string): DOMRectReadOnly => editor.querySelector(selector)!.getBoundingClientRect().toJSON();
			return {
				editor: editor.getBoundingClientRect().toJSON(), stage: rect('.ash-motion-stage'), picture: rect('.ash-motion-picture'),
				frame: rect('.ash-motion-picture > canvas'), controls: rect('.ash-motion-transport'), toolbar: rect('.ash-floating-toolbar'), strip: rect('.ash-motion-strip'),
				panel: rect('.ash-motion-inspector'),
			};
		});
		const { editor, stage, picture, frame, controls, strip, panel } = boxes;
		expect(frame.width).toBeGreaterThan(0);
		expect(frame.width).toBeCloseTo(Math.min(picture.width, picture.height * ratio), 0);
		expect(frame.width).toBeCloseTo(frame.height * ratio, 0);
		expect(frame.left - stage.left).toBeCloseTo(stage.right - frame.right, 0);
		expect(frame.top - stage.top).toBeCloseTo(stage.bottom - frame.bottom, 0);
		if (stacked) {
			expect(stage.bottom).toBe(panel.top);
			expect(panel.bottom).toBe(controls.top);
		} else {
			expect(stage.bottom).toBe(controls.top);
		}
		expect(controls.bottom).toBe(strip.top);
		expect(strip.top - boxes.toolbar.bottom).toBe(16);
		expect((boxes.toolbar.left + boxes.toolbar.right) / 2).toBeCloseTo((controls.left + controls.right) / 2, 0);
		expect(strip.bottom).toBe(editor.bottom);
		return boxes;
	};
	const surfaces = () => player.evaluate(editor => {
		const background = (element: Element | null) => {
			while (element) {
				const color = getComputedStyle(element).backgroundColor;
				if (color !== 'rgba(0, 0, 0, 0)') return color;
				element = element.parentElement;
			}
			throw new Error('Missing background');
		};
		return {
			header: background(document.querySelector('.ash-artifact-editor-header')),
			stage: background(editor.querySelector('.ash-motion-stage')),
			controls: background(editor.querySelector('.ash-motion-transport')),
			strip: background(editor.querySelector('.ash-motion-strip')),
		};
	});
	const light = await surfaces();
	const landscape = await checkFit(16 / 9);
	await page.screenshot({ path: testInfo.outputPath('motion-landscape.png') });
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	const withPanel = await checkFit(16 / 9);
	expect(withPanel.stage.right).toBe(withPanel.panel.left);
	expect(withPanel.frame.width).toBeLessThan(landscape.frame.width);
	await page.screenshot({ path: testInfo.outputPath('motion-panel.png') });
	const panel = player.locator('.ash-motion-inspector');
	await panel.getByText('Style', { exact: true }).click();
	await panel.getByText('9:16', { exact: true }).click();
	const portrait = await checkFit(9 / 16);
	await page.screenshot({ path: testInfo.outputPath('motion-portrait.png') });
	await panel.getByRole('button', { name: 'Close settings' }).click();
	await page.setViewportSize({ width: 1130, height: 630 });
	await expect.poll(() => player.evaluate(element => element.getBoundingClientRect().height)).toBeLessThan(portrait.editor.height);
	const compact = await checkFit(9 / 16);
	expect(compact.frame.height).toBeLessThan(portrait.frame.height);
	await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
	const dark = await surfaces();
	await page.screenshot({ path: testInfo.outputPath('motion-dark.png') });
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	const stacked = await checkFit(9 / 16, true);
	expect(stacked.controls.top).toBe(compact.controls.top);
	await page.screenshot({ path: testInfo.outputPath('motion-stacked.png') });
	await writeFile(testInfo.outputPath('motion-layout.json'), JSON.stringify({ light, dark, landscape, withPanel, portrait, compact, stacked }, null, 2));

	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
	await page.locator('.ash-artifacts-card.slides').first().click();
	const slides = page.locator('.ash-artifacts-workspace[data-artifact-mode="slides"]:visible');
	await expect(slides).toBeVisible();
	for (const [theme, colors] of [['ash-dark', dark], ['ash-light', light]] as const) {
		await page.evaluate(id => window.ashSessionsIntegration.setTheme(id), theme);
		const background = await slides.evaluate(element => getComputedStyle(element).backgroundColor);
		expect(colors.stage).toBe(background);
		expect(colors.controls).toBe(background);
		expect(colors.strip).toBe(background);
	}
});

test('Motion scene chat follows the selected film without mixing drafts across workspaces', async ({ page }) => {
	const player = await openCityFilm(page);
	const draft = page.locator('.ash-motion-draft-card:visible');
	const input = page.locator('.ash-chat-input-editor:visible');
	const library = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true });
	await library.click();
	await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
	const start = page.locator('.ash-motion-starter:visible');
	await start.getByRole('button', { name: 'Preview Launch video', exact: true }).click();
	await start.getByRole('button', { name: 'Launch video', exact: true }).click();
	await page.keyboard.insertText('City Lab');
	await start.getByRole('button', { name: 'Use template' }).click();
	await expect(draft).toContainText('3 scenes');
	await expect(input).toContainText('City Lab');
	const tabs = page.locator('[data-part="titlebar"] .ash-editor-tab-strip-hosted').getByRole('tab');
	await expect(tabs.filter({ hasText: 'The city rides' })).toHaveCount(0);
	const films = page.locator('.ash-artifacts-card.motion');
	await library.click();
	await films.filter({ hasText: 'The city rides' }).click();
	await expect(player.locator('.ash-motion-shot')).toHaveCount(5);
	await player.locator('.ash-motion-shot').nth(1).click();
	await player.getByRole('button', { name: 'Chat', exact: true }).click();
	await expect(draft).toContainText('The city rides');
	await expect(input).toContainText('Scene 2 “Q3 share”');
	await expect(input).not.toContainText('City Lab');
	await expect(tabs.filter({ hasText: /Untitled motion/i })).toHaveCount(0);
	await library.click();
	await films.filter({ hasText: /Untitled motion/i }).click();
	await expect(player.locator('.ash-motion-shot')).toHaveCount(3);
	await player.getByRole('button', { name: 'Chat', exact: true }).click();
	await expect(draft).toContainText('3 scenes');
	await expect(input).toContainText('City Lab');
	await expect(input).toContainText('Scene 1');
	await expect(input).not.toContainText('Q3 share');
});

test('Motion edits and presents the five-scene city explainer', async ({ page }, testInfo) => {
	const player = await openCityFilm(page);
	const draft = page.locator('.ash-motion-draft-card:visible');
	await expect(draft).toContainText('The city rides');
	await expect(draft).toContainText('5 scenes · 15s · 16:9');
	await expect(page.locator('.ash-chat-input-editor:visible')).not.toContainText('An explainer about');
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'New Chat', exact: true }).waitFor();
	await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
	for (const [index, name] of ['Opening', 'Q3 share', 'Trips', 'Route', 'Close'].entries()) {
		await player.locator('.ash-motion-shot').nth(index).click();
		await page.mouse.move(50, 50);
		await expect(player.locator('.ash-motion-stage')).toHaveAccessibleName('Preview, ' + name);
		await page.screenshot({ path: testInfo.outputPath('motion-city-' + index + '.png') });
	}
	await player.locator('.ash-motion-shot').first().click();
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	await expect(player.getByRole('textbox', { name: 'Text 1' })).toHaveValue('The city');
	await page.screenshot({ path: testInfo.outputPath('motion-city-tweaks.png') });
	await player.getByText('Style', { exact: true }).click();
	await expect(player.getByText('Scene colors')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('motion-city-style.png') });
	await player.getByRole('button', { name: 'Pacific', exact: true }).click();
	await expectPreviewColor(player, 0x1974ce);
	await player.locator('.ash-motion-stage').press('ControlOrMeta+z');
	await expectPreviewColor(player, 0xf16538);
	await player.getByRole('button', { name: 'Next scene', exact: true }).click();
	await player.locator('.ash-motion-inspector-head').getByText('Tweaks', { exact: true }).click();
	const headline = player.getByRole('textbox', { name: 'Text 1', exact: true });
	await expect(headline).toHaveValue('18%');
	await headline.fill('24%');
	await expect(player.locator('.ash-motion-picture')).toContainText('24%');
	await expectPreviewColor(player, 0xffbe49, true);
	await page.screenshot({ path: testInfo.outputPath('motion-city-chart.png') });
	await player.getByRole('button', { name: 'Next scene', exact: true }).click();
	await expect(headline).toHaveValue('24 in');
	await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
	await page.screenshot({ path: testInfo.outputPath('motion-city-dark.png') });
	await player.getByRole('button', { name: 'Close settings', exact: true }).click();
	await player.getByRole('button', { name: 'Present', exact: true }).click();
	await expect(player.getByRole('button', { name: 'Exit presentation' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(player.getByRole('button', { name: 'Present', exact: true })).toBeVisible();
});

test('Motion stacks the artwork for portrait output and exports a single scene', async ({ page }, testInfo) => {
	const player = await openCityFilm(page);
	await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	const panel = player.locator('.ash-motion-inspector');
	await panel.getByText('Style', { exact: true }).click();
	await panel.getByText('9:16', { exact: true }).click();
	await expect(player.locator('.ash-motion-picture > canvas[width="720"][height="1280"]')).toBeVisible();
	await expect(page.locator('.ash-motion-draft-card')).toContainText('9:16');
	await panel.getByRole('button', { name: 'Close settings' }).click();
	for (const index of [0, 1, 2, 3, 4]) {
		await player.locator('.ash-motion-shot').nth(index).click();
		await page.mouse.move(30, 30);
		await page.screenshot({ path: testInfo.outputPath('motion-portrait-' + index + '.png') });
	}
	await player.locator('.ash-motion-shot').nth(1).click();
	await page.evaluate(() => window.ashSessionsIntegration.chooseExportFile('gif'));
	await player.getByRole('button', { name: 'Scene options for Q3 share' }).click();
	await expect(page.getByRole('menuitem', { name: 'Export scene', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await exportArtifactFormat(page, 'Current scene · Export animated GIF');
	await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	const data = await page.evaluate(async () => {
		const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('inputs');
		const file = await (await dir.getFileHandle('export.gif')).getFile();
		const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type: 'image/gif' });
		try {
			const { image } = await decoder.decode({ frameIndex: 41 });
			const size = [image.displayWidth, image.displayHeight];
			image.close();
			return { size, frames: decoder.tracks.selectedTrack?.frameCount };
		} finally { decoder.close(); }
	});
	expect(data).toEqual({ size: [288, 512], frames: 42 });
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	await panel.getByText('Style', { exact: true }).click();
	await panel.getByText('1:1', { exact: true }).click();
	await expect(player.locator('.ash-motion-picture > canvas[width="1080"][height="1080"]')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('motion-square.png') });
	await panel.getByText('16:9', { exact: true }).click();
	await expect(player.locator('.ash-motion-picture > canvas[width="1280"][height="720"]')).toBeVisible();
	await expect(player.locator('.ash-motion-picture')).toContainText('18%');
});

test('Motion navigates and reveals scenes in the horizontal storyboard', async ({ page }) => {
	const player = await openCityFilm(page);
	const rail = player.getByRole('navigation', { name: 'Storyboard' });
	const shots = rail.locator('.ash-motion-shot');
	await page.setViewportSize({ width: 1050, height: 680 });
	await expect.poll(() => rail.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
	await shots.first().press('End');
	await expect(shots.last()).toBeFocused();
	await expect(shots.last()).toHaveAttribute('aria-current', 'true');
	await expect(shots.last()).toBeInViewport({ ratio: 1 });
	await shots.last().press('Home');
	await shots.first().press('ArrowRight');
	await expect(shots.nth(1)).toBeFocused();
	await expect(shots.nth(1)).toHaveAttribute('aria-current', 'true');
	await expect(rail.locator('.ash-motion-shot[tabindex="0"]')).toHaveCount(1);
	await shots.nth(1).press('ArrowLeft');
	await expect(shots.first()).toBeFocused();
	await expect(player.locator('.ash-motion-time')).toHaveText('0:00 / 0:15');
});

test('Motion scrubs, retimes and moves scenes with the pointer and returns from keyframes', async ({ page }) => {
	const player = await openCityFilm(page);
	await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
	const scenes = player.locator('.ash-motion-scene');
	const opening = scenes.first();
	const original = await opening.evaluateHandle(element => element);
	await scenes.nth(1).hover();
	await expect(player.locator('.ash-motion-hover-time')).toBeVisible();
	await expect(player.locator('.ash-motion-picture')).toContainText('18%');
	await expect(opening.locator('.ash-motion-shot')).toHaveAttribute('aria-current', 'true');
	await opening.locator('.ash-motion-shot').click();
	await expect(player.locator('.ash-motion-time')).toHaveText('0:01 / 0:15');
	const handle = (await opening.locator('.ash-motion-resize').boundingBox())!;
	const bounds = (await opening.boundingBox())!;
	await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
	await page.mouse.down();
	await page.mouse.move(handle.x + handle.width / 2 + bounds.width * 2 / 7, handle.y + handle.height / 2, { steps: 4 });
	await page.mouse.up();
	await expect(opening).toContainText('4.5s');
	await expect(player.locator('.ash-motion-time')).toHaveText('0:02 / 0:16');
	const start = (await opening.boundingBox())!, target = (await scenes.nth(2).boundingBox())!;
	await page.keyboard.down('Shift');
	await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
	await page.mouse.down();
	await page.mouse.move(target.x + target.width * 0.8, target.y + target.height / 2, { steps: 7 });
	await page.mouse.up();
	await page.keyboard.up('Shift');
	await expect(scenes.nth(2)).toContainText('Opening');
	await expect(scenes.nth(2).locator('.ash-motion-shot')).toHaveAttribute('aria-current', 'true');
	expect(await scenes.nth(2).evaluate((element, before) => element === before, original)).toBe(true);
	await original.dispose();
	await scenes.nth(2).getByRole('button', { name: 'Scene options for Opening' }).click();
	await page.getByRole('menuitem', { name: 'Duplicate scene', exact: true }).click();
	await expect(scenes).toHaveCount(6);
	await scenes.nth(3).getByRole('button', { name: 'Scene options for Opening' }).click();
	await page.getByRole('menuitem', { name: 'Delete scene', exact: true }).click();
	await expect(scenes).toHaveCount(5);
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Edit keyframes', exact: true }).click();
	await expect(player).toBeHidden();
	await page.getByRole('button', { name: 'Back to film', exact: true }).click();
	await expect(scenes).toHaveCount(5);
	await expect(scenes.nth(2)).toContainText('4.5s');
});

test('Motion adds a scene to a chat draft, accepts a comment and cancels an export without a partial file', async ({ page }, testInfo) => {
	await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', 'Casey'));
	const player = await openCityFilm(page);
	await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
	await player.locator('.ash-motion-shot').nth(1).click();
	await player.getByRole('button', { name: 'Chat', exact: true }).click();
	await expect(page.locator('.ash-chat-input-editor:visible')).toContainText('Scene 2 “Q3 share”');
	await player.getByRole('button', { name: 'Comment on scene', exact: true }).click();
	const comment = page.getByRole('textbox', { name: 'Comment text' });
	await comment.fill('Check the Q3 number');
	await page.getByRole('button', { name: 'Post comment' }).click();
	await expect(page.locator('.ash-motion-comment-pin:visible')).toHaveAttribute('aria-description', 'Casey');
	await page.getByRole('button', { name: 'Comment options', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Show all comments', exact: true }).click();
	await expect(page.getByText('Check the Q3 number', { exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('motion-comment.png') });
	await page.keyboard.press('Escape');
	await player.locator('.ash-motion-stage').click();
	await expect(page.getByRole('dialog', { name: 'Comments' })).toContainText('Check the Q3 number');
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Comment', exact: true }).click();
	await page.evaluate(() => window.ashSessionsIntegration.chooseExportFile('gif'));
	await expect(player.getByRole('button', { name: 'Export motion' })).toHaveCount(0);
	await exportArtifactFormat(page, 'Export animated GIF');
	const progress = player.locator('.ash-editor-footer-control').getByRole('progressbar', { name: 'Export motion' });
	await expect(progress).toBeInViewport({ ratio: 1 });
	await expect(progress).toHaveClass(/\bash-progress-bar\b/u);
	await expect(progress).toHaveAttribute('value', /\d/);
	await player.getByRole('button', { name: 'Cancel export' }).click();
	await expect(progress).toBeHidden();
	await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	expect(await page.evaluate(async () => {
		const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('inputs');
		return dir.getFileHandle('export.gif').then(() => 'exported', error => error.name);
	})).toBe('NotFoundError');
	await expectMediaStorageReleased(page);
});

test.describe('Chinese Motion', () => {
	test.use({ locale: 'zh-CN' });
	test('The starter, inspector and controls fit narrow and high-contrast layouts', async ({ page }, testInfo) => {
		await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
		await page.getByRole('button', { name: '隐藏侧边栏', exact: true }).click();
		const start = page.locator('.ash-motion-starter:visible');
		await start.getByRole('button', { name: '预览讲解视频', exact: true }).click();
		await start.getByRole('button', { name: '讲解视频', exact: true }).click();
		await start.getByRole('button', { name: '视频设置' }).click();
		await page.getByRole('menuitem', { name: '时长', exact: true }).press('ArrowRight');
		await page.getByText('15 秒', { exact: true }).click();
		await page.screenshot({ path: testInfo.outputPath('motion-zh-new.png') });
		await start.getByRole('button', { name: '使用模板' }).click();
		const player = page.locator('.ash-motion-editor:visible');
		await expect(player.locator('.ash-motion-stage')).toHaveAccessibleName('预览，片头');
		await expect(page.locator('.ash-motion-draft-card:visible')).toContainText('城市骑行');
		await page.mouse.move(42, 42);
		await page.screenshot({ path: testInfo.outputPath('motion-zh-editor.png') });
		await player.getByRole('button', { name: '微调', exact: true }).click();
		await expect(player.getByRole('textbox', { name: '文字 1' })).toHaveValue('城市');
		await page.screenshot({ path: testInfo.outputPath('motion-zh-tweaks.png') });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.setViewportSize({ width: 1050, height: 670 });
		const panel = player.locator('.ash-motion-inspector');
		await expect(panel).toBeVisible();
		await page.screenshot({ path: testInfo.outputPath('motion-zh-contrast.png') });
		await panel.getByRole('button', { name: '关闭设置' }).click();
		for (const width of [1200, 1050, 960, 880, 780, 700]) {
			await page.setViewportSize({ width, height: 710 });
			await expect(player).toBeVisible();
			const tools = player.locator('.ash-motion-transport .ash-floating-toolbar');
			await expect.poll(() => tools.evaluate(element => {
				const bounds = element.getBoundingClientRect();
				const host = element.closest('.ash-motion-transport')!.getBoundingClientRect();
				return bounds.left >= host.left + 8 && bounds.right <= host.right - 8
					&& element.scrollWidth <= element.clientWidth + 1
					&& [...element.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= bounds.right);
			}), { message: 'Transport fits at ' + width }).toBe(true);
		}
	});
});

async function supportsMotionMp4(page: Page) {
	return page.evaluate(async () => typeof VideoEncoder !== 'undefined' && (await VideoEncoder.isConfigSupported({
		codec: 'avc1.42001f', width: 1280, height: 720, framerate: 30, bitrate: 4000000, avc: { format: 'avc' },
	})).supported);
}

test('Motion preserves video audio through a split, a speed change and a silent lead-in', async ({ page }, testInfo) => {
	test.setTimeout(90000);
	test.skip(!await supportsMotionMp4(page), 'H.264 is unavailable');
	test.skip(!await page.evaluate(async () => typeof AudioEncoder !== 'undefined'
		&& (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 })).supported
		&& MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')), 'AAC encoding or WebM recording is unavailable');
	await page.locator('.ash-artifacts-card.motion').click();
	const player = page.locator('.ash-motion-editor:visible');
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Add scene', exact: true }).click();
	await player.getByRole('button', { name: 'Close settings' }).click();
	const marker = await page.evaluate(async () => {
		const context = new AudioContext({ sampleRate: 48000 });
		const mix = context.createMediaStreamDestination();
		const canvas = document.createElement('canvas');
		canvas.width = 160;
		canvas.height = 90;
		const stream = canvas.captureStream(15);
		stream.addTrack(mix.stream.getAudioTracks()[0]);
		const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' });
		const parts: Blob[] = [];
		const done = new Promise<void>((resolve, reject) => {
			recorder.ondataavailable = event => parts.push(event.data);
			recorder.onerror = () => reject(new Error('Recording failed'));
			recorder.onstop = () => resolve();
		});
		const picture = canvas.getContext('2d')!;
		const draw = () => {
			picture.fillStyle = context.currentTime < 0.6 ? '#155463' : '#ef9241';
			picture.fillRect(0, 0, 160, 90);
		};
		const timer = setInterval(draw, 50);
		try {
			await context.resume();
			const marker = context.createBufferSource();
			marker.buffer = context.createBuffer(1, 48000, 48000);
			// A short, non-musical test signal late in the clip exposes any restart at the cut.
			const data = marker.buffer.getChannelData(0);
			for (let i = 36000; i < 40800; i += 40) data[i] = 0.6;
			marker.connect(mix);
			recorder.start();
			draw();
			marker.start();
			await new Promise<void>(resolve => { marker.onended = () => resolve(); });
			recorder.stop();
			await done;
			const bytes = await new Blob(parts).arrayBuffer();
			const src = await context.decodeAudioData(bytes.slice(0));
			const first = src.getChannelData(0).findIndex(sample => Math.abs(sample) > 0.08) / src.sampleRate;
			await window.ashSessionsIntegration.chooseMotionVideo(Array.from(new Uint8Array(bytes)));
			return first;
		} finally {
			clearInterval(timer);
			stream.getTracks().forEach(track => track.stop());
			await context.close();
		}
	});
	expect(marker).toBeGreaterThan(0.6);
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Insert video', exact: true }).click();
	// Motion displays the poster until the first seek or playback.
	await expect(player.getByRole('button', { name: 'Unmute video' })).toBeEnabled();
	await player.locator('.ash-motion-stage').press('ArrowRight');
	const video = player.locator('.ash-motion-picture video');
	await expect(video).toBeAttached();
	await expect(player.locator('.ash-motion-picture > canvas')).toBeVisible();
	await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).duration)).toBeGreaterThan(0.7);
	const duration = await video.evaluate(node => (node as HTMLVideoElement).duration);
	await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
	await player.getByRole('button', { name: '0.5×' }).click();
	await player.getByRole('button', { name: 'Close settings' }).click();
	const second = player.locator('.ash-motion-scene').nth(1);
	await second.locator('.ash-motion-shot').click();
	await second.getByRole('button', { name: /Scene options/ }).click();
	await page.getByRole('menuitem', { name: 'Split at playhead' }).click();
	await expect(player.locator('.ash-motion-shot')).toHaveCount(3);
	await page.evaluate(() => window.ashSessionsIntegration.chooseExportFile('mp4'));
	const section = await openArtifactExport(page);
	await expect(section.locator('option')).toContainText(['Export MP4 without audio']);
	const sceneAudio = section.locator('option').filter({ hasText: 'Current scene · Export MP4 with original audio' });
	await player.locator('.ash-motion-shot').first().click();
	await expect(sceneAudio).toBeDisabled();
	await second.locator('.ash-motion-shot').click();
	await expect(sceneAudio).toBeEnabled();
	await exportArtifactFormat(page, 'Export MP4 with original audio');
	await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled({ timeout: 30000 });
	const result = await page.evaluate(async () => {
		const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('inputs');
		const file = await (await dir.getFileHandle('export.mp4')).getFile();
		const audio = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer());
		const track = audio.getChannelData(0);
		const first = track.findIndex(sample => Math.abs(sample) > 0.06);
		const data = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve((reader.result as string).split(',')[1]);
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(file);
		});
		return { data, first: first / audio.sampleRate, duration: audio.duration, channels: audio.numberOfChannels };
	});
	await writeFile(testInfo.outputPath('motion-original-audio.mp4'), Buffer.from(result.data, 'base64'));
	expect(result.channels).toBe(2);
	expect(Math.abs(result.duration - (2.4 + duration * 2))).toBeLessThan(0.1);
	expect(Math.abs(result.first - (2.4 + marker * 2))).toBeLessThan(0.01);
});

test('Motion exports a decodable frame and finite animated files from the working copy', async ({ page }, testInfo) => {
	test.setTimeout(120000);
	const player = await openCityFilm(page);
	const formats = [
		['png', 'Export current frame as PNG', 1280, 720],
		['gif', 'Export animated GIF', 512, 288],
		['mp4', 'Export MP4', 1280, 720],
	] as const;
	for (const [extension, name, width, height] of formats) {
		if (extension === 'mp4' && !await supportsMotionMp4(page)) return;
		await page.evaluate(ext => window.ashSessionsIntegration.chooseExportFile(ext), extension);
		await exportArtifactFormat(page, name);
		await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled({ timeout: 45000 });
		const result = await page.evaluate(async ext => {
			const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('inputs');
			const file = await (await dir.getFileHandle('export.' + ext)).getFile();
			const url = URL.createObjectURL(file);
			const media = ext === 'mp4' ? document.createElement('video') : document.createElement('img');
			try {
				if (media instanceof HTMLVideoElement) {
					media.muted = true;
					await new Promise<void>((resolve, reject) => {
						media.onloadedmetadata = () => { media.currentTime = 0.5; };
						media.onseeked = () => resolve();
						media.onerror = () => reject(new Error(media.error?.message));
						media.src = url;
					});
				} else {
					media.src = url;
					await media.decode();
				}
				const canvas = document.createElement('canvas');
				canvas.width = 32;
				canvas.height = 18;
				const context = canvas.getContext('2d')!;
				context.drawImage(media, 0, 0, 32, 18);
				const colors = new Set(new Uint32Array(context.getImageData(0, 0, 32, 18).data.buffer)).size;
				const data = await new Promise<string>((resolve, reject) => {
					const reader = new FileReader();
					reader.onload = () => resolve((reader.result as string).split(',')[1]);
					reader.onerror = () => reject(reader.error);
					reader.readAsDataURL(file);
				});
				const size = media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight] : [media.naturalWidth, media.naturalHeight];
				return { data, size, colors, duration: media instanceof HTMLVideoElement ? media.duration : undefined };
			} finally {
				media.removeAttribute('src');
				if (media instanceof HTMLVideoElement) media.load();
				URL.revokeObjectURL(url);
			}
		}, extension);
		await writeFile(testInfo.outputPath('motion.' + extension), Buffer.from(result.data, 'base64'));
		if (extension === 'png') await expectMotionFrame(page, result.data);
		expect(result.size).toEqual([width, height]);
		expect(result.colors, extension).toBeGreaterThan(5);
		if (extension === 'mp4') expect(result.duration).toBeCloseTo(15, 2);
		await expectMediaStorageReleased(page);
	}
	await page.getByRole('button', { name: 'Hide Canvas Properties' }).click();
	await player.locator('.ash-motion-stage').press('End');
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Add scene', exact: true }).click();
	await expect(player.locator('.ash-motion-shot')).toHaveCount(6);
	await player.getByRole('button', { name: 'Close settings' }).click();
	await page.evaluate(() => window.ashSessionsIntegration.chooseExportedVideo());
	await player.getByRole('button', { name: 'Add to film' }).click();
	await page.getByRole('menuitem', { name: 'Insert video', exact: true }).click();
	await expect(player.getByRole('button', { name: 'Unmute video' })).toBeEnabled();
	await player.locator('.ash-motion-stage').press('ArrowRight');
	const video = player.locator('.ash-motion-picture video');
	await expect(video).toBeAttached();
	await expect(player.locator('.ash-motion-picture > canvas')).toBeVisible();
	await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).duration)).toBeCloseTo(15, 2);
	await player.getByRole('button', { name: 'Unmute video' }).click();
	await expect(video).toHaveJSProperty('muted', false);
	const volume = player.getByRole('slider', { name: 'Video volume' });
	await volume.press('ArrowLeft');
	const level = await volume.inputValue();
	await expect(video).toHaveJSProperty('volume', Number(level));
	const originalVideo = await video.evaluateHandle(node => node);
	await player.getByRole('button', { name: 'Present', exact: true }).click();
	await expect(video).toHaveJSProperty('paused', false);
	await expect(video).toHaveJSProperty('volume', Number(level));
	await player.getByRole('button', { name: 'Exit presentation' }).click();
	await expect(video).toHaveJSProperty('paused', true);
	expect(await video.evaluate((node, original) => node === original, originalVideo)).toBe(true);
	await originalVideo.dispose();
	await expect(volume).toHaveValue(level);
	await expect(video).toHaveJSProperty('volume', Number(level));
	await player.locator('.ash-motion-stage').press('End');
	await expect(player.locator('.ash-motion-time')).toHaveText('0:30 / 0:30');
	await expect.poll(() => video.evaluate(node => (node as HTMLVideoElement).currentTime)).toBeCloseTo(15 - 1 / 30, 2);
	await expect(video).toHaveJSProperty('seeking', false);
	// The decoded closing shot has a green background. The saved poster is cream.
	await expect.poll(() => player.locator('.ash-motion-picture > canvas').evaluate(node => {
		const pixel = (node as HTMLCanvasElement).getContext('2d')!.getImageData(8, 8, 1, 1).data;
		return Math.max(...[0x11, 0x39, 0x2f, 255].map((value, i) => Math.abs(pixel[i] - value)));
	})).toBeLessThan(10);
	await page.screenshot({ path: testInfo.outputPath('motion-video.png') });
	await player.locator('.ash-motion-stage').press('ControlOrMeta+z');
	await expect(video).toHaveCount(0);
	await expect(player.locator('.ash-motion-time')).toHaveText('0:18 / 0:18');
});
