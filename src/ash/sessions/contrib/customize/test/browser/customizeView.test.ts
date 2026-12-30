import { expect, type Locator, type Page } from '@playwright/test';
import { suite, test, setup, teardown } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

const openInstalled = (page: Page, category: string) => page.evaluate(id => window.ashSessionsIntegration.openInstalledCatalog(id), category);
async function openPlugin(page: Page, name: string): Promise<void> {
	await openInstalled(page, 'plugins');
	await page.locator('.ash-customize-grid').getByRole('button', { name, exact: true }).click();
}

const collapseSidebar = (page: Page) => page.locator('[data-action-id="ash.sessions.toggleSidebar"] button').click();

async function openInstalledSkills(page: Page): Promise<void> {
	await openInstalled(page, 'skills');
	await expect(page.locator('.ash-customize-row')).toHaveCount(3);
}

async function holdDiscovery(page: Page, response: 'offline' | 'skills' | 'plugins') {
	return page.evaluateHandle(response => {
		const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
		const { lookup, search, searchPage } = api;
		let release!: () => void;
		const pending = new Promise<void>(resolve => { release = resolve; });
		if (response === 'skills') {
			api.searchPage = async params => {
				await pending;
				return searchPage.call(api, params);
			};
		} else if (response === 'plugins') {
			api.lookup = async params => {
				await pending;
				return lookup.call(api, params);
			};
		} else {
			api.search = async () => {
				await pending;
				throw new Error('offline');
			};
		}
		return () => { api.lookup = lookup; api.search = search; api.searchPage = searchPage; release(); };
	}, response);
}

