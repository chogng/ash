import type { IChatListItem } from '../../common/model/chatViewModel.js';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('Chat image generation', () => {
	const browserTests = useBrowserTests();
	async function pauseAnimationTimers(): Promise<void> {
		await browserTests.page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
		await browserTests.page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
	}

	test('parallel results share one gallery and late siblings retain focused previews and original coordinates', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const items = await page.evaluateHandle(() => {
			const image = {
				type: 'imageAttachment' as const, detail: 'auto' as const,
				attachment: { contentDigest: 'sha256:image', mediaType: 'png' as const, encodedBytes: 74, width: 2, height: 1 },
			};
			const items: IChatListItem[] = ['first', 'second'].map(id => ({
				id, type: 'toolCall', text: '', transient: true,
				attachmentSource: { sessionId: 'session', threadId: 'thread', itemId: `${id}-result`, kind: 'toolResult' },
				toolInvocation: {
					call: { type: 'toolCall', itemId: id, turnId: 'batch-turn', toolCallId: id, name: 'imagegen', argumentsJson: '{}' },
					result: id === 'second' ? { type: 'toolResult', itemId: `${id}-result`, turnId: 'batch-turn', toolCallId: id, text: '', isError: false, content: [{ type: 'text', text: 'Before image' }, image] } : undefined,
					output: [], stopped: false,
				},
			}));
			window.ashChatTranscriptIntegration.renderItems(items);
			return items;
		});
		try {
			const gallery = page.locator('.ash-chat-generated-image-result');
			await expect(gallery).toHaveCount(1);
			await expect(gallery).toHaveAttribute('aria-label', 'Generated images (1)');
			await expect(gallery.locator('img')).toBeVisible();
			await expect(page.locator('.ash-chat-image-generation-placeholder')).toHaveCount(0);
			const open = gallery.getByRole('button', { name: 'Open image', exact: true });
			await open.focus();
			const retained = await gallery.locator('img').elementHandle();
			await page.evaluate(items => {
				const invocation = items[0].toolInvocation!;
				items[0] = { ...items[0], toolInvocation: { ...invocation, result: { ...items[1].toolInvocation!.result!, itemId: 'first-result', toolCallId: 'first' } } };
				window.ashChatTranscriptIntegration.renderItems(items);
			}, items);
			await expect(gallery).toHaveAttribute('aria-label', 'Generated images (2)');
			await expect(gallery.locator('img')).toHaveCount(2);
			await expect(open.nth(1)).toBeFocused();
			expect(await gallery.locator('img').nth(1).evaluate((image, original) => image === original, retained)).toBe(true);
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().requests)).toEqual([
				{ sessionId: 'session', threadId: 'thread', itemId: 'second-result', contentIndex: 1 },
				{ sessionId: 'session', threadId: 'thread', itemId: 'first-result', contentIndex: 1 },
			]);
			await retained?.dispose();
			await page.evaluate(items => {
				items[0] = { ...items[0], toolInvocation: { ...items[0].toolInvocation!, result: { ...items[0].toolInvocation!.result!, isError: true } } };
				window.ashChatTranscriptIntegration.renderItems(items);
			}, items);
			await expect(gallery).toHaveAttribute('aria-label', 'Generated images (1)');
			await expect(gallery.locator('img')).toHaveCount(1);
			await expect(open).toBeFocused();
		} finally {
			await items.dispose();
		}
	});

	test('appending image calls and removing the original owner retain the gallery and keyboard focus', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const items = await page.evaluateHandle(() => {
			const image = { type: 'imageAttachment' as const, detail: 'auto' as const, attachment: { contentDigest: 'sha256:image', mediaType: 'png' as const, encodedBytes: 74, width: 2, height: 1 } };
			const items: IChatListItem[] = [{
				id: 'first', type: 'toolCall', text: '', transient: false,
				attachmentSource: { sessionId: 'session', threadId: 'thread', itemId: 'first-result', kind: 'toolResult' },
				toolInvocation: {
					call: { type: 'toolCall', itemId: 'first', turnId: 'turn', toolCallId: 'first', name: 'imagegen', argumentsJson: '{}' },
					result: { type: 'toolResult', itemId: 'first-result', turnId: 'turn', toolCallId: 'first', text: '', isError: false, content: [image] },
					output: [], stopped: false,
				},
			}];
			window.ashChatTranscriptIntegration.renderItems(items);
			return items;
		});
		try {
			const gallery = page.locator('.ash-chat-generated-image-result');
			await expect(gallery.locator('img')).toBeVisible();
			const original = await gallery.elementHandle();
			const image = await gallery.locator('img').elementHandle();
			const open = gallery.getByRole('button', { name: 'Open image', exact: true });
			await open.focus();
			await page.evaluate(items => {
				const first = items[0].toolInvocation!;
				items.push({ id: 'second', type: 'toolCall', text: '', transient: true, toolInvocation: { ...first, call: { ...first.call, itemId: 'second', toolCallId: 'second' }, result: undefined } });
				window.ashChatTranscriptIntegration.renderItems(items);
			}, items);
			await expect(open).toBeFocused();
			expect(await gallery.evaluate((node, original) => node === original, original)).toBe(true);
			expect(await gallery.locator('img').evaluate((node, original) => node === original, image)).toBe(true);
			await expect(page.locator('[data-tool-call-id="second"] .ash-chat-generated-image-result')).toHaveCount(1);
			await page.evaluate(items => {
				const first = items[0];
				items[1] = { ...items[1], transient: false, attachmentSource: { ...first.attachmentSource!, itemId: 'second-result' }, toolInvocation: { ...items[1].toolInvocation!, result: { ...first.toolInvocation!.result!, itemId: 'second-result', toolCallId: 'second' } } };
				window.ashChatTranscriptIntegration.renderItems(items);
			}, items);
			await expect(gallery.locator('img')).toHaveCount(2);
			await open.nth(1).focus();
			await page.evaluate(items => { items.shift(); window.ashChatTranscriptIntegration.renderItems(items); }, items);
			await expect(open).toBeFocused();
			expect(await gallery.evaluate((node, original) => node === original, original)).toBe(true);
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().requests)).toHaveLength(2);
			await page.evaluate(items => {
				const item = items[0];
				items[0] = { ...item, toolInvocation: { ...item.toolInvocation!, call: { ...item.toolInvocation!.call, turnId: 'next-turn' } } };
				window.ashChatTranscriptIntegration.renderItems(items);
			}, items);
			await expect(gallery.locator('img')).toBeVisible();
			expect(await gallery.evaluate((node, original) => node === original, original)).toBe(false);
			await original?.dispose();
			await image?.dispose();
		} finally {
			await items.dispose();
		}
	});

	for (const boundary of ['message', 'tool', 'turn'] as const) {
		test(`image galleries do not cross a ${boundary} boundary or merge reused call IDs`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html');
			await page.evaluate(boundary => {
				const canvas = document.createElement('canvas');
				canvas.width = 2;
				canvas.height = 1;
				const image = { type: 'imageUrl' as const, detail: 'auto' as const, url: canvas.toDataURL() };
				const items: IChatListItem[] = ['first', 'second'].map(id => ({
					id, type: 'toolCall', text: '', transient: false,
					toolInvocation: {
						call: { type: 'toolCall', itemId: id, turnId: boundary === 'turn' ? id : 'turn', toolCallId: boundary === 'turn' ? 'reused-call' : id, name: 'imagegen', argumentsJson: '{}' },
						result: { type: 'toolResult', itemId: `${id}-result`, turnId: boundary === 'turn' ? id : 'turn', toolCallId: boundary === 'turn' ? 'reused-call' : id, text: '', isError: false, content: [image] },
						output: [], stopped: false,
					},
				}));
				if (boundary === 'message') {
					items.splice(1, 0, { id: 'message', type: 'agentMessage', text: 'Separate request', transient: false });
				} else if (boundary === 'tool') {
					const tool = items[0].toolInvocation!;
					items.splice(1, 0, { id: 'other-tool', type: 'toolCall', text: '', transient: false, toolInvocation: { ...tool, call: { ...tool.call, name: 'other-tool', toolCallId: 'other-tool' }, result: undefined } });
				}
				window.ashChatTranscriptIntegration.renderItems(items);
			}, boundary);
			await expect(page.locator('.ash-chat-generated-image-result')).toHaveCount(2);
			await expect(page.getByRole('region', { name: 'Generated images (1)', exact: true })).toHaveCount(2);
			await expect(page.locator('.ash-chat-generated-image-result img')).toHaveCount(2);
		});
	}

	test('live image generation hands its painted loading surface to a visible result without replacing tool focus', async () => {
		const { page, info } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('pending'));
		const tool = page.locator('.ash-chat-tool-invocation');
		const summary = tool.locator(':scope > summary');
		await expect(summary).toHaveText('Generating image');
		await expect(tool).not.toHaveAttribute('open');
		const loading = page.locator('.ash-chat-image-generation-placeholder');
		await expect(loading).toHaveAttribute('aria-busy', 'true');
		await expect.poll(() => loading.locator('canvas').evaluate(canvas => {
			const element = canvas as HTMLCanvasElement;
			return element.width > 0 && element.getContext('2d')!.getImageData(0, 0, element.width, element.height).data.some((value, index) => index % 4 === 3 && value > 0);
		})).toBe(true);
		const surface = await loading.locator('canvas').elementHandle();
		expect(await loading.evaluate(element => { const bounds = element.getBoundingClientRect(); return { width: bounds.width, height: bounds.height }; })).toEqual({ width: 200, height: 200 });
		await pauseAnimationTimers();
		await summary.focus();
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success'));
		const result = page.getByRole('region', { name: 'Generated images (1)', exact: true });
		await expect(summary).toBeFocused();
		await expect(summary).toHaveText('Generated image');
		await expect(result).toBeVisible();
		await expect(tool).not.toHaveAttribute('open');
		const frame = result.locator('.ash-chat-image-frame');
		await expect(frame).toHaveClass(/revealing/);
		expect(await frame.locator('canvas').evaluate((canvas, previous) => canvas === previous, surface)).toBe(true);
		// The browser's Web Animation timeline is separate from Playwright's timer clock.
		const animation = await frame.locator('canvas').evaluateHandle(canvas => {
			const animation = canvas.getAnimations()[0]!;
			animation.pause();
			return animation;
		});
		try {
			const geometry = [];
			for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
				await animation.evaluate((animation, progress) => { animation.currentTime = Number(animation.effect!.getTiming().duration) * progress; }, progress);
				await page.clock.runFor(32);
				geometry.push(await frame.evaluate(element => { const bounds = element.getBoundingClientRect(); return { width: bounds.width, height: bounds.height }; }));
			}
			expect(geometry[0]).toEqual({ width: 200, height: 200 });
			expect(geometry[2]).toEqual({ width: 280, height: 210 });
			expect(geometry[4]).toEqual({ width: 360, height: 220 });
			expect(geometry.every(({ width, height }) => width >= 200 && width <= 360 && height >= 200 && height <= 220)).toBe(true);
		} finally {
			await animation.dispose();
		}
		await expect(result.getByRole('button', { name: 'Open image', exact: true })).toBeVisible();
		await expect(result.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
		await page.clock.runFor(700);
		await expect(frame.locator('canvas')).toHaveCount(0);
		await expect(result.locator('img')).toHaveCSS('opacity', '1');
		expect(await result.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(360);
		await page.screenshot({ path: info.outputPath('generated-image.png') });
		await surface?.dispose();
	});

	for (const locale of ['en', 'zh-CN']) for (const theme of ['dark', 'light', 'hc', 'hcLight'] as const) {
		test(`restored images expose readonly preview, download and help without replay in ${locale} ${theme}`, async () => {
			const { page, info } = browserTests;
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(theme => { window.ashChatTranscriptIntegration.setTheme(theme); window.ashChatTranscriptIntegration.showImageGeneration('success'); }, theme);
			const result = page.locator('.ash-chat-generated-image-result');
			await expect(result).toHaveAttribute('aria-label', locale === 'en' ? 'Generated images (1)' : '生成的图片（1）');
			await expect(result.locator('img')).toBeVisible();
			await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
			const open = result.getByRole('button', { name: locale === 'en' ? 'Open image' : '打开图片', exact: true });
			await open.focus();
			await open.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().resource)).toMatch(/^chat-response-resource:/);
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.mediaPreviewState())).toMatchObject({ readonly: true });
			await page.evaluate(() => window.ashChatTranscriptIntegration.closeMediaPreview());
			const download = page.waitForEvent('download');
			await result.getByRole('button', { name: locale === 'en' ? 'Download' : '下载', exact: true }).click();
			expect((await download).suggestedFilename()).toMatch(/\.png$/);
			await page.locator('.ash-chat-tool-invocation > summary').focus();
			await page.evaluate(() => window.ashChatTranscriptIntegration.openAccessibleView(true));
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(locale === 'en' ? /Generated images appear outside.*Scroll right/ : /生成的图片会显示在工具详情之外.*向右滚动/);
			await page.keyboard.press('Escape');
			await page.evaluate(() => { document.querySelector<HTMLElement>('main')!.style.width = '180px'; window.ashChatTranscriptIntegration.recreateTranscript(); });
			await expect(result.locator('img')).toBeVisible();
			expect(await result.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			expect(await result.locator('img').evaluate(image => { const bounds = image.getBoundingClientRect(); return bounds.width <= image.parentElement!.clientWidth && Math.abs(bounds.width / bounds.height - 360 / 220) < 0.01; })).toBe(true);
			await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
			await page.screenshot({ path: info.outputPath(`image-${locale}-${theme}.png`) });
		});
	}

	test('a generated gallery pages individual images and keeps the controls with each image', async () => {
		const { page, info } = browserTests;
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success', 3));
		const gallery = page.getByRole('region', { name: 'Generated images (3)' });
		const images = gallery.locator('img');
		const left = gallery.getByRole('button', { name: 'Scroll left' });
		const right = gallery.getByRole('button', { name: 'Scroll right' });
		await expect(images).toHaveCount(3);
		await expect(images.first()).toBeInViewport({ ratio: 1 });
		await expect(left).toBeHidden();
		await expect(right).toBeVisible();
		expect(await images.evaluateAll(nodes => new Set(nodes.map(node => node.getBoundingClientRect().top)).size)).toBe(1);
		await right.click();
		await expect(images.nth(1)).toBeInViewport({ ratio: 1 });
		await expect(left).toBeVisible();
		await expect(right).toBeVisible();
		await gallery.screenshot({ path: info.outputPath('gallery-middle.png') });
		await right.press('Enter');
		await expect(right).toBeHidden();
		await expect(images.last()).toBeInViewport({ ratio: 1 });
		await expect(gallery.getByRole('button', { name: 'Open image' }).last()).toBeFocused();
		await left.click();
		await expect(images.nth(1)).toBeInViewport({ ratio: 1 });
		await left.press('Enter');
		await expect(left).toBeHidden();
		await expect(gallery.getByRole('button', { name: 'Open image' }).first()).toBeFocused();
		await page.locator('main').first().evaluate(node => node.style.width = '320px');
		await expect(images.first()).toBeInViewport({ ratio: 1 });
		await right.click();
		await expect(images.nth(1)).toBeInViewport({ ratio: 1 });
		const image = (await images.nth(1).boundingBox())!;
		const previous = (await left.boundingBox())!;
		const next = (await right.boundingBox())!;
		expect(image.x).toBeGreaterThan(previous.x + previous.width);
		expect(image.x + image.width).toBeLessThan(next.x);
		await expect(right.locator('.ash-icon')).toBeVisible();
		await page.mouse.move(0, 0);
		await gallery.screenshot({ path: info.outputPath('gallery-narrow.png') });
		await page.locator('main').first().evaluate(node => node.style.width = '1200px');
		await expect(left).toBeHidden();
		await expect(right).toBeHidden();
		await expect(images.last()).toBeInViewport({ ratio: 1 });
	});

	test('a Markdown image read cannot open its preview in a different document after the chat moves', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sentImageViewer&workbench');
		await page.evaluate(() => {
			const image = document.createElement('canvas');
			image.width = image.height = 40;
			window.ashChatTranscriptIntegration.showCopiedMessage(`![Design](${image.toDataURL()})`);
		});
		const preview = page.locator('.ash-chat-media-preview-trigger');
		await expect(preview).toBeVisible();
		await preview.evaluate(async element => {
			const frame = document.createElement('iframe');
			document.body.append(frame);
			const fetch = window.fetch;
			let reading: Promise<Response> | undefined;
			window.fetch = (...args) => reading = fetch(...args);
			try {
				(element as HTMLElement).click();
				if (!reading) throw new Error('Expected a local Markdown image read');
				frame.contentDocument!.body.append(element);
				await reading;
				await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
			} finally {
				window.fetch = fetch;
			}
		});
		await expect(page.locator('.ash-image-preview-popup')).toHaveCount(0);
		const destination = page.frameLocator('iframe');
		const popup = destination.locator('.ash-image-preview-popup');
		await expect(popup).toHaveCount(0);
		const moved = destination.locator('.ash-chat-media-preview-trigger');
		await moved.press('Enter');
		await expect(popup.locator('.ash-image-viewer-image')).toBeVisible();
		await expect(page.locator('.ash-image-preview-popup')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(popup).toHaveCount(0);
		await expect(moved).toBeFocused();
	});

	test('generated image comments stay in the image popup and reopen with the same image', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sentImageViewer&workbench');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success', 2));
		const preview = page.locator('.ash-chat-media-preview-trigger').first();
		await preview.press('Enter');
		const popup = page.locator('.ash-image-preview-popup');
		await expect(popup.locator('.ash-image-viewer-image')).toBeVisible();
		await expect(popup.locator('.ash-comments-trigger')).toBeVisible();
		await popup.getByRole('button', { name: 'Show all comments' }).click();
		const dialog = page.getByRole('dialog', { name: 'Comments', exact: true });
		await dialog.getByRole('button', { name: 'Add comment' }).click();
		await popup.locator('.ash-comment-placement').press('Enter');
		const input = dialog.getByRole('textbox', { name: 'Comment text' });
		await input.fill('Adjust the contrast');
		await dialog.getByRole('button', { name: 'Post comment' }).click();
		const marker = popup.getByRole('button', { name: /^Comments at/ });
		await expect(marker).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(popup).toHaveCount(0);
		await preview.press('Enter');
		await expect(marker).toBeVisible();
		await marker.click();
		await expect(dialog).toContainText('Adjust the contrast');
	});

	test('the gallery returns focus to the paged image after closing its popup', async () => {
		const { page, info } = browserTests;
		await page.goto('/chatTranscript.html?sentImageViewer&workbench&locale=zh-CN');
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.setTheme('light');
			window.ashChatTranscriptIntegration.showImageGeneration('success', 2);
		});
		const gallery = page.getByRole('region', { name: '生成的图片（2）' });
		const preview = gallery.locator('.ash-chat-media-preview-trigger').last();
		await gallery.getByRole('button', { name: '向右滚动' }).press('Enter');
		await expect(preview).toBeFocused();
		await expect(preview).toBeInViewport({ ratio: 1 });
		const image = (await preview.boundingBox())!;
		const download = (await gallery.getByRole('button', { name: '下载', exact: true }).last().boundingBox())!;
		expect(download.y).toBeGreaterThan(image.y + image.height);
		expect(download.x).toBeCloseTo(image.x, 0);
		await gallery.screenshot({ path: info.outputPath('gallery-preview.png') });
		await preview.press('Enter');
		const dialog = page.getByRole('dialog').filter({ has: page.locator('.ash-image-preview-popup-viewport') });
		await expect(dialog.locator('.ash-image-viewer-image')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await expect(preview).toBeFocused();
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTheme('hc'));
		await expect(gallery.getByRole('button', { name: '向左滚动' })).toBeVisible();
		await expect(gallery.locator('.ash-scrollbar-viewport')).toHaveCSS('mask-image', 'none');
	});

	test('multiple stored images read canonical coordinates from a Thread source and release pending reads on removal', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => { window.ashChatTranscriptIntegration.delayAttachments(true); window.ashChatTranscriptIntegration.showImageGeneration('pending'); });
		await expect(page.locator('.ash-chat-image-glyphs')).toBeVisible();
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success', 2, true));
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().requests)).toEqual([
			{ sessionId: 'session', threadId: 'thread', itemId: 'image-result', contentIndex: 1 },
			{ sessionId: 'session', threadId: 'thread', itemId: 'image-result', contentIndex: 2 },
		]);
		await expect(page.locator('.ash-chat-image-generation-placeholder')).toBeVisible();
		await page.evaluate(() => window.ashChatTranscriptIntegration.finishMedia());
		await expect.poll(() => page.locator('.ash-chat-generated-image-result img').evaluateAll(images => images.map(image => (image as HTMLImageElement).naturalWidth))).toEqual([360, 360]);
		await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
		await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
		await expect(page.locator('.ash-chat-generated-image-result')).toHaveCount(0);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().aborted)).toBe(true);
	});

	for (const state of ['failure', 'stopped'] as const) {
		test(`${state} ends progress without presenting an image or inferring success`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html');
			await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('pending'));
			await expect(page.locator('.ash-chat-image-glyphs')).toBeVisible();
			await page.evaluate(state => window.ashChatTranscriptIntegration.showImageGeneration(state), state);
			await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
			await expect(page.locator('.ash-chat-generated-image-result')).toHaveCount(0);
			await expect(page.locator('.ash-chat-tool-invocation > summary')).toHaveText(state === 'failure' ? 'Image generation failed' : 'Image generation stopped');
		});
	}

	for (const reduced of [false, true]) {
		test(`hidden completions and reduced motion (${reduced}) leave final images without retained effects`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html');
			await page.evaluate(async reduced => { await window.ashChatTranscriptIntegration.setReducedMotion(reduced); window.ashChatTranscriptIntegration.showImageGeneration('pending'); }, reduced);
			await expect(page.locator('.ash-chat-image-generation-placeholder')).toBeVisible();
			await pauseAnimationTimers();
			await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(false));
			await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success'));
			await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
			await expect(page.locator('.ash-chat-generated-image-result img')).toBeVisible();
			await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
			await expect(page.locator('.ash-chat-image-generation-placeholder')).toHaveCount(0);
			await page.evaluate(() => { window.ashChatTranscriptIntegration.remove(); window.ashChatTranscriptIntegration.showImageGeneration('pending'); });
			await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success'));
			await expect(page.locator('.ash-chat-generated-image-result img')).toBeVisible();
			if (reduced) await expect(page.locator('.ash-chat-image-reveal.revealing')).toHaveCount(0);
			else {
				await expect(page.locator('.ash-chat-image-reveal.revealing')).toHaveCount(1);
				await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(false));
				await expect(page.locator('.ash-chat-image-reveal.revealing')).toHaveCount(0);
				await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
			}
			await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
			await expect(page.locator('.ash-chat-generated-image-result img')).toHaveCSS('opacity', '1');
		});
	}

	for (const theme of ['hc', 'hcLight'] as const) {
		test(`live results finish immediately in ${theme}`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html');
			await page.evaluate(theme => { window.ashChatTranscriptIntegration.setTheme(theme); window.ashChatTranscriptIntegration.showImageGeneration('pending'); }, theme);
			await expect(page.locator('.ash-chat-image-generation-placeholder')).toBeVisible();
			await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success'));
			await expect(page.locator('.ash-chat-generated-image-result img')).toBeVisible();
			await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
			await expect(page.locator('.ash-chat-image-reveal.revealing')).toHaveCount(0);
		});
	}

	test('changing reduced motion during a reveal removes its canvas and restores the original image', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('pending'));
		await expect(page.locator('.ash-chat-image-generation-placeholder')).toBeVisible();
		await pauseAnimationTimers();
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success'));
		await expect(page.locator('.ash-chat-image-reveal.revealing')).toHaveCount(1);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setReducedMotion(true));
		await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
		await expect(page.locator('.ash-chat-generated-image-result img')).toHaveCSS('opacity', '1');
	});

	test('late image reads cannot revive a removed generation result', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => { window.ashChatTranscriptIntegration.delayAttachments(true); window.ashChatTranscriptIntegration.showImageGeneration('pending'); });
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('success', 1, true));
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().requests.length)).toBe(1);
		await page.evaluate(() => { window.ashChatTranscriptIntegration.remove(); window.ashChatTranscriptIntegration.finishMedia(); });
		await expect(page.locator('.ash-chat-generated-image-result, .ash-chat-image-glyphs')).toHaveCount(0);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.mediaState().aborted)).toBe(true);
	});

	for (const url of ['data:image/png;base64,AA==', 'file:///tmp/generated.png']) test(`unavailable image (${url}) ends progress and offers no empty preview or download`, async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showImageGeneration('pending'));
		await page.evaluate(url => {
			window.ashChatTranscriptIntegration.renderItems([{
				id: 'image-call', type: 'toolCall', text: '', transient: false, toolInvocation: {
					call: { type: 'toolCall', itemId: 'image-call', turnId: 'image-turn', toolCallId: 'image-tool', name: 'imagegen', argumentsJson: '{}' },
					result: { type: 'toolResult', itemId: 'image-result', turnId: 'image-turn', toolCallId: 'image-tool', text: '', isError: false, content: [{ type: 'imageUrl', detail: 'auto', url }] }, output: [], stopped: false,
				}
			}]);
		}, url);
		await expect(page.locator('.ash-chat-generated-image-result figcaption')).toHaveText('This media could not be loaded.');
		await expect(page.locator('.ash-chat-image-glyphs')).toHaveCount(0);
		await expect(page.locator('.ash-chat-generated-image-result').getByRole('button', { name: 'Open image', exact: true })).toBeHidden();
		await expect(page.locator('.ash-chat-generated-image-result').getByRole('button', { name: 'Download', exact: true })).toBeHidden();
	});
});
