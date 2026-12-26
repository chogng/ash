import { expect, test, type Page } from '@playwright/test';

async function open(page: Page, path: string): Promise<void> {
	await page.goto('/componentFixture.html?width=320&fixture=' + path + '/ash-light');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
}

for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
	test(`SessionRow keeps the current session distinct from hover and keyboard focus in ${theme}`, async ({ page }) => {
		await page.goto(`/componentFixture.html?preview&width=320&fixture=agent/SessionRow/${theme}`);
		const first = page.getByRole('button', { name: /^Review focus/ });
		const second = page.getByRole('button', { name: /^Run unit tests/ });
		const rows = page.locator('.ash-sessions-list-row');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const selected = await rows.first().evaluate(row => getComputedStyle(row).backgroundColor);
		expect(selected).not.toBe('rgba(0, 0, 0, 0)');
		await expect(first).toHaveAttribute('aria-current', 'page');
		await expect(second).toHaveAttribute('aria-current', 'false');
		await second.hover();
		if (theme.includes('high-contrast')) {
			// High contrast uses the same fill for hover and selection.
			await expect(rows.first()).toHaveCSS('outline-style', 'solid');
			await expect(rows.last()).toHaveCSS('outline-style', 'none');
		} else {
			await expect(rows.last()).not.toHaveCSS('background-color', selected);
		}
		await first.press('Tab');
		await expect(second).toBeFocused();
		await expect(rows.first()).toHaveCSS('background-color', selected);
		await second.press('Enter');
		await expect(second).toHaveAttribute('aria-current', 'page');
		await expect(first).toHaveAttribute('aria-current', 'false');
		await expect(rows.last()).toHaveCSS('background-color', selected);
		await expect(rows.first()).not.toHaveCSS('background-color', selected);
		if (theme.includes('high-contrast')) {
			await expect(rows.first()).toHaveCSS('outline-style', 'none');
			await expect(rows.last()).toHaveCSS('outline-style', 'solid');
		}
		await expect(second).toBeFocused();
		expect(await page.locator('section').evaluate(box => box.scrollWidth <= box.clientWidth)).toBe(true);
	});

	test(`Inline validation aligns with the field and clears on input in ${theme}`, async ({ page }) => {
		for (const host of ['agent', 'shared']) {
			await page.goto(`/componentFixture.html?preview&host=${host}&width=320&fixture=feedback/ControlStates/${theme}`);
			const input = page.getByRole('textbox', { name: 'Project name' });
			await expect(input).toHaveAccessibleDescription('Enter a project name.');
			await input.focus();
			const geometry = await page.getByRole('alert').evaluate(message => {
				const box = message.parentElement!;
				const field = box.querySelector('input')!;
				const text = document.createRange();
				text.selectNodeContents(message);
				return {
					inset: text.getBoundingClientRect().left - field.getBoundingClientRect().left,
					padding: parseFloat(getComputedStyle(field).paddingInlineStart),
					clearance: box.getBoundingClientRect().bottom - text.getBoundingClientRect().bottom,
				};
			});
			expect(geometry.inset).toBeCloseTo(geometry.padding, 0);
			expect(geometry.clearance).toBeGreaterThanOrEqual(4);
			await input.fill('Ash');
			await expect(page.getByRole('alert')).toHaveCount(0);
			await expect(input).not.toHaveAttribute('aria-invalid');
			await expect(input).toHaveAccessibleDescription('');
			await expect(input).toBeFocused();
		}
	});
}