suite('Customize page', () => {
	const browser = useBrowserTests();
	setup(async () => {
		await browser.page.goto('/sessions.html?customize');
		await expect(browser.page.locator('body')).toHaveAttribute('data-ready', 'true');
		await browser.page
			.locator('.ash-sessions-activity-content')
			.getByRole('button', { name: 'Customize', exact: true })
			.click();
		await expect(browser.page.locator('.ash-customize-row')).toHaveCount(4);
	});
	teardown(async () => {
		expect(await browser.page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
	});

	test('Customize restores its category and search after visiting Projects', async () => {
		const { page } = browser;
		const root = page.locator('[data-part="customview"] .ash-customize');
		const plugins = root.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins' });
		await plugins.click();
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		const input = root.getByRole('searchbox');
		await input.fill('Data explorer');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Data explorer']);
		await page.locator('[data-action-id="sessions.open.projects"] button').first().click();
		await expect(root).toHaveCount(0);
		await page.locator('[data-action-id="sessions.open.customize"] button').first().click();
		await expect(plugins).toHaveAttribute('aria-pressed', 'true');
		await expect(input).toHaveValue('Data explorer');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Data explorer']);
	});

	test('display language updates Customize while retaining search, type and the active detail tab', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		const types = root.locator('.ash-segmented-control');
		await types.getByRole('button', { name: 'Plugins' }).click();
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		const input = root.getByRole('searchbox');
		await input.fill('Data explorer');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Data explorer']);
		await page.evaluate(() => window.ashSessionsIntegration.setDisplayLanguage('zh-CN'));
		await expect(root.getByRole('heading', { level: 1 })).toHaveText('自定义');
		await expect(root.getByRole('tab')).toHaveText(['我的', '发现']);
		await expect(types.getByRole('button')).toHaveText(['全部', '插件', '技能']);
		await expect(types.getByRole('button', { name: '插件' })).toHaveAttribute('aria-pressed', 'true');
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('Data explorer');
		await expect(input).toHaveAccessibleName('搜索');
		const close = root.getByRole('button', { name: '关闭搜索' });
		await expect(close).toBeVisible();
		await expect(root.getByRole('button', { name: '添加', exact: true })).toBeVisible();
		await expect(root.getByRole('button', { name: '安装 Data explorer' })).toBeVisible();
		await close.click();
		await expect(input).toBeHidden();
		await openInstalledSkills(page);
		await root.getByRole('button', { name: 'pr-review', exact: true }).click();
		const detail = root.locator('.ash-customize-resource-details');
		await detail.getByRole('tab', { name: '诊断' }).click();
		await page.evaluate(() => window.ashSessionsIntegration.setDisplayLanguage('en'));
		await expect(detail.getByRole('tablist')).toHaveAccessibleName('Resource details');
		await expect(detail.getByRole('tab', { name: 'Diagnostics' })).toHaveAttribute('aria-selected', 'true');
		await expect(detail.getByRole('tab', { name: 'Diagnostics' })).toBeFocused();
		await expect(root.getByRole('button', { name: 'Back to Skills' })).toBeVisible();
	});

	test('display language refreshes cached marketplace translations and resource details', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&pluginSkills');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const row = root.getByRole('button', { name: 'ChatGPT Web', exact: true });
		await expect(row).toContainText('Continue ChatGPT conversations.');
		await page.evaluate(() => window.ashSessionsIntegration.setDisplayLanguage('zh-CN'));
		await expect(row).toContainText('继续 ChatGPT 对话。');
		await expect(root.getByRole('button', { name: '查看“GitHub”的详情' })).toBeVisible();
		await row.click();
		await expect(root.locator('.extension-summary')).toHaveText('继续 ChatGPT 对话。');
		await page.evaluate(() => window.ashSessionsIntegration.setDisplayLanguage('en'));
		await expect(root.locator('.extension-summary')).toHaveText('Continue ChatGPT conversations.');
		await expect(root.locator('.extension-detail-content p')).toContainText('Open an existing chat.');
	});

	test('display language updates the import page without moving focus', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		await root.getByRole('button', { name: 'Add', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Import plugin or skill' }).click();
		await root.getByRole('button', { name: /Drop a file/ }).focus();
		await page.evaluate(() => window.ashSessionsIntegration.setDisplayLanguage('zh-CN'));
		await expect(root.getByRole('heading', { name: '导入插件或技能' })).toBeVisible();
		await expect(root.getByRole('button', { name: '将文件或文件夹拖到此处，或点击浏览' })).toBeFocused();
		await expect(root.getByRole('button', { name: '从 Git 仓库安装插件' })).toBeVisible();
	});

	test('keeps type icons distinct from plugin artwork when the toolbar wraps', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 650, height: 900 });
		await openInstalled(page, 'plugins');
		const root = page.locator('.ash-customize');
		const types = root.locator('.ash-segmented-control');
		for (const [name, icon] of [['All', 'shape'], ['Plugins', 'plugins'], ['Skills', 'skill-large']] as const) {
			const glyph = types.getByRole('button', { name, exact: true }).locator('.ash-icon');
			await expect(glyph).toHaveAttribute('data-ash-icon-id', icon);
			await expect(glyph).toHaveCSS('width', '20px');
		}
		const localPlugin = root.getByRole('button', { name: 'Local productivity', exact: true });
		await expect(localPlugin.locator('[data-ash-icon-id="extensions-large"]')).toHaveCSS('width', '28px');
		const tabs = (await root.getByRole('tablist').boundingBox())!;
		const filters = (await types.boundingBox())!;
		expect(filters.x >= tabs.x + tabs.width || filters.y >= tabs.y + tabs.height).toBe(true);
	});

	test('Discover combines install targets, sorts by recommendation or release and keeps the search across types', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&pluginSkills');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const types = root.locator('.ash-segmented-control');
		const names = root.locator('.ash-customize-row-name');
		await expect(root.getByRole('tab')).toHaveText(['Yours', 'Discover']);
		await expect(types.getByRole('button')).toHaveText(['All', 'Plugins', 'Skills']);
		await expect(types.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
		await expect(names).toHaveText(['ChatGPT Web', 'GitHub', 'Linear', 'Standalone']);
		const fallback = root.getByRole('button', { name: 'Standalone', exact: true }).locator('[data-ash-icon-id="skill-large"]');
		await expect(fallback).toHaveCSS('width', '28px');
		expect(await fallback.evaluate(icon => getComputedStyle(icon, '::before').fontVariationSettings)).toBe('"opsz" 28');
		for (const name of ['GitHub', 'Standalone']) {
			await expect(root.getByRole('toolbar', { name, exact: true }).locator('[data-ash-icon-id="arrow-right"]')).toBeVisible();
		}
		await page.screenshot({ path: browser.info.outputPath('discover-all.png') });
		await root.getByRole('button', { name: 'Filter and sort resources' }).click();
		const recommended = page.getByRole('menuitemcheckbox', { name: 'Recommended' });
		await expect(recommended).toBeChecked();
		await expect(recommended.locator('.ash-menu-leading-slot')).toBeHidden();
		await expect(recommended.locator('.ash-menu-trailing-slot [data-ash-icon-id="check-large"]')).toBeVisible();
		await expect(page.getByRole('menuitemcheckbox', { name: /^Name:/ })).toHaveCount(0);
		await page.getByRole('menuitemcheckbox', { name: 'Recently updated' }).click();
		await expect(names.first()).toHaveText('Standalone');
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await root.getByRole('searchbox').fill('GitHub');
		await expect(names).toHaveText(['GitHub']);
		for (const name of ['Skills', 'Plugins', 'All']) {
			await types.getByRole('button', { name }).click();
			await expect(root.getByRole('searchbox')).toHaveValue('GitHub');
			await expect(names).toHaveText(['GitHub']);
		}
		await root.getByRole('tab', { name: 'Yours' }).click();
		await expect(types.getByRole('button')).toHaveText(['All', 'Plugins', 'Skills']);
		await expect(names).toHaveText(['Standalone', 'GitHub', 'research-notes', 'Local productivity', 'writing-guide', 'pr-review', 'Team library']);
		await types.getByRole('button', { name: 'Skills' }).click();
		await expect(root.getByRole('button', { name: 'Team library', exact: true })).toHaveCount(0);
	});

	test('Yours matches plugins and skills in one exact batch without browsing unrelated packages', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&pluginSkills&nativeGitHub=enabled&builtInSkillListing');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await expect(root.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
		const calls = await page.evaluateHandle(() => {
			const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
			const { lookup, search, get } = api;
			const batches: string[][] = [];
			let searches = 0;
			let skillDetails = 0;
			api.get = params => {
				if (params.packageId === 'fixture.skill@ash') skillDetails++;
				return get.call(api, params);
			};
			api.lookup = params => { batches.push(params.packageIds); return lookup.call(api, params); };
			api.search = params => { searches++; return search.call(api, params); };
			return () => ({ batches, searches, skillDetails });
		});
		await root.getByRole('tab', { name: 'Yours' }).click();
		await expect(root.getByRole('button', { name: 'Standalone', exact: true })).toContainText('Reusable instructions');
		await expect(root.getByRole('button', { name: 'GitHub', exact: true })).toContainText('Work with repositories');
		await expect(root.getByRole('button', { name: 'code-review', exact: true })).toContainText('My own review checklist.');
		expect(await calls.evaluate(read => read())).toEqual({
			batches: [['ash.github@ash', 'ash.pr-review@ash', 'fixture.skill@ash', 'marketplace.github@ash']], searches: 0, skillDetails: 0,
		});
		await calls.dispose();
		await root.getByRole('button', { name: 'GitHub', exact: true }).click();
		await expect(root.getByText('Native GitHub overview', { exact: true })).toBeVisible();
		await expect(root.getByRole('tab', { name: 'Skills', exact: true })).toHaveCount(0);
	});

	test('a failed batch lookup keeps the installed native resource usable offline', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&nativeGitHub=enabled');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => {
			globalThis.ashWebWorkbenchHost!.api.extensionManagement.lookup = async () => { throw new Error('offline'); };
		});
		await openInstalled(page, 'plugins');
		const root = page.locator('.ash-customize');
		await expect(root.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
		const github = root.getByRole('button', { name: 'GitHub', exact: true });
		await expect(github).toContainText('Native GitHub tools');
		await github.click();
		await expect(root.getByRole('switch')).toBeChecked();
	});

	test('a new plugin leads Yours without moving or disappearing in Discover', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&pluginSkills');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const names = root.locator('.ash-customize-row-name');
		const order = ['ChatGPT Web', 'GitHub', 'Linear', 'Standalone'];
		await expect(names).toHaveText(order);
		await root.getByRole('button', { name: 'Linear', exact: true }).hover();
		await root.getByRole('button', { name: 'Install Linear', exact: true }).click();
		await expect(root.getByRole('button', { name: 'Details for Linear', exact: true })).toBeVisible();
		await expect(names).toHaveText(order);
		await root.getByRole('tab', { name: 'Yours' }).click();
		await expect(names).toHaveText(['Linear', 'Standalone', 'GitHub', 'research-notes', 'Local productivity', 'writing-guide', 'pr-review', 'Team library']);
		await root.getByRole('tab', { name: 'Discover' }).click();
		await expect(names).toHaveText(order);
	});

	test('after reload Discover shows skeletons until the combined catalog is ready', async () => {
		const { page } = browser;
		// Leave Customize before reload so the workbench does not restore it before the gate is installed.
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await expect(page.locator('.ash-customize')).toBeHidden();
		await page.reload();
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const gate = await holdDiscovery(page, 'skills');
		const root = page.locator('.ash-customize');
		const panel = root.getByRole('tabpanel');
		try {
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			await expect(panel).toHaveAttribute('aria-busy', 'true');
			await expect(panel.locator('.ash-customize-skeleton')).toHaveCount(8);
			await expect(panel.getByRole('article')).toHaveCount(0);
			await expect(panel.getByRole('status')).toHaveText('Loading resources…');
			await page.screenshot({ path: browser.info.outputPath('customize-reload-skeleton.png') });
		} finally {
			await gate.evaluate(release => release());
			await gate.dispose();
		}
		await expect(panel).toHaveAttribute('aria-busy', 'false');
		await expect(panel.locator('.ash-customize-skeleton')).toHaveCount(0);
		await expect(panel.locator('.ash-customize-row-name')).toHaveText(['Data explorer', 'Document studio', 'Team knowledge', 'Writing companion']);
		await expect(panel.getByRole('button', { name: 'Install Data explorer' })).toBeVisible();
	});

	test('a cold plugin read shows the localized status and replaces the skeleton with Retry on error', async () => {
		const { page } = browser;
		await page.locator('[data-action-id="sessions.open.projects"] button').first().click();
		await expect(page.locator('.ash-customize')).toBeHidden();
		await page.goto('/sessions.html?customize&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const gate = await holdDiscovery(page, 'offline');
		const panel = page.locator('.ash-customize-panel');
		await page.clock.install();
		await page.clock.pauseAt(new Date(Date.now() + 2000));
		try {
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			await page.locator('.ash-customize .ash-segmented-control').getByRole('button', { name: '插件' }).click();
			await expect(panel.getByRole('status')).toHaveText('正在加载资源…');
			await page.clock.runFor(149);
			await expect(panel.locator('.ash-customize-skeleton')).toHaveCount(0);
			await page.clock.runFor(1);
			await expect(panel.locator('.ash-customize-skeleton')).toHaveCount(8);
			await page.locator('.ash-customize').screenshot({ path: browser.info.outputPath('customize-plugins-skeleton.png') });
		} finally {
			await gate.evaluate(release => release());
			await gate.dispose();
			await page.clock.resume();
		}
		await expect(panel.getByRole('status')).toContainText('offline');
		await expect(panel.locator('.ash-customize-skeleton')).toHaveCount(0);
		await panel.getByRole('button', { name: '重试', exact: true }).click();
		await expect(panel.getByRole('article')).toHaveCount(4);
	});

	test('shows delayed, noninteractive discovery skeletons only until the first page arrives', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		const panel = root.getByRole('tabpanel');
		const skeleton = panel.locator('.ash-customize-skeleton');
		const gate = await holdDiscovery(page, 'skills');
		let bounds;
		try {
			await page.setViewportSize({ width: 1280, height: 850 });
			await root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true }).click();
			await expect(skeleton).toHaveCount(8);
			await expect(skeleton.first()).toHaveAttribute('aria-hidden', 'true');
			await expect(panel.locator('.ash-customize-grid button')).toHaveCount(0);
			await expect(panel.getByRole('status')).toHaveText('Loading resources…');
			await expect(panel.locator('.ash-customize-hero')).toBeVisible();
			bounds = await skeleton.first().boundingBox();
			expect((await skeleton.nth(1).boundingBox())!.y).toBe(bounds!.y);
			await page.screenshot({ path: browser.info.outputPath('customize-skeleton.png') });
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await page.setViewportSize({ width: 740, height: 850 });
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
			await expect(root).toHaveClass(/narrow/);
			expect((await skeleton.nth(1).boundingBox())!.y).toBeGreaterThan(bounds!.y);
			await expect(skeleton.first().locator('.ash-customize-skeleton-icon')).toHaveCSS('animation-name', 'none');
			await page.screenshot({ path: browser.info.outputPath('customize-skeleton-narrow.png') });
			await page.setViewportSize({ width: 1280, height: 850 });
		} finally {
			await gate.evaluate(release => release());
			await gate.dispose();
		}
		await expect(skeleton).toHaveCount(0);
		await expect(panel.getByRole('article')).toHaveCount(4);
		expect(await panel.getByRole('article').first().boundingBox()).toEqual(bounds);
	});

	test('revalidates an expired plugin page in place and keeps the last good rows on failure', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		await page.locator('.ash-customize .ash-segmented-control').getByRole('button', { name: 'Plugins' }).click();
		await expect(page.locator('.ash-customize-panel')).toHaveAttribute('aria-busy', 'false');
		const panel = root.getByRole('tabpanel');
		await root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true }).click();
		await expect(panel).toHaveAttribute('aria-busy', 'false');
		await page.clock.install();
		await page.clock.fastForward(61_000);
		const gate = await page.evaluateHandle(() => {
			const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
			const search = api.search;
			let release!: () => void;
			const pending = new Promise<void>(resolve => { release = resolve; });
			api.search = async () => {
				await pending;
				return { packages: [], unavailableSources: ['offline'] };
			};
			return {
				release,
				restore: () => { api.search = search; release(); },
			};
		});
		try {
			await root.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).click();
			await expect(panel).toHaveAttribute('aria-busy', 'true');
			await expect(panel.getByRole('button', { name: /^Install / })).toHaveCount(4);
			await expect(panel.locator('.ash-customize-skeleton')).toHaveCount(0);
			const row = panel.getByRole('button', { name: 'Document studio', exact: true });
			await row.focus();
			const initial = await panel.evaluateHandle(el => Array.from(el.querySelectorAll('article')));
			await gate.evaluate(value => value.release());
			await expect(panel).toHaveAttribute('aria-busy', 'false');
			await expect(row).toBeFocused();
			expect(await initial.evaluate(rows => rows.every(row => row.isConnected))).toBe(true);
			await expect(panel.getByRole('status')).toContainText('offline');
			await initial.dispose();
		} finally {
			await gate.evaluate(value => value.restore());
			await gate.dispose();
		}
	});

	test('switching categories ignores a late response for an expired plugin page', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		await page.locator('.ash-customize .ash-segmented-control').getByRole('button', { name: 'Plugins' }).click();
		await expect(page.locator('.ash-customize-panel')).toHaveAttribute('aria-busy', 'false');
		const panel = root.getByRole('tabpanel');
		const categories = root.locator('.ash-segmented-control');
		await categories.getByRole('button', { name: 'Skills', exact: true }).click();
		await expect(panel).toHaveAttribute('aria-busy', 'false');
		await page.clock.install();
		await page.clock.fastForward(61_000);
		const gate = await holdDiscovery(page, 'offline');
		try {
			await categories.getByRole('button', { name: 'Plugins', exact: true }).click();
			await expect(panel).toHaveAttribute('aria-busy', 'true');
			await expect(panel.getByRole('article')).toHaveCount(4);
			await categories.getByRole('button', { name: 'Skills', exact: true }).click();
		} finally {
			await gate.evaluate(release => release());
			await gate.dispose();
		}
		await expect(panel).toHaveAttribute('aria-busy', 'false');
		await expect(panel.getByRole('article')).toHaveCount(4);
		await expect(panel.getByRole('status')).not.toContainText('offline');
		await categories.getByRole('button', { name: 'Plugins', exact: true }).click();
		await expect(panel.getByRole('article')).toHaveCount(4);
	});

	test('shows the full description only when the shared row truncates it', async () => {
		const { page } = browser;
		const description = page.locator('.ash-customize-grid .ash-customize-row-description').first();
		await page.addStyleTag({ content: '.ash-customize-row-description { max-width: 60px }' });
		await expect(description).toBeVisible();
		expect(await description.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
		await page.clock.install();
		await description.hover();
		await page.clock.runFor(1000);
		await expect(page.getByRole('tooltip')).toHaveText((await description.textContent())!);
	});

	test('returning to a fresh plugin page skips the extra package lookup', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		await page.locator('.ash-customize .ash-segmented-control').getByRole('button', { name: 'Plugins' }).click();
		await expect(page.locator('.ash-customize-panel')).toHaveAttribute('aria-busy', 'false');
		await root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true }).click();
		await expect(root.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
		const reads = await page.evaluateHandle(() => {
			const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
			const get = api.get;
			let count = 0;
			api.get = params => { count++; return get.call(api, params); };
			return { count: () => count, restore: () => { api.get = get; } };
		});
		try {
			await root.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).click();
			await expect(root.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
			await expect(root.locator('.ash-customize-row')).toHaveCount(4);
			expect(await reads.evaluate(value => value.count())).toBe(0);
		} finally {
			await reads.evaluate(value => value.restore());
			await reads.dispose();
		}
	});

	test('shared import accepts one archive, reports failures and restores Add on Back', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		const add = root.getByRole('button', { name: 'Add', exact: true });
		await add.click();
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem').or(menu.getByRole('separator'))).toHaveText([
			'Import plugin or skill',
			'',
			'Create a skill', 'Create with Ash',
		]);
		const longest = menu.getByRole('menuitem', { name: 'Import plugin or skill' });
		const divider = (await menu.getByRole('separator').boundingBox())!;
		const icon = (await longest.locator('.ash-menu-leading-slot').boundingBox())!;
		const textEnd = await longest.locator('.ash-button-label').evaluate(label => {
			const range = document.createRange();
			range.selectNodeContents(label);
			return range.getBoundingClientRect().right;
		});
		expect(icon.x + 2).toBeCloseTo(divider.x, 0);
		expect(textEnd).toBeCloseTo(divider.x + divider.width, 0);
		await menu.screenshot({ path: browser.info.outputPath('customize-add-menu.png') });
		await menu.getByRole('menuitem', { name: 'Import plugin or skill' }).press('Enter');
		const back = root.getByRole('button', { name: 'Back to Discover' });
		await expect(back).toBeFocused();
		const drop = root.getByRole('button', { name: /Drop a file/ });
		await back.press('Tab');
		await expect(drop).toBeFocused();
		await expect(root).toContainText('plugin.json');
		await expect(root.getByRole('button', { name: /from workspace|Choose.*folder/i })).toHaveCount(0);
		await page.screenshot({ path: browser.info.outputPath('plugin-upload.png') });
		await drop.click();
		await expect(menu).toBeVisible();
		await drop.click();
		await expect(menu).toBeHidden();
		await drop.press('Enter');
		await expect(menu.getByRole('menuitem')).toHaveText(['Choose File...', 'Choose Folder...']);
		await page.keyboard.press('Escape');
		await expect(drop).toBeFocused();
		await drop.press('Enter');
		const [picker] = await Promise.all([page.waitForEvent('filechooser'), menu.getByRole('menuitem', { name: 'Choose File...' }).press('Enter')]);
		expect(picker.isMultiple()).toBe(false);
		expect(await picker.element().getAttribute('accept')).toBe('.zip,.plugin,.md');
		await picker.setFiles({ name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('other') });
		await expect(root.getByRole('status')).toContainText('Choose one');
		await drop.evaluate(element => {
			const dataTransfer = new DataTransfer();
			dataTransfer.items.add(new File(['invalid'], 'broken.zip'));
			element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
		});
		await expect(root.getByRole('status')).toContainText('Could not install broken.zip');
		await expect(drop).toBeEnabled();
		const git = root.getByRole('button', { name: 'Install plugin from Git repository' });
		await git.click();
		await expect(page.getByText('Open a workspace folder to install an extension from Git.', { exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(git).toBeFocused();
		await page.setViewportSize({ width: 650, height: 650 });
		expect(await drop.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await back.click();
		await expect(add).toBeFocused();
		await expect(root.locator('.ash-customize-row')).toHaveCount(4);
	});

	test('import routes SKILL.md to skill validation and scopes the available sources to the selected type', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		const add = root.getByRole('button', { name: 'Add', exact: true });
		const types = root.locator('.ash-segmented-control');
		const drop = root.getByRole('button', { name: /Drop a file/ });
		await add.click();
		await page.getByRole('menuitem', { name: 'Import plugin or skill' }).click();
		await drop.evaluate(element => {
			const dataTransfer = new DataTransfer();
			dataTransfer.items.add(new File(['missing frontmatter'], 'SKILL.md'));
			element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
		});
		await expect(root.getByRole('status')).toContainText('The skill needs a valid name');
		await drop.evaluate(element => {
			const dataTransfer = new DataTransfer();
			dataTransfer.items.add(new File(['invalid'], 'SKILL.md'));
			dataTransfer.items.add(new File(['invalid'], 'plugin.zip'));
			element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
		});
		await expect(root.getByRole('status')).toContainText('Choose one');
		await root.getByRole('button', { name: 'Back to Discover' }).click();
		await types.getByRole('button', { name: 'Skills', exact: true }).click();
		await add.click();
		await page.getByRole('menuitem', { name: 'Import skill' }).click();
		await expect(root.getByRole('button', { name: /from workspace|from Git/ })).toHaveCount(0);
		await drop.click();
		const folder = page.getByRole('menuitem', { name: 'Choose Folder...' });
		const [picker] = await Promise.all([page.waitForEvent('filechooser'), folder.click()]);
		expect(await picker.element().evaluate(input => (input as HTMLInputElement).webkitdirectory)).toBe(true);
		await picker.element().dispatchEvent('cancel');
		await expect(drop).toBeFocused();
		await root.getByRole('button', { name: 'Back to Skills' }).click();
		await types.getByRole('button', { name: 'Plugins', exact: true }).click();
		await add.click();
		await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText(['Import plugin']);
		await page.getByRole('menuitem', { name: 'Import plugin' }).click();
		await expect(drop).toBeEnabled();
		await expect(root.getByRole('button', { name: 'Install plugin from Git repository' })).toBeEnabled();
	});

	test('keeps tabs, shared actions and results aligned across all three catalogs', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		const panel = root.getByRole('tabpanel');
		const positions = () => root.evaluate(element => {
			const controls = element.querySelectorAll(
				'.ash-catalog-toolbar [role="tab"], .ash-customize-actions [data-action-id], .ash-customize-results-heading, .ash-customize-grid',
			);
			return Array.from(controls, control => {
				const { x, y } = control.getBoundingClientRect();
				return [x, y];
			});
		});
		for (const width of [1446, 820]) {
			await page.setViewportSize({ width, height: 890 });
			await expect(root).toHaveClass(width === 820 ? /narrow/ : /^(?!.*narrow)/);
			await expect(panel).toHaveAttribute('aria-busy', 'false');
			const initial = await positions();
			for (const name of ['Yours', 'Skills', 'Plugins', 'All', 'Discover']) {
				const control = name === 'Yours' || name === 'Discover' ? root.getByRole('tab', { name, exact: true })
					: root.locator('.ash-segmented-control').getByRole('button', { name, exact: true });
				await control.click();
				await expect(panel).toHaveAttribute('aria-busy', 'false');
				expect(await positions(), name).toEqual(initial);
			}
		}
	});

	suite('High-density category tabs', () => {
		browser.use({ deviceScaleFactor: 2 });

		test('centers the category label above a 1.5px underline', async () => {
			await browser.page.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true }).click();
			const active = browser.page.locator('.ash-customize .ash-catalog-toolbar .ash-tab.checked');
			await active.screenshot({ path: browser.info.outputPath('customize-tab-2x.png') });
			await expect(active).toHaveCSS('height', '28px');
			await expect(active.getByRole('tab')).toHaveCSS('line-height', '20px');
			expect(await active.evaluate(element => {
				const line = getComputedStyle(element, '::after');
				return parseFloat(line.height) * new DOMMatrix(line.transform).m22;
			})).toBe(1.5);
		});
	});

	test('keeps category backgrounds transparent while switching tabs', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		await root.getByRole('tab', { name: 'Yours' }).click();
		const plugins = root.getByRole('tab', { name: 'Discover', exact: true });
		const tab = root.locator('.ash-tab').filter({ has: page.getByRole('tab', { name: 'Discover', exact: true }) });
		const before = await plugins.boundingBox();
		await plugins.hover();
		await expect(tab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await page.mouse.down();
		try {
			await expect(tab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		} finally {
			await page.mouse.up();
		}
		await expect(plugins).toHaveAttribute('aria-selected', 'true');
		await expect(tab).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		expect(await plugins.boundingBox()).toEqual(before);
		expect(await tab.evaluate(element => {
			const line = getComputedStyle(element, '::after');
			return line.backgroundColor === getComputedStyle(element).color;
		})).toBe(true);
	});

	test('Search and badges show delayed tooltips while Add and Close search omit them', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		const badge = page.getByRole('button', { name: 'pr-review', exact: true }).locator('[data-ash-icon-id="verified"]');
		const search = page.locator('.ash-customize-actions').getByRole('button', { name: 'Search', exact: true });
		const tooltip = page.getByRole('tooltip');
		const now = Date.now();
		await page.clock.install({ time: now });
		await page.clock.pauseAt(now + 1000);
		expect(await tooltip.allTextContents()).toEqual([]);
		for (const [target, label] of [[search, 'Search'], [badge, 'This badge confirms that Ash is the publisher.']] as const) {
			await target.hover();
			await page.clock.runFor(499);
			expect(await tooltip.allTextContents()).toEqual([]);
			await page.clock.runFor(1);
			await expect(tooltip).toHaveText(label);
			await expect(tooltip).toHaveCSS('animation-name', 'none');
			await page.keyboard.press('Escape');
		}
		const add = page.locator('.ash-customize-actions').getByRole('button', { name: 'Add', exact: true });
		await add.hover();
		await page.clock.runFor(500);
		await expect(add).toHaveText('Add');
		await expect(tooltip).toHaveCount(0);
		await search.click();
		await page.locator('.ash-customize-actions').getByRole('searchbox').hover();
		await page.getByRole('button', { name: 'Close search', exact: true }).hover();
		await page.clock.runFor(500);
		await expect(tooltip).toHaveCount(0);
	});

	test('catalog and title bar controls share the compact tooltip size', async () => {
		const { page } = browser;
		const surface = page.locator('.ash-context-view-hover');
		const tooltip = surface.getByRole('tooltip');
		await page.locator('.ash-customize-actions').getByRole('button', { name: 'Search', exact: true }).hover();
		await expect(tooltip).toHaveText('Search');
		await expect(tooltip.locator('kbd')).toHaveCount(0);
		await expect(surface).toHaveCSS('height', '24px');
		await page.keyboard.press('Escape');

		const toggle = page.getByRole('button', { name: 'Hide sidebar', exact: true });
		await toggle.hover();
		const mac = await page.locator('.ash-workbench').getAttribute('data-os') === 'mac';
		await expect(tooltip).toHaveAccessibleName(mac ? 'Hide sidebar Command+B' : 'Hide sidebar Control+B');
		await expect(surface).toHaveCSS('height', '24px');
		await expect(surface).toHaveCSS('border-radius', '6px');
		const keys = tooltip.locator('kbd');
		await expect(keys).toHaveText([mac ? '⌘' : 'Ctrl', 'B']);
		await expect(keys.last()).toHaveCSS('width', '16px');
		await expect(keys.last()).toHaveCSS('height', '16px');
		await expect(keys.last()).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		const label = (await tooltip.getByText('Hide sidebar', { exact: true }).boundingBox())!;
		const modifier = (await keys.first().boundingBox())!;
		expect(modifier.x - label.x - label.width).toBeCloseTo(8);
		if (mac) { expect(modifier.width).toBe(16); }
		await surface.screenshot({ path: browser.info.outputPath('sidebar-shortcut.png') });
		await page.mouse.move(600, 400);
		await toggle.focus();
		await page.keyboard.press('ControlOrMeta+b');
		await expect(page.getByRole('button', { name: 'Show sidebar', exact: true })).toBeVisible();
		await page.keyboard.press('ControlOrMeta+b');
		await expect(toggle).toBeVisible();
	});

	test('keeps the Customize outline icon in the sidebar dialog while selected', async () => {
		const { page } = browser;
		const navigation = page.locator('.ash-sessions-navigation');
		await expect(navigation.getByRole('button', { name: 'Customize', exact: true })).toHaveAttribute('aria-current', 'page');
		await navigation.getByRole('button', { name: 'More', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Customize Sidebar', exact: true });
		const entry = dialog.getByRole('button', { name: 'Customize', exact: true });
		await expect(entry.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'briefcase');
	});

	test('opens Discover by default and supports type and search filters for installed skills', async () => {
		const { page } = browser;
		const entry = page
			.locator('.ash-sessions-activity-content')
			.getByRole('button', { name: 'Customize', exact: true });
		await expect(entry).toHaveAttribute('aria-current', 'page');
		await expect(entry.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'briefcase');
		const root = page.locator('.ash-customize');
		await expect(root.getByRole('tab')).toHaveText(['Yours', 'Discover']);
		await expect(root.getByRole('tab', { name: 'Discover', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(root.locator('.ash-customize-hero')).toBeVisible();
		await openInstalledSkills(page);
		await expect(root.getByRole('tab', { name: 'Yours' })).toHaveAttribute('aria-selected', 'true');
		await expect(root.locator('.ash-customize-row-name')).toHaveText([
			'research-notes',
			'writing-guide',
			'pr-review',
		]);
		const search = root.getByRole('button', { name: 'Search', exact: true });
		await expect(root.getByRole('searchbox')).toBeHidden();
		await search.click();
		await expect(root.getByRole('searchbox')).toBeFocused();
		await root.getByRole('searchbox', { name: 'Search', exact: true }).fill('writing');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['writing-guide']);
		await root.getByRole('searchbox').press('Escape');
		await expect(root.getByRole('searchbox')).toBeHidden();
		await expect(search).toBeFocused();
		await expect(root.locator('.ash-customize-row')).toHaveCount(3);
		await root.getByRole('button', { name: 'Filter and sort resources' }).click();
		await expect(page.getByRole('menuitemcheckbox', { name: /^Name:/ })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['research-notes', 'writing-guide', 'pr-review']);
		await expect(root.getByRole('button', { name: 'Filter and sort resources' })).toBeFocused();
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await expect(root).toBeVisible();
		await expect(root.getByRole('tab')).toHaveText(['Yours', 'Discover']);
		await page.getByRole('button', { name: 'Show sidebar', exact: true }).click();
		await expect(entry).toBeVisible();
		await expect(root.getByRole('tab', { name: 'Yours' })).toHaveAttribute('aria-selected', 'true');
	});

	test('hosts a contributed catalog in discovery, Add menu and detail navigation', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&customizeSection');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await openInstalled(page, 'templates');
		const entry = root.getByRole('button', { name: 'Writing template', exact: true });
		await entry.click();
		await expect(root.locator('.extension-detail-icon [data-ash-icon-id="folder"]')).toBeVisible();
		await expect(root.getByRole('heading', { name: 'Writing template', exact: true })).toBeVisible();
		await expect(root.getByRole('tabpanel')).toHaveText('Template instructions');
		await root.getByRole('button', { name: 'Back to Templates' }).click();
		await expect(root.getByRole('tabpanel', { name: 'Your templates' })).toBeVisible();
		const add = root.getByRole('button', { name: 'Add', exact: true });
		await add.click();
		await page.getByRole('menuitem', { name: 'Duplicate template' }).click();
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Writing template', 'Template copy']);
		await add.click();
		await page.getByRole('menuitem', { name: 'Browse catalog' }).click();
		await expect(root.locator('.ash-segmented-control').getByRole('button', { name: 'Templates' })).toHaveAttribute('aria-pressed', 'true');
		await expect(root.locator('.ash-customize-hero')).toContainText('Template library');
		await root.getByRole('button', { name: 'Filter and sort resources' }).click();
		await expect(page.getByRole('menuitemcheckbox', { name: 'All sources' })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await root.getByRole('searchbox').fill('Notes');
		await expect(root.locator('.ash-customize-row-name')).toHaveText('Notes');
		await openInstalled(page, 'skills');
		await openInstalled(page, 'templates');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Writing template', 'Template copy']);
	});

	test('a package can contribute a feature without changing the catalog or the detail widget', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&customizeSection&pluginSkills');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await root.getByRole('button', { name: 'ChatGPT Web', exact: true }).click();
		await expect(root.locator('.extension-detail-status')).toHaveText('Sample feature unavailable');
		await expect(root.getByRole('button', { name: 'Install', exact: true })).toBeEnabled();
		await root.getByRole('tab', { name: 'Samples', exact: true }).click();
		await expect(root.getByRole('tabpanel', { name: 'Samples' })).toHaveText('Example from a contributed feature');
		await root.getByRole('button', { name: 'Back to Discover' }).click();
		await openInstalled(page, 'templates');
		await root.getByRole('button', { name: 'Writing template', exact: true }).click();
		await expect(root.getByRole('tabpanel')).toHaveText('Template instructions');
		await expect(root.getByRole('tab', { name: 'Samples' })).toHaveCount(0);
	});

	test('opens installed resources in the main area and keeps the Chat sidebar visible', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&catalog&projectCreation&projectSidebarTree&pinnedProject=g-p-research');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const root = page.locator('[data-part="customview"] .ash-customize');
		const mode = page.locator('.ash-window-mode-control');
		const chat = mode.getByRole('button', { name: 'Ash', exact: true });
		const customize = page.locator('[data-action-id="sessions.open.customize"] button');
		const conversationList = page.locator('.ash-chat-navigation-list');
		await expect(conversationList).toBeVisible();
		const group = conversationList.getByRole('button', { name: 'Remote research', exact: true });
		const conversation = conversationList.getByRole('button', { name: 'Research conversation', exact: true });
		await group.click();
		await expect(conversation).toBeVisible();
		await expect(customize.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'briefcase');
		await customize.click();
		await root.getByRole('tab', { name: 'Yours', exact: true }).click();
		await expect(conversation).toBeVisible();
		const skill = root.getByRole('button', { name: 'research-notes', exact: true });
		await skill.click();
		await expect(root.locator('.ash-customize-resource-details')).toContainText('Reusable research instructions.');
		await expect(conversation).toBeVisible();
		await root.getByRole('button', { name: 'Back to Yours' }).press('Enter');
		await expect(skill).toBeFocused();
		await chat.click();
		await expect(conversation).toBeVisible();
		await expect(customize).not.toHaveAttribute('aria-current', 'page');
		await expect(customize.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'briefcase');
	});

	test('a package keeps its verified artwork when a connector hides the MCP declaration', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&packageConnector&registryArtwork');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		await openInstalled(page, 'connectors');
		const root = page.locator('.ash-customize');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Team library']);
		await expect(root.locator('.ash-customize-row-metadata')).toContainText('From Data explorer');
		await expect(root.locator('img.ash-customize-resource-icon')).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/u);
	});

	test('Connector card and connection details offer the same authorization choices in Customize', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&packageConnector=choice');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const dialog = page.getByRole('dialog', { name: 'Team library', exact: true });
		const cancelChoice = async () => {
			await expect(dialog.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
			await expect(dialog.getByRole('button', { name: 'Connect with API token', exact: true })).toBeVisible();
			await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
		};
		await openPlugin(page, 'Data explorer');
		const connect = root.locator('.extension-connector').getByRole('button', { name: 'Connect', exact: true });
		await expect(connect).toBeVisible();
		await expect(root.getByRole('tab', { name: 'Permissions', exact: true })).toHaveCount(0);
		await connect.press('Enter');
		await cancelChoice();
		await expect(connect).toBeEnabled();
		await openInstalled(page, 'connectors');
		await root.locator('.ash-customize-row-name').filter({ hasText: 'Team library' }).click();
		const toggle = root.getByRole('switch', { name: 'Connect service', exact: true });
		await toggle.press('Space');
		await cancelChoice();
		await expect(toggle).not.toBeChecked();
		await expect(toggle).toBeFocused();
	});

	for (const variant of ['native', 'broken']) {
		test(`Connector package details and connection rows agree for a ${variant} binding`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?customize&packageConnector=${variant}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			const root = page.locator('.ash-customize');
			await openPlugin(page, 'Data explorer');
			const message = variant === 'native' ? 'Team library' : 'The required service is unavailable in this version of Ash.';
			await expect(root.locator(variant === 'native' ? '.extension-connector' : '.extension-detail-info')).toContainText(message);
			const card = root.locator('.extension-connector');
			await expect(card).toHaveCount(1);
			if (variant === 'broken') {
				await expect(card.locator('.extension-connector-account')).toHaveText('Unavailable');
				await expect(card.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
			}
			await expect(root.locator('.extension-connector-address')).toHaveCount(0);
			await openInstalled(page, 'connectors');
			await expect(root).toContainText(message);
			await expect(root.locator('.ash-customize-row-name')).toHaveText(variant === 'native' ? ['Team library'] : []);
			if (variant === 'native') {
				await expect(root.locator('.ash-customize-row-metadata')).toContainText('From fixture.package-0');
			}
		});
	}

	test('keeps plugin details mounted while toggling the built-in provider', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&nativeGitHub=enabled');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		await openPlugin(page, 'GitHub');
		const root = page.locator('.ash-customize-resource-details');
		const toggle = root.getByRole('switch', { name: 'Enable extension' });
		const disclosure = root.getByRole('button', { name: 'GitHub connector details' });
		await disclosure.click();
		await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
		const card = (await root.locator('.extension-connector').elementHandle())!;
		const tools = root.locator('.extension-connector-tools');
		for (const enabled of [false, true]) {
			await toggle.press('Space');
			await expect(toggle).toBeEnabled();
			await expect(toggle).toBeChecked({ checked: enabled });
			await expect(toggle).toBeFocused();
			expect(await card.evaluate(node => node.isConnected)).toBe(true);
			await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
			if (enabled) {
				await expect(tools).not.toHaveText('Enable the plugin to use its tools.');
			} else {
				await expect(tools).toHaveText('Enable the plugin to use its tools.');
			}
		}
		// A later notification from another window must update the same mounted controls.
		await disclosure.focus();
		await page.evaluate(() => window.ashSessionsIntegration.setNativeGitHubEnabled(false));
		await expect(toggle).not.toBeChecked();
		await expect(tools).toHaveText('Enable the plugin to use its tools.');
		await expect(disclosure).toBeFocused();
		await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
	});

	test('Yours opens a built-in immediately and shares its gallery artwork with Discover without a companion install', async () => {
		const { page } = browser;
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await expect(page.locator('.ash-customize')).toBeHidden();
		await page.goto('/sessions.html?customize&nativeGitHub=enabled&registryArtwork');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const release = await holdDiscovery(page, 'plugins');
		const root = page.locator('.ash-customize');
		const github = root.getByRole('button', { name: 'GitHub', exact: true });
		try {
			await openInstalled(page, 'plugins');
			await expect(github).toContainText('Native GitHub tools');
			await expect(github.locator('[data-ash-icon-id="github"]')).toBeVisible();
		} finally {
			await release.evaluate(done => done());
			await release.dispose();
		}
		await expect(github).toContainText('GitHub via MCP');
		const image = github.locator('img.ash-customize-resource-icon');
		await expect(image).toBeVisible();
		const src = await image.getAttribute('src');
		expect(src).toMatch(/^data:image\/svg\+xml;base64,/u);
		await github.click();
		await expect(root.locator('.extension-detail-icon img')).toHaveAttribute('src', src!);
		await expect(root.locator('.extension-summary')).toHaveText('GitHub via MCP');
		await expect(root.getByRole('switch')).toBeChecked();
		await root.getByRole('button', { name: /^Back to / }).click();
		await root.getByRole('tab', { name: 'Discover' }).click();
		const listing = root.getByRole('article').filter({ hasText: 'GitHub via MCP' });
		await expect(listing.locator('img.ash-customize-resource-icon')).toHaveAttribute('src', src!);
	});

	for (const enabled of [true, false]) {
		test(`unifies GitHub in Customize with the native provider ${enabled ? 'enabled' : 'disabled and MCP installed'}`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?customize&nativeGitHub=${enabled ? 'enabled' : 'disabled&pluginSkills&registryArtwork'}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			const root = page.locator('.ash-customize');
			await root.getByRole('tab', { name: 'Yours', exact: true }).click();
			const installed = root.locator('.ash-customize-row-name');
			await expect(installed.filter({ hasText: /^GitHub$/ })).toHaveCount(1);
			await expect(installed.filter({ hasText: 'marketplace.github@ash' })).toHaveCount(0);
			await expect(installed.filter({ hasText: 'code-review' })).toHaveCount(0);
			const description = enabled ? 'GitHub via MCP' : 'Work with repositories, issues, pull requests and workflow checks.';
			const yours = root.getByRole('button', { name: 'GitHub', exact: true });
			await expect(yours).toContainText(description);
			const image = yours.locator('img.ash-customize-resource-icon');
			if (enabled) await expect(yours.locator('[data-ash-icon-id="github"]')).toBeVisible();
			else await expect(image).toBeVisible();
			const artwork = enabled ? undefined : await image.getAttribute('src');
			await root.getByRole('tab', { name: 'Discover', exact: true }).click();
			const listing = root.getByRole('article').filter({ hasText: description });
			await expect(listing).toBeVisible();
			if (artwork) await expect(listing.locator('img.ash-customize-resource-icon')).toHaveAttribute('src', artwork);
			await root.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).click();
			const grid = root.getByRole('tabpanel', { name: 'Discover plugins' });
			const native = grid.getByRole('article').filter({ hasText: description });
			await expect(native.locator(enabled ? '[data-ash-icon-id="github"]' : 'img.ash-customize-resource-icon')).toHaveCSS('width', '28px');
			await expect(native.locator(enabled ? '[data-ash-icon-id="arrow-right"]' : '[data-ash-icon-id="sync"]')).toBeVisible();
			await expect(grid.getByRole('article').filter({ hasText: 'Another source' }).getByRole('button', { name: 'Install GitHub' })).toBeVisible();
			await expect(grid.getByRole('button', { name: 'GitHub', exact: true })).toHaveCount(2);
			if (enabled) await page.screenshot({ path: browser.info.outputPath('github-discovery.png') });
			await native.getByRole('button', { name: 'GitHub', exact: true }).press('Enter');
			await expect(root.locator('.extension-summary')).toContainText(description);
			if (artwork) await expect(root.locator('.extension-detail-icon img')).toHaveAttribute('src', artwork);
			await expect(root.locator('.extension-detail-info')).not.toContainText('ash.github');
			await expect(root.locator('.extension-info-verified')).toHaveText('Verified');
			await expect(root.locator('.extension-detail-info dd').last()).toHaveText('Built-in');
			await expect(root.getByRole('switch')).toBeChecked({ checked: enabled });
			await expect(root.locator('.extension-actions button')).toHaveCount(enabled ? 0 : 1);
			const more = root.getByRole('button', { name: 'More Actions', exact: true });
			await expect(more).toBeVisible();
			const toggleBox = (await root.getByRole('switch').boundingBox())!;
			const moreBox = (await more.boundingBox())!;
			expect(moreBox.x).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);
			expect(moreBox.y + moreBox.height / 2).toBeCloseTo(toggleBox.y + toggleBox.height / 2, 0);
			await more.press('Enter');
			await expect(page.locator('.ash-menu').getByRole('menuitem')).toHaveText(['Update', 'Export', 'Copy identifier', 'Uninstall']);
			await expect(page.getByRole('menuitem', { name: 'Update' })).toBeEnabled();
			await expect(page.getByRole('menuitem', { name: 'Uninstall' })).toBeDisabled();
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
			await expect(root.getByText('Native GitHub overview', { exact: true })).toBeVisible();
			const card = root.locator('.extension-connector');
			await expect(card.locator('.extension-connector-name')).toHaveText('GitHub');
			await expect(card.locator('.extension-connector-address > span')).toHaveText(['https://api.github.com']);
			if (!enabled) {
				await expect(card).toContainText('Enable the plugin to use its tools.');
				await more.click();
				await page.getByRole('menuitem', { name: 'Update', exact: true }).click();
				await expect(page.getByRole('dialog', { name: 'Update', exact: true })).toHaveCount(0);
			}
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`uses the host's skill source for developer badges and release details in ${locale}`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.setViewportSize({ width: 1400, height: 900 });
			await page.goto(`/sessions.html?customize&locale=${locale}`);
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			await openInstalledSkills(page);
			const root = page.locator('.ash-customize');
			const filter = root.getByRole('button', { name: chinese ? '筛选和排序资源' : 'Filter and sort resources' });
			await filter.hover();
			await expect(page.getByRole('tooltip')).toHaveText(chinese ? '筛选' : 'Filter');
			const select = async (name: string) => {
				await filter.click();
				await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
			};
			const names = root.locator('.ash-customize-row-name');
			await expect(names).toHaveCount(3);
			await select(chinese ? '已验证' : 'Verified');
			await expect(names).toHaveText(['pr-review']);
			await select(chinese ? '社区' : 'Community');
			await expect(names).toHaveCount(2);
			await expect(root.getByRole('button', { name: 'pr-review', exact: true })).toHaveCount(0);
			await select(chinese ? '全部' : 'All');
			await expect(names).toHaveCount(3);
			await expect(root.locator('.ash-customize-row-title [data-ash-icon-id="verified"]')).toHaveCount(1);
			await expect(root.getByRole('button', { name: 'writing-guide', exact: true }).locator('[data-ash-icon-id="verified"]')).toHaveCount(0);
			await root.getByRole('button', { name: 'pr-review', exact: true }).click();
			const info = root.locator('.extension-detail-info');
			const developer = info.locator('.extension-info-developer');
			await expect(info.locator('dt').first()).toHaveText(chinese ? '开发者' : 'Developer');
			await expect(developer.locator(':scope > span')).toHaveText(['Ash', chinese ? '已验证' : 'Verified']);
			await expect(developer.locator('.extension-info-verified [data-ash-icon-id="verified"]')).toBeVisible();
			await expect(info.locator('dd').nth(1)).toHaveText('ash.pr-review');
			await expect(info.locator('dd').nth(2)).toHaveText('1.0.0');
			await expect(info.locator('dd').nth(3)).toHaveText('2026-10-22');
			await expect(info.getByText(chinese ? '内置' : 'Built-in', { exact: true })).toHaveCount(0);
			await expect(info.getByRole('link', { name: 'SKILL.md' })).toBeVisible();
			await root.getByRole('button', { name: chinese ? '返回技能' : 'Back to Skills' }).click();
			await root.getByRole('button', { name: 'writing-guide', exact: true }).click();
			await expect(developer.locator(':scope > span')).toHaveText(['Ash', chinese ? '社区' : 'Community']);
			await expect(developer.locator('.extension-info-community [data-ash-icon-id="community"]')).toBeVisible();
			await expect(info.locator('dd').nth(1)).toHaveText('writing-guide');
			await expect(info.locator('dd').nth(2)).toHaveText(chinese ? '用户' : 'User');
			await info.screenshot({ path: browser.info.outputPath(`skill-community-${locale}.png`) });
		});

		test(`shows the Community badge next to the developer of a same-name package from another registry in ${locale}`, async () => {
			const { page } = browser;
			await page.setViewportSize({ width: 1400, height: 900 });
			await page.goto(`/sessions.html?customize&nativeGitHub=enabled&locale=${locale}`);
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			const root = page.locator('.ash-customize');
			const other = root.getByRole('article').filter({ hasText: 'Another source' });
			await expect(other.locator('[data-ash-icon-id="verified"]')).toHaveCount(0);
			await other.getByRole('button', { name: 'GitHub', exact: true }).click();
			const info = root.locator('.extension-detail-info');
			const developer = info.locator('.extension-info-developer');
			await expect(developer.locator(':scope > span')).toHaveText(['Orion', locale === 'en' ? 'Community' : '社区']);
			await expect(info.getByText('2.00KB', { exact: true })).toBeVisible();
			await expect(info.getByText(locale === 'en' ? 'Marketplace (other)' : '扩展市场（other）', { exact: true })).toBeVisible();
			await expect(info).not.toContainText('ash.github');
			await expect(info.locator('.extension-info-verified')).toHaveCount(0);
			const badge = developer.locator('.extension-info-community');
			const icon = badge.locator('[data-ash-icon-id="community"]');
			await expect(icon).toBeVisible();
			await expect(icon).toHaveCSS('font-size', '20px');
			for (const [theme, orange] of [
				['ash-light', 'rgb(166, 91, 0)'],
				['ash-dark', 'rgb(209, 134, 22)'],
				['ash-high-contrast-light', 'rgb(128, 68, 0)'],
				['ash-high-contrast-dark', 'rgb(255, 180, 84)'],
			]) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				await expect(badge).toHaveCSS('color', orange);
				await expect(icon).toHaveCSS('color', orange);
				await expect(badge).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				if (theme.includes('high-contrast')) {
					await expect(badge).not.toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
				}
				await info.screenshot({ path: browser.info.outputPath(`community-${locale}-${theme}.png`) });
			}
		});

		test(`shows localized registry descriptions and overview before installation in ${locale}`, async () => {
			const { page } = browser;
			await page.setViewportSize({ width: 1400, height: 900 });
			await page.goto(`/sessions.html?customize&pluginSkills&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			const root = page.locator('.ash-customize');
			const summary = locale === 'en' ? 'Continue ChatGPT conversations.' : '继续 ChatGPT 对话。';
			await expect(root.getByText(summary, { exact: true })).toBeVisible();
			const verified = root.locator('.ash-customize-row-title [data-ash-icon-id="verified"]');
			await expect(verified).toHaveCount(1);
			await verified.hover();
			const tooltip = page.getByRole('tooltip');
			await expect(tooltip).toHaveText(locale === 'en' ? 'This badge confirms that Ash is the publisher.' : '带有此徽标的内容均由 Ash 官方发布。');
			await expect(tooltip).toHaveCSS('font-size', '12px');
			await expect(tooltip).toHaveCSS('line-height', '18px');
			await expect(tooltip).toHaveCSS('padding', '2px 8px');
			await page.keyboard.press('Escape');
			await root.getByRole('button', { name: 'ChatGPT Web', exact: true }).click();
			await expect(root.locator('.extension-summary')).toHaveText(summary);
			const body = root.locator('.extension-detail-content p');
			await expect(body).toHaveText(locale === 'en' ? 'Open an existing chat.\n\nReload after installation.' : '打开已有对话。\n\n安装后重新加载窗口。');
			const info = root.locator('.extension-detail-info');
			await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', locale === 'en' ? 'Verified' : '已验证']);
			await expect(info).not.toContainText('ash.chatgpt-web');
			await expect(info).not.toContainText('@ash');
			await expect(info.getByText('2026-12-12', { exact: true })).toBeVisible();
			await expect(info.locator('dt').last()).toHaveText(locale === 'en' ? 'Download size' : '下载大小');
			await expect(info.locator('dd').last()).toHaveText('11.50MB');
			await expect(info.getByText(locale === 'en' ? 'Source' : '来源', { exact: true })).toHaveCount(0);
			await expect(info.getByText(locale === 'en' ? 'License' : '许可证', { exact: true })).toHaveCount(0);
			await expect(info.getByText('MIT', { exact: true })).toHaveCount(0);
			const bounds = (await body.boundingBox())!;
			expect((await info.boundingBox())!.x).toBeGreaterThan(bounds.x + bounds.width);
			const install = { name: locale === 'en' ? 'Install' : '安装', exact: true };
			await root.getByRole('button', install).click();
			await expect(info.locator('dt').last()).toHaveText(locale === 'en' ? 'Installed size' : '安装大小');
			await expect(info.locator('dd').last()).toHaveText('24.00MB');
			await expect(info).not.toContainText('11.50MB');
			await page.screenshot({ path: browser.info.outputPath(`customize-package-installed-size-${locale}.png`) });
		});
	}

	test('shows the same Ash publisher icon for marketplace plugins and skills', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&pluginSkills');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		for (const name of ['Plugins', 'Skills']) {
			await root.locator('.ash-segmented-control').getByRole('button', { name, exact: true }).click();
			await root.getByRole('button', { name: 'Search', exact: true }).click();
			await root.getByRole('searchbox').fill('ChatGPT');
			const row = root.getByRole('button', { name: 'ChatGPT Web', exact: true });
			const badge = row.locator('[data-ash-icon-id="verified"]');
			await expect(badge).toBeVisible();
			await expect(badge).toHaveCSS('font-size', '16px');
			const title = (await row.locator('.ash-customize-row-name').boundingBox())!;
			const icon = (await badge.boundingBox())!;
			expect(icon.x - title.x - title.width).toBeCloseTo(4, 1);
			expect(icon.y + icon.height / 2).toBeCloseTo(title.y + title.height / 2, 1);
			await root.getByRole('searchbox').press('Escape');
		}
	});

	test('keeps plugin names, descriptions and separators consistent from discovery to details across themes', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&nativeGitHub=enabled');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const plugin = root.getByRole('article').filter({ hasText: 'GitHub via MCP' });
		const detail = root.locator('.ash-customize-resource-details');
		const tabs = detail.locator('.extension-detail-tabs');
		const active = tabs.locator('.ash-tab.checked');
		for (const [theme, primary, description] of [
			['ash-light', 'rgb(26, 26, 26)', 'rgb(113, 113, 113)'],
			['ash-dark', 'rgb(250, 250, 250)', 'rgb(143, 143, 142)'],
			['ash-high-contrast-light', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)'],
			['ash-high-contrast-dark', 'rgb(255, 255, 255)', 'rgb(255, 255, 255)'],
		] as const) {
			await page.evaluate(id => window.ashSessionsIntegration.setTheme(id), theme);
			await expect(plugin.locator('.ash-customize-row-name')).toHaveCSS('color', primary);
			await expect(plugin.locator('[data-ash-icon-id="verified"]')).toBeVisible();
			await expect(plugin.locator('[data-ash-icon-id="verified"]')).toHaveCSS('color', description);
			await expect(plugin.locator('.ash-customize-row-description')).toHaveCSS('color', description);
			const separator = await plugin.evaluate(row => getComputedStyle(row, '::before').backgroundColor);
			if (theme.includes('high-contrast')) { expect(separator).toBe(primary); }
			else { expect(separator).toMatch(/^rgba\(.+, 0\.0\d+\)$/); }
			await plugin.getByRole('button', { name: 'GitHub', exact: true }).press('Enter');
			await expect(detail.getByRole('heading', { name: 'GitHub', exact: true })).toHaveCSS('color', primary);
			await expect(detail.locator('.extension-summary')).toHaveCSS('color', description);
			await expect(detail.getByText('Native GitHub overview')).toHaveCSS('color', primary);
			await expect(detail.getByRole('heading', { name: 'Connectors' })).toHaveCSS('font-size', '15px');
			await expect(active).toHaveCSS('border-bottom-color', primary);
			await expect(active).toHaveCSS('border-bottom-width', '2px');
			await expect(tabs).toHaveCSS('border-bottom-color', separator);
			await page.screenshot({ path: browser.info.outputPath(`plugin-details-${theme}.png`) });
			await root.getByRole('button', { name: /^Back to / }).click();
		}
	});

	for (const result of ['success', 'unavailable', 'invalid', 'navigate'] as const) {
		test(`Discover and plugin details reserve a blank icon slot while loading artwork (${result})`, async () => {
			const { page } = browser;
			// Prevent view restoration from fetching the icon before the request is held.
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await expect(page.locator('.ash-customize')).toBeHidden();
			await page.goto('/sessions.html?customize&pluginSkills&registryArtwork');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const gate = await page.evaluateHandle(result => {
				const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
				const icon = api.icon;
				let release!: () => void;
				const pending = new Promise<void>(resolve => { release = resolve; });
				api.icon = async params => {
					await pending;
					if (result === 'unavailable') throw new Error('offline');
					if (result === 'invalid') return { mediaType: 'image/svg+xml', dataBase64: btoa('invalid SVG') };
					return icon.call(api, params);
				};
				return () => { api.icon = icon; release(); };
			}, result);
			const grid = page.locator('.ash-customize-grid');
			const row = grid.getByRole('button', { name: 'GitHub', exact: true });
			const linear = grid.getByRole('button', { name: 'Linear', exact: true });
			const chatGPT = grid.getByRole('button', { name: 'ChatGPT Web', exact: true });
			const skill = grid.getByRole('button', { name: 'Standalone', exact: true });
			const name = row.locator('.ash-customize-row-name');
			const slot = row.locator('.ash-customize-resource-icon');
			const root = page.locator('.ash-customize');
			const detail = root.locator('.extension-detail-icon');
			let bounds;
			try {
				await page.locator('[data-action-id="sessions.open.customize"] button').click();
				await expect(name).toBeVisible();
				await expect(slot).toHaveCSS('visibility', 'hidden');
				await expect(slot).toHaveCSS('width', '28px');
				await expect(skill.locator('.ash-customize-resource-icon')).toHaveCSS('visibility', 'hidden');
				await expect(linear.locator('.ash-customize-resource-icon')).toHaveCSS('visibility', 'hidden');
				await expect(chatGPT.locator('[data-ash-icon-id="extensions-large"]')).toBeVisible();
				bounds = await name.boundingBox();
				await row.click();
				await expect(root.getByRole('heading', { name: 'GitHub', exact: true })).toBeVisible();
				await expect(detail).toHaveCSS('width', '48px');
				await expect(detail.locator('.ash-icon')).toBeHidden();
				await expect(detail.locator('img')).toBeHidden();
				if (result === 'navigate') {
					await root.getByRole('button', { name: /^Back to / }).click();
					await chatGPT.click();
					await expect(root.getByRole('heading', { name: 'ChatGPT Web', exact: true })).toBeVisible();
				}
			} finally {
				await gate.evaluate(release => release());
				await gate.dispose();
			}
			if (result === 'navigate') {
				await expect(grid.locator('img.ash-customize-resource-icon')).toHaveCount(3);
				await expect(detail.locator('[data-ash-icon-id="extensions-32"]')).toBeVisible();
				await expect(detail.locator('img')).toBeHidden();
			} else {
				await expect(detail.locator(result === 'success' ? 'img' : '.ash-icon')).toBeVisible();
			}
			await root.getByRole('button', { name: /^Back to / }).click();
			const loaded = result === 'success' || result === 'navigate';
			await expect(row.locator(loaded ? 'img.ash-customize-resource-icon' : '[data-ash-icon-id="github"]')).toBeVisible();
			await expect(linear.locator(loaded ? 'img.ash-customize-resource-icon' : '[data-ash-icon-id="extensions-large"]')).toBeVisible();
			await expect(skill.locator(loaded ? 'img.ash-customize-resource-icon' : '[data-ash-icon-id="skill-large"]')).toBeVisible();
			expect(await name.boundingBox()).toEqual(bounds);
		});
	}

	test('uses verified registry artwork in plugin discovery and details', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&pluginSkills&registryArtwork');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const row = root.getByRole('button', { name: 'GitHub', exact: true });
		const image = row.locator('img.ash-customize-resource-icon');
		await expect(image).toHaveCSS('width', '28px');
		await expect(image).toHaveCSS('height', '28px');
		await root.evaluate(el => el.setAttribute('data-color-scheme', 'dark'));
		await expect(image).toHaveCSS('filter', 'none');
		const src = await image.getAttribute('src');
		expect(src).toMatch(/^data:image\/svg\+xml;base64,/u);
		await row.click();
		const detail = root.locator('.extension-detail-icon img');
		await expect(detail).toBeVisible();
		await expect(detail).toHaveAttribute('src', src!);
		await expect(detail).toHaveCSS('width', '32px');
		await expect(detail).toHaveCSS('height', '32px');
		await expect(detail).toHaveCSS('padding', '0px');
	});

	test('uses the shared connector card and localized keyboard controls for a market plugin in Chinese', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1400, height: 900 });
		await page.goto('/sessions.html?customize&packageConnector&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		await openPlugin(page, 'Data explorer');
		const section = page.locator('.ash-customize .extension-plugin-connectors');
		await expect(section.getByRole('heading', { name: '连接器', exact: true })).toBeVisible();
		await expect(page.locator('.ash-customize .extension-detail-status')).toBeHidden();
		await expect(section.locator('dt')).toHaveText(['MCP URL', '状态']);
		await expect(section.locator('.extension-connector-account')).toHaveText('待登录');
		const toggle = section.getByRole('button', { name: 'Team library 连接器详情' });
		await toggle.press('Enter');
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await expect(toggle).toBeFocused();
		await toggle.press('Space');
		await expect(section.getByRole('button', { name: '复制 MCP URL' })).toBeVisible();
		await page.screenshot({ path: browser.info.outputPath('customize-plugin-connector-zh.png') });
	});

	test('legacy unbound connectors cannot open the file picker under either publisher', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1400, height: 900 });
		await page.goto('/sessions.html?customize&docsPlugin');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const pick = page.locator('.ash-customize').getByRole('button', { name: 'Connect Local Word Document…', exact: true });
		await openInstalled(page, 'plugins');
		const docs = page.locator('.ash-customize-grid').getByRole('article').filter({ hasText: 'Docs' });
		await expect(docs).toHaveCount(2);
		await docs.filter({ hasText: 'marketplace.docs@other' }).getByRole('button', { name: 'Docs', exact: true }).click();
		await expect(page.locator('.ash-customize').getByRole('button', { name: 'More Actions', exact: true })).toBeVisible();
		await expect(pick).toHaveCount(0);
		await openInstalled(page, 'plugins');
		await docs.filter({ hasNotText: 'marketplace.docs@other' }).getByRole('button', { name: 'Docs', exact: true }).click();
		await expect(page.locator('.ash-customize').getByRole('heading', { name: 'Docs', exact: true })).toBeVisible();
		await expect(pick).toHaveCount(0);
		const root = page.locator('.ash-customize');
		await expect(root.getByRole('button', { name: 'Show installed versions' })).toHaveCount(0);
		const toggle = root.getByRole('switch', { name: 'Enable extension' });
		await expect(toggle).toBeChecked();
		await root.locator('.extension-connector-tools summary').click();
		await expect(root.locator('.extension-connector-tools div')).toHaveText('docs_read');
		await toggle.press('Space');
		await expect(root.locator('.extension-connector-account')).toHaveText('Disabled');
		await expect(toggle).not.toBeChecked();
		await toggle.press('Space');
		await expect(root.locator('.extension-connector-account')).toHaveText('Unavailable');
		await expect(toggle).toBeChecked();
		await expect(page.locator('body')).not.toHaveAttribute('data-docs-picked', 'true');
		await expect(page.locator('body')).not.toHaveAttribute('data-docs-released', 'true');
	});

	test('retries a failed skill inventory instead of offering bundled skills for installation', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&builtInSkillListing&pluginSkills');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const standalone = root.getByRole('button', { name: 'Standalone', exact: true });
		await expect(standalone).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.setCustomizeDetailsRead('offline'));
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await root.getByRole('searchbox').fill('e');
		await expect(root.getByRole('status')).toContainText('Skill inventory unavailable');
		await expect(root.getByRole('button', { name: 'Linear', exact: true })).toBeVisible();
		await expect(standalone).toHaveCount(0);
		await expect(root.getByRole('button', { name: 'Code Review', exact: true })).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.setCustomizeDetailsRead('ready'));
		await root.getByRole('button', { name: 'Retry', exact: true }).click();
		await expect(standalone).toBeVisible();
		await expect(root.getByRole('button', { name: 'Code Review', exact: true })).toHaveCount(0);
	});

	test('hides built-in skills and their official listings but keeps a same-name personal skill', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&builtInSkillListing');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills' }).click();
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await root.getByRole('searchbox').fill('Code Review');
		await expect(root.getByRole('status')).toContainText('No matching resources');
		await expect(root.getByRole('button', { name: 'Install Code Review' })).toHaveCount(0);
		await openInstalled(page, 'skills');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['research-notes', 'code-review', 'writing-guide', 'pr-review']);
		await expect(root.getByRole('button', { name: 'code-review', exact: true })).toContainText('My own review checklist.');
	});

	test('a standalone skill shares the listing and artwork across both collections and opens its own instructions', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&pluginSkills&registryArtwork');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const row = root.getByRole('button', { name: 'Standalone', exact: true });
		const description = 'Reusable instructions for the current workspace.';
		const image = row.locator('img.ash-customize-resource-icon');
		await expect(image).toBeVisible();
		const src = await image.getAttribute('src');
		for (const collection of ['Discover', 'Yours']) {
			await root.getByRole('tab', { name: collection, exact: true }).click();
			await expect(row).toContainText(description);
			await expect(image).toHaveAttribute('src', src!);
			await row.click();
			await expect(root.getByRole('heading', { name: 'Standalone', exact: true })).toBeVisible();
			await expect(root.locator('.extension-summary')).toHaveText(description);
			await expect(root.locator('.extension-detail-icon img')).toHaveAttribute('src', src!);
			await expect(root.getByRole('switch', { name: 'Enable skill' })).not.toBeChecked();
			await root.getByRole('tab', { name: 'Diagnostics' }).click();
			await expect(root.getByRole('tabpanel')).toContainText('$standalone');
			await root.getByRole('button', { name: /^Back to / }).click();
		}
	});

	test('keeps bundled skills in their plugins and shares unframed rows with Discover', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1400, height: 900 });
		await page.goto('/sessions.html?customize&pluginSkills');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		const item = (name: string) => root.getByRole('button', { name, exact: true });
		await openInstalled(page, 'skills');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Standalone', 'research-notes', 'writing-guide', 'pr-review']);
		await expect(item('code-review')).toHaveCount(0);
		await expect(item('local-notes')).toHaveCount(0);
		await expect(item('Standalone')).toBeVisible();
		await expect(item('fixture.skill@ash')).toHaveCount(0);
		await openPlugin(page, 'Local productivity');
		await root.getByRole('tab', { name: 'Skills', exact: true }).click();
		const skills = root.getByRole('tabpanel', { name: 'Skills' });
		await expect(skills.getByRole('button', { name: 'local-notes', exact: true })).toBeVisible();
		await openPlugin(page, 'GitHub');
		await root.getByRole('tab', { name: 'Skills', exact: true }).click();
		await expect(skills.locator('.ash-customize-row-name')).toHaveText('code-review');
		await expect(skills.locator('.ash-customize-row-metadata')).toHaveCount(0);
		await expect(skills.locator('[data-ash-icon-id="verified"]')).toBeVisible();
		const skillRow = skills.getByRole('button', { name: 'code-review', exact: true });
		const skillActions = skills.getByRole('toolbar', { name: 'code-review', exact: true });
		await expect(skillActions).toHaveCSS('opacity', '0');
		await skillRow.hover();
		await expect(skillActions).toHaveCSS('opacity', '1');
		await expect(skillRow.locator(':scope > [data-ash-icon-id="skill-large"]')).toHaveCSS('width', '28px');
		await expect(skills.getByRole('article')).toHaveCSS('border-width', '0px');
		const size = await skillRow.boundingBox();
		await skillRow.click();
		const info = root.locator('.extension-detail-info');
		await expect(info.locator('.extension-info-developer > span')).toHaveText(['Ash', 'Verified']);
		await expect(info.locator('dd').nth(1)).toHaveText('ash.github');
		await expect(info.getByText('Marketplace', { exact: true })).toHaveCount(0);
		await expect(info.getByText('512B', { exact: true })).toBeVisible();
		await expect(root.getByRole('switch', { name: 'Enable skill' })).not.toBeChecked();
		await openInstalled(page, 'plugins');
		await root.getByRole('tab', { name: 'Discover', exact: true }).click();
		await root.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).click();
		const discover = root.getByRole('tabpanel', { name: 'Discover plugins' });
		await expect(discover.locator('.ash-customize-row-name')).toHaveText(['ChatGPT Web', 'GitHub', 'Linear']);
		await expect(discover).not.toContainText('1.0.0');
		for (const [name, icon] of [['GitHub', 'github'], ['Linear', 'extensions-large'], ['ChatGPT Web', 'extensions-large']] as const) {
			const row = discover.getByRole('button', { name, exact: true });
			const glyph = row.locator(`:scope > [data-ash-icon-id="${icon}"]`);
			await expect(glyph).toHaveCSS('width', '28px');
			await expect(glyph).toHaveCSS('border-width', '0px');
			const toolbar = discover.getByRole('toolbar', { name, exact: true });
			const arrow = toolbar.locator('[data-ash-icon-id="arrow-right"]');
			if (name === 'GitHub') {
				await expect(arrow).toBeVisible();
				await expect(toolbar.getByRole('button')).toHaveAttribute('tabindex', '-1');
			} else {
				await expect(arrow).toHaveCount(0);
				const install = toolbar.getByRole('button', { name: 'Install ' + name, exact: true });
				await expect(install.locator('[data-ash-icon-id="add-large"]')).toBeVisible();
			}
		}
		const rows = discover.locator('.ash-customize-row');
		const separators = () => discover.getByRole('article').evaluateAll(items => items.map(item => {
			const rule = getComputedStyle(item, '::before');
			if (rule.content === 'none') return null;
			const bounds = item.getBoundingClientRect();
			const title = item.querySelector('.ash-customize-row-name')!.getBoundingClientRect();
			const leadingIcon = item.querySelector('.ash-customize-resource-icon')!.getBoundingClientRect();
			return {
				height: rule.height,
				start: bounds.left + parseFloat(rule.insetInlineStart) - title.left,
				end: parseFloat(rule.insetInlineEnd) - (leadingIcon.left - bounds.left),
			};
		}));
		const line = { height: '1px', start: 0, end: 0 };
		expect(await separators()).toEqual([null, null, line]);
		const [first, second, third] = await rows.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()));
		expect(first.width).toBe(size!.width);
		expect(first.height).toBe(size!.height);
		expect(second.y).toBe(first.y);
		expect(second.x - first.right).toBeCloseTo(16, 1);
		expect(third.x).toBe(first.x);
		expect(third.y - first.bottom).toBeCloseTo(1, 1);
		const plus = (await discover.getByRole('button', { name: 'Install ChatGPT Web' }).boundingBox())!;
		const icon = (await rows.first().locator('.ash-customize-resource-icon').boundingBox())!;
		const text = (await rows.first().locator('.ash-customize-row-text').boundingBox())!;
		const inset = icon.x - first.x;
		expect(text.y - first.y).toBeCloseTo(inset, 1);
		expect(first.bottom - text.y - text.height).toBeCloseTo(inset, 1);
		expect(first.right - plus.x - plus.width).toBeCloseTo(inset, 1);
		expect(plus.x - text.x - text.width).toBeCloseTo(text.x - icon.x - icon.width, 1);
		const open = discover.getByRole('button', { name: 'Details for GitHub', exact: true });
		const arrow = (await open.boundingBox())!;
		expect([arrow.width, arrow.height]).toEqual([plus.width, plus.height]);
		expect(first.right - (plus.x + plus.width / 2)).toBeCloseTo(second.right - (arrow.x + arrow.width / 2), 1);
		await page.screenshot({ path: browser.info.outputPath('customize-discover-plugins.png') });
		const githubRow = rows.nth(1);
		await githubRow.hover();
		await expect(open).toHaveCSS('background-color', /, 0\.05\)$/);
		await open.hover();
		await expect(open).toHaveCSS('background-color', /, 0\.08\)$/);
		await expect(githubRow).toHaveCSS('border-radius', '12px');
		await expect(open).toHaveCSS('border-radius', '8px');
		await expect(githubRow).toHaveCSS('background-color', /, 0\.04\)$/);
		await page.screenshot({ path: browser.info.outputPath('customize-arrow-hover.png') });
		await rows.first().press('ArrowDown');
		await expect(rows.nth(2)).toBeFocused();
		await page.setViewportSize({ width: 740, height: 900 });
		await expect(root).toHaveClass(/narrow/);
		expect(await separators()).toEqual([null, line, line]);
		await rows.nth(2).press('ArrowUp');
		const github = discover.getByRole('button', { name: 'GitHub', exact: true });
		await expect(github).toBeFocused();
		await github.press('Enter');
		await expect(root.locator('.extension-detail-icon [data-ash-icon-id="github"]')).toBeVisible();
		await expect(root.locator('.extension-detail-icon [data-ash-icon-id="github"]')).toHaveCSS('width', '32px');
		await expect(root.locator('.extension-detail-icon')).toHaveCSS('width', '48px');
	});

	test('hover hides only adjacent dividers in the same column, including over Install', async () => {
		const { page } = browser;
		const grid = page.locator('.ash-customize-grid');
		const rows = grid.getByRole('article');
		await expect(rows).toHaveCount(4);
		const visibleDividers = () => rows.evaluateAll(items => items.flatMap((item, index) => {
			const rule = getComputedStyle(item, '::before');
			return rule.content !== 'none' && rule.visibility === 'visible' ? [index] : [];
		}));
		const hero = page.locator('.ash-customize-hero');
		await hero.hover();
		expect(await visibleDividers()).toEqual([2, 3]);
		const bounds = await grid.boundingBox();
		await rows.first().hover();
		expect(await visibleDividers()).toEqual([3]);
		await page.screenshot({ path: browser.info.outputPath('customize-divider-hover.png') });
		await rows.nth(2).hover();
		await rows.nth(2).getByRole('button', { name: /^Install / }).hover();
		expect(await visibleDividers()).toEqual([3]);
		await rows.nth(1).hover();
		expect(await visibleDividers()).toEqual([2]);
		await hero.hover();
		expect(await visibleDividers()).toEqual([2, 3]);
		expect(await grid.boundingBox()).toEqual(bounds);

		await page.setViewportSize({ width: 740, height: 900 });
		await expect(page.locator('.ash-customize')).toHaveClass(/narrow/);
		await rows.nth(1).hover();
		expect(await visibleDividers()).toEqual([3]);
		await hero.hover();
		expect(await visibleDividers()).toEqual([1, 2, 3]);
	});

	test('shows a bundled account in its plugin details and lists the connection once', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&packageConnector');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await page.setViewportSize({ width: 1280, height: 900 });
		await openInstalled(page, 'plugins');
		const registryPlugin = root.getByRole('button', { name: 'Data explorer', exact: true });
		const localPlugin = root.getByRole('button', { name: 'Local productivity', exact: true });
		await expect(registryPlugin).toBeVisible();
		await expect(localPlugin).toHaveAccessibleDescription('Local plugin');
		await expect(localPlugin).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(localPlugin).toHaveCSS('padding', '12px 52px 12px 12px');
		const firstColumn = (await registryPlugin.boundingBox())!;
		const secondColumn = (await localPlugin.boundingBox())!;
		expect(secondColumn.y).toBe(firstColumn.y);
		expect(secondColumn.x - firstColumn.x - firstColumn.width).toBeCloseTo(16, 1);
		await page.screenshot({ path: browser.info.outputPath('customize-installed-plugins.png') });
		await localPlugin.press('ArrowLeft');
		await expect(registryPlugin).toBeFocused();
		await page.setViewportSize({ width: 740, height: 900 });
		await expect(root).toHaveClass(/narrow/);
		await registryPlugin.press('ArrowDown');
		await expect(localPlugin).toBeFocused();
		const firstRow = (await registryPlugin.boundingBox())!;
		const secondRow = (await localPlugin.boundingBox())!;
		expect(secondRow.x).toBe(firstRow.x);
		expect(secondRow.y - firstRow.y - firstRow.height).toBeCloseTo(1, 1);
		await registryPlugin.press('Enter');
		const details = root.locator('.ash-customize-resource-details');
		const card = details.locator('.extension-connector');
		await expect(card).toHaveCount(1);
		await expect(card.locator('.extension-connector-address > span')).toHaveText('https://library.example.test/mcp');
		await expect(page.locator('body')).toHaveAttribute('data-library-released', 'true');
		await expect(details.getByRole('complementary')).not.toContainText('Team library');
		const toggle = card.getByRole('button', { name: 'Team library connector details' });
		await toggle.press('Enter');
		await expect(card.locator('dl')).toBeHidden();
		await toggle.press('Space');
		await expect(card.locator('dl')).toBeVisible();
		expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await expect(details.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(details.locator('.extension-summary')).not.toHaveText(/fixture\.package-0/u);
		await expect(details.getByRole('complementary').getByText('fixture.package-0', { exact: true })).toHaveCount(0);
		await details.getByRole('button', { name: 'More Actions', exact: true }).click();
		await expect(page.getByRole('menuitem', { name: 'Copy identifier', exact: true })).toBeEnabled();
		await page.keyboard.press('Escape');
		await expect(details.getByRole('tabpanel').getByRole('heading', { name: 'About' })).toHaveCount(0);
		const info = details.getByRole('complementary');
		await expect(info.locator('dt').filter({ hasText: 'Last updated' })).toHaveCount(0);
		await expect(info.locator('dt').filter({ hasText: /^(Source|Package size|Installed size|Download size)$/ })).toHaveCount(0);
		await expect(details).toContainText('Team library');
		await expect(card.locator('.extension-connector-account')).toHaveText('Pending sign-in');
		await openInstalled(page, 'connectors');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Team library']);
		await expect(root.locator('.ash-customize-row-metadata')).toContainText('From fixture.package-0');
		await expect(root.locator('.ash-customize-row > .ash-customize-resource-icon')).toHaveAttribute('data-ash-icon-id', 'connectors');
		await root.getByRole('button', { name: 'Add', exact: true }).click();
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem', { name: 'Browse catalog' }).locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'telescope');
		await expect(menu.getByRole('menuitem', { name: 'Add connection' }).locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'connectors');
		await expect(menu.getByRole('separator')).toHaveCount(0);
		await menu.getByRole('menuitem', { name: 'Browse catalog' }).click();
		await expect(root.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await root.getByRole('tab', { name: 'Yours' }).click();
		await root.getByRole('button', { name: 'Add', exact: true }).click();
		await expect(menu.getByRole('menuitem').or(menu.getByRole('separator'))).toHaveText([
			'Import plugin or skill', 'Add connection',
			'',
			'Create a skill', 'Create with Ash',
		]);
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`keeps collection controls and result rows stable while switching and refreshing in ${locale}`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			if (chinese) {
				await page.goto('/sessions.html?customize&locale=zh-CN');
				await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
				await page.locator('.ash-sessions-activity-content')
					.getByRole('button', { name: '自定义', exact: true }).click();
			}
			await openInstalledSkills(page);
			await collapseSidebar(page);
			const root = page.locator('.ash-customize');
			const panel = root.getByRole('tabpanel');
			const rows = panel.getByRole('article');
			const collection = root.locator('.ash-catalog-toolbar > .ash-tab-list-underline');
			const yours = root.getByRole('tab', { name: chinese ? '我的' : 'Yours', exact: true });
			const actions = root.getByRole('toolbar', { name: chinese ? '自定义操作' : 'Customization actions' });
			const grid = root.locator('.ash-customize-grid');
			for (const width of [1280, 740]) {
				await page.setViewportSize({ width, height: 720 });
				if (width <= 740) {
					await expect(root).toHaveClass(/narrow/);
				} else {
					await expect(root).not.toHaveClass(/narrow/);
				}
				const title = (await root.locator('.ash-sessions-page-title').boundingBox())!;
				const collectionBounds = (await collection.boundingBox())!;
				expect(collectionBounds.y).toBeGreaterThanOrEqual(title.y + title.height);
				expect(collectionBounds.x).toBeCloseTo(title.x);
				await root.getByRole('tab', { name: chinese ? '发现' : 'Discover', exact: true }).click();
				await page.evaluate(() => window.ashSessionsIntegration.setCustomizeDetailsRead('hold'));
				await yours.click();
				try {
					await expect(panel).toHaveAttribute('aria-busy', 'true');
					await expect(root.getByRole('status')).toHaveText(chinese ? '正在加载资源…' : 'Loading resources…');
					expect(await collection.boundingBox()).toEqual(collectionBounds);
				} finally {
					await page.evaluate(() => window.ashSessionsIntegration.completeCustomizeDetails());
				}
				await expect(panel).toHaveAttribute('aria-busy', 'false');
				await expect(rows).toHaveCount(5);
				const gridTop = (await grid.boundingBox())!.y;
				await page.evaluate(() => window.ashSessionsIntegration.setCustomizeDetailsRead('hold'));
				await openInstalled(page, 'all');
				try {
					await expect(panel).toHaveAttribute('aria-busy', 'true');
					await expect(rows).toHaveCount(5);
					expect((await grid.boundingBox())!.y).toBe(gridTop);
				} finally {
					await page.evaluate(() => window.ashSessionsIntegration.completeCustomizeDetails());
				}
				await expect(panel).toHaveAttribute('aria-busy', 'false');
				await page.screenshot({ path: browser.info.outputPath(`customize-results-${locale}-${width}.png`) });
				await root.getByRole('tab', { name: chinese ? '发现' : 'Discover', exact: true }).click();
				await root.locator('.ash-segmented-control').getByRole('button', { name: chinese ? '技能' : 'Skills', exact: true }).click();
				await expect(rows).toHaveCount(4);
				await expect(panel.getByRole('button', { name: chinese ? '刷新' : 'Refresh', exact: true })).toHaveCount(0);
				await expect(panel.locator('.ash-customize-results-heading .ash-count-badge')).toHaveCount(0);
				expect(await collection.boundingBox()).toEqual(collectionBounds);
				if (width === 740) {
					const actionsBounds = (await actions.boundingBox())!;
					expect(actionsBounds.x).toBeGreaterThan(collectionBounds.x + collectionBounds.width);
					expect(actionsBounds.y + actionsBounds.height / 2).toBeCloseTo(
						collectionBounds.y + collectionBounds.height / 2,
						0,
					);
				}
				await root.locator('.ash-segmented-control').getByRole('button', { name: chinese ? '插件' : 'Plugins', exact: true }).click();
				await expect(panel).toHaveAttribute('aria-busy', 'false');
				expect(await collection.boundingBox()).toEqual(collectionBounds);
				await root.locator('.ash-segmented-control').getByRole('button', { name: chinese ? '技能' : 'Skills', exact: true }).click();
				await yours.click();
				await expect(rows).toHaveCount(5);
				expect(await collection.boundingBox()).toEqual(collectionBounds);
			}
			await root.getByRole('button', { name: chinese ? '搜索' : 'Search', exact: true }).click();
			await root.getByRole('searchbox').fill('writing');
			await expect(rows).toHaveCount(1);
			await root.getByRole('searchbox').fill('absent-synthetic-resource');
			await expect(rows).toHaveCount(0);
			await expect(root.getByRole('status')).toBeVisible();
		});
	}

	test('opens embedded skill details and restores the filtered and scrolled catalog with keyboard focus', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		await page.setViewportSize({ width: 760, height: 400 });
		const root = page.locator('.ash-customize');
		const catalog = root.locator('.ash-customize-catalog');
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await root.getByRole('searchbox').fill('instructions');
		await root.getByRole('button', { name: 'Filter and sort resources' }).click();
		await expect(page.getByRole('menuitemcheckbox', { name: /^Name:/ })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['research-notes', 'writing-guide', 'pr-review']);
		const open = root.getByRole('button', { name: 'pr-review', exact: true });
		await open.evaluate(element => element.scrollIntoView({ block: 'center' }));
		await open.focus();
		const scrollTop = await catalog.evaluate(element => element.scrollTop);
		expect(scrollTop).toBeGreaterThan(0);
		await open.press('Enter');
		const detail = root.locator('.ash-customize-resource-details');
		await expect(detail.getByRole('heading', { name: 'pr-review', exact: true })).toBeVisible();
		await expect(detail.getByRole('tab')).toHaveText(['Overview', 'Instructions', 'Diagnostics']);
		await expect(catalog).toBeHidden();
		const back = root.getByRole('button', { name: 'Back to Skills', exact: true });
		await expect(back).toBeFocused();
		await expect(
			page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Customize', exact: true }),
		).toHaveAttribute('aria-current', 'page');
		await detail.getByRole('tab', { name: 'Overview', exact: true }).focus();
		await page.keyboard.press('End');
		await expect(detail.getByRole('tab', { name: 'Diagnostics', exact: true })).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(detail.getByRole('tabpanel', { name: 'Diagnostics', exact: true })).toContainText(
			'No skill diagnostics.',
		);
		await page.keyboard.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Back button above the details/);
		await page.keyboard.press('Escape');
		await back.click();
		await expect(detail).toHaveCount(0);
		await expect(open).toBeFocused();
		await expect(root.getByRole('searchbox')).toHaveValue('instructions');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['research-notes', 'writing-guide', 'pr-review']);
		expect(await catalog.evaluate(element => element.scrollTop)).toBe(scrollTop);
		await open.press('Enter');
		await expect(root.locator('.ash-customize-resource-details')).toHaveCount(1);
		await expect(detail.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute(
			'aria-selected',
			'true',
		);
		await back.press('Enter');
		await expect(root.locator('.ash-customize-resource-scrollable')).toHaveCount(0);
	});

	test('returns from a pending detail read and ignores its late result after opening another skill', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		await page.evaluate(() => window.ashSessionsIntegration.setCustomizeDetailsRead('hold'));
		const root = page.locator('.ash-customize');
		await root.getByRole('button', { name: 'writing-guide', exact: true }).click();
		await expect(root.locator('.ash-customize-resource-details')).toContainText('Loading resources');
		await expect(root.locator('.extension-detail-icon [data-ash-icon-id="skill-32"]')).toBeVisible();
		await root.getByRole('button', { name: 'Back to Skills', exact: true }).click();
		await root.getByRole('button', { name: 'research-notes', exact: true }).click();
		await expect(root.locator('.ash-customize-resource-details')).toContainText('Reusable research instructions.');
		await page.evaluate(() => window.ashSessionsIntegration.completeCustomizeDetails());
		await expect(root.locator('.ash-customize-resource-details')).toHaveCount(1);
		await expect(
			root.locator('.ash-customize-resource-details').getByRole('heading', { name: 'research-notes', exact: true }),
		).toBeVisible();
		await expect(root.locator('.ash-customize-resource-details')).not.toContainText('Reusable writing instructions.');
	});

	test('failed detail reads return to the skill row with a visible error', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		await page.evaluate(() => window.ashSessionsIntegration.setCustomizeDetailsRead('fail'));
		const root = page.locator('.ash-customize');
		const skill = root.getByRole('button', { name: 'writing-guide', exact: true });
		await skill.click();
		await expect(root.getByRole('status')).toContainText('Synthetic detail failure');
		await expect(root.locator('.ash-customize-catalog')).toBeVisible();
		await expect(skill).toBeFocused();
		await expect(root.locator('.ash-customize-resource-details')).toHaveCount(0);
		await skill.press('Enter');
		await expect(root.locator('.ash-customize-resource-details')).toContainText('Reusable writing instructions.');
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`renders page details with responsive layout and localized return navigation in ${locale}`, async () => {
			const { page } = browser;
			await page.setViewportSize({ width: 1618, height: 900 });
			const chinese = locale === 'zh-CN';
			if (chinese) {
				await page.goto('/sessions.html?customize&locale=zh-CN');
				await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
				await page
					.locator('.ash-sessions-activity-content')
					.getByRole('button', { name: '自定义', exact: true })
					.click();
			}
			await openInstalledSkills(page);
			const root = page.locator('.ash-customize');
			const skill = root.getByRole('button', { name: 'writing-guide', exact: true });
			const checkColumn = async (...elements: Locator[]) => {
				const host = (await root.boundingBox())!;
				const width = Math.min(host.width - 40, 960);
				const x = host.x + (host.width - width) / 2;
				for (const element of elements) {
					const bounds = (await element.boundingBox())!;
					expect(bounds.width).toBe(width);
					expect(bounds.x).toBeCloseTo(x);
				}
				return x;
			};
			const catalogHeader = root.locator('.ash-catalog-header');
			const grid = root.locator('.ash-customize-grid');
			await expect(grid).toHaveCSS('width', '960px');
			await checkColumn(catalogHeader, grid);
			const iconStyle = (icon: Locator) => icon.evaluate(element => {
				const { width, height, color, fontFamily, fontWeight } = getComputedStyle(element);
				return { id: element.getAttribute('data-ash-icon-id'), width, height, color, fontFamily, fontWeight };
			});
			const rowIcon = await iconStyle(skill.locator('[data-ash-icon-id="skill-large"]'));
			await skill.click();
			const detail = root.locator('.ash-customize-resource-details');
			await expect(detail.getByRole('heading', { name: 'writing-guide', exact: true })).toHaveCSS(
				'font-size',
				'18px',
			);
			const detailIcon = detail.locator('.extension-detail-icon');
			await expect(detailIcon).toHaveCSS('width', '48px');
			await expect(detailIcon).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(detailIcon).toHaveText('');
			expect(await iconStyle(detailIcon.locator('.ash-icon'))).toEqual({ ...rowIcon, id: 'skill-32', width: '32px', height: '32px' });
			await expect(detail.getByRole('tab')).toHaveText(
				chinese ? ['概览', '说明', '诊断'] : ['Overview', 'Instructions', 'Diagnostics'],
			);
			await expect(detail.getByRole('tablist', { name: chinese ? '资源详情' : 'Resource details' })).toBeVisible();
			await expect(detail.locator('.extension-summary')).toHaveText('Reusable writing instructions.');
			await expect(detail.getByRole('complementary').getByText('writing-guide', { exact: true })).toBeVisible();
			await expect(detail.getByRole('tab').first()).toHaveCSS('font-weight', '400');
			await expect(detail.getByRole('tab').nth(1)).toHaveCSS('color', 'rgb(26, 26, 26)');
			await expect(detail.getByRole('tab').first()).toHaveCSS('padding-left', '12px');
			await expect(detail.getByRole('tab').first().locator('..')).toHaveCSS('height', '40px');
			await expect(detail.getByRole('tab').first().locator('..')).toHaveCSS(
				'background-color',
				'rgba(0, 0, 0, 0)',
			);
			await expect(detail.getByRole('tab').first().locator('..')).not.toHaveCSS(
				'border-bottom-color',
				'rgba(0, 0, 0, 0)',
			);
			const back = root.getByRole('button', { name: chinese ? '返回技能' : 'Back to Skills', exact: true });
			await expect(back).toBeVisible();
			const checkDetailColumn = async () => {
				const x = await checkColumn(
					detail.locator('.extension-detail-header'),
					detail.locator('.extension-detail-tabs'),
					detail.locator('.extension-detail-body'),
				);
				expect((await back.boundingBox())!.x).toBeCloseTo(x);
			};
			await checkDetailColumn();
			const body = (await detail.locator('.extension-detail-body').boundingBox())!;
			expect((await detail.getByRole('complementary').boundingBox())!.x).toBe(body.x);
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				await expect(detail.locator('.extension-detail-info')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await expect(detail.locator('.extension-detail-info')).toHaveCSS('padding', '0px');
				await expect(detail.locator('.extension-detail-info')).toHaveCSS('border-top-width', '0px');
			}
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
			await page.screenshot({ path: browser.info.outputPath(`customize-detail-${locale}.png`) });
			await page.setViewportSize({ width: 760, height: 900 });
			await expect(detail).toHaveClass(/compact/);
			await checkDetailColumn();
			const content = (await detail.locator('.extension-detail-content').boundingBox())!;
			const info = (await detail.locator('.extension-detail-info').boundingBox())!;
			expect(info.y).toBeGreaterThanOrEqual(content.y + content.height);
			expect(await root.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await page.screenshot({ path: browser.info.outputPath(`customize-detail-narrow-${locale}.png`) });
			await back.click();
			await expect(skill).toBeFocused();
			await checkColumn(catalogHeader, grid);
		});
	}

	test('keeps installed skills the same height and shows the full single-line summary on hover', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		const grid = page.locator('.ash-customize-grid');
		const rows = grid.locator('.ash-customize-row');
		await expect(rows).toHaveCount(3);
		const review = grid.getByRole('button', { name: 'pr-review', exact: true });
		const description = review.locator('.ash-customize-row-description');
		const summary = (await description.textContent())!;
		await expect(description).toHaveCSS('color', 'rgb(113, 113, 113)');
		await expect(description).toHaveCSS('line-height', '21px');
		await expect(review).toHaveAccessibleDescription(`${summary} · This badge confirms that Ash is the publisher.`);
		await expect(description).toHaveCSS('white-space', 'nowrap');
		await expect(description).toHaveCSS('text-overflow', 'ellipsis');
		await expect(review).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(review).toHaveCSS('padding', '12px 52px 12px 12px');
		await expect(review).toHaveCSS('gap', '12px');
		const icon = review.locator('[data-ash-icon-id="skill-large"]');
		await expect(icon).toHaveCSS('width', '28px');
		await expect(icon).toHaveCSS('height', '28px');
		const arrow = grid.getByRole('button', { name: 'Details for pr-review', exact: true });
		await expect(arrow.locator('[data-ash-icon-id="arrow-right"]')).toBeVisible();
		await rows.first().press('Tab');
		await expect(rows.nth(1)).toBeFocused();
		await description.hover();
		await expect(description).toHaveCSS('color', 'rgb(113, 113, 113)');
		await expect(review.locator('[data-ash-icon-id="verified"]')).toHaveCSS('color', 'rgb(113, 113, 113)');
		await expect(page.getByRole('tooltip')).toHaveText(summary);
		await page.keyboard.press('Escape');
		await page.mouse.move(0, 0);
		await expect(description).toHaveCSS('color', 'rgb(113, 113, 113)');
		for (const width of [1280, 760]) {
			await page.setViewportSize({ width, height: 900 });
			await expect(page.locator('.ash-customize')).toHaveClass(width === 760 ? /narrow/ : /^(?!.*narrow)/);
			const dimensions = await grid.locator('.ash-customize-row-description').evaluateAll(lines =>
				lines.map(line => ({
					lines: Math.round(line.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(line).lineHeight)),
					truncated: line.scrollWidth > line.clientWidth,
				})),
			);
			expect(dimensions).toEqual([
				{ lines: 1, truncated: false },
				{ lines: 1, truncated: false },
				{ lines: 1, truncated: true },
			]);
			const first = (await rows.first().boundingBox())!;
			const second = (await rows.nth(1).boundingBox())!;
			const heights = await rows.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
			expect(heights).toEqual([first.height, first.height, first.height]);
			const gridWidth = (await grid.boundingBox())!.width;
			if (width === 760) {
				expect(first.width).toBe(gridWidth);
				expect(second.x).toBe(first.x);
			} else {
				expect(first.width).toBeCloseTo((gridWidth - 16) / 2, 1);
				expect(second.y).toBe(first.y);
				const arrows = await grid.locator('[data-ash-icon-id="arrow-right"]').evaluateAll(icons => icons.map(icon => icon.getBoundingClientRect().top));
				expect(arrows[0]).toBe(arrows[1]);
			}
			await page.screenshot({ path: browser.info.outputPath(`customize-skills-${width}.png`) });
		}
		await description.click();
		await expect(page.locator('.ash-customize-resource-details').getByRole('heading', { name: 'pr-review', exact: true })).toBeVisible();
	});

	test('keeps search editing and focus in the shared toolbar slot', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		const root = page.locator('.ash-customize');
		const search = root.getByRole('button', { name: 'Search', exact: true });
		const input = root.getByRole('searchbox', { includeHidden: true });
		await search.click();
		await input.fill('writing');
		await input.press('Home');
		await input.press('ArrowRight');
		await expect(input).toBeFocused();
		await input.press('Backspace');
		await expect(input).toHaveValue('riting');
		const close = root.getByRole('button', { name: 'Close search', exact: true });
		await root.getByRole('button', { name: 'Filter and sort resources' }).focus();
		await expect(input).toBeVisible();
		await expect(close).toHaveJSProperty('tabIndex', -1);
		await page.keyboard.press('ArrowLeft');
		await expect(input).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(close).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(input).toHaveValue('');
		await expect(input).toBeHidden();
		await expect(search).toBeFocused();
		await expect(root.locator('.ash-customize-row')).toHaveCount(3);
		await search.click();
		await input.press('ArrowDown');
		await expect(root.getByRole('button', { name: 'research-notes', exact: true })).toBeFocused();
		await expect(input).toBeHidden();
		await expect(root.locator('.ash-input-box-action > .ash-input-box')).toHaveAttribute('inert', '');
		await search.click();
		await input.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Activate Search to expand its input/);
		await expect(input).toBeHidden();
		await page.keyboard.press('Escape');
		await expect(search).toBeFocused();
	});

	test('switches categories and discovery, handles source failures, and opens package details', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		await collapseSidebar(page);
		const root = page.locator('.ash-customize');
		await root.getByRole('tab', { name: 'Yours', exact: true }).click();
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['research-notes', 'Local productivity', 'writing-guide', 'pr-review', 'Team library']);
		await root.getByRole('tab', { name: 'Discover', exact: true }).click();
		await root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true }).click();
		await expect(root.locator('.ash-customize-item')).toHaveCount(4);
		await expect(root.locator('.ash-customize-row-metadata')).toHaveCount(0);
		await expect(root.locator('.ash-customize-hero')).toBeVisible();
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await expect
			.poll(() =>
				root
					.locator('.ash-input-box-action')
					.evaluate(element => element.getAnimations({ subtree: true }).length),
			)
			.toBe(0);
		const field = root.locator('.ash-input-box-action > .ash-input-box');
		const icon = field.locator('.ash-input-box-leading-icon');
		await expect(icon).toHaveAttribute('data-ash-icon-id', 'search-large');
		await expect(icon).toHaveAttribute('aria-hidden', 'true');
		const iconBounds = (await icon.boundingBox())!;
		const inputBounds = (await root.getByRole('searchbox').boundingBox())!;
		const textInset = await root.getByRole('searchbox').evaluate(input => parseFloat(getComputedStyle(input).paddingInlineStart));
		expect(inputBounds.x + textInset - iconBounds.x - iconBounds.width).toBeGreaterThanOrEqual(8);
		await expect(
			root.getByRole('button', { name: 'Filter and sort resources' }).locator('.ash-icon-label-icon > .ash-icon'),
		).toHaveAttribute('data-ash-icon-id', 'list-filter');
		for (const control of [
			field,
			root.getByRole('button', { name: 'Add', exact: true }),
		]) {
			await expect(control).toHaveCSS('border-radius', '8px');
		}
		for (const name of ['Filter and sort resources', 'Install Data explorer']) {
			if (name === 'Install Data explorer') await root.getByRole('button', { name: 'Data explorer', exact: true }).hover();
			await root.getByRole('button', { name, exact: true }).hover();
			await expect(page.getByRole('tooltip')).toHaveText(name === 'Filter and sort resources' ? 'Filter' : name);
			await page.keyboard.press('Escape');
		}
		await page.screenshot({ path: browser.info.outputPath('customize-light.png') });
		await root.getByRole('button', { name: 'Filter and sort resources' }).click();
		await expect(page.getByRole('menuitemcheckbox', { name: 'Ash fixtures' })).toBeVisible();
		await page.keyboard.press('Escape');
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await root.getByRole('searchbox').fill('error');
		await expect(root.getByRole('status')).toContainText('Synthetic catalog failure');
		await root.getByRole('searchbox').fill('data');
		await expect(root.locator('.ash-customize-row-name')).toHaveText(['Data explorer']);
		await root.getByRole('button', { name: 'Data explorer', exact: true }).click();
		await expect(page.locator('.ash-customize-resource-details')).toBeVisible();
		await expect(page.locator('.ash-customize-resource-details')).toContainText('Data explorer');
	});

	test('native permissions stay selected during discovery and can retry a missing catalog or a failed provider read', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&nativeGitHub=enabled');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await openInstalled(page, 'plugins');
		const github = page.locator('.ash-customize-grid').getByRole('button', { name: 'GitHub', exact: true });
		await expect(github).toBeVisible();
		const gate = await page.evaluateHandle(() => {
			const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
			const read = api.builtInProviders.bind(api);
			let release!: () => void;
			const pending = new Promise<void>(resolve => { release = resolve; });
			type Response = 'missing' | 'failed' | 'ready' | 'empty';
			let mode: Response = 'missing';
			api.builtInProviders = async () => {
				await pending;
				if (mode === 'failed') { throw new Error('offline'); }
				const result = await read();
				if (mode === 'missing') { return { ...result, providers: result.providers.map(({ id, enabled, running }) => ({ id, enabled, running })) }; }
				const tools = mode === 'empty' ? [] : [{
					name: 'read_pr', title: 'Read pull request', definitionDigest: 'a'.repeat(64), permission: 'ask' as const, description: '', readOnly: true,
				}];
				return { ...result, providers: result.providers.map(provider => ({ ...provider, tools })) };
			};
			return (next: Response) => { mode = next; release(); };
		});
		const detail = page.locator('.ash-customize-resource-details:visible');
		const tab = detail.getByRole('tab', { name: 'Permissions' });
		const panel = detail.getByRole('tabpanel', { name: 'Permissions' });
		const retry = panel.getByRole('button', { name: 'Retry' });
		try {
			await github.click();
			await tab.click();
			await expect(panel.getByRole('status')).toHaveText('Loading tool permissions…');
			await expect(panel).toHaveAttribute('aria-busy', 'true');
			await gate.evaluate(set => set('missing'));
			await expect(panel.getByRole('status')).toHaveText('Could not load tool permissions.');
			await expect(panel.getByRole('toolbar')).toHaveCount(0);
			await gate.evaluate(set => set('failed'));
			await retry.press('Enter');
			await expect(detail.getByRole('switch')).toHaveCount(0);
			await expect(retry).toBeVisible();
			await gate.evaluate(set => set('ready'));
			await retry.click();
			await expect(panel.locator('.plugin-tool-name')).toHaveText('Read pull request');
			await expect(panel).toHaveAttribute('aria-busy', 'false');
			await expect(tab).toBeFocused();
			await gate.evaluate(set => set('empty'));
			await page.evaluate(() => window.ashSessionsIntegration.setNativeGitHubEnabled(true));
			await expect(panel.getByRole('status')).toHaveText('This plugin has no configurable tool permissions.');
			await expect(panel.getByRole('toolbar')).toHaveCount(0);
		} finally {
			await gate.evaluate(set => set('empty'));
			await gate.dispose();
		}
	});

	test('installed permissions keep an unavailable MCP server separate from a successful empty catalog', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&packageConnector=choice');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => {
			const api = globalThis.ashWebWorkbenchHost!.api;
			const read = api.extensionManagement.builtInProviders.bind(api.extensionManagement);
			let fail = true;
			api.extensionManagement.builtInProviders = async () => {
				if (fail) { fail = false; throw new Error('offline'); }
				return read();
			};
			let unavailable = true;
			Object.assign(api.mcpServerStatus, {
				isAvailable: true,
				read: async () => {
					const status = unavailable ? 'unavailable' : 'connected';
					unavailable = false;
					return {
						catalogGeneration: 1, servers: [
							{ id: 'marketplace:fixture.package-0:mcp:fixture.mcp', state: { status }, toolCount: 0 },
							{ id: 'marketplace:other:mcp:fixture.mcp', state: { status: 'unavailable' }, toolCount: 0 },
						]
					};
				},
			});
		});
		await openPlugin(page, 'Data explorer');
		const panel = page.getByRole('tabpanel', { name: 'Permissions' });
		await page.getByRole('tab', { name: 'Permissions' }).click();
		await expect(panel.getByRole('status')).toHaveText('Could not load tool permissions.');
		const retry = panel.getByRole('button', { name: 'Retry' });
		await retry.click();
		await expect(retry).toBeVisible();
		await retry.click();
		await expect(panel.getByRole('status')).toHaveText('This plugin has no configurable tool permissions.');
		await expect(retry).toHaveCount(0);
		await expect(panel.getByRole('toolbar')).toHaveCount(0);
	});

	test('a late permission failure cannot replace another plugin after navigation', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&packageConnector=choice');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await root.getByRole('tab', { name: 'Discover' }).click();
		const gate = await page.evaluateHandle(() => {
			const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
			const read = api.builtInProviders;
			let release!: () => void;
			const pending = new Promise<void>(resolve => { release = resolve; });
			api.builtInProviders = async () => { await pending; throw new Error('offline'); };
			return () => { api.builtInProviders = read; release(); };
		});
		try {
			await root.getByRole('button', { name: 'Data explorer', exact: true }).click();
			await root.getByRole('tab', { name: 'Permissions' }).click();
			await expect(root.getByRole('tabpanel', { name: 'Permissions' })).toHaveAttribute('aria-busy', 'true');
			await root.getByRole('button', { name: 'Back to Discover' }).click();
			await root.getByRole('button', { name: 'Document studio', exact: true }).click();
			await expect(root.getByRole('tab', { name: 'Features' })).toBeVisible();
		} finally {
			await gate.evaluate(release => release());
			await gate.dispose();
		}
		await expect(root.getByRole('tab', { name: 'Permissions' })).toHaveCount(0);
		await expect(root.getByRole('button', { name: 'Retry' })).toHaveCount(0);
	});

	test('Discover opens the installed release and shares its tool permissions with Yours', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&upgradeDocs');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		const root = page.locator('.ash-customize');
		await root.getByRole('tab', { name: 'Discover', exact: true }).click();
		await root.getByRole('button', { name: 'Word', exact: true }).click();
		const details = root.locator('.ash-customize-resource-details:visible');
		await expect(details.getByRole('heading', { name: 'Word', exact: true })).toBeVisible();
		await expect(details).toContainText('0.2.0');
		const permissions = details.getByRole('tab', { name: 'Permissions' });
		await expect(permissions).toHaveCount(0);
		await details.getByRole('button', { name: 'Update', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Update', exact: true }).click();
		await expect(details).toContainText('0.9.0');
		await permissions.click();
		const row = details.locator('.plugin-tool-row').filter({ hasText: 'Read document' });
		const icons = row.locator('.ash-segmented-control-option > .ash-icon');
		await expect(icons).toHaveCount(3);
		for (const icon of await icons.all()) {
			await expect(icon).toHaveCSS('font-size', '20px');
		}
		const deny = row.getByRole('button', { name: 'Disable', exact: true });
		await expect(row.getByRole('button', { name: 'Ask every time' })).toHaveAttribute('aria-pressed', 'true');
		await deny.click();
		await expect(deny).toHaveAttribute('aria-pressed', 'true');
		await root.getByRole('button', { name: 'Back to Discover' }).click();
		await openPlugin(page, 'Word');
		await permissions.click();
		await expect(deny).toHaveAttribute('aria-pressed', 'true');
	});

	test('updates from the installed plugin when its original release is offline', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&upgradeDocs');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		await openPlugin(page, 'Word');
		const root = page.locator('.ash-customize');
		await expect(root).toContainText('0.2.0');
		await root.getByRole('button', { name: 'Update', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Update', exact: true }).click();
		await expect(root).toContainText('0.9.0');
		await expect(root.locator('.extension-detail-info')).not.toContainText('ash.docs');
		await expect(root.getByRole('heading', { name: 'Word', exact: true })).toBeVisible();
		await expect(root.locator('.extension-connector-name')).toHaveText(['Microsoft Word', 'Word file editing']);
		const tools = root.locator('.extension-connector-tools');
		await expect(tools.locator('summary')).toHaveText(['2 tools', '3 tools']);
		for (const toggle of await tools.locator('summary').all()) { await toggle.click(); }
		await expect(tools.locator('div')).toHaveText(['accept_revision, add_comment', 'create_document, edit_copy, read_file']);
		await root.getByRole('tab', { name: 'Features', exact: true }).click();
		const features = root.getByRole('tabpanel', { name: 'Features', exact: true });
		await expect(features).toContainText('Connector: document-provider');
		await expect(features).toContainText('MCP: word-files — Word file editing');
		await expect(features).toContainText('Read local DOCX files, create files and edit copies');
		await expect(features).toContainText('MCP: word-live — Word live editing');
		await expect(features).toContainText('Read and edit the document open in Microsoft Word on Windows');
		await expect(features).toContainText('Skill: word');
		await expect(root.getByRole('button', { name: 'Update', exact: true })).toHaveCount(0);
	});

	for (const surface of ['Discover', 'plugin details']) {
		test(`shows inline progress during installation and allows retry after failure in ${surface}`, async () => {
			const { page } = browser;
			const root = page.locator('.ash-customize');
			const discover = surface === 'Discover';
			const row = root.getByRole('button', { name: 'Document studio', exact: true });
			if (discover) await row.hover();
			else await row.click();
			const container = discover ? root : root.locator('.ash-customize-resource-details');
			const action = { name: 'Install', exact: true };
			const install = container.getByRole('button', discover ? { name: 'Install Document studio', exact: true } : action);
			const review = page.getByRole('dialog', action);
			const spinner = install.locator('.ash-loading-spinner');

			const gate = await page.evaluateHandle(() => {
				const api = globalThis.ashWebWorkbenchHost!.api.extensionManagement;
				const { install } = api;
				let release!: () => void;
				const pending = new Promise<void>(resolve => { release = resolve; });
				api.install = async () => { await pending; throw new Error('Synthetic installation failure'); };
				return () => { api.install = install; release(); };
			});
			try {
				const before = await install.boundingBox();
				await install.click();
				await expect(review).toHaveCount(0);
				await page.mouse.move(0, 0);
				await expect(install).toBeDisabled();
				await expect(install).toHaveAttribute('aria-busy', 'true');
				await expect(install).toHaveCSS('opacity', '1');
				await expect(install.locator('.ash-button-content')).toHaveCSS('opacity', '0');
				await expect(spinner).toBeVisible();
				await expect(spinner).toHaveCSS('width', '12px');
				await expect(spinner).toHaveCSS('height', '12px');
				await expect(spinner).toHaveCSS('mask-image', /radial-gradient.*1\.5px/);
				await expect(spinner).toHaveCSS('animation-name', 'ash-loading-spinner-spin');
				expect(await install.boundingBox()).toEqual(before);
				if (discover) {
					await expect(root.getByRole('toolbar', { name: 'Document studio' })).toHaveCSS('opacity', '1');
					await expect(root.getByRole('toolbar', { name: 'Data explorer' })).toHaveCSS('opacity', '0');
				}
				const screenshot = discover ? 'customize-discover-installing' : 'customize-plugin-installing';
				await page.screenshot({ path: browser.info.outputPath(`${screenshot}.png`) });
				await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
				await expect(spinner).toHaveCSS('background-image', /conic-gradient/);
				await page.screenshot({ path: browser.info.outputPath(`${screenshot}-dark.png`) });
				await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
				await expect(spinner).toHaveCSS('animation-name', 'none');
				await expect(spinner).toHaveCSS('mask-image', 'none');
				await expect(spinner).toHaveCSS('border-top-width', '1px');
				await page.emulateMedia({ reducedMotion: null, forcedColors: null });
			} finally {
				await gate.evaluate(release => release());
				await gate.dispose();
			}
			await expect(container.getByRole('status')).toContainText('Synthetic installation failure');
			await expect(spinner).toHaveCount(0);
			await expect(install.locator('.ash-button-content')).toHaveCSS('opacity', '1');
			await expect(install).toBeEnabled();
			await expect(install).toBeFocused();
			if (discover) await row.hover();
			await install.click();
			if (discover) {
				await expect(row).toBeFocused();
				await expect(root.getByRole('button', { name: 'Details for Document studio' })).toBeVisible();
			} else {
				await expect(container).toContainText('Installed size');
			}
			await expect(install).toHaveCount(0);
		});
	}

	test('Plugins installs standalone MCP packages and regular plugins and then offers details', async () => {
		const { page } = browser;
		const root = page.locator('.ash-customize');
		await page.goto('/sessions.html?customize&standaloneMcp');
		await page.locator('[data-action-id="sessions.open.customize"] button').click();
		await expect(root.getByRole('tab')).toHaveText(['Yours', 'Discover']);
		await root.getByRole('button', { name: 'Document studio', exact: true }).click();
		await expect(root.getByRole('tab', { name: 'Features' })).toBeVisible();
		await expect(root.getByRole('tab', { name: 'Permissions' })).toHaveCount(0);
		await root.getByRole('button', { name: 'Back to Discover' }).click();
		await root.getByRole('button', { name: 'Data explorer', exact: true }).click();
		const card = root.locator('.extension-connector');
		await expect(card).toHaveCount(1);
		await expect(card.locator('.extension-connector-name')).toHaveText('Data service');
		await expect(card).toContainText('Search records');
		await expect(card.locator('dt')).toHaveText(['Description', 'Tools', 'Status']);
		await expect(card.locator('.extension-connector-address')).toHaveCount(0);
		await expect(card.locator('.extension-connector-account')).toHaveText('Not installed');
		await expect(card.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
		const toggle = card.getByRole('button', { name: 'Data service MCP server details' });
		await toggle.press('Space');
		await expect(card.locator('dl')).toBeHidden();
		await toggle.press('Enter');
		await card.locator('summary').click();
		await expect(card.locator('.extension-connector-tools div')).toHaveText('find, read');
		await page.screenshot({ path: browser.info.outputPath('plugin-standalone-mcp.png') });
		await root.getByRole('button', { name: 'Back to Discover' }).click();
		for (const name of ['Data explorer', 'Document studio']) {
			const toolbar = root.getByRole('toolbar', { name, exact: true });
			const install = toolbar.getByRole('button', { name: 'Install ' + name, exact: true });
			await root.getByRole('button', { name, exact: true }).hover();
			await install.click();
			const review = page.getByRole('dialog', { name: 'Install', exact: true });
			if (name === 'Data explorer') {
				await expect(review).toContainText('The registry did not provide the permissions for this MCP server.');
				await review.getByRole('button', { name: 'Install', exact: true }).click();
			} else {
				await expect(review).toHaveCount(0);
			}
			await expect(toolbar.locator('[data-ash-icon-id="arrow-right"]')).toBeVisible();
			await expect(install).toHaveCount(0);
		}
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`upgrades a renamed plugin in place in ${locale}`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto('/sessions.html?customize&upgradeDocs&registryArtwork&locale=' + locale);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.customize"] button').click();
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), chinese ? 'ash-light' : 'ash-dark');
			const root = page.locator('.ash-customize');
			await openInstalled(page, 'plugins');
			await expect(root.locator('.ash-customize-row-name')).toHaveText(['Local productivity', 'Word']);
			await root.getByRole('tab', { name: chinese ? '发现' : 'Discover', exact: true }).click();
			const toolbar = root.getByRole('toolbar', { name: 'Word', exact: true });
			const update = toolbar.getByRole('button', { name: chinese ? '将 Word 更新到 0.9.0' : 'Update Word to 0.9.0', exact: true });
			await expect(update.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'sync');
			const word = page.locator('.ash-customize').getByRole('button', { name: 'Word', exact: true });
			await expect(toolbar).toHaveCSS('opacity', '0');
			await word.hover();
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(update).toHaveCSS('background-color', /, 0\.05\)$/);
			await update.hover();
			await expect(update).toHaveCSS('background-color', /, 0\.08\)$/);
			await page.screenshot({ path: browser.info.outputPath(`plugin-update-${locale}.png`) });
			await page.mouse.move(0, 0);
			await expect(toolbar).toHaveCSS('opacity', '0');
			await word.press('Tab');
			await expect(update).toBeFocused();
			await expect(toolbar).toHaveCSS('opacity', '1');
			const label = chinese ? '更新' : 'Update';
			await update.click();
			await expect(page.locator('.ash-dialog-message').filter({ hasText: /Word.+0\.9\.0/u })).toBeVisible();
			await page.getByRole('button', { name: label, exact: true }).click();
			await expect(toolbar.locator('[data-ash-icon-id="arrow-right"]')).toBeVisible();
			await openInstalled(page, 'plugins');
			await expect(root.locator('.ash-customize-row-name')).toHaveText(['Local productivity', 'Word']);
			await expect(page.locator('.ash-customize-row-name').filter({ hasText: /^Docs$/ })).toHaveCount(0);
		});

		test(`installs a skill and returns focus to its details row in ${locale}`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			if (chinese) {
				await page.goto('/sessions.html?customize&locale=zh-CN');
				await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
				await page
					.locator('.ash-sessions-activity-content')
					.getByRole('button', { name: '自定义', exact: true })
					.click();
			}
			const root = page.locator('.ash-customize');
			await root.locator('.ash-segmented-control').getByRole('button', { name: chinese ? '技能' : 'Skills', exact: true }).click();
			const install = root.getByRole('button', {
				name: chinese ? '安装 Data explorer' : 'Install Data explorer',
				exact: true,
			});
			await expect(install.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'add-large');
			const details = root.getByRole('button', { name: 'Data explorer', exact: true });
			const actions = root.getByRole('toolbar', { name: 'Data explorer', exact: true });
			await expect(actions).toHaveCSS('opacity', '0');
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), chinese ? 'ash-light' : 'ash-dark');
			await details.hover();
			await expect(actions).toHaveCSS('opacity', '1');
			await expect(details).toHaveCSS('background-color', /, 0\.04\)$/);
			const rowHover = await details.evaluate(element => getComputedStyle(element).backgroundColor);
			await expect(install).toHaveCSS('background-color', /, 0\.05\)$/);
			await expect(details).not.toContainText('Ash fixtures');
			const rowBounds = (await details.boundingBox())!;
			const actionBounds = (await install.boundingBox())!;
			expect(actionBounds.width).toBe(actionBounds.height);
			expect(actionBounds.x + actionBounds.width).toBeLessThan(rowBounds.x + rowBounds.width);
			expect(actionBounds.y + actionBounds.height / 2).toBeCloseTo(rowBounds.y + rowBounds.height / 2, 1);
			await install.hover();
			await expect(details).toHaveCSS('background-color', rowHover);
			await expect(install).toHaveCSS('background-color', /, 0\.08\)$/);
			await page.mouse.down();
			try {
				await expect(install).toHaveCSS('background-color', /, 0\.12\)$/);
				await expect(details).toHaveCSS('background-color', rowHover);
				await page.mouse.move(0, 0);
			} finally {
				await page.mouse.up();
			}
			await expect(install).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await details.hover();
			await install.hover();
			await page.screenshot({ path: browser.info.outputPath(`customize-install-hover-${locale}.png`) });
			await details.hover();
			await expect(install).toHaveCSS('background-color', /, 0\.05\)$/);
			await details.press('Tab');
			await expect(install).toBeFocused();
			await page.mouse.move(0, 0);
			await expect(actions).toHaveCSS('opacity', '1');
			await page.keyboard.press('Enter');
			const arrow = root.getByRole('toolbar', { name: 'Data explorer', exact: true }).locator('[data-ash-icon-id="arrow-right"]');
			await expect(arrow).toBeVisible();
			await expect(details).toBeFocused();
			await expect(install).toHaveCount(0);
			const toast = page.locator('.ash-notification');
			await expect(toast).toHaveCount(1);
			const status = toast.locator('.ash-notification-severity');
			await expect(status.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'pass-filled');
			await expect(status).toHaveAccessibleName(chinese ? '成功' : 'Success');
			await expect(toast.locator('.ash-notification-message')).toHaveText(
				chinese ? 'Data explorer 已安装，可以使用。' : 'Data explorer is installed and ready to use.',
			);
			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
			await expect(arrow).toBeVisible();
			await expect(status).toHaveCSS('color', 'rgb(16, 124, 16)');
			await page.screenshot({ path: browser.info.outputPath(`customize-skill-installed-${locale}.png`) });
			await toast.locator('.ash-notification-toolbar button').first().click();
			await expect(toast).toHaveCount(0);
			for (const theme of ['ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				await expect(arrow).toBeVisible();
				if (theme.includes('high-contrast')) {
					await expect(details).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
				}
			}
			await details.hover();
			await arrow.click();
			await expect(page.locator('.ash-customize-resource-details')).toContainText('Data explorer');
			await expect(toast).toHaveCount(0);
		});
	}

	test('failed installations keep the install action without success feedback', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&installFails');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page
			.locator('.ash-sessions-activity-content')
			.getByRole('button', { name: 'Customize', exact: true })
			.click();
		const root = page.locator('.ash-customize');
		await root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true }).click();
		const install = root.getByRole('button', { name: 'Install Data explorer', exact: true });
		await root.getByRole('button', { name: 'Data explorer', exact: true }).hover();
		await install.click();
		await expect(root.getByRole('status')).toContainText('Synthetic installation failure');
		await expect(install).toBeEnabled();
		await expect(install.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'add-large');
		await expect(install).toBeFocused();
		await expect(page.locator('.ash-notification')).toHaveCount(0);
	});

	test('supports keyboard categories, row navigation, narrow layouts and high contrast', async () => {
		const { page } = browser;
		await openInstalledSkills(page);
		await collapseSidebar(page);
		const root = page.locator('.ash-customize');
		await root.getByRole('tab', { name: 'Discover', exact: true }).click();
		await root.locator('.ash-segmented-control').getByRole('button', { name: 'Plugins', exact: true }).focus();
		await page.keyboard.press('ArrowRight');
		await expect(root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true })).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(root.locator('.ash-segmented-control').getByRole('button', { name: 'Skills', exact: true })).toHaveAttribute(
			'aria-pressed',
			'true',
		);
		const actions = root.getByRole('toolbar', { name: 'Customization actions' });
		await actions.getByRole('button', { name: 'Filter and sort resources' }).focus();
		await page.keyboard.press('ArrowRight');
		await expect(actions.getByRole('button', { name: 'Add', exact: true })).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(actions.getByRole('button', { name: 'Filter and sort resources' })).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(page.getByRole('menuitemcheckbox', { name: 'Recommended' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(actions.getByRole('button', { name: 'Filter and sort resources' })).toBeFocused();
		await root.getByRole('tab', { name: 'Yours', exact: true }).press('Enter');
		await expect(root.locator('.ash-customize-row')).toHaveCount(5);
		await root.getByRole('button', { name: 'Search', exact: true }).click();
		await page.keyboard.press('ArrowDown');
		await expect(root.getByRole('button', { name: 'research-notes', exact: true })).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(root.locator('.ash-customize-row').nth(2)).toBeFocused();
		await page.keyboard.press('ArrowUp');
		await expect(root.locator('.ash-customize-row').first()).toBeFocused();
		await page.keyboard.press('End');
		await expect(root.getByRole('button', { name: 'Team library', exact: true })).toBeFocused();
		await page.setViewportSize({ width: 740, height: 900 });
		await expect(root).toHaveClass(/narrow/);
		expect(await root.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		const rows = root.locator('.ash-customize-row');
		await rows.first().press('ArrowDown');
		await expect(rows.nth(1)).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await expect(rows.first()).toHaveCSS('box-shadow', 'none');
		await expect(rows.first()).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
	});

	test('renders the Chinese navigation and catalog controls', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?customize&catalog&projectCreation&projectSidebarTree&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page
			.locator('.ash-sessions-activity-content')
			.getByRole('button', { name: '自定义', exact: true })
			.click();
		const root = page.locator('.ash-customize');
		await expect(root.getByRole('heading', { name: '自定义', exact: true })).toBeVisible();
		await expect(root.getByRole('tab')).toHaveText(['我的', '发现']);
		await expect(root.getByRole('tab', { name: '发现', exact: true })).toHaveAttribute('aria-selected', 'true');
		await root.locator('.ash-segmented-control').getByRole('button', { name: '技能', exact: true }).click();
		await expect(root.locator('.ash-segmented-control').getByRole('button', { name: '技能', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(root.locator('.ash-customize-hero')).toContainText('让 Ash 学会新的工作方法');
		await expect(root.getByRole('status')).toContainText('4 个资源');
		await root.getByRole('button', { name: '搜索', exact: true }).click();
		await expect(root.getByRole('searchbox', { name: '搜索', exact: true })).toBeFocused();
		await expect(root.getByRole('button', { name: '关闭搜索', exact: true })).toBeVisible();
		await root.getByRole('searchbox').press('Escape');
		await expect(root.getByRole('button', { name: '搜索', exact: true })).toBeFocused();
		await root.getByRole('button', { name: '筛选和排序资源' }).hover();
		await expect(page.getByRole('tooltip')).toHaveText('筛选');
		await page.keyboard.press('Escape');
		await page.screenshot({ path: browser.info.outputPath('customize-zh-cn.png') });
		const add = root.getByRole('button', { name: '添加', exact: true });
		await expect(add.locator('.ash-icon-label-container')).toBeVisible();
		await expect(add.locator('[data-ash-icon-id="add-large"]')).toHaveCount(0);
		const indicator = add.locator('.ash-dropdown-menu-indicator [data-ash-icon-id="chevron-down-compact"]');
		await expect(indicator).toBeVisible();
		await expect(indicator).toHaveCSS('font-size', '12px');
		await add.click();
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem').or(menu.getByRole('separator'))).toHaveText(['导入技能', '', '创建技能', '用 Ash 创建']);
		await expect(menu.getByRole('separator')).toBeVisible();
		await expect(menu).toHaveCSS('padding', '6px');
		await expect(menu).toHaveCSS('min-width', '0px');
		for (const item of await menu.getByRole('menuitem').all()) {
			await expect(item).toHaveCSS('height', '28px');
			await expect(item).toHaveCSS('column-gap', '8px');
			await expect(item.locator('.ash-menu-leading-slot .ash-icon')).toBeVisible();
			await expect(item.locator('.ash-menu-trailing-slot')).toBeHidden();
		}
		const buttonBounds = (await add.boundingBox())!;
		const surface = menu.locator('..');
		const menuBounds = (await surface.boundingBox())!;
		expect(menuBounds.y - buttonBounds.y - buttonBounds.height).toBeCloseTo(8, 0);
		expect(menuBounds.x + menuBounds.width).toBeCloseTo(buttonBounds.x + buttonBounds.width, 0);
		await page.screenshot({ path: browser.info.outputPath('customize-add-menu-zh-cn.png') });
		await page.keyboard.press('Escape');
		await expect(add).toBeFocused();
	});
});
