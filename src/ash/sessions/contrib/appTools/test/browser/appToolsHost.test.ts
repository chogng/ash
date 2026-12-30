import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('appTools browser component', () => {
	const browserTests = useBrowserTests();
	for (const mode of ['Code', 'Chat']) {
		test(`${mode} scrolls overflowing root and nested conversation titles beside the toolbar`, async () => {
			const { page } = browserTests;
			await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
			const rootTitle = '测试主对话的长标题，悬停以后应完整显示最后几个字';
			const nestedTitle = '测试分支对话的长标题，悬停以后也应完整显示末尾';
			const params = new URLSearchParams({ nested: '', leadingIcons: '', locale: 'zh-CN', rootTitle, nestedTitle });
			if (mode === 'Chat') {
				params.set('chatMode', '');
			}
			await page.goto(`/appTools.html?${params}`);
			const list = page.locator('.ash-sessions-list');
			await list.evaluate(node => {
				node.style.inlineSize = '260px';
			});
			const short = list.getByRole('button', { name: 'Task 1', exact: true });
			for (const title of [rootTitle, nestedTitle]) {
				const titleButton = page.getByRole('button', { name: title, exact: true });
				const row = list.locator('.ash-sessions-list-row').filter({ has: titleButton });
				const button = row.getByRole('button', { name: title, exact: true });
				const label = button.locator('.ash-sessions-list-title-viewport');
				const text = label.locator('> span');
				const toolbar = row.locator('.ash-sessions-list-actions');
				await expect(label).toHaveCSS('text-overflow', 'clip');
				await expect(label).toHaveCSS('mask-image', /^linear-gradient/);
				await button.hover();
				await expect(toolbar).toHaveCSS('opacity', '1');
				await expect(text).toHaveCSS('animation-name', 'ash-sessions-row-title-scroll');
				expect(await text.evaluate(element => {
					element.getAnimations()[0]!.finish();
					const viewport = element.parentElement!.getBoundingClientRect();
					return viewport.right - element.getBoundingClientRect().right;
				})).toBeCloseTo(0, 0);
				const viewport = (await label.boundingBox())!;
				expect(viewport.x + viewport.width).toBeLessThan((await toolbar.boundingBox())!.x);
				await short.hover();
				await expect(text).toHaveCSS('transform', 'none');
				await expect(short.locator('.ash-sessions-list-title-viewport')).toHaveCSS('mask-image', 'none');
			}
			await page.emulateMedia({ forcedColors: 'active' });
			const title = list.getByRole('button', { name: rootTitle, exact: true }).locator('.ash-sessions-list-title-viewport');
			await expect(title).toHaveCSS('mask-image', 'none');
			await expect(title).toHaveCSS('text-overflow', 'ellipsis');
		});
	}

	test('Code and Chat ignore previously saved session icons', async () => {
		const { page } = browserTests;
		for (const mode of ['Code', 'Chat']) {
			await page.goto(`/appTools.html?leadingIcons&legacyIcon&locale=zh-CN${mode === 'Chat' ? '&chatMode' : ''}`);
			const row = page.locator('[data-item="session:session-1"]');
			await expect(row.getByRole('button', { name: 'Task 1', exact: true })).toBeVisible();
			await expect(row.locator('.ash-session-leading-icon')).toHaveCount(0);
		}
	});

	for (const mode of ['Code', 'Chat']) {
		test(`${mode} shares the More position with artifacts and branches without shifting the title`, async () => {
			const { page } = browserTests;
			await page.goto(`/appTools.html?leadingIcons&nested&artifacts&locale=en${mode === 'Chat' ? '&chatMode' : ''}`);
			const list = page.locator('.ash-sessions-list');
			await list.evaluate(node => { node.style.inlineSize = '260px'; });
			const start = (await list.locator('[data-item="session:session-1"] .ash-sessions-list-label').boundingBox())!.x;
			for (const [name, icon] of [['Task 1', 'sheet-large'], ['Task 2', 'chevron-down'], ['Follow-up', 'docs-large']] as const) {
				const button = page.getByRole('button', { name, exact: true });
				const row = list.locator('.ash-sessions-list-row').filter({ has: button });
				const title = button.locator('.ash-sessions-list-label');
				const trailing = row.locator('.ash-sessions-list-trailing');
				const branch = name === 'Task 2';
				const indicator = trailing.locator(branch ? '.ash-sessions-list-branch-toggle' : '.ash-sessions-list-status');
				await expect(indicator).toHaveCSS('opacity', '1');
				await expect(indicator.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', icon);
				await expect(indicator.locator('.ash-icon')).toHaveCSS('font-size', branch ? '16px' : '20px');
				await expect(button.locator('[data-ash-icon-id]')).toHaveCount(0);
				const left = (await title.boundingBox())!.x;
				expect(left).toBeCloseTo(start + (name === 'Follow-up' ? 12 : 0), 0);
				const bounds = (await indicator.boundingBox())!;
				const group = (await trailing.boundingBox())!;
				expect(group.width).toBeCloseTo(bounds.width * (branch ? 2 : 1), 0);
				await button.hover();
				await expect(indicator).toHaveCSS('opacity', branch ? '1' : '0');
				await expect(row.locator('.ash-sessions-list-actions button')).toHaveCount(1);
				const moreButton = row.getByRole('button', { name: 'More actions', exact: true });
				await expect(moreButton.locator('.ash-icon:visible')).toHaveAttribute('data-ash-icon-id', 'ellipsis-large');
				const more = (await moreButton.boundingBox())!;
				expect(bounds.x + (branch ? bounds.width : 0)).toBeCloseTo(more.x, 0);
				expect(bounds.y + bounds.height / 2).toBeCloseTo(more.y + more.height / 2, 0);
				expect((await title.boundingBox())!.x).toBeCloseTo(left, 0);
			}
		});

		test(`${mode} working status shares a grid cell with More and pauses its animation offscreen`, async () => {
			const { page } = browserTests;
			await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
			await page.goto(`/appTools.html?leadingIcons&working&artifacts&locale=zh-CN${mode === 'Chat' ? '&chatMode' : ''}`);
			const row = page.locator('[data-item="session:session-1"]');
			const status = row.locator('.ash-sessions-list-status:not(.ash-sessions-list-secondary)');
			const secondary = row.locator('.ash-sessions-list-secondary');
			const spinner = status.locator('.ash-pixel-spinner');
			const toolbar = row.locator('.ash-sessions-list-actions');
			const more = toolbar.locator('[data-action-id="sessions.list.more"] button');
			const list = page.locator('.ash-sessions-list');
			await list.evaluate(node => {
				node.style.inlineSize = '260px';
			});
			await expect(spinner).toBeInViewport();
			await expect(spinner).toHaveCSS('background-image', 'none');
			await expect(spinner).toHaveCSS('mask-image', 'none');
			const pixels = spinner.locator('i:visible');
			await expect(pixels).toHaveCount(4);
			const pixel = pixels.first();
			await expect(pixel).toHaveCSS('animation-name', 'ash-pixel-spinner-pulse');
			await expect(pixel).toHaveCSS('animation-play-state', 'running');
			await list.screenshot({ path: browserTests.info.outputPath(`session-working-${mode}.png`) });
			await expect(status).toHaveCSS('opacity', '1');
			await expect(toolbar).toHaveCSS('opacity', '0');
			const trailing = row.locator('.ash-sessions-list-trailing');
			await expect(trailing).toHaveCSS('display', 'grid');
			await expect(secondary.locator('[data-ash-icon-id="sheet-large"]')).toHaveCount(1);
			await expect(secondary).toHaveCSS('opacity', '1');
			await expect(secondary).toHaveCSS('pointer-events', 'none');
			await expect(secondary).toHaveJSProperty('inert', true);
			const left = (await secondary.boundingBox())!;
			await expect(status).toHaveCSS('pointer-events', 'none');
			await expect(status).toHaveJSProperty('inert', true);
			await expect(toolbar).toHaveCSS('pointer-events', 'none');
			const bounds = (await status.boundingBox())!;
			expect(left.x + left.width).toBeLessThanOrEqual(bounds.x);
			const title = row.locator('.ash-sessions-list-title-viewport');
			const viewport = (await title.boundingBox())!;
			expect(viewport.x + viewport.width).toBeLessThan(left.x);
			const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
			expect(await row.locator('.ash-sessions-list-item').evaluate((button, { x, y }) =>
				button.contains(button.ownerDocument.elementFromPoint(x, y)), center)).toBe(true);
			await row.hover();
			await expect(status).toHaveCSS('opacity', '0');
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(secondary).toHaveCSS('opacity', '1');
			expect(await secondary.boundingBox()).toEqual(left);
			expect(await title.boundingBox()).toEqual(viewport);
			await page.mouse.move(center.x, center.y);
			await expect(more).toBeVisible();
			expect(await more.evaluate(button => button.matches(':hover'))).toBe(true);
			expect(await status.evaluate(node => node.matches(':hover'))).toBe(false);
			const action = (await more.boundingBox())!;
			expect(center.x).toBeCloseTo(action.x + action.width / 2, 0);
			expect(center.y).toBeCloseTo(action.y + action.height / 2, 0);
			await page.mouse.move(0, 0);
			await expect(status).toHaveCSS('opacity', '1');
			await status.evaluate(node => { node.style.transform = 'translateY(-100vh)'; });
			await expect(pixel).toHaveCSS('animation-play-state', 'paused');
			await status.evaluate(node => { node.style.transform = ''; });
			await expect(pixel).toHaveCSS('animation-play-state', 'running');
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await expect(pixel).toHaveCSS('animation-name', 'none');
		});
	}

	test('application tools adapt file, review and browser resources into window services', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'openFile', path: '/workspace/a b.ts', line: 12 }))).toEqual({ opened: true, path: '/workspace/a b.ts' });
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'openReview', original: '/workspace/before.ts', modified: '/workspace/after.ts' }))).toEqual({ opened: true });
		expect(await page.evaluate(() => {
			const [file, options] = window.ashAppToolsIntegration.opened[0] as [{ resource: { scheme: string; path: string; }; }, { selection: { startLineNumber: number; startColumn: number; }; }];
			const [review] = window.ashAppToolsIntegration.opened[1] as [{ original: { resource: { path: string; }; }; modified: { resource: { path: string; }; }; }];
			return { file: [file.resource.scheme, file.resource.path], selection: [options.selection.startLineNumber, options.selection.startColumn], review: [review.original.resource.path, review.modified.resource.path] };
		})).toEqual({ file: ['file', '/workspace/a b.ts'], selection: [12, 1], review: ['/workspace/before.ts', '/workspace/after.ts'] });
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'openBrowser', url: 'https://example.com/review?item=1' }))).toEqual({ opened: true });
		expect(await page.evaluate(() => window.ashAppToolsIntegration.openedUrls)).toEqual(['https://example.com/review?item=1']);
	});

	test('forwards model evaluation with the exact calling Turn', async () => {
		const { page } = browserTests;
		await page.goto('/appTools.html');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		const operation = { type: 'readModelComparison', comparisonId: 'comparison-1' } as const;
		const result = await page.evaluate(operation => window.ashAppToolsIntegration.call(operation), operation);
		expect(result).toEqual({ caller: { sessionId: 'session-1', threadId: 'thread-1', turnId: 'turn-1' }, operation });
	});

	test('Design system app requests forward the renderer grant and reject missing artifact targets', async () => {
		const { page } = browserTests;
		await page.goto('/appTools.html');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		const artifact = { type: 'create', kind: 'design', designSystemGrant: '7c5c195a-eac4-42ba-b479-df376aaf004f' } as const;
		for (const operation of [
			{ type: 'listDesignSystems' as const, offset: 40 },
			{ type: 'draftDesignSystem' as const, name: 'Amber', tokensJson: '{"version":1}', guidance: '', sources: ['theme.css'] },
		]) {
			const result = await page.evaluate(({ operation, artifact }) => window.ashAppToolsIntegration.call(operation, artifact), { operation, artifact });
			expect(result).toEqual({ caller: { sessionId: 'session-1', threadId: 'thread-1', turnId: 'turn-1', artifact }, operation });
			await expect(page.evaluate(operation => window.ashAppToolsIntegration.call(operation), operation)).rejects.toThrow(/Missing design system target/u);
		}
	});

	test('forwards an artifact update with the exact calling Thread', async () => {
		const { page } = browserTests;
		await page.goto('/appTools.html');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		const operation = { type: 'editBoundDocument' as const, revision: 'observed-revision', edits: [{ type: 'append' as const, text: '# Updated' }] };
		const artifact = { type: 'bound', kind: 'docs', bindingId: 'tab-a', origin: 'chat' } as const;
		const result = await page.evaluate(({ operation, artifact }) => window.ashAppToolsIntegration.call(operation, artifact), { operation, artifact });
		expect(result).toEqual({ kind: 'docs', saved: true, revision: 'new-revision', caller: { sessionId: 'session-1', threadId: 'thread-1', turnId: 'turn-1', artifact }, operation });
	});

	test('application tools update the visible sidebar, preserve focus, persist and return explicit failures', async function () {
		const { page } = browserTests;

		page.on('pageerror', error => console.error(error.message));
		await page.goto('/appTools.html?treeFixture');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		const group = await page.evaluate(async () => await window.ashAppToolsIntegration.call({ type: 'createSection', name: '<Review>' }) as { sectionId: string; });
		await expect(page.getByRole('heading', { name: '<Review>', exact: true })).toBeVisible();
		await expect(page.getByRole('heading', { name: '<Review>', exact: true }).getByRole('button')).toHaveCSS('font-size', '13px');
		await expect(page.getByRole('heading', { name: '<Review>', exact: true }).getByRole('button')).toHaveAttribute('aria-expanded', 'true');
		await page.evaluate(sectionId => window.ashAppToolsIntegration.call({ type: 'moveSession', sessionId: 'session-2', sectionId }), group.sectionId);
		const rows = page.locator('.ash-sessions-list-item');
		// The sidebar model places each session once. Filing moves it out of the ungrouped rows.
		const groupedRows = ['Task 2', 'Task 1'];
		await expect(rows).toHaveText(groupedRows);
		await rows.first().focus();
		await page.evaluate(sectionId => window.ashAppToolsIntegration.call({ type: 'renameSection', sectionId, name: 'Ship' }), group.sectionId);
		await expect(rows.first()).toBeFocused();
		await expect(page.getByRole('heading', { name: 'Ship', exact: true })).toBeVisible();
		const tree = await page.evaluate(async () => {
			const result = await window.ashAppToolsIntegration.call({ type: 'listSections' }) as { tree: unknown; };
			return result.tree;
		});
		expect(tree).toMatchObject({
			mode: 'code', automationSessions: 'never',
			sections: [
				{ id: `group:${group.sectionId}`, label: 'Ship', children: [{ sessionId: 'session-2', threadId: 'thread-2' }] },
				{ id: 'recent', kind: 'section', children: [{ sessionId: 'session-1', threadId: 'thread-1' }] },
			],
		});
		expect(await page.evaluate(async sectionId => {
			try { await window.ashAppToolsIntegration.call({ type: 'reorderSection', sectionId, sessionIds: [] }); return 'accepted'; }
			catch (error) { return String(error); }
		}, group.sectionId)).toContain('exactly once');
		await expect(rows).toHaveText(groupedRows);
		await page.reload();
		await expect(page.getByRole('heading', { name: 'Ship', exact: true })).toBeVisible();
		await expect(rows).toHaveText(groupedRows);
		await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'navigate', sessionId: 'session-1', threadId: 'thread-1' }));
		expect(await page.evaluate(() => window.ashAppToolsIntegration.opened)).toEqual([{ sessionId: 'session-1', threadId: 'thread-1' }]);
		await page.evaluate(sectionId => window.ashAppToolsIntegration.call({ type: 'deleteSection', sectionId }), group.sectionId);
		await expect(rows).toHaveText(['Task 1', 'Task 2']);
	});

	test('application celebration respects reduced motion and localized sidebar controls', async function () {
		const { page } = browserTests;

		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.goto('/appTools.html?locale=zh-CN');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'confetti' }))).toEqual({ fired: false });
		await expect(page.getByRole('searchbox')).toHaveCount(0);
		await expect(page.locator('[data-section=recent] > h3 button')).toHaveAccessibleName('最近');
		const result = await page.evaluate(async () => {
			try { await window.ashAppToolsIntegration.call({ type: 'checkUpdate' }); return 'accepted'; }
			catch (error) { return String(error); }
		});
		expect(result).toContain('unavailable');
	});

	test('cancelling an application request preserves the connection and releases a late terminal', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		const cancelled = page.evaluate(async () => {
			try { await window.ashAppToolsIntegration.call({ type: 'openTerminal' }); return 'accepted'; }
			catch (error) { return String(error); }
		});
		await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.terminalPending)).toBe(true);
		await page.evaluate(() => window.ashAppToolsIntegration.cancelLast());
		expect(await cancelled).toContain('cancelled');
		await page.evaluate(() => window.ashAppToolsIntegration.releaseTerminal());
		await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.closedTerminals)).toEqual(['terminal-1']);
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'listSections' }))).toMatchObject({ sections: [] });
	});

	test('the sidebar tool retains nested chats under a collapsed section', async () => {
		const { page } = browserTests;
		await page.goto('/appTools.html?nested');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		await page.locator('[data-section="recent"] > h3 button').press('ArrowLeft');
		const result = await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'listSections' }));
		expect(result).toMatchObject({
			tree: {
				sections: [{
					id: 'recent', kind: 'section', collapsed: true, children: [
						{ sessionId: 'session-1' },
						{ sessionId: 'session-2', children: [{ sessionId: 'session-2', threadId: 'follow-up', kind: 'chat' }] },
					],
				}]
			}
		});
	});

	for (const platform of ['linux', 'osx', 'windows']) {
		test(`Agent terminal resolves agentHost policy on ${platform} through the existing PTY owner`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/appTools.html?os=${platform}`);
			await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
			await page.evaluate(async platform => {
				await window.ashAppToolsIntegration.configureTerminal({
					[`terminal.integrated.profiles.${platform}`]: { Interactive: { path: '/interactive/shell' } },
					[`terminal.integrated.defaultProfile.${platform}`]: 'Interactive',
					[`terminal.integrated.automationProfile.${platform}`]: { path: '/automation/shell' },
					[`terminal.integrated.agentHostProfile.${platform}`]: { path: platform === 'windows' ? 'C:\\tools\\pwsh.exe' : '${env:HOME}/agent/bash', args: ['-l', '${env:BASE}'], env: { MODE: 'agent', PROFILE: '${env:BASE}', REMOVED: null } },
					[`terminal.integrated.env.${platform}`]: { MODE: 'global', GLOBAL: '${env:HOME}', REMOVED: 'global' },
					'terminal.integrated.cwd': '${workspaceFolder}/shell work',
				});
				window.ashAppToolsIntegration.automaticCreation();
			}, platform);
			expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'openTerminal' }))).toEqual({ opened: true, terminalId: 'terminal-instance-1' });
			expect(await page.evaluate(() => window.ashAppToolsIntegration.profileSelections)).toContainEqual({ type: 'custom', name: 'Agent host shell', path: [platform === 'windows' ? 'C:\\tools\\pwsh.exe' : '/execution/home/agent/bash'], args: ['-l', 'inherited'] });
			expect(await page.evaluate(() => ({ created: window.ashAppToolsIntegration.terminalCreations, active: window.ashAppToolsIntegration.activeTerminal, views: window.ashAppToolsIntegration.terminalViews }))).toEqual({
				created: [{ dirId: 'app-tools', rows: 24, cols: 80, profile: { type: 'custom', name: 'Agent host shell', path: [platform === 'windows' ? 'C:\\tools\\pwsh.exe' : '/execution/home/agent/bash'], args: ['-l', 'inherited'] }, env: { MODE: 'agent', GLOBAL: '/execution/home', REMOVED: null, PROFILE: 'inherited' }, cwd: platform === 'windows' ? 'C:\\workspace/shell work' : '/workspace/shell work' }],
				active: 'terminal-instance-1', views: [{ id: 'ash.terminal', focus: true }],
			});
			expect(errors).toEqual([]);
		});
	}

	test('opening an agent terminal uses its editor instead of requesting the terminal panel', async function () {
		const { page } = browserTests;
		await page.goto('/appTools.html?editorTerminals');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		await page.evaluate(() => window.ashAppToolsIntegration.automaticCreation());
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'openTerminal' }))).toEqual({ opened: true, terminalId: 'terminal-instance-1' });
		expect(await page.evaluate(() => window.ashAppToolsIntegration.terminalViews)).toEqual([{ id: 'terminal-instance-1', focus: true }]);
	});

	test('an empty Agent profile falls back to the configured interactive shell and Chinese profile identity', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html?locale=zh-CN');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		await page.evaluate(async () => {
			await window.ashAppToolsIntegration.configureTerminal({
				'terminal.integrated.profiles.linux': { '交互 Shell': { path: '/interactive/fish', args: ['--interactive'], env: { MODE: 'interactive' } } },
				'terminal.integrated.defaultProfile.linux': '交互 Shell',
				'terminal.integrated.automationProfile.linux': { path: '/wrong/automation' },
				'terminal.integrated.agentHostProfile.linux': null,
			});
			window.ashAppToolsIntegration.automaticCreation();
		});
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'openTerminal' }))).toEqual({ opened: true, terminalId: 'terminal-instance-1' });
		expect(await page.evaluate(() => window.ashAppToolsIntegration.terminalCreations[0].profile)).toEqual({ type: 'custom', name: '交互 Shell', path: ['/interactive/fish'], args: ['--interactive'] });
	});

	for (const invalidation of ['cancel', 'workspace', 'connection', 'dispose'] as const) {
		test(`Agent terminal resolution handles ${invalidation} without creating a PTY or opening its view`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto('/appTools.html');
			await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
			await page.evaluate(() => window.ashAppToolsIntegration.holdProfile());
			const pending = page.evaluate(async () => {
				try { await window.ashAppToolsIntegration.call({ type: 'openTerminal' }); return 'accepted'; }
				catch (error) { return String(error); }
			});
			await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.profilePending)).toBe(true);
			await page.evaluate(invalidation => {
				if (invalidation === 'cancel') window.ashAppToolsIntegration.cancelLast();
				if (invalidation === 'workspace') window.ashAppToolsIntegration.changeWorkspace();
				if (invalidation === 'connection') window.ashAppToolsIntegration.disconnectTerminal();
				if (invalidation === 'dispose') window.ashAppToolsIntegration.disposeHost();
				window.ashAppToolsIntegration.releaseProfile();
			}, invalidation);
			expect(await pending).toMatch(/cancelled/i);
			expect(await page.evaluate(() => ({ created: window.ashAppToolsIntegration.terminalCreations, views: window.ashAppToolsIntegration.terminalViews }))).toEqual({ created: [], views: [] });
			expect(errors).toEqual([]);
		});
	}

	for (const invalidation of ['workspace', 'connection'] as const) {
		test(`Agent terminal creation releases its late PTY after ${invalidation} without opening its view`, async function () {
			const { page } = browserTests;

			await page.goto('/appTools.html');
			await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
			const pending = page.evaluate(async () => {
				try { await window.ashAppToolsIntegration.call({ type: 'openTerminal' }); return 'accepted'; }
				catch (error) { return String(error); }
			});
			await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.terminalPending)).toBe(true);
			await page.evaluate(invalidation => {
				if (invalidation === 'workspace') window.ashAppToolsIntegration.changeWorkspace();
				else window.ashAppToolsIntegration.disconnectTerminal();
				window.ashAppToolsIntegration.releaseTerminal();
			}, invalidation);
			expect(await pending).toMatch(/cancelled/i);
			await expect.poll(() => page.evaluate(() => ({ closed: window.ashAppToolsIntegration.closedTerminals, active: window.ashAppToolsIntegration.activeTerminal, views: window.ashAppToolsIntegration.terminalViews }))).toEqual({ closed: ['terminal-1'], active: undefined, views: [] });
		});
	}

	test('Agent terminal startup reports resolver failure and an unavailable host without creating a PTY', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html?locale=zh-CN');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		await page.evaluate(() => window.ashAppToolsIntegration.failProfile());
		expect(await page.evaluate(async () => {
			try { await window.ashAppToolsIntegration.call({ type: 'openTerminal' }); return 'accepted'; }
			catch (error) { return String(error); }
		})).toContain('Profile executable unavailable');
		await page.evaluate(() => window.ashAppToolsIntegration.unavailableHost());
		expect(await page.evaluate(async () => {
			try { await window.ashAppToolsIntegration.call({ type: 'openTerminal' }); return 'accepted'; }
			catch (error) { return String(error); }
		})).toContain('终端执行端尚未就绪');
		expect(await page.evaluate(() => window.ashAppToolsIntegration.terminalCreations)).toEqual([]);
	});

	test('Agent terminal releases its PTY when the terminal view cannot open', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		await page.evaluate(() => { window.ashAppToolsIntegration.automaticCreation(); window.ashAppToolsIntegration.failView(); });
		expect(await page.evaluate(async () => {
			try { await window.ashAppToolsIntegration.call({ type: 'openTerminal' }); return 'accepted'; }
			catch (error) { return String(error); }
		})).toContain('Terminal view unavailable');
		expect(await page.evaluate(() => ({ closed: window.ashAppToolsIntegration.closedTerminals, active: window.ashAppToolsIntegration.activeTerminal }))).toEqual({ closed: ['terminal-1'], active: undefined });
	});

	test('disposing the application adapter releases its host and rejects late terminal completion', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'confetti' }))).toEqual({ fired: true });
		await expect(page.locator('.ash-app-confetti')).toHaveCount(1);
		await expect(page.locator('.ash-app-confetti')).toHaveAttribute('aria-hidden', 'true');
		await expect(page.locator('.ash-app-confetti-particle').first()).toHaveCSS('font-size', '13px');
		const pending = page.evaluate(async () => {
			try { await window.ashAppToolsIntegration.call({ type: 'openTerminal' }); return 'accepted'; }
			catch (error) { return String(error); }
		});
		await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.terminalPending)).toBe(true);
		await page.evaluate(() => window.ashAppToolsIntegration.disposeHost());
		await expect(page.locator('.ash-app-confetti')).toHaveCount(0);
		await page.evaluate(() => window.ashAppToolsIntegration.releaseTerminal());
		expect(await pending).toContain('cancelled');
		expect(await page.evaluate(() => window.ashAppToolsIntegration.closedTerminals)).toEqual(['terminal-1']);
		expect(await page.evaluate(async () => {
			try { await window.ashAppToolsIntegration.call({ type: 'listSections' }); return 'accepted'; }
			catch (error) { return String(error); }
		})).toBe('Error: Method not found');
	});

	test('sidebar headings and celebration particles resolve typography in every theme', async function () {
		const { page } = browserTests;

		await page.emulateMedia({ reducedMotion: 'no-preference' });
		for (const theme of ['light', 'dark', 'hcLight', 'hcDark']) {
			await page.goto(`/appTools.html?theme=${theme}`);
			await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
			const name = `Review ${theme}`;
			await page.evaluate(name => window.ashAppToolsIntegration.call({ type: 'createSection', name }), name);
			const heading = page.getByRole('heading', { name, exact: true });
			await expect(heading.getByRole('button')).toHaveCSS('font-size', '13px');
			await expect(heading.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
			expect(await page.evaluate(() => window.ashAppToolsIntegration.call({ type: 'confetti' }))).toEqual({ fired: true });
			await expect(page.locator('.ash-app-confetti-particle').first()).toHaveCSS('font-size', '13px');
			await page.evaluate(() => window.ashAppToolsIntegration.disposeHost());
			await expect(page.locator('.ash-app-confetti')).toHaveCount(0);
		}
	});

	for (const { locale, editor, reveal } of [
		{ locale: 'en', editor: false, reveal: false },
		{ locale: 'zh-CN', editor: true, reveal: true },
		{ locale: 'en', editor: true, reveal: false },
	]) {
		test(`Agent task tools share Run IDs, output and cancellation in ${locale} (${editor ? 'editor' : 'panel'}, reveal ${reveal})`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto('/appTools.html?taskTools=true&locale=' + locale + (editor ? '&editorTerminals' : '') + (reveal ? '&revealTask' : ''));
			await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
			await page.evaluate(() => window.ashAppToolsIntegration.automaticCreation());
			const catalog = await page.evaluate(async () => await window.ashAppToolsIntegration.call({ type: 'tasksList', directory: '/workspace' }) as import('../../../../services/appTools/browser/appTools.js').TaskCatalog);
			const task = catalog.tasks.find(task => task.label === 'Check')!;
			expect(task.revision).toHaveLength(64);
			expect(catalog.tasks.find(task => task.label === 'Interactive')!.unavailableReason).toContain(locale === 'zh-CN' ? '需要扩展' : 'needs an extension');
			const taskButton = page.getByRole('button', { name: 'Editor focus target' });
			await taskButton.focus();
			const run = await page.evaluate(async task => await window.ashAppToolsIntegration.call({ type: 'tasksRun', directory: '/workspace', taskId: task.taskId, revision: task.revision! }) as import('../../../../services/appTools/browser/appTools.js').TaskRunSummary, task);
			const status = () => page.evaluate(async runId => await window.ashAppToolsIntegration.call({ type: 'tasksStatus', directory: '/workspace', runId }) as import('../../../../services/appTools/browser/appTools.js').TaskRunSummary, run.runId);
			await expect.poll(async () => (await status()).terminalId).toBe('terminal-instance-1');
			await expect.poll(() => page.evaluate(runId => window.ashAppToolsIntegration.taskRuns.find(run => run.runId === runId), run.runId)).toMatchObject({ runId: run.runId, terminalId: 'terminal-instance-1', label: 'Check', status: 'running' });
			await expect(taskButton).toBeFocused();
			if (reveal) {
				await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.terminalViews)).toEqual([{ id: 'terminal-instance-1', focus: false }]);
			}
			await expect.poll(() => page.evaluate(async runId => (await window.ashAppToolsIntegration.call({ type: 'tasksOutput', directory: '/workspace', runId, cursor: 0, maxCharacters: 4096 }) as { text: string; }).text, run.runId)).toContain('output for terminal-1');
			expect(await page.evaluate(() => window.ashAppToolsIntegration.terminalCreations.length)).toBe(1);
			for (let attempt = 0; attempt < 2; attempt++) {
				const cancelled = await page.evaluate(async runId => await window.ashAppToolsIntegration.call({ type: 'tasksCancel', directory: '/workspace', runId }) as { status: string; }, run.runId);
				expect(cancelled.status).toBe('canceled');
				await expect.poll(() => page.evaluate(runId => window.ashAppToolsIntegration.taskRuns.find(run => run.runId === runId)?.status, run.runId)).toBe('canceled');
			}
			expect((await status()).status).toBe('canceled');
			if (editor && !reveal) expect(await page.evaluate(() => window.ashAppToolsIntegration.terminalViews)).toEqual([]);
			await expect(taskButton).toBeFocused();

			expect(await page.evaluate(() => window.ashAppToolsIntegration.closedTerminals)).toEqual(['terminal-1']);
			await page.evaluate(() => window.ashAppToolsIntegration.changeTask());
			const stale = await page.evaluate(async task => { try { await window.ashAppToolsIntegration.call({ type: 'tasksRun', directory: '/workspace', taskId: task.taskId, revision: task.revision! }); return 'unexpected success'; } catch (error) { return String(error); } }, task);
			expect(stale).toContain(locale === 'zh-CN' ? '已更改' : 'configuration changed');
			expect(await page.evaluate(() => window.ashAppToolsIntegration.terminalCreations.length)).toBe(1);
			expect(errors).toEqual([]);
		});
	}


	test('a dependency failure leaves the returned root Run ID visible and preserves keyboard focus', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html?taskTools=true');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		await page.evaluate(async () => {
			window.ashAppToolsIntegration.automaticCreation();
			await window.ashAppToolsIntegration.configureTasks([{ label: 'Prepare', command: 'prepare', presentation: { reveal: 'never' } }, { label: 'Root', command: 'root', dependsOn: 'Prepare', presentation: { reveal: 'never' } }]);
		});
		const button = page.getByRole('button', { name: 'Editor focus target' });
		await button.focus();
		const runId = await page.evaluate(async () => {
			const catalog = await window.ashAppToolsIntegration.call({ type: 'tasksList', directory: '/workspace' }) as import('../../../../services/appTools/browser/appTools.js').TaskCatalog;
			const task = catalog.tasks.find(task => task.label === 'Root')!;
			return (await window.ashAppToolsIntegration.call({ type: 'tasksRun', directory: '/workspace', taskId: task.taskId, revision: task.revision! }) as { runId: string; }).runId;
		});
		await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.terminalCreations.length)).toBe(1);
		await page.evaluate(() => window.ashAppToolsIntegration.finishTask(1));
		await expect.poll(() => page.evaluate(runId => window.ashAppToolsIntegration.taskRuns.find(run => run.runId === runId)?.status, runId)).toBe('failed');
		await expect(button).toBeFocused();
		expect(await page.evaluate(async runId => (await window.ashAppToolsIntegration.call({ type: 'tasksOutput', directory: '/workspace', runId, cursor: 0, maxCharacters: 4096 }) as { text: string; }).text, runId)).toContain("Dependency 'Prepare'");
	});

	test('disconnecting the application connection cancels its Agent run and preserves a manual run', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html?taskTools=true');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		const manual = await page.evaluate(async () => {
			window.ashAppToolsIntegration.automaticCreation();
			await window.ashAppToolsIntegration.configureTasks([{ label: 'Manual', command: 'manual', presentation: { reveal: 'never' } }, { label: 'Check', command: 'check', presentation: { reveal: 'never' } }]);
			return window.ashAppToolsIntegration.runManualTask('Manual');
		});
		const agent = await page.evaluate(async () => {
			const catalog = await window.ashAppToolsIntegration.call({ type: 'tasksList', directory: '/workspace' }) as import('../../../../services/appTools/browser/appTools.js').TaskCatalog;
			const task = catalog.tasks.find(task => task.label === 'Check')!;
			return (await window.ashAppToolsIntegration.call({ type: 'tasksRun', directory: '/workspace', taskId: task.taskId, revision: task.revision! }) as { runId: string; }).runId;
		});
		await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.terminalCreations.length)).toBe(2);
		await expect.poll(() => page.evaluate(runId => window.ashAppToolsIntegration.taskRuns.find(run => run.runId === runId)?.terminalId, agent)).toBe('terminal-instance-2');
		await page.evaluate(() => window.ashAppToolsIntegration.disconnectAppServer());
		await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.closedTerminals)).toEqual(['terminal-2']);
		await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.taskRuns.map(({ runId, status }) => ({ runId, status })))).toEqual([{ runId: manual, status: 'running' }, { runId: agent, status: 'canceled' }]);
	});

	test('joining a manual run does not transfer disconnect cancellation ownership to the Agent', async function () {
		const { page } = browserTests;

		await page.goto('/appTools.html?taskTools=true');
		await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
		const manual = await page.evaluate(async () => {
			window.ashAppToolsIntegration.automaticCreation();
			await window.ashAppToolsIntegration.configureTasks([{ label: 'Check', command: 'check', runOptions: { instancePolicy: 'silent' }, presentation: { reveal: 'never' } }]);
			return window.ashAppToolsIntegration.runManualTask('Check');
		});
		const agent = await page.evaluate(async () => {
			const catalog = await window.ashAppToolsIntegration.call({ type: 'tasksList', directory: '/workspace' }) as import('../../../../services/appTools/browser/appTools.js').TaskCatalog;
			const task = catalog.tasks[0]!;
			return (await window.ashAppToolsIntegration.call({ type: 'tasksRun', directory: '/workspace', taskId: task.taskId, revision: task.revision! }) as { runId: string; }).runId;
		});
		expect(agent).toBe(manual);
		await page.evaluate(() => window.ashAppToolsIntegration.disconnectAppServer());
		expect(await page.evaluate(() => ({ runs: window.ashAppToolsIntegration.taskRuns.map(({ runId, status }) => ({ runId, status })), closed: window.ashAppToolsIntegration.closedTerminals, created: window.ashAppToolsIntegration.terminalCreations.length }))).toEqual({ runs: [{ runId: manual, status: 'running' }], closed: [], created: 1 });
	});

	for (const invalidation of ['disconnect', 'dispose', 'concurrent cancel'] as const) {
		test(`a preparing Agent task releases its late PTY exactly once after ${invalidation}`, async function () {
			const { page } = browserTests;

			await page.goto('/appTools.html?taskTools=true');
			await expect.poll(() => page.evaluate(() => !!window.ashAppToolsIntegration)).toBe(true);
			const runId = await page.evaluate(async () => {
				const catalog = await window.ashAppToolsIntegration.call({ type: 'tasksList', directory: '/workspace' }) as import('../../../../services/appTools/browser/appTools.js').TaskCatalog;
				const task = catalog.tasks.find(task => task.label === 'Check')!;
				return (await window.ashAppToolsIntegration.call({ type: 'tasksRun', directory: '/workspace', taskId: task.taskId, revision: task.revision! }) as { runId: string; }).runId;
			});
			await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.terminalPending)).toBe(true);
			const cancellation = page.evaluate(async ({ invalidation, runId }) => {
				if (invalidation === 'disconnect') window.ashAppToolsIntegration.disconnectAppServer();
				else if (invalidation === 'dispose') window.ashAppToolsIntegration.disposeHost();
				else {
					return Promise.all([1, 2].map(async () => await window.ashAppToolsIntegration.call({ type: 'tasksCancel', directory: '/workspace', runId }) as { status: string; }));
				}
				return undefined;
			}, { invalidation, runId });
			// Both inbound cancellations must be dispatched before the late handle is released.
			if (invalidation === 'concurrent cancel') await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.taskCancelRequests)).toBe(2);
			else await cancellation;
			await page.evaluate(() => window.ashAppToolsIntegration.releaseTerminal());
			if (invalidation === 'concurrent cancel') expect(await cancellation).toEqual([expect.objectContaining({ status: 'canceled' }), expect.objectContaining({ status: 'canceled' })]);
			await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.closedTerminals)).toEqual(['terminal-1']);
			await expect.poll(() => page.evaluate(() => window.ashAppToolsIntegration.taskRuns.map(({ runId, status }) => ({ runId, status })))).toEqual([{ runId, status: 'canceled' }]);
		});
	}
});
