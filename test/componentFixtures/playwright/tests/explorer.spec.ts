import { expect, test } from '@playwright/test';

test('Explorer groups themes and filters by source without losing the current preview', async ({ page }) => {
	await page.goto('/componentExplorer.html');
	const navigation = page.getByRole('navigation');
	const search = page.getByRole('searchbox', { name: 'Filter fixtures' });
	await expect(navigation.getByRole('link', { name: 'Button', exact: true })).toHaveAttribute('aria-current', 'page');
	const catalog = await page.evaluate(() => window.componentExplorer.catalog);
	const paths = new Set(catalog.map(item => item.id.slice(0, item.id.lastIndexOf('/'))));
	await expect(navigation.getByRole('link')).toHaveCount(paths.size);
	await search.fill('no such component');
	await expect(page.getByText('No matching components')).toBeVisible();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('Button');
	await search.fill('inputbox/inputbox.ts');
	await expect(navigation.getByRole('link', { name: 'InputBox', exact: true })).toBeVisible();
	await expect(navigation.getByRole('link', { name: 'Button', exact: true })).toHaveCount(0);
	await navigation.getByRole('link', { name: 'SearchBox' }).press('Enter');
	const frame = page.frameLocator('#preview');
	const field = frame.getByRole('searchbox', { name: 'Search sessions' });
	await expect(field).toHaveAttribute('placeholder', 'Search sessions');
	await expect(frame.locator('.ash-input-box-search .ash-input-box-leading-icon')).toBeVisible();
	await field.fill('release notes');
	await expect(field).toHaveValue('release notes');
	await expect(page.locator('#source')).toContainText('inputbox/inputbox.ts');
	await page.getByRole('combobox', { name: 'presentation' }).selectOption('filter');
	await expect(frame.locator('.ash-input-box-filter')).toBeVisible();
	await expect(frame.locator('.ash-input-box-leading-icon')).toHaveCount(0);
	await expect(page.locator('#example')).toContainText("presentation: 'filter'");
	await expect(page.locator('#fixture-filter')).toHaveValue('inputbox/inputbox.ts');
});

test('Playground keeps the preview, URL and copied example in sync', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await page.goto('/componentExplorer.html?fixture=actions/Button/ash-light&presentation=invalid&disabled=yes');
	const frame = page.frameLocator('#preview');
	const button = frame.getByRole('button');
	const sample = page.locator('#example');
	await expect(button).toHaveAccessibleName('New session');
	await expect(button).toBeEnabled();
	await expect(sample).toContainText("presentation: 'primary'");
	await expect(page).not.toHaveURL(/invalid|disabled/);
	const root = await frame.locator('[data-fixture-target]').elementHandle();
	await page.getByRole('checkbox', { name: 'busy' }).check();
	await expect(button).toHaveAttribute('aria-busy', 'true');
	await expect(sample).toContainText('busy: true');
	const pendingFill = await button.evaluate(element => getComputedStyle(element).backgroundColor);
	await button.hover();
	await expect(button).toHaveCSS('background-color', pendingFill);
	await button.press('Enter');
	await expect(button).toBeFocused();
	await page.getByRole('combobox', { name: 'presentation' }).selectOption('danger');
	await page.getByRole('combobox', { name: 'content' }).selectOption('Icon only');
	await page.getByRole('checkbox', { name: 'disabled' }).check();
	expect(await root!.evaluate(node => node.isConnected)).toBe(true);
	await expect(button).toHaveAccessibleName('Delete');
	await expect(button).toBeDisabled();
	await expect(sample).toContainText('icon: Lxicon.trash');
	await expect(sample).toContainText('iconOnly: true');
	await expect(sample).toContainText('enabled: false');
	await page.getByRole('button', { name: 'Copy code' }).click();
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await sample.textContent());
	await page.getByRole('combobox', { name: 'Theme' }).selectOption('ash-high-contrast-dark');
	await page.getByRole('combobox', { name: 'Width' }).selectOption('320');
	await page.getByRole('button', { name: 'Copy link' }).click();
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-color-theme', 'ash-high-contrast-dark');
	await expect(frame.locator('html')).toHaveAttribute('data-color-theme', 'ash-high-contrast-dark');
	await expect(frame.locator('section')).toHaveCSS('width', '320px');
	await expect(button).toBeDisabled();
	await expect(button).toHaveAccessibleName('Delete');
	await page.getByRole('button', { name: 'Reset', exact: true }).press('Enter');
	await expect(button).toBeEnabled();
	await expect(button).toHaveAccessibleName('New session');
	await expect(button).not.toHaveAttribute('aria-busy');
	await expect(page).not.toHaveURL(/presentation|disabled|busy|content=/);
	await expect(page.getByRole('combobox', { name: 'presentation' })).toBeFocused();
});

