import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { productLanguagePackCatalogs } from '../../../../services/localization/common/localizationCatalogs.js';
import { chatArtifactDotKinds, chatDotFrames, chatDotGrow } from '../../browser/widget/chatWorkingLogoDraw.js';
import { ChatMarkdownRichContentBuilder } from '../../common/model/chatMarkdownRichContent.js';

suite('chatTranscript browser component', () => {
	const browserTests = useBrowserTests();

	test('reply selection keeps the original text when an action moves into overflow', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?selectionTools');
		await page.evaluate(() => window.ashChatTranscriptIntegration.renderItems([
			{ id: 'reply', type: 'agentMessage', text: 'Before **selected words** after.', transient: false, sideChatTurnId: 'turn' },
		]));
		const root = page.locator('main').first();
		const select = () => root.getByText('selected words', { exact: true }).evaluate(node => {
			const selection = node.ownerDocument.getSelection()!;
			selection.selectAllChildren(node);
		});
		await select();
		const toolbar = root.getByRole('toolbar', { name: 'Selected text actions' });
		await expect(toolbar.getByRole('button', { name: 'Add to Chat', exact: true })).toBeVisible();
		await expect(toolbar.getByRole('button', { name: 'Add to Side Chat', exact: true })).toBeVisible();
		await root.evaluate(element => { element.style.width = '100px'; });
		const more = toolbar.getByRole('button', { name: 'More Actions', exact: true });
		await expect(more).toHaveCount(1);
		await more.click();
		const add = page.getByRole('menuitem', { name: 'Add to Chat', exact: true });
		await expect(add).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await more.press('Enter');
		await add.click();
		await expect(root).toHaveAttribute('data-added-selection', 'selected words');
		await expect(toolbar).toBeHidden();
	});
	test('live announcements in a transformed scroll container leave its height unchanged', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.evaluate(() => window.ashChatTranscriptIntegration.prepareRequestEditing(false));
		const region = page.locator('.ash-aria-live').filter({ has: page.locator('.ash-aria-status') }).first();
		expect(await region.evaluate(element => {
			const viewport = document.createElement('div');
			viewport.style.cssText = 'transform: translateY(0); overflow: auto; height: 48px';
			const content = document.createElement('div');
			content.style.height = '100%';
			viewport.append(content, element);
			document.body.append(viewport);
			element.querySelector('.ash-aria-status')!.textContent = 'Message copied.';
			return viewport.scrollHeight - viewport.clientHeight;
		})).toBe(0);
	});

	test('hidden chat labels do not extend the scroll range at the edge of a row', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		const builder = new ChatMarkdownRichContentBuilder('');
		const text = builder.add({ kind: 'icon', icon: { id: 'check' }, label: 'Completed', style: {}, block: false, fallback: { href: '', label: 'Completed' } });
		await page.evaluate(item => {
			const app = window.ashChatTranscriptIntegration;
			app.prepareRequestEditing(false);
			app.appendChatItem(item);
			app.setResponseWorking(true);
		}, { id: 'icon', type: 'agentMessage' as const, transient: false, text, markdown: { supportHtml: true, richContent: builder.content } });
		const icon = page.locator('#app-chat .ash-chat-rich-icon');
		await expect(icon.locator('.ash-icon-label-inline-icon')).toHaveCount(1);
		await expect(icon).toHaveText('Completed');
		const progress = page.locator('#app-chat .ash-chat-progress-row');
		await expect(progress.locator('.ash-chat-working-logo.atlas:not(.still)')).toHaveCount(1);
		for (const row of [icon, progress]) {
			expect(await row.evaluate(element => {
				const host = element as HTMLElement;
				host.style.cssText = 'position: relative; overflow: auto; inline-size: max-content';
				if (host.classList.contains('ash-chat-rich-icon')) host.style.display = 'block';
				return host.scrollWidth - host.clientWidth;
			})).toBe(0);
		}
	});

	test('IDE chat aligns the transcript and input at the configured content width', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showCopiedMessage('A reply'));
		const chat = page.locator('#app-chat');
		await chat.evaluate(node => { node.parentElement!.style.width = '1100px'; });
		const input = chat.locator(':scope > .ash-chat-input-part .ash-chat-input-container');
		const transcript = chat.locator('.ash-chat-transcript-content');
		const setWidth = (width: number | undefined) => page.evaluate(value =>
			window.ashChatTranscriptIntegration.setTypography({ 'chat.maxContentWidth': value }), width);
		for (const [width, expected] of [[undefined, 768], [840, 840], [0, 1076], [undefined, 768]] as const) {
			await setWidth(width);
			await expect(input).toHaveCSS('width', `${expected}px`);
			await expect.poll(() => transcript.evaluate(node => {
				const style = getComputedStyle(node);
				return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
			})).toBe(expected);
			await expect(chat).toHaveCSS('width', '1100px');
		}
	});

	test('chat content width aligns the goal, side chat origin and voice panel with the input', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showChatApp(true));
		const chat = page.locator('#app-chat');
		const input = chat.locator('form.ash-chat-input-container');
		const panels = chat.locator('.ash-chat-goal-banner, .ash-chat-side-chat-origin, .ash-agents-voice');
		await expect(panels).toHaveCount(3);
		// Show all three optional surfaces together without starting a voice session.
		await panels.evaluateAll(nodes => nodes.forEach(node => { (node as HTMLElement).hidden = false; }));
		for (const width of [420, 0, 640]) {
			await page.evaluate(value => window.ashChatTranscriptIntegration.setTypography({ 'chat.maxContentWidth': value }), width);
			const box = (await input.boundingBox())!;
			expect(box.width).toBe(width || 776);
			for (const panel of await panels.all()) {
				await expect(panel).toBeVisible();
				const bounds = (await panel.boundingBox())!;
				expect(bounds.x).toBeCloseTo(box.x);
				expect(bounds.width).toBeCloseTo(box.width);
			}
		}
	});

	test('Quick Chat fits wrapping replies and respects an explicit height until reset', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1200, height: 960 });
		await page.goto('/chatTranscript.html?richInput');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showQuickChatLayout('A short reply'));
		const panel = page.locator('.ash-quick-chat');
		const sash = panel.getByLabel('Resize Quick Chat');
		const height = async () => Number(await sash.getAttribute('aria-valuenow'));
		const width = (value: number) => page.evaluate(value =>
			window.ashChatTranscriptIntegration.setTypography({ 'chat.maxContentWidth': value }), value);
		await expect.poll(height).toBe(280);
		await page.evaluate(() => window.ashChatTranscriptIntegration.updateCopiedMessage('A wrapping answer with several words. '.repeat(24)));
		await expect.poll(height).toBeGreaterThan(280);
		const wide = await height();
		const input = panel.locator('form.ash-chat-input-container');
		const initialWidth = (await input.boundingBox())!.width;
		await width(340);
		await expect.poll(height).toBeGreaterThan(wide);
		const narrow = await height();
		await sash.press('ArrowUp');
		await expect.poll(height).toBeLessThan(narrow);
		const manual = await height();
		await width(0);
		await expect.poll(async () => (await input.boundingBox())!.width).toBe(initialWidth);
		expect(await height()).toBe(manual);
		await sash.dblclick();
		await expect.poll(height).toBe(wide);
		await page.evaluate(() => window.ashChatTranscriptIntegration.updateCopiedMessage('A very long reply. '.repeat(500)));
		await expect.poll(height).toBe(880);
		await page.evaluate(() => window.ashChatTranscriptIntegration.clearCopiedMessage());
		await expect.poll(height).toBe(280);
	});

	test('streaming outside the virtual window preserves reading position and skips the composer', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions');
		await page.evaluate(() => {
			const api = window.ashChatTranscriptIntegration;
			api.showLongCodeHistory(80, true, true, true);
			api.appendChatItem({ id: 'live-reply', type: 'agentMessage', transient: true, text: 'Started' });
		});
		const viewport = page.locator('#app-chat .ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const reply = viewport.locator('[data-item-id="live-reply"]');
		await expect(reply).toBeInViewport();
		const draft = page.locator('#app-chat .ash-chat-input-part .stanza-editor-input');
		await draft.focus();
		await page.keyboard.insertText('Keep this draft');
		const append = (text: string) => page.evaluate(text => {
			const api = window.ashChatTranscriptIntegration;
			const before = api.presentationStats();
			const observer = new MutationObserver(() => { });
			observer.observe(document.querySelector('#app-chat .ash-chat-input-part')!, { attributes: true, childList: true, subtree: true, characterData: true });
			for (let i = 0; i < 16; i++) api.appendResponseText(' ' + text + i);
			const after = api.presentationStats();
			const writes = observer.takeRecords().length;
			observer.disconnect();
			return { inputReads: after.inputReads - before.inputReads, itemReads: after.itemReads - before.itemReads, writes };
		}, text);
		const live = await append('live');
		await expect(reply).toContainText('live15');
		// A remount must also see the latest text when no new delta arrives offscreen.
		await viewport.evaluate(node => { node.scrollTop = node.scrollHeight / 2; });
		await expect(reply).toHaveCount(0);
		await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
		await expect(reply).toContainText('live15');
		await viewport.evaluate(node => { node.scrollTop = node.scrollHeight / 2; });
		await expect(reply).toHaveCount(0);
		const top = await viewport.evaluate(node => node.scrollTop);
		const away = await append('away');
		await expect(reply).toHaveCount(0);
		expect(await viewport.evaluate(node => node.scrollTop)).toBeCloseTo(top, 0);
		await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
		await expect(reply).toContainText('away15');
		await expect(reply).toBeInViewport();
		await expect(draft).toBeFocused();
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.chatDraft())).toBe('Keep this draft');
		await page.evaluate(() => window.ashChatTranscriptIntegration.closeChatApp());
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.presentationStats().listeners)).toBe(0);
		expect(away).toEqual({ inputReads: 0, itemReads: 0, writes: 0 });
		expect(live).toEqual(away);
	});

	test('virtual history renders a native scroll captured before the browser sends its scroll event', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showLongCodeHistory(80, true));
		const viewport = page.locator('#app-chat .ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const latest = viewport.getByText('Final result 79.', { exact: true });
		await expect(latest).toBeInViewport();
		const capture = (end: boolean) => viewport.evaluate((node, end) => {
			node.scrollTop = end ? node.scrollHeight : 0;
			return window.ashChatTranscriptIntegration.appReadingState().shouldFollow;
		}, end);
		expect(await capture(false)).toBe(false);
		await expect(viewport.locator('[data-item-id="code-prompt-0"]')).toBeInViewport();
		await expect(latest).toHaveCount(0);
		expect(await capture(true)).toBe(true);
		await expect(latest).toBeInViewport();
	});

	test('virtual history keeps its reading anchor and bottom when chat content width changes', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showLongCodeHistory(80, true));
		const viewport = page.locator('#app-chat .ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const last = viewport.getByText('Final result 79.', { exact: true });
		await expect(last).toBeInViewport();
		const width = (value: number) => page.evaluate(value =>
			window.ashChatTranscriptIntegration.setTypography({ 'chat.maxContentWidth': value }), value);
		await width(380);
		await expect(viewport.locator('[data-item-id="code-reply-79"]')).toHaveCSS('width', '380px');
		await expect(last).toBeInViewport();
		await viewport.evaluate(node => { node.scrollTop = node.scrollHeight / 2; });
		await expect(last).toHaveCount(0);
		const anchor = await viewport.evaluate(node => {
			const top = node.getBoundingClientRect().top;
			const row = [...node.querySelectorAll<HTMLElement>('article[data-item-id]')].find(row => row.getBoundingClientRect().bottom > top)!;
			return { id: row.dataset.itemId!, offset: row.getBoundingClientRect().top - top };
		});
		const row = viewport.locator(`[data-item-id="${anchor.id}"]`);
		await width(720);
		await expect(page.locator('#app-chat')).toHaveCSS('--ash-chat-content-max-width', '720px');
		await expect.poll(() => row.evaluate(node => node.getBoundingClientRect().top - node.closest('.ash-scrollbar-viewport')!.getBoundingClientRect().top))
			.toBeCloseTo(anchor.offset, 0);
		await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
		await expect(last).toBeInViewport();
	});

	test('message references refresh in place and use the latest host action', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?messageReferences');
		await page.evaluate(() => window.ashChatTranscriptIntegration.renderItems([
			{ id: 'review', type: 'userMessage', text: 'Review the saved comparison', transient: false },
		]));
		const row = page.locator('[data-item-id="review"]');
		const reference = { id: 'comment', label: 'main.ts · Line 7', target: 'first-comparison' };
		const publish = (references: (typeof reference)[]) => page.evaluate(
			items => window.ashChatTranscriptIntegration.setMessageReferences(items), references);
		const button = row.getByRole('button', { name: reference.label, exact: true });
		await expect(button).toHaveCount(0);
		await publish([reference]);
		await expect(button.locator('[data-ash-icon-id="code-review"]')).toHaveCount(0);
		await button.focus();
		await publish([{ ...reference, target: 'updated-comparison' }]);
		await expect(button).toBeFocused();
		await button.press('Enter');
		await expect(page.locator('main')).toHaveAttribute('data-opened-message-reference', 'updated-comparison');
		await publish([]);
		await expect(button).toHaveCount(0);
		await expect(row).toBeFocused();
	});

	for (const native of [false, true]) test(`long ${native ? 'native Chat' : 'Code'} history restores tool disclosures and retains focused code while scrolling`, async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?locale=en');
		const chat = page.locator('#app-chat');
		const viewport = chat.locator('.ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const articles = viewport.locator('article[data-item-id]');
		await page.evaluate(native => window.ashChatTranscriptIntegration.showLongCodeHistory(20, true, false, native), native);
		await expect(viewport.getByText('Final result 19.', { exact: true })).toBeInViewport();
		await expect(viewport.locator('[data-item-id="code-reply-0"]')).toHaveCount(0);
		expect(await articles.count()).toBeLessThan(40);
		await page.evaluate(native => window.ashChatTranscriptIntegration.showLongCodeHistory(120, true, false, native), native);
		const latest = viewport.getByText('Final result 119.', { exact: true });
		const firstTool = viewport.locator('[data-tool-call-id="code-tool-1"] > details');
		await expect(latest).toBeInViewport();
		await expect(firstTool).toHaveCount(0);
		expect(await articles.count()).toBeLessThan(40);

		const jump = (latest: boolean) => viewport.evaluate((element, end) => { element.scrollTop = end ? element.scrollHeight : 0; }, latest);
		await jump(false);
		await expect(firstTool).toHaveAttribute('open', '');
		await firstTool.locator(':scope > summary').press('Enter');
		await expect(firstTool).not.toHaveAttribute('open');
		await viewport.locator('.ash-chat-transcript-content').focus();
		await jump(true);
		await expect(firstTool).toHaveCount(0);
		await jump(false);
		await expect(firstTool).toBeAttached();
		await expect(firstTool).not.toHaveAttribute('open');
		await firstTool.locator(':scope > summary').press('Enter');
		await expect(firstTool).toContainText('Tool evidence 1, line 0');
		const codeInput = viewport.locator('[data-item-id="code-reply-0"] .ash-chat-code-block .stanza-editor-input');
		await codeInput.focus();
		await expect(codeInput).toBeFocused();
		await codeInput.press('ControlOrMeta+A');
		const selection = await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection);
		expect(selection).toMatchObject({ startLineNumber: 1, endLineNumber: 14 });
		await jump(true);
		await expect(latest).toBeInViewport();
		await expect(codeInput).toBeFocused();
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection)).toEqual(selection);
		await expect(firstTool).toHaveAttribute('open', '');
		expect(await articles.count()).toBeLessThan(40);
	});

	test('IDE keeps its working message without the Agents timer', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput');
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.showChatApp();
			window.ashChatTranscriptIntegration.setResponseWorking(true);
		});
		const progress = page.locator('#app-chat .ash-chat-transcript-content .ash-chat-transcript-working');
		await expect(progress).toHaveText('Working on your request…');
		await expect(progress.getByRole('timer')).toHaveCount(0);
	});

	test('progress dot sprites share the exact same center frame at every handoff', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		const mismatches = await page.evaluate(async ({ timing, grow }) => {
			const { dotUrl } = window.ashChatTranscriptIntegration;
			const size = 48;
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = size;
			const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
			const alpha = (strip: HTMLImageElement, frame: number) => {
				ctx.clearRect(0, 0, size, size);
				ctx.drawImage(strip, 0, frame * size, size, size, 0, 0, size, size);
				return ctx.getImageData(0, 0, size, size).data.filter((_, index) => index % 4 === 3);
			};
			const mismatches: { activity: string; frame: number; }[] = [];
			let center: Uint8ClampedArray | undefined;
			for (const activity of Object.keys(timing) as (keyof typeof timing)[]) {
				const strip = new Image();
				strip.src = dotUrl(activity);
				await strip.decode();
				const { enter, loop, exit } = timing[activity];
				const last = enter + loop + exit - 1;
				const rows = last + 1 + (activity === 'blocked' ? grow : 0);
				if (strip.naturalWidth !== size || strip.naturalHeight !== rows * size) {
					throw new Error(`Unexpected strip dimensions for ${activity}: ${strip.naturalWidth}x${strip.naturalHeight}`);
				}
				const expected = center ??= alpha(strip, 0);
				if (!expected[(size + 1) * size / 2]) throw new Error('Missing center dot');
				for (const frame of activity === 'blocked' ? [0, last, last + grow] : [0, last]) {
					if (alpha(strip, frame).some((value, i) => value !== expected[i])) {
						mismatches.push({ activity, frame });
					}
				}
			}
			return mismatches;
		}, { timing: chatDotFrames, grow: chatDotGrow });
		expect(mismatches).toEqual([]);
	});

	test('progress lazily switches to all seven native Artifact dot strips and keeps reads on reading', async () => {
		const { page } = browserTests;
		const requests = new Set<string>();
		page.on('request', request => requests.add(request.url()));
		await page.goto('/chatTranscript.html?richInput&sessions');
		const urls = await page.evaluate(timing => {
			const { dotUrl } = window.ashChatTranscriptIntegration;
			return (Object.keys(timing) as (keyof typeof timing)[]).map(kind => [kind, dotUrl(kind)] as const);
		}, chatDotFrames);
		const requested = () => urls.filter(([, url]) => requests.has(url)).map(([kind]) => kind);
		const iconColors = Object.fromEntries(chatArtifactDotKinds.map((kind, index) => [kind, `rgb(19, 104, ${100 + index})`]));
		await page.evaluate(colors => {
			document.body.classList.add('ash-sessions-window');
			for (const [kind, color] of Object.entries(colors)) {
				document.body.style.setProperty(`--ash-sessions-artifact-${kind}IconForeground`, color);
			}
			const app = window.ashChatTranscriptIntegration;
			app.prepareRequestEditing(false);
			app.setResponseWorking(true);
		}, iconColors);
		const row = page.locator('#app-chat .ash-chat-progress-row');
		await page.locator('#app-chat').scrollIntoViewIfNeeded();
		const sheet = row.locator('.ash-chat-working-logo-atlas');
		const loop = () => sheet.evaluate(node => node.getAnimations()[0]?.id);
		await expect.poll(loop).toBe('working.loop');
		expect(requested()).toEqual(['working', 'blocked']);
		const workingColor = await sheet.evaluate(node => getComputedStyle(node).backgroundColor);

		const steps: readonly { id: string; name: string; args: string; streaming: boolean; started: boolean; bound?: typeof chatArtifactDotKinds[number]; expected: string; }[] = [
			{ id: 'a-docs', name: 'create_artifact', args: '{"title":"Spec","kind":"docs","content":{"type":"document","text":"# Hi', streaming: true, started: false, expected: 'docs' },
			{ id: 'a-sheet', name: 'edit_bound_sheet', args: '{"revision":"0"', streaming: true, started: false, expected: 'sheet' },
			{ id: 'a-data', name: 'edit_bound_data', args: '{"revision":"0"', streaming: true, started: false, expected: 'data' },
			{ id: 'a-slides', name: 'edit_bound_canvas', args: '{"revision":"0"', streaming: true, started: false, bound: 'slides', expected: 'slides' },
			{ id: 'a-design', name: 'edit_bound_canvas', args: '{"revision":"0"', streaming: true, started: false, bound: 'design', expected: 'design' },
			{ id: 'a-whiteboard', name: 'edit_bound_canvas', args: '{"revision":"0"', streaming: true, started: false, bound: 'whiteboard', expected: 'whiteboard' },
			{ id: 'a-motion', name: 'edit_bound_canvas', args: '{"revision":"0"', streaming: true, started: false, bound: 'motion', expected: 'motion' },
			{ id: 'a-read', name: 'read_bound_artifact', args: '{}', streaming: false, started: true, bound: 'motion', expected: 'reading' },
		];
		for (const step of steps) {
			await page.evaluate(s => {
				const app = window.ashChatTranscriptIntegration;
				app.setResponseWorking(true, 'running', s.bound);
				app.appendChatItem({
					id: s.id, type: 'toolCall', transient: true, text: s.name,
					toolInvocation: {
						call: {
							type: 'toolCall', turnId: 'original-turn', toolCallId: s.id, itemId: s.id, name: s.name, argumentsJson: s.args,
							binding: { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [{ type: 'product', component: 'ash-app-tools' }], caller: { type: 'direct' } },
						},
						streaming: s.streaming, stopped: false, executionStarted: s.started, output: [],
					},
				});
			}, step);
			await expect.poll(loop, { timeout: 7000 }).toBe(step.expected + '.loop');
			const color = step.expected === 'reading' ? workingColor : iconColors[step.expected];
			await expect(sheet).toHaveCSS('background-color', color);
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await expect.poll(loop).toBeUndefined();
			await expect(sheet).toHaveCSS('background-color', color);
			if (step.expected === 'motion') {
				await expect(row.locator('.ash-chat-progress-label')).toHaveText('Updating motion');
				await expect(row.locator('.ash-chat-progress-label')).toHaveCSS('clip-path', 'none');
			}
			await page.emulateMedia({ reducedMotion: 'no-preference' });
		}
		expect(requested()).toEqual(['working', 'reading', 'blocked', ...chatArtifactDotKinds]);
	});

	test('progress dot sprites align to the same 30 fps clock on start and resume', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.prepareRequestEditing(false);
			window.ashChatTranscriptIntegration.setResponseWorking(true);
		});
		const sheet = page.locator('#app-chat .ash-chat-progress-row .ash-chat-working-logo-atlas');
		await page.locator('#app-chat').scrollIntoViewIfNeeded();
		await expect.poll(() => sheet.evaluate(node => node.getAnimations()[0]?.id)).toBe('working.loop');
		const result = await sheet.evaluate(async node => {
			const animation = node.getAnimations()[0];
			const drift = () => {
				const phase = (performance.timeOrigin % 100 + Number(animation.startTime)) % (100 / 3);
				return Math.min(phase, 100 / 3 - phase);
			};
			await animation.ready;
			const start = drift();
			window.ashChatTranscriptIntegration.setChatVisible(false);
			await animation.ready;
			const paused = animation.playState;
			animation.currentTime = 1250;
			window.ashChatTranscriptIntegration.setChatVisible(true);
			await animation.ready;
			return { start, paused, resumed: animation.playState, resume: drift(), time: Number(animation.currentTime) };
		});
		expect(result.paused).toBe('paused');
		expect(result.resumed).toBe('running');
		expect(result.time).toBeGreaterThanOrEqual(1249.99);
		expect(result.start).toBeLessThanOrEqual(0.51);
		expect(result.resume).toBeLessThanOrEqual(0.51);
	});

	test('progress changes dot sprites on actual activity without restarting the clock', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.evaluate(() => {
			const app = window.ashChatTranscriptIntegration;
			app.prepareRequestEditing(false);
			app.setResponseWorking(true);
			app.appendChatItem({ id: 'thought', type: 'reasoning', text: 'A thought', transient: true });
		});
		const row = page.locator('#app-chat .ash-chat-progress-row');
		await page.locator('#app-chat').scrollIntoViewIfNeeded();
		const sheet = row.locator('.ash-chat-working-logo-atlas');
		const loop = () => sheet.evaluate(node => node.getAnimations()[0]?.id);
		await expect.poll(loop).toBe('thinking.loop');
		expect(await sheet.evaluate(node => node.getAnimations()[0].effect?.getTiming().duration)).toBeCloseTo(110 * (100 / 3));
		await expect(row.locator('.ash-icon')).toBeHidden();
		const timer = row.getByRole('timer');
		await expect(timer).toHaveAttribute('aria-live', 'off');
		await expect(timer).toHaveCSS('font-variant-numeric', 'tabular-nums');
		for (const [type, activity] of [['search', 'searching'], ['read', 'reading'], ['edit', 'writing'], ['run', 'running']] as const) {
			await page.evaluate(type => {
				window.ashChatTranscriptIntegration.appendChatItem({
					id: type, type: 'toolCall', transient: true, text: type,
					toolInvocation: {
						call: {
							type: 'toolCall', turnId: 'original-turn', toolCallId: type, itemId: type, name: 'tool', argumentsJson: '{}',
							binding: { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [], caller: { type: 'direct' }, activity: { type, target: 'src' } },
						},
						stopped: false, executionStarted: true, output: [],
					},
				});
			}, type);
			await expect.poll(loop, { timeout: 6500 }).toBe(activity + '.loop');
			const url = await page.evaluate(kind => window.ashChatTranscriptIntegration.dotUrl(kind), activity);
			await expect(sheet).toHaveCSS('mask-image', `url("${url}")`);
		}
		await expect(timer).not.toHaveText('0s');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(loop).toBeUndefined();
		await expect(sheet).toBeVisible();
		await expect(row.locator('.ash-chat-progress-label')).toHaveCSS('clip-path', 'none');
		await expect(timer).toBeVisible();
		await row.scrollIntoViewIfNeeded();
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect.poll(loop).toBe('running.loop');
	});

	test('progress excludes approval and input waits and catches up after hiding the chat', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
		await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.prepareRequestEditing(false);
			window.ashChatTranscriptIntegration.setResponseWorking(true);
		});
		const row = page.locator('#app-chat .ash-chat-progress-row');
		const timer = row.locator('[role="timer"]');
		await expect(timer).toHaveText('0s');
		await page.clock.fastForward(2500);
		await expect(timer).toHaveText('2s');
		await page.evaluate(() => window.ashChatTranscriptIntegration.setResponseWorking(true, 'waitingForApproval'));
		await expect(row).toContainText('Waiting for approval');
		const held = row.locator('.ash-chat-working-logo-atlas.blocked');
		await expect(held).toBeVisible();
		await expect.poll(() => held.evaluate(node => node.getAnimations().length)).toBe(0);
		await page.clock.fastForward(5000);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setResponseWorking(true, 'waitingForUserInput'));
		await expect(row).toContainText('Waiting for input');
		await page.clock.fastForward(5000);
		await expect(timer).toHaveText('2s');
		await page.evaluate(() => window.ashChatTranscriptIntegration.setResponseWorking(true));
		await page.clock.fastForward(500);
		await expect(timer).toHaveText('3s');
		await page.evaluate(() => window.ashChatTranscriptIntegration.setChatVisible(false));
		await page.clock.fastForward(58000);
		await expect(timer).toHaveText('3s');
		await page.evaluate(() => window.ashChatTranscriptIntegration.setChatVisible(true));
		await expect(timer).toHaveText('1m 1s');
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.setResponseWorking(false);
			window.ashChatTranscriptIntegration.setResponseWorking(true);
		});
		await expect(timer).toHaveText('0s');
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`active request progress follows streamed messages inside the transcript in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?richInput&sessions&locale=${locale}`);
			await page.evaluate(() => {
				window.ashChatTranscriptIntegration.prepareRequestEditing(false, 'Review the workspace', true);
				window.ashChatTranscriptIntegration.setResponseWorking(true);
			});
			const chat = page.locator('#app-chat');
			const transcript = chat.getByRole('log');
			const progress = transcript.locator('.ash-chat-transcript-working');
			const sticky = chat.locator('.ash-chat-transcript-working-sticky');
			const viewport = chat.locator('.ash-chat-transcript-viewport > .ash-scrollbar-viewport');
			await chat.scrollIntoViewIfNeeded();
			await expect(progress).toBeVisible();
			const elapsed = locale === 'en' ? /^\d+s$/ : /^\d+ 秒$/;
			await expect(progress.getByRole('timer')).toHaveText(elapsed);
			await expect(progress.locator('.ash-chat-working-logo-atlas')).toBeVisible();
			const clock = await progress.getByRole('timer').elementHandle();
			await expect(chat.locator('.ash-chat-input-part .ash-chat-working-logo')).toHaveCount(0);
			await page.evaluate(() => window.ashChatTranscriptIntegration.appendChatItem({
				id: 'working-reply', type: 'agentMessage', text: 'A streamed reply\n\n'.repeat(45), transient: true,
			}));
			await expect(transcript.locator('[data-item-id="working-reply"] + .ash-chat-transcript-working')).toBeVisible();
			const scroll = (latest: boolean) => viewport.evaluate((element, latest) => { element.scrollTop = latest ? element.scrollHeight : 0; }, latest);
			await scroll(true);
			await expect.poll(async () => {
				const row = (await progress.boundingBox())!;
				const bounds = (await viewport.boundingBox())!;
				return row.y >= bounds.y && row.y + row.height <= bounds.y + bounds.height;
			}).toBe(true);
			await expect(sticky).toBeHidden();
			await scroll(false);
			await expect(sticky).toBeVisible();
			await expect(sticky.getByRole('timer')).toHaveText(elapsed);
			expect(await sticky.evaluate((node, timer) => node.contains(timer), clock)).toBe(true);
			await expect(chat.getByRole('timer')).toHaveCount(1);
			await expect(sticky).toHaveAttribute('aria-live', 'polite');
			expect(await viewport.evaluate(element => element.scrollTop)).toBe(0);
			await scroll(true);
			await expect(sticky).toBeHidden();
			await scroll(false);
			await expect(sticky).toBeVisible();
			await page.evaluate(() => window.ashChatTranscriptIntegration.setResponseWorking(false));
			await expect(progress).toBeHidden();
			await expect(sticky).toBeHidden();
			expect(await viewport.evaluate(element => element.scrollTop)).toBe(0);
		});

		test(`reply turn changes appear in place and keep the source and keyboard focus in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?locale=${locale}&turnChanges`);
			const feedbackSource = { sessionId: 'session', threadId: 'thread', turnId: 'earlier-turn', itemId: 'turn-reply' };
			const reply = { id: 'turn-reply', type: 'agentMessage', text: 'Earlier reply', transient: false, feedbackSource } as const;
			const render = (turnChanges?: { files: number; additions: number; deletions: number; }) => page.evaluate(({ reply, turnChanges }) =>
				window.ashChatTranscriptIntegration.renderItems([{ ...reply, turnChanges }]), { reply, turnChanges });
			await render();
			const row = page.locator('[data-item-id="turn-reply"]');
			const name = locale === 'en' ? 'Open Turn Changes: 2 files, added 3, removed 1' : '打开本轮变更：2 个文件，新增 3 行，删除 1 行';
			const changes = row.getByRole('button', { name, exact: true });
			await expect(changes).toHaveCount(0);
			const body = await row.locator('.ash-chat-markdown-part').elementHandle();
			await render({ files: 2, additions: 3, deletions: 1 });
			await expect(changes).toContainText('+3');
			await expect(changes).toContainText('−1');
			await changes.press('Space');
			await expect(page.locator('main[data-opened-turn]')).toHaveAttribute('data-opened-turn', JSON.stringify(feedbackSource));
			const summary = row.locator('.ash-chat-changed-files > summary');
			await expect(summary).toHaveText(locale === 'en' ? 'Changed files (2)' : '已更改的文件（2）');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.turnFileReads())).toBe(0);
			const captured = { id: 'capture', path: 'src/new.ts', previousPath: 'src/old.ts', kind: 'renamed' as const, additions: 3, deletions: 1 };
			const setFiles = (files: (typeof captured)[]) => page.evaluate(files => window.ashChatTranscriptIntegration.setTurnFiles(files), files);
			await setFiles([captured]);
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.turnFileReads())).toBe(0);
			await summary.press('Enter');
			await expect(summary).toHaveText(locale === 'en' ? 'Changed files (1)' : '已更改的文件（1）');
			const file = row.getByRole('button', {
				name: locale === 'en'
					? 'Open changes for src/old.ts → src/new.ts, added 3, removed 1'
					: '打开 src/old.ts → src/new.ts 的变更，新增 3 行，删除 1 行', exact: true
			});
			await expect(file).toHaveAttribute('aria-description', locale === 'en' ? 'Renamed file' : '文件已重命名');
			await file.press('Enter');
			await expect(page.locator('main[data-opened-turn-file]')).toHaveAttribute('data-opened-turn-file', JSON.stringify({ source: feedbackSource, id: captured.id }));
			const other = { ...captured, id: 'other', path: 'src/' + 'nested/'.repeat(24) + 'other.ts' };
			await setFiles([captured, other]);
			await expect(file).toBeFocused();
			await setFiles([other, captured]);
			await expect(file).toBeFocused();
			await setFiles([captured, other]);
			await expect(file).toBeFocused();
			await setFiles([other]);
			const remainingFile = row.locator('.ash-chat-changed-file');
			await expect(remainingFile).toBeFocused();
			await remainingFile.press('Enter');
			await expect(page.locator('main[data-opened-turn-file]')).toHaveAttribute('data-opened-turn-file', JSON.stringify({ source: feedbackSource, id: other.id }));
			await setFiles([captured, other]);
			await expect(remainingFile.last()).toBeFocused();
			await page.locator('main').evaluate(element => { element.style.width = '360px'; });
			expect(await row.locator('.ash-chat-changed-file-list').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			expect(await row.locator('.ash-chat-markdown-part').evaluate((node, previous) => node === previous, body)).toBe(true);
			await body?.dispose();
			await page.evaluate(() => window.ashChatTranscriptIntegration.recreateTranscript());
			await expect(file).toBeVisible();
			await file.focus();
			await render();
			await expect(changes).toHaveCount(0);
			await expect(row).toBeFocused();
		});

		test(`queue, redo and feedback buttons forward the latest row identity in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			const source = { sessionId: 'session', threadId: 'thread' };
			const feedbackSource = { ...source, turnId: 'turn', itemId: 'feedback-reply' };
			const queueTarget = { ...source, commandId: 'queued', expectedRevision: 3 };
			const historyRedoTarget = { ...source, expectedSequence: 12 };
			const rows = [
				{ id: 'feedback-reply', type: 'agentMessage', text: 'Same reply', transient: false, feedbackSource },
				{ id: 'redo', type: 'historyRedo', text: '', transient: false, historyRedoTarget },
				{ id: 'queued', type: 'queuedMessage', text: 'Queued input', transient: false, queueTarget: { ...queueTarget, expectedRevision: 2 } },
			] as const;
			await page.evaluate(rows => {
				window.ashChatTranscriptIntegration.captureMessageRowCommands();
				window.ashChatTranscriptIntegration.renderItems(rows);
			}, rows);
			const action = (en: string, zh: string) => page.getByRole('button', { name: locale === 'en' ? en : zh, exact: true });
			const feedback = page.getByRole('menuitem', { name: locale === 'en' ? 'Give model feedback' : '提供模型反馈', exact: true });
			await expect(feedback).toHaveCount(0);
			const reply = page.locator('[data-item-id="feedback-reply"]');
			const retained = await reply.elementHandle();
			const completed = { ...rows[0], canGiveModelFeedback: true };
			await page.evaluate(({ completed, rows, queueTarget }) => window.ashChatTranscriptIntegration.renderItems([
				completed, rows[1], { ...rows[2], queueTarget },
			]), { completed, rows, queueTarget });
			const more = reply.getByRole('button', { name: locale === 'en' ? 'More Actions' : '更多操作', exact: true });
			await more.press('Enter');
			await feedback.click();
			expect(await reply.evaluate((node, previous) => node === previous, retained)).toBe(true);
			await retained?.dispose();
			await action('Edit queued message', '编辑排队消息').press('Space');
			await action('Send queued message immediately', '立即发送排队消息').click();
			await action('Remove queued message', '移除排队消息').click();
			await action('Redo last request', '重做上一条请求').click();
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.messageRowCommands())).toEqual([
				{ id: 'workbench.action.chat.openModelFeedbackSurvey', args: [completed] },
				{ id: 'workbench.action.chat.editPendingRequest', args: [queueTarget] },
				{ id: 'workbench.action.chat.sendPendingImmediately', args: [queueTarget] },
				{ id: 'workbench.action.chat.removePendingRequest', args: [queueTarget] },
				{ id: 'workbench.action.chat.redoEdit', args: [historyRedoTarget] },
			]);
		});

		test(`Agent Window sent messages expose only Copy and Edit in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?sessions&locale=${locale}`);
			const text = 'First line 汉字\n[original](file:///fixture.txt)';
			await page.evaluate(text => window.ashChatTranscriptIntegration.prepareRequestEditing(false, text, true, true), text);
			const row = page.locator('[data-item-id="presentation-entry"]');
			const toolbar = row.getByRole('toolbar', { name: locale === 'en' ? 'Message actions' : '消息操作', exact: true });
			const copy = toolbar.getByRole('button', { name: locale === 'en' ? 'Copy message' : '复制消息', exact: true });
			const edit = toolbar.getByRole('button', { name: locale === 'en' ? 'Edit message' : '编辑消息', exact: true });
			await expect(toolbar.locator('[data-action-id="workbench.action.chat.editRequests"] > button')).toHaveAccessibleName(locale === 'en' ? 'Edit message' : '编辑消息');
			await expect(row.locator('.ash-chat-message-actions').getByRole('button')).toHaveCount(2);
			const copyIcon = copy.locator('[data-ash-icon-id="copy"]');
			const checkIcon = copy.locator('[data-ash-icon-id="check"]');
			await expect(copyIcon).toBeVisible();
			await expect(edit.locator('[data-ash-icon-id="simple-edit"]')).toBeVisible();
			await row.focus();
			await page.keyboard.press('Shift+F10');
			await expect(page.locator('body')).toHaveAttribute('data-chat-context-actions', 'sessions.chat.runAnotherVersion');
			await copy.focus();
			const copyBounds = await copy.boundingBox();
			const editBounds = await edit.boundingBox();
			const iconColor = await copyIcon.evaluate(icon => getComputedStyle(icon).color);
			await page.clock.install();
			await page.clock.pauseAt(new Date());
			await copy.press('Enter');
			await expect(checkIcon).toBeVisible();
			await expect(checkIcon).toHaveCSS('color', iconColor);
			await expect(row.locator('.ash-chat-message-copy-status')).toBeEmpty();
			await expect(copy).toBeFocused();
			expect(await copy.boundingBox()).toEqual(copyBounds);
			expect(await edit.boundingBox()).toEqual(editBounds);
			await page.clock.runFor(1199);
			await expect(checkIcon).toBeVisible();
			await expect(page.locator('.ash-aria-status').filter({ hasText: locale === 'en' ? 'Message copied.' : '消息已复制。' })).toHaveCount(1);
			await page.clock.runFor(1);
			await expect(copyIcon).toBeVisible();
			await page.clock.resume();
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(text);
			await page.keyboard.press('ArrowRight');
			await expect(edit).toBeFocused();
			await page.keyboard.press('Space');
			const input = row.getByRole('textbox', { name: locale === 'en' ? 'Edit request' : '编辑请求', exact: true });
			await expect(input).toBeFocused();
			await expect(input).toHaveValue(text);
			await page.keyboard.press('Escape');
			await expect(edit).toBeFocused();
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.requestEdits())).toEqual([]);
		});

		test(`Sent edit survives a checkpoint update and fences global Send in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?sessions&locale=${locale}`);
			await page.evaluate(() => window.ashChatTranscriptIntegration.prepareRequestEditing(false));
			const chat = page.locator('#app-chat');
			const draft = chat.locator(':scope > .ash-chat-input-part .ash-chat-textarea-input');
			const row = chat.locator('[data-item-id="presentation-entry"]');
			const edit = row.getByRole('button', { name: locale === 'en' ? 'Edit message' : '编辑消息', exact: true });
			const input = row.getByRole('textbox', { name: locale === 'en' ? 'Edit request' : '编辑请求', exact: true });
			await draft.fill('Unsent private draft');
			await page.evaluate(() => window.ashChatTranscriptIntegration.setAIDisabled(true));
			await expect(edit).toHaveCount(0);
			await row.focus();
			await page.keyboard.press('Enter');
			await expect(input).toHaveCount(0);
			await page.evaluate(() => window.ashChatTranscriptIntegration.setAIDisabled(false));
			await expect(edit).toBeVisible();
			await row.focus();
			await page.keyboard.press('Enter');
			await expect(input).toBeFocused();
			await input.fill('Retained edit');
			await page.evaluate(() => window.ashChatTranscriptIntegration.updateRequestCheckpoint());
			await expect(input).toBeFocused();
			await expect(input).toHaveValue('Retained edit');
			await page.evaluate(() => window.ashChatTranscriptIntegration.runChatCommand('workbench.action.chat.submit'));
			await expect(draft).toHaveValue('Unsent private draft');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.chatMessages())).toEqual([]);
			await page.evaluate(() => window.ashChatTranscriptIntegration.runChatCommand('workbench.edit.chat.cancel'));
			await expect(input).toHaveCount(0);
			await expect(edit).toBeFocused();
			await row.focus();
			await page.keyboard.press('Shift+F10');
			await expect(page.locator('body')).toHaveAttribute('data-chat-context-actions', 'sessions.chat.runAnotherVersion');
		});

		test(`message checkpoint restore targets its request and returns focus on cancel in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(() => window.ashChatTranscriptIntegration.prepareMessageCheckpoint());
			const action = { name: locale === 'en' ? 'Restore checkpoint' : '恢复检查点', exact: true };
			await expect(page.locator('[data-item-id="request-1"]').getByRole('button', action)).toHaveCount(0);
			const restore = page.locator('[data-item-id="request-2"]').getByRole('button', action);
			await restore.press('Enter');
			const picker = page.getByRole('combobox', { name: locale === 'en' ? 'Choose a checkpoint to restore into a new chat' : '选择要恢复到新聊天的检查点' });
			await expect(picker).toBeFocused();
			await expect(page.getByRole('option')).toHaveCount(2);
			await picker.press('Escape');
			await expect(restore).toBeFocused();
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.messageCheckpointState())).toEqual({ requests: [], opened: [] });
			await restore.press('Space');
			await picker.fill(locale === 'en' ? 'After this message' : '此消息之后');
			await picker.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.messageCheckpointState().opened)).toEqual(['restored']);
			const { requests } = await page.evaluate(() => window.ashChatTranscriptIntegration.messageCheckpointState());
			expect(requests).toMatchObject([{ sessionId: 'source', threadId: 'original', itemId: 'item-2', boundary: 'after' }]);
		});

		test(`message Fork keeps its focus and click target through progress and failure in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(locale => {
				window.ashChatTranscriptIntegration.setTheme(locale === 'en' ? 'light' : 'hc');
				window.ashChatTranscriptIntegration.prepareMessageFork();
			}, locale);
			const label = locale === 'en' ? 'Fork chat from this point' : '从此处创建分支聊天';
			const fork = page.getByRole('button', { name: label, exact: true });
			await page.evaluate(() => window.ashChatTranscriptIntegration.setMessageForkEnabled(false));
			await expect(fork).toHaveCount(0);
			await page.evaluate(() => window.ashChatTranscriptIntegration.setMessageForkEnabled(true));
			await fork.focus();
			const bounds = await fork.boundingBox();
			await page.keyboard.press('Enter');
			await expect(fork).toHaveAttribute('aria-busy', 'true');
			await expect(fork).toBeFocused();
			expect(await fork.boundingBox()).toEqual(bounds);
			const spinner = await fork.locator('.ash-pixel-spinner').boundingBox();
			expect(Math.abs((spinner!.x + spinner!.width / 2) - (bounds!.x + bounds!.width / 2))).toBeLessThan(1);
			await page.keyboard.press('Enter');
			const source = { sessionId: 'source', threadId: 'original', beforeItemId: 'item-2' };
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.messageForks())).toEqual([{ ...source, toSide: false }]);
			await page.evaluate(() => window.ashChatTranscriptIntegration.finishMessageFork(true));
			await expect(fork).toBeEnabled();
			await expect(fork).toBeFocused();
			await fork.click({ modifiers: ['Alt'] });
			await expect(fork).toHaveAttribute('aria-busy', 'true');
			await page.evaluate(() => window.ashChatTranscriptIntegration.finishMessageFork());
			await expect(fork).toBeEnabled();
			await fork.press('Alt+Enter');
			await expect(fork).toHaveAttribute('aria-busy', 'true');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.messageForks())).toEqual([
				{ ...source, toSide: false }, { ...source, toSide: true }, { ...source, toSide: true },
			]);
			await page.evaluate(async () => {
				window.ashChatTranscriptIntegration.renderItems([]);
				await window.ashChatTranscriptIntegration.finishMessageFork();
			});
			await expect(fork).toHaveCount(0);
		});
	}
	for (const locale of ['en', 'zh-CN']) for (const cowork of [false, true]) for (const theme of ['dark', 'light', 'hc', 'hcLight'] as const) {
		test(`Chat request editing preserves drafts and keyboard focus in ${cowork ? 'Cowork' : 'Code'} ${locale} ${theme}`, async function () {
			const { page } = browserTests;

			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(({ cowork, theme }) => {
				window.ashChatTranscriptIntegration.setTheme(theme);
				window.ashChatTranscriptIntegration.prepareRequestEditing(cowork);
			}, { cowork, theme });
			const chat = page.locator('#app-chat');
			const composer = chat.locator(':scope > .ash-chat-input-part');
			const draft = composer.locator(cowork ? '.stanza-editor-input' : '.ash-chat-textarea-input');
			const draftClickTarget = cowork ? composer.locator('.stanza-editor-line-text') : draft;
			if (cowork) { await draft.focus(); await page.keyboard.insertText('Unsent private draft'); }
			else await draft.fill('Unsent private draft');
			const card = chat.locator('.ash-chat-request-bubble > pre');
			const editor = chat.locator('.ash-chat-request-editor');
			const edit = chat.getByRole('button', { name: locale === 'en' ? 'Edit message' : '编辑消息', exact: true });
			await expect(card).toHaveText('Original request');
			await expect(edit.locator('[data-ash-icon-id="edit"]')).toBeVisible();
			await edit.focus();
			await page.keyboard.press('Enter');
			const input = chat.getByRole('textbox', { name: locale === 'en' ? 'Edit request' : '编辑请求', exact: true });
			const send = chat.getByRole('button', { name: locale === 'en' ? 'Send edited request' : '发送编辑后的请求', exact: true });
			const cancel = chat.getByRole('button', { name: locale === 'en' ? 'Cancel edit' : '取消编辑', exact: true });
			await expect(input).toBeFocused();
			const inputBackground = await composer.locator('.ash-chat-input-container').evaluate(element => getComputedStyle(element).backgroundColor);
			await expect(input).toHaveCSS('background-color', inputBackground);
			const description = locale === 'en'
				? cowork ? 'Sending saves a new version of this chat.' : 'Sending creates a new chat from before this request.'
				: productLanguagePackCatalogs.find(catalog => catalog.locale === locale)!.bundles.ash[cowork ? 'chat.edit.version' : 'chat.edit.description'];
			await expect(input).toHaveAccessibleDescription(new RegExp(description));
			await expect(chat.getByText(description)).toBeHidden();
			await expect(input).toHaveValue('Original request');
			await expect(card).toBeHidden();
			await expect(chat.locator('.ash-chat-request-edit-actions').getByRole('button')).toHaveCount(2);
			await expect(cancel).toHaveText(locale === 'en' ? 'Cancel' : '取消');
			await expect(send).toHaveText(locale === 'en' ? 'Send' : '发送');
			await expect(send).toBeEnabled();
			await input.fill('   ');
			await expect(send).toBeDisabled();
			await input.fill('Cancelled change');
			await page.keyboard.press('Tab');
			await expect(cancel).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(send).toBeFocused();
			await page.keyboard.press('Shift+Tab');
			await page.keyboard.press('Space');
			await expect(input).toHaveCount(0);
			await expect(edit).toBeFocused();
			await card.evaluate(element => {
				const selection = element.ownerDocument.getSelection()!;
				selection.selectAllChildren(element);
				element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			});
			await expect(editor).toHaveCount(0);
			expect(await page.evaluate(() => document.getSelection()!.toString())).toBe('Original request');
			await page.evaluate(() => document.getSelection()!.removeAllRanges());
			await card.click();
			await expect(input).toBeFocused();
			await expect(input).toHaveValue('Original request');
			await expect(card).toBeHidden();
			await input.fill('Discarded by outside click');
			await editor.click({ position: { x: 3, y: 3 } });
			await expect(editor).toBeVisible();
			await draftClickTarget.click();
			await expect(editor).toHaveCount(0);
			await expect(draft).toBeFocused();
			await expect(card).toHaveText('Original request');
			await card.click();
			await expect(input).toHaveValue('Original request');
			await input.fill('Edited');
			await input.press('End');
			await input.press('Enter');
			await page.keyboard.insertText('request');
			await expect(input).toHaveValue('Edited\nrequest');
			await chat.screenshot({ path: browserTests.info.outputPath('request-editor.png') });
			await send.click();
			await expect(editor).toHaveAttribute('aria-busy', 'true');
			await expect(send).toBeDisabled();
			await expect(cancel).toBeDisabled();
			await draftClickTarget.click();
			await expect(editor).toHaveAttribute('aria-busy', 'true');
			await input.focus();
			await page.evaluate(() => window.ashChatTranscriptIntegration.finishRequestEdit(true));
			await expect(chat.locator('.ash-chat-request-edit-feedback')).toContainText('Synthetic edit failure');
			await expect(input).toBeFocused();
			await expect(input).toHaveValue('Edited\nrequest');
			await input.press('Control+Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.requestEdits().length)).toBe(2);
			const edits = await page.evaluate(() => window.ashChatTranscriptIntegration.requestEdits());
			expect(edits[0]).toMatchObject({ itemId: 'backend-request', text: 'Edited\nrequest' });
			expect(edits[0].commandId).toBe(edits[1].commandId);
			await page.evaluate(() => window.ashChatTranscriptIntegration.finishRequestEdit());
			await expect(input).toHaveCount(0);
			await expect(edit).toBeFocused();
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.chatDraft())).toBe('Unsent private draft');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.chatMessages())).toEqual([]);
			await chat.screenshot({ path: browserTests.info.outputPath('request-editing.png') });
		});
	}

	for (const size of [24, 44]) suite(`Agent Window message and response actions with ${size}px targets`, () => {
		browserTests.use({ hasTouch: size === 44 });
		for (const mode of ['Chat', 'Code']) test(`${mode} centers 16px icons`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html?sessions&sessionsCopyFeedback');
			await page.evaluate(native => window.ashChatTranscriptIntegration.prepareRequestEditing(native, 'Create a CSV file'), mode === 'Chat');
			await page.locator('#app-chat').evaluate(chat => chat.classList.add('ash-sessions-window'));
			for (const id of ['presentation-entry', 'following-answer']) {
				const message = page.locator(`[data-item-id="${id}"]`);
				const toolbar = message.getByRole('toolbar');
				const copy = toolbar.getByRole('button', { name: 'Copy message', exact: true });
				await expect(copy.locator('[data-ash-icon-id="copy"]')).toBeVisible();
				if (id === 'following-answer') {
					// At desktop density the first glyph, including its 2px inset, aligns with the text.
					const start = (await message.boundingBox())!.x;
					expect((await copy.boundingBox())!.x).toBe(start - (size === 24 ? 6 : 0));
				}
				for (const button of await toolbar.getByRole('button').all()) {
					const icon = button.locator('.ash-icon:visible');
					await expect(icon).toHaveCSS('font-size', '16px');
					const bounds = (await button.boundingBox())!;
					expect(bounds).toMatchObject({ width: size, height: size });
					const inset = (size - 16) / 2;
					expect(await icon.boundingBox()).toEqual({ x: bounds.x + inset, y: bounds.y + inset, width: 16, height: 16 });
				}
				await copy.press('Enter');
				await expect(copy.locator('[data-ash-icon-id="check"]')).toHaveCSS('font-size', '16px');
			}
		});
	});

	test('Agent Window reveals sent and historical actions without moving messages and keeps the newest reply available', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&locale=en');
		const timestamp = Date.UTC(2026, 0, 15, 12);
		await page.evaluate(timestamp => {
			const chat = window.ashChatTranscriptIntegration;
			chat.showChatApp(false, true);
			document.querySelector('#app-chat')!.classList.add('ash-sessions-window');
			chat.appendChatItem({
				id: 'presentation-entry', type: 'userMessage', text: 'Original request', transient: false, timestamp: timestamp - 60000,
				requestSource: { sessionId: 'app-session', threadId: 'app-thread', turnId: 'turn', itemId: 'request' }
			});
			chat.appendChatItem({
				id: 'first', type: 'agentMessage', text: 'First reply', transient: false, timestamp,
				feedbackSource: { sessionId: 'app-session', threadId: 'app-thread', turnId: 'turn', itemId: 'first' }
			});
		}, timestamp);
		const request = page.locator('[data-item-id="presentation-entry"]');
		const reply = page.locator('[data-item-id="first"]');
		const actions = request.getByRole('toolbar');
		const footer = reply.getByRole('toolbar');
		const sent = request.locator('time');
		const time = reply.locator('time');
		await page.mouse.move(0, 0);
		await expect(actions).toHaveCSS('opacity', '0');
		await expect(sent).toHaveCSS('opacity', '0');
		await expect(footer).toHaveCSS('opacity', '1');
		await expect(footer.getByRole('button', { name: 'Copy Chat Link' })).toHaveCount(0);
		await expect(time).toHaveCSS('opacity', '0');
		const bounds = await reply.boundingBox();
		await request.getByText('Original request').hover();
		await expect(actions).toHaveCSS('opacity', '1');
		await expect(sent).toHaveCSS('opacity', '1');
		await expect(sent).toHaveAttribute('datetime', new Date(timestamp - 60000).toISOString());
		expect((await sent.boundingBox())!.x).toBeLessThan((await actions.boundingBox())!.x);
		await actions.getByRole('button', { name: 'Copy message' }).hover();
		expect(await reply.boundingBox()).toEqual(bounds);
		await reply.hover();
		await expect(time).toHaveCSS('opacity', '1');
		const formatted = await page.evaluate(value => ({
			short: new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(value),
			full: new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(value),
		}), timestamp);
		expect(await time.textContent()).toBe(formatted.short);
		await expect(time).toHaveAttribute('title', formatted.full);
		await page.mouse.move(0, 0);
		await page.evaluate(() => window.ashChatTranscriptIntegration.appendChatItem({ id: 'last', type: 'agentMessage', text: 'Last reply', transient: false }));
		await expect(footer).toHaveCSS('opacity', '0');
		await expect(page.locator('[data-item-id="last"]').getByRole('toolbar')).toHaveCSS('opacity', '1');
		await footer.getByRole('button', { name: 'Copy message' }).focus();
		await expect(footer).toHaveCSS('opacity', '1');
		await actions.getByRole('button', { name: 'Edit message' }).focus();
		await expect(actions).toHaveCSS('opacity', '1');
		await expect(footer).toHaveCSS('opacity', '0');
		await page.evaluate(() => window.ashChatTranscriptIntegration.appendChatItem({ id: 'live', type: 'agentMessage', text: 'Streaming', transient: true }));
		await expect(page.locator('[data-item-id="live"]')).toHaveText(/Streaming/u);
		await expect(page.locator('[data-item-id="live"] .ash-chat-message-toolbar')).toBeHidden();
	});

	test('Agent Window keeps the historical toolbar open for More and replaces Read aloud with Stop in place', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&realMenus');
		await page.evaluate(async () => {
			const chat = window.ashChatTranscriptIntegration;
			await chat.showReadAloudMessage('Earlier reply', true);
			document.querySelector('#app-chat')!.classList.add('ash-sessions-window');
			chat.appendChatItem({
				id: 'readable', type: 'agentMessage', text: '**Read** this reply', transient: false,
				feedbackSource: { sessionId: 'app-session', threadId: 'app-thread', turnId: 'turn', itemId: 'response' }
			});
			chat.appendChatItem({ id: 'latest', type: 'agentMessage', text: 'Another reply', transient: false });
		});
		const row = page.locator('[data-item-id="readable"]');
		const footer = row.getByRole('toolbar');
		const read = footer.getByRole('button', { name: 'Read aloud' });
		await row.hover();
		await expect(read).toBeEnabled();
		await expect(read.locator('[data-ash-icon-id="unmute"]')).toBeVisible();
		await expect(footer.locator('[data-ash-icon-id="ellipsis"]')).toBeVisible();
		await expect(footer.getByRole('button').nth(1)).toHaveAccessibleName('Read aloud');
		await footer.getByRole('button', { name: 'More Actions' }).click();
		await page.getByText('Good response', { exact: true }).hover();
		await expect(page.getByRole('menuitem', { name: 'Read aloud' })).toHaveCount(0);
		await expect(footer).toHaveCSS('opacity', '1');
		await page.keyboard.press('Escape');
		const bounds = await read.boundingBox();
		await read.press('Enter');
		await page.mouse.move(0, 0);
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text)).toEqual(['Read this reply']);
		await expect(footer).toHaveCSS('opacity', '1');
		const stop = footer.getByRole('button', { name: 'Stop reading aloud' });
		await expect(stop).toBeFocused();
		await expect(stop.locator('[data-ash-icon-id="mute"]')).toBeVisible();
		expect(await stop.boundingBox()).toEqual(bounds);
		await stop.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
		await expect(read).toBeFocused();
		await read.click();
		await page.mouse.move(0, 0);
		await page.locator('[data-item-id="latest"]').getByRole('button', { name: 'Copy message' }).focus();
		await expect(footer).toHaveCSS('opacity', '1');
		await stop.click();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
		await page.evaluate(() => window.ashChatTranscriptIntegration.revokeReadAloudProvider());
		await expect(read).toHaveCount(0);
	});

	test('A long request keeps its bubble position when its actions give way to the editor', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.evaluate(() => window.ashChatTranscriptIntegration.prepareRequestEditing(false,
			Array.from({ length: 20 }, (_, index) => `Review the sample workspace and summarize its changes. Request line ${index + 1}.`).join('\n')));
		const chat = page.locator('#app-chat');
		const row = chat.locator('.ash-chat-user-message');
		const bubble = row.locator('.ash-chat-request-bubble > pre');
		const following = chat.getByText('Following response', { exact: true });
		await following.scrollIntoViewIfNeeded();
		await expect(following).toBeInViewport();
		const actions = row.locator('.ash-chat-message-actions');
		const geometry = () => Promise.all([bubble.boundingBox(), row.boundingBox(), actions.boundingBox(), following.boundingBox()]);
		const original = await geometry();
		const bounds = original[0]!;
		await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
		const editor = chat.getByRole('textbox', { name: 'Edit request' });
		await expect(editor).toBeFocused();
		await expect(row.getByRole('toolbar', { name: 'Message actions' })).toBeHidden();
		const editGeometry = () => Promise.all([editor.boundingBox(), row.boundingBox(), actions.boundingBox(), following.boundingBox()]);
		await expect.poll(editGeometry).toEqual(original);
		await editor.fill('更长的编辑内容 More edited text\n'.repeat(100));
		await expect.poll(() => editor.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
		await expect.poll(editGeometry).toEqual(original);
		await page.keyboard.press('Escape');
		await expect(chat.getByRole('button', { name: 'Edit message', exact: true })).toBeFocused();
		await expect.poll(geometry).toEqual(original);
	});

	test('Editing the unanswered last request preserves the bottom layout', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.evaluate(() => window.ashChatTranscriptIntegration.prepareRequestEditing(false,
			'Inspect the sample workspace and summarize its changes. 请检查示例工作区并总结改动。'.repeat(22), true));
		const chat = page.locator('#app-chat');
		const viewport = chat.locator('.ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const bubble = chat.locator('.ash-chat-request-bubble > pre');
		const edit = chat.locator('.ash-chat-request-editor');
		const scrollToBottom = () => viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
		const metrics = () => viewport.evaluate(element => {
			const bubble = element.querySelector('.ash-chat-request-bubble')!;
			return {
				top: element.scrollTop,
				maximum: element.scrollHeight - element.clientHeight,
				bubbleTop: Math.round(bubble.getBoundingClientRect().top - element.getBoundingClientRect().top),
				gap: Math.round(element.getBoundingClientRect().bottom - bubble.getBoundingClientRect().bottom),
			};
		});
		// Simulate the read-only layout wrapping into a taller block than the editor.
		await bubble.evaluate(element => { element.style.lineHeight = '36px'; });
		await chat.scrollIntoViewIfNeeded();
		await scrollToBottom();
		await expect.poll(async () => {
			const { top, maximum } = await metrics();
			return top > 0 && top === maximum;
		}).toBe(true);
		const original = await metrics();
		for (const dismissal of ['escape', 'outside click', 'after error']) {
			const bounds = (await bubble.boundingBox())!;
			const visible = (await viewport.boundingBox())!;
			await page.mouse.click(bounds.x + bounds.width / 2, (Math.max(bounds.y, visible.y, 0) + Math.min(bounds.y + bounds.height, visible.y + visible.height)) / 2);
			await expect(edit).toBeFocused();
			await expect.poll(async () => (await metrics()).bubbleTop).toBe(original.bubbleTop);
			if (dismissal === 'outside click') {
				await scrollToBottom();
				await chat.locator(':scope > .ash-chat-input-part .ash-chat-input-container').click({ position: { x: 7, y: 7 } });
				await expect(edit).toHaveCount(0);
			} else {
				if (dismissal === 'after error') {
					await edit.press('Control+Enter');
					await expect(edit).toHaveAttribute('aria-busy', 'true');
					await page.evaluate(() => window.ashChatTranscriptIntegration.finishRequestEdit(true));
					await expect(chat.locator('.ash-chat-request-edit-feedback')).toBeVisible();
					await expect.poll(async () => (await metrics()).maximum).toBeGreaterThan(original.maximum);
					await scrollToBottom();
				}
				await page.keyboard.press('Escape');
				await expect(chat.getByRole('button', { name: 'Edit message', exact: true })).toBeFocused();
			}
			await expect.poll(metrics).toEqual(original);
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`Chat follows replies at the bottom and pauses while scrolling up or editing (${locale})`, async function () {
		const { page } = browserTests;
		await page.goto(`/chatTranscript.html?richInput&sessions&locale=${locale}`);
		await page.evaluate(() => window.ashChatTranscriptIntegration.prepareRequestEditing(false, 'Edit this request', true));
		const chat = page.locator('#app-chat');
		const viewport = chat.locator('.ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const jump = chat.getByRole('button', { name: locale === 'zh-CN' ? '跳到最新输出' : 'Scroll to Latest', exact: true });
		await chat.scrollIntoViewIfNeeded();
		const scroll = (offset: number) => viewport.evaluate((element, offset) => {
			element.scrollTop = element.scrollHeight - element.clientHeight - offset;
		}, offset);
		const position = () => viewport.evaluate(element => ({ top: element.scrollTop, gap: element.scrollHeight - element.clientHeight - element.scrollTop }));
		const reply = async (index: number) => {
			await page.evaluate(index => window.ashChatTranscriptIntegration.appendChatItem({
				id: `live-${index}`, type: 'agentMessage', text: `New reply ${index}\n\n` + 'More response text.\n\n'.repeat(8), transient: true,
			}), index);
			await expect(chat.getByText(`New reply ${index}`, { exact: true })).toBeAttached();
		};
		await scroll(0);
		await reply(1);
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
		await expect(jump).toBeHidden();
		await scroll(20);
		await expect(jump).toBeVisible();
		await scroll(20);
		await expect.poll(async () => (await position()).gap).toBe(20);
		const reading = await position();
		await reply(2);
		await expect.poll(position).toMatchObject({ top: reading.top });
		await expect.poll(async () => (await position()).gap).toBeGreaterThan(20);
		await expect(jump).toBeVisible();
		await page.evaluate(() => window.ashChatTranscriptIntegration.setConversationChanges(true));
		const changes = chat.locator('.ash-chat-input-changes');
		await expect(changes.locator('.ash-chat-changes-pill')).toBeVisible();
		await expect(changes.locator('.ash-chat-scroll-to-latest')).toBeVisible();
		await jump.press('Enter');
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
		await expect(jump).toBeHidden();
		const latestReply = chat.locator('[data-item-id="live-2"]');
		await expect(latestReply).toBeFocused();
		await expect(latestReply).toHaveCSS('outline-style', 'solid');
		await page.evaluate(() => window.ashChatTranscriptIntegration.setConversationChanges(false));
		await expect(changes).toBeHidden();
		await chat.locator('.ash-chat-request-bubble > pre').click();
		const edit = chat.locator('.ash-chat-request-editor');
		await expect(edit).toBeVisible();
		await expect(edit).toBeFocused();
		await scroll(0);
		await expect(jump).toBeHidden();
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
		const editing = await position();
		await reply(3);
		await expect.poll(position).toMatchObject({ top: editing.top });
		await expect.poll(async () => (await position()).gap).toBeGreaterThan(20);
		await scroll(0);
		await expect(jump).toBeHidden();
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
		const beforeCancel = await position();
		await page.keyboard.press('Escape');
		await expect(edit).toHaveCount(0);
		await expect.poll(position).toEqual(beforeCancel);
		await reply(4);
		await expect.poll(position).toMatchObject({ top: beforeCancel.top });
		await expect.poll(async () => (await position()).gap).toBeGreaterThan(20);
		await jump.press('Enter');
		await reply(5);
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
		await scroll(140);
		await expect(jump).toBeVisible();
		await scroll(0);
		await expect(jump).toBeHidden();
		await reply(6);
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);

	});

	test('Chat keeps its reading position and bottom following as file changes come and go', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.evaluate(() => window.ashChatTranscriptIntegration.prepareRequestEditing(false, 'Review the workspace', true));
		const chat = page.locator('#app-chat');
		const list = chat.locator('.ash-chat-transcript-viewport');
		const viewport = list.locator(':scope > .ash-scrollbar-viewport');
		const composer = chat.locator(':scope > .ash-chat-input-part .ash-chat-input-container');
		const row = chat.locator('.ash-chat-input-changes');
		const summary = row.locator('.ash-chat-changes-pill');
		const review = row.getByRole('button', { name: 'Review changed files', exact: true });
		const jump = row.getByRole('button', { name: 'Scroll to Latest' });
		const edgeFade = () => list.evaluate(element => {
			const edge = getComputedStyle(element, '::after');
			return edge.content === 'none' || edge.display === 'none' ? 'none' : edge.maskImage;
		});
		const position = () => viewport.evaluate(element => ({ top: element.scrollTop, gap: element.scrollHeight - element.clientHeight - element.scrollTop }));
		const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		const changes = async (visible: boolean) => {
			await page.evaluate(visible => window.ashChatTranscriptIntegration.setConversationChanges(visible), visible);
			if (visible) await expect(summary).toBeVisible();
			else await expect(summary).toBeHidden();
			await settle();
		};
		const reply = (id: string) => page.evaluate(id => window.ashChatTranscriptIntegration.appendChatItem({
			id, type: 'agentMessage', text: 'Streaming reply text.\n\n'.repeat(20), transient: true,
		}), id);

		await chat.scrollIntoViewIfNeeded();
		await reply('before-toggle');
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
		await viewport.evaluate(element => { element.scrollTop -= 140; });
		await expect(jump).toBeVisible();
		await expect(row).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(jump).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		const expectCenteredJump = async () => {
			const jumpBox = (await jump.boundingBox())!;
			const composerBox = (await composer.boundingBox())!;
			expect(Math.abs((jumpBox.x + jumpBox.width / 2) - (composerBox.x + composerBox.width / 2))).toBeLessThan(1);
		};
		await expectCenteredJump();
		await composer.getByRole('textbox').focus();
		const gradient = await edgeFade();
		expect(gradient).toContain('linear-gradient');
		await viewport.focus();
		await expect(viewport).toBeFocused();
		expect(await edgeFade()).toBe(gradient);
		await settle();
		const fadeEdge = await list.evaluate(element => {
			const style = getComputedStyle(element, '::after');
			return {
				height: parseFloat(style.blockSize), bottom: element.getBoundingClientRect().bottom - parseFloat(style.bottom),
				pointerEvents: style.pointerEvents, background: style.backgroundColor,
			};
		});
		const readingTop = (await position()).top;
		const rowTop = (await row.boundingBox())!.y;
		const composerTop = (await composer.boundingBox())!.y;
		expect(fadeEdge.height).toBe(16);
		expect(fadeEdge.pointerEvents).toBe('none');
		expect(fadeEdge.background).not.toBe('rgba(0, 0, 0, 0)');
		expect(Math.abs(fadeEdge.bottom - composerTop)).toBeLessThan(1);
		for (const visible of [true, false, true, false]) {
			await changes(visible);
			await expect(jump).toBeVisible();
			await expectCenteredJump();
			if (visible) {
				await expect(summary).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await expect(review).toBeVisible();
				const summaryBox = (await summary.boundingBox())!;
				const reviewBox = (await review.boundingBox())!;
				const jumpBox = (await jump.boundingBox())!;
				expect(summaryBox.x).toBe((await composer.boundingBox())!.x);
				expect(summaryBox.x + summaryBox.width).toBeLessThan(reviewBox.x);
				expect(reviewBox.x + reviewBox.width).toBeLessThan(jumpBox.x);
				expect(Math.abs(summaryBox.y - jumpBox.y)).toBeLessThan(1);
			}
			expect(Math.abs((await position()).top - readingTop)).toBeLessThan(1);
			expect(Math.abs((await row.boundingBox())!.y - rowTop)).toBeLessThan(1);
			expect(Math.abs((await composer.boundingBox())!.y - composerTop)).toBeLessThan(1);
		}
		const bottomFrames = await viewport.evaluate(async element => {
			const chat = element.closest('.ash-chat')!;
			const input = chat.querySelector('.ash-chat-input-container')!;
			const rail = element.parentElement!.querySelector('.ash-scrollbar-track-vertical')!;
			element.scrollTop = element.scrollHeight;
			const frames: { railOverlap: number; remaining: number; }[] = [];
			for (let frame = 0; frame < 6; frame++) {
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
				frames.push({
					railOverlap: rail.getBoundingClientRect().bottom - input.getBoundingClientRect().top,
					remaining: element.scrollHeight - element.clientHeight - element.scrollTop,
				});
			}
			return frames;
		});
		for (const frame of bottomFrames) {
			expect(frame.railOverlap).toBeLessThanOrEqual(1);
			expect(frame.remaining).toBeLessThanOrEqual(1);
		}
		await viewport.evaluate(element => { element.scrollTop -= 140; });
		await expect(jump).toBeVisible();
		await jump.click();
		await expect(row).toBeHidden();
		expect(await edgeFade()).toBe('none');
		for (const [index, visible] of [true, false, true, false].entries()) {
			await page.evaluate(({ index, visible }) => {
				window.ashChatTranscriptIntegration.setConversationChanges(visible);
				window.ashChatTranscriptIntegration.appendChatItem({
					id: `follow-during-toggle-${index}`, type: 'agentMessage', text: 'Another streaming update.\n\n'.repeat(20), transient: true,
				});
			}, { index, visible });
			await settle();
			await expect.poll(async () => (await position()).gap).toBeLessThan(1);
			await expect(jump).toBeHidden();
		}
		await reply('follow-after-toggles');
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);

		await viewport.evaluate(element => { element.scrollTop -= 140; });
		await expect(jump).toBeVisible();
		await changes(true);
		await changes(false);
		await jump.click();
		await expect(row).toBeHidden();
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
		await reply('resume-after-jump');
		await expect(jump).toBeHidden();
		await expect.poll(async () => (await position()).gap).toBeLessThan(1);
	});

	test('Chat blocks another inline editor while the current edit is submitting', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?richInput&sessions');
		await page.evaluate(() => {
			window.ashChatTranscriptIntegration.prepareRequestEditing(false);
			window.ashChatTranscriptIntegration.appendChatItem({
				id: 'second-request', type: 'userMessage', text: 'Second request', transient: false,
				requestSource: { sessionId: 'app-session', threadId: 'app-thread', turnId: 'second-turn', itemId: 'second-item' },
			});
		});
		const chat = page.locator('#app-chat');
		const edit = chat.locator('.ash-chat-request-editor');
		const first = chat.locator('.ash-chat-request-bubble > pre').filter({ hasText: /^Original request$/ });
		const second = chat.locator('.ash-chat-request-bubble > pre').filter({ hasText: /^Second request$/ });
		await first.click();
		await edit.press('Control+Enter');
		await expect(edit).toHaveAttribute('aria-busy', 'true');
		await second.click();
		await expect(edit).toHaveCount(1);
		await expect(second).toBeVisible();
		await page.evaluate(() => window.ashChatTranscriptIntegration.finishRequestEdit(true));
		await expect(edit).not.toHaveAttribute('aria-busy', 'true');
		await second.click();
		await expect(edit).toHaveCount(1);
		await expect(first).toBeVisible();
		await expect(second).toBeHidden();
	});

	for (const locale of ['en', 'zh-CN']) for (const theme of ['dark', 'light', 'hc'] as const) {
		test(`Chat bounded history pagination preserves keyboard focus, draft and reading position in ${locale} ${theme}`, async function () {
			const { page } = browserTests;

			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(theme => {
				window.ashChatTranscriptIntegration.setTheme(theme);
				window.ashChatTranscriptIntegration.showHistoryPagination(true);
			}, theme);
			const chat = page.locator('#app-chat');
			const draft = chat.locator('textarea');
			await draft.fill('Keep this draft');
			const button = chat.getByRole('button', { name: locale === 'en' ? 'Load earlier messages' : '加载更早的消息', exact: true });
			await button.focus();
			await expect(button).toBeFocused();
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.openAccessibleView(true))).toBe(true);
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(locale === 'en' ? /Load earlier messages/ : /加载更早的消息/);
			await page.keyboard.press('Escape');
			await expect(button).toBeFocused();
			await page.keyboard.press('Enter');
			const pagination = chat.locator('.ash-chat-history-pagination');
			await expect(pagination).toHaveAttribute('aria-busy', 'true');
			await expect(button).toBeDisabled();
			await page.evaluate(() => window.ashChatTranscriptIntegration.finishHistoryPage());
			const retry = chat.getByRole('button', { name: locale === 'en' ? 'Retry earlier messages' : '重试加载更早的消息', exact: true });
			await expect(retry).toBeFocused();
			await expect(pagination.getByRole('status')).toContainText('Synthetic page failure');
			const viewport = chat.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
			await viewport.evaluate(element => { element.scrollTop = 500; });
			const position = () => chat.locator('[data-item-id="recent-10"]').evaluate(element => {
				const viewport = element.closest('.ash-scrollbar-viewport')!;
				return element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
			});
			const before = await position();
			await page.keyboard.press('Space');
			await expect(pagination).toHaveAttribute('aria-busy', 'true');
			await page.evaluate(() => window.ashChatTranscriptIntegration.finishHistoryPage());
			await expect(pagination).toBeHidden();
			await expect(chat.locator('.ash-chat-item')).toHaveCount(50);
			await expect.poll(async () => Math.abs(await position() - before)).toBeLessThan(2);
			const focusedMessage = chat.locator('.ash-chat-item:focus-visible');
			await expect(focusedMessage).toBeFocused();
			await expect(focusedMessage).toBeInViewport();
			await expect(focusedMessage).toHaveCSS('outline-style', 'solid');
			await expect(draft).toHaveValue('Keep this draft');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.historyPageLoads())).toBe(2);
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.chatMessages())).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Skill file editing completes header keys and shows their description in ${locale}`, async function () {
			const { page } = browserTests;

			await page.goto(`/chatTranscript.html?prompt=1&locale=${locale}`);
			const editor = page.locator('section[aria-label="File editor"] .stanza-editor');
			await editor.locator('.stanza-editor-input').focus();
			await page.keyboard.insertText('de');
			await page.keyboard.press('Control+Space');
			await expect(page.locator('.stanza-editor-completion-label').getByText('description', { exact: true })).toBeVisible();
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('---\ndescription: \n---\nBody');
			await page.keyboard.press('Home');
			await page.keyboard.press('ControlOrMeta+k');
			await page.keyboard.press('ControlOrMeta+i');
			const help = locale === 'en' ? 'Required. Describe when this Skill should be used, in 1 to 1024 characters.' : '必填。用 1 到 1024 个字符描述何时使用此 Skill。';
			await expect(page.getByText(help, { exact: true }).last()).toBeVisible();
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Response code blocks copy safely, insert with undo and open an unsaved file in ${locale}`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			expect(errors).toEqual([]);
			const block = page.locator('.ash-chat-code-block');
			const copy = block.getByRole('button', { name: locale === 'en' ? 'Copy' : '复制', exact: true });
			const insert = block.getByRole('button', { name: locale === 'en' ? 'Insert at cursor' : '插入到光标处', exact: true });
			const apply = block.getByRole('button', { name: locale === 'en' ? 'Apply to editor' : '应用到编辑器', exact: true });
			await expect(apply).toBeVisible();
			const newFile = block.getByRole('button', { name: locale === 'en' ? 'Open in new file' : '在新文件中打开', exact: true });
			await expect(block).toBeVisible();
			await expect(block.locator('img')).toHaveCount(0);
			await copy.focus();
			await copy.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('const code = "<safe>";\nsecond line');
			await expect(copy).toBeFocused();
			await copy.press('ArrowRight');
			await expect(apply).toBeFocused();
			await apply.press('ArrowRight');
			await expect(insert).toBeFocused();
			await insert.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('before const code = "<safe>";\nsecond lineafter');
			await page.keyboard.press('ControlOrMeta+z');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('before after');
			await newFile.click();
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state())).toMatchObject({ file: 'const code = "<safe>";\nsecond line', resource: expect.stringContaining('untitled:') });
			await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
			await expect(block).toHaveCount(0);
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(1);
			expect(errors).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Response code card keeps its editor actions reachable in ${locale}`, async () => {
			const { page } = browserTests;
			const zh = locale === 'zh-CN';
			const source = 'printf "%s\\n" hello';
			await page.goto(`/chatTranscript.html?codeCard&locale=${locale}`);
			await page.evaluate(source => {
				document.querySelector('main')!.style.width = '220px';
				window.ashChatTranscriptIntegration.renderItems([{ id: 'reply', type: 'agentMessage', text: '```bash\n' + source + '\n```', transient: false }]);
			}, source);
			const card = page.locator('.ash-chat-code-block-card');
			const toolbar = card.getByRole('toolbar', { name: zh ? '代码块 1 操作' : 'Code block 1 actions' });
			const more = toolbar.getByRole('button', { name: zh ? '更多操作' : 'More Actions' });
			const copy = toolbar.getByRole('button', { name: zh ? '复制' : 'Copy', exact: true });
			await expect(card.locator('.ash-chat-code-block-language')).toHaveText('Bash');
			await expect(toolbar.getByRole('button')).toHaveCount(2);
			expect((await more.boundingBox())!.x).toBeLessThan((await copy.boundingBox())!.x);
			expect((await more.boundingBox())!.y).toBe((await copy.boundingBox())!.y);
			const icon = card.locator('.ash-chat-code-block-toolbar > .ash-icon');
			const line = card.locator('.stanza-editor-line-text').first();
			expect((await icon.boundingBox())!.x).toBe((await line.boundingBox())!.x);

			await more.focus();
			await more.press('ArrowRight');
			await expect(copy).toBeFocused();
			await copy.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(source);
			await expect(copy.locator('[data-ash-icon-id="check"]')).toBeVisible();
			await expect(copy).toBeFocused();
			await copy.press('ArrowLeft');
			await expect(more).toBeFocused();
			await more.press('ArrowDown');
			const menu = page.getByRole('menu');
			await expect(menu.getByRole('menuitem', { name: zh ? '应用到编辑器' : 'Apply to editor' })).toBeDisabled();
			await expect(menu.getByRole('menuitem', { name: zh ? '插入到光标处' : 'Insert at cursor' })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(menu).toHaveCount(0);
			await expect(more).toBeFocused();
			await expect(copy.locator('[data-ash-icon-id="copy"]')).toBeVisible();
			await more.press('Enter');
			await menu.getByRole('menuitem', { name: zh ? '在新文件中打开' : 'Open in new file' }).click();
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state())).toMatchObject({ file: source, resource: expect.stringContaining('untitled:') });

			const editor = card.locator('.stanza-editor');
			for (const palette of ['light', 'dark', 'hc'] as const) {
				await page.evaluate(value => window.ashChatTranscriptIntegration.setTheme(value), palette);
				const surface = await card.evaluate(element => getComputedStyle(element).backgroundColor);
				await expect(editor).toHaveCSS('background-color', surface);
				await expect(card).toHaveCSS('border-top-width', '1px');
			}
		});
	}

	test('Response code blocks preserve nodes and selections through wrapping and theme updates and stay read-only', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const block = page.locator('.ash-chat-code-block');
		const editor = block.locator('.stanza-editor');
		await editor.click();
		await page.keyboard.press('ControlOrMeta+A');
		await page.keyboard.insertText('must not replace response');
		await expect(editor.locator('.stanza-editor-line-text')).toHaveText(['const code = "<safe>";', 'second line']);
		const selection = await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection);
		const original = await editor.elementHandle();
		await page.evaluate(() => window.ashChatTranscriptIntegration.refresh());
		expect(await editor.evaluate((element, previous) => element === previous, original)).toBe(true);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setWrap(true));
		for (const palette of ['dark', 'light', 'hc'] as const) {
			await page.evaluate(value => window.ashChatTranscriptIntegration.setTheme(value), palette);
			await expect(block).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(block).toHaveCSS('border-top-width', '1px');
		}
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection)).toEqual(selection);
		await block.getByRole('button', { name: 'Copy', exact: true }).focus();
		await expect(block.getByRole('button', { name: 'Copy', exact: true })).toBeFocused();
		await page.evaluate(() => window.ashChatTranscriptIntegration.setReadonly(true));
		await block.getByRole('button', { name: 'Insert at cursor', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().notifications)).toContain('Could not perform the code block action: Error: The active file editor is read-only.');
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('before after');
		await original?.dispose();
	});

	test('Response code blocks cap their viewport while copying the complete long source', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html?codeCard');
		await page.evaluate(() => window.ashChatTranscriptIntegration.setCodeLineHeight(24));
		const code = await page.evaluate(() => window.ashChatTranscriptIntegration.showLongCode());
		const editor = page.locator('.ash-chat-code-block-editor');
		await expect.poll(() => editor.evaluate(element => element.getBoundingClientRect().height)).toBe(496);
		await page.locator('.ash-chat-code-block-card').getByRole('button', { name: 'Copy', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(code);
	});


	for (const locale of ['en', 'zh-CN']) {
		test(`agentHost tool progress retains keyboard focus, expansion and safe content in ${locale}`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(() => window.ashChatTranscriptIntegration.showTool());
			const tool = page.locator('.ash-chat-tool-invocation');
			const summary = tool.locator(':scope > summary');
			await expect(tool).not.toHaveAttribute('open');
			await expect(summary).toHaveText(locale === 'en' ? 'Run echo "<safe>" · Awaiting result' : '运行 echo "<safe>" · 等待结果');
			await summary.focus();
			await summary.press('Enter');
			await expect(tool).toHaveAttribute('open', '');
			const original = await tool.elementHandle();
			await page.evaluate(() => window.ashChatTranscriptIntegration.updateTool(false));
			expect(await tool.evaluate((element, previous) => element === previous, original)).toBe(true);
			await expect(summary).toBeFocused();
			await expect(tool).toContainText('/remote/project');
			await expect(tool).toContainText('<img src=x onerror=alert(1)>');
			await expect(tool).toContainText('warning');
			await expect(tool.locator('img, script')).toHaveCount(0);
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.openAccessibleView(false))).toBe(true);
			const accessibleText = page.locator('.ash-accessible-view-content');
			await expect(accessibleText).toHaveValue(/<img src=x onerror=alert\(1\)>/);
			await expect(accessibleText).toHaveAttribute('readonly', '');
			await page.evaluate(() => window.ashChatTranscriptIntegration.updateTool(true));
			await expect(accessibleText).toHaveValue(/Denied <script>/);
			await page.keyboard.press('Escape');
			await expect(accessibleText).toHaveCount(0);
			await expect(summary).toBeFocused();
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.openAccessibleView(true))).toBe(true);
			await expect(accessibleText).toHaveValue(locale === 'en' ? /tool summary/ : /工具摘要/);
			await page.keyboard.press('Escape');
			await expect(accessibleText).toHaveCount(0);
			await expect(summary).toHaveText(locale === 'en' ? 'Run echo "<safe>" · Failed' : '运行 echo "<safe>" · 失败');
			await expect(summary).toBeFocused();
			await expect(tool).toHaveAttribute('open', '');
			for (const palette of ['dark', 'light', 'hc'] as const) {
				await page.evaluate(value => window.ashChatTranscriptIntegration.setTheme(value), palette);
				await expect(summary).toHaveCSS('outline-style', 'solid');
				expect(await summary.evaluate(element => getComputedStyle(element).outlineColor === getComputedStyle(element).color)).toBe(false);
			}
			await page.evaluate(() => { document.querySelector<HTMLElement>('main')!.style.width = '180px'; });
			expect(await tool.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			const copyCommand = tool.getByRole('button', { name: locale === 'en' ? 'Copy command and arguments' : '复制命令与参数', exact: true });
			const copyLabel = copyCommand.locator('.ash-button-label');
			await expect(copyCommand).toBeVisible();
			expect(await copyLabel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await summary.press('Space');
			await expect(tool).not.toHaveAttribute('open');
			await summary.press('Space');
			await expect(tool).toHaveAttribute('open', '');
			await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
			await expect(tool).toHaveCount(0);
			await page.evaluate(() => window.ashChatTranscriptIntegration.dispose());
			await original?.dispose();
			expect(errors).toEqual([]);
		});
	}


	test('streaming Markdown coalesces short active-row appends and supersedes them on correction or removal', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const result = await page.evaluate(async () => {
			const fixture = window.ashChatTranscriptIntegration;
			const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			const history = { id: 'history', type: 'agentMessage', text: 'Earlier reply.', transient: false } as const;
			const reply = { id: 'stream', type: 'agentMessage', text: 'Read [this](https://example.com).\n\nFirst.', transient: true } as const;
			const row = () => document.querySelector('[data-item-id="stream"]');
			const render = (text: string, transient: boolean) => fixture.renderItems([history, { ...reply, text, transient }]);
			const append = (previousText: string, text: string) => fixture.queueStreamingResponse({ previousText, item: { ...reply, text } });
			render(reply.text, true);
			const firstWasSynchronous = row()?.textContent?.includes('First.') === true;
			const earlier = document.querySelector('[data-item-id="history"]');
			const link = row()!.querySelector('a')!;
			link.focus();
			const selection = window.getSelection()!;
			selection.setBaseAndExtent(link.firstChild!, 4, link.firstChild!, 0);
			const next = reply.text + ' Next.';
			const latest = next + ' Latest.';
			const queued = [append(reply.text, next), append(next, latest), append(reply.text, latest + ' Stale.')];
			const stayedQueued = !row()?.textContent?.includes('Next.');
			await frame();
			const displayed = row()?.textContent?.includes('Latest.') && !row()?.textContent?.includes('Stale.');
			const retained = earlier === document.querySelector('[data-item-id="history"]') && link === row()?.querySelector('a');
			const interaction = { focused: document.activeElement === link, selection: selection.toString() };
			append(latest, latest + ' Discarded.');
			render(reply.text + ' Corrected.', false);
			await frame();
			const corrected = row()?.textContent?.includes('Corrected.') && !row()?.textContent?.includes('Discarded.');
			render(reply.text, true);
			append(reply.text, next);
			fixture.setTranscriptVisible(false);
			await frame();
			const stayedHidden = !row()?.textContent?.includes('Next.');
			fixture.setTranscriptVisible(true);
			await frame();
			const shown = row()?.textContent?.includes('Next.') === true;
			append(next, latest);
			fixture.remove();
			await frame();
			return { firstWasSynchronous, queued, stayedQueued, displayed, retained, interaction, corrected, stayedHidden, shown, removed: row() === null };
		});
		expect(result).toEqual({ firstWasSynchronous: true, queued: [true, true, false], stayedQueued: true, displayed: true, retained: true, interaction: { focused: true, selection: 'this' }, corrected: true, stayedHidden: true, shown: true, removed: true });
	});

	test('streaming Markdown retains completed text, one code model, selection and focus through completion', async function () {
		const { page } = browserTests;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/chatTranscript.html');
		const first = 'Read this paragraph.\n\n```typescript\nconst first = 1;';
		await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value, false), first);
		const article = page.locator('[data-item-id="stream"]');
		const paragraph = article.locator('p').first();
		const editor = article.locator('.ash-chat-code-block .stanza-editor');
		const original = await editor.elementHandle();
		const paragraphNode = await paragraph.elementHandle();
		await editor.click();
		await page.keyboard.press('ControlOrMeta+A');
		const selection = await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection);
		await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value, false), `${first}\nconst second = 2;`);
		expect(await editor.evaluate((element, previous) => element === previous, original)).toBe(true);
		await expect(editor.locator('.stanza-editor-input')).toBeFocused();
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().selection)).toEqual(selection);
		const complete = `${first}\nconst second = 2;\n\x60\x60\x60\n\nDone.`;
		await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value, true), complete);
		expect(await editor.evaluate((element, previous) => element === previous, original)).toBe(true);
		expect(await paragraph.evaluate((element, previous) => element === previous, paragraphNode)).toBe(true);
		await expect(editor.locator('.stanza-editor-input')).toBeFocused();
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(2);
		await article.getByRole('button', { name: 'Copy', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('const first = 1;\nconst second = 2;');
		await paragraph.evaluate(element => { const selection = window.getSelection()!; selection.setBaseAndExtent(element.firstChild!, 5, element.firstChild!, 9); });
		await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value, true), `${complete} More.`);
		expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('this');
		await page.evaluate(() => window.ashChatTranscriptIntegration.stream('Rewritten reply.', true));
		await expect(article.locator('.ash-chat-code-block')).toHaveCount(0);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(1);
		await original?.dispose();
		await paragraphNode?.dispose();
		expect(errors).toEqual([]);
	});

	test('code blocks use the shared highlighting provider across theme changes and release their models', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions');
		await page.evaluate(() => window.ashChatTranscriptIntegration.stream('```ts\nconst value = 42;\n```', false));
		const tokens = () => page.evaluate(() => window.ashChatTranscriptIntegration.codeTokenCount());
		await expect.poll(tokens).toBeGreaterThan(0);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTheme('light'));
		await expect.poll(tokens).toBeGreaterThan(0);
		await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().codeModelCount)).toBe(0);
	});

	test('streaming code updates append without replacing the prefix and reset corrections', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const values = ['initial 中文', 'initial 中文 😀', 'initial 中文 😀\nnext line', 'corrected', 'co', 'co appended'];
		const result = await page.evaluate(values => window.ashChatTranscriptIntegration.inspectCodeUpdates(values), values);
		expect(result.sameModel).toBe(true);
		expect(result.canUndo).toBe(false);
		expect(result.updates.map(update => update.text)).toEqual(values);
		expect(result.updates.map(update => update.reason)).toEqual(['edit', 'edit', 'edit', 'reset', 'reset', 'edit']);
		expect(result.updates.map(update => update.replacedCharacters)).toEqual([0, 0, 0, values[2].length, values[3].length, 0]);
		await page.locator('.ash-chat-code-block').getByRole('button', { name: 'Copy', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(values.at(-1));
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(false));
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().codeModelCount)).toBe(0);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(1);
		for (let iteration = 0; iteration < 5; iteration++) {
			await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().codeModelCount)).toBe(1);
			await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(false));
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(1);
		}
		await page.evaluate(() => window.ashChatTranscriptIntegration.stream('```typescript\nHidden update 😀', false));
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
		await page.locator('.ash-chat-code-block').getByRole('button', { name: 'Copy', exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('Hidden update 😀');
		await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(1);
	});

	test('streaming code updates preserve EOL detection, normalized model text and original copied source', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const cases = [
			{ source: '', text: '', eol: '\n' },
			{ source: 'first\r\nsecond', text: 'first\r\nsecond', eol: '\r\n' },
			{ source: 'first\r\nsecond\r\nthird\nfourth', text: 'first\r\nsecond\r\nthird\r\nfourth', eol: '\r\n' },
			{ source: 'first\nsecond\nthird\nfourth', text: 'first\nsecond\nthird\nfourth', eol: '\n' },
			{ source: '', text: '', eol: '\n' },
			{ source: 'first\r\nsecond', text: 'first\r\nsecond', eol: '\r\n' },
			{ source: 'first\nsecond', text: 'first\nsecond', eol: '\n' },
			{ source: 'first\nsecond\nthird', text: 'first\nsecond\nthird', eol: '\n' },
		];
		const count = await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount);
		const result = await page.evaluate(values => window.ashChatTranscriptIntegration.inspectRawCodeUpdates(values), cases.map(value => value.source));
		expect(result.snapshots).toEqual(cases.map(value => ({ text: value.text, eol: value.eol, copied: value.source })));
		expect(result.released).toBe(true);
		expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(count);
	});

	test('streaming Markdown large tails preserve complete content through corrections', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		for (const kind of ['hugeParagraph', 'mathCandidates', 'largeList', 'largeTable'] as const) {
			const source = await page.evaluate(kind => window.ashChatTranscriptIntegration.markdownWorkload(kind), kind);
			const step = Math.ceil(source.length / 16);
			for (let end = step; end < source.length; end += step) {
				const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, false), source.slice(0, end));
				expect(state.actual, `${kind} prefix ${end}`).toBe(state.expected);
			}
			for (const value of [source, source.replace(/bold/gu, 'corrected'), source.slice(0, step), 'Replaced.', '']) {
				const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, true), value);
				expect(state.actual, kind).toBe(state.expected);
			}
		}
	});

	test('streaming Markdown large paragraphs preserve inline semantics through corrections', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const prose = 'Streaming **Markdown** with [a link](https://example.com) and `inline code`. 中文内容保持完整。 '.repeat(96);
		const source = prose + String.raw`\$escaped\$ \\(escaped\\) $x$ \(y\)` + '\n\nFinal visible marker.';
		for (let end = 512; end < source.length; end += 512) {
			const value = source.slice(0, end);
			const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, false), value);
			expect(state.actual, `prefix ${end}`).toBe(state.expected);
		}
		for (const value of [source, source.replace(/Markdown/gu, 'corrected'), 'Replaced.', '']) {
			const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, true), value);
			expect(state.actual).toBe(state.expected);
		}
	});

	test('streaming Markdown checkpoints retain stable children and reparse changed structure', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		for (const [kind, rows] of [['hugeParagraph'], ['largeList', 32], ['largeList'], ['priceList'], ['listAfterCode'], ['largeTable']] as const) {
			const label = rows ? `${kind} at ${rows} items` : kind;
			const result = await page.evaluate(async ({ kind, rows }) => {
				const fixture = window.ashChatTranscriptIntegration;
				const root = () => document.querySelector('[data-item-id="stream"] .ash-chat-markdown-part')!;
				const source = fixture.markdownWorkload(kind);
				const body = source.slice(0, source.lastIndexOf('\n\n'));
				const prefix = rows ? body.split('\n', rows).join('\n') : body;
				const shape = kind === 'listAfterCode' || kind === 'priceList' ? 'largeList' : kind;
				const [selector, addition, structuralChange] = {
					hugeParagraph: ['strong', ' New **tail**.', '\n---'],
					largeList: ['li', '\n- New item.', '\n\n- Loose item.'],
					largeTable: ['tbody tr', '\n| New | **cell** | Tail |', '\nA row | without | a leading pipe'],
				}[shape];
				fixture.remove();
				await fixture.compareStreamingMarkdown(prefix, false);
				const stable = root().querySelector(selector);
				const appended = prefix + addition;
				const afterAppend = await fixture.compareStreamingMarkdown(appended, false);
				const retained = stable !== null && root().querySelector(selector) === stable;
				const afterCompletion = await fixture.compareStreamingMarkdown(appended + '\n \t\nA new final paragraph.', true);
				const retainedOnCompletion = stable !== null && root().querySelector(selector) === stable;
				fixture.remove();
				await fixture.compareStreamingMarkdown(appended, false);
				const afterStructure = await fixture.compareStreamingMarkdown(appended + structuralChange, false);
				const corrected = appended.replace(shape === 'hugeParagraph' ? 'Markdown' : shape === 'largeList' ? 'Item 0' : 'Row 0', 'Corrected');
				const afterCorrection = await fixture.compareStreamingMarkdown(corrected, true);
				return { retained, retainedOnCompletion, afterAppend, afterCompletion, afterStructure, afterCorrection };
			}, { kind, rows });
			expect(result.retained, label).toBe(true);
			expect(result.retainedOnCompletion, `${label} completion`).toBe(true);
			expect(result.afterAppend.actual, `${label} append`).toBe(result.afterAppend.expected);
			expect(result.afterCompletion.actual, `${label} completion`).toBe(result.afterCompletion.expected);
			expect(result.afterStructure.actual, `${label} structure change`).toBe(result.afterStructure.expected);
			expect(result.afterCorrection.actual, `${label} correction`).toBe(result.afterCorrection.expected);
			expect(result.afterCorrection.actual).toContain('Corrected');
		}
	});

	test('streaming Markdown resolves a final reference definition in committed list items', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const result = await page.evaluate(async () => {
			const fixture = window.ashChatTranscriptIntegration;
			const source = fixture.markdownWorkload('largeList').split('\n\n')[0].replace('Item 0:', 'Item 0: [reference][target]');
			await fixture.compareStreamingMarkdown(source, false);
			return fixture.compareStreamingMarkdown(source + '\n\n[target]: https://example.org/target\n\nDone.', true);
		});
		expect(result.actual).toBe(result.expected);
		expect(result.actual).toContain('href="https://example.org/target"');
	});

	test('streaming Markdown fences, lists and corrections match a complete render at every boundary', async function () {
		const { page } = browserTests;

		await page.goto('/chatTranscript.html');
		const sources = [
			'Before.\n\n```typescript\nconst value = "中文 😀";\nconst next = 2;\n```\n\nAfter.',
			'````typescript\nconst x = 1;\n```\nkeep\n````\n\nAfter.',
			'```ts\nx\n```oops\n```\nTail.',
			'~~~js\nconst a = 1;\n~~~~\nTail.',
			'   ```typescript\n    x\n   ```\n\nTail.',
			'Before.\n\n- item\n  ```ts\n  code\n  ```\n\nTail.',
			'Before.\n\n    indented\n\n    continued\n\nTail.',
			'```math\nx^2\n```\n\nTail.',
			'- [ ] first\n- [x] second\n\nTail.',
		];
		for (const source of sources) {
			await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
			for (let end = 1; end <= source.length; end++) {
				const value = source.slice(0, end);
				const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, false), value);
				expect(state.actual, `prefix ${end}: ${value}`).toBe(state.expected);
			}
			for (const value of [source, `Inserted.\n\n${source}`, source.replace(/const|item|indented|first/u, 'corrected'), 'Replaced.', '']) {
				const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, true), value);
				expect(state.actual, `correction: ${value}`).toBe(state.expected);
			}
		}
		for (const value of ['    first\n\nOutside.', '    first\n\n    continued.', '- first\n\nOutside.', '- first\n\n  ```ts\n  continued\n  ```']) {
			const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, true), value);
			expect(state.actual, `merge correction: ${value}`).toBe(state.expected);
		}
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`streaming Markdown large tail jobs retain selection and focus and retire hidden work in ${locale}`, async function () {
			const { page } = browserTests;

			await page.goto(`/chatTranscript.html?locale=${locale}`);
			const prefix = 'Read **stable** [Open](https://example.com) &lt;literal&gt; content. '.repeat(128);
			await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value + 'initial', false), prefix);
			const article = page.locator('[data-item-id="stream"]');
			await expect(article).toContainText('initial');
			const strong = article.locator('strong').first();
			const retained = await strong.elementHandle();
			const link = article.locator('a').first();
			await strong.evaluate(element => window.getSelection()!.setBaseAndExtent(element.firstChild!, 6, element.firstChild!, 1));
			await link.focus();
			await page.evaluate(prefix => {
				let appended = prefix + 'initial';
				for (let index = 0; index < 8; index++) {
					appended += ` terminal ${index}`;
					window.ashChatTranscriptIntegration.stream(appended, index === 7);
				}
			}, prefix);
			await expect(article).toContainText('terminal 7');
			expect(await strong.evaluate((element, old) => element === old, retained)).toBe(true);
			expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('table');
			await expect(link).toBeFocused();
			await page.evaluate(prefix => {
				window.ashChatTranscriptIntegration.stream(prefix + 'hidden final', true);
				window.ashChatTranscriptIntegration.setTranscriptVisible(false);
			}, prefix);
			await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
			await expect(article).not.toContainText('hidden final');
			await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
			await expect(article).toContainText('hidden final');
			await page.evaluate(prefix => {
				window.ashChatTranscriptIntegration.stream(prefix + 'retired', true);
				window.ashChatTranscriptIntegration.remove();
			}, prefix);
			await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
			await expect(page.locator('[data-item-id="stream"]')).toHaveCount(0);
			await retained?.dispose();
		});

		test(`streaming Markdown corrections preserve backward selection, toolbar focus and hidden code in ${locale}`, async function () {
			const { page } = browserTests;

			await page.goto(`/chatTranscript.html?locale=${locale}`);
			const source = 'Read this paragraph.\n\n```typescript\nconst first = 1;\n```\n\nTail.';
			await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value, true), source);
			const article = page.locator('[data-item-id="stream"]');
			const paragraph = article.locator('p').first();
			const node = await paragraph.elementHandle();
			await paragraph.evaluate(element => { window.getSelection()!.setBaseAndExtent(element.firstChild!, 9, element.firstChild!, 5); });
			await page.evaluate(value => window.ashChatTranscriptIntegration.stream('Inserted.\n\n' + value, true), source);
			expect(await article.locator('p').nth(1).evaluate((element, old) => element === old, node)).toBe(true);
			expect(await page.evaluate(() => { const selection = window.getSelection()!; return [selection.toString(), selection.anchorOffset, selection.focusOffset]; })).toEqual(['this', 9, 5]);
			const copy = article.getByRole('button', { name: locale === 'en' ? 'Copy' : '复制', exact: true });
			await copy.focus();
			const revised = source.replace('const first = 1;', 'const corrected = 2;');
			await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value, false), revised);
			await expect(copy).toBeFocused();
			await page.keyboard.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('const corrected = 2;');
			await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(false));
			await page.evaluate(value => window.ashChatTranscriptIntegration.stream(value.replace('2;', '3;') + '\n\nDone.', true), revised);
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().codeModelCount)).toBe(0);
			await page.evaluate(() => window.ashChatTranscriptIntegration.setTranscriptVisible(true));
			await copy.focus();
			await page.keyboard.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('const corrected = 3;');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(2);
			await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().editorCount)).toBe(1);
			await node?.dispose();
		});
	}

	for (const theme of ['dark', 'light', 'hc', 'hcLight'] as const) {
		test(`streaming Markdown block layout matches a complete render in ${theme}`, async function () {
			const { page } = browserTests;

			await page.goto('/chatTranscript.html');
			await page.evaluate(theme => window.ashChatTranscriptIntegration.setTheme(theme), theme);
			const source = '# Heading\n\nFirst paragraph with **bold** text.\n\n> Quoted text.\n\n- one\n- two\n\n| Column | Value |\n| --- | --- |\n| a | b |\n\nLast paragraph.';
			for (const value of [source.slice(0, 76), source, `Inserted.\n\n${source}`]) {
				const state = await page.evaluate(value => window.ashChatTranscriptIntegration.compareStreamingMarkdown(value, true, true), value);
				expect(state.actual).toBe(state.expected);
				expect(state.layoutError, JSON.stringify(state.layout)).toBeLessThan(1);
			}
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Skill YAML editing shows precise draft diagnostics, repairs them and completes the directory name in ${locale}`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/chatTranscript.html?prompt=1&locale=${locale}`);
			const invalid = '---\nname: review\ndescription: [one, two]\nmetadata:\n  owner: [editor]\nmodel: unknown\n---';
			await page.evaluate(value => window.ashChatTranscriptIntegration.setFile(value, 3, 15), invalid);
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.diagnostics().map(marker => marker.code))).toEqual(['textField', 'metadataShape', 'unknownField']);
			const editor = page.locator('section[aria-label="File editor"] .stanza-editor');
			await editor.locator('.stanza-editor-input').focus();
			await page.keyboard.press('ControlOrMeta+k');
			await page.keyboard.press('ControlOrMeta+i');
			await expect(page.getByText(locale === 'en' ? 'The Skill field description requires a text value.' : 'Skill 字段 description 需要文本值。', { exact: true }).last()).toBeVisible();
			await page.keyboard.press('Escape');
			await page.evaluate(() => window.ashChatTranscriptIntegration.setFile('---\n"name": review\ndescription: >-\n  Review changes.\nmetadata: { owner: editor }\n---', 2, 3));
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.diagnostics())).toEqual([]);
			await page.evaluate(() => window.ashChatTranscriptIntegration.setFile('---\nname: re\ndescription: Review\n---', 2, 9));
			await editor.locator('.stanza-editor-input').focus();
			await page.keyboard.press('Control+Space');
			await expect(page.locator('.stanza-editor-completion-label').getByText('review', { exact: true })).toBeVisible();
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('---\nname: review\ndescription: Review\n---');
			await page.evaluate(() => window.ashChatTranscriptIntegration.setFile('---\nname: review\ndescription: Review\nallowed-tools: re\n---', 4, 18));
			await editor.locator('.stanza-editor-input').focus();
			await page.keyboard.press('Control+Space');
			await expect(page.locator('.stanza-editor-completion-label').getByText('read_file', { exact: true })).toBeVisible();
			await expect(page.locator('.stanza-editor-completion-label').getByText('internal_tool', { exact: true })).toHaveCount(0);
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('---\nname: review\ndescription: Review\nallowed-tools: read_file\n---');
			expect(errors).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Skill reference commands resolve nested files with their original authority and readonly model in ${locale}`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/chatTranscript.html?prompt=1&locale=${locale}`);
			await page.evaluate(() => window.ashChatTranscriptIntegration.openSkill());
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().resource)).toContain('/review/SKILL.md');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.referenceReady(5, 11))).toBe(true);
			await page.evaluate(() => window.ashChatTranscriptIntegration.openReference(5, 11));
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('Reference guide.\n\n[Next](nested/checks.md)');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().resource)).toContain('/review/references/guide.md');
			await page.keyboard.insertText('must not edit');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('Reference guide.\n\n[Next](nested/checks.md)');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.referenceReady(3, 10))).toBe(true);
			await page.evaluate(() => window.ashChatTranscriptIntegration.openReference(3, 10));
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe('Nested reference.');
			expect(await page.evaluate(() => window.ashChatTranscriptIntegration.skillRequests())).toEqual(['SKILL.md', 'references/guide.md', 'references/nested/checks.md'].map(path => [{ id: { source: 'user:review', name: 'review' }, version: { type: 'pinnedDigest', digest: `sha256:${'a'.repeat(64)}` } }, path, 'reference-session']));
			expect(errors).toEqual([]);
		});
	}

	test('published files expose a keyboard menu in the reply footer', async function () {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?locale=zh-CN');
		await page.evaluate(() => window.ashChatTranscriptIntegration.showPublishedFiles(1));
		const footer = page.locator('.ash-chat-message-actions');
		const single = footer.getByRole('button', { name: '打开 report.md' });
		await expect(single).toBeVisible();
		await single.focus();
		await page.evaluate(() => window.ashChatTranscriptIntegration.showPublishedFiles(2));
		const multiple = footer.getByRole('button', { name: '2 个文件' });
		await expect(multiple).toBeFocused();
		await page.keyboard.press('Space');
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem', { name: 'report.md' })).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(menu.getByRole('menuitem', { name: 'chart.html' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(menu).toHaveCount(0);
		await expect(multiple).toBeFocused();
		await expect(multiple).toHaveAttribute('aria-expanded', 'false');
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`MCP resources retain exact bytes, readonly editors and safe keyboard disclosure in ${locale}`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(() => window.ashChatTranscriptIntegration.showArtifacts(false));
			const tool = page.locator('.ash-chat-tool-invocation');
			await tool.locator(':scope > summary').click();
			const rows = tool.locator('.ash-chat-resources details');
			await expect(rows).toHaveCount(3);
			const textRow = rows.nth(0);
			const jsonRow = rows.nth(1);
			await textRow.locator('summary').focus();
			await page.keyboard.press('Enter');
			await expect(textRow).toHaveAttribute('open', '');
			await expect(textRow.locator('pre')).toContainText('<script>window.compromised = true</script>');
			await expect(tool.locator('script,img')).toHaveCount(0);
			const open = textRow.getByRole('button', { name: locale === 'en' ? 'Open report.md' : '打开 report.md', exact: true });
			await expect(open).toHaveText('report.md');
			const copy = locale === 'en' ? 'Copy content' : '复制内容';
			await textRow.getByRole('button', { name: copy }).click();
			const raw = '<script>window.compromised = true</script>\r\n中文';
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(raw);
			await textRow.locator('summary').focus();
			await page.keyboard.press('Tab');
			await expect(open).toBeFocused();
			await expect(open).toHaveCSS('outline-style', 'solid');
			await page.keyboard.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().resource)).toMatch(/^chat-response-resource:/u);
			const resource = await page.evaluate(() => window.ashChatTranscriptIntegration.state().resource);
			expect(await page.evaluate(uri => window.ashChatTranscriptIntegration.readResource(uri), resource)).toEqual([...new TextEncoder().encode(raw)]);
			const editor = page.locator('section[aria-label="File editor"] .stanza-editor');
			await editor.locator('.stanza-editor-input').focus();
			await page.keyboard.press('ControlOrMeta+A');
			await page.keyboard.insertText('should not edit');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().file)).toBe(raw);
			await jsonRow.locator('summary').click();
			const original = await jsonRow.elementHandle();
			await jsonRow.getByRole('button', { name: copy }).focus();
			await page.keyboard.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('{"amount":1.0,"text":"<img src=x onerror=alert(1)>"}');
			await page.evaluate(() => window.ashChatTranscriptIntegration.showArtifacts(true));
			expect(await jsonRow.evaluate((element, previous) => element === previous, original)).toBe(true);
			await expect(jsonRow.getByRole('button', { name: copy })).toBeFocused();
			await expect(rows.nth(0).locator('summary')).toHaveText(locale === 'en' ? 'Resource: file:///untrusted/report.md' : '资源：file:///untrusted/report.md');
			await rows.nth(0).locator('summary').click();
			await expect(rows.nth(0)).toContainText(locale === 'en' ? 'Truncated content' : '内容已截断');
			await page.keyboard.press('Tab');
			await jsonRow.getByRole('button', { name: copy }).focus();
			for (const palette of ['dark', 'light', 'hc'] as const) {
				await page.evaluate(value => window.ashChatTranscriptIntegration.setTheme(value), palette);
				await expect(jsonRow).toHaveCSS('border-left-width', '1px');
				await expect(jsonRow.getByRole('button', { name: copy })).toHaveCSS('outline-style', 'solid');
			}
			await page.evaluate(() => window.ashChatTranscriptIntegration.remove());
			await expect(rows).toHaveCount(0);
			expect(await page.evaluate(async uri => { try { await window.ashChatTranscriptIntegration.readResource(uri); return false; } catch { return true; } }, resource)).toBe(true);
			await original?.dispose();
			expect(errors).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Cowork reopens the original immutable terminal preview from its persisted draft in ${locale}`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/chatTranscript.html?locale=${locale}`);
			await page.evaluate(() => window.ashChatTranscriptIntegration.showChatApp(false, true));
			await page.evaluate(() => window.ashChatTranscriptIntegration.addTerminalContext());
			const context = { id: 'terminal:saved', kind: 'terminal', name: 'Terminal: saved', content: 'Saved terminal context', resource: 'internal://terminal?id=saved', terminalSnapshot: { text: 'Saved <script>unsafe()</script>\nTerminal output', columns: 80 }, reference: { start: 0, end: 15 } };
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.persistedChatDraft())).toEqual({ text: 'Terminal: saved ', contexts: [context] });
			await page.evaluate(() => window.ashChatTranscriptIntegration.showChatApp(false, true));
			const chat = page.locator('#app-chat');
			const preview = chat.getByRole('button', { name: locale === 'en' ? 'Preview terminal snapshot' : '预览终端快照', exact: true });
			await expect(preview).toBeVisible();
			await preview.click();
			const input = page.getByRole('textbox', { name: locale === 'en' ? 'Saved terminal output (read only)' : '已保存的终端输出（只读）', exact: true });
			await expect(input).toHaveAttribute('readonly', '');
			await expect(page.locator('.ash-chat-terminal-preview-screen .xterm')).toBeVisible();
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.persistedChatDraft())).toEqual({ text: 'Terminal: saved ', contexts: [context] });
			await chat.getByRole('button', { name: locale === 'en' ? 'Remove Terminal: saved' : '移除 Terminal: saved', exact: true }).click();
			await expect(page.locator('.ash-chat-terminal-preview-screen')).toHaveCount(0);
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.persistedChatDraft())).toBeUndefined();
			expect(errors).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		for (const cowork of [false, true]) {
			test(`${cowork ? 'Cowork' : 'Chat'} accepted context is inspectable without execution and preserves keyboard focus in ${locale}`, async function () {
				const { page } = browserTests;

				await page.goto(`/chatTranscript.html?locale=${locale}`);
				const text = '<img src=x onerror=alert(1)>\nExact accepted text 汉字\n' + 'unbroken'.repeat(60);
				await page.evaluate(({ text, cowork }) => window.ashChatTranscriptIntegration.showAcceptedContext(text, cowork), { text, cowork });
				const context = page.locator('.ash-chat-context');
				const summary = context.locator('summary'); const body = context.locator('pre');
				await expect(body).toBeHidden(); await summary.focus(); await summary.press('Enter');
				await expect(body).toBeVisible(); await expect(body).toHaveText(text); await expect(context.locator('img')).toHaveCount(0);
				await summary.press('Tab'); await expect(body).toBeFocused();
				await page.evaluate(() => window.ashChatTranscriptIntegration.updateAcceptedContext('Revised exact body 汉字'));
				await expect(body).toBeFocused(); await expect(body).toHaveText('Revised exact body 汉字');
				for (const theme of ['dark', 'light', 'hc'] as const) {
					await page.evaluate(theme => { window.ashChatTranscriptIntegration.setTheme(theme); document.querySelector<HTMLElement>('.ash-chat-context')!.closest('main')!.style.width = '220px'; }, theme);
					await expect(body).toBeFocused();
					expect(await body.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
					expect(await body.evaluate(node => getComputedStyle(node).outlineStyle)).toBe('solid');
				}
				expect(await page.evaluate(() => window.ashChatTranscriptIntegration.chatMessages().length)).toBe(0);
				await summary.focus(); await summary.press('Space'); await expect(body).toBeHidden();
				await expect(summary).toBeFocused();
			});
		}
	}

	for (const cowork of [false, true]) {
		for (const locale of ['en', 'zh-CN']) {
			test(`message copy uses exact current source and owns asynchronous feedback (${cowork ? 'Cowork' : 'Chat'}, ${locale})`, async function () {
				const { page } = browserTests;

				await page.goto(`/chatTranscript.html?locale=${locale}`);
				const text = '**Hello** 汉字\n\n[link](https://example.com)\n\n<unsafe>raw source</unsafe>';
				await page.evaluate(({ text, cowork }) => window.ashChatTranscriptIntegration.showCopiedMessage(text, cowork), { text, cowork });
				const row = page.locator('[data-item-id="copy-response"]');
				await expect(row).toHaveAccessibleName('Ash');
				await expect(row.getByText('Ash', { exact: true })).toHaveCount(0);
				const footer = row.getByRole('toolbar', { name: locale === 'zh-CN' ? '回复操作' : 'Response actions', exact: true });
				const button = footer.getByRole('button', { name: locale === 'zh-CN' ? '复制消息' : 'Copy message', exact: true });
				await expect(button).toHaveText('', { useInnerText: true });
				await expect(row.getByRole('button', { name: locale === 'zh-CN' ? '朗读' : 'Read aloud', exact: true })).toHaveCount(0);
				for (const theme of ['dark', 'light', 'hc'] as const) {
					await page.evaluate(theme => { window.ashChatTranscriptIntegration.setTheme(theme); document.querySelector<HTMLElement>('[data-item-id="copy-response"]')!.closest('main')!.style.width = '220px'; }, theme);
					await button.focus(); await page.keyboard.press('Enter');
					await expect(row.locator('.ash-chat-message-copy-status')).toBeEmpty();
					await expect(button.locator('[data-ash-icon-id="check"]')).toBeVisible();
					await expect(button).toBeFocused();
					expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(text);
					expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
				}
				await page.evaluate(() => window.ashChatTranscriptIntegration.holdClipboard());
				await button.focus(); await page.keyboard.press('Space'); await expect(button).toHaveAttribute('aria-busy', 'true'); await expect(button).toBeFocused();
				await page.evaluate(() => window.ashChatTranscriptIntegration.updateCopiedMessage('A corrected response'));
				await page.evaluate(() => window.ashChatTranscriptIntegration.releaseClipboard());
				await expect(row.locator('.ash-chat-message-copy-status')).toHaveText('');
				expect(await page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(text);
				await row.getByRole('button', { name: locale === 'zh-CN' ? '复制消息' : 'Copy message', exact: true }).click();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('A corrected response');
				await page.evaluate(() => window.ashChatTranscriptIntegration.holdClipboard(true));
				await row.getByRole('button', { name: locale === 'zh-CN' ? '复制消息' : 'Copy message', exact: true }).click();
				await page.evaluate(() => window.ashChatTranscriptIntegration.releaseClipboard());
				await expect(row.locator('.ash-chat-message-copy-status')).toContainText(locale === 'zh-CN' ? '无法复制消息' : 'Could not copy message');
				await expect(button).not.toHaveAttribute('aria-busy');
				await page.evaluate(() => window.ashChatTranscriptIntegration.holdClipboard());
				await button.press('Enter');
				await expect(row.locator('.ash-chat-message-copy-status')).toBeEmpty();
				await expect(button).toHaveAttribute('aria-busy', 'true');
				await page.evaluate(() => window.ashChatTranscriptIntegration.releaseClipboard());
				await expect(button.locator('[data-ash-icon-id="check"]')).toBeVisible();
				await expect(button).not.toHaveAttribute('aria-busy');
				await expect(button).toBeFocused();
				await page.evaluate(() => window.ashChatTranscriptIntegration.clearCopiedMessage());
				await expect(row).toHaveCount(0);
			});
		}
	}

	for (const cowork of [false, true]) {
		for (const locale of ['en', 'zh-CN']) {
			test(`Desktop response read aloud follows the Speech extension and row cancellation (${cowork ? 'Cowork' : 'Chat'}, ${locale})`, async function () {
				const { page } = browserTests;

				const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
				await page.goto(`/chatTranscript.html?locale=${locale}`);
				await page.evaluate(({ cowork }) => window.ashChatTranscriptIntegration.showReadAloudMessage('**Hello** 世界', cowork), { cowork });
				const row = page.locator('[data-item-id="copy-response"]');
				const footer = row.getByRole('toolbar', { name: locale === 'zh-CN' ? '回复操作' : 'Response actions', exact: true });
				const copy = footer.getByRole('button', { name: locale === 'zh-CN' ? '复制消息' : 'Copy message', exact: true });
				const read = () => footer.getByRole('button', { name: locale === 'zh-CN' ? '朗读' : 'Read aloud', exact: true });
				const stop = () => footer.getByRole('button', { name: locale === 'zh-CN' ? '停止朗读' : 'Stop reading aloud', exact: true });
				let count = 0;
				for (const theme of ['dark', 'light', 'hc'] as const) {
					await page.evaluate(theme => { window.ashChatTranscriptIntegration.setTheme(theme); document.querySelector<HTMLElement>('[data-item-id="copy-response"]')!.closest('main')!.style.width = '220px'; }, theme);
					await expect(footer.getByRole('button').first()).toHaveAccessibleName(locale === 'zh-CN' ? '复制消息' : 'Copy message');
					await copy.focus();
					await page.keyboard.press('ArrowRight');
					await expect(read()).toBeFocused();
					await page.keyboard.press('Enter'); await expect(stop()).toBeFocused();
					await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
					expect(await page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.at(-1))).toBe('Hello 世界');
					expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
					await page.evaluate(() => window.ashChatTranscriptIntegration.finishReadAloud());
					await expect(read()).toBeFocused();
					await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
				}
				await page.evaluate(() => window.ashChatTranscriptIntegration.updateCopiedMessage('Still streaming', true));
				await expect(read()).toBeDisabled();
				await page.evaluate(() => window.ashChatTranscriptIntegration.updateCopiedMessage('Completed reply'));
				await read().click(); await expect(stop()).toBeVisible();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
				await stop().click(); await expect(read()).toBeVisible();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
				await read().click();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
				await page.evaluate(() => { document.body.focus(); return window.ashChatTranscriptIntegration.stopReadAloudCommand(); });
				await expect(read()).toBeVisible();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
				await read().focus(); await page.keyboard.press('Space');
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
				await page.keyboard.press('Escape'); await expect(read()).toBeFocused();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
				await read().click();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
				await page.evaluate(() => window.ashChatTranscriptIntegration.finishReadAloud(true));
				await expect(row.locator('.ash-chat-message-read-status')).toContainText(locale === 'zh-CN' ? '无法朗读回复' : 'Could not read response aloud');
				await expect(read()).toBeVisible();
				await read().click();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
				await page.evaluate(() => window.ashChatTranscriptIntegration.updateCopiedMessage('Corrected source'));
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
				await expect(row.locator('.ash-chat-message-read-status')).toHaveText('');
				await read().click();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
				await page.evaluate(() => window.ashChatTranscriptIntegration.setChatVisible(false));
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
				await page.evaluate(() => window.ashChatTranscriptIntegration.setChatVisible(true));
				await read().click();
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().text.length)).toBe(++count);
				await page.evaluate(() => window.ashChatTranscriptIntegration.clearCopiedMessage());
				await expect(row).toHaveCount(0);
				await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.readAloudState().open)).toBe(0);
				expect(await page.evaluate(() => window.ashChatTranscriptIntegration.chatMessages())).toEqual([]);
				await page.evaluate(() => { window.ashChatTranscriptIntegration.updateCopiedMessage('Provider retired'); window.ashChatTranscriptIntegration.revokeReadAloudProvider(); });
				await expect(read()).toHaveCount(0);
				expect(errors).toEqual([]);
			});
		}
	}

});
