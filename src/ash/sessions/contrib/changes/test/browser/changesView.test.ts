import { expect, type Locator, type Page } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { expectActivityGlyph } from '../../../../test/browser/sessionsLayoutAssertions.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { expectCenteredIcon } from '../../../../../../../test/unit/browser/iconAlignment.js';

suite('changes browser component', () => {
	const browserTests = useBrowserTests();
	test('Changed Files keeps rounded rows and insets at both ends of a scrolling tree', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?fileList&tree');
		const list = page.locator('.ash-multi-diff-file-list');
		const tree = list.getByRole('tree', { name: 'Changed Files' });
		const rows = tree.getByRole('treeitem');
		await expect(tree).toHaveAttribute('data-file-list-mode', 'tree');
		const bounds = (await list.boundingBox())!;
		await rows.first().hover();
		await expect(rows.first()).toHaveCSS('border-radius', '6px');
		await expect(rows.first()).toHaveCSS('padding-inline', '6px');
		expect(await rows.first().boundingBox()).toEqual({
			x: bounds.x + 6, y: bounds.y + 4, width: bounds.width - 12, height: 28,
		});
		expect((await rows.nth(1).boundingBox())!.y).toBe(bounds.y + 4 + 28);
		await tree.press('End');
		await expect.poll(async () => (await rows.last().boundingBox())!.y + 28).toBe(bounds.y + bounds.height - 4);
		await expect(rows.last()).toHaveAttribute('aria-selected', 'true');
		await expect(rows.last()).toHaveCSS('border-radius', '6px');
	});

	test('Changed Files centers the title, statistics and actions in the full row through folding', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?fileList');
		const section = page.locator('.stanza-multi-diff-editor-section').first();
		const header = section.locator('.stanza-multi-diff-editor-header');
		const toggle = header.locator('.stanza-multi-diff-editor-header-toggle');
		const mark = header.getByRole('button', { name: 'Mark as viewed' });
		const checkAlignment = async () => {
			await mark.hover();
			await expect(mark.locator('.ash-icon-pass')).toBeVisible();
			const bounds = (await header.boundingBox())!;
			const body = await section.locator('.stanza-multi-diff-editor-body').boundingBox();
			const row = (await section.boundingBox())!;
			expect(bounds.y + bounds.height).toBe(body?.y ?? row.y + row.height);
			const middle = bounds.y + bounds.height / 2;
			for (const item of [header.locator('.stanza-multi-diff-editor-title'), header.locator('.ash-changes-stats'), mark, mark.locator('.ash-icon-pass')]) {
				const rect = (await item.boundingBox())!;
				expect(rect.y + rect.height / 2).toBeCloseTo(middle, 1);
			}
			return bounds;
		};
		const expanded = await checkAlignment();
		await toggle.click();
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		expect(await checkAlignment()).toEqual(expanded);
		await toggle.click();
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		expect(await checkAlignment()).toEqual(expanded);
	});

	for (const scale of [1, 1.25, 1.5, 1.75, 2]) suite(`Changed Files at ${scale * 100}% display scaling`, () => {
		browserTests.use({ deviceScaleFactor: scale });

		test('Seti centers the same Rust glyph in the file row and the diff header', async () => {
			const { page } = browserTests;
			await page.goto('/changes.html?fileList');
			await page.locator('body[data-ready="true"]').waitFor();
			const icons = page.locator('.ash-change-icon-slot > .rust-lang-file-icon, .stanza-multi-diff-editor-header .rust-lang-file-icon');
			await expect(icons).toHaveCount(2);
			await page.evaluate(() => document.fonts.ready);
			// The slot can be centered while the theme paints its text at the top left.
			const offsets = await icons.evaluateAll(nodes => nodes.map(node => {
				const slot = node.getBoundingClientRect();
				const row = node.closest('.ash-tree-row, .stanza-multi-diff-editor-header')!.getBoundingClientRect();
				const range = document.createRange();
				range.selectNodeContents(node);
				const glyph = range.getBoundingClientRect();
				return {
					width: slot.width, height: slot.height, advance: glyph.width,
					x: glyph.x + glyph.width / 2 - (slot.x + slot.width / 2),
					y: glyph.y + glyph.height / 2 - (row.y + row.height / 2),
				};
			}));
			for (const offset of offsets) {
				expect(offset).toMatchObject({ width: 20, height: 20 });
				expect(offset.advance).toBeGreaterThan(offset.width);
				expect(Math.abs(offset.x)).toBeLessThan(0.1);
				expect(Math.abs(offset.y)).toBeLessThanOrEqual(0.5);
			}
		});

		test('the painted review circle stays centered in the 24px hover target', async () => {
			const { page } = browserTests;
			await page.goto('/changes.html?fileList');
			await page.locator('body[data-ready="true"]').waitFor();
			await page.evaluate(() => window.ashChangesIntegration.theme('light'));
			const header = page.locator('.stanza-multi-diff-editor-header').first();
			const mark = header.getByRole('button', { name: 'Mark as viewed' });
			for (const expanded of [true, false]) {
				if (!expanded) {
					await header.locator('.stanza-multi-diff-editor-header-toggle').click();
					// Change the pixel alignment at 125% and 175%.
					await page.evaluate(() => { document.body.style.padding = '2px'; });
				}
				await mark.hover();
				await expect(mark.locator('.ash-icon-pass')).toBeVisible();
				await page.evaluate(() => document.fonts.ready);
				const { x, y, width, height } = (await mark.boundingBox())!;
				expect(width).toBeCloseTo(24);
				expect(height).toBeCloseTo(24);
				expect(await mark.locator('.ash-icon-pass').boundingBox()).toMatchObject({ width: 20, height: 20 });
				// Include the surrounding row so the screenshot clip cannot trim a rounded edge.
				const pixels = await page.screenshot({ clip: { x: Math.round(x) - 2, y: Math.round(y) - 2, width: width + 4, height: height + 4 } });
				const offset = await page.evaluate(async bytes => {
					const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
					const { width, height } = image;
					const ctx = new OffscreenCanvas(width, height).getContext('2d')!;
					ctx.drawImage(image, 0, 0);
					image.close();
					const { data } = ctx.getImageData(0, 0, width, height);
					// Measure the hover surface and ring separately. Weight partially painted
					// pixels by their coverage and exclude the asymmetric check inside the ring.
					const row = data[0]!;
					const hover = data[4 * (Math.floor(height / 2) * width + Math.round(4 * devicePixelRatio))]!;
					if (hover >= row) throw new Error('Missing review button hover background');
					const center = (ring: boolean) => {
						let x = 0, y = 0, total = 0;
						for (let i = 0; i < width * height; i++) {
							const dx = i % width + 0.5 - width / 2;
							const dy = Math.floor(i / width) + 0.5 - height / 2;
							if (ring && Math.hypot(dx, dy) < 5 * devicePixelRatio) continue;
							const value = data[4 * i]!;
							const weight = ring ? Math.max(0, hover - value) : Math.min(row - hover, Math.max(0, row - value));
							x += dx * weight;
							y += dy * weight;
							total += weight;
						}
						if (!total) throw new Error('Missing review button or circle');
						return { x: x / total, y: y / total };
					};
					const background = center(false);
					const circle = center(true);
					return { x: circle.x - background.x, y: circle.y - background.y };
				}, [...pixels]);
				expect(Math.abs(offset.x)).toBeLessThan(0.25);
				expect(Math.abs(offset.y)).toBeLessThan(0.25);
			}
		});
	});

	test('Changed Files centers the file toolbar and routes actions to the originating header', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?fileList');
		const headers = page.locator('.stanza-multi-diff-editor-file-actions');
		const first = headers.first();
		const buttons = first.getByRole('button');
		await expect(buttons).toHaveCount(3);
		const mark = first.getByRole('button', { name: 'Mark as viewed' });
		await mark.hover();
		await expect(mark.locator('.ash-icon-pass')).toBeVisible();
		await mark.click();
		await expect(first.getByRole('button', { name: 'Mark as unviewed' })).toHaveAttribute('aria-pressed', 'true');
		await expect(headers.nth(1).getByRole('button', { name: 'Mark as viewed' })).toHaveAttribute('aria-pressed', 'false');
		for (const button of await buttons.all()) {
			const bounds = (await button.boundingBox())!;
			const glyph = button.locator('.ash-button-content .ash-icon');
			expect(bounds.width).toBe(bounds.height);
			expect(await glyph.boundingBox()).toEqual({
				x: bounds.x + (bounds.width - 20) / 2, y: bounds.y + (bounds.height - 20) / 2, width: 20, height: 20,
			});
		}
		await first.getByRole('button', { name: 'More Actions' }).click();
		await page.getByRole('menu').getByText('Mark as unviewed', { exact: true }).click();
		await expect(mark).toHaveAttribute('aria-pressed', 'false');
		await expect(page.locator('.ash-change-viewed-action').first()).toHaveAttribute('aria-pressed', 'false');
	});

	test('Changed Files uses Seti language and test file icons in the list and diff headers', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?fileList');
		const icons = page.locator('.ash-change-icon-slot > .ash-file-icon');
		await expect(icons).toHaveCount(3);
		await expect(icons.nth(0)).toHaveClass(/typescript-lang-file-icon/);
		await expect(icons.nth(1)).toHaveClass(/rust-lang-file-icon/);
		await expect(icons.nth(2)).toHaveClass(/test\.ts-ext-file-icon/);
		const header = page.locator('.stanza-multi-diff-editor-header .ash-file-icon').first();
		const colors = [];
		for (const theme of ['dark', 'light']) {
			await page.evaluate(name => window.ashChangesIntegration.theme(name), theme);
			const [source, rust, testFile] = await icons.evaluateAll(elements => elements.map(element => ({
				glyph: element.textContent!, color: getComputedStyle(element).color,
			})));
			expect(source!.glyph).toBeTruthy();
			expect(rust!.glyph).not.toBe(source!.glyph);
			expect(testFile!.glyph).toBe(source!.glyph);
			expect(testFile!.color).not.toBe(source!.color);
			await expect(header).toHaveText(source!.glyph);
			await expect(header).toHaveCSS('color', source!.color);
			colors.push(source!.color);
		}
		expect(colors[0]).not.toBe(colors[1]);
	});

	test('Changed Files swaps the file icon in place across the whole header and on keyboard focus', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?fileList');
		const header = page.locator('.stanza-multi-diff-editor-header').first();
		const toggle = header.locator('.stanza-multi-diff-editor-header-toggle');
		const icon = toggle.locator('.ash-file-icon');
		const name = toggle.locator('.ash-icon-label-text').first();
		const down = toggle.locator('.stanza-multi-diff-editor-chevron.expanded-icon');
		const right = toggle.locator('.stanza-multi-diff-editor-chevron.collapsed-icon');
		const list = page.locator('.ash-multi-diff-file-list');
		await list.hover();
		await expect(icon).toBeVisible();
		await expect(down).toBeHidden();
		await page.evaluate(() => document.fonts.ready);
		const slot = await icon.boundingBox();
		const label = await name.boundingBox();
		for (const target of [name, header.locator('.ash-changes-stats'), header.getByRole('button', { name: 'More Actions' })]) {
			await target.hover();
			await expect(icon).toBeHidden();
			await expect(down).toBeVisible();
			expect(await down.boundingBox()).toEqual(slot);
			expect(await name.boundingBox()).toEqual(label);
		}
		await toggle.click();
		await expect(right).toBeVisible();
		await expect(down).toBeHidden();
		expect(await right.boundingBox()).toEqual(slot);
		await list.hover();
		await expect(right).toBeHidden();
		await expect(icon).toBeVisible();
		expect(await name.boundingBox()).toEqual(label);
		await toggle.press('Enter');
		await expect(down).toBeVisible();
		await expect(icon).toBeHidden();
		await page.keyboard.press('Tab');
		await expect(icon).toBeVisible();
		await expect(down).toBeHidden();
	});

	test('Changed Files keeps status aligned and toggles Viewed without selecting the file', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?fileList');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const tree = page.getByRole('tree', { name: 'Changed Files' });
		const rows = tree.getByRole('treeitem');
		const statuses = tree.locator('.ash-multi-diff-file-list-status');
		await expect(statuses).toHaveText(['M', 'A', 'D']);
		await expect(rows.first()).toHaveCSS('height', '28px');
		await expect(tree.locator('.ash-multi-diff-file-list-stats')).toHaveText(['+3−2', '+17', '−124']);
		await rows.nth(1).locator('.ash-multi-diff-file-list-label').click();
		for (const theme of ['dark', 'light', 'contrast']) {
			await page.evaluate(name => window.ashChangesIntegration.theme(name), theme);
			const selectionColor = await rows.nth(1).evaluate(row => getComputedStyle(row).color);
			await expect(statuses.nth(1)).toHaveCSS('color', selectionColor);
			await expect(rows.nth(1).locator('.ash-changes-stats-added')).toHaveCSS('color', selectionColor);
			const edges = await statuses.evaluateAll(elements => elements.map(element => {
				const status = element.getBoundingClientRect();
				const row = element.parentElement!;
				const stats = row.querySelector('.ash-multi-diff-file-list-stats')!.getBoundingClientRect();
				return [status.right, stats.right <= status.left, status.right <= row.getBoundingClientRect().right];
			}));
			expect(edges).toEqual(Array(3).fill([edges[0]![0], true, true]));
		}
		const first = rows.first();
		const icon = first.locator('.ash-change-icon-slot > .ash-icon-label-icon');
		const button = first.getByRole('button', { name: /Mark as (un)?viewed/ });
		const header = page.locator('.stanza-multi-diff-editor-section').first();
		const name = first.locator('.ash-multi-diff-file-list-label .ash-icon-label-text').first();
		const before = await name.boundingBox();
		await expect(icon).toBeVisible();
		const headerIcon = header.locator('.ash-icon-circle-large');
		await expect(headerIcon).toHaveCSS('font-size', '20px');
		expect(await headerIcon.boundingBox()).toMatchObject({ width: 20, height: 20 });
		const row = (await first.boundingBox())!;
		const slot = await first.locator('.ash-change-icon-slot').boundingBox();
		expect(slot).toEqual({ x: row.x + 6, y: row.y + 4, width: 20, height: 20 });
		const status = (await statuses.first().boundingBox())!;
		expect(status.x + status.width).toBe(row.x + row.width - 6);
		expect(await icon.boundingBox()).toEqual(slot);
		await expect(icon).toHaveCSS('font-family', /ash-file-icon-/);
		await name.hover();
		await button.hover();
		expect(await button.boundingBox()).toEqual(slot);
		await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(icon).toBeHidden();
		await expect(button.locator('.ash-icon-pass')).toBeVisible();
		expect(await button.locator('.ash-icon-pass').boundingBox()).toEqual(slot);
		await expect(button.locator('.ash-icon-pass')).toHaveCSS('font-size', '20px');
		await button.click();
		await rows.nth(1).hover();
		await expect(button).toHaveAttribute('aria-pressed', 'true');
		await expect(button.locator('.ash-icon-pass-filled')).toBeVisible();
		expect(await button.locator('.ash-icon-pass-filled').boundingBox()).toEqual(slot);
		expect(await header.locator('.ash-icon-pass-filled').boundingBox()).toMatchObject({ width: 20, height: 20 });
		await expect(header).toHaveClass(/collapsed/);
		await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
		expect(await name.boundingBox()).toEqual(before);
		await header.getByRole('button', { name: 'Mark as unviewed' }).click();
		await expect(icon).toBeVisible();
		await expect(header).not.toHaveClass(/collapsed/);
		await tree.focus();
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('Tab');
		await expect(button).toBeFocused();
		await expect(icon).toBeHidden();
		await page.keyboard.press('Space');
		await expect(header).toHaveClass(/collapsed/);
		await expect(button).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(header).not.toHaveClass(/collapsed/);
	});

	test('commit preview selects captured files before asking for a message', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?commitPreview&multiple');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashChangesIntegration.previewCommit());
		const picker = page.getByRole('listbox');
		await expect(picker.getByRole('option')).toHaveCount(2);
		await picker.getByRole('option', { name: /tests\/main.test.ts/u }).click();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('textbox', { name: 'Commit message' })).toBeFocused();
		await page.keyboard.press('Escape');
	});

	for (const direction of ['topToBottom', 'bottomToTop'] as const) test(`Animated counts resize and interrupt in ${direction}`, async function () {
		const { page } = browserTests;

		await page.goto('/changes.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(direction => {
			window.ashChangesIntegration.counter(9, direction);
		}, direction);
		const counter = page.locator('#counter .ash-animated-counter');
		await expect(counter).toHaveText('+9');
		expect(await counter.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
		const previousWidth = (await counter.boundingBox())!.width;
		const growing = await page.evaluate(() => {
			window.ashChangesIntegration.updateCounter(100);
			const element = document.querySelector<HTMLElement>('#counter .ash-animated-counter')!;
			const animations = element.getAnimations({ subtree: true });
			for (const animation of animations) { animation.pause(); animation.currentTime = 120; }
			const width = element.getAnimations()[0]!.effect as KeyframeEffect;
			const digits = element.querySelector('.ash-animated-counter-value')!.getAnimations()[0]!.effect as KeyframeEffect;
			return { width: width.getKeyframes().map(frame => Number.parseFloat(String(frame.width))), digits: digits.getKeyframes().map(frame => frame.transform), currentWidth: element.getBoundingClientRect().width };
		});
		await expect(counter).toHaveText('+100');
		await expect(counter.locator('.ash-animated-counter-outgoing')).toHaveAttribute('aria-hidden', 'true');
		expect(growing.width[0]).toBeCloseTo(previousWidth, 1);
		expect(growing.width[1]!).toBeGreaterThan(previousWidth);
		expect(growing.currentWidth).toBeGreaterThan(previousWidth);
		expect(growing.currentWidth).toBeLessThan(growing.width[1]!);
		expect(growing.digits[0]).toBe(direction === 'topToBottom' ? 'translateY(-100%)' : 'translateY(100%)');
		const reversed = await page.evaluate(() => {
			const element = document.querySelector<HTMLElement>('#counter .ash-animated-counter')!;
			const old = element.getAnimations({ subtree: true });
			window.ashChangesIntegration.updateCounter(2);
			const digits = element.querySelector('.ash-animated-counter-value')!.getAnimations()[0]!;
			for (const animation of element.getAnimations({ subtree: true })) animation.pause();
			window.ashChangesIntegration.updateCounter(2);
			return { cancelled: old.every(animation => animation.playState === 'idle'), reused: element.querySelector('.ash-animated-counter-value')!.getAnimations()[0] === digits, from: (digits.effect as KeyframeEffect).getKeyframes()[0]!.transform };
		});
		await expect(counter).toHaveText('+2');
		await expect(counter.locator('.ash-animated-counter-outgoing')).toHaveCount(1);
		expect(reversed).toEqual({ cancelled: true, reused: true, from: direction === 'topToBottom' ? 'translateY(100%)' : 'translateY(-100%)' });
		await page.evaluate(() => {
			for (const animation of document.querySelector('#counter')!.getAnimations({ subtree: true })) animation.finish();
		});
		await expect(counter.locator('.ash-animated-counter-outgoing')).toHaveCount(0);
		expect((await counter.boundingBox())!.width).toBeCloseTo(previousWidth, 1);
	});

	test('Animated counts clear, reduce motion and dispose without retaining transitions', async function () {
		const { page } = browserTests;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/changes.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => {
			window.ashChangesIntegration.counter(1);
			window.ashChangesIntegration.updateCounter(99);
			for (const animation of document.querySelector('#counter')!.getAnimations({ subtree: true })) animation.pause();
		});
		const counter = page.locator('#counter .ash-animated-counter');
		await expect(counter.locator('.ash-animated-counter-outgoing')).toHaveCount(1);
		await page.evaluate(() => window.ashChangesIntegration.reduceMotion('on'));
		await expect(counter).toHaveText('+99');
		await expect(counter.locator('.ash-animated-counter-outgoing')).toHaveCount(0);
		expect(await counter.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
		await page.evaluate(() => window.ashChangesIntegration.updateCounter(1000));
		await expect(counter).toHaveText('+1000');
		expect(await counter.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
		await page.evaluate(() => window.ashChangesIntegration.reduceMotion('auto'));
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(page.locator('body')).toHaveClass(/ash-reduce-motion/);
		await page.evaluate(() => window.ashChangesIntegration.updateCounter(7));
		expect(await counter.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect(page.locator('body')).toHaveClass(/ash-enable-motion/);
		await page.evaluate(() => window.ashChangesIntegration.updateCounter(undefined));
		await expect(counter).toHaveText('');
		await page.evaluate(() => window.ashChangesIntegration.updateCounter(8));
		await expect(counter).toHaveText('+8');
		expect(await counter.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
		await page.evaluate(() => {
			window.ashChangesIntegration.counter(9, 'topToBottom', 0);
			window.ashChangesIntegration.updateCounter(100);
		});
		expect(await counter.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
		const disposed = await page.evaluate(() => {
			window.ashChangesIntegration.counter(1);
			window.ashChangesIntegration.updateCounter(999);
			const element = document.querySelector('#counter .ash-animated-counter')!;
			window.ashChangesIntegration.disposeCounter();
			window.ashChangesIntegration.updateCounter(2);
			return { connected: element.isConnected, animations: element.getAnimations({ subtree: true }).length, text: element.textContent };
		});
		expect(disposed).toEqual({ connected: false, animations: 0, text: '+999' });
		expect(errors).toEqual([]);
	});

	test('Changes action bar sends the prepared PR request to the initiating Thread and restores allowed form preferences', async function () {
		const { page } = browserTests;

		await page.goto('/changes.html?prActions&readyForReview');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const create = page.locator('.ash-changes-actions-bar').getByRole('button', { name: 'Create pull request', exact: true });
		await create.click();
		const form = page.getByRole('dialog', { name: 'Create pull request' });
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('feature');
		await form.getByRole('textbox', { name: 'Title', exact: true }).fill('Agent reviewed PR');
		await form.getByRole('textbox', { name: 'Description', exact: true }).fill('Changes to review');
		await form.getByRole('combobox', { name: 'Merge mode' }).selectOption('SQUASH');
		const actionMenu = form.getByRole('button', { name: 'Pull request action', exact: true });
		await actionMenu.focus();
		await actionMenu.press('ArrowDown');
		await expect(page.getByRole('menu')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(form).toBeVisible();
		await expect(actionMenu).toBeFocused();
		await actionMenu.click();
		await page.getByRole('menuitemcheckbox', { name: 'Ask agent to create', exact: true }).click();
		await expect(form).toBeHidden();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.agentRequests())).toEqual([{
			action: 'start', request: expect.objectContaining({
				sessionId: 'session', threadId: 'thread', expectedSequence: 7,
				text: expect.stringContaining('Use this title: Agent reviewed PR\n\nUse this description:\nChanges to review'),
			}),
		}]);
		expect(await page.evaluate(() => window.ashChangesIntegration.created())).toEqual([]);
		await create.click();
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('feature');
		await expect(form.getByRole('combobox', { name: 'Merge mode' })).toHaveValue('SQUASH');
		await expect(form.getByRole('button', { name: 'Send to agent', exact: true })).toBeVisible();
		await page.evaluate(() => window.ashChangesIntegration.activeTurn(true));
		await form.getByRole('button', { name: 'Send to agent' }).click();
		await expect(form).toBeHidden();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.agentRequests())).toEqual([
			{ action: 'start', request: expect.anything() }, { action: 'queue', request: expect.objectContaining({ sessionId: 'session', threadId: 'thread', expectedSequence: 7 }) },
		]);
	});

	test('Session information restores Checks and runs branch actions', async function () {
		const { page } = browserTests;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/changes.html');
		await expect.poll(async () => ({ ready: await page.locator('body').getAttribute('data-ready'), errors })).toEqual({ ready: 'true', errors: [] });
		await page.setViewportSize({ width: 320, height: 600 });
		await page.evaluate(() => window.ashChangesIntegration.seedLegacyChecksCollapseState());
		await page.evaluate(() => window.ashChangesIntegration.openSessionRail());
		const rail = page.getByRole('complementary', { name: 'Session information' });
		await expect(rail.locator('.ash-session-environment-repository-status')).toContainText('origin/feature: 1 incoming · 2 outgoing · 3 uncommitted files');
		await expect(rail.getByRole('button', { name: 'Create pull request', exact: true })).toHaveCount(0);
		const checks = page.getByRole('button', { name: 'Checks', exact: true });
		await expect(checks).toHaveAttribute('aria-expanded', 'false');
		await checks.press('Enter');
		await expect(page.getByRole('link', { name: 'Build · Successful · team/repo #7' })).toBeVisible();
		await expect(page.getByRole('link', { name: 'Tests · Failed · team/repo #7' })).toBeVisible();
		const build = page.getByRole('link', { name: 'Build · Successful · team/repo #7' });
		await build.focus();
		await page.evaluate(() => window.ashChangesIntegration.updateSessionDirectory());
		await expect(build).toBeFocused();
		await checks.focus();
		await checks.press('Enter');
		await expect(checks).toHaveAttribute('aria-expanded', 'false');
		await expect(page.getByRole('link', { name: 'Tests · Failed · team/repo #7' })).toBeHidden();
		await checks.press('Space');
		await checks.press('Enter');
		await page.evaluate(() => window.ashChangesIntegration.closeSessionRail());
		await page.evaluate(() => window.ashChangesIntegration.openSessionRail());
		await expect(checks).toHaveAttribute('aria-expanded', 'false');
		await page.getByRole('button', { name: 'Checks', exact: true }).press('Enter');
		await expect(checks).toHaveAttribute('aria-expanded', 'true');
		const branchActions = rail.getByRole('combobox', { name: 'Git branch actions' });
		await branchActions.selectOption('sync');
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.gitCalls())).toEqual(['git.pull:repository', 'git.push:repository']);
		await branchActions.selectOption('publish');
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.gitCalls())).toContain('git.publish:repository');
		await page.evaluate(() => window.ashChangesIntegration.closeSessionRail());
	});

	test('Changes action bar creates and attaches the edited PR, and cancellation restores keyboard focus', async function () {
		const { page } = browserTests;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/changes.html?prActions');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const create = page.locator('.ash-changes-actions-bar').getByRole('button', { name: 'Create pull request', exact: true });
		await create.focus();
		await create.press('Enter');
		const form = page.getByRole('dialog', { name: 'Create pull request' });
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('feature');
		await expect(form.getByRole('textbox', { name: 'Target branch' })).toHaveValue('main');
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(form.getByRole('button', { name: 'Pull request action' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(form).toBeHidden();
		await expect(create).toBeVisible();
		await expect(create).toBeFocused();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.created())).toEqual([]);
		await create.press('Enter');
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('feature');
		for (const name of ['light', 'dark', 'contrast']) {
			await page.evaluate(name => window.ashChangesIntegration.theme(name), name);
			await expect(form).toBeVisible();
			await expect(form).toHaveCSS('border-radius', '12px');
		}
		await page.setViewportSize({ width: 320, height: 600 });
		await expect.poll(() => form.evaluate(element => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
		await form.getByRole('textbox', { name: 'Title', exact: true }).fill('Reviewed change');
		await form.getByRole('textbox', { name: 'Description', exact: true }).fill('Why this change is needed');
		await form.getByRole('textbox', { name: 'Target branch' }).fill('release');
		await form.getByRole('checkbox', { name: 'Create as draft' }).check();
		await expect(form.getByRole('combobox', { name: 'Merge mode' })).toBeDisabled();
		await form.getByRole('button', { name: 'Create pull request' }).click();
		await expect(form).toBeHidden();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.created())).toEqual([{ repository: { host: 'github.com', owner: 'team', name: 'repo', accountId: 'account' }, request: { title: 'Reviewed change', body: 'Why this change is needed', head: 'feature', base: 'release', draft: true } }]);
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.attached())).toEqual([{ sessionId: 'session', reference: { repository: { host: 'github.com', owner: 'team', name: 'repo' }, number: 8, isArtifact: true } }]);
		expect(errors).toEqual([]);
	});

	test('Changes action bar rejects a PR after a branch change and closes the form on account changes', async function () {
		const { page } = browserTests;

		await page.goto('/changes.html?prActions');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const create = page.locator('.ash-changes-actions-bar').getByRole('button', { name: 'Create pull request', exact: true });
		await create.click();
		const form = page.getByRole('dialog', { name: 'Create pull request' });
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('feature');
		await page.evaluate(() => window.ashChangesIntegration.branch('other'));
		await form.getByRole('button', { name: 'Create pull request' }).click();
		await expect(form.getByRole('status')).toHaveText('The branch, remote or account changed. Reopen the pull request form.');
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.created())).toEqual([]);
		await page.evaluate(() => window.ashChangesIntegration.accountChanged());
		await expect(form).toBeHidden();
		await expect(create).toBeFocused();
	});

	test('Session information uses the selected Chinese locale for Git actions, checks and the PR form', async function () {
		const { page } = browserTests;

		await page.goto('/changes.html?prActions&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashChangesIntegration.openSessionRail());
		const rail = page.getByRole('complementary', { name: '会话信息' });
		await expect(rail.getByRole('link', { name: 'Tests · 失败 · team/repo #7' })).toBeVisible();
		await expect(rail.locator('.ash-session-environment-repository-status')).toContainText('origin/feature：1 个传入 · 2 个传出 · 3 个未提交文件');
		await expect(rail.getByRole('combobox', { name: 'Git 分支操作' }).locator('option')).toHaveText(['Git 分支操作', '同步更改', '发布分支']);
		await page.evaluate(() => window.ashChangesIntegration.closeSessionRail());
		await page.locator('.ash-changes-actions-bar').getByRole('button', { name: '创建拉取请求', exact: true }).click();
		const form = page.getByRole('dialog', { name: '创建拉取请求' });
		await expect(form.getByRole('textbox', { name: '标题', exact: true })).toHaveValue('feature');
		await expect(form.getByRole('textbox', { name: '目标分支' })).toHaveValue('main');
		await expect(form.getByRole('button', { name: '拉取请求操作' })).toHaveAttribute('aria-haspopup', 'menu');
		await expect(form.getByRole('button', { name: '创建拉取请求', exact: true })).toBeEnabled();
		await expect(form.getByRole('checkbox', { name: '创建为草稿' })).toBeVisible();
		await form.getByRole('button', { name: '取消', exact: true }).click();
		await expect(form).toBeHidden();
	});

	test('Changes action bar enables the selected auto-merge method only for the captured local head', async function () {
		const { page } = browserTests;

		await page.goto('/changes.html?prActions&readyForReview');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const create = page.locator('.ash-changes-actions-bar').getByRole('button', { name: 'Create pull request', exact: true });
		const form = page.getByRole('dialog', { name: 'Create pull request' });
		await create.click();
		await form.getByRole('combobox', { name: 'Merge mode' }).selectOption('SQUASH');
		await form.getByRole('button', { name: 'Create pull request' }).click();
		await expect(form).toBeHidden();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.autoMergeCalls())).toEqual([{ repository: { host: 'github.com', owner: 'team', name: 'repo', accountId: 'account' }, number: 8, merge: { commit: 'commit', method: 'squash' } }]);
		await create.click();
		await form.getByRole('combobox', { name: 'Merge mode' }).selectOption('SQUASH');
		await page.evaluate(() => window.ashChangesIntegration.publishedHead('different-commit'));
		await form.getByRole('button', { name: 'Create pull request' }).click();
		await expect(form).toBeHidden();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.autoMergeCalls().length)).toBe(1);
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.notifications().at(-1))).toContain('The published branch differs from the local commit. Review the pull request before merging.');
	});
});

