import { expect, test, type Page } from '@playwright/test';

const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const android = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36';
const portrait = { width: 390, height: 844 };
const header = '.ash-mobile-titlebar';
const drawer = '.ash-mobile-layout > [data-part="sidebar"]';
const conversation = '.ash-mobile-layout > [data-part="sessions"]';
const showDrawer = (page: Page) => page.locator(header).getByRole('button', { name: 'Show sidebar' });

async function launch(page: Page, params = ''): Promise<void> {
	await page.goto('/sessions.html?multiHost&emptyEditorArea&' + params);
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
}

test.afterEach(async ({ page }) => {
	expect(await page.evaluate(() => ({
		errors: window.ashSessionsIntegration.errors, details: window.ashSessionsIntegration.errorDetails,
	}))).toEqual({ errors: [], details: [] });
	expect(await page.pageErrors()).toEqual([]);
});

for (const [name, width, userAgent, phone] of [
	['small phone', 320, ios, true],
	['Android', 639, android, true],
	['tablet boundary', 640, ios, false],
	['landscape launch', 844, android, false],
	['narrow touch desktop', 390, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/125.0.0.0', false],
] as const) {
	test.describe(name, () => {
		test.use({ userAgent, hasTouch: true, isMobile: true, viewport: { width, height: 740 } });
		test('selects the Sessions shell once per window', async ({ page }) => {
			await launch(page);
			await expect(page.locator(header)).toHaveCount(phone ? 1 : 0);
			await expect(page.locator('.ash-sessions-titlebar')).toHaveCount(phone ? 0 : 1);
			await page.setViewportSize({ width: phone ? 844 : 320, height: 390 });
			await expect(page.locator('.ash-sessions-window')).toHaveCSS('width', phone ? '844px' : '320px');
			await expect(page.locator(header)).toHaveCount(phone ? 1 : 0);
		});
	});
}

test.describe('Sessions phone navigation', () => {
	test.use({ userAgent: ios, isMobile: true, hasTouch: true, viewport: portrait });
	test.beforeEach(async ({ page }) => launch(page));

	test('returns to the same draft across mode changes, the drawer and rotation', async ({ page }) => {
		const bar = page.locator(header);
		const task = page.locator(drawer).getByRole('button', { name: 'Task from Host A' });
		await expect(showDrawer(page)).toHaveCSS('width', '44px');
		await showDrawer(page).tap();
		await expect(page.locator(conversation)).toBeHidden();
		await bar.getByLabel('Code', { exact: true }).tap();
		await task.tap();
		await expect(bar.locator('.ash-mobile-session-title')).toHaveText('Task from Host A');
		await expect(page.locator(drawer)).toBeHidden();
		const editor = page.locator(conversation).locator('.ash-chat-input-editor:visible');
		await editor.tap();
		await page.keyboard.type('retained draft');
		await expect(editor).toContainText('retained draft');
		await showDrawer(page).tap();
		await bar.getByLabel('Ash', { exact: true }).tap();
		await expect(task).toBeHidden();
		await bar.getByLabel('Code', { exact: true }).tap();
		await task.tap();
		await page.setViewportSize({ width: 844, height: 390 });
		await expect(page.locator(conversation)).toHaveCSS('width', '844px');
		await expect(page.locator('.ash-sessions-chat-slot:visible')).toHaveCount(1);
		await expect(editor).toContainText('retained draft');
		await showDrawer(page).tap();
		await bar.getByRole('button', { name: 'New Session' }).tap();
		await expect(page.locator(conversation)).toBeVisible();
		await expect(editor).not.toContainText('retained draft');
		await expect(bar.locator('.ash-mobile-session-title')).toHaveText('New Session');
	});

	test('renders only the active pane and saves both restored slots', async ({ page }) => {
		const workspace = 'ash.storage.workspace.sessions.mobile';
		await page.addInitScript(key => {
			const stored = JSON.parse(localStorage.getItem(key)!);
			const entry = stored.entries['sessions.viewState'];
			const state = JSON.parse(entry.value);
			const drafts = ['First draft', 'Second draft'].map(title => ({
				...state.drafts[0], title, untitledSessionId: crypto.randomUUID(), automaticTitle: undefined,
			}));
			entry.value = JSON.stringify({
				...state, drafts, visible: drafts.map(session => ({ kind: 'untitled', session })), active: 1,
			});
			localStorage.setItem(key, JSON.stringify(stored));
		}, workspace);
		await page.reload();
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.locator(header).locator('.ash-mobile-session-title')).toHaveText('Second draft');
		await expect(page.locator('.ash-sessions-chat-slot')).toHaveCount(1);
		await page.evaluate(() => window.ashSessionsIntegration.disposeAndCheckErrorHandler());
		const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).entries['sessions.viewState'].value, workspace);
		expect(JSON.parse(saved)).toMatchObject({
			visible: [{ session: { title: 'First draft' } }, { session: { title: 'Second draft' } }], active: 1,
		});
	});

	test('browser Back closes the menu before the drawer and preserves host history state', async ({ page }) => {
		await page.evaluate(() => history.replaceState({ host: 'fixture' }, ''));
		const url = page.url();
		await showDrawer(page).tap();
		await page.getByRole('button', { name: 'Group and sort' }).tap();
		await expect(page.getByRole('menu')).toBeVisible();
		await page.goBack();
		await expect(page.getByRole('menu')).toBeHidden();
		await expect(page.locator(drawer)).toBeVisible();
		await page.goBack();
		await expect(page.locator(conversation)).toBeVisible();
		await expect(page).toHaveURL(url);
		expect(await page.evaluate(() => history.state)).toEqual({ host: 'fixture' });
	});

	test('Escape respects composition and the editor Back button reveals the retained conversation', async ({ page }) => {
		await showDrawer(page).tap();
		await page.keyboard.press('Tab');
		await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true })));
		await expect(page.locator(drawer)).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(showDrawer(page)).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.showEmptyEditorArea!(true));
		await expect(page.locator(conversation)).toBeHidden();
		await page.locator(header).getByRole('button', { name: 'Back' }).tap();
		await expect(page.locator(conversation)).toBeVisible();
		await expect.poll(() => page.evaluate(() => history.state)).toBeNull();
	});

	test('intersects the keyboard viewport with the host and leaves zoom to the browser', async ({ page }) => {
		const root = page.locator('.mobile-workbench');
		await page.evaluate(() => {
			const viewport = window.visualViewport!;
			Object.defineProperties(viewport, { height: { value: 430 }, offsetTop: { value: 50 } });
			viewport.dispatchEvent(new Event('resize'));
		});
		await expect(root).toHaveCSS('height', '430px');
		await expect(root).toHaveCSS('top', '50px');
		const editor = await page.locator('.ash-chat-input-editor:visible').boundingBox();
		expect(editor!.y + editor!.height).toBeLessThanOrEqual(480);
		await page.evaluate(() => {
			const viewport = window.visualViewport!;
			Object.defineProperty(viewport, 'scale', { value: 2 });
			viewport.dispatchEvent(new Event('scroll'));
		});
		await expect(root).toHaveCSS('height', '844px');
		await expect(root).toHaveCSS('top', '0px');
	});

	test('does not persist the drawer or overwrite desktop working sets', async ({ page }) => {
		const desktop = 'ash.storage.workspace.sessions';
		const profile = 'ash.storage.profile.code-sessions';
		await page.addInitScript(({ desktop, profile }) => {
			if (localStorage.getItem(desktop)) return;
			const state = localStorage.getItem('ash.storage.workspace.sessions.mobile')!;
			localStorage.setItem(desktop, state);
			const settings = JSON.parse(localStorage.getItem(profile)!);
			const visibility = { value: JSON.stringify({ code: { details: true, documents: true } }), target: 'machine' };
			settings.entries['sessions.layout.entryVisibility'] = visibility;
			localStorage.setItem(profile, JSON.stringify(settings));
		}, { desktop, profile });
		await page.reload();
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const read = () => page.evaluate(({ desktop, profile }) => ({
			state: localStorage.getItem(desktop),
			visibility: JSON.parse(localStorage.getItem(profile)!).entries['sessions.layout.entryVisibility'],
		}), { desktop, profile });
		await expect(showDrawer(page)).toBeVisible();
		const previous = await read();
		expect(previous.visibility).toBeDefined();
		await showDrawer(page).tap();
		await page.locator(header).getByLabel('Code', { exact: true }).tap();
		await page.locator(drawer).getByRole('button', { name: 'Task from Host A' }).tap();
		await showDrawer(page).tap();
		await page.reload();
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(showDrawer(page)).toBeVisible();
		expect(await read()).toEqual(previous);
	});

	test('a remount releases the previous drawer and its history listener', async ({ page }) => {
		await showDrawer(page).tap();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await expect(showDrawer(page)).toHaveCount(1);
		await showDrawer(page).tap();
		await page.goBack();
		await expect(page.locator(conversation)).toBeVisible();
		await expect.poll(() => page.evaluate(() => history.state)).toBeNull();
	});
});

