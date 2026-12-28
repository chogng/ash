import { expect, type Locator } from '@playwright/test';
import { expectTabActionCentered } from '../../../../../../test/automation/editors.js';
import { expectVisibleFocusOutline } from '../../../../../../test/fixtures/browser/focusOutline.js';
import type { } from './fixtures/composite.page.js';
import { suite, test, setup } from 'mocha';
import { useBrowserTests } from '../../../../../../test/unit/browser/context.js';

suite('composite browser component', () => {
	const browserTests = useBrowserTests();
	for (const locale of ['en', 'zh-CN']) {
		test(`Agent Output follows the current session, clears only its text and opens exact log events (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/composite.html?output&agentOutput&locale=${locale}`);
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			await page.evaluate(async () => {
				await window.ashCompositeIntegration.open('ash.panel.output');
				window.ashCompositeIntegration.resize(1200, 360);
				window.ashCompositeIntegration.showOutputChannel('agent');
			});
			const channel = page.locator('[data-action-id="ash.output.selectChannel"] button');
			await expect(channel).toContainText('Agent');
			const output = page.locator('[data-view-id="ash.output"]');
			await expect(output).toContainText(locale === 'en' ? 'Turn started' : 'Turn 已开始');
			await expect(output).toContainText('Agent output fixture');
			const link = output.locator('.view-line').filter({ hasText: 'eventId=event-1' }).locator('span').last();
			await link.hover();
			await page.keyboard.down('ControlOrMeta');
			await expect(output.locator('.stanza-editor-link-target')).toHaveCount(1);
			await link.click();
			await page.keyboard.up('ControlOrMeta');
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.openedAgentEvents)).toEqual([{ sessionId: 'first', threadId: 'root', turnId: 'turn', eventId: 'event-1' }]);
			await page.locator('[data-action-id="ash.output.clear"] button').click();
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.outputState().text)).toBe('');
			const follow = page.locator('[data-action-id="ash.output.autoScroll"] button');
			if (await follow.getAttribute('aria-pressed') === 'true') await follow.click();
			await page.evaluate(() => window.ashCompositeIntegration.appendAgentEvent());
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.outputState().text)).toContain('eventId=event-2');
			expect(await page.evaluate(() => window.ashCompositeIntegration.outputState().text)).not.toContain('eventId=event-1');
			await expect(follow).toHaveAttribute('aria-pressed', 'false');
			await page.evaluate(() => window.ashCompositeIntegration.changeAgentSession('second'));
			await expect(output).toContainText('Agent output second');
			await expect(output).not.toContainText('Agent output fixture');
			await page.locator('.ash-workbench-panel').screenshot({ path: testInfo.outputPath(`agent-output-${locale}.png`) });
			expect(errors).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Output moves its filter between the title and body without losing focus (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/composite.html?output&locale=${locale}`);
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			await page.evaluate(async () => {
				await window.ashCompositeIntegration.open('ash.panel.output');
				window.ashCompositeIntegration.resize(1200, 320);
			});
			const panel = page.locator('.ash-workbench-panel');
			const title = panel.locator('.ash-panel-title-control');
			const input = panel.locator('.ash-output-filter-input');
			const filter = panel.locator('[data-action-id="ash.output.filter"] button');
			const follow = title.locator('[data-action-id="ash.output.autoScroll"] button');
			const clear = title.locator('[data-action-id="ash.output.clear"] button');
			await expect(title.locator('.ash-output-filter-input')).toBeVisible();
			await expect(input).toHaveAttribute('aria-label', locale === 'en' ? 'Filter Output' : '筛选输出');
			await expect(clear.locator('[data-ash-icon-id="clear-all"]')).toBeVisible();
			await expect(follow.locator('[data-ash-icon-id="follow"]')).toBeVisible();
			await expect(follow).toHaveAttribute('aria-pressed', 'true');
			await follow.click();
			await expect(follow).toHaveAttribute('aria-pressed', 'false');
			await page.evaluate(() => window.ashCompositeIntegration.appendOutput('new message while following is off'));
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.outputState().text)).toContain('new message while following is off');
			await expect(follow.locator('[data-ash-icon-id="follow"]')).toBeVisible();
			await follow.press('Enter');
			await expect(follow).toHaveAttribute('aria-pressed', 'true');
			await input.fill('restored');
			await input.evaluate(element => (element as HTMLInputElement).setSelectionRange(2, 5));
			for (const [width, inHeader] of [[480, false], [800, true], [420, false], [1200, true]] as const) {
				const height = 320;
				await page.evaluate(({ width, height }) => window.ashCompositeIntegration.resize(width, height), { width, height });
				await expect(input).toBeFocused();
				await expect(input).toHaveValue('restored');
				expect(await input.evaluate(element => [(element as HTMLInputElement).selectionStart, (element as HTMLInputElement).selectionEnd])).toEqual([2, 5]);
				await expect(title.locator('.ash-output-filter-input')).toHaveCount(inHeader ? 1 : 0);
				await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.outputState().filter)).toBe('restored');
				await expect.poll(() => title.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
				if (width === 480) await panel.screenshot({ path: testInfo.outputPath(`output-${locale}-narrow.png`) });
			}
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
				await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
				const colors = await input.evaluate(element => {
					const style = getComputedStyle(element.parentElement!);
					return { foreground: style.color, background: style.backgroundColor, border: style.borderTopColor };
				});
				expect(colors.foreground).not.toBe(colors.background);
				expect(colors.border).not.toBe('rgba(0, 0, 0, 0)');
				await panel.screenshot({ path: testInfo.outputPath(`output-${locale}-${theme}.png`) });
			}
			await input.press('Escape');
			await expect(input).toHaveValue('');
			await input.press('Tab');
			await expect(filter).toBeFocused();
			await filter.press('Enter');
			const errorOption = page.getByRole('menuitemcheckbox', { name: locale === 'en' ? 'Error' : '错误', exact: true });
			await expect(errorOption).toBeVisible();
			await errorOption.click();
			await expect(filter).toHaveAttribute('aria-label', locale === 'en' ? 'Filter Output (Filters Active)' : '筛选输出（已启用筛选条件）');
			await clear.click();
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.outputState().text)).toBe('');
			await expect(clear).toBeDisabled();
			expect(errors).toEqual([]);
		});
	}

	setup(async function () {
		const { page } = browserTests;

		await page.goto('/composite.html');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
	});

	test('Auxiliary Part sash stops at the hosted Chat minimum and releases it when Sessions closes', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?partWidth');
		await expect.poll(() => page.evaluate(() => window.ashPartWidthIntegration.state().minimum)).toBe(301);
		await page.evaluate(() => window.ashPartWidthIntegration.setMinimum(520));
		await expect.poll(() => page.evaluate(() => window.ashPartWidthIntegration.state())).toEqual({ minimum: 521, frameMinimum: 537, width: 537 });
		const sash = page.locator('#part-width-host .ash-grid > .ash-split-view > .ash-sash');
		const bounds = await sash.boundingBox();
		expect(bounds).not.toBeNull();
		await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
		await page.mouse.down();
		await page.mouse.move(bounds!.x + 250, bounds!.y + bounds!.height / 2, { steps: 10 });
		await page.mouse.up();
		await expect.poll(() => page.evaluate(() => window.ashPartWidthIntegration.state().width)).toBe(537);
		await sash.focus();
		await page.keyboard.press('ArrowRight');
		await expect.poll(() => page.evaluate(() => window.ashPartWidthIntegration.state().width)).toBe(537);
		const part = page.locator('#part-width-host .ash-workbench-auxiliarybar');
		await expect(part.getByLabel('First input')).toBeVisible();
		await expect.poll(() => part.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await page.locator('#part-width-host').screenshot({ path: browserTests.info.outputPath('auxiliary-part-minimum.png') });
		await page.evaluate(() => { window.ashPartWidthIntegration.setMinimum(300); window.ashPartWidthIntegration.resize(1); });
		await expect.poll(() => page.evaluate(() => window.ashPartWidthIntegration.state())).toEqual({ minimum: 301, frameMinimum: 317, width: 317 });
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`empty editor actions follow bindings and stay centered (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			await page.goto(`/composite.html?emptyEditor&locale=${locale}`);
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			const host = page.locator('#editor-tabs-host');
			const shortcuts = host.locator('.ash-editor-group-watermark-shortcuts');
			const entries = shortcuts.locator('.ash-editor-group-watermark-entries');
			const rows = entries.getByRole('button');
			const names = locale === 'zh-CN' ? ['打开文件', '在文件中搜索', '显示所有命令'] : ['Go to File', 'Search in Files', 'Show All Commands'];
			await expect(rows).toHaveCount(3);
			for (const name of names) await expect(entries.getByRole('button', { name, exact: true })).toBeVisible();
			await expect(shortcuts.getByRole('heading')).toHaveText(locale === 'zh-CN' ? '开始工作' : 'Start Working');
			const assertCentered = async () => {
				const content = (await host.locator('.ash-editor-group-content').boundingBox())!;
				const block = await entries.evaluate(element => {
					const bounds = element.getBoundingClientRect();
					const heading = element.previousElementSibling!;
					const top = getComputedStyle(heading).display === 'none' ? bounds.top : heading.getBoundingClientRect().top;
					return { x: bounds.x, width: bounds.width, y: top, height: bounds.bottom - top };
				});
				expect(block.x + block.width / 2).toBeCloseTo(content.x + content.width / 2, 0);
				expect(block.y + block.height / 2).toBeCloseTo(content.y + content.height / 2, 0);
				expect(block.x).toBeGreaterThanOrEqual(content.x + 24);
				expect(block.x + block.width).toBeLessThanOrEqual(content.x + content.width - 24);
				expect(block.y).toBeGreaterThanOrEqual(content.y);
				expect(block.y + block.height).toBeLessThanOrEqual(content.y + content.height);
			};
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
				await expect(rows.nth(0).locator('kbd')).toHaveText(process.platform === 'darwin' ? ['⌘', 'P'] : ['Ctrl', 'P']);
				await expect(rows.nth(1).locator('kbd')).toHaveText(process.platform === 'darwin' ? ['⇧', '⌘', 'F'] : ['Ctrl', 'Shift', 'F']);
				const caps = await entries.locator('kbd').evaluateAll(elements => elements.map(element => {
					const bounds = element.getBoundingClientRect();
					const style = getComputedStyle(element);
					return { width: bounds.width, height: bounds.height, background: style.backgroundColor };
				}));
				for (const cap of caps) {
					expect(cap.width).toBeGreaterThanOrEqual(20);
					expect(cap.height).toBe(20);
					expect(cap.background).not.toBe('rgba(0, 0, 0, 0)');
				}
				for (const [width, height] of [[800, 520], [320, 180]]) {
					await page.evaluate(([width, height]) => window.ashCompositeIntegration.resizeEditor(width!, height!), [width!, height!]);
					await assertCentered();
				}
				await page.evaluate(() => window.ashCompositeIntegration.resizeEditor(800, 520));
				await host.screenshot({ path: testInfo.outputPath(`${theme}-empty-editor.png`) });
			}
			await rows.nth(0).click();
			await rows.nth(1).focus();
			await rows.nth(1).press('Enter');
			await rows.nth(1).press('Tab');
			await expect(rows.nth(2)).toBeFocused();
			await expect(rows.nth(2)).toHaveCSS('outline-style', 'solid');
			await page.evaluate(() => window.ashCompositeIntegration.setWatermarkBinding('workbench.action.showCommands', 'F2'));
			await expect(rows.nth(2).locator('.ash-keybinding-label')).toHaveText('F2');
			await expect(rows.nth(2)).toBeFocused();
			await page.evaluate(() => window.ashCompositeIntegration.setWatermarkBinding('workbench.action.showCommands', null));
			await expect(rows.nth(2).locator('.ash-keybinding-label')).toHaveCount(0);
			await expect(rows.nth(2)).toBeFocused();
			await rows.nth(2).press('Space');
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.watermarkCommands)).toEqual([
				'workbench.action.quickOpen', 'workbench.action.findInFiles', 'workbench.action.showCommands',
			]);
			await page.evaluate(() => window.ashCompositeIntegration.openEditor('watermark'));
			await expect(shortcuts).toBeHidden();
			await expect(host.locator('.ash-editor-pane-host:visible')).toHaveCount(1);
			await page.evaluate(() => window.ashCompositeIntegration.closeEditor('watermark'));
			await expect(rows).toHaveCount(3);
			await assertCentered();
		});
	}

	test('activity badges keep compact icons readable, center label counts and retain full accessible descriptions', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		await page.goto('/composite.html?badges');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const tab = page.locator('#badge-icon [data-action-id="first"]');
		const badge = tab.locator('.ash-composite-bar-badge');
		const labelTab = page.locator('#badge-label [data-action-id="first"]');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			await expect(page.locator('#badge-icon')).toHaveAttribute('data-color-theme', theme);
			await expect(page.locator('#badge-label')).toHaveAttribute('data-color-theme', theme);
			await page.evaluate(() => window.ashCompositeIntegration.setBadge(13));
			await expect(badge).toHaveText('13');
			await expect(tab).toHaveAttribute('aria-label', 'first container, 13 changes');
			await expect(badge).toHaveAttribute('aria-hidden', 'true');
			const geometry = await tab.evaluate(element => {
				const tab = element.getBoundingClientRect();
				const badge = element.querySelector('.ash-composite-bar-badge')!.getBoundingClientRect();
				const icon = element.querySelector('.ash-icon')!.getBoundingClientRect();
				const style = getComputedStyle(element.querySelector('.ash-composite-bar-badge')!);
				return {
					height: badge.height,
					itemWidth: tab.width,
					itemHeight: tab.height,
					top: badge.top - tab.top,
					right: tab.right - badge.right,
					font: style.fontSize,
					weight: style.fontWeight,
					lineHeight: style.lineHeight,
					padding: style.padding,
					radius: style.borderRadius,
					inside: badge.left >= tab.left && badge.right <= tab.right && badge.top >= tab.top && badge.bottom <= tab.bottom,
					overlap: Math.max(0, Math.min(badge.right, icon.right) - Math.max(badge.left, icon.left)) * Math.max(0, Math.min(badge.bottom, icon.bottom) - Math.max(badge.top, icon.top)) / (icon.width * icon.height),
					foreground: style.color, background: style.backgroundColor, outline: style.outlineColor,
				};
			});
			expect(geometry).toMatchObject({ height: 13, itemWidth: 24, itemHeight: 24, top: 11, right: 0, font: '9px', weight: '600', lineHeight: '13px', padding: '0px 2px', radius: '16px' });
			expect(geometry.inside).toBe(true);
			expect(geometry.overlap).toBeLessThan(0.5);
			expect(geometry.foreground).not.toBe(geometry.background);
			if (theme.includes('high-contrast')) {
				expect(geometry.outline).not.toBe('rgba(0, 0, 0, 0)');
			}
			const labelGeometry = await labelTab.evaluate(element => {
				const label = element.querySelector('.ash-composite-bar-action')!.getBoundingClientRect();
				const badgeElement = element.querySelector('.ash-composite-bar-badge')!;
				const badge = badgeElement.getBoundingClientRect();
				const style = getComputedStyle(badgeElement);
				return { height: badge.height, gap: badge.left - label.right, center: (badge.top + badge.bottom - label.top - label.bottom) / 2, font: style.fontSize, padding: style.padding, radius: style.borderRadius, weight: style.fontWeight, lineHeight: style.lineHeight };
			});
			expect(labelGeometry).toEqual({ height: 16, gap: 2, center: 0, font: '10px', padding: '3px 5px', radius: '10px', weight: '400', lineHeight: '10px' });
			await tab.focus();
			await expect(tab).toHaveCSS('outline-style', 'solid');
			await expectVisibleFocusOutline(tab);
			await page.screenshot({ path: testInfo.outputPath(`${theme}-badges.png`) });
		}
		for (const [count, text] of [[999, '999'], [1000, '1K'], [1234, '1K+']] as const) {
			await page.evaluate(count => window.ashCompositeIntegration.setBadge(count), count);
			await expect(badge).toHaveText(text);
			await expect(tab).toHaveAttribute('aria-label', `first container, ${count} changes`);
			await expect(tab).toBeFocused();
			await expect(badge).toHaveCSS('font-size', count === 1000 ? '9px' : '8px');
			await expect(badge).toHaveCSS('padding', count === 1000 ? '0px 2px' : '0px 3px');
		}
		await page.evaluate(() => window.ashCompositeIntegration.setBadgeOrientation('vertical'));
		await expect(badge).toHaveCSS('height', '16px');
		await expect(badge).toHaveCSS('font-size', '9px');
		for (const compact of [false, true, false]) {
			await page.evaluate(compact => window.ashCompositeIntegration.setBadgeCompact(compact), compact);
			const geometry = await tab.evaluate(element => {
				const tab = element.getBoundingClientRect();
				const badgeElement = element.querySelector('.ash-composite-bar-badge')!;
				const badge = badgeElement.getBoundingClientRect();
				const style = getComputedStyle(badgeElement);
				return { itemHeight: tab.height, height: badge.height, top: badge.top - tab.top, right: tab.right - badge.right, padding: style.padding, radius: style.borderRadius, lineHeight: style.lineHeight };
			});
			expect(geometry).toEqual(compact
				? { itemHeight: 28, height: 13, top: 13, right: 6, padding: '0px 2px', radius: '9999px', lineHeight: '13px' }
				: { itemHeight: 48, height: 16, top: 24, right: 8, padding: '0px 4px', radius: '9999px', lineHeight: '16px' });
			const placement = await tab.evaluate(element => {
				const icon = element.querySelector('.ash-icon')!.getBoundingClientRect();
				const badge = element.querySelector('.ash-composite-bar-badge')!.getBoundingClientRect();
				return {
					iconWidth: icon.width, iconHeight: icon.height,
					rightOfIconCenter: badge.x + badge.width / 2 > icon.x + icon.width / 2,
					belowIconCenter: badge.y + badge.height / 2 > icon.y + icon.height / 2,
				};
			});
			expect(placement).toEqual({ iconWidth: compact ? 16 : 24, iconHeight: compact ? 16 : 24, rightOfIconCenter: true, belowIconCenter: true });
			await expectVisibleFocusOutline(tab);
			await page.screenshot({ path: testInfo.outputPath(`vertical-${compact ? 'compact' : 'default'}-badges.png`) });
		}
		await page.evaluate(() => window.ashCompositeIntegration.toggleBadge());
		await expect(badge).toHaveCount(0);
		await expect(tab).toBeFocused();
		await page.evaluate(() => window.ashCompositeIntegration.toggleBadge());
		await expect(badge).toHaveText('1K+');
		await tab.press('ArrowDown');
		await expect(page.locator('#badge-icon [data-action-id="second"]')).toBeFocused();
		await page.evaluate(() => window.ashCompositeIntegration.setBadge(0));
		await expect(badge).toHaveCount(0);
	});

	test('inactive activity icons use the theme foreground at full opacity', async () => {
		const { page } = browserTests;
		await page.goto('/composite.html?badges&modernBadges');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(async () => {
			window.ashCompositeIntegration.setBadgeOrientation('vertical');
			await window.ashCompositeIntegration.setEditorTheme('ash-light');
		});
		const tab = page.locator('#badge-icon [data-action-id="second"]');
		await expect(tab).toHaveAttribute('aria-selected', 'false');
		const icon = tab.locator('.ash-icon');
		await expect(tab.locator('.ash-composite-bar-action')).toHaveCSS('opacity', '1');
		await expect(icon).toHaveCSS('color', 'rgb(97, 97, 97)');
		await tab.hover();
		await expect(icon).not.toHaveCSS('color', 'rgb(97, 97, 97)');
	});

	test('modern activity badges preserve focus above the icon stacking context', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		await page.goto('/composite.html?badges&modernBadges');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(() => {
			window.ashCompositeIntegration.setBadgeOrientation('vertical');
			window.ashCompositeIntegration.setBadge(50);
		});
		const tab = page.locator('#badge-icon [data-action-id="first"]');
		const other = page.locator('#badge-icon [data-action-id="second"]');
		const readSelection = () => tab.evaluate(element => {
			const style = getComputedStyle(element, '::after');
			return { background: style.backgroundColor, outline: style.outlineStyle, color: style.outlineColor };
		});
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			await page.mouse.move(700, 600);
			const selectedStyle = await readSelection();
			await tab.hover();
			await expect.poll(readSelection).toEqual(selectedStyle);
			if (theme.includes('high-contrast')) {
				expect(selectedStyle.outline).toBe('solid');
				await other.hover();
				await expect.poll(() => other.evaluate(element => getComputedStyle(element, '::after').outlineStyle)).toBe('dashed');
			}
			await tab.focus();
			await tab.hover();
			await expectVisibleFocusOutline(tab);
			await tab.click({ trial: true });
			await testInfo.attach(`modern-activity-focus-${theme}`, { body: await tab.screenshot(), contentType: 'image/png' });
		}
	});

	test('connected editor tabs fill the title row and switch styles without losing keyboard focus', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.configureEditorTabs('connected');
			await window.ashCompositeIntegration.openEditor('alpha');
			await window.ashCompositeIntegration.openEditor('beta');
		});
		const host = page.locator('#editor-tabs-host');
		const tabs = host.locator('.ash-tab');
		const alpha = host.getByRole('tab', { name: 'alpha.ts', exact: true });
		const beta = host.getByRole('tab', { name: 'beta.ts', exact: true });
		const geometry = await tabs.evaluateAll(elements => {
			const row = elements[0]!.closest('.ash-editor-tabs-and-actions')!.getBoundingClientRect();
			const list = elements[0]!.closest('.ash-action-bar')!;
			return {
				gap: getComputedStyle(list).gap,
				tabs: elements.map(element => {
					const bounds = element.getBoundingClientRect();
					return { top: bounds.top - row.top, height: bounds.height, rowHeight: row.height, radius: getComputedStyle(element).borderRadius };
				}),
			};
		});
		expect(geometry.gap).toBe('0px');
		for (const tab of geometry.tabs) {
			expect(tab.top).toBe(0);
			expect(tab.height).toBe(tab.rowHeight);
			expect(tab.radius).toBe('0px');
		}
		await expect(alpha).toHaveCSS('font-weight', '400');
		await alpha.focus();
		await expect(alpha.locator('..')).toHaveCSS('outline-style', 'solid');
		await alpha.press('ArrowRight');
		await expect(beta).toBeFocused();
		await alpha.focus();
		await alpha.press('Enter');
		await expect(alpha).toHaveAttribute('aria-selected', 'true');
		await alpha.focus();
		const retained = await alpha.elementHandle();
		for (const style of ['pill', 'connected'] as const) {
			await page.evaluate(style => window.ashCompositeIntegration.configureEditorTabs(style), style);
			await expect(alpha).toBeFocused();
			expect(await retained!.evaluate(element => element.isConnected)).toBe(true);
			await expect(host.locator('.ash-ordinary-editor-tabs-row .ash-tab-list')).toHaveClass(new RegExp(`ash-tab-list-${style === 'connected' ? 'flush' : 'inset'}`));
		}
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			await expect(alpha.locator('..')).toHaveCSS('outline-style', 'solid');
			const colors = await tabs.evaluateAll(elements => elements.map(element => ({ background: getComputedStyle(element).backgroundColor, selection: getComputedStyle(element).borderTopColor })));
			if (theme.includes('high-contrast')) {
				expect(colors[0]!.selection).not.toBe('rgba(0, 0, 0, 0)');
				expect(colors[0]!.selection).not.toBe(colors[1]!.selection);
			} else {
				expect(colors[0]!.selection).toBe('rgba(0, 0, 0, 0)');
				expect(colors[0]!.background).not.toBe(colors[1]!.background);
			}
		}
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.openEditor('a-file-with-a-name-that-is-much-longer-than-the-fixed-editor-tab-width');
			await window.ashCompositeIntegration.configureEditorTabs('connected', 'fixed');
		});
		const longTab = host.getByRole('tab', { name: /a-file-with-a-name/ });
		const label = longTab.locator('.ash-icon-label-text');
		await expect(label).toHaveCSS('text-overflow', 'ellipsis');
		expect(await label.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
	});

	test('retained selectors keep keyboard activation and drag ordering connected to the live panes', async function () {
		const { page } = browserTests;
		const panel = page.locator('.ash-workbench-panel');
		const first = panel.getByRole('tab', { name: 'first container', exact: true });
		const second = panel.getByRole('tab', { name: 'second container', exact: true });
		const originalFirst = await first.elementHandle();
		const originalSecond = await second.elementHandle();
		await first.focus();
		await first.press('ArrowRight');
		await expect(second).toBeFocused();
		await expect(first).toHaveAttribute('aria-selected', 'true');
		await second.press('Enter');
		await expect(second).toHaveAttribute('aria-selected', 'true');
		await expect(panel.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
		await first.focus();
		await first.press('Space');
		await expect(first).toHaveAttribute('aria-selected', 'true');
		expect(await first.evaluate((element, original) => element === original, originalFirst)).toBe(true);
		expect(await second.evaluate((element, original) => element === original, originalSecond)).toBe(true);
		await first.dragTo(second, { targetPosition: { x: 100, y: 10 } });
		await expect.poll(() => panel.locator('.ash-composite-bar-destination').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('data-action-id')))).toEqual(['second', 'first']);
		expect(await first.evaluate((element, original) => element === original, originalFirst)).toBe(true);
		expect(await second.evaluate((element, original) => element === original, originalSecond)).toBe(true);
		await second.click();
		await expect(second).toHaveAttribute('aria-selected', 'true');
		await expect(panel.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`retained overflow selector restores keyboard focus and activates hidden views (${locale})`, async function () {
			const { page } = browserTests;
			await page.goto(`/composite.html?problems&locale=${locale}`);
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			await page.evaluate(() => window.ashCompositeIntegration.resize(240, 280));
			const panel = page.locator('.ash-workbench-panel');
			const overflow = panel.locator('.ash-composite-bar-overflow');
			await expect(overflow).toBeVisible();
			await expect(panel.locator('[role="tablist"] > .ash-overflow-action:last-child')).toHaveCount(1);
			await expect(overflow.locator('[data-ash-icon-id="ellipsis"]')).toBeVisible();
			const original = await overflow.elementHandle();
			await overflow.focus();
			await overflow.press('Enter');
			await expect(overflow).toHaveAttribute('aria-expanded', 'true');
			await expect(page.getByRole('menu')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(overflow).toBeFocused();
			await expect(overflow).toHaveAttribute('aria-expanded', 'false');
			await overflow.press('Enter');
			const second = page.getByRole('menuitemradio', { name: 'second container', exact: true });
			await expect(second).toHaveAttribute('aria-checked', 'false');
			await second.click();
			await expect(panel.getByRole('tab', { name: 'second container', exact: true })).toHaveAttribute('aria-selected', 'true');
			await expect(panel.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
			expect(await overflow.evaluate((element, previous) => element === previous, original)).toBe(true);
			await overflow.press('ArrowDown');
			await expect(page.getByRole('menu')).toBeVisible();
			await page.evaluate(() => window.ashCompositeIntegration.resize(800, 280));
			await expect(overflow).toHaveCount(0);
			await expect(page.getByRole('menu')).toBeHidden();
			await expect(panel.getByRole('tab', { name: 'first container', exact: true })).toBeVisible();
		});
	}

	test('badge updates retain unrelated selectors and their focused keyboard target', async function () {
		const { page } = browserTests;
		await page.goto('/composite.html?badges');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const second = page.locator('#badge-icon [data-action-id="second"]');
		const original = await second.elementHandle();
		await second.focus();
		for (const count of [13, 1234, 0]) {
			await page.evaluate(count => window.ashCompositeIntegration.setBadge(count), count);
			await expect(second).toBeFocused();
			expect(await second.evaluate((element, previous) => element === previous, original)).toBe(true);
		}
		await second.press('ArrowLeft');
		await expect(page.locator('#badge-icon [data-action-id="first"]')).toBeFocused();
	});

	test('Panel lays out active and retained panes before resize or activation returns', async function () {
		const { page } = browserTests;

		const samples = await page.evaluate(async () => {
			const fixture = window.ashCompositeIntegration;
			await fixture.open('first', true);
			fixture.resize(400, 300);
			const resized = fixture.geometry();
			await fixture.open('second', true);
			const activated = fixture.geometry();
			fixture.resize(600, 240);
			await fixture.open('first', true);
			const retained = fixture.geometry();
			fixture.hide();
			fixture.resize(300, 320);
			await fixture.open('first', true);
			return [resized, activated, retained, fixture.geometry()];
		});
		for (const sample of samples) {
			expect(sample.paneWidth, JSON.stringify(sample)).toBe(sample.hostWidth);
			expect(sample.paneHeight, JSON.stringify(sample)).toBe(sample.hostHeight);
		}
		await expect(page.getByRole('textbox', { name: 'First input' })).toBeFocused();
	});

	for (const reducedMotion of ['no-preference', 'reduce'] as const) {
		test(`pane headers and resize handles move together with ${reducedMotion} motion`, async function () {
			const { page } = browserTests;

			await page.emulateMedia({ reducedMotion });
			await page.goto('/composite.html?paneTransitions');
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			const host = page.locator('#pane-transitions');
			// A theme change must reach resting pane boundaries without hovering a resize handle.
			for (const color of ['rgb(40, 50, 60)', 'rgb(210, 220, 230)']) {
				const borders = await host.evaluate((element, color) => {
					element.style.setProperty('--ash-border', color);
					return [...element.querySelectorAll<HTMLElement>('.ash-split-view-pane')].map(pane => {
						const style = getComputedStyle(pane, '::before');
						return { content: style.content, height: style.height, width: style.width, color: style.backgroundColor, pointerEvents: style.pointerEvents };
					});
				}, color);
				expect(borders[0]!.content).toBe('none');
				for (const border of borders.slice(1)) {
					expect(border).toEqual({ content: '""', height: '1px', width: '300px', color, pointerEvents: 'none' });
				}
			}
			await host.evaluate(element => element.style.removeProperty('--ash-border'));
			for (const title of ['Changes', 'Graph', 'Agent Review', 'Changes']) {
				const button = host.getByRole('button', { name: title, exact: true });
				const expanded = await button.getAttribute('aria-expanded') === 'true';
				// Start recording at the click so protocol round trips cannot miss a short transition.
				const framesPromise = host.evaluate(async element => {
					await new Promise<void>(resolve => element.addEventListener('click', () => resolve(), { once: true, capture: true }));
					const split = element.querySelector<HTMLElement>('.ash-split-view')!;
					const origin = split.getBoundingClientRect().top;
					const panes = [...split.querySelectorAll<HTMLElement>(':scope > .ash-split-view-pane')];
					const sashes = [...split.querySelectorAll<HTMLElement>(':scope > .ash-sash')];
					const frames = [];
					for (let frame = 0; frame < 48; frame++) {
						await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
						const positions = panes.map(pane => ({ actual: pane.getBoundingClientRect().top - origin, allocated: Number.parseFloat(pane.style.top) }));
						const edges = panes.slice(0, -1).map((pane, index) => {
							const sash = sashes[index]!.getBoundingClientRect();
							return { bottom: pane.getBoundingClientRect().bottom, nextTop: panes[index + 1]!.getBoundingClientRect().top, sash: sash.top + sash.height / 2 };
						});
						frames.push({ positions, edges });
						if ([...panes, ...sashes].every(node => node.getAnimations().length === 0)) { break; }
					}
					return frames;
				});
				await button.click();
				await expect(button).toHaveAttribute('aria-expanded', String(!expanded));
				const frames = await framesPromise;
				for (const frame of frames) {
					for (const edge of frame.edges) {
						expect(edge.bottom).toBeCloseTo(edge.nextTop, 0);
						expect(edge.sash).toBeCloseTo(edge.nextTop, 0);
					}
				}
				for (const position of frames.at(-1)!.positions) {
					expect(position.actual).toBeCloseTo(position.allocated, 0);
				}
				if (title === 'Changes') {
					expect(frames.some(frame => frame.positions.some(position => Math.abs(position.actual - position.allocated) > 1))).toBe(reducedMotion === 'no-preference');
				}
			}
			const graph = host.getByRole('button', { name: 'Graph', exact: true });
			await graph.focus();
			await graph.press('ArrowLeft');
			await expect(graph).toHaveAttribute('aria-expanded', 'false');
			await expect(graph).toBeFocused();
			await graph.press('ArrowRight');
			await expect(graph).toHaveAttribute('aria-expanded', 'true');
			await expect(graph).toBeFocused();
		});
	}

	test('typed case aliases reuse the open editor pane and unsaved model', async function () {
		const { page } = browserTests;

		expect(await page.evaluate(() => window.ashCompositeIntegration.openFileAliases())).toEqual({ tabs: 1, models: 1, retained: true, text: 'unsaved content' });
		await expect(page.locator('.stanza-editor-line-text').filter({ hasText: 'unsaved content' })).toBeVisible();
	});

	test('typed case aliases reuse the modal editor pane and unsaved model', async function () {
		const { page } = browserTests;

		expect(await page.evaluate(() => window.ashCompositeIntegration.openFileAliases('modalGroup'))).toEqual({ tabs: 0, models: 1, retained: true, text: 'unsaved content' });
		await expect(page.getByRole('dialog')).toBeVisible();
		await expect(page.locator('.stanza-editor-line-text').filter({ hasText: 'unsaved content' })).toBeVisible();
	});

	test('modal editor honors requested size, fits small viewports and restores the next editor default', async function () {
		const { page } = browserTests;

		await page.evaluate(async () => {
			window.ashCompositeIntegration.resizeEditor(1000, 700);
			await window.ashCompositeIntegration.openModalEditor('default');
		});
		const modal = page.getByRole('dialog');
		const initial = (await modal.boundingBox())!;
		await page.evaluate(() => window.ashCompositeIntegration.openModalEditor('compact', { width: 560, height: 360 }));
		await expect(modal).toHaveCSS('width', '560px');
		await expect(modal).toHaveCSS('height', '360px');
		await page.evaluate(() => window.ashCompositeIntegration.openModalEditor('compact', { width: 600, height: 400 }));
		await expect(modal).toHaveCSS('width', '600px');
		await expect(modal).toHaveCSS('height', '400px');
		await page.setViewportSize({ width: 420, height: 280 });
		await page.evaluate(() => window.ashCompositeIntegration.resizeEditor(420, 280));
		await expect(modal).toHaveCSS('width', '396px');
		await expect(modal).toHaveCSS('height', '256px');
		await page.keyboard.press('Escape');
		await expect(modal).toBeHidden();
		await page.setViewportSize({ width: 1280, height: 720 });
		await page.evaluate(async () => {
			window.ashCompositeIntegration.resizeEditor(1000, 700);
			await window.ashCompositeIntegration.openModalEditor('next');
		});
		await expect(modal).toHaveCSS('width', `${initial.width}px`);
		await expect(modal).toHaveCSS('height', `${initial.height}px`);
	});

	test('content focus enters once, survives internal Tab navigation and leaves once', async function () {
		const { page } = browserTests;

		await page.evaluate(() => window.ashCompositeIntegration.openView('first.view'));
		await expect(page.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.state())).toEqual([
			{ id: 'first', title: 'first container', focused: true, retained: true },
			{ id: 'second', title: 'second container', focused: false, retained: true },
		]);
		await page.keyboard.press('Tab');
		await expect(page.getByRole('textbox', { name: 'Second input', exact: true })).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(page.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
		expect(await page.evaluate(() => window.ashCompositeIntegration.events)).toEqual(['first:focus']);
		await page.getByRole('button', { name: 'Outside content' }).focus();
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.events)).toEqual(['first:focus', 'first:blur']);
		expect(await page.evaluate(() => window.ashCompositeIntegration.state().map(state => state.focused))).toEqual([false, false]);
	});

	test('switching and hiding content releases focus while retaining the same control', async function () {
		const { page } = browserTests;

		await page.evaluate(() => window.ashCompositeIntegration.open('first', true));
		await page.evaluate(() => window.ashCompositeIntegration.open('second', true));
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.state().map(state => state.focused))).toEqual([false, true]);
		await page.evaluate(() => window.ashCompositeIntegration.hide());
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.state().map(state => state.focused))).toEqual([false, false]);
		await page.evaluate(() => window.ashCompositeIntegration.open('first', true));
		await expect(page.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
		expect(await page.evaluate(() => window.ashCompositeIntegration.state().map(state => state.retained))).toEqual([true, true]);
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.events)).toEqual([
			'first:focus', 'second:focus', 'first:blur', 'second:blur', 'first:focus',
		]);
	});

	test('disposed content stops reporting focus even if its old root is mounted again', async function () {
		const { page } = browserTests;

		await page.evaluate(() => window.ashCompositeIntegration.open('first', true));
		await page.getByRole('button', { name: 'Outside content' }).focus();
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.events)).toEqual(['first:focus', 'first:blur']);
		await page.evaluate(() => {
			window.ashCompositeIntegration.dispose();
			window.ashCompositeIntegration.reattachDisposed();
		});
		await page.getByRole('textbox', { name: 'Disposed input' }).focus();
		await expect(page.getByRole('textbox', { name: 'Disposed input' })).toBeFocused();
		await page.getByRole('button', { name: 'Outside content' }).focus();
		expect(await page.evaluate(() => window.ashCompositeIntegration.events)).toEqual(['first:focus', 'first:blur']);
	});

	test('panel tabs open the retained control, report focus intent and clear hidden active state', async function () {
		const { page } = browserTests;

		await page.getByRole('tab', { name: 'second container', exact: true }).click();
		await expect(page.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
		await page.evaluate(() => window.ashCompositeIntegration.hide());
		await page.evaluate(() => window.ashCompositeIntegration.open('second', true));
		await expect(page.getByRole('textbox', { name: 'First input', exact: true })).toBeFocused();
		expect(await page.evaluate(() => window.ashCompositeIntegration.partEvents)).toEqual([
			{ id: 'first', visible: false }, { id: 'second', visible: true, focus: true },
			{ id: 'second', visible: false }, { id: 'second', visible: true, focus: true },
		]);
		expect(await page.evaluate(() => window.ashCompositeIntegration.state().every(state => state.retained))).toBe(true);
	});

	test('real text editor panes report focus across tab switches and stop after closing', async function () {
		const { page } = browserTests;

		await page.evaluate(() => window.ashCompositeIntegration.openEditor('alpha'));
		const input = page.locator('.ash-editor-pane-host:visible .stanza-editor-input');
		await expect(input).toBeFocused();
		await page.evaluate(() => window.ashCompositeIntegration.openEditor('beta'));
		await expect(input).toBeFocused();
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.editorState())).toEqual([
			{ name: 'alpha', focused: false, visible: false, retained: true },
			{ name: 'beta', focused: true, visible: true, retained: true },
		]);
		await page.evaluate(() => window.ashCompositeIntegration.openEditor('alpha'));
		await expect(input).toBeFocused();
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.editorEvents)).toEqual(['alpha:focus', 'beta:focus', 'alpha:blur', 'alpha:focus', 'beta:blur']);
		await page.evaluate(() => window.ashCompositeIntegration.closeEditor('alpha'));
		await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.editorState()[0]!.focused)).toBe(false);
	});

	test('storage flush captures the live pane size and stops after the panel is disposed', async function () {
		const { page } = browserTests;

		const height = await page.locator('[data-view-id="first.view"]').evaluate(element => element.getBoundingClientRect().height);
		expect(height).toBeGreaterThan(0);
		expect(await page.evaluate(() => window.ashCompositeIntegration.flushPaneState())).toBeCloseTo(height, 0);
		await page.evaluate(() => window.ashCompositeIntegration.dispose());
		expect(await page.evaluate(() => window.ashCompositeIntegration.flushPaneState())).toBeUndefined();
	});


	test('Sessions replace conversation views while retaining the sibling draft and outside focus', async function () {
		const { page } = browserTests;

		await page.evaluate(() => window.ashSessionGridIntegration.show(['alpha', 'beta'], 'beta'));
		const host = page.locator('#session-grid');
		const alpha = host.getByRole('textbox', { name: 'alpha prompt', exact: true });
		await alpha.fill('Retained draft');
		await host.getByRole('textbox', { name: 'beta prompt', exact: true }).focus();
		const before = await alpha.boundingBox();
		await page.getByRole('button', { name: 'Outside content' }).focus();
		await page.evaluate(() => window.ashSessionGridIntegration.replace('gamma'));
		await expect(host.locator('.ash-editor-group, .ash-editor-title-control')).toHaveCount(0);
		await expect(host.getByRole('region')).toHaveCount(2);
		await expect(host.getByRole('tab')).toHaveCount(0);
		await expect(host.getByRole('textbox', { name: 'beta prompt', exact: true })).toHaveCount(0);
		await expect(host.getByRole('textbox', { name: 'gamma prompt', exact: true })).toBeVisible();
		await expect(alpha).toHaveValue('Retained draft');
		expect(await alpha.boundingBox()).toEqual(before);
		await expect(page.getByRole('button', { name: 'Outside content' })).toBeFocused();
		await alpha.focus();
		await expect(alpha).toBeFocused();
		expect(await page.evaluate(() => window.ashSessionGridIntegration.active())).toBe('alpha');
	});

	test('Sessions resize and restore their own grid without replacing the live conversation', async function () {
		const { page } = browserTests;

		await page.setViewportSize({ width: 1200, height: 1200 });
		await page.evaluate(() => window.ashSessionGridIntegration.show(['alpha', 'beta'], 'beta'));
		const host = page.locator('#session-grid');
		const alpha = host.getByRole('textbox', { name: 'alpha prompt', exact: true });
		const region = host.getByRole('region', { name: 'alpha', exact: true });
		await alpha.fill('Keep this draft');
		const retainedInput = (await alpha.elementHandle())!;
		const before = (await region.boundingBox())!.width;
		const sash = host.locator('.ash-sash').first();
		const bounds = (await sash.boundingBox())!;
		await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
		await page.mouse.down();
		await page.mouse.move(bounds.x - 100, bounds.y + bounds.height / 2, { steps: 5 });
		await page.mouse.up();
		await expect.poll(async () => (await region.boundingBox())!.width).toBeLessThan(before - 50);
		const resizedWidth = (await region.boundingBox())!.width;
		await expect(alpha).toHaveValue('Keep this draft');
		expect(await retainedInput.evaluate(element => element.isConnected && element === element.ownerDocument.querySelector('[aria-label="alpha prompt"]'))).toBe(true);
		await expect(alpha).toBeFocused();
		await page.reload();
		await page.waitForFunction(() => !!window.ashSessionGridIntegration);
		await page.evaluate(() => window.ashSessionGridIntegration.show(['alpha', 'beta'], 'beta'));
		await expect.poll(async () => (await region.boundingBox())!.width).toBeCloseTo(resizedWidth, 0);
		await expect(host.locator('.ash-editor-group, .ash-editor-title-control')).toHaveCount(0);
	});

	test('Sessions never become a document drop target', async function () {
		const { page } = browserTests;

		await page.setViewportSize({ width: 1200, height: 1200 });
		await page.evaluate(() => window.ashSessionGridIntegration.show(['conversation'], 'conversation'));
		const host = page.locator('#session-grid');
		const draft = host.getByRole('textbox', { name: 'conversation prompt', exact: true });
		await draft.fill('Keep this conversation');
		await page.evaluate(() => window.ashCompositeIntegration.openEditor('document'));
		const source = page.locator('.ash-tab').filter({ has: page.getByRole('tab', { name: 'document.ts', exact: true }) });
		const target = host.getByRole('region', { name: 'conversation', exact: true });
		const bounds = (await target.boundingBox())!;
		await source.dragTo(target, { targetPosition: { x: bounds.width / 2, y: bounds.height - 5 } });
		await expect(host.locator('.ash-editor-group')).toHaveCount(0);
		await expect(host.getByRole('region')).toHaveCount(1);
		await expect(draft).toHaveValue('Keep this conversation');
		await expect(page.getByRole('tab', { name: 'document.ts', exact: true })).toBeVisible();
	});

	test('Sessions expose Chinese conversation names without editor tab semantics', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?locale=zh-CN');
		await page.waitForFunction(() => !!window.ashSessionGridIntegration);
		await page.evaluate(() => window.ashSessionGridIntegration.show(['甲', '乙'], '乙'));
		const host = page.locator('#session-grid');
		await expect(host.getByRole('region', { name: '甲', exact: true })).toBeVisible();
		await expect(host.getByRole('region', { name: '乙', exact: true })).toBeVisible();
		await page.evaluate(() => window.ashSessionGridIntegration.replace('丙'));
		await expect(host.getByRole('region', { name: '甲', exact: true })).toBeVisible();
		await expect(host.getByRole('region', { name: '丙', exact: true })).toBeVisible();
		await expect(host.getByRole('region', { name: '乙', exact: true })).toHaveCount(0);
		await expect(host.locator('.ash-editor-group, .ash-editor-title-control')).toHaveCount(0);
		await expect(host.getByRole('region')).toHaveCount(2);
	});

	for (const reducedMotion of ['no-preference', 'reduce'] as const) {
		test(`rapidly reversed pane transitions never paint content across the next header (${reducedMotion})`, async function () {
			const { page } = browserTests;

			await page.emulateMedia({ reducedMotion });
			await page.goto('/composite.html?paneTransitions&locale=zh-CN');
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			const samples = await page.locator('#pane-transitions').evaluate(async host => {
				const panes = [...host.querySelectorAll<HTMLElement>('.ash-pane-view')];
				const buttons = panes.map(pane => pane.querySelector<HTMLButtonElement>('.ash-pane-view-header-button')!);
				const samples: { title: string; paintedBottom: number; nextHeaderTop: number; paneBottom: number; sash: number; }[] = [];
				for (let index = 0; index < 12; index++) {
					buttons[index % buttons.length]!.click();
					await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
					for (let paneIndex = 0; paneIndex < panes.length - 1; paneIndex++) {
						const pane = panes[paneIndex]!;
						const body = pane.querySelector<HTMLElement>('.ash-pane-view-content')!;
						if (body.hidden) { continue; }
						const paintedBottom = Math.min(body.getBoundingClientRect().bottom, pane.getBoundingClientRect().bottom, pane.parentElement!.getBoundingClientRect().bottom);
						const nextHeaderTop = panes[paneIndex + 1]!.querySelector('.ash-pane-view-header')!.getBoundingClientRect().top;
						const sash = host.querySelectorAll('.ash-sash')[paneIndex]!.getBoundingClientRect();
						samples.push({ title: buttons[paneIndex]!.textContent!, paintedBottom, nextHeaderTop, paneBottom: pane.parentElement!.getBoundingClientRect().bottom, sash: sash.top + sash.height / 2 });
					}
				}
				return samples;
			});
			expect(samples.length).toBeGreaterThan(0);
			for (const sample of samples) {
				expect(sample.paintedBottom, JSON.stringify(sample)).toBeLessThanOrEqual(sample.nextHeaderTop + 1);
				expect(sample.paneBottom, JSON.stringify(sample)).toBeCloseTo(sample.nextHeaderTop, 0);
				expect(sample.sash, JSON.stringify(sample)).toBeCloseTo(sample.nextHeaderTop, 0);
			}
		});
	}

	test('disposing a pane view cancels its pending geometry animations', async function () {
		const { page } = browserTests;

		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/composite.html?paneTransitions');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const states = await page.locator('#pane-transitions').evaluate(host => {
			host.querySelectorAll<HTMLButtonElement>('.ash-pane-view-header-button')[1]!.click();
			const animations = host.getAnimations({ subtree: true });
			window.ashCompositeIntegration.disposePaneTransitions();
			return animations.map(animation => animation.playState);
		});
		expect(states.length).toBeGreaterThan(0);
		expect(states.every(state => state === 'idle')).toBe(true);
	});

	test('short pane toggles synchronously update their overflow scrollbar', async function () {
		const { page } = browserTests;

		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.goto('/composite.html?paneTransitions&shortPanes');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const samples = await page.locator('#pane-transitions').evaluate(host => {
			const view = host.querySelector<HTMLElement>('.ash-pane-view-container')!;
			const viewport = view.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
			const scrollbar = view.querySelector<HTMLElement>('.ash-scrollbar-track-vertical')!;
			const buttons = host.querySelectorAll<HTMLButtonElement>('.ash-pane-view-header-button');
			const sample = () => ({
				height: viewport.scrollHeight,
				maximum: Number(scrollbar.getAttribute('aria-valuemax')),
				disabled: scrollbar.getAttribute('aria-disabled'),
			});
			const states = [sample()];
			for (const index of [1, 0, 1, 0]) {
				buttons[index]!.click();
				states.push(sample());
			}
			return states;
		});
		expect(samples).toEqual([
			{ height: 204, maximum: 84, disabled: 'false' },
			{ height: 324, maximum: 204, disabled: 'false' },
			{ height: 204, maximum: 84, disabled: 'false' },
			{ height: 120, maximum: 0, disabled: 'true' },
			{ height: 204, maximum: 84, disabled: 'false' },
		]);
	});

	test('pane bodies retain their allocated height while a sibling expands', async function () {
		const { page } = browserTests;

		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/composite.html?paneTransitions');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const samples = await page.locator('#pane-transitions').evaluate(async host => {
			const body = host.querySelector<HTMLElement>('.ash-pane-view-content')!;
			const pane = body.closest<HTMLElement>('.ash-split-view-pane')!;
			const before = body.getBoundingClientRect().height;
			host.querySelectorAll<HTMLButtonElement>('.ash-pane-view-header-button')[1]!.click();
			const allocated = Number.parseFloat(body.style.height);
			const heights: number[] = [];
			do {
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
				heights.push(body.getBoundingClientRect().height);
			} while (pane.getAnimations().length > 0);
			return { before, allocated, heights };
		});
		expect(samples.allocated).toBeLessThan(samples.before - 100);
		for (const height of samples.heights) {
			expect(height).toBeCloseTo(samples.allocated, 0);
		}
	});

	test('pane expansion starts from the visible boundary after synchronous content work', async function () {
		const { page } = browserTests;

		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/composite.html?paneTransitions');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const result = await page.locator('#pane-transitions').evaluate(async host => {
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			// A header click runs in an input task, outside the frame's animation callbacks.
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			const button = host.querySelectorAll<HTMLButtonElement>('.ash-pane-view-header-button')[1]!;
			const pane = button.closest<HTMLElement>('.ash-split-view-pane')!;
			const before = pane.getBoundingClientRect().height;
			button.click();
			// Expansion can synchronously create or lay out a view before its first paint.
			const workEnds = performance.now() + 40;
			while (performance.now() < workEnds) { /* Simulate that work without yielding a frame. */ }
			await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			const firstFrame = pane.getBoundingClientRect().height;
			await Promise.all(pane.getAnimations().map(animation => animation.finished));
			return { before, firstFrame, final: pane.getBoundingClientRect().height };
		});
		expect(result.firstFrame).toBeCloseTo(result.before, 0);
		expect(result.final).toBeGreaterThan(result.before + 100);
	});

	test('keyboard resizing cancels an in-progress pane transition and keeps the focused separator', async function () {
		const { page } = browserTests;

		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/composite.html?paneTransitions');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const result = await page.locator('#pane-transitions').evaluate(host => {
			const buttons = [...host.querySelectorAll<HTMLButtonElement>('.ash-pane-view-header-button')];
			for (const button of buttons) {
				if (button.getAttribute('aria-expanded') === 'false') { button.click(); }
			}
			const panes = [...host.querySelectorAll<HTMLElement>('.ash-split-view-pane')];
			const sash = host.querySelector<HTMLElement>('.ash-sash')!;
			const before = Number.parseFloat(panes[0]!.style.height);
			const wasAnimating = panes.some(pane => pane.getAnimations().length > 0);
			sash.focus();
			sash.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
			const boundary = sash.getBoundingClientRect();
			return {
				wasAnimating,
				animating: panes.some(pane => pane.getAnimations().length > 0),
				focused: sash === document.activeElement,
				delta: Number.parseFloat(panes[0]!.style.height) - before,
				bottom: panes[0]!.getBoundingClientRect().bottom,
				nextTop: panes[1]!.getBoundingClientRect().top,
				sash: boundary.top + boundary.height / 2,
			};
		});
		expect(result.wasAnimating).toBe(true);
		expect(result.animating).toBe(false);
		expect(result.focused).toBe(true);
		expect(result.delta).toBe(-10);
		expect(result.bottom).toBeCloseTo(result.nextTop, 0);
		expect(result.sash).toBeCloseTo(result.nextTop, 0);
	});


	test('Conversation title switches through history and preserves editor appearance and focus', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(() => window.ashCompositeIntegration.openEditor('alpha'));
		const host = page.locator('#chat-tabs-host');
		const title = host.getByRole('button', { name: 'Switch session: Chat alpha', exact: true });
		await expect(host.getByRole('tab')).toHaveCount(0);
		await title.focus();
		await title.press('Enter');
		await expect(title).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		const selected = host.getByRole('button', { name: 'Switch session: Chat beta', exact: true });
		await expect(selected).toBeFocused();
		await expect(selected).toHaveAttribute('aria-expanded', 'false');
		for (const style of ['pill', 'connected'] as const) {
			await page.evaluate(style => window.ashCompositeIntegration.configureEditorTabs(style, 'fixed'), style);
			await expect(selected).toBeFocused();
			await expect(host.getByRole('tab')).toHaveCount(0);
			const editorTitleHeight = await page.locator('#editor-tabs-host .ash-editor-tabs-and-actions').evaluate(element => getComputedStyle(element).height);
			await expect(host.locator('.ash-pane-composite-title')).toHaveCSS('height', editorTitleHeight);
		}
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			await expect(selected).toHaveCSS('outline-style', 'solid');
			await expect(selected).toHaveCSS('font-weight', '400');
		}
		await selected.press('Space');
		await page.keyboard.press('Escape');
		await expect(selected).toBeFocused();
		await expect(selected).toHaveAttribute('aria-expanded', 'false');
	});


	test('chat content width caps the conversation title without clipping its actions', async () => {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs&chatLinks');
		const host = page.locator('#chat-tabs-host');
		const title = host.locator('.ash-chat-view-title');
		await expect(title).toBeVisible();
		const initial = (await title.boundingBox())!;
		await title.evaluate(node => node.style.setProperty('--ash-chat-content-max-width', '320px'));
		await expect(title).toHaveCSS('width', '320px');
		const centered = (await title.boundingBox())!;
		expect(centered.x + centered.width / 2).toBeCloseTo(initial.x + initial.width / 2, 0);
		await expect(host.locator('.ash-chat-title-actions')).toBeVisible();
		await title.evaluate(node => node.style.setProperty('--ash-chat-content-max-width', '100%'));
		expect((await title.boundingBox())!.width).toBe(initial.width);
	});

	for (const locale of ['en', 'zh-CN']) test(`Conversation title menus copy their opening target and restore keyboard focus (${locale})`, async function () {
		const { page } = browserTests;

		await page.goto(`/composite.html?editorTabs&chatLinks${locale === 'zh-CN' ? '&locale=zh-CN' : ''}`);
		await page.waitForFunction(() => !!window.ashChatTitleIntegration);
		const host = page.locator('#chat-tabs-host');
		const title = host.locator('.ash-chat-view-title-button');
		const copyLabel = locale === 'en' ? 'Copy Chat Link' : '复制聊天链接';
		const copy = page.getByRole('menuitem', { name: copyLabel, exact: true });
		await title.click({ button: 'right' });
		await expect(copy).toBeVisible();
		await page.evaluate(() => window.ashChatTitleIntegration.select('chat-beta'));
		await copy.click();
		await expect.poll(() => page.evaluate(() => window.ashChatTitleIntegration.clipboard())).toEqual(['agent-host-session://local/open?sessionId=session&threadId=chat-alpha']);
		await title.focus();
		await title.press('Shift+F10');
		await expect(copy).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(copy).toBeHidden();
		await expect(title).toBeFocused();
		await host.getByRole('button', { name: locale === 'en' ? 'More Actions' : '更多操作', exact: true }).click();
		await expect(copy).toBeVisible();
		await copy.click();
		await expect.poll(() => page.evaluate(() => window.ashChatTitleIntegration.clipboard())).toEqual([
			'agent-host-session://local/open?sessionId=session&threadId=chat-alpha',
			'agent-host-session://local/open?sessionId=session&threadId=chat-beta',
		]);
		await title.press('Shift+F10');
		await expect(copy).toBeVisible();
		await page.evaluate(() => window.ashChatTitleIntegration.dispose());
		await expect(copy).toBeHidden();
		await expect(title).toHaveCount(0);
	});

	test('Modern sidebar overrides follow both parts and restore their theme defaults', async function () {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs&sidebarColors');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		const host = page.locator('#chat-tabs-host');
		const sidebars = [host.locator('.ash-workbench-sidebar'), host.locator('.ash-workbench-auxiliarybar')];
		const sticky = sidebars[0]!.locator('.ash-tree-sticky-container');
		for (const [theme, fallback] of [
			['ash-dark', 'rgb(37, 37, 38)'],
			['ash-light', 'rgb(248, 248, 248)'],
			['ash-high-contrast-dark', 'rgb(0, 0, 0)'],
			['ash-high-contrast-light', 'rgb(255, 255, 255)'],
		] as const) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			for (const part of sidebars) await expect(part).toHaveCSS('background-color', fallback);
			await host.evaluate(element => {
				element.style.setProperty('--ash-modern-sideBar-surface', '#203040');
				element.style.setProperty('--ash-modernSideBar-foreground', '#ffffff');
				element.style.setProperty('--ash-modernSideBar-border', '#7090a0');
			});
			for (const part of sidebars) {
				await expect(part).toHaveCSS('background-color', 'rgb(32, 48, 64)');
				await expect(part).toHaveCSS('color', 'rgb(255, 255, 255)');
				await expect(part).toHaveCSS('border-right-color', 'rgb(112, 144, 160)');
			}
			await expect(sticky).toHaveCSS('background-color', fallback);
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme, {
				'sideBarStickyScroll.background': '#456789',
			}), theme);
			await expect(sticky).toHaveCSS('background-color', 'rgb(69, 103, 137)');
			await expect(sidebars[0]!).toHaveCSS('background-color', 'rgb(32, 48, 64)');
			await host.evaluate(element => { element.classList.remove('modern-ui'); });
			for (const part of sidebars) await expect(part).toHaveCSS('background-color', fallback);
			await expect(sticky).toHaveCSS('background-color', 'rgb(69, 103, 137)');
			await host.evaluate(element => {
				element.style.removeProperty('--ash-modern-sideBar-surface');
				element.style.removeProperty('--ash-modernSideBar-foreground');
				element.style.removeProperty('--ash-modernSideBar-border');
				element.classList.add('modern-ui');
			});
		}
	});

	test('Modern window edge hands hover to the editor and terminal until the pointer leaves', async function () {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs&edgeScrollbar');
		await page.waitForFunction(() => !!window.ashEdgeScrollbarIntegration);
		const host = page.locator('#editor-tabs-host');
		const bounds = (await host.boundingBox())!;
		const edge = bounds.x + bounds.width - 1;
		const editorRail = host.locator('.stanza-editor:visible .ash-scrollbar-track-vertical');
		const terminalRail = host.locator('.xterm-scrollbar.xterm-vertical');
		for (const rail of [editorRail, terminalRail]) {
			const box = (await rail.boundingBox())!;
			const y = box.y + box.height / 2;
			await expect(rail).toHaveCSS('opacity', '0');
			await page.mouse.move(edge, y);
			await expect(rail).toHaveCSS('transition-duration', '0.1s');
			await expect(rail).toHaveCSS('opacity', '1');
			await page.mouse.move(box.x - 50, y);
			await expect(rail).toHaveCSS('pointer-events', 'auto');
			await page.mouse.move(bounds.x - 10, y);
			await expect(rail).toHaveCSS('pointer-events', 'none');
			await expect(rail).toHaveCSS('transition-duration', '0.8s');
			await expect(rail).toHaveCSS('opacity', '0');
		}
		const editorBox = (await editorRail.boundingBox())!;
		await page.mouse.move(edge, editorBox.y + 10);
		await expect(editorRail).toHaveAttribute('data-visibility', 'visible');
		await page.evaluate(() => window.ashEdgeScrollbarIntegration.disable());
		await expect(editorRail).toHaveAttribute('data-visibility', 'auto');
	});

	test('Modern window edge forwards editor and terminal thumb drags without jumping', async function () {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs&edgeScrollbar');
		await page.waitForFunction(() => !!window.ashEdgeScrollbarIntegration);
		const host = page.locator('#editor-tabs-host');
		const bounds = (await host.boundingBox())!;
		const edge = bounds.x + bounds.width - 1;
		const editorRail = host.locator('.stanza-editor:visible .ash-scrollbar-track-vertical');
		const terminalRail = host.locator('.xterm-scrollbar.xterm-vertical');
		const editorThumb = editorRail.locator('.ash-scrollbar-thumb');
		const terminalThumb = terminalRail.locator('.xterm-slider');
		const readEditor = async () => Number(await editorRail.getAttribute('aria-valuenow'));
		const readTerminal = () => page.evaluate(() => window.ashEdgeScrollbarIntegration.terminalPosition());
		for (const [rail, thumb, readPosition] of [[editorRail, editorThumb, readEditor], [terminalRail, terminalThumb, readTerminal]] as const) {
			const thumbBounds = (await thumb.boundingBox())!;
			const y = thumbBounds.y + thumbBounds.height / 2;
			await page.mouse.move(edge, y);
			await expect(rail).toHaveCSS('opacity', '1');
			const before = await readPosition();
			await page.mouse.down();
			expect(await readPosition()).toBe(before);
			await page.mouse.move(edge, y + 55, { steps: 5 });
			await page.mouse.up();
			await expect.poll(readPosition).toBeGreaterThan(before);
		}
		const arrow = terminalRail.locator('.xterm-arrow-down');
		const arrowBounds = (await arrow.boundingBox())!;
		await page.mouse.move(bounds.x - 10, arrowBounds.y);
		await expect(terminalRail).toHaveCSS('opacity', '0');
		const beforeArrow = await readTerminal();
		await page.mouse.click(edge, arrowBounds.y + arrowBounds.height / 2);
		await expect.poll(readTerminal).toBeGreaterThan(beforeArrow);

		const railBounds = (await editorRail.boundingBox())!;
		const trackY = railBounds.y + railBounds.height * 0.85;
		const beforeTrack = await readEditor();
		await page.mouse.click(edge, trackY);
		await expect.poll(readEditor).toBeGreaterThan(beforeTrack);

		const beforeOverlay = await readEditor();
		await host.evaluate((element, bounds) => {
			const overlay = document.createElement('div');
			overlay.id = 'edge-scrollbar-test-overlay';
			overlay.style.cssText = `position:fixed;left:${bounds.x}px;top:${bounds.y}px;width:${bounds.width}px;height:${bounds.height}px;z-index:999`;
			element.append(overlay);
		}, railBounds);
		await page.mouse.click(edge, trackY - 90);
		expect(await readEditor()).toBe(beforeOverlay);
		await expect(editorRail).toHaveCSS('pointer-events', 'none');
		await page.locator('#edge-scrollbar-test-overlay').evaluate(element => element.remove());

		await page.evaluate(() => window.ashEdgeScrollbarIntegration.setTerminalScrollbarVisible(false));
		const beforeHidden = await readTerminal();
		await page.mouse.click(edge, arrowBounds.y);
		expect(await readTerminal()).toBe(beforeHidden);
		await expect(terminalRail).toBeHidden();
		await page.evaluate(() => window.ashEdgeScrollbarIntegration.disable());
		await page.mouse.click(edge, trackY - 90);
		expect(await readEditor()).toBe(beforeOverlay);
	});

	test('Editor and conversation title share rounded outer corners across styles and themes', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(() => window.ashCompositeIntegration.openEditor('alpha'));
		const editorHost = page.locator('#editor-tabs-host');
		const chatHost = page.locator('#chat-tabs-host');
		const editorPart = editorHost.locator('.ash-workbench-editor');
		const chatPart = chatHost.locator('.ash-workbench-auxiliarybar');
		const editorTab = editorHost.getByRole('tab', { name: 'alpha.ts', exact: true });
		const chatTab = chatHost.getByRole('button', { name: 'Switch session: Chat alpha', exact: true });
		// A contrasting backdrop exposes paint escaping any rounded outer corner.
		for (const host of [editorHost, chatHost]) {
			await host.evaluate(element => { element.style.background = 'rgb(255, 0, 255)'; });
		}
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			for (const style of ['connected', 'pill'] as const) {
				await page.evaluate(style => window.ashCompositeIntegration.configureEditorTabs(style), style);
				for (const [part, tab] of [[editorPart, editorTab], [chatPart, chatTab]] as const) {
					await tab.focus();
					await expect(tab).toBeFocused();
					await expect(tab === editorTab ? tab.locator('..') : tab).toHaveCSS('outline-style', 'solid');
					await expect(part).toHaveCSS('border-radius', '8px');
					const screenshot = await part.screenshot();
					const corners = await page.evaluate(async base64 => {
						const image = new Image();
						image.src = `data:image/png;base64,${base64}`;
						await image.decode();
						const canvas = document.createElement('canvas');
						canvas.width = image.width;
						canvas.height = image.height;
						const context = canvas.getContext('2d')!;
						context.drawImage(image, 0, 0);
						return [[1, 1], [image.width - 2, 1], [1, image.height - 2], [image.width - 2, image.height - 2]].map(([x, y]) => [...context.getImageData(x!, y!, 1, 1).data]);
					}, screenshot.toString('base64'));
					expect(corners, `${theme}, ${style}, ${part === editorPart ? 'editor' : 'chat'}`).toEqual(Array.from({ length: 4 }, () => [255, 0, 255, 255]));
				}
				await expect(chatHost.getByRole('tab')).toHaveCount(0);
			}
		}
		for (const host of [editorHost, chatHost]) {
			await host.evaluate(element => { element.style.removeProperty('background'); });
		}
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.configureEditorTabs('connected');
			window.ashCompositeIntegration.setEditorTheme('ash-light');
		});
		await testInfo.attach('rounded-editor-title', { body: await editorPart.screenshot(), contentType: 'image/png' });
		await testInfo.attach('rounded-chat-title', { body: await chatPart.screenshot(), contentType: 'image/png' });
		for (const host of [editorHost, chatHost]) {
			await host.evaluate(element => { element.classList.remove('modern-ui'); });
		}
		for (const part of [editorPart, chatPart]) {
			await expect(part).toHaveCSS('border-radius', '0px');
		}
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`editor title menu operates on its group and restores layout (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			await page.goto(`/composite.html?editorMenu&locale=${locale}`);
			await page.waitForFunction(() => !!window.ashEditorTitleIntegration);
			const host = page.locator('#editor-tabs-host');
			const names = locale === 'zh-CN'
				? ['显示已打开的编辑器', '全部关闭', '关闭已保存', '启用预览编辑器', '锁定组', '配置编辑器']
				: ['Show Opened Editors', 'Close All', 'Close Saved', 'Enable Preview Editors', 'Lock Group', 'Configure Editors'];
			const menu = page.getByRole('menu');
			const primary = await page.evaluate(() => navigator.platform.includes('Mac') ? 'Meta' : 'Control');
			const primaryLabel = primary === 'Meta' ? '⌘' : 'Ctrl+';
			const openMenu = async (index = 0) => {
				await host.locator('.ash-editor-group').nth(index).locator('.ash-editor-title-actions [aria-haspopup="menu"]').click();
				await expect(menu).toBeVisible();
			};
			await page.evaluate(() => window.ashEditorTitleIntegration.open('first', true));
			await openMenu();
			const trigger = host.locator('.ash-editor-group').first().locator('.ash-editor-title-actions [aria-haspopup="menu"]');
			await expect(trigger).toHaveAttribute('aria-expanded', 'true');
			await page.mouse.click(2, 2);
			await expect(menu).toHaveCount(0);
			await expect(trigger).toHaveAttribute('aria-expanded', 'false');
			await expect(trigger).toBeFocused();
			await openMenu();
			await expect(menu.locator('[role^=menuitem] .ash-button-label')).toHaveText(names);
			await expect(menu.getByRole('menuitem', { name: names[1], exact: true }).locator('.ash-menu-keybinding kbd')).toHaveText([`${primaryLabel}K`, 'W']);
			await expect(menu.getByRole('menuitem', { name: names[2], exact: true }).locator('.ash-menu-keybinding kbd')).toHaveText([`${primaryLabel}K`, 'U']);
			await page.keyboard.press('Escape');
			await expect(trigger).toHaveAttribute('aria-expanded', 'false');
			await expect(trigger).toBeFocused();
			for (const key of ['Enter', 'Space']) {
				await trigger.press(key);
				await expect(menu).toBeVisible();
				await page.keyboard.press('Escape');
				await expect(menu).toHaveCount(0);
				await expect(trigger).toHaveAttribute('aria-expanded', 'false');
				await expect(trigger).toBeFocused();
			}
			await page.evaluate(() => window.ashEditorTitleIntegration.split());
			await page.evaluate(() => window.ashEditorTitleIntegration.open('second'));
			await openMenu(0);
			await menu.getByRole('menuitemcheckbox', { name: names[4], exact: true }).click();
			await expect.poll(() => page.evaluate(() => window.ashEditorTitleIntegration.state().groups.map(group => group.locked))).toEqual([true, false]);
			await openMenu(0);
			await expect(menu.getByRole('menuitemcheckbox', { name: names[4], exact: true })).toHaveAttribute('aria-checked', 'true');
			await menu.getByRole('menuitem', { name: names[0], exact: true }).click();
			await expect(page.locator('.ash-quick-pick-row-label')).toHaveText(['first.ts']);
			await page.keyboard.press('Escape');
			await openMenu(0);
			await menu.getByRole('menuitemcheckbox', { name: names[3], exact: true }).click();
			await page.evaluate(() => window.ashEditorTitleIntegration.open('kept', true));
			await expect.poll(() => page.evaluate(() => window.ashEditorTitleIntegration.state().groups[0]!.previews)).toEqual([false, false]);
			const groups = host.locator('.ash-editor-group');
			const before = await groups.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));
			await openMenu(0);
			const maximize = menu.getByRole('menuitem', { name: locale === 'zh-CN' ? '最大化组' : 'Maximize Group', exact: true });
			await expect(maximize.locator('.ash-menu-keybinding kbd')).toHaveText([`${primaryLabel}K`, `${primaryLabel}M`]);
			await page.keyboard.press('Escape');
			await host.getByRole('textbox', { name: 'kept.ts', exact: true }).focus();
			await page.keyboard.press(`${primary}+KeyK`);
			await page.keyboard.press(`${primary}+KeyM`);
			await expect.poll(() => page.evaluate(() => window.ashEditorTitleIntegration.state().groups.map(group => group.visible))).toEqual([true, false]);
			const maximized = await groups.nth(0).evaluate(element => ({ width: element.getBoundingClientRect().width, available: element.closest('.ash-grid')!.getBoundingClientRect().width }));
			// The Workbench frame reserves its border inside the Grid's CSS width.
			expect(maximized.width).toBeGreaterThan(before[0]! * 1.9);
			expect(maximized.available - maximized.width).toBeLessThanOrEqual(2);
			await openMenu(0);
			await menu.getByRole('menuitem', { name: locale === 'zh-CN' ? '还原组' : 'Unmaximize Group', exact: true }).click();
			await expect.poll(() => page.evaluate(() => window.ashEditorTitleIntegration.state().groups.map(group => group.visible))).toEqual([true, true]);
			const after = await groups.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));
			for (let index = 0; index < before.length; index++) expect(after[index]).toBeCloseTo(before[index]!, 0);
			await openMenu(0);
			await host.screenshot({ path: testInfo.outputPath(`editor-title-menu-${locale}.png`) });
			await page.keyboard.press('Escape');
			await host.getByRole('textbox', { name: 'kept.ts', exact: true }).focus();
			await page.keyboard.press(`${primary}+KeyK`);
			await page.keyboard.press('KeyU');
			await expect.poll(() => page.evaluate(() => window.ashEditorTitleIntegration.state().groups.flatMap(group => group.tabs))).toEqual(['first.ts', 'second.ts']);
			await page.evaluate(() => window.ashEditorTitleIntegration.split());
			await page.evaluate(async () => {
				await window.ashEditorTitleIntegration.open('close-all-a');
				await window.ashEditorTitleIntegration.open('close-all-b');
			});
			await host.getByRole('textbox', { name: 'close-all-b.ts', exact: true }).focus();
			await page.keyboard.press(`${primary}+KeyK`);
			await page.keyboard.press('KeyW');
			await expect.poll(() => page.evaluate(() => window.ashEditorTitleIntegration.state().groups.map(group => group.tabs))).toEqual([['first.ts', 'second.ts']]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Problems hosts its filter and actions in the Panel title (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/composite.html?problems&locale=${locale}`);
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			await page.evaluate(() => window.ashCompositeIntegration.open('ash.panel.problems'));
			const panel = page.locator('.ash-workbench-panel');
			const title = panel.locator('.ash-panel-title-control');
			const input = title.getByRole('textbox');
			const controls = title.locator('.ash-problems-controls');
			const sharedActions = title.locator('.ash-pane-composite-title-part-actions');
			const sharedActionIds = ['workbench.action.toggleMaximizedPanel', 'workbench.action.closePanel'];
			expect(await sharedActions.locator('[data-action-id]').evaluateAll(elements => elements.map(element => element.getAttribute('data-action-id')))).toEqual(sharedActionIds);
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
				await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
				await expect(panel).toHaveAttribute('data-color-theme', theme);
				const separator = sharedActions.getByRole('separator');
				await expect(separator).toBeVisible();
				await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
				const geometry = await separator.boundingBox();
				expect(geometry!.width).toBe(1);
				expect(geometry!.height).toBe(16);
				// Sample painted pixels so a present but imperceptible line cannot pass.
				const image = await title.screenshot();
				const titleBounds = (await title.boundingBox())!;
				const pixels = await page.evaluate(async ({ base64, x, y }) => {
					const image = new Image();
					image.src = `data:image/png;base64,${base64}`;
					await image.decode();
					const canvas = document.createElement('canvas');
					canvas.width = image.width;
					canvas.height = image.height;
					const context = canvas.getContext('2d')!;
					context.drawImage(image, 0, 0);
					const line = [...context.getImageData(x, y, 1, 1).data];
					const background = [...context.getImageData(x - 3, y, 1, 1).data];
					const luminance = (rgb: number[]) => rgb.slice(0, 3).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
					const values = [luminance(line), luminance(background)].sort((a, b) => b - a);
					return { line, background, contrast: (values[0]! + 0.05) / (values[1]! + 0.05) };
				}, { base64: image.toString('base64'), x: Math.round(geometry!.x - titleBounds.x), y: Math.round(geometry!.y + geometry!.height / 2 - titleBounds.y) });
				expect(pixels.line).not.toEqual(pixels.background);
				expect(pixels.contrast, theme).toBeGreaterThanOrEqual(3);

			}

			await expect(input).toBeVisible();
			await expect(panel.locator('.ash-problems .ash-problems-controls')).toHaveCount(0);
			const filter = title.getByRole('button', { name: locale === 'en' ? 'Filter' : '筛选', exact: true });
			const collapse = title.getByRole('button', { name: locale === 'en' ? 'Collapse All' : '全部折叠', exact: true });
			const copy = title.getByRole('button', { name: locale === 'en' ? 'Copy Problems' : '复制问题', exact: true });
			for (const width of [1200, 600, 300]) {
				await page.evaluate(width => window.ashCompositeIntegration.resize(width, 240), width);
				await expect.poll(() => title.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
				const [inputBounds, filterBounds, controlsBounds, titleBounds] = await Promise.all([input.boundingBox(), filter.boundingBox(), controls.boundingBox(), title.boundingBox()]);
				expect(filterBounds!.x).toBeGreaterThan(inputBounds!.x);
				expect(controlsBounds!.x + controlsBounds!.width).toBeLessThanOrEqual(titleBounds!.x + titleBounds!.width);
				await expect(copy).toBeInViewport();
			}
			await collapse.press('Enter');
			await expect(panel.locator('.ash-problems-file-heading').first()).toHaveAttribute('aria-expanded', 'false');
			await copy.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.copiedProblems[0]?.split('\n').length)).toBe(2);
			await input.fill('utils.ts');
			await copy.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashCompositeIntegration.copiedProblems.length)).toBe(2);
			const expectedPath = await page.evaluate(() => navigator.userAgent.includes('Windows') ? '\\project\\src\\utils.ts' : '/project/src/utils.ts');
			expect(await page.evaluate(() => window.ashCompositeIntegration.copiedProblems[1])).toContain(expectedPath);
			await page.evaluate(() => window.ashCompositeIntegration.resize(1000, 240));
			await page.evaluate(() => window.ashCompositeIntegration.setEditorTheme('ash-light'));
			await input.fill('');
			for (const heading of await panel.locator('.ash-problems-file-heading').all()) await heading.press('Enter');
			await testInfo.attach('problems-title', { body: await panel.screenshot(), contentType: 'image/png' });
			await input.fill('utils.ts');
			await page.evaluate(() => window.ashCompositeIntegration.open('first'));
			await expect(title.locator('.ash-problems-controls')).toHaveCount(0);
			expect(await sharedActions.locator('[data-action-id]').evaluateAll(elements => elements.map(element => element.getAttribute('data-action-id')))).toEqual(sharedActionIds);
			await expect(sharedActions.getByRole('separator')).toBeVisible();

			await page.evaluate(() => window.ashCompositeIntegration.open('ash.panel.problems'));
			await expect(input).toHaveValue('utils.ts');
			expect(errors).toEqual([]);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`Output saves its recording level as default and restores it after reload (${locale})`, async function () {
			const { page } = browserTests;
			const testInfo = browserTests.info;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/composite.html?output&logDefaults&locale=${locale}`);
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			await page.evaluate(() => window.ashCompositeIntegration.open('ash.panel.output'));
			const openLevels = async () => {
				await page.locator('[data-action-id="ash.output.more"] button').click();
				await page.locator('[data-action-id="ash.output.recordingLevel"]').getByRole('menuitem').focus();
				await page.keyboard.press('ArrowRight');
			};
			await openLevels();
			await page.locator('[data-action-id="ash.output.recordingLevel.trace"]').click();
			await openLevels();
			const save = page.getByRole('menuitem', { name: locale === 'en' ? 'Set As Default' : '设为默认', exact: true });
			await expect(save).toBeEnabled();
			await save.focus();
			await page.keyboard.press('Enter');
			await expect.poll(async () => (await page.evaluate(() => window.ashCompositeIntegration.logDefaultsState())).defaultLevel).toBe('trace');
			const saved = await page.evaluate(() => window.ashCompositeIntegration.logDefaultsState());
			expect(JSON.parse(saved.file)['log-level']).toEqual(['trace']);
			await page.reload();
			await page.waitForFunction(() => !!window.ashCompositeIntegration);
			await page.evaluate(() => window.ashCompositeIntegration.open('ash.panel.output'));
			const restored = await page.evaluate(() => window.ashCompositeIntegration.logDefaultsState());
			expect([restored.defaultLevel, restored.recordingLevel]).toEqual(['trace', 'trace']);
			await openLevels();
			await expect(save).toBeDisabled();
			await page.screenshot({ path: testInfo.outputPath(`default-log-level-${locale}.png`) });
			expect(errors).toEqual([]);
		});
	}

	test('selected connected editor tabs join the editor surface without a separator', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.configureEditorTabs('connected', 'fit', false);
			await window.ashCompositeIntegration.openEditor('alpha');
			await window.ashCompositeIntegration.openEditor('beta');
		});
		const title = page.locator('#editor-tabs-host .ash-editor-title-control');
		const tabs = title.getByRole('tab');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			for (const name of ['alpha.ts', 'beta.ts']) {
				const tab = tabs.filter({ hasText: name });
				await tab.click();
				await expect(tab).toHaveAttribute('aria-selected', 'true');
				await page.locator('#editor-tabs-host .stanza-editor:visible .stanza-editor-input').focus();
				await page.mouse.move(0, 0);
				const screenshot = await title.screenshot({ scale: 'css' });
				const colors = await title.evaluate(async (title, png) => {
					const image = new Image();
					image.src = `data:image/png;base64,${png}`;
					await image.decode();
					const canvas = document.createElement('canvas');
					canvas.width = image.width;
					canvas.height = image.height;
					const context = canvas.getContext('2d')!;
					context.drawImage(image, 0, 0);
					const titleBounds = title.getBoundingClientRect();
					return Array.from(title.querySelectorAll('.ash-tab')).map(item => {
						const bounds = item.getBoundingClientRect();
						const x = Math.floor(bounds.left + bounds.width / 2 - titleBounds.left);
						const y = Math.floor(bounds.bottom - titleBounds.top) - 1;
						const actual = Array.from(context.getImageData(x, y, 1, 1).data);
						const expectedColor = item.classList.contains('checked')
							? getComputedStyle(item).backgroundColor
							: getComputedStyle(title, '::after').backgroundColor;
						context.fillStyle = expectedColor;
						context.fillRect(0, 0, 1, 1);
						return { actual, expected: Array.from(context.getImageData(0, 0, 1, 1).data) };
					});
				}, screenshot.toString('base64'));
				expect(colors).toHaveLength(2);
				for (const color of colors) expect(color.actual).toEqual(color.expected);
			}
		}
		await testInfo.attach('selected-tab-separator', { body: await title.screenshot(), contentType: 'image/png' });
	});

	test('Modern editor tabs honor theme-defined active colors in Connected and Pill layouts', async function () {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(() => window.ashCompositeIntegration.openEditor('alpha'));
		const host = page.locator('#editor-tabs-host');
		const active = host.locator('.ash-tab.checked');
		const legacy = { 'tab.activeBackground': '#182838', 'tab.activeForeground': '#fff1c2' };
		const shared = { 'modernTab.activeBackground': '#234567', 'modernTab.activeForeground': '#f1f2f3' };
		const editor = { 'modernEditorTab.activeBackground': '#192e60', 'modernEditorTab.activeForeground': '#c1d2e3' };
		for (const style of ['connected', 'pill'] as const) {
			await page.evaluate(style => window.ashCompositeIntegration.configureEditorTabs(style), style);
			for (const [palette, background, foreground] of [
				[legacy, 'rgb(24, 40, 56)', 'rgb(255, 241, 194)'],
				[{ ...legacy, ...shared }, 'rgb(35, 69, 103)', 'rgb(241, 242, 243)'],
				[{ ...legacy, ...shared, ...editor }, 'rgb(25, 46, 96)', 'rgb(193, 210, 227)'],
			] as const) {
				await page.evaluate(palette => window.ashCompositeIntegration.setEditorTheme('ash-high-contrast-dark', palette), palette);
				await expect(active).toHaveCSS('background-color', background);
				await expect(active.getByRole('tab')).toHaveCSS('color', foreground);
				await page.keyboard.press('Tab');
				await active.getByRole('tab').focus();
				await expect(active).toHaveCSS('outline-style', 'solid');
			}
		}
		await host.evaluate(async element => {
			await window.ashCompositeIntegration.setEditorConfiguration('workbench.experimental.modernUI', false);
			element.classList.remove('modern-ui');
		});
		await expect(active).toHaveCSS('background-color', 'rgb(24, 40, 56)');
		await expect(active.getByRole('tab')).toHaveCSS('color', 'rgb(255, 241, 194)');
	});

	test('Modern editor tab hover and action colors apply in Connected and Pill layouts', async function () {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.openEditor('alpha');
			await window.ashCompositeIntegration.openEditor('beta');
			window.ashCompositeIntegration.setEditorTheme('ash-high-contrast-dark', {
				'modernTab.hoverBackground': '#234567',
				'modernEditorTab.hoverBackground': '#345678',
				'modernEditorTab.activeHoverBackground': '#345679',
				'modernEditorTab.hoverForeground': '#f5f6f7',
				'modernEditorTab.activeActionBackground': '#123456',
				'modernEditorTab.activeHoverActionBackground': '#456789',
				'modernEditorTab.hoverActionBackground': '#567890',
			});
		});
		const host = page.locator('#editor-tabs-host');
		const active = host.locator('.ash-tab.checked');
		const inactive = host.locator('.ash-tab:not(.checked)').first();
		for (const style of ['connected', 'pill'] as const) {
			await page.evaluate(style => window.ashCompositeIntegration.configureEditorTabs(style), style);
			await page.mouse.move(0, 0);
			await expect(active.locator('.ash-tab-actions .ash-button').first()).toHaveCSS('background-color', 'rgb(18, 52, 86)');
			await active.getByRole('tab').hover();
			await expect(active).toHaveCSS('background-color', 'rgb(52, 86, 121)');
			await expect(active.getByRole('tab')).toHaveCSS('color', 'rgb(245, 246, 247)');
			await expect(active.locator('.ash-tab-actions .ash-button').first()).toHaveCSS('background-color', 'rgb(69, 103, 137)');
			await inactive.getByRole('tab').hover();
			await expect(inactive).toHaveCSS('background-color', 'rgb(52, 86, 120)');
			await expect(inactive.locator('.ash-tab-actions .ash-button').first()).toHaveCSS('background-color', 'rgb(86, 120, 144)');
		}
	});

	test('Modern connected panel tabs use a custom outline independent of the pane frame', async function () {
		const { page } = browserTests;
		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(() => {
			document.body.classList.add('ash-workbench', 'modern-ui', 'ash-connected-pane-tabs');
			window.ashCompositeIntegration.setEditorTheme('ash-high-contrast-dark', { 'panelTitle.connectedTabsBorder': '#567890' });
		});
		const panel = page.locator('.ash-workbench-panel');
		const checked = panel.locator('.ash-composite-bar-item.checked');
		await expect(checked).toHaveCSS('box-shadow', /rgb\(86, 120, 144\)/u);
		await expect(panel.locator('.ash-panel-title-control')).toHaveCSS('border-bottom-color', 'rgb(86, 120, 144)');
		const frameColor = await panel.evaluate(element => getComputedStyle(element).borderTopColor);
		expect(frameColor).not.toBe('rgb(86, 120, 144)');
		await page.evaluate(() => { document.body.classList.remove('ash-connected-pane-tabs'); });
		await expect(checked).toHaveCSS('box-shadow', 'none');
	});

	test('editor tabs distinguish active, inactive and pinned surfaces across themes', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?editorTabs');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.configureEditorTabs('connected');
			await window.ashCompositeIntegration.openEditor('alpha');
			await window.ashCompositeIntegration.openEditor('beta');
		});
		const title = page.locator('#editor-tabs-host .ash-editor-title-control');
		const strip = title.locator('.ash-editor-tabs-and-actions');
		const active = strip.locator('.ash-tab.checked');
		const inactive = strip.locator('.ash-tab:not(.checked):not(.selected)').first();
		for (const [theme, documentColor, stripColor, inactiveColor] of [
			['ash-dark', 'rgb(30, 30, 30)', 'rgb(37, 37, 38)', 'rgb(37, 37, 38)'],
			['ash-light', 'rgb(255, 255, 255)', 'rgb(243, 243, 243)', 'rgb(238, 238, 238)'],
			['ash-high-contrast-dark', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)'],
			['ash-high-contrast-light', 'rgb(255, 255, 255)', 'rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
		] as const) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			await expect(strip).toHaveCSS('background-color', stripColor);
			await expect(active).toHaveCSS('background-color', documentColor);
			await expect(inactive).toHaveCSS('background-color', inactiveColor);
			const tab = active.getByRole('tab');
			await page.keyboard.press('Tab');
			await tab.focus();
			await expect(active).toHaveCSS('outline-style', 'solid');
			await page.evaluate(() => window.ashCompositeIntegration.setActiveEditorSticky(true));
			await expect(title.locator('.ash-sticky-editor-tabs-row .ash-tab.checked')).toHaveCSS('background-color', documentColor);
			await expect(strip).toHaveCSS('background-color', stripColor);
			await active.getByRole('button', { name: 'Unpin', exact: true }).click();
		}
	});

	test('pin commands follow the focused inactive tab and preserve editor selection', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?editorTabs&editorMenu');
		await page.waitForFunction(() => !!window.ashEditorTitleIntegration);
		await page.evaluate(async () => {
			await window.ashEditorTitleIntegration.open('first');
			await window.ashEditorTitleIntegration.open('second');
		});
		const title = page.locator('#editor-tabs-host .ash-editor-title-control');
		const firstName = 'first.ts';
		const secondName = 'second.ts';
		const first = title.getByRole('tab', { name: firstName, exact: true });
		const second = title.getByRole('tab', { name: secondName, exact: true });
		await first.focus();
		await first.press('Alt+Enter');
		await expect(title.locator('.ash-sticky-editor-tabs-row').getByRole('tab', { name: firstName!, exact: true })).toHaveCount(1);
		await expect(second).toHaveAttribute('aria-selected', 'true');
		await expect(first).toHaveAttribute('aria-selected', 'false');
		await expect(first).toBeFocused();
		await first.press('ControlOrMeta+k');
		await first.press('Shift+Enter');
		await expect(title.locator('.ash-sticky-editor-tabs-row .ash-tab')).toHaveCount(0);
		await expect(second).toHaveAttribute('aria-selected', 'true');
		await expect(first).toBeFocused();
		await first.press('Alt+Enter');
		await title.locator('.ash-sticky-editor-tabs-row').getByRole('button', { name: 'Unpin', exact: true }).click();
		await expect(title.locator('.ash-sticky-editor-tabs-row .ash-tab')).toHaveCount(0);
		await expect(second).toHaveAttribute('aria-selected', 'true');
		await expect(first).toHaveAttribute('aria-selected', 'false');
		await expect(first).toBeFocused();
	});

	test('pinned editor action stays Unpin on hover and returns the editor to the ordinary row', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?editorTabs&editorMenu');
		await page.waitForFunction(() => !!window.ashEditorTitleIntegration);
		await page.evaluate(() => window.ashEditorTitleIntegration.open('pinned'));

		const ordinary = page.locator('.ash-ordinary-editor-tabs-row .ash-tab.checked');
		await expect(ordinary).toHaveCount(1);
		await expect(ordinary.getByRole('tab')).toHaveAttribute('aria-label', 'pinned.ts');
		const untitledName = await ordinary.getByRole('tab').getAttribute('aria-label');
		await expect(ordinary.locator('.ash-tab-close-action')).toHaveCount(1);
		await expect(ordinary.getByRole('tab')).toHaveAttribute('aria-description', /Pin to pin/u);
		const colors = await ordinary.evaluate(element => {
			const reference = document.createElement('span');
			reference.style.background = 'var(--ash-editor-background)';
			element.append(reference);
			const editor = getComputedStyle(reference).backgroundColor;
			reference.remove();
			return { tab: getComputedStyle(element).backgroundColor, editor };
		});
		expect(colors.tab).toBe(colors.editor);
		await expect(ordinary).toHaveCSS('border-bottom-width', '0px');
		const close = ordinary.locator('.ash-tab-close-action button');
		await close.hover();
		await expect(close).toHaveCSS('border-radius', '4px');
		const closeGeometry = await close.evaluate(button => {
			const rect = button.getBoundingClientRect();
			const icon = button.querySelector('.ash-icon')!.getBoundingClientRect();
			return { width: rect.width, height: rect.height, iconWidth: icon.width, iconHeight: icon.height, left: icon.left - rect.left, right: rect.right - icon.right };
		});
		expect(closeGeometry).toEqual({ width: 22, height: 22, iconWidth: 16, iconHeight: 16, left: 3, right: 3 });
		await expectTabActionCentered(ordinary);

		await ordinary.getByRole('tab').press('Alt+Enter');
		const sticky = page.locator('.ash-sticky-editor-tabs-row .ash-tab.checked');
		await expect(sticky).toHaveCount(1);
		await expect(sticky).toHaveCSS('border-bottom-width', '0px');
		const unpin = sticky.getByRole('button', { name: 'Unpin', exact: true });
		await expect(sticky.locator('.ash-tab-close-action')).toHaveCount(0);
		await expect(unpin.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'pinned');
		await expect(sticky.getByRole('tab')).toHaveAttribute('aria-description', /Unpin to unpin/u);
		await page.mouse.move(0, 0);
		await sticky.getByRole('tab').blur();
		await expect(unpin).toBeVisible();
		await sticky.getByRole('tab').hover();
		await unpin.hover();
		await expectTabActionCentered(sticky);
		await expect(unpin.locator('.ash-icon')).toBeVisible();
		await expect(unpin.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'pinned');
		await expect(sticky.getByRole('button', { name: /^Close /u })).toHaveCount(0);
		await unpin.click();
		await expect(page.locator('.ash-sticky-editor-tabs-row .ash-tab')).toHaveCount(0);
		await expect(ordinary.getByRole('tab')).toHaveAttribute('aria-label', untitledName!);
		await ordinary.getByRole('tab').press('Alt+Enter');
		await unpin.focus();
		await expectTabActionCentered(sticky);
		await unpin.press('Enter');
		await expect(page.locator('.ash-sticky-editor-tabs-row .ash-tab')).toHaveCount(0);
		await expect(ordinary.getByRole('tab')).toBeFocused();
		await ordinary.locator('.ash-tab-close-action button').click();
		await expect(page.getByRole('tab', { name: untitledName! })).toHaveCount(0);
	});

	test('editor title scrollbars preserve overflow, focus and clipping through size and visibility changes', async function () {
		const { page } = browserTests;

		await page.goto('/composite.html?editorTabs&editorMenu');
		await page.waitForFunction(() => !!window.ashCompositeIntegration);
		await page.evaluate(async () => {
			await window.ashCompositeIntegration.configureEditorTabs('connected', 'fit', true);
			for (let index = 1; index <= 9; index++) await window.ashCompositeIntegration.openEditor(`tab-${index}`);
		});
		const title = page.locator('#editor-tabs-host .ash-editor-title-control');
		const tabs = title.locator('.ash-ordinary-editor-tabs-row .ash-tab-list');
		const breadcrumbs = title.locator('.ash-breadcrumbs-widget');
		const current = breadcrumbs.getByRole('button').last();
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashCompositeIntegration.setEditorTheme(theme), theme);
			await current.focus();
			await current.press('End');
			await expect(current).toBeFocused();
			await expect(current).toHaveCSS('outline-style', 'solid');
			expect(await current.evaluate(element => {
				const probe = document.createElement('span');
				probe.style.color = 'var(--ash-focusBorder)';
				element.append(probe);
				try { return getComputedStyle(element).outlineColor === getComputedStyle(probe).color; }
				finally { probe.remove(); }
			})).toBe(true);
		}
		await tabs.evaluate(element => { (element as HTMLElement).style.width = '220px'; });
		await breadcrumbs.evaluate(element => { Object.assign((element as HTMLElement).style, { width: '60px', flex: 'none' }); });
		const tabViewport = tabs.locator('.ash-scrollbar-viewport');
		const breadcrumbViewport = breadcrumbs.locator('.ash-scrollbar-viewport');
		const tabBar = tabs.getByRole('scrollbar', { name: 'Horizontal scrollbar', includeHidden: true });
		const breadcrumbBar = breadcrumbs.getByRole('scrollbar', { name: 'Horizontal scrollbar', includeHidden: true });
		const selected = tabs.locator('.ash-tab.checked');
		const identity = await selected.getByRole('tab').getAttribute('id');
		const originalViewport = await tabViewport.elementHandle();
		for (const [viewport, bar] of [[tabViewport, tabBar], [breadcrumbViewport, breadcrumbBar]]) {
			await expect.poll(() => viewport.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth, overflow: element.scrollWidth > element.clientWidth }))).toMatchObject({ overflow: true });
			await expect(bar).toHaveCSS('height', '3px');
		}
		const changeSetting = async (key: string, option: string): Promise<void> => {
			await page.evaluate(({ key, value }) => window.ashCompositeIntegration.setEditorConfiguration(`workbench.editor.titleScrollbar${key}`, value), { key, value: option.toLowerCase() });
		};
		const exercise = async (viewport: Locator, bar: Locator): Promise<void> => {
			await viewport.evaluate(element => { element.scrollLeft = 0; });
			await viewport.hover();
			await page.mouse.wheel(0, 60);
			await expect.poll(() => viewport.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
			await bar.focus();
			await expect(bar).toHaveCSS('opacity', '1');
			await bar.press('Home');
			await expect.poll(() => viewport.evaluate(element => element.scrollLeft)).toBe(0);
			const thumb = await bar.locator('.ash-scrollbar-thumb').boundingBox();
			expect(thumb).not.toBeNull();
			await page.mouse.move(thumb!.x + thumb!.width / 2, thumb!.y + thumb!.height / 2);
			await page.mouse.down();
			await page.mouse.move(thumb!.x + thumb!.width / 2 + 30, thumb!.y + thumb!.height / 2);
			await page.mouse.move(thumb!.x + thumb!.width / 2 + 30, thumb!.y + 50);
			await expect(bar).toHaveCSS('opacity', '1');
			await page.mouse.up();
			await expect.poll(() => viewport.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
		};
		await exercise(tabViewport, tabBar);
		await exercise(breadcrumbViewport, breadcrumbBar);
		await changeSetting('Sizing', 'Large');
		await expect(tabBar).toHaveCSS('height', '10px');
		await expect(breadcrumbBar).toHaveCSS('height', '8px');
		await expect(selected.getByRole('tab')).toHaveAttribute('id', identity!);
		expect(await tabViewport.evaluate((element, previous) => element === previous, originalViewport)).toBe(true);

		await page.mouse.move(0, 0);
		await page.getByRole('button', { name: 'Outside content', exact: true }).focus();
		await expect(tabBar).toHaveCSS('opacity', '0');
		await expect(breadcrumbBar).toHaveCSS('opacity', '0');
		await exercise(tabViewport, tabBar);
		await exercise(breadcrumbViewport, breadcrumbBar);
		await tabViewport.evaluate(element => { element.scrollLeft = 0; });
		await expect(selected).toHaveClass(/connected-tab-right-clipped/u);
		await selected.getByRole('tab').focus();
		await expect.poll(() => selected.evaluate(tab => {
			const viewport = tab.closest('.ash-scrollbar-viewport')!.getBoundingClientRect();
			const bounds = tab.getBoundingClientRect();
			return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1;
		})).toBe(true);
		await expect(selected).not.toHaveClass(/connected-tab-right-clipped/u);
		await expect(selected).toHaveCSS('border-bottom-width', '0px');
		await changeSetting('Visibility', 'Visible');
		await page.mouse.move(0, 0);
		await page.getByRole('button', { name: 'Outside content', exact: true }).focus();
		await expect(tabBar).toHaveCSS('opacity', '1');
		await expect(breadcrumbBar).toHaveCSS('opacity', '1');
		await changeSetting('Visibility', 'Hidden');
		await expect(tabBar).toBeHidden();
		await expect(breadcrumbBar).toBeHidden();
		await selected.getByRole('tab').press('Alt+Enter');
		const sticky = title.locator('.ash-sticky-editor-tabs-row .ash-tab-list');
		await expect(sticky).toHaveCSS('--ash-scrollbar-size', '10px');
		await expect(sticky.locator('.ash-scrollbar-track-horizontal')).toBeHidden();
		await changeSetting('Sizing', 'Default');
		await expect(sticky).toHaveCSS('--ash-scrollbar-size', '3px');
		await changeSetting('Visibility', 'Auto');
		await expect(tabBar).not.toBeHidden();
	});
});