suite('session Code Review', () => {
	const browserTests = useBrowserTests();

	test('runs the review from the localized Changes header without loading Bots', async () => {
		const { page } = browserTests;
		await page.goto('/changes.html?locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const chat = await page.evaluate(() => window.ashChangesIntegration.runCodeReview('chat'));
		expect(chat).toEqual({ label: undefined, requests: [], opened: undefined, comparisonRegistered: false });
		const code = await page.evaluate(() => window.ashChangesIntegration.runCodeReview('code'));
		expect(code.label).toBe('运行代码审查');
		expect(code.comparisonRegistered).toBe(false);
		expect(code.requests).toHaveLength(1);
		expect(code.requests[0]).toMatchObject({
			sessionId: 'session', threadId: 'thread', expectedSequence: 7, target: { type: 'uncommittedChanges' }, isNewSession: false,
		});
		expect(await page.evaluate(() => window.ashChangesIntegration.reviewForks())).toEqual([]);
		expect(code.opened).toBeUndefined();
	});

	test('shows localized symbol changes for the focused comparison and clears them when it switches', async function () {
		const { page } = browserTests;
		await page.goto('/changes.html?locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashChangesIntegration.openCodeReview({ symbols: true }));
		const review = page.locator('#code-review');
		await expect(review.locator('.ash-session-code-review-diff')).toContainText('added');
		await page.evaluate(() => window.ashChangesIntegration.focusReviewLine(2));
		const heading = review.getByRole('heading', { name: 'main.ts 中的符号更改' });
		await expect(heading).toBeVisible();
		await expect(review.getByText('新增 added', { exact: true })).toBeVisible();
		await expect(review.getByText('删除 previous', { exact: true })).toBeVisible();
		await review.getByRole('combobox', { name: '比较范围' }).selectOption('lastTurn');
		await expect(heading).toHaveCount(0);
		await expect(review.locator('.ash-session-code-review-diff')).toContainText('After');
	});

	test('keeps Changes independent, batches line drafts and opens the saved comparison from its reply', async function () {
		const { page } = browserTests;
		await page.goto('/changes.html?locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashChangesIntegration.openCodeReview());
		const review = page.locator('#code-review');
		const changes = page.locator('#existing-changes-editor .ash-session-changes-editor');
		await expect(review.getByRole('region', { name: '代码审查' })).toBeVisible();
		await expect(changes).toContainText('Reviewed');
		await expect(changes.getByRole('region', { name: '代码审查' })).toHaveCount(0);
		await expect(review.getByRole('button', { name: '切换并排 Diff' })).toHaveAttribute('aria-pressed', 'false');
		await expect(review.getByLabel('新增 3 行，删除 2 行')).toBeVisible();
		const scope = review.getByRole('combobox', { name: '比较范围' });
		await scope.selectOption('lastTurn');
		await expect(review.locator('.ash-session-code-review-diff')).toContainText('After');
		await scope.selectOption('thread');
		await expect(review.locator('.ash-session-code-review-diff')).toContainText('Reviewed');

		const seen = review.getByRole('checkbox', { name: '已阅', exact: true });
		await seen.check();
		await expect(review.getByRole('status').filter({ hasText: '1/1 已阅' })).toBeVisible();
		const file = review.locator('.stanza-multi-diff-editor-header-toggle');
		await expect(file).toHaveAttribute('aria-expanded', 'false');
		await review.getByRole('combobox', { name: '跳到文件' }).selectOption('1');
		await expect(file).toHaveAttribute('aria-expanded', 'true');

		await review.locator('.stanza-diff-editor-side.modified .line-numbers').getByText('2', { exact: true }).hover({ force: true });
		await review.getByRole('button', { name: '在第 2 行添加评论', exact: true }).click();
		const composer = review.getByRole('textbox', { name: '给 Agent 的评论' });
		const save = review.getByRole('button', { name: '保存草稿', exact: true });
		await composer.fill('Explain this replacement');
		await page.evaluate(() => window.ashChangesIntegration.setCommentStyle('floating'));
		const floating = review.getByRole('dialog', { name: '第 2 行的评论', exact: true });
		await expect(floating.getByRole('textbox', { name: '给 Agent 的评论' })).toBeFocused();
		await expect(composer).toHaveValue('Explain this replacement');
		await expect(review.locator('.ash-review-zone')).toHaveCount(0);
		await page.evaluate(() => window.ashChangesIntegration.setCommentStyle('inline'));
		await expect(floating).toHaveCount(0);
		await expect(review.locator('.ash-review-zone').getByRole('textbox', { name: '给 Agent 的评论' })).toHaveValue('Explain this replacement');
		await save.click();
		await page.evaluate(() => window.ashChangesIntegration.focusReviewLine(1, 3));
		await page.keyboard.press('K');
		await expect(composer).toHaveValue('K');
		await composer.fill('Keep the order');
		await save.click();
		await expect(review.getByRole('button', { name: /第 1–3 行.*Keep the order/ })).toBeVisible();
		await expect(review.getByRole('status').filter({ hasText: '2 条评论草稿' })).toBeVisible();
		const split = await review.locator('.ash-session-code-review-workspace').evaluate(element => {
			const comments = element.querySelector('.ash-session-code-review')!.getBoundingClientRect();
			const diff = element.querySelector('.ash-session-code-review-comparison')!.getBoundingClientRect();
			return { left: comments.right <= diff.left, codeLeads: diff.width > comments.width };
		});
		expect(split).toEqual({ left: true, codeLeads: true });
		await browserTests.info.attach('code-review.png', { body: await review.screenshot(), contentType: 'image/png' });
		const send = review.getByRole('button', { name: '发送给代码审查', exact: true });
		await page.evaluate(() => window.ashChangesIntegration.activeTurn(true));
		await send.click();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.notifications())).toContain('Error: 请等当前 Agent 回合结束后再发送审查评论。');
		expect(await page.evaluate(() => window.ashChangesIntegration.agentRequests())).toHaveLength(0);
		expect(await page.evaluate(() => window.ashChangesIntegration.reviewForks())).toHaveLength(0);
		await page.evaluate(() => {
			window.ashChangesIntegration.activeTurn(false);
			window.ashChangesIntegration.loseReviewAcknowledgement();
		});
		await send.click();
		await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.notifications())).toContain('Error: Review acknowledgement lost');
		await review.getByRole('button', { name: '确认或重试发送', exact: true }).click();
		await expect(review.getByRole('status').filter({ hasText: '0 条评论草稿' })).toBeVisible();
		const requests = await page.evaluate(() => window.ashChangesIntegration.agentRequests());
		expect(requests).toHaveLength(1);
		const [{ action, request }] = requests as [{ action: string; request: { commandId: string; threadId: string; contexts: { content: string; }[]; }; }];
		expect(action).toBe('start');
		expect(request.commandId).toMatch(/^ash-code-review-/);
		expect(request.threadId).toBe('review-thread');
		expect(await page.evaluate(() => window.ashChangesIntegration.reviewForks())).toEqual([{
			sessionId: 'session', threadId: 'thread', target: 'thread', commandId: request.commandId + '-thread', title: '审查 main.ts',
		}]);
		expect(JSON.parse(request.contexts[0]!.content)).toMatchObject([
			{ repositoryId: 'repository', path: 'src/a-long-directory-name/main.ts', line: 2, code: 'Original\nReviewed\nThird', feedback: 'Explain this replacement' },
			{ line: 1, endLine: 3, feedback: 'Keep the order' },
		]);

		await page.evaluate(() => window.ashChangesIntegration.replaceReviewCode());
		await expect(review).toContainText('Current content');
		await expect(changes).toContainText('Reviewed');
		await page.evaluate(() => window.ashChangesIntegration.openReviewReply());
		await expect(review).toContainText('2 条评论 · 已保存的比较');
		await expect(review).toContainText('Reviewed');
		await expect(review).toContainText('Explain this replacement');
		await review.getByRole('button', { name: /第 1–3 行.*Keep the order/ }).click();
		await expect(review.locator('.ash-review-zone-body')).toContainText('Keep the order');
		await review.getByRole('button', { name: '查看最新版本' }).click();
		await expect(review.locator('.ash-session-code-review-diff')).toContainText('Current content');
		await expect(review.getByRole('status').filter({ hasText: '0/1 已阅' })).toBeVisible();
		await review.evaluate(element => { element.style.width = '440px'; });
		const stacked = await review.locator('.ash-session-code-review-workspace').evaluate(element => {
			const comments = element.querySelector('.ash-session-code-review')!.getBoundingClientRect();
			const diff = element.querySelector('.ash-session-code-review-comparison')!.getBoundingClientRect();
			return diff.bottom <= comments.top && diff.height > 0 && comments.height > 0;
		});
		expect(stacked).toBe(true);
	});

	for (const scope of ['thread', 'lastTurn'] as const) {
		test(`keeps repository identity for identical paths in the ${scope} comparison`, async function () {
			const { page } = browserTests;
			await page.goto('/changes.html');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => window.ashChangesIntegration.openCodeReview({ multipleRepositories: true }));
			const review = page.locator('#code-review');
			const lists = () => page.evaluate(() => window.ashChangesIntegration.changesReads().filter(read => read === 'list').length);
			const before = await lists();
			await review.getByRole('combobox', { name: 'Comparison' }).selectOption(scope);
			const composer = review.getByRole('textbox', { name: 'Comment for the agent' });
			for (const repository of ['repository', 'nested-repository']) {
				const label = `${repository}: src/a-long-directory-name/main.ts`;
				await review.getByRole('combobox', { name: 'Jump to file' }).selectOption({ label });
				const file = review.locator('.stanza-multi-diff-editor-section').filter({ has: page.getByRole('button', { name: `Collapse ${label}`, exact: true }) });
				await file.locator('.stanza-diff-editor-side.modified .line-numbers').getByText('2', { exact: true }).hover({ force: true });
				await file.getByRole('button', { name: 'Add comment on line 2' }).click();
				await composer.fill('Same feedback');
				await review.getByRole('button', { name: 'Save Draft' }).click();
			}
			if (scope === 'lastTurn') expect(await lists() - before).toBe(2);
			await review.getByRole('button', { name: 'Send to Code Review' }).click();
			await expect.poll(() => page.evaluate(() => window.ashChangesIntegration.agentRequests().length)).toBe(1);
			const [entry] = await page.evaluate(() => window.ashChangesIntegration.agentRequests()) as [{ request: { contexts: { content: string; }[]; }; }];
			expect(JSON.parse(entry.request.contexts[0]!.content)).toMatchObject(['repository', 'nested-repository'].map(repositoryId => ({
				repositoryId, path: 'src/a-long-directory-name/main.ts', line: 2, code: 'Original\nReviewed\nThird', feedback: 'Same feedback',
			})));
		});
	}

	test('retains new and edited text when a file scrolls out of the review viewport', async function () {
		const { page } = browserTests;
		await page.goto('/changes.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(async () => {
			const files = Array.from({ length: 36 }, (_, index) => ({
				path: `src/file-${index}.ts`, kind: 'modified' as const, binary: false, additions: 1, deletions: 1,
			}));
			window.ashChangesIntegration.checkpoint({
				sequence: 7, revision: 'virtualized', statistics: { files: files.length, additions: files.length, deletions: files.length },
				repositories: [{ repositoryId: 'repository', files }], warnings: [],
			});
			await window.ashChangesIntegration.openCodeReview();
		});
		const review = page.locator('#code-review');
		const file = review.getByRole('button', { name: 'Collapse src/file-0.ts', exact: true });
		const section = review.locator('.stanza-multi-diff-editor-section').filter({ has: page.getByRole('button', { name: 'Collapse src/file-0.ts', exact: true }) });
		const scroll = review.locator('.stanza-multi-diff-editor');
		const composer = review.getByRole('textbox', { name: 'Comment for the agent' });
		const remount = async () => {
			await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
			await expect(file).toHaveCount(0);
			await expect(composer).toHaveCount(0);
			await review.getByRole('combobox', { name: 'Jump to file' }).selectOption({ label: 'src/file-0.ts' });
			await expect(file).toBeVisible();
		};
		const openNewComment = async () => {
			await section.locator('.stanza-diff-editor-side.modified .line-numbers').getByText('2', { exact: true }).hover({ force: true });
			await section.getByRole('button', { name: 'Add comment on line 2' }).click();
		};
		await openNewComment();
		await composer.fill('First saved text');
		await remount();
		await openNewComment();
		await expect(composer).toHaveValue('First saved text');
		await composer.press('Control+Enter');
		const savedNote = review.getByRole('button', { name: /line 2.*First saved text/ });
		await expect(savedNote).toBeVisible();
		await composer.fill('Unsaved replacement');
		await remount();
		await savedNote.click();
		await expect(composer).toHaveValue('Unsaved replacement');
		await review.getByRole('button', { name: 'Save Draft' }).click();
		await expect(review.getByRole('button', { name: /line 2.*Unsaved replacement/ })).toBeVisible();
	});
});