test('Production controls retain native input, popup and keyboard behavior', async ({ page }) => {
	await page.goto('/componentExplorer.html?fixture=forms/Checkbox/ash-dark');
	const frame = page.frameLocator('#preview');
	const checkbox = frame.getByRole('checkbox');
	await expect(checkbox).toBeChecked();
	await checkbox.press('Space');
	await expect(checkbox).not.toBeChecked();
	const navigation = page.getByRole('navigation');
	await navigation.getByRole('link', { name: 'Switch' }).click();
	await frame.getByRole('switch').press('Space');
	await expect(frame.getByRole('switch')).not.toBeChecked();
	await navigation.getByRole('link', { name: 'InputBox' }).click();
	const input = frame.getByRole('textbox', { name: 'Project name' });
	await expect(input).toBeEditable();
	await page.getByRole('combobox', { name: 'state' }).selectOption('Read only');
	await expect(input).not.toBeEditable();
	await expect(input).toBeEnabled();
	await page.getByRole('combobox', { name: 'Width' }).selectOption('320');
	await expect(frame.locator('section')).toHaveCSS('width', '320px');
	await page.getByRole('combobox', { name: 'content' }).selectOption('Long text');
	await expect(input).toHaveValue(/across multiple repositories/);
	expect(await input.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
	expect(await frame.locator('section').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
	await navigation.getByRole('link', { name: 'SelectBox' }).click();
	await frame.getByRole('combobox', { name: 'Environment' }).press('Enter');
	await expect(frame.getByRole('option', { name: 'Cloud' })).toHaveAttribute('aria-disabled', 'true');
	await page.getByRole('checkbox', { name: 'compactIndicator' }).check();
	await expect(frame.getByRole('option')).toHaveCount(0);
	await navigation.getByRole('link', { name: 'SegmentedControl' }).click();
	await frame.getByRole('button', { name: 'All' }).press('ArrowRight');
	const active = frame.getByRole('button', { name: 'Active' });
	await expect(active).toBeFocused();
	await expect(active).toHaveAttribute('aria-pressed', 'false');
	await active.press('Enter');
	await expect(active).toHaveAttribute('aria-pressed', 'true');
	await navigation.getByRole('link', { name: 'Badge' }).click();
	await expect(frame.getByText('Preview')).toBeVisible();
	await expect(page).toHaveURL(/ash-dark/);
});

test('Disabled control examples preserve their public enabled option and native state', async ({ page }) => {
	const frame = page.frameLocator('#preview');
	for (const [path, selector] of [
		['actions/Button', 'button'],
		['forms/Checkbox', 'input'],
		['forms/Switch', 'input'],
		['forms/SelectBox', 'button'],
		['forms/SearchBox', 'input'],
		['forms/Textarea', 'textarea'],
		['navigation/SegmentedControl', 'button'],
	]) {
		await page.goto(`/componentExplorer.html?fixture=${path}/ash-dark&disabled=true`);
		await expect(page.locator('#example')).toContainText('enabled: false');
		const targets = frame.locator(selector);
		await expect(targets.first()).toBeDisabled();
		await expect(targets.last()).toBeDisabled();
		await page.getByRole('button', { name: 'Reset', exact: true }).click();
		await expect(targets.first()).toBeEnabled();
		await expect(targets.last()).toBeEnabled();
	}
});

test('Only Agent Window previews resolve the window palette', async ({ page }) => {
	await page.goto('/componentExplorer.html?fixture=foundations/Colors/ash-dark');
	const frame = page.frameLocator('#preview');
	const foreground = frame.locator('.fixture-token').filter({ hasText: '--ash-foreground' }).first();
	await expect(foreground.locator('.fixture-swatch')).toHaveCSS('background-color', 'rgb(236, 236, 235)');
	await expect(foreground).toContainText('#ececeb');
	await page.getByRole('combobox', { name: 'Host' }).selectOption('shared');
	await expect(foreground.locator('.fixture-swatch')).toHaveCSS('background-color', 'rgb(204, 204, 204)');
	await expect(foreground).toContainText('#cccccc');
});

test('Foundation examples follow theme changes and keep token names selectable', async ({ page }) => {
	await page.goto('/componentExplorer.html?fixture=foundations/Colors/ash-light');
	const frame = page.frameLocator('#preview');
	const foreground = frame.locator('.fixture-token').filter({ hasText: '--ash-foreground' }).first();
	await expect(foreground).toBeVisible();
	const color = await foreground.locator('.fixture-swatch').evaluate(node => getComputedStyle(node).backgroundColor);
	await page.getByRole('combobox', { name: 'Theme' }).selectOption('ash-dark');
	await expect(frame.locator('html')).toHaveAttribute('data-color-theme', 'ash-dark');
	await expect(foreground.locator('.fixture-swatch')).not.toHaveCSS('background-color', color);
	await expect(foreground).toHaveCSS('user-select', 'text');
	await page.getByRole('link', { name: 'Spacing' }).click();
	await expect(frame.locator('.fixture-token').filter({ hasText: '--ash-spacing-size160' }).locator('.fixture-swatch')).toHaveCSS('width', '16px');
	await page.getByRole('link', { name: 'Icons' }).click();
	await expect(frame.locator('[data-ash-icon-id="search"]')).toBeVisible();
});

test('The default preview uses Agent Window styles and shared controls keep an isolated URL', async ({ page }) => {
	await page.goto('/componentExplorer.html');
	const frame = page.frameLocator('#preview');
	const button = frame.getByRole('button', { name: 'New session' });
	const host = page.getByRole('combobox', { name: 'Host' });
	await expect(host).toHaveValue('agent');
	await expect(button).toHaveCSS('font-family', /Ash Sans/);
	await expect(button).toHaveCSS('border-radius', '8px');
	await expect(button).toHaveCSS('cursor', 'default');
	await host.selectOption('shared');
	await expect(button).toHaveCSS('border-radius', '4px');
	await page.getByRole('navigation').getByRole('link', { name: 'Switch', exact: true }).click();
	await expect(page).toHaveURL(/host=shared/);
	await page.reload();
	await expect(host).toHaveValue('shared');
	const track = frame.locator('.ash-switch-track');
	await expect(track).toHaveCSS('height', '18px');
	await host.selectOption('agent');
	await expect(track).toHaveCSS('height', '20px');
	await expect(page).not.toHaveURL(/host=shared/);
	await expect(frame.locator('.ash-workbench > .ash-sessions-window')).toHaveAttribute('data-interface-font', 'ash-sans');
});