test('Split actions, toolbar, tab list and overlays are usable by keyboard', async ({ page }) => {
	await open(page, 'actions/ButtonWithDropdown');
	const arrow = page.getByRole('button', { name: /More Actions/ });
	await arrow.press('ArrowDown');
	await expect(page.getByRole('menuitem', { name: 'Run all tests' })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(arrow).toBeFocused();
	await page.getByRole('button', { name: 'Run tests' }).press('Enter');
	await expect(page.getByRole('status')).toHaveText('Run tests');
	await open(page, 'actions/ToolBar');
	await page.getByRole('button', { name: 'New file' }).press('ArrowRight');
	await expect(page.getByRole('button', { name: 'Refresh' })).toBeFocused();
	await open(page, 'navigation/TabList');
	await page.getByRole('tab', { name: 'Overview' }).press('ArrowRight');
	await expect(page.getByRole('tab', { name: 'Changes' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('tabpanel')).toHaveText('Changes panel');
	await open(page, 'overlays/Popover');
	await page.getByRole('button').press('Enter');
	await expect(page.getByText(/12 tests passed/)).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByText(/12 tests passed/)).toBeHidden();
	await open(page, 'overlays/Dialog');
	const trigger = page.getByRole('button', { name: 'Open dialog' });
	await trigger.press('Enter');
	await expect(page.getByText('Archive session?')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	await expect(page.getByRole('status')).toHaveText('Cancelled');
});

test('Feedback and multiline inputs retain their native behavior', async ({ page }) => {
	await open(page, 'forms/Textarea');
	const input = page.getByRole('textbox');
	await input.fill('first');
	await input.press('Enter');
	await expect(input).toHaveValue('first\n');
	await open(page, 'forms/RadioGroup');
	await page.getByRole('radio', { name: 'Local' }).press('ArrowRight');
	await expect(page.getByRole('radio', { name: 'Worktree' })).toBeChecked();
	await open(page, 'feedback/ControlStates');
	await expect(page.getByRole('alert')).toHaveText('Enter a project name.');
	await page.getByRole('textbox').fill('Ash');
	await expect(page.getByRole('alert')).toHaveCount(0);
	await open(page, 'feedback/Banner');
	await page.getByRole('button', { name: 'Restore' }).click();
	await expect(page.getByRole('status')).toHaveText('Conversation restored.');
	await open(page, 'feedback/Toast');
	await page.getByRole('button', { name: 'Remove notification' }).click();
	await expect(page.getByRole('article')).toHaveCount(0);
	await open(page, 'layout/VirtualList');
	await expect(page.getByRole('option').first()).toHaveText('File 1');
	await page.getByRole('listbox').press('End');
	await expect(page.getByText('File 1000', { exact: true })).toBeVisible();
	expect(await page.getByRole('option').count()).toBeLessThan(50);
});

test('SessionRow restores drafts and attachments without remounting the field', async ({ page }) => {
	await open(page, 'agent/SessionRow');
	await expect(page.locator('.ash-sessions-list-row').first()).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	const draft = page.getByRole('textbox');
	const initial = await draft.elementHandle();
	await draft.fill('Review first');
	await page.getByRole('button', { name: 'Attach notes.md' }).click();
	await page.getByRole('button', { name: /^Run unit tests/ }).press('Enter');
	await expect(draft).toHaveValue('');
	await draft.fill('Second draft');
	await page.getByRole('button', { name: 'Stop', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeDisabled();
	await page.getByRole('button', { name: /^Review focus/ }).press('Enter');
	await expect(draft).toHaveValue('Review first');
	await expect(page.getByRole('button', { name: 'Remove notes.md' })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled();
	expect(await initial!.evaluate(element => element.isConnected)).toBe(true);
});

test('Tools and diffs release collapsed content, approvals end locally and Markdown replays', async ({ page }) => {
	await open(page, 'agent/ToolGroup');
	const summary = page.locator('summary').first();
	const tools = page.locator('.ash-chat-tool-invocation');
	await expect(tools).toHaveCount(0);
	await summary.press('Enter');
	await expect(tools).toHaveCount(2);
	await expect(tools.last()).toHaveAttribute('data-state', 'failed');
	await tools.last().locator('summary').press('Space');
	await expect(page.getByText('1 failed · focus order')).toBeVisible();
	await summary.press('Enter');
	await expect(tools).toHaveCount(0);
	await open(page, 'agent/Diff');
	const file = page.getByRole('button', { name: /menu.ts/ });
	await file.press('Enter');
	await expect(page.locator('pre')).toContainText('+const gap = 0;');
	await file.press('Enter');
	await expect(page.locator('pre')).toHaveCount(0);
	for (const [button, result] of [['Cancel', 'Cancelled'], ['Approve', 'Approved']]) {
		await open(page, 'agent/Approval');
		await page.getByRole('button', { name: button }).press('Enter');
		await expect(page.getByRole('status')).toHaveText(result);
	}
	await open(page, 'agent/Plan');
	await expect(page.getByRole('listitem')).toHaveCount(3);
	await open(page, 'agent/StreamingMessage');
	await page.getByRole('button').click();
	await expect(page.getByRole('listitem')).toHaveCount(0);
	await expect(page.getByRole('listitem')).toHaveCount(3);
});

test('Streaming lab isolates background updates, preserves focus and releases its subscriber', async ({ page }) => {
	await open(page, 'performance/StreamingLab');
	await page.getByRole('button').press('Enter');
	const draft = page.getByRole('textbox');
	await expect(draft).toBeFocused();
	await page.keyboard.type('new draft');
	await expect(page.getByRole('status')).toContainText('120 visible updates', { timeout: 15000 });
	await expect(page.getByRole('progressbar')).toHaveJSProperty('value', 1);
	await expect(draft).toHaveValue('new draft');
	await expect(draft).toBeFocused();
});