test.describe('Sessions phone conversations', () => {
	test.use({ userAgent: ios, isMobile: true, hasTouch: true, viewport: { width: 320, height: 568 } });

	const menu = (page: Page) => page.locator('.ash-mobile-menu-sheet');
	const picker = (page: Page) => page.locator('.ash-mobile-picker-sheet');
	const input = (page: Page) => page.locator(conversation).locator('.ash-chat-input-editor:visible');
	const decisions = (page: Page) => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call =>
		['approveOnce', 'approveForSession', 'decline'].includes(call.method)));

	async function openCode(page: Page, host: 'A' | 'B' = 'A', params = ''): Promise<void> {
		await launch(page, params);
		await showDrawer(page).tap();
		await page.locator(header).getByLabel('Code', { exact: true }).tap();
		await selectTask(page, host);
	}

	async function selectTask(page: Page, host: 'A' | 'B'): Promise<void> {
		const name = 'Task from Host ' + host;
		await page.locator(drawer).getByRole('button', { name, exact: true }).tap();
		await expect(page.locator(header).locator('.ash-mobile-session-title')).toHaveText(name);
		await expect(input(page)).toBeVisible();
	}

	test('search returns to the drawer on Back and opens the selected host on accept', async ({ page }) => {
		await launch(page);
		await showDrawer(page).tap();
		await page.locator(header).getByLabel('Code', { exact: true }).tap();
		const search = page.locator(header).getByRole('button', { name: 'Search sessions' });
		await search.tap();
		await expect(picker(page)).toBeVisible();
		await page.goBack();
		await expect(picker(page)).toHaveCount(0);
		await expect(search).toBeFocused();
		await search.tap();
		await picker(page).locator('input').fill('from Host B');
		await expect(picker(page).getByText('Task from Host A')).toHaveCount(0);
		await picker(page).getByText('Task from Host B').tap();
		await expect(page.locator(drawer)).toBeHidden();
		await expect(page.getByRole('button', { name: 'Host B model' })).toBeVisible();
	});

	test('the title switches threads in the same session and restores the draft', async ({ page }) => {
		await openCode(page, 'A', 'sideThreads');
		await input(page).tap();
		await page.keyboard.type('Root draft');
		const title = page.locator(header).locator('.ash-mobile-session-title button');
		await title.tap();
		await expect(picker(page).getByRole('option').first()).toHaveCSS('height', '44px');
		await picker(page).getByText('Follow-up chat').tap();
		await expect(title).toHaveText('Task from Host A · Follow-up chat');
		await expect(input(page)).not.toContainText('Root draft');
		await title.tap();
		await picker(page).getByText('Task from Host A').tap();
		await expect(input(page)).toContainText('Root draft');
	});

	test('external navigation cancels a picker owned by the previous conversation', async ({ page }) => {
		await openCode(page, 'A', 'sideThreads');
		await page.locator(header).locator('.ash-mobile-session-title button').tap();
		await expect(picker(page)).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		await expect(picker(page)).toHaveCount(0);
		await expect(page.locator(header).locator('.ash-mobile-session-title')).toHaveText('Task from Host B');
		await expect.poll(() => page.evaluate(() => history.state)).toBeNull();
	});

	test('a single tap opens a filtered host, workspace or model sheet without selecting the row underneath', async ({ page }) => {
		await openCode(page, 'A', 'sideChatHostSwitch');
		await page.locator(header).getByRole('button', { name: 'New Session' }).tap();
		await page.getByRole('button', { name: 'Run on: Host A' }).tap();
		const sheet = menu(page);
		await expect(sheet.getByRole('menuitemradio', { name: 'Host A' })).toHaveAttribute('aria-checked', 'true');
		await sheet.getByRole('menuitemradio', { name: 'Host B' }).tap();
		const project = page.getByRole('button', { name: /^Project: host-b/ });
		await project.tap();
		await expect(sheet.getByPlaceholder('Search folders')).toBeVisible();
		await page.goBack();
		await expect(project).toBeFocused();
		await page.getByRole('button', { name: 'Host B model' }).tap();
		await expect(sheet.getByRole('menuitemradio', { name: 'Host B model' })).toHaveAttribute('aria-checked', 'true');
		await sheet.getByPlaceholder('Search models').fill('alternative');
		await page.evaluate(() => {
			const viewport = window.visualViewport!;
			Object.defineProperties(viewport, { height: { value: 310 }, offsetTop: { value: 20 } });
			viewport.dispatchEvent(new Event('resize'));
		});
		await expect.poll(() => sheet.evaluate(e => e.getBoundingClientRect().bottom)).toBe(330);
		await sheet.getByRole('menuitemradio', { name: 'Host B alternative' }).tap();
		await expect(page.getByRole('button', { name: 'Host B alternative' })).toBeVisible();
	});

	test('Back cancels elevated permissions and the regular selection updates the Code composer', async ({ page }) => {
		await openCode(page);
		const manual = page.getByRole('button', { name: 'Permissions: Manual' });
		await manual.tap();
		await menu(page).getByRole('menuitemradio', { name: 'Bypass permissions' }).tap();
		await expect(page.locator('dialog.ash-mobile-dialog-sheet')).toBeVisible();
		await page.goBack();
		await expect(page.getByRole('dialog')).toBeHidden();
		await manual.tap();
		await expect(menu(page).getByRole('menuitemradio', { name: 'Manual' })).toHaveAttribute('aria-checked', 'true');
		await menu(page).getByRole('menuitemradio', { name: 'Auto' }).tap();
		await expect(page.getByRole('button', { name: 'Permissions: Auto' })).toBeVisible();
	});

	test('nested attachment choices dismiss one layer at a time and a staged image stays with the Code draft', async ({ page }) => {
		await openCode(page, 'A', 'sideChatHostSwitch');
		await input(page).tap();
		await page.keyboard.type('Keep this draft');
		const add = page.getByRole('button', { name: 'Add context' });
		await add.tap();
		await menu(page).getByText('Skills', { exact: true }).tap();
		await expect(menu(page)).toHaveCount(2);
		await page.goBack();
		await expect(menu(page)).toHaveCount(1);
		await expect(menu(page).getByRole('menuitem', { name: 'Skills' })).toBeFocused();
		await page.goBack();
		await expect(add).toBeFocused();
		await add.tap();
		const chooser = page.waitForEvent('filechooser');
		await menu(page).getByText('Upload', { exact: true }).tap();
		await (await chooser).setFiles({
			name: 'draft.png', mimeType: 'image/png',
			buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
		});
		const image = page.getByRole('button', { name: 'Remove draft.png' });
		await expect(image).toBeVisible();
		const bar = page.locator(header);
		await showDrawer(page).tap();
		await bar.getByLabel('Ash', { exact: true }).tap();
		await bar.getByRole('button', { name: 'New Chat' }).tap();
		await expect(image).toBeHidden();
		await expect(page.getByRole('button', { name: /^Permissions:/ })).toHaveCount(0);
		await expect(input(page)).not.toContainText('Keep this draft');
		await showDrawer(page).tap();
		await bar.getByLabel('Code', { exact: true }).tap();
		await selectTask(page, 'A');
		await expect(image).toBeVisible();
		await expect(input(page)).toContainText('Keep this draft');
	});

	test('Chat keeps its draft and offers only its own attachment actions', async ({ page }) => {
		await openCode(page);
		const bar = page.locator(header);
		await showDrawer(page).tap();
		await bar.getByLabel('Ash', { exact: true }).tap();
		await bar.getByRole('button', { name: 'New Chat' }).tap();
		await input(page).tap();
		await page.keyboard.type('A Chat draft');
		const add = page.getByRole('button', { name: 'Add context' });
		await add.tap();
		await expect(menu(page).getByText('Artifacts', { exact: true })).toBeVisible();
		await expect(menu(page).getByText('Permission mode')).toHaveCount(0);
		await page.goBack();
		await expect(add).toBeFocused();
		await showDrawer(page).tap();
		await bar.getByLabel('Code', { exact: true }).tap();
		await bar.getByLabel('Ash', { exact: true }).tap();
		await bar.getByRole('button', { name: 'Hide sidebar' }).tap();
		await expect(input(page)).toContainText('A Chat draft');
	});

	test('a pending approval survives Back and only an explicit decision answers it', async ({ page }) => {
		await openCode(page, 'B', 'inlineApproval');
		const approve = page.getByRole('button', { name: 'Approve once' });
		await expect(approve).toBeVisible();
		await showDrawer(page).tap();
		await page.goBack();
		await expect(approve).toBeVisible();
		expect(await decisions(page)).toEqual([]);
		await page.setViewportSize({ width: 320, height: 334 });
		const interaction = page.locator('.ash-chat-interaction:visible');
		await expect.poll(() => interaction.evaluate(e => e.scrollHeight > e.clientHeight)).toBe(true);
		await expect(page.getByText('Read the release notes')).toBeInViewport();
		await expect(approve).toHaveCSS('min-height', '44px');
		await approve.tap();
		await expect.poll(() => decisions(page)).toEqual([{ host: 'Host B', method: 'approveOnce', sessionId: 'same', threadId: 'same' }]);
		await expect(approve).toBeHidden();
	});

	const review = (page: Page) => page.locator('.ash-session-changes-editor:visible');
	const reviewReads = (page: Page) => page.evaluate(() => window.ashSessionsIntegration.multiHost!.reviewReads);
	const back = (page: Page) => page.locator(header).getByRole('button', { name: 'Back', exact: true });
	const turnReview = 'threadWorkspace&changesMenu=long&changesActions&reviewTurn&themeReply=Reviewed';

	test('phone review keeps the reading position and draft, folds files and navigates within a bounded list', async ({ page }) => {
		const reply = Array.from({ length: 40 }, (_, i) => 'Paragraph ' + i).join('\n\n');
		await openCode(page, 'A', 'threadWorkspace&changesMenu=long&themeReply=' + encodeURIComponent(reply));
		await input(page).tap();
		await page.keyboard.type('Keep this draft');
		const list = page.locator('.ash-chat-list-widget:visible .ash-scrollbar-viewport').first();
		await list.evaluate(e => { e.scrollTop = 175; });
		await expect.poll(() => list.evaluate(e => e.scrollTop)).toBe(175);
		const bar = page.locator(header);
		const changes = bar.getByRole('button', { name: '32 changed files' });
		await changes.tap();
		const pane = review(page);
		await expect(pane).toContainText('new value src/file0.ts');
		await expect(pane.locator('.ash-diff-review-preview.inline').first()).toBeVisible();
		await expect(pane.locator('.ash-diff-review-open')).toHaveCount(0);
		expect((await reviewReads(page)).length).toBeLessThan(16);
		expect(await pane.locator('.stanza-multi-diff-editor-section').count()).toBeLessThan(16);
		const file = pane.locator('.stanza-multi-diff-editor-header-toggle').first();
		await expect(file).toHaveCSS('height', '44px');
		await file.tap();
		await expect(file).toHaveAttribute('aria-expanded', 'false');
		await bar.getByRole('button', { name: 'Collapse All Files' }).tap();
		await expect(bar.getByRole('button', { name: 'Expand All Files' })).toBeVisible();
		const goTo = bar.getByRole('button', { name: 'Go to File' });
		await goTo.tap();
		await expect(picker(page)).toBeVisible();
		await page.goBack();
		await expect(picker(page)).toHaveCount(0);
		await expect(goTo).toBeFocused();
		await goTo.tap();
		await picker(page).locator('input').fill('file31');
		await picker(page).getByText('src/file31.ts').tap();
		await expect(pane.locator('.ash-diff-review-row').filter({ hasText: 'new value src/file31.ts' })).toBeInViewport();
		await page.goBack();
		await expect(input(page)).toContainText('Keep this draft');
		await expect(changes).toBeFocused();
		await expect.poll(() => list.evaluate(e => e.scrollTop)).toBe(175);
	});

	test('phone review keeps the file header sticky and horizontal swipes inside the diff', async ({ page }) => {
		await openCode(page, 'A', 'threadWorkspace&changesMenu=long&tallChange');
		await page.locator(header).getByRole('button', { name: '32 changed files' }).tap();
		const pane = review(page);
		const viewport = pane.locator('.stanza-multi-diff-editor.review-preview');
		const file = pane.locator('.stanza-multi-diff-editor-header').first();
		await expect(pane).toContainText('old value src/file0.ts');
		await viewport.evaluate(node => { node.scrollTop = 9500; });
		await expect(pane).toContainText('new value src/file0.ts');
		expect(await pane.locator('.ash-diff-review-row').count()).toBeLessThan(100);
		expect((await file.boundingBox())!.y).toBe((await viewport.boundingBox())!.y);
		const column = pane.locator('.ash-diff-review-column:visible').first();
		const gutter = column.locator('.ash-diff-review-number').first();
		const x = (await gutter.boundingBox())!.x;
		const touch = await page.context().newCDPSession(page);
		for (let n = 0; n < 10; n++) {
			await touch.send('Input.dispatchTouchEvent', { type: n ? 'touchMove' : 'touchStart', touchPoints: [{ x: 270 - n * 23, y: 150 }] });
		}
		await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect.poll(() => column.evaluate(node => node.scrollLeft)).toBeGreaterThan(60);
		expect((await gutter.boundingBox())!.x).toBe(x);
		expect(await viewport.evaluate(node => node.scrollTop)).toBe(9500);
		await page.setViewportSize({ width: 568, height: 320 });
		await expect(file).toBeInViewport();
		expect(await column.evaluate(node => node.scrollLeft)).toBeGreaterThan(60);
		await touch.detach();
	});

	test('phone review opens only the requested checkpoint file and isolates missing snapshots', async ({ page }) => {
		await openCode(page, 'A', 'threadWorkspace&changesMenu&missingChange=src/main.ts');
		await page.getByRole('button', { name: 'Review changed files', exact: true }).tap();
		const target = page.getByRole('button', { name: /Open changes for test\/app.test.ts/ });
		await expect(target).toHaveCSS('height', '44px');
		await target.tap();
		await expect(review(page)).toContainText('new value test/app.test.ts');
		expect(await reviewReads(page)).toEqual(['Host A/same/same/1/test/app.test.ts']);
		const column = review(page).locator('.ash-diff-review-column:visible');
		await column.evaluate(element => { element.scrollLeft = 300; });
		const file = review(page).locator('.stanza-multi-diff-editor-header-toggle');
		await file.tap();
		await file.tap();
		await expect.poll(() => column.evaluate(element => element.scrollLeft)).toBe(300);
		await expect(review(page).locator('.stanza-multi-diff-editor-header')).toHaveCount(1);
		await back(page).tap();
		await page.getByRole('button', { name: /^Open Session Changes/ }).tap();
		await expect(review(page).getByText('Missing snapshot for src/main.ts')).toBeVisible();
		await expect(review(page)).toContainText('new value test/app.test.ts');
		await back(page).tap();
		await expect(input(page)).toBeVisible();
	});

	test('phone review reads captured turns on demand and rejects a file changed during the read', async ({ page }) => {
		await openCode(page, 'A', turnReview);
		await page.getByRole('button', { name: /^Open Turn Changes/ }).tap();
		await expect(review(page)).toContainText('captured value src/file0.ts');
		await expect(page.locator(header)).toContainText('Turn 1');
		const reads = await reviewReads(page);
		expect(reads.length).toBeLessThan(16);
		expect(reads.every(value => value.startsWith('Host A/same/same/capture/'))).toBe(true);
		await back(page).tap();
		await page.locator('summary').filter({ hasText: 'Changed files' }).tap();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.pauseReview());
		await page.getByRole('button', { name: /Open changes for src\/file31.ts/ }).tap();
		await expect.poll(async () => (await reviewReads(page)).at(-1)).toBe('Host A/same/same/capture/src/file31.ts');
		await expect(review(page)).toContainText('Loading changes');
		await page.evaluate(() => {
			const host = window.ashSessionsIntegration.multiHost!;
			host.changeRevision();
			host.resumeReview();
		});
		await expect(review(page)).toContainText('This Turn capture changed while loading');
		await expect(review(page)).not.toContainText('captured value');
		await expect(review(page).locator('.stanza-multi-diff-editor-header')).toHaveCount(1);
	});

	test('phone review ignores a late file after Back and reopens the current conversation', async ({ page }) => {
		await openCode(page, 'A', 'threadWorkspace&changesMenu=long');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.pauseReview());
		await page.locator(header).getByRole('button', { name: '32 changed files' }).tap();
		await expect.poll(async () => (await reviewReads(page)).length).toBeGreaterThan(0);
		await back(page).tap();
		await expect(input(page)).toBeVisible();
		await showDrawer(page).tap();
		await selectTask(page, 'B');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.resumeReview());
		await page.locator(header).getByRole('button', { name: '32 changed files' }).tap();
		await expect(review(page)).toContainText('new value src/file0.ts');
		expect((await reviewReads(page)).some(read => read.startsWith('Host B/same/same/1/'))).toBe(true);
		await back(page).tap();
		await expect(page.locator(header)).toContainText('Task from Host B');
	});

	test('resizing keeps a reading position until the user jumps to the latest reply', async ({ page }) => {
		const reply = Array.from({ length: 48 }, (_, i) => 'Message paragraph ' + i + '.').join('\n\n');
		await openCode(page, 'A', 'themeReply=' + encodeURIComponent(reply));
		const list = page.locator('.ash-chat-list-widget:visible .ash-scrollbar-viewport').first();
		const distance = () => list.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight);
		await expect.poll(distance).toBeLessThan(2);
		await list.evaluate(e => { e.scrollTop = 182; });
		const latest = page.getByRole('button', { name: 'Scroll to Latest' });
		await expect(latest).toBeVisible();
		await page.setViewportSize({ width: 320, height: 390 });
		await expect.poll(() => list.evaluate(e => e.scrollTop)).toBe(182);
		await latest.tap();
		await expect.poll(distance).toBeLessThan(2);
		await input(page).tap();
		await page.keyboard.insertText('Long draft '.repeat(60));
		await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 });
	});
});