suite('Session changes actions', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	async function openChangesWithFiles(page: Page, options: { actions?: boolean; long?: boolean; } = {}) {
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost&changesMenu' + (options.long ? '=long' : '') + (options.actions ? '&changesActions' : ''));
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		await expect(page.locator('.ash-session-changes-editor')).toBeVisible();
		const header = page.locator('.ash-editor-group-header:visible');
		const comparison = page.locator('.ash-session-changes-editor .stanza-multi-diff-editor');
		await expect(comparison).toBeVisible();
		const more = header.getByRole('button', { name: 'More Actions', exact: true });
		const toggleFiles = header.locator('[data-action-id="ash.sessions.changes.toggleCollapseAll"] button');
		return { header, comparison, more, toggleFiles };
	}

	test('Changes switches PR actions between hosts even with no file changes', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost&changesPR&linkedPullRequest');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const tasks = page.locator('.ash-sessions-list:visible');
		await tasks.getByRole('button', { name: 'Task from Host A', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		const bar = page.locator('.ash-editor-group-header:visible .ash-changes-actions-bar');
		const create = bar.getByRole('button', { name: 'Create pull request', exact: true });
		await create.press('Enter');
		const form = page.getByRole('dialog', { name: 'Create pull request' });
		await expect(form.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('feature');
		const actions = form.getByRole('button', { name: 'Pull request action', exact: true });
		await expect(actions.locator('.ash-icon-chevron-down-micro')).toHaveCSS('font-size', '8px');
		await page.keyboard.press('Escape');
		await expect(create).toBeFocused();
		const other = tasks.getByRole('button', { name: /^Task from Host B(?:\.|$)/u });
		await other.click();
		await expect(other).toHaveAttribute('aria-current', 'page');
		await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
		await expect(bar).toBeVisible();
		await bar.getByRole('button', { name: 'Pull request actions for team/repo #7' }).click();
		const panel = page.getByRole('dialog', { name: 'team/repo #7' });
		await expect(panel).toBeVisible();
		await expect(create).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(panel).toBeHidden();
	});

	test('Changes action bar opens the commit picker from the keyboard and recovers after cancellation', async () => {
		const { page } = browserTests;
		const { header, more } = await openChangesWithFiles(page, { actions: true });
		const bar = header.locator('.ash-changes-actions-bar');
		const preview = bar.getByRole('button', { name: 'Preview commit…' });
		await expect(preview).toBeVisible();
		await expect(more).toBeVisible();
		await preview.press('Enter');
		const picker = page.getByPlaceholder('Choose files for the commit');
		await expect(picker).toBeVisible();
		await expect(preview).toBeDisabled();
		await expect(bar).toHaveAttribute('aria-busy', 'true');
		await picker.press('Escape');
		await expect(preview).toBeEnabled();
		await expect(bar).toHaveAttribute('aria-busy', 'false');
		await more.click();
		await expect(page.getByRole('menuitem', { name: 'Preview commit…' })).toHaveCount(0);
	});

	for (const scale of [1.2, 1.25, 1.5, 1.75]) suite(`Agent Window icons at ${scale * 100}%`, () => {
		browserTests.use({ deviceScaleFactor: scale });

		test('the toolbar and the labeled sidebar keep their painted glyphs centered', async () => {
			const { page } = browserTests;
			const { toggleFiles, more } = await openChangesWithFiles(page);
			await expect(toggleFiles).toHaveCSS('width', '28px');
			const add = page.getByRole('button', { name: 'New Session', exact: true }).locator('.ash-icon-label-icon');
			await expect(add).toHaveCSS('width', '24px');
			await expectActivityGlyph(toggleFiles.locator('.ash-icon-collapse-files'), 20);
			await expectCenteredIcon(add);
			await expectCenteredIcon(more);
			for (const offset of [0, 1, 2, 3]) await expectCenteredIcon(toggleFiles, offset);
			await toggleFiles.press('Enter');
			await expectActivityGlyph(toggleFiles.locator('.ash-icon-expand-files'), 20);
			await expectCenteredIcon(toggleFiles);
		});
	});

	test('Changes keeps its file list and scroll position across a side panel toggle', async () => {
		const { page } = browserTests;
		const { comparison, toggleFiles } = await openChangesWithFiles(page, { long: true });
		await toggleFiles.click();
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		const viewport = await comparison.elementHandle();
		await comparison.evaluate(element => { element.scrollTop = 144; });
		const scrollTop = () => comparison.evaluate(element => element.scrollTop);
		await expect.poll(scrollTop).toBe(144);
		const toggle = page.getByRole('button', { name: 'Toggle Side Panel', exact: true });
		await toggle.click();
		await expect(comparison).toBeHidden();
		await toggle.click();
		await expect(comparison).toBeVisible();
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		expect(await comparison.evaluate((element, previous) => element === previous, viewport)).toBe(true);
		await expect.poll(scrollTop).toBe(144);
	});

	test('Changes toolbar follows file folding and keeps keyboard focus on the next action', async () => {
		const { page } = browserTests;
		const { comparison, toggleFiles } = await openChangesWithFiles(page);
		const headers = comparison.locator('.stanza-multi-diff-editor-header-toggle');
		const collapsed = comparison.locator('.stanza-multi-diff-editor-section.collapsed');
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
		await expect(toggleFiles.locator('.ash-icon-collapse-files')).toHaveCSS('font-size', '20px');
		const bounds = await toggleFiles.boundingBox();
		await toggleFiles.press('Enter');
		await expect(collapsed).toHaveCount(4);
		await expect(toggleFiles).toBeFocused();
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		await expect(toggleFiles.locator('.ash-icon-expand-files')).toHaveCSS('font-size', '20px');
		expect(await toggleFiles.boundingBox()).toEqual(bounds);
		await toggleFiles.hover();
		await expect(page.getByRole('tooltip')).toHaveText('Expand All Files');
		await headers.first().click();
		await expect(collapsed).toHaveCount(3);
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
		await toggleFiles.click();
		await expect(collapsed).toHaveCount(4);
		await toggleFiles.press('Space');
		await expect(collapsed).toHaveCount(0);
		await expect(toggleFiles).toBeFocused();
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
	});

	test('Changes More Actions keeps the file position submenu during diagonal travel across other commands', async () => {
		const { page } = browserTests;
		const { more } = await openChangesWithFiles(page);
		await more.click();
		const menu = page.getByRole('menu').filter({ hasText: 'File List Position' });
		const trigger = menu.getByRole('menuitem', { name: 'File List Position' });
		await trigger.hover();
		const destination = page.locator('[data-action-id^="ash.sessions.changes.fileListPosition."] button').last();
		await expect(destination).toBeVisible();
		const row = (await trigger.boundingBox())!;
		const item = (await destination.boundingBox())!;
		const startX = row.x + row.width / 2;
		const startY = row.y + row.height / 2;
		const endX = item.x < row.x ? item.x + item.width - 6 : item.x + 6;
		const endY = item.y + item.height / 2;
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		for (const step of [0.3, 0.55, 0.8]) {
			await page.mouse.move(startX + (endX - startX) * step, startY + (endY - startY) * step);
			await page.clock.runFor(40);
			await expect(menu.locator('.focused')).toContainText('File List Position');
			await expect(menu).toBeFocused();
		}
		await page.mouse.move(endX, endY);
		await page.clock.runFor(300);
		await expect(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect(destination).toBeFocused();
	});

	test('Changes More Actions switches submenus without moving focus through intermediate rows', async () => {
		const { page } = browserTests;
		const { more } = await openChangesWithFiles(page);
		await more.click();
		const menu = page.getByRole('menu').filter({ hasText: 'File List Position' });
		const trigger = menu.locator('.ash-submenu-trigger').filter({ hasText: 'File List Position' });
		const idleBackground = await trigger.evaluate(button => getComputedStyle(button).backgroundColor);
		await menu.getByText('File List Position', { exact: true }).hover();
		await expect(page.getByRole('menuitemcheckbox', { name: 'Right', exact: true })).toBeVisible();
		await expect(trigger).not.toHaveCSS('background-color', idleBackground);
		const divider = (await menu.locator('.ash-action-view-item-separator').first().boundingBox())!;
		await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
		await expect(trigger).toHaveCSS('background-color', idleBackground);
		await expect(trigger).toHaveAttribute('aria-expanded', 'true');
		const siblings = await menu.locator('.ash-submenu-trigger').filter({ hasNotText: 'File List Position' }).all();
		expect(siblings.length).toBeGreaterThan(0);
		for (const target of [...siblings, trigger]) {
			await menu.getByText('Find in Changes', { exact: true }).hover();
			await expect(menu.locator('.focused')).toContainText('Find in Changes');
			await target.hover();
			await expect(target).toHaveAttribute('aria-expanded', 'true');
			await expect(menu.locator('.focused > [aria-expanded="true"]')).toHaveCount(1);
			await expect(page.getByRole('menu')).toHaveCount(2);
			await expect(menu).toBeFocused();
		}
		await page.keyboard.press('ArrowDown');
		await expect(menu.locator('.focused')).toContainText('Find in Changes');
		await expect(page.getByRole('menu')).toHaveCount(1);
	});

	test('Changes More Actions exposes file navigation, comparison settings and reload', async function () {
		const { page } = browserTests;
		const { header, comparison, more, toggleFiles } = await openChangesWithFiles(page);
		await more.click();
		const menu = page.getByRole('menu');
		const fileActions = comparison.locator('.stanza-multi-diff-editor-file-actions').first().getByRole('button');
		await expect(fileActions).toHaveCount(3);
		for (const button of await fileActions.all()) {
			await expect(button).toHaveCSS('width', '24px');
			await expect(button).toHaveCSS('height', '24px');
		}
		const centerX = (button: Locator) => button.evaluate(element => {
			const rect = element.getBoundingClientRect();
			return rect.x + rect.width / 2;
		});
		expect(await centerX(fileActions.last())).toBe(await centerX(more));
		await expect(menu.getByText(/^(Collapse|Expand) All Files$/)).toHaveCount(0);
		const showFileList = menu.getByRole('menuitemcheckbox', { name: 'Show File List', exact: true });
		const shortcut = showFileList.locator('.ash-menu-keybinding');
		const check = showFileList.locator('.ash-menu-trailing-check > .ash-icon');
		await expect(showFileList).not.toBeChecked();
		await expect(check).toBeHidden();
		await expect(shortcut).toHaveText(process.platform === 'darwin' ? '⇧⌘Y' : 'Ctrl+Shift+Y');
		for (const label of ['Go to File', 'File List Position', 'Find in Changes', 'Diff View', 'Word Wrap', 'Hide Whitespace Changes', 'More Settings', 'Reload']) {
			await expect(menu.getByText(label, { exact: true })).toBeVisible();
		}
		const contentRight = await menu.getByRole('separator').first().evaluate(element => element.getBoundingClientRect().right);
		const positionTrigger = menu.getByRole('menuitem', { name: 'File List Position', exact: true });
		const hint = positionTrigger.locator('.ash-menu-hint');
		await expect(hint).toHaveText('Right');
		await expect(positionTrigger).toHaveAccessibleDescription('Right');
		const valueBounds = (await hint.boundingBox())!;
		const arrow = (await positionTrigger.locator('.ash-submenu-indicator').boundingBox())!;
		expect(arrow.width).toBe(16);
		expect(arrow.x + arrow.width).toBeCloseTo(contentRight + 4, 0);
		expect(arrow.x - valueBounds.x - valueBounds.width).toBeCloseTo(8, 0);
		await expect(menu.getByRole('menuitem', { name: 'More Settings' }).locator('.ash-menu-hint')).toHaveCount(0);
		const expectAlignedShortcuts = async () => {
			const edges = await menu.locator('.ash-menu-keybinding').evaluateAll(labels => labels.map(label => label.getBoundingClientRect().right));
			expect(edges).toHaveLength(3);
			for (const edge of edges) expect(edge).toBeCloseTo(contentRight, 0);
		};
		await expectAlignedShortcuts();
		const wrap = page.getByRole('menuitemcheckbox', { name: 'Word Wrap', exact: true });
		await expect(wrap).not.toBeChecked();
		await wrap.click();
		await expect(comparison).toHaveClass(/word-wrapped/);
		await more.click();
		await expect(wrap).toBeChecked();
		const wrapCheck = (await wrap.locator('.ash-menu-trailing-check').boundingBox())!;
		expect(wrapCheck.width).toBe(20);
		expect(wrapCheck.x + wrapCheck.width).toBeCloseTo(contentRight + 4, 0);
		await menu.getByText('More Settings', { exact: true }).hover();
		for (const label of ['Group Files by Folder', 'Separate Test, Build, and Generated Files', 'Highlight Changed Words']) {
			await expect(menu.getByText(label, { exact: true })).toBeVisible();
		}
		await menu.getByText('Separate Test, Build, and Generated Files', { exact: true }).click();
		const choose = async (label: string) => {
			await more.click();
			await menu.getByText(label, { exact: true }).click();
		};
		const diffView = menu.getByText('Diff View', { exact: true });
		const sideBySide = page.getByRole('menuitemcheckbox', { name: 'Side by Side', exact: true });
		await more.click();
		await diffView.hover();
		await sideBySide.click();
		await expect(comparison.locator('.stanza-diff-editor, .ash-diff-review-preview').first()).not.toHaveClass(/\binline(?:-view)?\b/);
		await more.click();
		await diffView.hover();
		await expect(sideBySide).toBeChecked();
		const whitespace = page.getByRole('menuitemcheckbox', { name: 'Hide Whitespace Changes', exact: true });
		const wasHidden = await whitespace.isChecked();
		await whitespace.click();
		await more.click();
		await expect(whitespace).toBeChecked({ checked: !wasHidden });
		await menu.getByText('More Settings', { exact: true }).hover();
		const highlight = page.getByRole('menuitemcheckbox', { name: 'Highlight Changed Words', exact: true });
		await expect(highlight).toBeChecked();
		await highlight.click();
		await more.click();
		await menu.getByText('More Settings', { exact: true }).hover();
		await expect(highlight).not.toBeChecked();
		await menu.getByText('Group Files by Folder', { exact: true }).click();
		const toggleSelector = '[data-action-id="ash.sessions.changes.showFileList"] button';
		const toggleList = header.locator(toggleSelector);
		await choose('Show File List');
		const list = page.locator('.ash-session-changes-editor .ash-multi-diff-file-list');
		await expect(list).toBeVisible();
		await expect(toggleList).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(async () => (await list.boundingBox())!.x > (await comparison.boundingBox())!.x).toBe(true);
		await expect(page.locator('[data-part="titlebar"]').locator(toggleSelector)).toHaveCount(0);
		await expect(toggleList).toBeVisible();
		await expect(toggleList).toHaveAccessibleName('Toggle File List');
		await comparison.hover();
		await toggleList.hover();
		await expect(page.getByRole('tooltip')).toHaveAccessibleName(/Toggle File List.*Shift.*Y/i);
		await more.click();
		await expect(showFileList).toBeChecked();
		await expect(check).toBeVisible();
		const checkBounds = (await check.boundingBox())!;
		const labelBounds = (await showFileList.locator('.ash-button-label').boundingBox())!;
		const keys = (await shortcut.locator('kbd').boundingBox())!;
		expect(checkBounds.x - labelBounds.x - labelBounds.width).toBeGreaterThanOrEqual(24);
		expect(keys.x - checkBounds.x - checkBounds.width).toBeCloseTo(8, 0);
		await expectAlignedShortcuts();
		await page.keyboard.press('Escape');
		const listBounds = (await toggleList.boundingBox())!;
		const filesBounds = (await toggleFiles.boundingBox())!;
		const moreBounds = (await more.boundingBox())!;
		const gap = filesBounds.x - listBounds.x - listBounds.width;
		expect(gap).toBeGreaterThanOrEqual(0);
		expect(gap).toBeLessThan(16);
		expect(filesBounds).toEqual({ ...listBounds, x: moreBounds.x - listBounds.width - gap });
		expect(filesBounds.y + filesBounds.height / 2).toBe(moreBounds.y + moreBounds.height / 2);
		await toggleList.click();
		await expect(list).toBeHidden();
		await toggleList.click();
		await expect(list).toBeVisible();
		await expect(list.locator('.ash-tree')).toHaveAttribute('data-file-list-mode', 'tree');
		for (const category of ['Tests', 'Build', 'Generated']) await expect(list.getByText(category, { exact: true })).toBeAttached();
		const positionList = async (position: 'Left' | 'Right' | 'Top' | 'Bottom' | 'Floating') => {
			await more.click();
			await positionTrigger.hover();
			const positions = menu.filter({ has: page.getByRole('menuitemcheckbox', { name: 'Left', exact: true }) });
			await expect(positions.getByRole('menuitemcheckbox', { checked: true })).toHaveAccessibleName(await hint.innerText());
			await expect(positions.getByText('Automatic', { exact: true })).toHaveCount(0);
			await positions.getByRole('menuitemcheckbox', { name: position, exact: true }).click();
			await expect(toggleList).toHaveCount(1);
			const host = position === 'Left' ? '.ash-editor-header-primary' : '.ash-editor-title-actions';
			await expect(header.locator(host).locator(toggleSelector)).toBeVisible();
			expect(await centerX(more) - await centerX(toggleFiles)).toBe(moreBounds.x - filesBounds.x);
		};
		await page.setViewportSize({ width: 1152, height: 900 });
		const changesEditor = page.locator('.ash-session-changes-editor:visible');
		await expect.poll(async () => (await changesEditor.boundingBox())!.width).toBeLessThan(480);
		for (const side of ['Left', 'Right'] as const) {
			await positionList(side);
			const filesBox = (await list.boundingBox())!;
			const diffBox = (await comparison.boundingBox())!;
			expect(filesBox.y).toBe(diffBox.y);
			expect(filesBox.x < diffBox.x).toBe(side === 'Left');
			expect(diffBox.width).toBeGreaterThan(0);
			expect(filesBox.width + diffBox.width).toBeLessThanOrEqual((await changesEditor.boundingBox())!.width);
			if (side === 'Left') {
				const scope = header.locator('[data-action-id="chatEditing.versionsPicker"]');
				await expect(toggleList).toHaveAttribute('aria-pressed', 'true');
				const left = (await toggleList.boundingBox())!;
				expect(left.x + left.width).toBeLessThanOrEqual((await scope.boundingBox())!.x);
				await toggleList.click();
				await expect(list).toBeHidden();
				await expect(toggleList).toHaveAttribute('aria-pressed', 'false');
				expect((await toggleList.boundingBox())!.x).toBe(left.x);
				await toggleList.click();
				await expect(list).toBeVisible();
			}
		}
		await positionList('Bottom');
		await expect.poll(async () => (await list.boundingBox())!.y > (await comparison.boundingBox())!.y).toBe(true);
		await positionList('Floating');
		const floating = changesEditor.locator('.ash-floating-details');
		await expect(floating.locator('.ash-multi-diff-file-list')).toBeVisible();
		const handle = floating.getByRole('button', { name: 'Changes', exact: true });
		await expect(handle.locator('[data-ash-icon-id="diff-changes"]')).toBeVisible();
		const content = floating.locator('.ash-floating-file-list');
		await expect(content).toHaveCSS('border-bottom-left-radius', '12px');
		await expect(content).toHaveCSS('border-bottom-right-radius', '12px');
		await expect(content).toHaveCSS('overflow', 'clip');
		const start = (await floating.boundingBox())!;
		const bounds = (await changesEditor.boundingBox())!;
		expect(start.x).toBeGreaterThanOrEqual(bounds.x);
		expect(start.y).toBeGreaterThanOrEqual(bounds.y);
		expect(start.x + start.width).toBeLessThanOrEqual(bounds.x + bounds.width);
		expect(start.y + start.height).toBeLessThanOrEqual(bounds.y + bounds.height);
		await handle.press('ArrowLeft');
		expect((await floating.boundingBox())!.x).toBe(start.x - 10);
		const fullDiff = await comparison.boundingBox();
		await toggleList.click();
		await expect(floating).toHaveCount(0);
		expect(await comparison.boundingBox()).toEqual(fullDiff);
		await toggleList.click();
		await expect(floating).toBeVisible();
		await page.setViewportSize({ width: 1440, height: 900 });
		await positionList('Top');
		await expect(floating).toHaveCount(0);
		await expect.poll(async () => (await list.boundingBox())!.y < (await comparison.boundingBox())!.y).toBe(true);
		await toggleFiles.click();
		const first = comparison.locator('.stanza-multi-diff-editor-section').first();
		await expect(first).toHaveClass(/collapsed/);
		await expect(toggleFiles).toHaveAccessibleName('Expand All Files');
		await toggleFiles.click();
		await expect(first).not.toHaveClass(/collapsed/);
		await expect(toggleFiles).toHaveAccessibleName('Collapse All Files');
		await choose('Find in Changes');
		const find = page.getByRole('combobox', { name: 'Find in Changes', exact: true });
		await find.fill('old value test');
		await expect(page.getByRole('option').filter({ hasText: 'old value test/app.test.ts' })).toBeVisible();
		await find.press('Enter');
		await expect(find).toBeHidden();
		await choose('Go to File');
		const files = page.getByRole('combobox', { name: 'Go to File', exact: true });
		await files.fill('build/task');
		await files.press('Enter');
		await expect(files).toBeHidden();
		await choose('Reload');
		await expect(comparison).toBeVisible();
		await expect(comparison).toHaveClass(/word-wrapped/);
		await comparison.press('ControlOrMeta+Shift+y');
		await expect(list).toBeHidden();
		await comparison.press('ControlOrMeta+p');
		await expect(files).toBeVisible();
		await files.press('Escape');
		await comparison.press('ControlOrMeta+f');
		await expect(find).toBeVisible();
		await find.press('Escape');
	});
});
