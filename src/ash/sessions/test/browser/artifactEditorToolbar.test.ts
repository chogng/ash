import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';

suite('Canvas editor toolbar reuses shared action views', () => {
	const browser = useBrowserTests();
	test('centers the bottom surface and reserves its insets without editor styles', async () => {
		const { page } = browser;
		await page.goto('/artifactEditorToolbar.html');
		const host = page.locator('main');
		const toolbar = host.locator('.ash-floating-toolbar');
		await expect(toolbar).toBeVisible();
		for (const width of [900, 375, 180]) {
			await host.evaluate((element, width) => {
				element.style.width = width + 'px';
				element.style.height = '320px';
			}, width);
			await expect.poll(() => toolbar.evaluate(element => {
				const bounds = element.closest('main')!.getBoundingClientRect();
				const tools = element.getBoundingClientRect();
				return {
					centered: Math.abs(bounds.left + bounds.right - tools.left - tools.right) < 1,
					bottom: bounds.bottom - tools.bottom,
					fits: tools.left >= bounds.left + 8 && element.scrollWidth <= element.clientWidth + 1,
				};
			})).toEqual({ centered: true, bottom: 16, fits: true });
		}
		await page.evaluate(() => window.ashArtifactEditorToolbarFixture.dispose());
		await expect(host.locator('.ash-floating-toolbar-bottom')).toHaveCount(0);
		await expect(host).not.toHaveClass(/ash-floating-toolbar-host/);
	});

	test('floating buttons follow the Agent Window toolbar size when it changes', async () => {
		const { page } = browser;
		await page.goto('/artifactEditorToolbar.html');
		const host = page.locator('main.ash-sessions-window');
		const select = host.getByRole('button', { name: 'Select (V)', exact: true });
		const dropdown = host.getByRole('button', { name: 'Selection tools', exact: true });
		await expect(select).toBeVisible();
		for (const override of ['30px', '']) {
			await host.evaluate((node, value) => node.style.setProperty('--ash-toolbar-actionSize', value), override);
			const size = override || '28px';
			await expect(select).toHaveCSS('width', size);
			await expect(select).toHaveCSS('height', size);
			await expect(dropdown).toHaveCSS('height', size);
			await expect(dropdown.locator('.ash-icon-chevron-down-micro')).toHaveCSS('font-size', '8px');
		}
	});

	for (const theme of ['light', 'dark', 'hcDark', 'hcLight']) {
		test(`document toolbar follows the window surface in ${theme}`, async () => {
			const { page } = browser;
			await page.goto(`/artifactEditorToolbar.html?theme=${theme}&document`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const appearance = await page.locator('.ash-floating-toolbar').evaluate(element => {
				const styles = getComputedStyle(element);
				const reference = element.ownerDocument.createElement('div');
				reference.style.backgroundColor = 'var(--ash-menu-background)';
				reference.style.color = 'var(--ash-foreground)';
				element.parentElement!.append(reference);
				const expected = getComputedStyle(reference);
				const result = { background: styles.backgroundColor, foreground: styles.color, expectedBackground: expected.backgroundColor, expectedForeground: expected.color, shadow: styles.boxShadow };
				reference.remove();
				return result;
			});
			assert.equal(appearance.background, appearance.expectedBackground);
			assert.equal(appearance.foreground, appearance.expectedForeground);
			if (theme.startsWith('hc')) assert.equal(appearance.shadow, 'none');
		});

		test(`preserves grouped choices, geometry and keyboard focus in ${theme}`, async () => {
			const { page } = browser;
			await page.goto(`/artifactEditorToolbar.html?theme=${theme}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const tools = page.getByRole('toolbar', { name: 'Canvas tools', exact: true });
			const select = tools.getByRole('button', { name: 'Select (V)', exact: true });
			const dropdown = tools.getByRole('button', { name: 'Selection tools', exact: true });
			const geometry = await select.evaluate(main => {
				const arrow = main.closest('.ash-split-action')!.querySelector('.ash-split-action-dropdown button')!;
				const primary = main.getBoundingClientRect();
				const secondary = arrow.getBoundingClientRect();
				return { width: primary.width, height: primary.height, arrowWidth: secondary.width, arrowHeight: secondary.height, gap: secondary.left - primary.right, labelDisplay: getComputedStyle(main.querySelector('.ash-icon-label-container')!).display };
			});
			assert.deepEqual(geometry, { width: 28, height: 28, arrowWidth: 16, arrowHeight: 28, gap: 2, labelDisplay: 'none' });
			await expect(dropdown.locator('.ash-icon-chevron-down-micro')).toHaveCSS('font-size', '8px');
			await expect(tools.locator('.ash-split-action.separated')).toHaveCount(2);
			await expect(page.locator('.ash-floating-toolbar .ash-icon-label-container:visible')).toHaveCount(0);
			await expect(select).toHaveAttribute('aria-pressed', 'true');
			await expect(select.locator('[data-ash-icon-id="cursor-filled"]')).toBeVisible();
			await expect(tools.getByRole('button', { name: 'Move canvas (H)', exact: true })).toHaveCount(0);
			await tools.getByRole('button', { name: 'Text (T)', exact: true }).click();
			await expect(select.locator('[data-ash-icon-id="cursor"]')).toBeVisible();
			await select.click();
			await select.focus();
			await select.press('ArrowRight');
			await expect(dropdown).toBeFocused();
			await dropdown.press('ArrowDown');
			await expect(dropdown).toHaveAttribute('aria-expanded', 'true');
			const current = page.getByRole('menuitemradio', { name: 'Select (V)', exact: true, checked: true });
			await expect(current.locator('.ash-menu-leading-slot [data-ash-icon-id="cursor-filled"]')).toBeVisible();
			await expect(current.locator('.ash-menu-trailing-check > [data-ash-icon-id="check-large"]')).toBeVisible();
			await expect(page.getByRole('menuitemradio', { name: 'Move canvas (H)', exact: true }).locator('[data-ash-icon-id="hand"]')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(dropdown).toBeFocused();
			await dropdown.press('ArrowLeft');
			await expect(select).toBeFocused();
			await dropdown.click();
			await page.getByRole('menuitemradio', { name: 'Move canvas (H)', exact: true }).click();
			const hand = tools.getByRole('button', { name: 'Move canvas (H)', exact: true });
			await expect(select).toHaveCount(0);
			await expect(hand).toHaveAttribute('aria-pressed', 'true');
			await expect(hand.locator('[data-ash-icon-id="hand"]')).toBeVisible();
			await tools.getByRole('button', { name: 'Pen (P)', exact: true }).click();
			await expect(hand).toHaveAttribute('aria-pressed', 'false');
			await expect(hand.locator('[data-ash-icon-id="hand"]')).toBeVisible();
			await hand.click();
			await expect(hand).toHaveAttribute('aria-pressed', 'true');
			await expect(page.locator('output')).toHaveText('hand/design');
			await page.evaluate(() => window.ashArtifactEditorToolbarFixture.setBusy(true));
			await expect(hand).toBeDisabled();
			await expect(dropdown).toBeDisabled();
			await page.evaluate(() => { window.ashArtifactEditorToolbarFixture.setBusy(false); window.ashArtifactEditorToolbarFixture.setCodeMode(true); });
			await expect(hand).toBeDisabled();
			await page.evaluate(() => window.ashArtifactEditorToolbarFixture.setCodeMode(false));
			await expect(hand).toBeEnabled();
			await dropdown.click();
			await page.evaluate(() => window.ashArtifactEditorToolbarFixture.dispose());
			await expect(page.getByRole('menu')).toHaveCount(0);
			await expect(page.locator('.ash-floating-toolbar button')).toHaveCount(0);
		});
	}

	test('shares one overflow menu across contributions, tools and modes as the host shrinks', async () => {
		const { page } = browser;
		await page.goto('/artifactEditorToolbar.html?contributions');
		const host = page.locator('main');
		const toolbar = host.locator('.ash-floating-toolbar');
		const more = toolbar.getByRole('button', { name: 'More Actions', exact: true });
		const resize = (width: number) => host.evaluate((node, width) => { node.style.width = width + 'px'; }, width);
		const inspect = toolbar.getByRole('button', { name: 'Inspect artifact', exact: true });
		await expect(inspect).toBeVisible();
		await resize(300);
		await expect(more).toHaveCount(1);
		await expect(inspect).toHaveCount(0);
		await expect(toolbar.getByRole('button', { name: 'Shape tools' })).toBeVisible();
		await more.click();
		await page.getByRole('menuitem', { name: 'Inspect artifact', exact: true }).click();
		await expect(page.locator('output')).toHaveText('originating-artifact');

		// Leave room for one split button and More Actions after the shared side insets.
		await resize(134);
		await expect(toolbar.getByRole('button', { name: 'Shape tools' })).toHaveCount(0);
		await expect(toolbar.getByRole('button', { name: 'Select (V)', exact: true })).toBeVisible();
		await expect(more).toHaveCount(1);
		assert.ok(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
		await more.press('ArrowDown');
		await expect(page.getByRole('menuitemradio', { name: 'Design', exact: true, checked: true })).toBeVisible();
		const shapes = page.getByRole('menuitem', { name: 'Shape tools', exact: true });
		await shapes.press('ArrowRight');
		await page.getByRole('menuitemradio', { name: 'Ellipse', exact: true }).press('Enter');
		await expect(page.locator('output')).toHaveText('ellipse/design');
		await more.press('ArrowDown');
		await shapes.press('ArrowRight');
		await expect(page.getByRole('menuitemradio', { name: 'Ellipse', checked: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();

		await page.evaluate(() => window.ashArtifactEditorToolbarFixture.setBusy(true));
		await more.click();
		await expect(shapes).toBeDisabled();
		await page.keyboard.press('Escape');
		await page.evaluate(() => window.ashArtifactEditorToolbarFixture.setBusy(false));
		await resize(900);
		await expect(more).toHaveCount(0);
		await expect(inspect).toBeVisible();
		await expect(toolbar.getByRole('button', { name: 'Ellipse', exact: true })).toHaveAttribute('aria-pressed', 'true');
	});

	test('reserves space for a growing navigation control without resizing the host', async () => {
		const { page } = browser;
		await page.goto('/artifactEditorToolbar.html?navigation');
		const toolbar = page.locator('.ash-floating-toolbar');
		const navigation = toolbar.getByRole('navigation');
		const more = toolbar.getByRole('button', { name: 'More Actions', exact: true });
		await expect(navigation).toBeVisible();
		await toolbar.evaluate(node => { node.parentElement!.style.width = (node.getBoundingClientRect().width + 64) + 'px'; });
		await expect(more).toHaveCount(0);
		await navigation.evaluate(node => { node.style.width = '180px'; });
		await expect(more).toHaveCount(1);
		await expect(navigation).toBeVisible();
		assert.ok(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth));
		await navigation.evaluate(node => { node.style.removeProperty('width'); });
		await expect(more).toHaveCount(0);
	});

	test('keeps translated names on icon-only primary actions', async () => {
		const { page } = browser;
		await page.goto('/artifactEditorToolbar.html?locale=zh-CN');
		const tools = page.getByRole('toolbar', { name: '画布工具', exact: true });
		await expect(tools.getByRole('button', { name: '选区（V）', exact: true })).toBeVisible();
		await tools.getByRole('button', { name: '选择工具', exact: true }).click();
		await expect(page.getByRole('menuitemradio', { name: '移动画布（H）', exact: true })).toBeVisible();
	});

	test('registered actions share originating context, visibility and menu lifecycle', async () => {
		const { page } = browser;
		await page.goto('/artifactEditorToolbar.html?contributions');
		const inspect = page.getByRole('button', { name: 'Inspect artifact', exact: true });
		await inspect.click();
		await expect(page.locator('output')).toHaveText('originating-artifact');
		const surface = page.getByText('Artifact surface', { exact: true });
		await surface.focus();
		await surface.press('Shift+F10');
		const item = page.getByRole('menuitem', { name: 'Inspect artifact', exact: true });
		await expect(item).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(surface).toBeFocused();
		await surface.click({ button: 'right' });
		await expect(item).not.toBeFocused();
		await item.click();
		await expect(page.locator('output')).toHaveText('originating-artifact');
		await page.evaluate(() => window.ashArtifactEditorToolbarFixture.setKind('docs'));
		await expect(inspect).toHaveCount(0);
		await surface.click({ button: 'right' });
		await expect(page.getByRole('menu')).toHaveCount(0);
		await page.evaluate(() => window.ashArtifactEditorToolbarFixture.setKind('design'));
		await surface.press('Shift+F10');
		await expect(item).toBeVisible();
		await page.evaluate(() => window.ashArtifactEditorToolbarFixture.hideMenu());
		await expect(page.getByRole('menu')).toHaveCount(0);
		await surface.press('Shift+F10');
		await expect(item).toBeVisible();
		await page.evaluate(() => window.ashArtifactEditorToolbarFixture.dispose());
		await expect(page.getByRole('menu')).toHaveCount(0);
	});
});
